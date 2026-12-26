"use client";

import { useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Activity, ChevronDown, LineChart, Search, TrendingUp } from "lucide-react";
import { AvatarDisplay } from "@/components/AvatarDisplay";
import { useApi } from "@/components/ClientPage";
import { useAmountsHidden } from "@/components/HomePrivacy";
import {
  buildMonotoneAreaPath,
  buildMonotonePath,
  niceAxisScale,
  pickAxisLabelIndices,
  type ChartPoint,
} from "@/lib/model-chart";
import {
  compareSiteModelMembers,
  describeDelta,
  isSiteCostMetric,
  siteMetricCosts,
  siteMetricPrevious,
  siteMetricValue,
  type SiteModelMetric,
  type SiteModelRow,
  type SiteModelSource,
  type SiteModelUsageReport,
} from "@/lib/site-model-usage";
import { usagePeriods, type UsagePeriod } from "@/lib/usage-analytics";
import { formatUsageCount, formatUsageCost } from "@/lib/usage-format";
import styles from "./SiteModelBoard.module.css";

const METRICS: { key: SiteModelMetric; label: string }[] = [
  { key: "requests", label: "请求数" },
  { key: "tokens", label: "Tokens" },
  { key: "actualCost", label: "API 实扣" },
  { key: "estimatedCost", label: "估算费用" },
];

const SERIES_COLORS = [
  "var(--mc-1)",
  "var(--mc-2)",
  "var(--mc-3)",
  "var(--mc-4)",
  "var(--mc-5)",
  "var(--mc-6)",
] as const;

const SOURCE_LABELS: Record<SiteModelSource, string> = {
  sub2api: "中转站",
  codex: "Codex",
  gemini: "Gemini",
  workbuddy: "WorkBuddy",
  dsh: "DeepSeek Harness",
  pi: "Pi Agent",
};

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"] as const;

const emptyReport: SiteModelUsageReport = {
  period: "week",
  start: "",
  end: "",
  previousStart: "",
  previousEnd: "",
  previousTotals: null,
  dates: [],
  rows: [],
  users: [],
  partialModelDays: 0,
};

function formatMetric(value: number, metric: SiteModelMetric, currency: string): string {
  if (isSiteCostMetric(metric)) return currency ? `${currency} ${formatUsageCost(value)}` : "—";
  const count = formatUsageCount(value);
  return metric === "requests" ? `${count} 次` : `${count} Tokens`;
}

function formatAxisTick(value: number, metric: SiteModelMetric): string {
  if (value === 0) return "0";
  if (isSiteCostMetric(metric)) return formatUsageCost(value);
  return formatUsageCount(value);
}

function formatShare(value: number, total: number): string {
  if (total <= 0) return "—";
  const percent = (value / total) * 100;
  return percent >= 10 ? `${percent.toFixed(0)}%` : `${percent.toFixed(1)}%`;
}

function formatShortDate(date: string): string {
  return date.slice(5).replace("-", "/");
}

function formatDateWithWeekday(date: string): string {
  const parsed = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return formatShortDate(date);
  return `${formatShortDate(date)} 周${WEEKDAYS[parsed.getUTCDay()]}`;
}

function DeltaBadge({ current, previous }: { current: number; previous: number | null }) {
  const delta = describeDelta(current, previous);
  if (delta.kind === "unavailable") return <span className={styles.delta}>—</span>;
  if (delta.kind === "flat") return <span className={styles.delta}>0%</span>;
  if (delta.kind === "new") return <span className={`${styles.delta} ${styles.deltaNew}`}>NEW</span>;
  if (Math.abs(delta.value) < 0.05) return <span className={styles.delta}>0%</span>;
  const up = delta.value > 0;
  return (
    <span className={`${styles.delta} ${up ? styles.deltaUp : styles.deltaDown}`}>
      {up ? "+" : "−"}
      {Math.abs(delta.value).toFixed(1)}%
    </span>
  );
}

interface ChartSeries {
  key: string;
  label: string;
  color: string;
  total: number;
  values: number[];
}

