"use client";

import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { ArrowUpRight, Bell, ChartColumnIncreasing, ChevronDown, ChevronRight, CircleAlert, Info, Layers3, WalletCards, Coins, Activity, Boxes, ChartSpline, ScanLine } from "lucide-react";
import { AnimatedCount, followSpotlight, RevealBeam, SelectionMarker } from "./WorkbenchMotion";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import type { DashboardAlert } from "@/lib/dashboard-alerts";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { usagePeriods, type UsageMetric, type UsagePeriod } from "@/lib/usage-analytics";
import { formatUsageAverage, formatUsageCost, formatUsageCount } from "@/lib/usage-format";
import { overviewCostStatus, type PeriodOverview, type RankedAmount, type UsageOverview as UsageSummary } from "@/lib/usage-overview";
import styles from "./UsageOverview.module.css";

const count = new Intl.NumberFormat("zh-CN");
const preciseCost = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 8 });
const shortDate = (date: string) => date.slice(5).replace("-", "/");
const metricLabels: Record<UsageMetric, string> = { tokens: "Tokens", requests: "请求数", actualCost: "实扣" };
const allMetricKeys: UsageMetric[] = ["tokens", "requests", "actualCost"];
const usageOnlyMetricKeys: UsageMetric[] = ["tokens", "requests"];

const sourceKindLabel: Record<NonNullable<RankedAmount["sourceKind"]>, string> = {
  relay: "中转站",
  gemini: "同步",
  codex: "同步",
  workbuddy: "同步",
  dsh: "同步",
  pi: "同步",
  glm: "套餐",
};

// Missing days break the line instead of being interpolated or shown as zero.
function AreaLine({ values, low, high, compact = false }: {
  values: (number | null)[]; low: number; high: number; compact?: boolean;
}) {
  const id = useId();
  const scale = high - low || 1;
  const baseline = compact ? 100 : 100 * high / scale;
  const segments: { x: number; y: number }[][] = [];
  values.forEach((value, i) => {
    if (value === null) return;
    if (i === 0 || values[i - 1] === null) segments.push([]);
    segments[segments.length - 1].push({
      x: 100 * (i + 0.5) / values.length,
      y: 100 * (high - value) / scale,
    });
  });
  return <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="currentColor" stopOpacity={compact ? 0.32 : 0.23} />
        <stop offset="1" stopColor="currentColor" stopOpacity="0.015" />
      </linearGradient>
    </defs>
    {segments.map((points) => {
      const first = points[0];
      const last = points[points.length - 1];
      let path = `M${first.x} ${first.y}`;
      if (points.length === 1) path += "h0.001";
      for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1], next = points[i];
        const dx = (next.x - prev.x) * 0.4;
        path += ` C${prev.x + dx} ${prev.y} ${next.x - dx} ${next.y} ${next.x} ${next.y}`;
      }
      return <g key={first.x}>
        <path d={`${path} L${last.x} ${baseline} H${first.x} Z`} fill={`url(#${id})`} />
        <path d={path} fill="none" stroke="currentColor" strokeWidth={compact ? 2 : 3}
          strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </g>;
    })}
  </svg>;
}

function Sparkline({ values }: { values: (number | null)[] }) {
  const samples = values.filter((value): value is number => value !== null);
  if (samples.length < 2) return null;
  const low = Math.min(...samples);
  const high = Math.max(...samples);
  return <span className={styles.spark} aria-hidden="true">
    <AreaLine values={values} high={high + (high === low ? 1 : 0)} low={low - (high - low) * 0.15} compact />
  </span>;
}

