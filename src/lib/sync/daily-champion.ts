import {
  claimDailyChampionNotification,
  findWorkspaceUser,
  getNotificationEmail,
  getTodayChampion,
  listWorkspaceUsers,
  markDailyChampionNotified,
  markDailyChampionUncertain,
  releaseDailyChampionClaim,
} from "@/db/identity";
import { readTeamCodexUsageByUser } from "@/db/codex-usage";
import { readTeamWorkbuddyUsageByUser } from "@/db/workbuddy-usage";
import { readTeamDshUsageByUser } from "@/db/dsh-usage";
import { readTeamPiUsageByUser } from "@/db/pi-usage";
import { readTeamGeminiUsageByUser } from "@/db/shared-quota";
import { readTeamUsage } from "@/db/team-usage";
import { EmailDeliveryError, emailSupportsIdempotencyKey, sendChampionNotification } from "@/lib/email";
import { piConnectorEnabled } from "@/lib/pi-connector";
import { todayInTimezone } from "@/lib/time";
import { dataRoot } from "@/lib/paths";
import { inWorkspace } from "@/lib/workspace";
import { hasWorkspaceDb } from "@/db/client";

const sentPendingMark = new Map<string, { userId: number; claimToken: string }>();

interface ChampionCandidate {
  userId: number;
  userName: string;
  tokens: number;
  requests: number;
}

function getTopTokenUser(date: string): ChampionCandidate | null {
  const users = listWorkspaceUsers();
  const geminiByUser = readTeamGeminiUsageByUser(date, date);
  const codexByUser = readTeamCodexUsageByUser(date, date);
  const workbuddyByUser = readTeamWorkbuddyUsageByUser(date, date);
  const dshByUser = readTeamDshUsageByUser(date, date);
  const piByUser = piConnectorEnabled() ? readTeamPiUsageByUser(date, date) : new Map();
  let topUser: ChampionCandidate | null = null;

  for (const { id, teamAlias } of users) {
    const api = inWorkspace(id, () => {
      if (!hasWorkspaceDb()) return { tokens: 0, requests: 0 };
      const usage = readTeamUsage(date, date);
      return { tokens: usage.tokens ?? 0, requests: usage.requests ?? 0 };
    });
    const gemini = geminiByUser.get(id)?.summary;
    const codex = codexByUser.get(id);
    const workbuddy = workbuddyByUser.get(id);
    const dsh = dshByUser.get(id);
    const pi = piByUser.get(id);
    const tokens = api.tokens + (gemini?.tokens ?? 0) + (codex?.tokens ?? 0) + (workbuddy?.tokens ?? 0) + (dsh?.tokens ?? 0) + (pi?.tokens ?? 0);
    const requests = api.requests + (gemini?.requests ?? 0) + (codex?.requests ?? 0) + (workbuddy?.requests ?? 0) + (dsh?.requests ?? 0) + (pi?.requests ?? 0);
    if (tokens <= 0) continue;

    if (
      !topUser ||
      tokens > topUser.tokens ||
      (tokens === topUser.tokens && requests > topUser.requests)
    ) {
      topUser = {
        userId: id,
        userName: teamAlias || `成员 ${String(id).padStart(2, "0")}`,
        tokens,
        requests,
      };
    }
  }

  return topUser;
}

