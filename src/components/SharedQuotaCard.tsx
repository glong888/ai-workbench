import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { formatQuotaTime } from "@/components/CodexQuota";
import { WeeklyQuotaReset } from "@/components/WeeklyQuotaReset";
import { useAmountsHidden } from "@/components/HomePrivacy";
import { modelPoolLabels, quotaSnapshotStale, quotaSyncLabel, type HomeSharedQuotaSummary } from "@/lib/shared-quota";

function fmtUsd(value: number) {
  if (value > 0 && value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

function fmtCny(usd: number, rate: number) {
  const cny = usd * rate;
  return cny >= 100 ? `¥${cny.toFixed(0)}` : `¥${cny.toFixed(1)}`;
}

function QuotaWindowBar({
  label,
  window,
  cnyRate,
  isSolo,
  now,
  weekly,
}: {
  label: string;
  window: HomeSharedQuotaSummary["active5h"];
  cnyRate: number;
  isSolo: boolean;
  now: number;
  weekly?: boolean;
}) {
  const hidden = useAmountsHidden();
  if (!window || Date.parse(window.resetAt) <= now) return <div className="plan-row-head">
    <span className="plan-label">{label}</span><span className="resource-status stale">暂无快照</span>
  </div>;
  const stale = quotaSnapshotStale(window.sampledAt, now);
  const tone = window.remainingPercent <= 15 ? " critical" : window.remainingPercent <= 35 ? " warning" : "";
  const costPair = !hidden && window.myCostUsd > 0 ? `${fmtUsd(window.myCostUsd)} (${fmtCny(window.myCostUsd, cnyRate)})` : "";
  const footText = isSolo
    ? costPair
      ? `本轮等效消耗 ${costPair}`
      : `本轮已用 ${window.usedPercent.toFixed(1)}%`
    : `${window.myAttributedQuotaPercent !== null ? `你约占 ${window.myAttributedQuotaPercent.toFixed(1)}%` : "你约占 未知"}${costPair ? ` · ${costPair}` : ""}`;
  return (
    <div className="plan-row">
      <div className="plan-row-head">
        <span className="plan-label">{label}</span>
        <strong className={`plan-percent${stale ? " warning" : tone}`}>{stale ? "上次剩" : "剩"} {window.remainingPercent.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%</strong>
      </div>
      {!stale && <div className="plan-bar" aria-hidden="true">
        <div className={`plan-bar-fill${tone}`} style={{ width: `${Math.min(100, Math.max(0, window.remainingPercent))}%` }} />
      </div>}
      {window.sampledAt && <time className={`resource-status${stale ? " stale" : ""}`} dateTime={window.sampledAt}>{stale ? "快照已过期" : "快照更新"} · {formatQuotaTime(window.sampledAt)}</time>}
      {!stale && <div className="plan-row-foot">{footText}</div>}
      {!weekly ? <time className="plan-row-foot" dateTime={window.resetAt}>{formatQuotaTime(window.resetAt)} 重置（北京时间）</time>
        : <WeeklyQuotaReset resetAt={window.resetAt} remaining={stale ? null : window.remainingPercent} sampledAt={window.sampledAt} now={now} />}
    </div>
  );
}

export function SharedQuotaCard({ pool, weeklyResetNow: now }: { pool: HomeSharedQuotaSummary; weeklyResetNow: number }) {
  const isSolo = pool.memberCount <= 1;
  const incomplete = !isSolo && Boolean((pool.active5h && !pool.active5h.isComplete) || (pool.activeWeekly && !pool.activeWeekly.isComplete));
  return (
    <article className="resource-card" aria-label={`${isSolo ? "个人 Gemini 额度" : "共享额度"} ${pool.poolName}`} data-ag-spotlight="">
      <div className="resource-top">
        <div>
          <h3 className="resource-name">{pool.poolName}</h3>
          <div className="resource-sub">
            {isSolo ? "Antigravity 个人独享" : "Antigravity 共享套餐"} · {modelPoolLabels[pool.modelPool]}
          </div>
        </div>
        <Link className="text-link" href={`/ai/quota?pool=${pool.poolId}`}>{isSolo ? "用量详情" : "分摊详情"} <ArrowUpRight size={14} /></Link>
      </div>
      <div className="resource-windows">
        <QuotaWindowBar label="5 小时额度" window={pool.active5h} cnyRate={pool.cnyRate} isSolo={isSolo} now={now} />
        <QuotaWindowBar label="周额度" window={pool.activeWeekly} cnyRate={pool.cnyRate} isSolo={isSolo} now={now} weekly />
      </div>
      {!pool.activeWeekly && pool.myWeeklyRequests > 0 && <p className="resource-sub">用量已同步 · 近 7 天 {pool.myWeeklyRequests.toLocaleString("zh-CN")} 次请求</p>}
      <div className="resource-footer">
        <span className="resource-status">
          {quotaSyncLabel(pool.lastSyncedAt, pool.tokenActive, now)}{pool.lastSyncedAt && ` · ${formatQuotaTime(pool.lastSyncedAt)}`}
        </span>
        {incomplete && <span className="resource-status stale">含未同步成员 · 待校准</span>}
      </div>
    </article>
  );
}