function Trend({ report, hasSub2Api, initialMetric = "tokens" }: { report: PeriodOverview; hasSub2Api: boolean; initialMetric?: UsageMetric }) {
  const currencies = [...new Set(report.trend.flatMap(({ costs }) => costs.map(([unit]) => unit)))].sort();
  const hasCostData = hasSub2Api && currencies.length > 0;
  const availableKeys = hasCostData ? allMetricKeys : usageOnlyMetricKeys;
  const [metric, setMetric] = useState<UsageMetric>(initialMetric);
  const [choice, setChoice] = useState("");
  const [selection, setSelection] = useState<{ period: UsagePeriod; date: string | null } | null>(null);
  const inspected = selection?.period === report.period ? selection.date : null;
  const setInspected = (date: string | null) => setSelection({ period: report.period, date });
  const [expanded, setExpanded] = useState(false);
  const [bars, setBars] = useState(false);
  const detailsId = useId();
  const [hovered, setHovered] = useState<string | null>(null);
  const activeMetric = !hasCostData && metric === "actualCost" ? "tokens" : metric;
  const currency = currencies.includes(choice) ? choice : currencies[0];

  const values = report.trend.map((day) => {
    if (activeMetric === "actualCost") return day.costs.find(([unit]) => unit === currency)?.[1] ?? null;
    return day[activeMetric];
  });
  const reported = values.filter((value): value is number => value !== null);
  const peak = reported.length ? Math.max(...reported) : null;
  const high = reported.every((n) => n === 0) ? 1 : Math.max(0, peak ?? 0);
  const low = Math.min(0, ...reported);
  const scale = high - low || 1;
  const selected = report.trend.findIndex(({ date }) => date === (hovered ?? inspected));
  const point = selected < 0 ? values.indexOf(peak) : selected;
  const value = point >= 0 ? values[point] : null;
  const axisFormatter = activeMetric === "actualCost" ? formatUsageCost : formatUsageCount;
  const ticks = [4, 3, 2, 1, 0].map((i) => axisFormatter(low + scale * i / 4));
  const last = values.length - 1;
  const stride = Math.max(1, Math.ceil(last / 6));
  const mean = reported.length ? reported.reduce((a, b) => a + b, 0) / reported.length : 0;
  const peakIndex = values.indexOf(peak);
  const pointLabel = (index: number) => {
    const item = values[index];
    if (item === null) return "无数据";
    if (activeMetric === "actualCost") return `${currency} ${formatUsageCost(item)}`;
    return activeMetric === "tokens" ? `${formatUsageCount(item)} Tokens` : `${formatUsageCount(item)} 次`;
  };
  const peakBadge = activeMetric === "actualCost" ? "最高实扣" : activeMetric === "tokens" ? "最高 Tokens" : "最高请求";

  return <section className={styles.trend} aria-label="用量趋势" data-ag-spotlight="">
    <div className={styles.sectionHead}>
      <h2><ChartSpline size={19} aria-hidden="true" />{report.period === "day" ? "最近 7 天" : usagePeriods[report.period]}用量趋势</h2>
      <div className={styles.inlineControls}>
        <div className="filters" role="group" aria-label="趋势指标">
          <SelectionMarker selection={activeMetric} />
          {availableKeys.map((key) => (
            <button
              key={key}
              type="button"
              className={`filter${activeMetric === key ? " active" : ""}`}
              aria-pressed={activeMetric === key}
              onClick={() => { setMetric(key); setInspected(null); }}
            >
              {metricLabels[key]}
            </button>
          ))}
        </div>
        {activeMetric === "actualCost" && currencies.length > 1 && (
          <select className="analytics-input" aria-label="趋势币种" value={currency} onChange={(event) => { setChoice(event.target.value); setInspected(null); }}>
            {currencies.map((unit) => <option key={unit}>{unit}</option>)}
          </select>
        )}
      </div>
    </div>
    {peak === null ? <p className="empty">这段时间暂无{metricLabels[activeMetric]}记录</p> : <>
      <div className={styles.chartToolbar}>
        <p className={styles.readout} aria-live="polite" aria-atomic="true">
          {point >= 0 && (
            <>
              <time dateTime={report.trend[point].date}>{shortDate(report.trend[point].date)}</time>
              {" "}
              <strong>{pointLabel(point)}</strong>
              {" "}
              {value === peak && peak > 0 && <span>{peakBadge}</span>}
            </>
          )}
        </p>
        <div className={styles.tools}>
          <button type="button" aria-label={bars ? "切换为折线图" : "切换为柱状图"} title={bars ? "折线图" : "柱状图"}
            onClick={() => setBars(!bars)}>
            {bars ? <ChartSpline size={17} aria-hidden="true" /> : <ChartColumnIncreasing size={17} aria-hidden="true" />}
          </button>
          <button type="button" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
            <ScanLine size={15} aria-hidden="true" />统计详情<ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className={styles.disclosure} id={detailsId} aria-hidden={!expanded}>
        <div>
          <dl className={styles.stats}>
            <div><dt>有记录</dt><dd>{reported.length} / {values.length} 天</dd></div>
            <div><dt title="仅计算有记录的日期">日均{activeMetric === "tokens" ? " Tokens" : metricLabels[activeMetric]}</dt>
              <dd>{activeMetric === "actualCost"
                ? `${currency} ${formatUsageCost(mean)}`
                : activeMetric === "requests"
                  ? `${formatUsageAverage(mean)} 次`
                  : formatUsageAverage(mean)}</dd>
            </div>
            <div><dt>峰值日期</dt><dd>{shortDate(report.trend[peakIndex].date)}</dd></div>
          </dl>
        </div>
        {expanded && <RevealBeam />}
      </div>
      <div className={styles.chart}>
        <div className={styles.axis} aria-hidden="true">
          {ticks.map((tick, i) => <span key={i}>
            {i === 0 || i === 4 || (tick !== ticks[i - 1] && tick !== ticks[i + 1]) ? tick : ""}
          </span>)}
        </div>
        <div className={styles.plot} style={{ gridTemplateColumns: `repeat(${values.length}, minmax(0, 1fr))` }}
          onPointerLeave={() => setHovered(null)} onBlur={() => setHovered(null)}>
          {!bars && <AreaLine key={report.period + activeMetric + currency} values={values} high={high} low={low} />}
          {low < 0 && <span className={styles.zero} style={{ top: `${100 * high / scale}%` }} />}
          {report.trend.map(({ date }, i) => {
            const amount = values[i];
            const label = `${date} · ${pointLabel(i)}`;
            const showDate = i === 0 || i === last || (i % stride === 0 && last - i >= stride * 0.7);
            return <button key={date} type="button" aria-label={label} aria-pressed={date === inspected}
              data-minor={i !== last && (i % (stride * 2) !== 0 || (i > 0 && last - i < stride * 1.4)) ? "" : undefined}
              onPointerEnter={(e) => { if (e.pointerType === "mouse") setHovered(date); }}
              onFocus={() => setHovered(date)}
              onKeyDown={(event) => {
                const target = event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1
                  : event.key === "Home" ? 0 : event.key === "End" ? last : null;
                if (target === null) return;
                event.preventDefault();
                event.currentTarget.parentElement?.querySelectorAll("button")[target]?.focus();
              }}
              onClick={() => { setHovered(null); setInspected(date === inspected ? null : date); }}>
              <span className={styles.track} aria-hidden="true">
                {bars && amount !== null && <i key={report.period + activeMetric + currency} className={styles.bar}
                  data-selected={point === i} style={{
                    bottom: `${100 * (Math.min(0, amount) - low) / scale}%`,
                    height: `${100 * Math.abs(amount) / scale}%`,
                    transformOrigin: amount < 0 ? "top" : "bottom",
                  }} />}
                {!bars && amount !== null && (point === i || values.length <= 7 || (values[i - 1] == null && values[i + 1] == null)) &&
                  <span className={point === i ? styles.peak : undefined}
                    style={{ top: `${100 * (high - amount) / scale}%` }} />}
              </span>
              <time dateTime={date}>{showDate && shortDate(date)}</time>
            </button>;
          })}
        </div>
      </div>
      {values.length > 7 && <select className={styles.dayPicker} aria-label="查看单日用量" value={inspected ?? ""} onChange={(event) => setInspected(event.target.value || null)}>
        <option value="">查看峰值</option>
        {report.trend.map(({ date }, index) => <option key={date} value={date}>{shortDate(date)} · {pointLabel(index)}</option>)}
      </select>}
    </>}
    <UsageLeaders report={report} />
  </section>;
}

