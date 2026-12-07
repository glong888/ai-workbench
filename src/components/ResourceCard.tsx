import { ChevronDown, LoaderCircle, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Account, AdapterName, CodexSnapshot, GlmCodingSnapshot } from "@/lib/types";
import { Sub2ApiUsage } from "@/components/Sub2ApiUsage";
import { WeeklyQuotaReset } from "@/components/WeeklyQuotaReset";

const adapterLabels: Record<AdapterName, string> = { sub2api: "Sub2API", glmcoding: "GLM Coding Plan", opencodego: "OpenCode Go", newapi: "New API", oneapi: "One API", manual: "手动", codex: "ChatGPT · Codex", deepseek: "DeepSeek 官方" };

function displayQuota(value: number | null, quotaPerUnit: number | null, currency: string): string {
  if (value === null) return "未知";
  if (quotaPerUnit && quotaPerUnit > 0) return `${currency} ${(value / quotaPerUnit).toFixed(2)}`;
  return `${value.toLocaleString()} units`;
}

function formatReset(iso: string | null): string {
  if (!iso) return "未知";
  const date = new Date(iso);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? `重置 ${date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
    : `重置 ${date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })}`;
}

type WeeklyReset = { now: number; sampledAt: string | null };

function PlanBar({ label, remaining, resetAt, valueLabel, detailedReset = false, weeklyReset }: {
  label: string; remaining: number | null; resetAt: string | null; valueLabel?: string; detailedReset?: boolean; weeklyReset?: WeeklyReset;
}) {
  const tone = remaining == null ? "" : remaining <= 10 ? " critical" : remaining <= 30 ? " warning" : "";
  const resetLabel = resetAt && detailedReset
    ? `重置 ${new Date(resetAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
    : formatReset(resetAt);
  return <div className="plan-row">
    <div className="plan-row-head"><span className="plan-label">{label}</span><strong className={`plan-percent${tone}`}>{valueLabel ?? (remaining == null ? "未知" : `剩 ${remaining.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%`)}</strong></div>
    {remaining !== null && <div className="plan-bar" aria-hidden="true"><div className={`plan-bar-fill${tone}`} style={{ width: `${Math.min(100, remaining)}%` }} /></div>}
    {weeklyReset ? <WeeklyQuotaReset resetAt={resetAt} remaining={remaining} {...weeklyReset} />
      : resetAt && <time className="plan-row-foot" dateTime={resetAt}>{resetLabel}</time>}
  </div>;
}

function remainingPercent(used: number | null | undefined) {
  return used == null ? null : Math.max(0, 100 - used);
}

function GlmWindows({ snapshot, weeklyReset }: { snapshot: GlmCodingSnapshot | null | undefined; weeklyReset?: WeeklyReset }) {
  const { fiveHour, weekly, mcp } = snapshot ?? {};
  const remaining = mcp?.remaining != null && mcp.total != null && mcp.total > 0 ? mcp.remaining / mcp.total * 100 : remainingPercent(mcp?.usedPercent);
  const mcpLabel = mcp?.remaining == null ? undefined : `剩 ${mcp.remaining.toLocaleString("zh-CN")}${mcp.total == null ? "" : ` / ${mcp.total.toLocaleString("zh-CN")}`} 次`;
  return <div className="resource-windows">
    <PlanBar detailedReset label="5 小时额度" remaining={remainingPercent(fiveHour?.usedPercent)} resetAt={fiveHour?.resetAt ?? null} valueLabel={snapshot && !fiveHour ? "未返回" : undefined} />
    <PlanBar detailedReset label="周额度" remaining={remainingPercent(weekly?.usedPercent)} resetAt={weekly?.resetAt ?? null} valueLabel={snapshot && !weekly ? "未返回" : undefined} weeklyReset={weeklyReset} />
    <PlanBar detailedReset label="MCP 额度" remaining={remaining} resetAt={mcp?.resetAt ?? null} valueLabel={mcpLabel ?? (snapshot && !mcp ? "未返回" : undefined)} />
  </div>;
}

function codexWindowLabel(minutes: number | null, fallback: string) {
  if (minutes === null) return fallback;
  if (minutes === 7 * 24 * 60) return "周额度";
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)} 天额度`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时额度`;
  return `${minutes} 分钟额度`;
}

