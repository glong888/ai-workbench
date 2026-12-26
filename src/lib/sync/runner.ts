import { randomUUID } from "node:crypto";
import { getAccount, getCredential, beginSyncRun, finishSyncRun, acquireSyncLock, releaseSyncLock, upsertDailyUsage, addUsageSample, dailyUsageBaseline, updateCapabilities, markDailyUsageStatus, saveSub2ApiUsage, markSub2ApiUsageError, saveGlmCodingUsage, markGlmCodingUsageError, saveCodexUsage, markCodexUsageError } from "@/db/repositories";
import { hasGlmUsageHistory, saveGlmUsageDays } from "@/db/usage-analytics";
import { readCodexUsage } from "@/lib/adapters/codex";
import { fetchGlmCodingModelUsage } from "@/lib/adapters/glmcoding";
import { getAdapter } from "@/lib/adapters/registry";
import { sanitizeAdapterError } from "@/lib/adapters/newapi";
import { todayInTimezone, nowIso } from "@/lib/time";
import { syncUsageAnalytics } from "@/lib/sync/usage-analytics";
import { ANALYTICS_TIMEZONE, shiftUsageDate } from "@/lib/usage-analytics";

export interface SyncOutcome {
  status: "ok" | "partial" | "error" | "busy";
  message: string;
}

