"use client";

import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import { dshReportIsStale, type DshReport } from "@/lib/dsh-connector";

function formatTokens(value: number) {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function formatCny(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "—";
  if (value >= 100) return `¥${value.toFixed(2)}`;
  if (value >= 1) return `¥${value.toFixed(2)}`;
  if (value > 0) return `¥${value.toFixed(4)}`;
  return "¥0.00";
}

export function formatDshTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知" : date.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

export function DshSnapshot({ report, now, compact = false }: { report: DshReport; now: number; compact?: boolean }) {
  const hidden = useAmountsHidden();
  const rows = report.usage ?? [];
  const totals = rows.reduce(
    (acc, row) => ({
      requests: acc.requests + row.requests,
      tokens: acc.tokens + row.totalTokens,
      uncached: acc.uncached + row.uncachedInputTokens,
      cached: acc.cached + row.cachedInputTokens,
      output: acc.output + row.outputTokens,
      costCny: row.estimatedCostCny !== null ? acc.costCny + row.estimatedCostCny : acc.costCny,
      hasCost: acc.hasCost || row.estimatedCostCny !== null,
    }),
    { requests: 0, tokens: 0, uncached: 0, cached: 0, output: 0, costCny: 0, hasCost: false },
  );

  const byModel = new Map<string, { requests: number; tokens: number; costCny: number; hasCost: boolean }>();
  for (const row of rows) {
    const entry = byModel.get(row.model) ?? { requests: 0, tokens: 0, costCny: 0, hasCost: false };
    entry.requests += row.requests;
    entry.tokens += row.totalTokens;
    if (row.estimatedCostCny !== null) {
      entry.costCny += row.estimatedCostCny;
      entry.hasCost = true;
    }
    byModel.set(row.model, entry);
  }
  const topModels = [...byModel].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, compact ? 2 : 5);
  const days = new Set(rows.map((row) => row.date)).size;
  const inputTotal = totals.uncached + totals.cached;
  const cacheHitRate = inputTotal > 0 ? `${((totals.cached / inputTotal) * 100).toFixed(1)}%` : "—";
  const windowCost = totals.hasCost ? totals.costCny : report.summary.estimatedCostWindowCny;
  const stale = dshReportIsStale(report.sampledAt, now);

  if (compact) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <dl className="resource-metrics">
          <div>
            <dt>近 {report.summary.windowDays} 天用量</dt>
            <dd>{formatTokens(totals.tokens)} Tokens · {totals.requests} 次</dd>
          </div>
          <div>
            <dt>官方估算花费</dt>
            <dd>{hidden ? amountMask : <>{formatCny(windowCost)}{report.summary.estimatedCostTodayCny != null ? `（今日 ${formatCny(report.summary.estimatedCostTodayCny)}）` : ""}</>}</dd>
          </div>
        </dl>
        <div className="resource-footer">
          <span className={`resource-status${stale ? " error" : ""}`}>
            {stale ? "超过 24 小时未更新 · " : "更新于 "}
            {formatDshTime(report.sampledAt)}
          </span>
          {report.summary.sessionsIgnored > 0 && (
            <span className="secondary-text">已忽略 {report.summary.sessionsIgnored} 个非官方会话</span>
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
            <strong>{formatDshTime(report.sampledAt)}</strong>
            {stale && <span className="tag warn" style={{ marginLeft: 6 }}>超过 24 小时</span>}
          </div>
        </div>
        <div>
          <span className="secondary-text">设备</span>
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
          <div><strong>{formatCny(windowCost)}</strong><span className="secondary-text">（峰谷估算）</span></div>
        </div>
        <div>
          <span className="secondary-text">今日估算</span>
          <div><strong>{formatCny(report.summary.estimatedCostTodayCny)}</strong></div>
        </div>
        <div>
          <span className="secondary-text">请求 / Tokens</span>
          <div><strong>{totals.requests} 次 · {formatTokens(totals.tokens)}</strong></div>
        </div>
        <div>
          <span className="secondary-text">缓存命中率 / 输出</span>
          <div><strong>{cacheHitRate} · {formatTokens(totals.output)}</strong></div>
        </div>
      </div>
      <div className="secondary-text" style={{ fontSize: "0.86rem" }}>
        采集白名单：<code>{report.summary.allowedProviders.join(", ")}</code>（纳入 {report.summary.sessionsIncluded} 个会话
        {report.summary.sessionsIgnored > 0
          ? `；已自动忽略 ${report.summary.sessionsIgnored} 个其他渠道会话：${report.summary.ignoredProviders.map((p) => `${p.provider} (${p.sessions})`).join("、")}`
          : ""}）
      </div>
      {topModels.length > 0 ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
          {topModels.map(([model, stats]) => (
            <li key={model} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{model}</span>
              <span className="secondary-text" style={{ whiteSpace: "nowrap" }}>
                {stats.requests} 次 · {formatTokens(stats.tokens)}{stats.hasCost ? ` · 约 ${formatCny(stats.costCny)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="resource-sub" style={{ margin: 0 }}>本次快照没有命中白名单渠道的用量行（本机可能尚未用 DeepSeek 官方渠道发起对话）。</p>
      )}
    </div>
  );
}