function CodexWindows({ snapshot, weeklyReset }: { snapshot: CodexSnapshot | null | undefined; weeklyReset?: WeeklyReset }) {
  if (!snapshot || !snapshot.limits.length) {
    return <p className="resource-sub">尚未同步服务器额度。Windows 电脑请直接使用「Codex 本机同步」，本卡片如不需要可在下方归档。</p>;
  }
  const credits = snapshot.credits;
  const creditsNum = Number(credits?.balance);
  const showCredits = Boolean(credits?.unlimited) || (Number.isFinite(creditsNum) && creditsNum > 0);
  const balance = credits?.unlimited ? "不限额" : `${credits?.balance} 积分`;
  return <>
    {snapshot.limits.map(({ id, name, primary, secondary }) => <div key={id} className="codex-quota-group">
      {id !== "codex" && <div className="resource-sub">{name ?? id}</div>}
      <div className="resource-windows">
        {[primary, secondary].map((window, index) => window && <PlanBar key={index} detailedReset
          label={codexWindowLabel(window.durationMinutes, index === 0 ? "主要额度窗口" : "次要额度窗口")}
          remaining={remainingPercent(window.usedPercent)} resetAt={window.resetAt}
          weeklyReset={window.durationMinutes === 10_080 ? weeklyReset : undefined} />)}
      </div>
    </div>)}
    {showCredits && <dl className="resource-metrics"><div><dt>ChatGPT 用量积分</dt><dd>{balance}</dd></div></dl>}
  </>;
}

