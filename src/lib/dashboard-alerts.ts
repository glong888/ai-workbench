import { quotaIsStale } from "@/lib/codex-connector";
import { dshReportIsStale } from "@/lib/dsh-connector";
import { nextRenewal, budgetMetrics, buildUnifiedCnySummary, type MonthBill } from "@/lib/finance";
import { piReportIsStale } from "@/lib/pi-connector";
import { accountSample, planAdapters, type Resources } from "@/lib/resources";
import { quotaSnapshotStale, quotaSyncLabel, STALE_MEMBER_MS, type HomeSharedQuotaSummary } from "@/lib/shared-quota";
import type { Account, CodexQuotaWindow, Subscription } from "@/lib/types";
import { shiftUsageDate } from "@/lib/usage-analytics";
import { workbuddyReportIsStale } from "@/lib/workbuddy-connector";

type Severity = "urgent" | "warning" | "info";
export interface DashboardAlert {
  id: string; title: string; detail: string; severity: Severity; href: string;
}

export function upcomingRenewals(subscriptions: Subscription[], today: string) {
  if (!today) return [];
  const end = shiftUsageDate(today, 14);
  return subscriptions.map((item) => ({ ...item, renewDate: nextRenewal(item, today) }))
    .filter(({ archivedAt, renewDate }) => !archivedAt && renewDate && renewDate >= today && renewDate <= end)
    .sort((a, b) => a.renewDate!.localeCompare(b.renewDate!) || a.id - b.id);
}

type Limit = Pick<CodexQuotaWindow, "usedPercent" | "resetAt"> | null | undefined;

function lowWindow(window: Limit, now: number) {
  return window?.usedPercent != null && window.usedPercent >= 90 && (!window.resetAt || Date.parse(window.resetAt) > now);
}

function accountAlert(account: Account, now: number): DashboardAlert | null {
  const sample = accountSample(account);
  if (!sample || account.archivedAt) return null;
  const issue = (severity: Severity, detail: string) => ({ id: `account:${account.id}`, title: account.name, href: `#account-${account.id}`, severity, detail });
  if (sample.status === "error") return issue("urgent", "同步失败，请刷新账户");
  if (sample.status === "stale") return issue("warning", "数据已过期");
  const sampledAt = "sampledAt" in sample ? sample.sampledAt : sample.updatedAt;
  if (sampledAt && quotaIsStale(sampledAt, now) && account.adapter !== "manual") return issue("warning", "超过 24 小时未更新");

  const glm = account.glmCodingUsage?.snapshot;
  const go = account.usage;
  const low = account.adapter === "glmcoding" ? [glm?.fiveHour, glm?.weekly].some((w) => lowWindow(w, now))
    : account.adapter === "codex" ? account.codexUsage?.snapshot?.limits.some(({ primary, secondary }) => lowWindow(primary, now) || lowWindow(secondary, now))
    : account.adapter === "opencodego" && go && go.source !== "manual" && (
      lowWindow({ usedPercent: go.rollingPercent, resetAt: go.rollingResetAt }, now) ||
      lowWindow({ usedPercent: go.weeklyPercent, resetAt: go.weeklyResetAt }, now) ||
      (go.planRemainingQuota !== null && go.planRemainingQuota <= 10 && (!go.planResetAt || Date.parse(go.planResetAt) > now))
    );
  if (low) return issue("warning", "有额度窗口剩余不超过 10%");
  const balance = account.adapter === "sub2api" ? account.sub2apiUsage?.snapshot?.walletBalance : account.usage?.balanceQuota;
  if (!planAdapters.includes(account.adapter) && balance != null && balance <= 0) return issue("urgent", "余额已用尽");
  if (sample.status === "partial") return issue("info", "部分数据未返回");
  return null;
}