function RankList({
  rows,
  label,
  metric,
  currency,
}: {
  rows: RankedAmount[];
  label: string;
  metric: UsageMetric;
  currency?: string;
}) {
  const largest = Math.max(...rows.map(({ amount }) => Math.abs(amount)));
  return <ol key={label + currency} className={styles.ranks} aria-label={label}>
    {rows.map(({ key, name, amount, requests, tokens, sourceKind }) => {
      const primaryTitle = metric === "actualCost" && currency
        ? `${currency} ${preciseCost.format(amount / SUB2API_MONEY_SCALE)}`
        : count.format(amount);
      const primaryDisplay = metric === "actualCost" && currency
        ? `${currency} ${formatUsageCost(amount)}`
        : metric === "tokens"
          ? `${formatUsageCount(amount)} Tokens`
          : `${formatUsageCount(amount)} 次`;
      const secondaryDisplay = metric === "tokens" && requests != null && requests > 0
        ? `${formatUsageCount(requests)} 次`
        : metric === "requests" && tokens != null && tokens > 0
          ? `${formatUsageCount(tokens)} Tokens`
          : null;
      return <li key={key}>
        <div className={styles.rankRow}>
          <span className={styles.rankName}>
            <span>{name}</span>
            {sourceKind && <em className={styles.sourceBadge}>{sourceKindLabel[sourceKind]}</em>}
          </span>
          <span className={styles.rankValue}>
            <strong title={primaryTitle}>{primaryDisplay}</strong>
            {secondaryDisplay && <small>{secondaryDisplay}</small>}
          </span>
        </div>
        <div className={styles.rankTrack} aria-hidden="true"><i style={{ transform: `scaleX(${largest ? Math.abs(amount) / largest : 0})` }} /></div>
      </li>;
    })}
  </ol>;
}

