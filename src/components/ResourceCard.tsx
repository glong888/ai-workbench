import { Layers3, WalletCards, ChevronDown, LoaderCircle, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Account, AdapterName, CodexSnapshot, GlmCodingSnapshot } from "@/lib/types";
import { Sub2ApiUsage } from "@/components/Sub2ApiUsage";
import { QuotaForecast } from "@/components/QuotaForecast";
import { WeeklyQuotaReset } from "@/components/WeeklyQuotaReset";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import { planLabel } from "@/lib/codex-week";
import {
  computeQuotaForecast,
  cycleFromDurationMinutes,
  MONTHLY_CYCLE,
  WEEKLY_CYCLE,
  type QuotaForecast as QuotaForecastData,
} from "@/lib/quota-forecast";
import { accountSample } from "@/lib/resources";

export const adapterLabels: Record<AdapterName, string> = { sub2api: "Sub2API", glmcoding: "GLM Coding Plan", opencodego: "OpenCode Go", newapi: "New API", oneapi: "One API", manual: "手动", codex: "ChatGPT · Codex", deepseek: "DeepSeek 官方" };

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

export interface AccountPlanForecast {
  key: string;
  windowLabel: string;
  forecast: QuotaForecastData;
}

function usedFromRemaining(remaining: number | null | undefined): number | null {
  return remaining == null || !Number.isFinite(remaining) ? null : 100 - remaining;
}

function glmMcpUsedPercent(mcp: GlmCodingSnapshot["mcp"] | undefined): number | null {
  if (!mcp) return null;
  if (mcp.total != null && mcp.total > 0) {
    if (mcp.used != null && Number.isFinite(mcp.used)) return (mcp.used / mcp.total) * 100;
    if (mcp.remaining != null && Number.isFinite(mcp.remaining)) return ((mcp.total - mcp.remaining) / mcp.total) * 100;
  }
  return mcp.usedPercent ?? null;
}

function freshAccountSampledAt(account: Account): string | null {
  const sample = accountSample(account);
  const syncStatus = sample?.status;
  if (syncStatus === "error" || syncStatus === "stale") return null;
  const sampledAt = sample && "sampledAt" in sample ? sample.sampledAt : account.usage?.updatedAt;
  return sampledAt ?? null;
}

export function accountPlanForecasts(account: Account, now: number): AccountPlanForecast[] {
  const sampledAt = freshAccountSampledAt(account);
  if (!sampledAt) return [];

  const results: AccountPlanForecast[] = [];
  const push = (key: string, windowLabel: string, forecast: QuotaForecastData | null) => {
    if (forecast) results.push({ key, windowLabel, forecast });
  };

  if (account.adapter === "glmcoding") {
    const snapshot = account.glmCodingUsage?.snapshot;
    push("glm-weekly", "周额度", computeQuotaForecast({
      usedPercent: snapshot?.weekly?.usedPercent,
      resetAt: snapshot?.weekly?.resetAt,
      sampledAt,
      now,
      cycle: WEEKLY_CYCLE,
    }));
    push("glm-mcp", "MCP 额度", computeQuotaForecast({
      usedPercent: glmMcpUsedPercent(snapshot?.mcp),
      resetAt: snapshot?.mcp?.resetAt,
      sampledAt,
      now,
      cycle: MONTHLY_CYCLE,
    }));
  } else if (account.adapter === "opencodego" && account.usage?.source !== "manual") {
    const usage = account.usage;
    push("opencodego-weekly", "本周额度", computeQuotaForecast({
      usedPercent: usage?.weeklyPercent,
      resetAt: usage?.weeklyResetAt,
      sampledAt,
      now,
      cycle: WEEKLY_CYCLE,
    }));
    push("opencodego-monthly", "本月额度", computeQuotaForecast({
      usedPercent: usedFromRemaining(usage?.planRemainingQuota),
      resetAt: usage?.planResetAt,
      sampledAt,
      now,
      cycle: MONTHLY_CYCLE,
    }));
  } else if (account.adapter === "codex" && account.codexUsage?.snapshot?.limits.length) {
    for (const { id, name, primary, secondary } of account.codexUsage.snapshot.limits) {
      [primary, secondary].forEach((window, index) => {
        if (!window) return;
        const cycle = cycleFromDurationMinutes(window.durationMinutes);
        if (!cycle) return;
        const baseLabel = codexWindowLabel(window.durationMinutes, index === 0 ? "主要额度窗口" : "次要额度窗口");
        const windowLabel = id === "codex" ? baseLabel : `${name ?? id} · ${baseLabel}`;
        push(`codex-${id}-${index}`, windowLabel, computeQuotaForecast({
          usedPercent: window.usedPercent,
          resetAt: window.resetAt,
          sampledAt,
          now,
          cycle,
        }));
      });
    }
  }

  return results;
}