function poolAlert(pool: HomeSharedQuotaSummary, now: number): DashboardAlert | null {
  const issue = (severity: Severity, detail: string) => ({ id: `pool:${pool.poolId}`, title: pool.poolName, href: `/ai/quota?pool=${pool.poolId}`, severity, detail });
  const { lastSyncedAt, tokenActive } = pool;
  const pending = !tokenActive || !lastSyncedAt || now - Date.parse(lastSyncedAt) > STALE_MEMBER_MS;
  const updates: string[] = [];
  const low: string[] = [];
  if (pending) updates.push(quotaSyncLabel(lastSyncedAt, tokenActive, now));
  else if (pool.collection?.usage === "partial") updates.push("本机用量读取不完整，等待补传");
  for (const [label, window] of [["5 小时", pool.active5h], ["周", pool.activeWeekly]] as const) {
    if (!window || Date.parse(window.resetAt) <= now) {
      const state = pool.collection?.[label === "周" ? "weekly" : "5h"];
      if (!pending && state !== "not-returned") updates.push(`${label}额度暂无快照`);
    } else if (quotaSnapshotStale(window.sampledAt, now)) {
      updates.push(`${label}额度快照已过期`);
    } else if (window.remainingPercent <= 15) {
      low.push(`${label}额度剩 ${window.remainingPercent}%`);
    }
  }
  if (!low.length && !updates.length) return null;
  const severity = !tokenActive && lastSyncedAt ? "urgent" : low.length || (pending && lastSyncedAt) ? "warning" : "info";
  return issue(severity, [...low, ...updates].join(" · "));
}

export function dashboardAlerts(data: Resources, now: number, bill: MonthBill | null, dueSoon: Subscription[]) {
  const alerts: DashboardAlert[] = [];
  for (const account of data.accounts) {
    const alert = accountAlert(account, now);
    if (alert) alerts.push(alert);
  }
  for (const pool of data.sharedQuotas) {
    const alert = poolAlert(pool, now);
    if (alert) alerts.push(alert);
  }
  const local = (id: string, title: string, detail: string) => alerts.push({ id: `local:${id}`, title, detail, severity: "warning", href: `/ai/${id}-connector` });
  const codex = data.personalCodex?.report;
  if (codex) {
    if (quotaIsStale(codex.sampledAt, now)) local("codex", "个人 Codex", "快照已过期");
    else if (codex.quota.limits.some(({ primary, secondary }) => lowWindow(primary, now) || lowWindow(secondary, now))) {
      local("codex", "个人 Codex", "有额度窗口剩余不超过 10%");
    }
  }
  const stale = "超过 24 小时未更新";
  if (data.personalWorkbuddy && workbuddyReportIsStale(data.personalWorkbuddy.report.sampledAt, now)) local("workbuddy", "WorkBuddy", stale);
  if (data.personalDsh && dshReportIsStale(data.personalDsh.report.sampledAt, now)) local("dsh", "DeepSeek Harness", stale);
  if (data.personalPi && piReportIsStale(data.personalPi.report.sampledAt, now)) local("pi", "Pi Agent", stale);

  if (bill) {
    const { cost, budgetMinor, partial } = buildUnifiedCnySummary(bill);
    const { state } = budgetMetrics(cost, budgetMinor, partial);
    if (state === "over" || state === "limit" || state === "near") {
      const detail = state === "over" ? "已超出预算" : state === "limit" ? "已达预算" : "已用至少 80%";
      alerts.push({ id: "budget", title: "本月预算", severity: state === "near" ? "warning" : "urgent", detail: partial ? `数据待补齐 · ${state === "near" ? detail : state === "limit" ? "已记录花费至少达到预算" : "已记录花费已超出预算"}` : detail, href: "#monthly-bill" });
    }
    for (const item of dueSoon) {
      const days = (Date.parse(item.renewDate!) - Date.parse(bill.today)) / 86_400_000;
      if (days < 0 || days > 3) continue;
      const when = days === 0 ? "今天" : days === 1 ? "明天" : `${days} 天后`;
      alerts.push({ id: `renew:${item.id}`, title: item.name, severity: days === 0 ? "warning" : "info",
        detail: `${when}${item.autoRenew ? "自动续费" : "到期"}`, href: "/finance#subscriptions" });
    }
  }
  const priority = { urgent: 0, warning: 1, info: 2 };
  return alerts.sort((a, b) => priority[a.severity] - priority[b.severity]);
}