function MultiModelTrendChart({
  dates,
  series,
  totalByDate,
  metric,
  currency,
  period,
  chartMode,
  onChartModeChange,
  focusedKey,
  hoveredRowKey,
  onFocusToggle,
  pinnedExtraKey,
  onClearExtra,
}: {
  dates: readonly string[];
  series: readonly ChartSeries[];
  totalByDate: readonly number[];
  metric: SiteModelMetric;
  currency: string;
  period: UsagePeriod;
  chartMode: "top" | "total";
  onChartModeChange: (mode: "top" | "total") => void;
  focusedKey: string | null;
  hoveredRowKey: string | null;
  onFocusToggle: (key: string) => void;
  pinnedExtraKey: string | null;
  onClearExtra: () => void;
}) {
  const uid = useId().replace(/:/g, "");
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 820;
  const height = 258;
  const pad = { top: 16, right: 18, bottom: 30, left: 62 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const baselineY = pad.top + plotH;

  const activeSeries: readonly ChartSeries[] = useMemo(() => {
    if (chartMode === "total") {
      return [
        {
          key: "__total__",
          label: "全站合计",
          color: "var(--mc-1)",
          total: totalByDate.reduce((sum, v) => sum + v, 0),
          values: [...totalByDate],
        },
      ];
    }
    return series;
  }, [chartMode, series, totalByDate]);

  const highlightKey = chartMode === "total"
    ? "__total__"
    : (focusedKey ?? (hoveredRowKey && activeSeries.some((s) => s.key === hoveredRowKey) ? hoveredRowKey : null));

  const maxData = useMemo(() => {
    let peak = 0;
    for (const s of activeSeries) {
      if (focusedKey && chartMode === "top" && s.key !== focusedKey) continue;
      for (const v of s.values) if (v > peak) peak = v;
    }
    return peak;
  }, [activeSeries, focusedKey, chartMode]);

  const axis = useMemo(() => niceAxisScale(maxData, 4), [maxData]);
  const xStep = dates.length > 1 ? plotW / (dates.length - 1) : 0;
  const toX = (index: number) => pad.left + index * xStep;
  const toY = (value: number) => baselineY - (axis.max > 0 ? (value / axis.max) * plotH : 0);

  const xLabelIndices = useMemo(() => pickAxisLabelIndices(dates.length, 7), [dates.length]);

  const renderedSeries = useMemo(() => {
    return activeSeries.map((item) => {
      const pts: ChartPoint[] = item.values.map((val, i) => ({ x: toX(i), y: toY(val) }));
      return {
        ...item,
        points: pts,
        linePath: buildMonotonePath(pts),
        areaPath: buildMonotoneAreaPath(pts, baselineY),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSeries, axis.max, dates.length]);

  // Draw highlighted or primary series last so it stays visually on top.
  const drawOrder = useMemo(() => {
    if (!highlightKey) return [...renderedSeries].reverse();
    return [
      ...renderedSeries.filter((s) => s.key !== highlightKey).reverse(),
      ...renderedSeries.filter((s) => s.key === highlightKey),
    ];
  }, [renderedSeries, highlightKey]);

  const areaSeriesKey = chartMode === "total"
    ? "__total__"
    : (highlightKey ?? renderedSeries[0]?.key ?? null);

  function handlePointer(event: React.PointerEvent<HTMLDivElement>) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || dates.length < 2) return;
    const relX = ((event.clientX - rect.left) / rect.width) * width;
    const clamped = Math.min(pad.left + plotW, Math.max(pad.left, relX));
    const idx = Math.round((clamped - pad.left) / xStep);
    setHoverIdx(Math.min(dates.length - 1, Math.max(0, idx)));
  }

  const hoveredDate = hoverIdx !== null ? dates[hoverIdx] : null;
  const hoveredTotal = hoverIdx !== null ? (totalByDate[hoverIdx] ?? 0) : 0;
  const tooltipOnLeft = hoverIdx !== null && hoverIdx > (dates.length - 1) * 0.54;
  const tooltipEntries = useMemo(() => {
    if (hoverIdx === null) return [];
    return activeSeries
      .map((item) => ({
        key: item.key,
        label: item.label,
        color: item.color,
        value: item.values[hoverIdx] ?? 0,
      }))
      .sort((a, b) => b.value - a.value);
  }, [activeSeries, hoverIdx]);

  return (
    <section className={styles.chartCard} aria-label="模型每日调用趋势对比图">
      <div className={styles.chartHead}>
        <div className={styles.chartTitleWrap}>
          <h3>
            <TrendingUp size={17} style={{ color: "var(--cyan)" }} aria-hidden="true" />
            {usagePeriods[period]}模型调用走势
          </h3>
          <p>
            {chartMode === "top"
              ? "同一纵轴直观对比各模型每日走势，点击下方图例可单独聚焦或取消"
              : "汇总全站全部模型每日总用量变化"}
          </p>
        </div>
        <div className="filters" role="group" aria-label="曲线视图模式">
          <button
            type="button"
            className={`filter${chartMode === "top" ? " active" : ""}`}
            aria-pressed={chartMode === "top"}
            onClick={() => onChartModeChange("top")}
          >
            Top 模型对比
          </button>
          <button
            type="button"
            className={`filter${chartMode === "total" ? " active" : ""}`}
            aria-pressed={chartMode === "total"}
            onClick={() => onChartModeChange("total")}
          >
            全站总趋势
          </button>
        </div>
      </div>

      {chartMode === "top" && (
        <div className={styles.legendRow} role="group" aria-label="图例筛选">
          {series.map((item) => {
            const isFocused = focusedKey === item.key;
            const isDim = Boolean(highlightKey && highlightKey !== item.key);
            return (
              <button
                key={item.key}
                type="button"
                className={`${styles.legendPill}${isFocused ? ` ${styles.legendPillActive}` : ""}${isDim ? ` ${styles.legendPillDim}` : ""}`}
                style={{ "--pill-color": item.color } as CSSProperties}
                aria-pressed={isFocused}
                onClick={() => onFocusToggle(item.key)}
                title={`${item.label}（${formatMetric(item.total, metric, currency)}）· 点击${isFocused ? "恢复全部对比" : "单独聚焦"}`}
              >
                <span className={styles.legendDot} aria-hidden="true" />
                <span className={styles.legendName}>{item.label}</span>
                <span className={styles.legendStat}>{formatAxisTick(item.total, metric)}</span>
              </button>
            );
          })}
          {(focusedKey || pinnedExtraKey) && (
            <button
              type="button"
              className={styles.legendReset}
              onClick={() => {
                if (focusedKey) onFocusToggle(focusedKey);
                if (pinnedExtraKey) onClearExtra();
              }}
            >
              重置视图
            </button>
          )}
        </div>
      )}

      <div
        ref={stageRef}
        className={styles.chartStage}
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <svg
          className={styles.chartSvg}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${usagePeriods[period]}模型每日调用平滑曲线`}
        >
          <defs>
            {renderedSeries.map((item, idx) => (
              <linearGradient key={item.key} id={`${uid}-grad-${idx}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={item.color} stopOpacity="0.24" />
                <stop offset="100%" stopColor={item.color} stopOpacity="0.01" />
              </linearGradient>
            ))}
          </defs>

          {/* Horizontal grid & Y-axis ticks */}
          {axis.ticks.map((tick) => {
            const y = toY(tick);
            return (
              <g key={tick}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={width - pad.right}
                  y2={y}
                  className={tick === 0 ? styles.axisBaseline : styles.gridLine}
                />
                <text x={pad.left - 10} y={y + 4} textAnchor="end" className={styles.axisText}>
                  {formatAxisTick(tick, metric)}
                </text>
              </g>
            );
          })}

          {/* X-axis date labels */}
          {xLabelIndices.map((idx) => (
            <text
              key={dates[idx]}
              x={toX(idx)}
              y={height - 7}
              textAnchor={idx === 0 ? "start" : idx === dates.length - 1 ? "end" : "middle"}
              className={styles.axisText}
            >
              {formatShortDate(dates[idx]!)}
            </text>
          ))}

          {/* Area fills + smooth curves */}
          {drawOrder.map((item) => {
            const gradIndex = renderedSeries.findIndex((s) => s.key === item.key);
            const isDim = Boolean(highlightKey && highlightKey !== item.key);
            const isPrimary = item.key === areaSeriesKey;
            const showArea = isPrimary && !isDim;
            return (
              <g key={item.key}>
                {showArea && (
                  <path
                    d={item.areaPath}
                    fill={`url(#${uid}-grad-${gradIndex})`}
                    className={styles.seriesArea}
                  />
                )}
                <path
                  d={item.linePath}
                  stroke={item.color}
                  strokeWidth={isPrimary || highlightKey === item.key ? 2.6 : 1.9}
                  opacity={isDim ? 0.16 : 0.96}
                  className={styles.seriesLine}
                />
                {/* Show subtle data point markers for short ranges or focused curve */}
                {(dates.length <= 10 || highlightKey === item.key) && !isDim && item.points.map((pt, i) => (
                  <circle
                    key={dates[i]}
                    cx={pt.x}
                    cy={pt.y}
                    r={hoverIdx === i ? 5 : 2.8}
                    fill={item.color}
                    className={styles.seriesDot}
                  />
                ))}
              </g>
            );
          })}

          {/* Hover vertical guideline & highlighted dots */}
          {hoverIdx !== null && (
            <g>
              <line
                x1={toX(hoverIdx)}
                y1={pad.top}
                x2={toX(hoverIdx)}
                y2={baselineY}
                className={styles.guideLine}
              />
              {drawOrder.map((item) => {
                const isDim = Boolean(highlightKey && highlightKey !== item.key);
                const pt = item.points[hoverIdx];
                if (!pt || isDim) return null;
                return (
                  <g key={`dot-${item.key}`}>
                    <circle cx={pt.x} cy={pt.y} r={8} fill={item.color} opacity={0.18} />
                    <circle cx={pt.x} cy={pt.y} r={4.5} fill={item.color} className={styles.seriesDot} />
                  </g>
                );
              })}
            </g>
          )}
        </svg>

        {hoverIdx !== null && hoveredDate && (
          <div
            className={styles.chartTooltip}
            style={tooltipOnLeft ? { left: 72 } : { right: 16 }}
            role="status"
          >
            <div className={styles.tooltipHead}>
              <strong>{formatDateWithWeekday(hoveredDate)}</strong>
              {chartMode === "top" && (
                <span>全站 {formatMetric(hoveredTotal, metric, currency)}</span>
              )}
            </div>
            <div className={styles.tooltipList}>
              {tooltipEntries.map((entry) => (
                <div className={styles.tooltipRow} key={entry.key}>
                  <span className={styles.tooltipModel}>
                    <span className={styles.legendDot} style={{ "--pill-color": entry.color } as CSSProperties} />
                    <span>{entry.label}</span>
                  </span>
                  <span className={styles.tooltipVal}>{formatMetric(entry.value, metric, currency)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function DayComparisonChart({
  rows,
  totalValue,
  metric,
  currency,
  date,
  onSwitchToWeek,
}: {
  rows: readonly SiteModelRow[];
  totalValue: number;
  metric: SiteModelMetric;
  currency: string;
  date: string;
  onSwitchToWeek: () => void;
}) {
  const topRows = rows.slice(0, 6);
  const topVal = topRows[0] ? siteMetricValue(topRows[0], metric, currency) : 0;

  return (
    <section className={styles.chartCard} aria-label="今日模型调用分布">
      <div className={styles.chartHead}>
        <div className={styles.chartTitleWrap}>
          <h3>
            <TrendingUp size={17} style={{ color: "var(--cyan)" }} aria-hidden="true" />
            {date ? `${formatShortDate(date)} 模型用量分布` : "今日模型用量分布"}
          </h3>
          <p>单日视角展示 Top 模型横向占比与较昨日变化，切换「本周」或「本月」可查看平滑走势曲线。</p>
        </div>
        <button type="button" className="button small" onClick={onSwitchToWeek}>
          <LineChart size={14} aria-hidden="true" />
          查看本周走势曲线
        </button>
      </div>
      <div className={styles.dayBars}>
        {topRows.map((row, index) => {
          const val = siteMetricValue(row, metric, currency);
          const color = SERIES_COLORS[index % SERIES_COLORS.length]!;
          const pct = topVal > 0 ? Math.max(2, (val / topVal) * 100) : 0;
          return (
            <div className={styles.dayBarItem} key={row.key}>
              <div className={styles.dayBarMeta}>
                <span className={styles.dayBarName}>
                  <span className={styles.legendDot} style={{ "--pill-color": color } as CSSProperties} />
                  <span>{row.model}</span>
                </span>
                <span className={styles.dayBarStats}>
                  <span className={styles.dayBarShare}>{formatShare(val, totalValue)}</span>
                  <DeltaBadge current={val} previous={siteMetricPrevious(row, metric, currency)} />
                  <strong>{formatMetric(val, metric, currency)}</strong>
                </span>
              </div>
              <div className={styles.dayBarTrack} aria-hidden="true">
                <div className={styles.dayBarFill} style={{ width: `${pct}%`, background: color }} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function DailyMiniBars({
  row,
  metric,
  currency,
  globalDailyMax,
  color,
}: {
  row: SiteModelRow;
  metric: SiteModelMetric;
  currency: string;
  globalDailyMax: number;
  color?: string;
}) {
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const [hover, setHover] = useState<{ index: number; left: number; top: number } | null>(null);
  const values = row.daily.map((point) => siteMetricValue(point, metric, currency));
  if (values.length < 2) return null;

  const denom = globalDailyMax > 0 ? globalDailyMax : 1;

  function handleMove(event: React.PointerEvent<HTMLSpanElement>) {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const progress = Math.min(0.9999, Math.max(0, (event.clientX - rect.left) / rect.width));
    const index = Math.floor(progress * values.length);
    const left = rect.left + ((index + 0.5) / values.length) * rect.width;
    setHover({
      index,
      left: Math.min(Math.max(left, 68), window.innerWidth - 68),
      top: rect.top,
    });
  }

  const active = hover ? row.daily[hover.index] : null;
  const activeValue = hover ? values[hover.index] : null;

  return (
    <span
      ref={wrapRef}
      className={styles.miniBarsWrap}
      style={color ? ({ "--bar-color": color } as CSSProperties) : undefined}
      onPointerMove={handleMove}
      onPointerLeave={() => setHover(null)}
      onClick={(event) => event.stopPropagation()}
    >
      {values.map((val, i) => {
        // Sqrt scaling preserves true scale differences across models while keeping smaller models legible.
        const heightPct = val <= 0 ? 0 : Math.max(14, Math.min(100, Math.sqrt(val / denom) * 100));
        return (
          <span className={styles.miniBarSlot} key={row.daily[i]!.date}>
            <span
              className={`${styles.miniBar}${val <= 0 ? ` ${styles.miniBarZero}` : ""}${hover?.index === i ? ` ${styles.miniBarActive}` : ""}`}
              style={{ height: `${heightPct}%` }}
            />
          </span>
        );
      })}
      {hover && active && activeValue !== null && createPortal(
        <span className={styles.miniTip} style={{ left: hover.left, top: hover.top }} role="tooltip">
          <span className={styles.miniTipDate}>{formatDateWithWeekday(active.date)}</span>
          <span className={styles.miniTipVal}>{formatMetric(activeValue, metric, currency)}</span>
        </span>,
        document.body,
      )}
    </span>
  );
}

function MemberList({
  row,
  report,
  metric,
  currency,
  color,
}: {
  row: SiteModelRow;
  report: SiteModelUsageReport;
  metric: SiteModelMetric;
  currency: string;
  color?: string;
}) {
  const profiles = useMemo(() => new Map(report.users.map((user) => [user.id, user])), [report.users]);
  const total = siteMetricValue(row, metric, currency);
  const members = [...row.members]
    .filter((member) => !isSiteCostMetric(metric) || Object.hasOwn(siteMetricCosts(member, metric), currency))
    .sort((a, b) => compareSiteModelMembers(a, b, metric, currency))
    .slice(0, 5);
  const topMemberVal = members[0] ? siteMetricValue(members[0], metric, currency) : 0;

  if (members.length === 0) {
    return (
      <div className={styles.members}>
        <span className={styles.membersHead}>暂无可展示的成员明细</span>
      </div>
    );
  }

  return (
    <div className={styles.members} style={color ? ({ "--bar-color": color } as CSSProperties) : undefined}>
      <div className={styles.membersHead}>
        <span>Top 使用成员（共 {row.userCount} 人使用该模型）</span>
        <span>占该模型比例</span>
      </div>
      {members.map((member, index) => {
        const profile = profiles.get(member.userId);
        const value = siteMetricValue(member, metric, currency);
        const barPct = topMemberVal > 0 ? Math.max(4, (value / topMemberVal) * 100) : 0;
        return (
          <div className={styles.memberRow} key={member.userId}>
            <span className={styles.memberRank}>{index + 1}</span>
            <AvatarDisplay userId={member.userId} avatarUrl={profile?.avatarUrl} size="small" />
            <span className={styles.memberName}>{profile?.label ?? `成员 ${member.userId}`}</span>
            <span className={styles.memberBar} aria-hidden="true">
              <span style={{ width: `${barPct}%` }} />
            </span>
            <span className={styles.memberValue}>{metric === "estimatedCost" && currency === "USD" && member.costIncomplete && "至少 "}{formatMetric(value, metric, currency)}</span>
            <span className={styles.memberShare}>{formatShare(value, total)}</span>
          </div>
        );
      })}
    </div>
  );
}

export function SiteModelBoard({ compactHeader = false }: { compactHeader?: boolean }) {
  const hidden = useAmountsHidden();
  const [period, setPeriod] = useState<UsagePeriod>("week");
  const [fullComparison, setFullComparison] = useState(false);
  const [metric, setMetric] = useState<SiteModelMetric>("requests");
  const [currency, setCurrency] = useState("CNY");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [chartMode, setChartMode] = useState<"top" | "total">("top");
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [pinnedExtraKey, setPinnedExtraKey] = useState<string | null>(null);
  const [hoveredRowKey, setHoveredRowKey] = useState<string | null>(null);

  const { data, error, loading, refresh } = useApi<SiteModelUsageReport>(
    `/api/discover/model-usage?period=${period}${period !== "day" && fullComparison ? "&comparison=full" : ""}`,
    emptyReport,
    60_000,
  );

  const costCurrencies = useMemo(() => {
    const currenciesFor = (field: "costs" | "estimatedCosts") => [...new Set(data.rows.flatMap((row) => Object.keys(row[field] ?? {})))].sort((a, b) =>
      a === "CNY" ? -1 : b === "CNY" ? 1 : a.localeCompare(b));
    return { actualCost: currenciesFor("costs"), estimatedCost: currenciesFor("estimatedCosts") };
  }, [data.rows]);
  const currencies = isSiteCostMetric(metric) ? costCurrencies[metric] : [];
  const activeCurrency = currencies.includes(currency) ? currency : currencies[0] ?? "";
  const activeMetric = isSiteCostMetric(metric) && (hidden || !currencies.length) ? "requests" : metric;

  const rankedAll = useMemo(() => {
    let base = data.rows;
    if (isSiteCostMetric(activeMetric)) {
      base = base.filter((row) => Object.hasOwn(siteMetricCosts(row, activeMetric), activeCurrency));
    }
    return [...base].sort((a, b) =>
      siteMetricValue(b, activeMetric, activeCurrency) - siteMetricValue(a, activeMetric, activeCurrency)
      || a.model.localeCompare(b.model));
  }, [data.rows, activeMetric, activeCurrency]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? rankedAll.filter((row) => row.model.toLowerCase().includes(needle)) : rankedAll;
  }, [rankedAll, query]);

  const hasMultiDay = data.dates.length >= 2;
  const maxValue = rankedAll.length ? siteMetricValue(rankedAll[0]!, activeMetric, activeCurrency) : 0;
  const totalValue = rankedAll.reduce((sum, row) => sum + siteMetricValue(row, activeMetric, activeCurrency), 0);
  const piEstimate = activeMetric === "estimatedCost" && activeCurrency === "USD";
  const incomplete = piEstimate && data.rows.some(row => row.costIncomplete);
  const previousTotal = !data.previousTotals || incomplete || (piEstimate && data.previousTotals.costIncomplete) ? null : isSiteCostMetric(activeMetric)
    ? siteMetricCosts(data.previousTotals, activeMetric)[activeCurrency] ?? null
    : siteMetricValue(data.previousTotals, activeMetric);

  const globalDailyMax = useMemo(() => {
    let peak = 0;
    for (const row of rankedAll) {
      for (const pt of row.daily) {
        const val = siteMetricValue(pt, activeMetric, activeCurrency);
        if (val > peak) peak = val;
      }
    }
    return peak;
  }, [rankedAll, activeMetric, activeCurrency]);

  const totalByDate = useMemo(() => {
    return data.dates.map((_, idx) =>
      rankedAll.reduce((sum, row) => {
        const pt = row.daily[idx];
        return sum + (pt ? siteMetricValue(pt, activeMetric, activeCurrency) : 0);
      }, 0));
  }, [data.dates, rankedAll, activeMetric, activeCurrency]);

  const chartSeries = useMemo<ChartSeries[]>(() => {
    const topFive = rankedAll.slice(0, 5);
    const items: ChartSeries[] = topFive.map((row, idx) => ({
      key: row.key,
      label: row.model,
      color: SERIES_COLORS[idx]!,
      total: siteMetricValue(row, activeMetric, activeCurrency),
      values: row.daily.map((pt) => siteMetricValue(pt, activeMetric, activeCurrency)),
    }));
    if (pinnedExtraKey && !items.some((s) => s.key === pinnedExtraKey)) {
      const extra = rankedAll.find((r) => r.key === pinnedExtraKey);
      if (extra) {
        items.push({
          key: extra.key,
          label: extra.model,
          color: SERIES_COLORS[5],
          total: siteMetricValue(extra, activeMetric, activeCurrency),
          values: extra.daily.map((pt) => siteMetricValue(pt, activeMetric, activeCurrency)),
        });
      }
    }
    return items;
  }, [rankedAll, activeMetric, activeCurrency, pinnedExtraKey]);

  const colorByKey = useMemo(() => new Map(chartSeries.map((s) => [s.key, s.color])), [chartSeries]);
  const validFocusedKey = focusedKey && chartSeries.some((s) => s.key === focusedKey) ? focusedKey : null;
  const topModel = rankedAll[0] ?? null;
  const topModelValue = topModel ? siteMetricValue(topModel, activeMetric, activeCurrency) : 0;

  const trendColumnLabel = period === "week" ? "本周日走势" : period === "month" ? "本月日走势" : "趋势";

  return (
    <section className={styles.board} aria-label="本站模型调用榜">
      {!compactHeader && (
        <div className={styles.header}>
          <div className={styles.headerCopy}>
            <h2><Activity size={18} style={{ color: "var(--cyan)" }} aria-hidden="true" />本站模型调用榜</h2>
            <p>
              汇总中转站、Codex、Gemini、WorkBuddy、DeepSeek Harness 和 Pi Agent 的模型调用。GLM 暂无模型级明细。
            </p>
          </div>
          {data.start && (
            <span className="tag">
              {data.start === data.end ? data.start : `${data.start} ~ ${data.end}`}
            </span>
          )}
        </div>
      )}

      <div className={styles.controls}>
        <div className="filters" role="group" aria-label="统计周期">
          {(Object.keys(usagePeriods) as UsagePeriod[]).map((key) => (
            <button
              key={key}
              type="button"
              className={`filter${period === key ? " active" : ""}`}
              aria-pressed={period === key}
              onClick={() => {
                setPeriod(key);
                setExpanded(null);
                setFocusedKey(null);
              }}
            >
              {usagePeriods[key]}
            </button>
          ))}
        </div>
        <div className="filters" role="group" aria-label="排行指标">
          {METRICS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className={`filter${activeMetric === key ? " active" : ""}`}
              aria-pressed={activeMetric === key}
              disabled={isSiteCostMetric(key) && (hidden || costCurrencies[key].length === 0)}
              title={hidden && isSiteCostMetric(key) ? "金额隐藏中，显示金额后可查看" : undefined}
              onClick={() => setMetric(key)}
            >
              {label}
            </button>
          ))}
        </div>
        {isSiteCostMetric(activeMetric) && currencies.length > 1 && (
          <select
            className="analytics-input"
            aria-label="金额币种"
            value={activeCurrency}
            onChange={(event) => setCurrency(event.target.value)}
          >
            {currencies.map((code) => <option key={code}>{code}</option>)}
          </select>
        )}
        {period !== "day" && <select className="analytics-input" aria-label="环比范围" value={fullComparison ? "full" : "aligned"} onChange={(event) => setFullComparison(event.target.value === "full")}>
          <option value="aligned">对比上期同期</option>
          <option value="full">对比完整上期</option>
        </select>}
        <label className={`library-search ${styles.searchWrap}`}>
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索模型名称"
          />
        </label>
      </div>

      {data.previousStart && <p className="secondary-text" style={{ margin: 0 }}>环比基准为 {data.previousStart} 至 {data.previousEnd}（北京时间）</p>}
      {hidden && (
        <p className="secondary-text" style={{ margin: 0 }}>金额隐藏中：API 实扣与估算费用指标已停用，显示金额后可查看。</p>
      )}
      {isSiteCostMetric(activeMetric) && (
        <p className="secondary-text" style={{ margin: 0 }}>
          {activeMetric === "actualCost" ? "按中转站上报的实际扣款统计。" : "按 Gemini 等效价、DeepSeek 或 Pi 本机定价估算。"}金额仅汇总对你可见的记录。
        </p>
      )}

      {error && <p className="notice" role="alert" style={{ margin: 0 }}>{error} <button className="button small" onClick={() => void refresh()}>重新读取</button></p>}

      {loading && rankedAll.length === 0 ? (
        <p className="empty">正在统计本站模型调用…</p>
      ) : rankedAll.length === 0 ? !error && (
        <p className="empty">
          {isSiteCostMetric(activeMetric)
            ? `本周期暂无 ${activeCurrency || "该币种"} 可见金额，可切换币种或指标`
            : "本周期暂无模型调用数据"}
        </p>
      ) : (
        <>
          {/* KPI Summary Strip */}
          <div className={styles.kpiGrid}>
            <div className={`${styles.kpiCard} ${styles.kpiCardAccent}`}>
              <span className={styles.kpiLabel}>
                <span>最热门模型 #1</span>
                {topModel && <span className="tag cyan">占比 {formatShare(topModelValue, totalValue)}</span>}
              </span>
              <strong className={styles.kpiValue}>{topModel?.model ?? "—"}</strong>
              <div className={styles.kpiSub}>
                <span>{piEstimate && topModel?.costIncomplete && "至少 "}{formatMetric(topModelValue, activeMetric, activeCurrency)}</span>
                {topModel && <span>· {topModel.userCount} 位成员在用</span>}
              </div>
            </div>

            <div className={styles.kpiCard}>
              <span className={styles.kpiLabel}>
                <span>{usagePeriods[period]}全站总用量</span>
                <DeltaBadge current={totalValue} previous={previousTotal} />
              </span>
              <strong className={styles.kpiValue}>{incomplete && "至少 "}{formatMetric(totalValue, activeMetric, activeCurrency)}</strong>
              <div className={styles.kpiSub}>
                <span>
                  {activeMetric === "requests"
                    ? `共 ${formatUsageCount(rankedAll.reduce((s, r) => s + r.tokens, 0))} Tokens`
                    : `共 ${formatUsageCount(rankedAll.reduce((s, r) => s + r.requests, 0))} 次请求`}
                </span>
              </div>
            </div>

            <div className={styles.kpiCard}>
              <span className={styles.kpiLabel}>
                <span>活跃模型数</span>
                {data.start && (
                  <span>{data.start === data.end ? formatShortDate(data.start) : `${formatShortDate(data.start)}–${formatShortDate(data.end)}`}</span>
                )}
              </span>
              <strong className={styles.kpiValue}>{rankedAll.length} 款</strong>
              <div className={styles.kpiSub}>
                <span>{data.users.length} 位成员贡献调用记录</span>
              </div>
            </div>
          </div>

          {/* Primary Visualization: Multi-model Smooth Trend OR Single-day Comparison Bars */}
          {hasMultiDay ? (
            <MultiModelTrendChart
              dates={data.dates}
              series={chartSeries}
              totalByDate={totalByDate}
              metric={activeMetric}
              currency={activeCurrency}
              period={period}
              chartMode={chartMode}
              onChartModeChange={setChartMode}
              focusedKey={validFocusedKey}
              hoveredRowKey={hoveredRowKey}
              onFocusToggle={(key) => setFocusedKey((prev) => (prev === key ? null : key))}
              pinnedExtraKey={pinnedExtraKey}
              onClearExtra={() => setPinnedExtraKey(null)}
            />
          ) : (
            <DayComparisonChart
              rows={rankedAll}
              totalValue={totalValue}
              metric={activeMetric}
              currency={activeCurrency}
              date={data.start}
              onSwitchToWeek={() => setPeriod("week")}
            />
          )}

          {/* Ranked Model Table */}
          {rows.length === 0 ? (
            <p className="empty">没有匹配「{query.trim()}」的模型</p>
          ) : (
            <div className={styles.listCard}>
              <div className={`${styles.listHead}${!hasMultiDay ? ` ${styles.listHeadNoTrend}` : ""}`} aria-hidden="true">
                <span>#</span>
                <span>模型与来源</span>
                {hasMultiDay && <span className={styles.colTrend}>{trendColumnLabel}（统一比例）</span>}
                <span className={`${styles.alignEnd} ${styles.colShare}`}>占比</span>
                <span className={`${styles.alignEnd} ${styles.colDelta}`}>环比</span>
                <span className={styles.alignEnd}>用量</span>
                <span />
              </div>
              <ol className={styles.rows} role="list">
                {rows.map((row) => {
                  const rank = rankedAll.findIndex((r) => r.key === row.key) + 1;
                  const value = siteMetricValue(row, activeMetric, activeCurrency);
                  const open = expanded === row.key;
                  const seriesColor = colorByKey.get(row.key);
                  const inTopFive = rank <= 5;
                  const isPinned = pinnedExtraKey === row.key;
                  const isHighlighted = validFocusedKey === row.key || hoveredRowKey === row.key;
                  const rankClass = rank === 1 ? styles.rank1 : rank === 2 ? styles.rank2 : rank === 3 ? styles.rank3 : "";

                  return (
                    <li
                      className={styles.item}
                      key={row.key}
                      onMouseEnter={() => setHoveredRowKey(row.key)}
                      onMouseLeave={() => setHoveredRowKey((prev) => (prev === row.key ? null : prev))}
                    >
                      <div className={styles.rowShell}>
                        <div
                          role="button"
                          tabIndex={0}
                          className={`${styles.row}${!hasMultiDay ? ` ${styles.rowNoTrend}` : ""}${isHighlighted ? ` ${styles.rowHighlighted}` : ""}`}
                          aria-expanded={open}
                          aria-controls={`model-members-${rank}`}
                          onClick={() => setExpanded(open ? null : row.key)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              setExpanded(open ? null : row.key);
                            }
                          }}
                        >
                          <span className={`${styles.rankBadge} ${rankClass}`}>{rank}</span>

                          <span className={styles.nameWrap}>
                            <span className={styles.nameLine}>
                              {seriesColor && (
                                <span
                                  className={styles.legendDot}
                                  style={{ "--pill-color": seriesColor } as CSSProperties}
                                  aria-hidden="true"
                                />
                              )}
                              <span className={styles.nameText}>{row.model}</span>
                            </span>
                            <span className={styles.subLine}>
                              <span>{row.userCount} 人在用</span>
                              {row.sources.map((src) => (
                                <span className={styles.sourceTag} key={src}>{SOURCE_LABELS[src]}</span>
                              ))}
                            </span>
                          </span>

                          {hasMultiDay && (
                            <DailyMiniBars
                              row={row}
                              metric={activeMetric}
                              currency={activeCurrency}
                              globalDailyMax={globalDailyMax}
                              color={seriesColor}
                            />
                          )}

                          <span className={styles.share}>{formatShare(value, totalValue)}</span>
                          <DeltaBadge current={value} previous={siteMetricPrevious(row, activeMetric, activeCurrency)} />

                          <span className={styles.valueWrap}>
                            <span className={styles.valueText}>{piEstimate && row.costIncomplete && "至少 "}{formatMetric(value, activeMetric, activeCurrency)}</span>
                            <span className={styles.valueBar} style={seriesColor ? ({ "--bar-color": seriesColor } as CSSProperties) : undefined}>
                              <span style={{ width: `${maxValue > 0 ? Math.max(2, (value / maxValue) * 100) : 0}%` }} />
                            </span>
                          </span>

                          <span className={styles.rowActions}>
                            {hasMultiDay && (
                              <button
                                type="button"
                                className={`${styles.pinBtn}${validFocusedKey === row.key || isPinned ? ` ${styles.pinBtnActive}` : ""}`}
                                title={
                                  inTopFive
                                    ? (validFocusedKey === row.key ? "取消在上方曲线聚焦" : "在上方曲线单独聚焦")
                                    : (isPinned ? "移出上方曲线对比" : "加入上方曲线对比")
                                }
                                aria-label={inTopFive ? `在曲线中聚焦 ${row.model}` : `将 ${row.model} 加入曲线对比`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setChartMode("top");
                                  if (inTopFive) {
                                    setFocusedKey((prev) => (prev === row.key ? null : row.key));
                                  } else if (isPinned) {
                                    setPinnedExtraKey(null);
                                    if (focusedKey === row.key) setFocusedKey(null);
                                  } else {
                                    setPinnedExtraKey(row.key);
                                    setFocusedKey(row.key);
                                  }
                                }}
                              >
                                <LineChart size={14} aria-hidden="true" />
                              </button>
                            )}
                            <ChevronDown
                              size={16}
                              className={`${styles.chevron}${open ? ` ${styles.chevronOpen}` : ""}`}
                              aria-hidden="true"
                            />
                          </span>
                        </div>
                      </div>
                      {open && (
                        <div id={`model-members-${rank}`}>
                          <MemberList
                            row={row}
                            report={data}
                            metric={activeMetric}
                            currency={activeCurrency}
                            color={seriesColor}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </>
      )}

      {!hidden && data.rows.some(row => row.costIncomplete) && (
        <p className="notice">部分 Pi Agent 记录缺少定价。美元估算、趋势与合计仅含已知金额，完全未知的模型不参与费用排行。</p>
      )}
      {data.partialModelDays > 0 && (
        <p className="secondary-text" style={{ margin: 0 }}>
          有 {data.partialModelDays} 天的中转站模型明细尚未同步，相关模型的实际用量可能偏低。
        </p>
      )}
    </section>
  );
}
