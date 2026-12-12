"use client";

import Link from "next/link";
import { useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, Bell, ChartColumnIncreasing, ChevronDown, ChevronRight, CircleAlert, Info, Layers3, WalletCards } from "lucide-react";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import type { DashboardAlert } from "@/lib/dashboard-alerts";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { usagePeriods, type UsageMetric, type UsagePeriod } from "@/lib/usage-analytics";
import { formatUsageCost, formatUsageCount } from "@/lib/usage-format";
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

function Trend({ report, hasSub2Api }: { report: PeriodOverview; hasSub2Api: boolean }) {
  const currencies = [...new Set(report.trend.flatMap(({ costs }) => costs.map(([unit]) => unit)))].sort();
  const hasCostData = hasSub2Api && currencies.length > 0;
  const availableKeys = hasCostData ? allMetricKeys : usageOnlyMetricKeys;
  const [metric, setMetric] = useState<UsageMetric>("tokens");
  const [choice, setChoice] = useState("");
  const [inspected, setInspected] = useState<string | null>(null);
  const activeMetric = !hasCostData && metric === "actualCost" ? "tokens" : metric;
  const currency = currencies.includes(choice) ? choice : currencies[0];

  const values = report.trend.map((day) => {
    if (activeMetric === "actualCost") return day.costs.find(([unit]) => unit === currency)?.[1] ?? null;
    return day[activeMetric];
  });
  const reported = values.filter((value): value is number => value !== null);
  const peak = reported.length ? Math.max(...reported) : null;
  const high = Math.max(0, peak ?? 0);
  const low = Math.min(0, ...reported);
  const scale = high - low || 1;
  const point = inspected ? report.trend.findIndex(({ date }) => date === inspected) : values.indexOf(peak);
  const value = point >= 0 ? values[point] : null;
  const axisFormatter = activeMetric === "actualCost" ? formatUsageCost : formatUsageCount;
  const pointLabel = (index: number) => {
    const item = values[index];
    if (item === null) return "无数据";
    if (activeMetric === "actualCost") return `${currency} ${formatUsageCost(item)}`;
    return activeMetric === "tokens" ? `${formatUsageCount(item)} Tokens` : `${formatUsageCount(item)} 次`;
  };
  const peakBadge = activeMetric === "actualCost" ? "最高实扣" : activeMetric === "tokens" ? "最高 Tokens" : "最高请求";

  return <section className={styles.trend} aria-label="用量趋势" data-ag-spotlight="">
    <div className={styles.sectionHead}>
      <h2><ChartColumnIncreasing size={17} aria-hidden="true" />{report.period === "day" ? "最近 7 天" : usagePeriods[report.period]}用量趋势</h2>
      <div className={styles.inlineControls}>
        <div className="filters" role="group" aria-label="趋势指标">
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
      <p className={styles.readout} aria-live="polite">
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
      <div className={styles.chart} style={{ "--zero": `${100 * -low / scale}%` } as CSSProperties}>
        <div className={styles.axis} aria-hidden="true"><span>{axisFormatter(high)}</span><span>{axisFormatter(low)}</span></div>
        <div className={styles.plot} style={{ gridTemplateColumns: `repeat(${values.length}, minmax(0, 1fr))` }}>
          {report.trend.map(({ date }, i) => {
            const amount = values[i];
            const label = `${date} · ${pointLabel(i)}`;
            return <button key={date} type="button" aria-label={label} title={label} aria-pressed={date === inspected}
              onClick={() => setInspected(date === inspected ? null : date)}>
              <span className={styles.track} aria-hidden="true">
                {amount !== null && <span className={amount === peak && peak > 0 ? styles.peak : undefined}
                  style={{ bottom: `${100 * (Math.min(0, amount) - low) / scale}%`, height: `${100 * Math.abs(amount) / scale}%` }} />}
              </span>
              <time dateTime={date}>{(values.length <= 7 || i === 0 || i === values.length - 1 || (i % 7 === 0 && i < values.length - 3)) && shortDate(date)}</time>
            </button>;
          })}
        </div>
      </div>
      {values.length > 7 && <select className={styles.dayPicker} aria-label="查看单日用量" value={inspected ?? ""} onChange={(event) => setInspected(event.target.value || null)}>
        <option value="">查看峰值</option>
        {report.trend.map(({ date }, index) => <option key={date} value={date}>{shortDate(date)} · {pointLabel(index)}</option>)}
      </select>}
    </>}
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
  return <ol className={styles.ranks} aria-label={label}>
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
        <div className={styles.rankTrack} aria-hidden="true"><i style={{ width: `${largest ? Math.abs(amount) / largest * 100 : 0}%` }} /></div>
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
      <dt>用量最高来源</dt>
      <dd>{fmtLeader(topAccount, Boolean(report.accountUsage.tokens[0]))}</dd>
    </div>
    <div>
      <dt>用量最高模型</dt>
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

