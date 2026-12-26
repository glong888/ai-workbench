"use client";

import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import { piReportIsStale, type PiReport } from "@/lib/pi-connector";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { formatUsageCount } from "@/lib/usage-format";

function formatUsd(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "未知";
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value > 0) return `$${value.toFixed(4)}`;
  return "$0.00";
}

export function formatPiTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知" : date.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

export function PiSnapshot({ report, now, compact = false }: { report: PiReport; now: number; compact?: boolean }) {
  const hidden = useAmountsHidden();
  const rows = report.usage ?? [];
  const totals = rows.reduce(
    (acc, row) => ({
      requests: acc.requests + row.requests,
      tokens: acc.tokens + row.totalTokens,
      uncached: acc.uncached + row.uncachedInputTokens,
      cached: acc.cached + row.cachedInputTokens,
      output: acc.output + row.outputTokens,
      costUsd: row.estimatedCostUsd !== null ? acc.costUsd + row.estimatedCostUsd : acc.costUsd,
      hasCost: acc.hasCost || row.estimatedCostUsd !== null,
    }),
    { requests: 0, tokens: 0, uncached: 0, cached: 0, output: 0, costUsd: 0, hasCost: false },
  );

  const byModel = new Map<string, { requests: number; tokens: number; costUsd: number; hasCost: boolean; incomplete: boolean }>();
  for (const row of rows) {
    const entry = byModel.get(row.model) ?? { requests: 0, tokens: 0, costUsd: 0, hasCost: false, incomplete: false };
    entry.requests += row.requests;
    entry.tokens += row.totalTokens;
    if (row.estimatedCostUsd !== null) {
      entry.costUsd += row.estimatedCostUsd;
      entry.hasCost = true;
    }
    if (row.estimatedCostUsd === null) entry.incomplete = true;
    byModel.set(row.model, entry);
  }
  const topModels = [...byModel].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, compact ? 2 : 5);
  const days = new Set(rows.map((row) => row.date)).size;
  const inputTotal = totals.uncached + totals.cached;
  const cacheHitRate = inputTotal > 0 ? `${((totals.cached / inputTotal) * 100).toFixed(1)}%` : "—";
  const todayStr = dateInTimezone(new Date(now), ANALYTICS_TIMEZONE);
  const todayStats = rows.reduce(
    (acc, row) => {
      if (row.date !== todayStr || row.estimatedCostUsd === null) return acc;
      return { costUsd: acc.costUsd + row.estimatedCostUsd, hasCost: true };
    },
    { costUsd: 0, hasCost: false },
  );
  const todayCost = rows.length > 0
    ? (todayStats.hasCost ? todayStats.costUsd : null)
    : (report.mode === "mock" ? report.summary.estimatedCostTodayUsd : null);
  const windowCost = totals.hasCost ? totals.costUsd : (report.mode === "mock" ? report.summary.estimatedCostWindowUsd : null);
  const windowText = (windowCost !== null && rows.some(row => row.estimatedCostUsd === null) ? "至少 " : "") + formatUsd(windowCost);
  const todayText = (todayCost !== null && rows.some(row => row.date === todayStr && row.estimatedCostUsd === null) ? "至少 " : "") + formatUsd(todayCost);
  const stale = piReportIsStale(report.sampledAt, now);
  const allProviders = report.summary.allowedProviders.length === 0;

  if (compact) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <dl className="resource-metrics">
          <div>
            <dt>近 {report.summary.windowDays} 天用量</dt>
            <dd>{formatUsageCount(totals.tokens)} Tokens · {formatUsageCount(totals.requests)} 次</dd>
          </div>
          <div>
            <dt>本地定价估算花费</dt>
            <dd>{hidden ? amountMask : <>{windowText}{todayCost != null ? `（今日 ${todayText}）` : ""}</>}</dd>
          </div>
        </dl>
        <div className="resource-footer">
          <span className={`resource-status${stale ? " error" : ""}`}>
            {stale ? "超过 24 小时未更新 · " : "更新于 "}
            {formatPiTime(report.sampledAt)}
          </span>
          {report.summary.sessionsIgnored > 0 && (
            <span className="secondary-text">已忽略 {report.summary.sessionsIgnored} 个非白名单会话</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="form-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <div>
          <span className="secondary-text">最近采样</span>
          <div>
            <strong>{formatPiTime(report.sampledAt)}</strong>
            {stale && <span className="tag warn" style={{ marginLeft: 6 }}>超过 24 小时</span>}
          </div>
        </div>
        <div>
          <span className="secondary-text">最近上报设备</span>
          <div><strong>{report.device?.hostname ?? report.deviceId}</strong></div>
        </div>
        <div>
          <span className="secondary-text">覆盖天数</span>
          <div><strong>{days} 天</strong></div>
        </div>
      </div>
      <div className="form-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <div>
          <span className="secondary-text">近 {report.summary.windowDays} 天估算花费</span>
          <div><strong>{hidden ? amountMask : windowText}</strong><span className="secondary-text">（pi 本地定价 · USD）</span></div>
        </div>
        <div>
          <span className="secondary-text">今日估算</span>
          <div><strong>{hidden ? amountMask : todayText}</strong></div>
        </div>
        <div>
          <span className="secondary-text">请求 / Tokens</span>
          <div><strong>{formatUsageCount(totals.requests)} 次 · {formatUsageCount(totals.tokens)}</strong></div>
        </div>
        <div>
          <span className="secondary-text">缓存命中率 / 输出</span>
          <div><strong>{cacheHitRate} · {formatUsageCount(totals.output)}</strong></div>
        </div>
      </div>
      <div className="secondary-text" style={{ fontSize: "0.86rem" }}>
        最近上报设备采集范围：<code>{allProviders ? "全部 provider" : report.summary.allowedProviders.join(", ")}</code>（纳入 {report.summary.sessionsIncluded} 个会话
        {report.summary.sessionsIgnored > 0
          ? `；已按白名单忽略 ${report.summary.sessionsIgnored} 个会话：${report.summary.ignoredProviders.map((p) => `${p.provider} (${p.sessions})`).join("、")}`
          : ""}）
      </div>
      {topModels.length > 0 ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 4 }}>
          {topModels.map(([model, stats]) => (
            <li key={model} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "2px 12px" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{model}</span>
              <span className="secondary-text" style={{ overflowWrap: "anywhere" }}>
                {formatUsageCount(stats.requests)} 次 · {formatUsageCount(stats.tokens)}{stats.hasCost ? hidden ? ` · 约 ${amountMask}` : ` · ${stats.incomplete ? "至少" : "约"} ${formatUsd(stats.costUsd)}` : hidden ? "" : " · 定价未知"}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="resource-sub" style={{ margin: 0 }}>本次快照没有命中采集范围的用量行（本机可能尚未用 pi 发起对话）。</p>
      )}
    </div>
  );
}