export async function syncAccount(accountId: number, trigger: "manual" | "worker" | "probe" = "manual"): Promise<SyncOutcome> {
  let account = getAccount(accountId);
  if (!account || account.kind !== "relay" || account.adapter === "manual") return { status: "error", message: "找不到可自动同步的中转站账户" };
  const lockOwner = randomUUID();
  if (!acquireSyncLock(accountId, 90, lockOwner)) return { status: "busy", message: "该账户正在同步" };
  let runId: number | null = null;
  let secret: string | undefined;
  try {
    const current = getAccount(accountId);
    if (!current || current.kind !== "relay" || current.adapter === "manual") return { status: "error", message: "找不到可自动同步的中转站账户" };
    account = current;
    runId = beginSyncRun(accountId, trigger);
    if (account.adapter === "codex") {
      const snapshot = await readCodexUsage(accountId);
      const capabilities = { account: true, plan: snapshot.limits.length > 0, credits: snapshot.credits !== null };
      const status = capabilities.plan || capabilities.credits ? "ok" : "partial";
      saveCodexUsage(accountId, snapshot, status, nowIso());
      finishSyncRun(runId, status, null, capabilities);
      return { status, message: status === "ok" ? "Codex 用量已同步" : "已连接 Codex，账户未返回额度或积分余额" };
    }
    const credential = getCredential(accountId);
    if (!credential) throw new Error("未配置账户访问凭据");
    secret = credential.secret;
    const adapter = getAdapter(account.adapter);
    const result = await adapter.fetchUsage(account, secret);
    if (result.glmCoding) {
      const sampledAt = nowIso();
      const { fiveHour, weekly, mcp } = result.glmCoding;
      const status = fiveHour && weekly && mcp ? "ok" : "partial";
      saveGlmCodingUsage(accountId, result.glmCoding, status, sampledAt);
      updateCapabilities(accountId, result.capabilities, null, sampledAt);
      // Best-effort sync of GLM daily token/request totals; never breaks quota sync on upstream changes.
      try {
        const analyticsToday = todayInTimezone(ANALYTICS_TIMEZONE);
        const start = shiftUsageDate(analyticsToday, hasGlmUsageHistory(accountId) ? -6 : -29);
        const usageDays = await fetchGlmCodingModelUsage(secret, start, analyticsToday);
        if (usageDays?.length) saveGlmUsageDays(accountId, usageDays, sampledAt);
      } catch {
        // Quota snapshot already saved; ignore optional model-usage sync errors.
      }
      finishSyncRun(runId, status, null, result.capabilities);
      return { status, message: status === "ok" ? "GLM 套餐额度已同步" : "GLM 套餐已同步，部分额度未返回" };
    }
    if (result.sub2api) {
      const sampledAt = nowIso();
      const status = result.sub2api.today ? "ok" : "partial";
      saveSub2ApiUsage(accountId, result.sub2api, status, sampledAt);
      updateCapabilities(accountId, result.capabilities, null, sampledAt);
      // Analytics failures do not discard a valid snapshot or change worker backoff behavior.
      const history = await syncUsageAnalytics(account, secret).catch(() => "unavailable");
      const syncStatus = status === "ok" && history === "ok" ? "ok" : "partial";
      const message = status === "ok" ? "Sub2API 用量已同步" : "已同步，站点未返回今日用量";
      finishSyncRun(runId, syncStatus, null, result.capabilities);
      return { status: syncStatus, message: message + (history === "ok" ? "" : history === "partial" ? "；部分模型明细未同步" : "；历史用量暂不可用") };
    }

    const usageDate = todayInTimezone();
    const baseline = dailyUsageBaseline(accountId, usageDate);

    let consumed = result.consumedToday;
    let source = "stat";
    // Prefer the cumulative counter: a top-up hides spending in the balance.
    if (consumed === null && baseline?.usedQuota !== null && baseline?.usedQuota !== undefined && result.usedQuota !== null) {
      const difference = result.usedQuota - baseline.usedQuota;
      if (difference >= 0) {
        consumed = difference;
        source = "estimate";
      }
    }
    if (consumed === null && baseline?.balanceQuota !== null && baseline?.balanceQuota !== undefined && result.balanceQuota !== null) {
      const difference = baseline.balanceQuota - result.balanceQuota;
      if (difference >= 0) {
        consumed = difference;
        source = "estimate";
      }
    }
    if (result.rollingPercent != null || result.weeklyPercent != null || (account.adapter === "opencodego" && result.planRemainingQuota !== null)) source = "plan_window";
    else if (account.adapter === "deepseek" && consumed === null && result.balanceQuota !== null) source = "balance";
    else if (consumed === null) source = "unknown";

    const status = source === "plan_window" || (account.adapter === "deepseek" && result.balanceQuota !== null)
      ? "ok"
      : (result.consumedToday === null || result.unavailable?.length ? "partial" : "ok");

    upsertDailyUsage({
      accountId,
      usageDate,
      consumedQuota: consumed,
      balanceQuota: result.balanceQuota,
      planRemainingQuota: result.planRemainingQuota,
      planResetAt: result.planResetAt,
      rollingPercent: result.rollingPercent ?? null,
      rollingResetAt: result.rollingResetAt ?? null,
      weeklyPercent: result.weeklyPercent ?? null,
      weeklyResetAt: result.weeklyResetAt ?? null,
      planTier: result.planTier ?? null,
      source,
      status,
    });
    addUsageSample(accountId, result.balanceQuota, result.usedQuota);
    updateCapabilities(
      accountId,
      result.capabilities,
      result.quotaPerUnit,
      nowIso(),
      account.adapter === "deepseek" && result.currency ? result.currency : undefined,
    );
    finishSyncRun(runId, status, null, result.capabilities);
    const message = account.adapter === "deepseek"
      ? "DeepSeek 官方余额已同步"
      : status === "ok"
        ? "同步完成"
        : `账户已更新，${result.unavailable?.join("、") || "今日统计"}暂不可用`;
    return { status, message };
  } catch (error) {
    const message = sanitizeAdapterError(error, secret);
    if (account.adapter === "sub2api") markSub2ApiUsageError(accountId);
    else if (account.adapter === "glmcoding") markGlmCodingUsageError(accountId);
    else if (account.adapter === "codex") markCodexUsageError(accountId);
    else markDailyUsageStatus(accountId, "error");
    if (runId !== null) finishSyncRun(runId, "error", message, account.capabilities);
    return { status: "error", message };
  } finally {
    releaseSyncLock(accountId, lockOwner);
  }
}