export function ResourceCard({ account, onRefresh, refreshing = false, balanceOnly = false, weeklyResetNow, children }: {
  account: Account; onRefresh: (account: Account) => void; refreshing?: boolean; balanceOnly?: boolean; weeklyResetNow?: number; children?: ReactNode;
}) {
  const [detailsLoaded, setDetailsLoaded] = useState(false);
  const usage = account.usage;
  const isSub2Api = account.adapter === "sub2api";
  const sub2apiUsage = account.sub2apiUsage;
  const isGlm = account.adapter === "glmcoding";
  const glm = account.glmCodingUsage;
  const isCodex = account.adapter === "codex";
  const codex = account.codexUsage;
  const hasSnapshot = isCodex || isGlm || isSub2Api;
  const snapshotUsage = isCodex ? codex : isGlm ? glm : sub2apiUsage;
  const isDeepSeek = account.adapter === "deepseek";
  const isPlanWindow = usage?.source !== "manual" && account.adapter === "opencodego";
  const syncStatus = hasSnapshot ? snapshotUsage?.status : usage?.status;
  const status = syncStatus === "error" ? "error" : syncStatus === "stale" || syncStatus === "partial" ? "stale" : "";
  const statusLabel = status === "error" ? "同步失败" : status === "stale" ? "数据不完整" : usage?.source === "manual" ? "手动录入" : usage?.source === "estimate" ? "估算" : syncStatus ? "更新于" : "等待同步";
  const sampledAt = hasSnapshot ? snapshotUsage?.sampledAt : usage?.updatedAt;
  const weeklyReset = weeklyResetNow === undefined ? undefined : { now: weeklyResetNow, sampledAt: status === "error" || syncStatus === "stale" ? null : sampledAt ?? null };
  const tier = isCodex ? codex?.snapshot?.tier : isGlm ? glm?.snapshot?.tier : usage?.planTier;
  return <article id={`account-${account.id}`} className={`resource-card${balanceOnly && (isSub2Api || isDeepSeek) ? " resource-wallet-compact" : ""}`} aria-label={account.name} data-ag-spotlight="">
    <div className="resource-top">
      <div><h3 className="resource-name">{account.name}</h3><div className="resource-sub">{adapterLabels[account.adapter]}{tier ? ` · ${tier}` : ""}</div></div>
      {account.adapter !== "manual" && <button type="button" className="icon-button" data-ag-label="刷新" onClick={() => onRefresh(account)} title={refreshing ? "正在刷新" : "刷新用量"} aria-label={`刷新 ${account.name} 用量`} disabled={refreshing} aria-busy={refreshing}>{refreshing ? <LoaderCircle size={15} className="sync-spinner" /> : <RefreshCw size={15} />}</button>}
    </div>
    {isSub2Api ? <Sub2ApiUsage usage={sub2apiUsage} balanceOnly={balanceOnly} /> : isGlm ? <GlmWindows snapshot={glm?.snapshot} weeklyReset={weeklyReset} /> : isCodex ? <CodexWindows snapshot={codex?.snapshot} weeklyReset={weeklyReset} /> : isPlanWindow ? (
      <div className="resource-windows">
        <PlanBar label="5 小时窗口" remaining={remainingPercent(usage?.rollingPercent)} resetAt={usage?.rollingResetAt ?? null} />
        <PlanBar label="本周额度" remaining={remainingPercent(usage?.weeklyPercent)} resetAt={usage?.weeklyResetAt ?? null} weeklyReset={weeklyReset} />
        <PlanBar label="本月额度" remaining={usage?.planRemainingQuota ?? null} resetAt={usage?.planResetAt ?? null} />
      </div>
    ) : isDeepSeek ? (
      <dl className="resource-metrics">
        <div><dt>当前总余额</dt><dd>{displayQuota(usage?.balanceQuota ?? null, account.quotaPerUnit, account.currency)}</dd></div>
        {!balanceOnly && usage?.planRemainingQuota != null && usage.planRemainingQuota > 0 && (
          <div><dt>其中赠金</dt><dd>{displayQuota(usage.planRemainingQuota, account.quotaPerUnit, account.currency)}</dd></div>
        )}
        {!balanceOnly && usage?.consumedQuota != null && (
          <div><dt>今日余额减少</dt><dd>{displayQuota(usage.consumedQuota, account.quotaPerUnit, account.currency)}</dd></div>
        )}
      </dl>
    ) : (
      <dl className="resource-metrics">
        <div><dt>当前余额</dt><dd>{displayQuota(usage?.balanceQuota ?? null, account.quotaPerUnit, account.currency)}</dd></div>
        <div><dt>今日消耗</dt><dd>{displayQuota(usage?.consumedQuota ?? null, account.quotaPerUnit, account.currency)}</dd></div>
        {usage?.planRemainingQuota != null && <div><dt>套餐剩余</dt><dd>{displayQuota(usage.planRemainingQuota, account.quotaPerUnit, account.currency)}</dd></div>}
      </dl>
    )}
    <div className="resource-footer">
      <span className={`resource-status ${status}`}>
        {statusLabel}{sampledAt && (status !== "error" || snapshotUsage?.snapshot) && <>{status === "error" ? " · 上次成功 " : statusLabel === "更新于" ? " " : " · "}<time dateTime={sampledAt}>{new Date(sampledAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time></>}
      </span>
      {!isPlanWindow && !isGlm && usage?.planResetAt && <span>{formatReset(usage.planResetAt)}</span>}
    </div>
    {children && <details className="resource-details" onToggle={(event) => { if (event.currentTarget.open) setDetailsLoaded(true); }}>
      <summary>明细与管理 <ChevronDown size={14} aria-hidden="true" /></summary>
      {detailsLoaded && <div className="resource-detail-body">{children}</div>}
    </details>}
  </article>;
}