function PlanBar({ label, remaining, resetAt, valueLabel, detailedReset = false, weeklyReset, forecast }: {
  label: string; remaining: number | null; resetAt: string | null; valueLabel?: string; detailedReset?: boolean; weeklyReset?: WeeklyReset; forecast?: QuotaForecastData | null;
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
    {forecast && <QuotaForecast forecast={forecast} variant="compact" />}
  </div>;
}

function remainingPercent(used: number | null | undefined) {
  return used == null ? null : Math.max(0, 100 - used);
}

function GlmWindows({ snapshot, weeklyReset }: { snapshot: GlmCodingSnapshot | null | undefined; weeklyReset?: WeeklyReset }) {
  const { fiveHour, weekly, mcp } = snapshot ?? {};
  const remaining = mcp?.remaining != null && mcp.total != null && mcp.total > 0 ? mcp.remaining / mcp.total * 100 : remainingPercent(mcp?.usedPercent);
  const mcpLabel = mcp?.remaining == null ? undefined : `剩 ${mcp.remaining.toLocaleString("zh-CN")}${mcp.total == null ? "" : ` / ${mcp.total.toLocaleString("zh-CN")}`} 次`;
  const weeklyForecast = weeklyReset ? computeQuotaForecast({
    usedPercent: weekly?.usedPercent,
    resetAt: weekly?.resetAt,
    sampledAt: weeklyReset.sampledAt,
    now: weeklyReset.now,
    cycle: WEEKLY_CYCLE,
  }) : null;
  const mcpForecast = weeklyReset ? computeQuotaForecast({
    usedPercent: glmMcpUsedPercent(mcp),
    resetAt: mcp?.resetAt,
    sampledAt: weeklyReset.sampledAt,
    now: weeklyReset.now,
    cycle: MONTHLY_CYCLE,
  }) : null;
  return <div className="resource-windows">
    <PlanBar detailedReset label="5 小时额度" remaining={remainingPercent(fiveHour?.usedPercent)} resetAt={fiveHour?.resetAt ?? null} valueLabel={snapshot && !fiveHour ? "未返回" : undefined} />
    <PlanBar detailedReset label="周额度" remaining={remainingPercent(weekly?.usedPercent)} resetAt={weekly?.resetAt ?? null} valueLabel={snapshot && !weekly ? "未返回" : undefined} weeklyReset={weeklyReset} forecast={weeklyForecast} />
    <PlanBar detailedReset label="MCP 额度" remaining={remaining} resetAt={mcp?.resetAt ?? null} valueLabel={mcpLabel ?? (snapshot && !mcp ? "未返回" : undefined)} forecast={mcpForecast} />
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
  const hidden = useAmountsHidden();
  if (!snapshot || !snapshot.limits.length) {
    return <p className="resource-sub">尚未同步服务器额度。Linux 或 Windows 电脑可使用「Codex 额度」，本卡片如不需要可在下方归档。</p>;
  }
  const credits = snapshot.credits;
  const creditsNum = Number(credits?.balance);
  const showCredits = Boolean(credits?.unlimited) || (Number.isFinite(creditsNum) && creditsNum > 0);
  const balance = credits?.unlimited ? "不限额" : `${credits?.balance} 积分`;
  return <>
    {snapshot.limits.map(({ id, name, primary, secondary }) => <div key={id} className="codex-quota-group">
      {id !== "codex" && <div className="resource-sub">{name ?? id}</div>}
      <div className="resource-windows">
        {[primary, secondary].map((window, index) => {
          if (!window) return null;
          const cycle = cycleFromDurationMinutes(window.durationMinutes);
          const forecast = weeklyReset && cycle ? computeQuotaForecast({
            usedPercent: window.usedPercent,
            resetAt: window.resetAt,
            sampledAt: weeklyReset.sampledAt,
            now: weeklyReset.now,
            cycle,
          }) : null;
          return <PlanBar key={index} detailedReset
            label={codexWindowLabel(window.durationMinutes, index === 0 ? "主要额度窗口" : "次要额度窗口")}
            remaining={remainingPercent(window.usedPercent)} resetAt={window.resetAt}
            weeklyReset={window.durationMinutes === 10_080 ? weeklyReset : undefined}
            forecast={forecast} />;
        })}
      </div>
    </div>)}
    {showCredits && !hidden && <dl className="resource-metrics"><div><dt>ChatGPT 用量积分</dt><dd>{balance}</dd></div></dl>}
  </>;
}

export function ResourceCard({ account, onRefresh, refreshing = false, balanceOnly = false, weeklyResetNow, children }: {
  account: Account; onRefresh: (account: Account) => void; refreshing?: boolean; balanceOnly?: boolean; weeklyResetNow?: number; children?: ReactNode;
}) {
  const [detailsLoaded, setDetailsLoaded] = useState(false);
  const hidden = useAmountsHidden();
  const showQuota = (value?: number | null) => hidden && value != null ? amountMask : displayQuota(value ?? null, account.quotaPerUnit, account.currency);
  const usage = account.usage;
  const isSub2Api = account.adapter === "sub2api";
  const sub2apiUsage = account.sub2apiUsage;
  const isGlm = account.adapter === "glmcoding";
  const glm = account.glmCodingUsage;
  const isCodex = account.adapter === "codex";
  const codex = account.codexUsage;
  const sample = accountSample(account);
  const isDeepSeek = account.adapter === "deepseek";
  const isPlanWindow = usage?.source !== "manual" && account.adapter === "opencodego";
  const syncStatus = sample?.status;
  const status = syncStatus === "error" ? "error" : syncStatus === "stale" || syncStatus === "partial" ? "stale" : "";
  const statusLabel = account.adapter === "manual" && status === "stale" ? "上次手动录入，余额和剩余次数可能已过期" : status === "error" ? "同步失败" : status === "stale" ? "数据不完整" : usage?.source === "manual" ? "手动录入" : usage?.source === "estimate" ? "估算" : syncStatus ? "更新于" : "等待同步";
  const sampledAt = sample && "sampledAt" in sample ? sample.sampledAt : usage?.updatedAt;
  const weeklyReset = weeklyResetNow === undefined ? undefined : { now: weeklyResetNow, sampledAt: freshAccountSampledAt(account) };
  const opencodeWeeklyForecast = isPlanWindow && weeklyReset ? computeQuotaForecast({
    usedPercent: usage?.weeklyPercent,
    resetAt: usage?.weeklyResetAt,
    sampledAt: weeklyReset.sampledAt,
    now: weeklyReset.now,
    cycle: WEEKLY_CYCLE,
  }) : null;
  const opencodeMonthlyForecast = isPlanWindow && weeklyReset ? computeQuotaForecast({
    usedPercent: usedFromRemaining(usage?.planRemainingQuota),
    resetAt: usage?.planResetAt,
    sampledAt: weeklyReset.sampledAt,
    now: weeklyReset.now,
    cycle: MONTHLY_CYCLE,
  }) : null;
  const codexTier = codex?.snapshot?.tier;
  const SourceIcon = isCodex || isGlm || isPlanWindow ? Layers3 : WalletCards;
  const tier = isCodex ? codexTier && planLabel(codexTier) : isGlm ? glm?.snapshot?.tier : usage?.planTier;
  return <article id={`account-${account.id}`} className="resource-card" aria-label={account.name} data-ag-spotlight="">
    <div className="resource-top">
      <div className="resource-identity"><SourceIcon size={20} aria-hidden="true" />
        <div><h3 className="resource-name">{account.name}</h3><div className="resource-sub">{adapterLabels[account.adapter]}{tier ? ` · ${tier}` : ""}</div></div>
      </div>
      {account.adapter !== "manual" && <button type="button" className="icon-button" data-ag-label="刷新" onClick={() => onRefresh(account)} title={refreshing ? "正在刷新" : "刷新用量"} aria-label={`刷新 ${account.name} 用量`} disabled={refreshing} aria-busy={refreshing}>{refreshing ? <LoaderCircle size={15} className="sync-spinner" /> : <RefreshCw size={15} />}</button>}
    </div>
    {isSub2Api ? <Sub2ApiUsage usage={sub2apiUsage} balanceOnly={balanceOnly} /> : isGlm ? <GlmWindows snapshot={glm?.snapshot} weeklyReset={weeklyReset} /> : isCodex ? <CodexWindows snapshot={codex?.snapshot} weeklyReset={weeklyReset} /> : isPlanWindow ? (
      <div className="resource-windows">
        <PlanBar label="5 小时窗口" remaining={remainingPercent(usage?.rollingPercent)} resetAt={usage?.rollingResetAt ?? null} />
        <PlanBar label="本周额度" remaining={remainingPercent(usage?.weeklyPercent)} resetAt={usage?.weeklyResetAt ?? null} weeklyReset={weeklyReset} forecast={opencodeWeeklyForecast} />
        <PlanBar label="本月额度" remaining={usage?.planRemainingQuota ?? null} resetAt={usage?.planResetAt ?? null} forecast={opencodeMonthlyForecast} />
      </div>
    ) : isDeepSeek ? (
      <dl className="resource-metrics">
        <div><dt>当前总余额</dt><dd>{showQuota(usage?.balanceQuota)}</dd></div>
        {!balanceOnly && usage?.planRemainingQuota != null && usage.planRemainingQuota > 0 && (
          <div><dt>其中赠金</dt><dd>{showQuota(usage.planRemainingQuota)}</dd></div>
        )}
        {!balanceOnly && usage?.consumedQuota != null && (
          <div><dt>今日余额减少</dt><dd>{showQuota(usage.consumedQuota)}</dd></div>
        )}
      </dl>
    ) : (
      <dl className="resource-metrics">
        <div><dt>当前余额</dt><dd>{showQuota(usage?.balanceQuota)}</dd></div>
        <div><dt>今日消耗</dt><dd>{showQuota(usage?.consumedQuota)}</dd></div>
        {usage?.planRemainingQuota != null && <div><dt>套餐剩余</dt><dd>{showQuota(usage.planRemainingQuota)}</dd></div>}
      </dl>
    )}
    <div className="resource-footer">
      <span className={`resource-status ${status}`}>
        {statusLabel}{sampledAt && (status !== "error" || (sample && "snapshot" in sample && sample.snapshot)) && <>{status === "error" ? " · 上次成功 " : statusLabel === "更新于" ? " " : " · "}<time dateTime={sampledAt}>{new Date(sampledAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time></>}
      </span>
      {!isPlanWindow && !isGlm && usage?.planResetAt && <span>{formatReset(usage.planResetAt)}</span>}
    </div>
    {children && <details className="resource-details" onToggle={(event) => { if (event.currentTarget.open) setDetailsLoaded(true); }}>
      <summary>明细与管理 <ChevronDown size={14} aria-hidden="true" /></summary>
      {detailsLoaded && <div className="resource-detail-body">{children}</div>}
    </details>}
  </article>;
}