export async function checkAndNotifyDailyChampion(
  timezone: string,
  baseUrl: string,
  targetDate?: string,
): Promise<boolean> {
  const today = targetDate || todayInTimezone(timezone);
  const pendingMarkKey = `${dataRoot()}:${today}`;
  const pendingMark = sentPendingMark.get(pendingMarkKey);
  if (pendingMark) {
    try {
      const marked = markDailyChampionNotified(today, pendingMark.userId, pendingMark.claimToken);
      sentPendingMark.delete(pendingMarkKey);
      if (!marked) {
        console.warn(`[DailyChampion] ${today} 冠军通知令牌已变更，跳过重复落库`);
      }
      return true;
    } catch (error) {
      console.error(`[DailyChampion] 重试标记冠军通知状态失败:`, error);
      return false;
    }
  }

  // 若当日冠军已落库（重试或重启恢复），直接沿用已持久化冠军，不再因迟到用量改写人选
  const persisted = getTodayChampion(today);
  let candidateUserId: number;
  let candidateUserName: string;
  let candidateTokens: number | null = null;
  if (persisted) {
    candidateUserId = persisted.userId;
    candidateUserName = persisted.userName;
  } else {
    const topUser = getTopTokenUser(today);
    if (!topUser || topUser.tokens === 0) {
      console.log(`[DailyChampion] ${today} 暂无用量数据，跳过冠军评选`);
      return true;
    }
    candidateUserId = topUser.userId;
    candidateUserName = topUser.userName;
    candidateTokens = topUser.tokens;
  }

  // 原子写入/认领当日冠军通知权（使用 claimToken 校验所有权，避免并发覆写与重复发信）
  const claim = claimDailyChampionNotification(
    today,
    candidateUserId,
    Date.now(),
    120_000,
    emailSupportsIdempotencyKey(),
  );
  const resolvedUser = claim.userId === candidateUserId ? null : findWorkspaceUser(claim.userId);
  const championName =
    claim.userId === candidateUserId
      ? candidateUserName
      : (resolvedUser?.teamAlias || `成员 ${String(claim.userId).padStart(2, "0")}`);

  if (claim.status === "already_notified") {
    console.log(`[DailyChampion] ${today} 冠军未变化: ${championName}${candidateTokens !== null ? ` (${candidateTokens} tokens)` : ""}`);
    return true;
  }
  if (claim.status === "uncertain") {
    console.warn(`[DailyChampion] ${today} 冠军邮件上次发送结果待核对，跳过自动重发: ${championName}`);
    return true;
  }
  if (claim.status === "in_flight") {
    console.log(`[DailyChampion] ${today} 冠军通知处理中: ${championName}`);
    return false;
  }

  console.log(`[DailyChampion] ${today} 新冠军: ${championName}${candidateTokens !== null ? ` (${candidateTokens} tokens)` : ""}`);

  const userEmail = getNotificationEmail(claim.userId);
  if (!userEmail) {
    markDailyChampionNotified(today, claim.userId, claim.claimToken);
    return true;
  }
  try {
    if (!baseUrl) throw new Error("AIW_BASE_URL 环境变量未设置");
    const quoteLink = new URL("/team", baseUrl);
    if (quoteLink.protocol !== "https:") throw new Error("AIW_BASE_URL 必须是正式站 HTTPS 地址");
    await sendChampionNotification(userEmail, championName, quoteLink.href, {
      idempotencyKey: `daily-champion/${today}/${claim.userId}`,
    });
  } catch (error) {
    if (error instanceof EmailDeliveryError && !error.retrySafe) {
      // SMTP 发送结果不明（如传输中断），标记为待核对避免自动重发
      markDailyChampionUncertain(today, claim.userId, claim.claimToken);
      console.error(`[DailyChampion] 邮件发送结果不明，已转为待核对状态:`, error);
      return true;
    }
    // 确认未被接收时才凭本次 claimToken 释放认领锁以便重试
    releaseDailyChampionClaim(today, claim.userId, claim.claimToken);
    console.error(`[DailyChampion] 发送邮件失败:`, error);
    return false;
  }

  sentPendingMark.set(pendingMarkKey, { userId: claim.userId, claimToken: claim.claimToken });
  try {
    markDailyChampionNotified(today, claim.userId, claim.claimToken);
    sentPendingMark.delete(pendingMarkKey);
  } catch (error) {
    // 邮件已由服务商接收，保留认领与待落库标记，下次仅重试落库而不重发邮件
    console.error(`[DailyChampion] 标记冠军通知状态失败:`, error);
    return false;
  }
  console.log(`[DailyChampion] ${today} 冠军邮件已由服务商接收`);
  return true;
}