function AccountRanking({ report, hasSub2Api }: { report: PeriodOverview; hasSub2Api: boolean }) {
  const [metric, setMetric] = useState<UsageMetric>("tokens");
  const [currencyChoice, setCurrencyChoice] = useState("");
  const hasCostOption = hasSub2Api && report.accounts.length > 0;
  const activeMetric = !hasCostOption && metric === "actualCost" ? "tokens" : metric;
  const availableKeys = hasCostOption ? allMetricKeys : usageOnlyMetricKeys;
  const currencies = report.accounts.map(({ currency }) => currency);
  const currency = currencies.includes(currencyChoice) ? currencyChoice : currencies[0];
  const rows = (activeMetric === "actualCost"
    ? report.accounts.find((group) => group.currency === currency)?.rows
    : report.accountUsage[activeMetric]) ?? [];
  const title = `${usagePeriods[report.period]}账户排行`;

  return <section className={styles.rankPanel} aria-label={title} data-ag-spotlight="">
    <div className={styles.sectionHead}>
      <h2><WalletCards size={17} aria-hidden="true" />{title}</h2>
      <span>前 5 名</span>
    </div>
    <div className={styles.rankControls}>
      <div className="filters" role="group" aria-label="账户排行指标">
        <SelectionMarker selection={activeMetric} />
        {availableKeys.map((key) => (
          <button
            key={key}
            type="button"
            className={`filter${activeMetric === key ? " active" : ""}`}
            aria-pressed={activeMetric === key}
            onClick={() => setMetric(key)}
          >
            {metricLabels[key]}
          </button>
        ))}
      </div>
      {activeMetric === "actualCost" && currencies.length > 1 && (
        <select className="analytics-input" aria-label="账户实扣币种" value={currency} onChange={(event) => setCurrencyChoice(event.target.value)}>
          {currencies.map((unit) => <option key={unit}>{unit}</option>)}
        </select>
      )}
    </div>
    {rows.length ? (
      <RankList rows={rows} label={`${title} · ${metricLabels[activeMetric]}`} metric={activeMetric} currency={activeMetric === "actualCost" ? currency : undefined} />
    ) : (
      <p className="empty">暂无{metricLabels[activeMetric]}数据</p>
    )}
    {activeMetric === "actualCost" && (
      <p className={styles.caption}>实扣视角仅统计按量计费中转站，套餐与本机同步渠道请切至 Tokens 或请求数查看。</p>
    )}
  </section>;
}