export function UsageOverview({ usage, billing, resources, alerts }: { usage: UsageSummary; billing: ReactNode; resources: ReactNode; alerts: DashboardAlert[] }) {
  const hidden = useAmountsHidden();
  const [period, setPeriod] = useState<UsagePeriod>("month");
  const report = usage.periods.find((item) => item.period === period)!;
  const hasSub2Api = usage.accountCount > 0;
  const hasAnyUsage = hasSub2Api || usage.hasGemini || usage.hasCodex || usage.hasWorkbuddy || usage.hasDsh || usage.hasPi || usage.hasGlm;
  const costStatus = overviewCostStatus(report.coverage);
  const showCosts = hasSub2Api && !hidden;

  return <div className={styles.dashboard}>
    {hasAnyUsage && <>
      <section className={styles.hero} aria-label="用量总览">
        <div className={styles.sectionHead}>
          <h2>{usagePeriods[period]}用量总览</h2>
          <div className={styles.periods} role="group" aria-label="总览周期">
            {usage.periods.map((item) => (
              <button type="button" key={item.period} aria-pressed={period === item.period} onClick={() => setPeriod(item.period)}>
                {usagePeriods[item.period]}
              </button>
            ))}
          </div>
        </div>
        <dl className={styles.metrics}>
          <div>
            <dt>Tokens</dt>
            <dd title={report.tokens === null ? undefined : `${count.format(report.tokens)} Tokens`}>
              {report.tokens === null ? "暂无数据" : formatUsageCount(report.tokens)}
            </dd>
          </div>
          <div>
            <dt>总请求数</dt>
            <dd title={report.requests?.toLocaleString("zh-CN")}>
              {report.requests === null ? "暂无数据" : `${formatUsageCount(report.requests)} 次`}
            </dd>
          </div>
          {hasSub2Api ? (
            <div>
              <dt>API 实扣{report.costs.length > 0 && costStatus && <small>{costStatus}</small>}</dt>
              <dd>{!report.costs.length ? costStatus : hidden ? amountMask : report.costs.map(([unit, amount]) => (
                <span key={unit}>{unit} {formatUsageCost(amount)}</span>
              ))}</dd>
            </div>
          ) : (
            <div><dt>活跃来源</dt><dd>{report.activeSources.length}</dd></div>
          )}
        </dl>
        <UsageLeaders report={report} />
        {showCosts && report.costs.some(([unit]) => unit === "USD") && <p className={styles.caption}>中转站按原始单位显示，账单每 1 USD 记作 ¥1。</p>}
        <p className={styles.caption}>
          {shortDate(report.start)}{report.end !== report.start && ` – ${shortDate(report.end)}`} · 北京时间
          {report.activeSources.length > 0 && ` · ${report.activeSources.join(" / ")}`}
        </p>
      </section>
      <Trend key={period} report={report} hasSub2Api={showCosts} />
    </>}
    <Attention alerts={alerts} />
    <div className={styles.resources}>{resources}</div>
    <div id="monthly-bill" className={styles.billingBand}>{billing}</div>
    {hasAnyUsage && (
      <div className={styles.rankings}>
        <AccountRanking report={report} hasSub2Api={showCosts} />
        <ModelRanking report={report} hasSub2Api={showCosts} />
      </div>
    )}
  </div>;
}
