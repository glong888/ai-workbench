"use client";

import { workbuddyReportIsStale, type WorkbuddyReport } from "@/lib/workbuddy-connector";
import { useAmountsHidden } from "@/components/HomePrivacy";

function formatTokens(value: number) {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

export function formatWorkbuddyTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知" : date.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

export function WorkbuddySnapshot({ report, now, compact = false }: { report: WorkbuddyReport; now: number; compact?: boolean }) {
  const rows = report.usage ?? [];
  const hidden = useAmountsHidden();
  const totals = rows.reduce((acc, row) => ({
    requests: acc.requests + row.requests,
    tokens: acc.tokens + row.totalTokens,
    cached: acc.cached + row.cachedInputTokens,
    output: acc.output + row.outputTokens,
  }), { requests: 0, tokens: 0, cached: 0, output: 0 });
  const byModel = new Map<string, { requests: number; tokens: number }>();
  for (const row of rows) {
    const entry = byModel.get(row.model) ?? { requests: 0, tokens: 0 };
    entry.requests += row.requests;
    entry.tokens += row.totalTokens;
    byModel.set(row.model, entry);
  }
  const topModels = [...byModel].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, compact ? 2 : 4);
  const days = new Set(rows.map((row) => row.date)).size;
  const stale = workbuddyReportIsStale(report.sampledAt, now);

  if (compact) {
    return (
      <div style={{ display: "grid", gap: 8 }}>
        <dl className="resource-metrics">
          <div>
            <dt>近 {report.quota.windowDays} 天用量</dt>
            <dd>{formatTokens(totals.tokens)} Tokens · {totals.requests} 次</dd>
          </div>
          {!hidden && report.quota.creditsWindow != null && (
            <div>
              <dt>窗口积分</dt>
              <dd>{report.quota.creditsWindow}{report.quota.creditsToday != null ? `（今日 ${report.quota.creditsToday}）` : ""}</dd>
            </div>
          )}
        </dl>
        <div className="resource-footer">
          <span className={`resource-status${stale ? " error" : ""}`}>
            {stale ? "超过 24 小时未更新 · " : "更新于 "}
            {formatWorkbuddyTime(report.sampledAt)}
          </span>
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
            <strong>{formatWorkbuddyTime(report.sampledAt)}</strong>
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
          <span className="secondary-text">窗口积分</span>
          <div><strong>{report.quota.creditsWindow ?? "—"}</strong><span className="secondary-text"> / {report.quota.windowDays} 天</span></div>
        </div>
        <div>
          <span className="secondary-text">今日积分</span>
          <div><strong>{report.quota.creditsToday ?? "—"}</strong></div>
        </div>
        <div>
          <span className="secondary-text">请求 / Tokens</span>
          <div><strong>{totals.requests} 次 · {formatTokens(totals.tokens)}</strong></div>
        </div>
        <div>
          <span className="secondary-text">缓存命中 / 输出</span>
          <div><strong>{formatTokens(totals.cached)} · {formatTokens(totals.output)}</strong></div>
        </div>
      </div>
      {topModels.length > 0 ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
          {topModels.map(([model, stats]) => (
            <li key={model} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{model}</span>
              <span className="secondary-text" style={{ whiteSpace: "nowrap" }}>{stats.requests} 次 · {formatTokens(stats.tokens)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="resource-sub" style={{ margin: 0 }}>本次快照没有新的用量行（本机可能还没产生对话）。</p>
      )}
    </div>
  );
}