function ModelRanking({ report, hasSub2Api }: { report: PeriodOverview; hasSub2Api: boolean }) {
  const [metric, setMetric] = useState<UsageMetric>("tokens");
  const [currencyChoice, setCurrencyChoice] = useState("");
  const hasCostOption = hasSub2Api && report.models.length > 0;
  const activeMetric = !hasCostOption && metric === "actualCost" ? "tokens" : metric;
  const availableKeys = hasCostOption ? allMetricKeys : usageOnlyMetricKeys;
  const currencies = report.models.map(({ currency }) => currency);
  const currency = currencies.includes(currencyChoice) ? currencyChoice : currencies[0];
  const rows = (activeMetric === "actualCost"
    ? report.models.find((group) => group.currency === currency)?.rows
    : report.modelUsage[activeMetric]) ?? [];
  const title = `${usagePeriods[report.period]}模型排行`;
  const hasSyncGap = report.coverage.priced < report.coverage.tracked || report.coverage.verified < report.coverage.tracked;

  return <section className={styles.rankPanel} aria-label={title} data-ag-spotlight="">
    <div className={styles.sectionHead}>
      <h2><Layers3 size={17} aria-hidden="true" />{title}</h2>
      <Link className="text-link" href="/team/models">全站模型榜 <ArrowUpRight size={14} aria-hidden="true" /></Link>
    </div>
    <div className={styles.rankControls}>
      <div className="filters" role="group" aria-label="模型排行指标">
        <SelectionMarker selection={activeMetric} />
        {availableKeys.map((key) => (
          <button
            key={key}
            type="button"
            className={`filter${activeMetric === key ? " active" : ""}`}
            aria-pressed={activeMetric === key}
            onClick={() => setMetric(key)}
          >
            {metricLabels[key]}
          </button>
        ))}
      </div>
      {activeMetric === "actualCost" && currencies.length > 1 && (
        <select className="analytics-input" aria-label="模型实扣币种" value={currency} onChange={(event) => setCurrencyChoice(event.target.value)}>
          {currencies.map((unit) => <option key={unit}>{unit}</option>)}
        </select>
      )}
    </div>
    {rows.length ? (
      <RankList rows={rows} label={`${title} · ${metricLabels[activeMetric]}`} metric={activeMetric} currency={activeMetric === "actualCost" ? currency : undefined} />
    ) : (
      <p className="empty">暂无模型{metricLabels[activeMetric]}数据</p>
    )}
    {hasSyncGap && (
      <p className={styles.caption}>
        部分中转站日期尚未同步完整，可在 <Link className="text-link" href="/ai/usage">用量明细</Link> 查看。
      </p>
    )}
  </section>;
}

function UsageLeaders({ report }: { report: PeriodOverview }) {
  const topAccount = report.accountUsage.tokens[0] ?? report.accountUsage.requests[0] ?? null;
  const topModel = report.modelUsage.tokens[0] ?? report.modelUsage.requests[0] ?? null;
  if (!topAccount && !topModel) return null;
  const scope = usagePeriods[report.period];
  const fmtLeader = (item: RankedAmount | null, byTokens: boolean) => {
    if (!item) return "暂无数据";
    const amountText = byTokens ? `${formatUsageCount(item.amount)} Tokens` : `${formatUsageCount(item.amount)} 次`;
    return <>
      <span>{item.name}</span>
      <small>{amountText}</small>
    </>;
  };
  return <dl className={styles.leaders}>
    <div>
      <dt>{scope}用量最高来源</dt>
      <dd>{fmtLeader(topAccount, Boolean(report.accountUsage.tokens[0]))}</dd>
    </div>
    <div>
      <dt>{scope}用量最高模型</dt>
      <dd>{fmtLeader(topModel, Boolean(report.modelUsage.tokens[0]))}</dd>
    </div>
  </dl>;
}

function Attention({ alerts }: { alerts: DashboardAlert[] }) {
  const [expanded, setExpanded] = useState(false);
  if (!alerts.length) return null;
  const visible = expanded ? alerts : alerts.slice(0, 3);
  return <section className={styles.attention} aria-label="待关注">
    <div className={styles.alertHeading}>
      <h2><Bell size={17} aria-hidden="true" />待关注 <span>{alerts.length}</span></h2>
      {alerts.length > 3 && <button type="button" aria-expanded={expanded} aria-controls="attention-list" onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起" : "查看全部"}<ChevronDown size={15} aria-hidden="true" />
      </button>}
    </div>
    <ul id="attention-list" className={styles.alerts}>
      {visible.map(({ id, title, detail, severity, href }) => {
        const Icon = severity === "info" ? Info : CircleAlert;
        const content = <>
          <Icon size={17} aria-hidden="true" />
          <div><strong>{title}</strong><p>{detail}</p></div>
          <ChevronRight size={16} aria-hidden="true" />
        </>;
        return <li key={id} data-severity={severity}>
          {href.startsWith("#") ? <a href={href}>{content}</a> : <Link prefetch={false} href={href}>{content}</Link>}
        </li>;
      })}
    </ul>
  </section>;
}

export function UsageOverview({
  usage,
  billing,
  resources,
  alerts,
  initialPeriod = "month",
  initialTrendMetric = "tokens",
}: {
  usage: UsageSummary;
  billing: ReactNode;
  resources: ReactNode;
  alerts: DashboardAlert[];
  initialPeriod?: UsagePeriod;
  initialTrendMetric?: UsageMetric;
}) {
  const hidden = useAmountsHidden();
  const [period, setPeriod] = useState<UsagePeriod>(initialPeriod);
  const report = usage.periods.find((item) => item.period === period)!;
  const hasSub2Api = usage.accountCount > 0;
  const hasAnyUsage = hasSub2Api || usage.hasGemini || usage.hasCodex || usage.hasWorkbuddy || usage.hasDsh || usage.hasPi || usage.hasGlm;
  const costStatus = overviewCostStatus(report.coverage);
  const showCosts = hasSub2Api && !hidden;

  return <div className={styles.dashboard}>
    {hasAnyUsage && <>
      <section className={styles.hero} aria-label="用量总览">
        <div className={styles.sectionHead}>
          <div className={styles.range}>
            <h2>用量概览</h2>
            <span>{shortDate(report.start)}{report.end !== report.start && ` – ${shortDate(report.end)}`} · 北京时间</span>
          </div>
          <div className={styles.periods} role="group" aria-label="总览周期">
            <SelectionMarker selection={period} />
            {usage.periods.map((item) => (
              <button type="button" key={item.period} aria-pressed={period === item.period} onClick={() => setPeriod(item.period)}>
                {usagePeriods[item.period]}
              </button>
            ))}
          </div>
        </div>
        <dl className={styles.metrics}>
          <div onPointerMove={followSpotlight} data-ag-spotlight="">
            <dt><Boxes size={19} aria-hidden="true" />Tokens 用量</dt>
            <dd title={report.tokens === null ? undefined : `${count.format(report.tokens)} Tokens`}>
              {report.tokens === null ? "暂无数据" : <AnimatedCount value={report.tokens} />}
            </dd>
            <Sparkline key={period} values={report.trend.map((day) => day.tokens)} />
          </div>
          <div onPointerMove={followSpotlight} data-ag-spotlight="">
            <dt><Activity size={19} aria-hidden="true" />总请求数</dt>
            <dd title={report.requests?.toLocaleString("zh-CN")}>
              {report.requests === null ? "暂无数据" : <AnimatedCount value={report.requests} suffix=" 次" />}
            </dd>
            <Sparkline key={period} values={report.trend.map((day) => day.requests)} />
          </div>
          {hasSub2Api ? (
            <div onPointerMove={followSpotlight} data-ag-spotlight="">
              <dt><Coins size={19} aria-hidden="true" />API 实扣{report.costs.length > 0 && costStatus && <small>{costStatus}</small>}</dt>
              <dd>{!report.costs.length ? costStatus : hidden ? amountMask : report.costs.map(([unit, amount]) => (
                <span key={period + unit} className={styles.cost}>{unit} {formatUsageCost(amount)}</span>
              ))}</dd>
              {showCosts && report.costs.length === 1 && <Sparkline key={period} values={report.trend.map((day) =>
                day.costs.find(([unit]) => unit === report.costs[0][0])?.[1] ?? null
              )} />}
            </div>
          ) : (
            <div onPointerMove={followSpotlight} data-ag-spotlight=""><dt><Layers3 size={19} aria-hidden="true" />活跃来源</dt><dd>{report.activeSources.length}</dd></div>
          )}
        </dl>
        <div className={styles.scope}>
          {report.activeSources.length > 0 && <span>数据来源 · {report.activeSources.join(" / ")}</span>}
          {report.provisional && <span>含站点当日快照，待历史同步后核对。</span>}
          {report.partialCounts && <span>部分请求数或 Tokens 缺失，仅统计已上报数据。</span>}
          {showCosts && report.costs.some(([unit]) => unit === "USD") && <span>中转站按原始单位显示，账单每 1 USD 记作 ¥1。</span>}
        </div>
      </section>
    </>}
    <Attention alerts={alerts} />
    {hasAnyUsage && <>
      <Trend report={report} hasSub2Api={showCosts} initialMetric={initialTrendMetric} />
      <ModelRanking report={report} hasSub2Api={showCosts} />
    </>}
    <div className={styles.resources}>{resources}</div>
    <div id="monthly-bill" className={styles.billingBand}>{billing}</div>
    {hasAnyUsage && <AccountRanking report={report} hasSub2Api={showCosts} />}
  </div>;
}
