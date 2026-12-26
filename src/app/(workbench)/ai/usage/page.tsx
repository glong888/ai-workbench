"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { Boxes, Coins, Activity, ChartColumnIncreasing, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { ClientPage, useApi } from "@/components/ClientPage";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { ModelEfficiency } from "@/components/ModelEfficiency";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import { usageDestination, usageSelection } from "@/lib/report-navigation";
import { todayInTimezone } from "@/lib/time";
import { useAccountRefresh } from "@/components/useAccountRefresh";
import { CODEX_ANALYTICS_ACCOUNT_ID, DSH_ANALYTICS_ACCOUNT_ID, GEMINI_ANALYTICS_ACCOUNT_ID, PI_ANALYTICS_ACCOUNT_ID, WORKBUDDY_ANALYTICS_ACCOUNT_ID, groupCosts, stepUsagePeriod, sumReported, usageDates, usagePeriods, type AnalyticsAccount, type AnalyticsDay, type UsageMetric, type UsagePeriod } from "@/lib/usage-analytics";
import { formatUsageCost, formatUsageCount } from "@/lib/usage-format";

interface UsageResponse {
  accounts: AnalyticsAccount[];
  accountId: number | null;
  today: string;
  start: string;
  end: string;
  days: AnalyticsDay[];
}

const metrics = { tokens: "Tokens", requests: "请求数", actualCost: "实扣" } as const;
const metricIcons = { tokens: Boxes, requests: Activity, actualCost: Coins };
const entries = <K extends string, V>(obj: Record<K, V>) => Object.entries(obj) as [K, V][];
const dateLabel = (date: string) => date.slice(5).replace("-", "/");
const countLabel = (value: number | null) => value === null ? "无数据" : formatUsageCount(value);
const costLabel = (value: number, currency: string) => `${currency} ${formatUsageCost(value)}`;

function UsageTrend({ dates, days, metric, metricLabel, currency, selected, onSelect }: {
  dates: string[]; days: AnalyticsDay[]; metric: UsageMetric; metricLabel: string; currency: string; selected: string | null; onSelect: (date: string) => void;
}) {
  const hidden = useAmountsHidden();
  const byDate = new Map(days.map((day) => [day.date, day]));
  const values = dates.map((date) => {
    const day = byDate.get(date);
    return !day || (metric === "actualCost" && day.currency !== currency) ? null : day[metric];
  });
  const max = Math.max(0, ...values.map((value) => value ?? 0));
  const min = Math.min(0, ...values.map((value) => value ?? 0));
  const span = max - min || 1;
  const axis = metric === "actualCost" ? (value: number) => hidden ? amountMask : formatUsageCost(value) : formatUsageCount;
  return <div className="analytics-chart" role="group" aria-label={`${metricLabel}每日趋势`}>
    <div className="analytics-axis" aria-hidden="true"><span>{axis(max)}</span><span>{axis(min)}</span></div>
    <div className="analytics-plot" style={{ "--day-count": dates.length, "--zero": `${100 * -min / span}%` } as CSSProperties}>
      {dates.map((date, index) => {
        const value = values[index];
        const peak = value !== null && (max > 0 ? value === max : min < 0 && value === min);
        const label = `${date} · ${value === null ? "无数据" : metric === "actualCost" ? hidden ? amountMask : costLabel(value, currency) : countLabel(value)}${peak ? " · 峰值" : ""}`;
        return <button type="button" key={date} title={label} aria-label={label} aria-pressed={selected === date}
          className={`analytics-day${peak ? " peak" : ""}${dates.length > 7 && index % Math.ceil(dates.length / 6) !== 0 ? " sparse-label" : ""}`} onClick={() => onSelect(date)}>
          <span className="analytics-bar-area" aria-hidden="true">{value !== null && <span className="analytics-bar" style={{ bottom: `${100 * (Math.min(0, value) - min) / span}%`, height: `${100 * Math.abs(value) / span}%` }} />}</span>
          <span className="analytics-day-label" aria-hidden="true">{dateLabel(date)}</span>
        </button>;
      })}
    </div>
  </div>;
}

export default function UsageAnalyticsPage() {
  const hidden = useAmountsHidden();
  const params = useSearchParams();
  const accountId = params.get("account") ?? "";
  const { period, date } = usageSelection(params, todayInTimezone("Asia/Shanghai"));
  const [preferredMetric, setMetric] = useState<UsageMetric>("tokens");
  const metric = hidden && preferredMetric === "actualCost" ? "tokens" : preferredMetric;
  const [currencyChoice, setCurrencyChoice] = useState("");
  const [selection, setSelection] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const query = new URLSearchParams({ period });
  if (accountId) query.set("account", accountId);
  if (date) query.set("date", date);
  const { data, lastData: meta, error, refresh } = useApi<UsageResponse | null>(`/api/usage-analytics?${query}`, null);
  const refreshLatest = useRef(refresh);
  useEffect(() => { refreshLatest.current = refresh; }, [refresh]);
  const { refreshAccount, refreshing } = useAccountRefresh(() => refreshLatest.current(), setMessage);
  const account = meta?.accounts.find((item) => item.id === (accountId ? Number(accountId) : meta.accountId));
  const today = meta?.today;
  const dates = data ? usageDates(data.start, data.end) : [];
  const costs = groupCosts(data?.days ?? []);
  const currency = costs.some(([unit]) => unit === currencyChoice) ? currencyChoice : costs[0]?.[0] ?? "";
  const selected = selection && dates.includes(selection) ? selection : null;
  const selectedDay = data?.days.find(({ date }) => date === selected);
  const previous = data && stepUsagePeriod(period, data.start, -1);
  const next = data && stepUsagePeriod(period, data.start, 1);
  function navigate(target: string, nextPeriod: UsagePeriod = period, nextAccount = accountId) {
    const first = meta?.accounts.find(item => String(item.id) === nextAccount)?.firstDate;
    const href = usageDestination(nextAccount, nextPeriod, target, today, first);
    if (href !== location.pathname + location.search) window.history.pushState(null, "", href);
    setSelection(null);
  }
  const isGeminiSource = account?.id === GEMINI_ANALYTICS_ACCOUNT_ID;
  const isCodexSource = account?.id === CODEX_ANALYTICS_ACCOUNT_ID;
  const isWorkbuddySource = account?.id === WORKBUDDY_ANALYTICS_ACCOUNT_ID;
  const isDshSource = account?.id === DSH_ANALYTICS_ACCOUNT_ID;
  const isPiSource = account?.id === PI_ANALYTICS_ACCOUNT_ID;
  const isLocalSynced = isGeminiSource || isCodexSource || isWorkbuddySource || isDshSource || isPiSource;
  const metricLabels = isGeminiSource
    ? { tokens: "Tokens", requests: "请求数", actualCost: "等效官方价" }
    : isDshSource
      ? { tokens: "Tokens", requests: "请求数", actualCost: "官方估算" }
      : isPiSource
        ? { tokens: "Tokens", requests: "请求数", actualCost: "本地估算" }
        : metrics;
  const selectedCost = selectedDay?.actualCost != null && selectedDay.currency
    ? hidden ? amountMask : (selectedDay.costIncomplete ? "至少 " : "") + costLabel(selectedDay.actualCost, selectedDay.currency)
    : `${metricLabels.actualCost}无数据`;
  const syncing = account && refreshing.has(account.id);

  return <ClientPage>
    <WorkspaceHeader area="ai">
      {!isLocalSynced && (
        <button className="button" disabled={!account?.canRefresh || syncing} onClick={() => account && void refreshAccount(account)}>
          <RefreshCw size={15} aria-hidden="true" className={syncing ? "sync-spinner" : undefined} />{syncing ? "同步中" : "刷新用量"}
        </button>
      )}
    </WorkspaceHeader>
    {data && !data.accounts.length && !error ? (
      <section className="analytics-section analytics-empty">
        <ChartColumnIncreasing size={32} aria-hidden="true" />
        <h2>还没有用量数据</h2>
        <p>接入中转站或配置本机同步后，就可以按日期查看请求、Tokens 和模型明细。</p>
        <Link href="/ai?guide=1" className="button primary">打开接入指引</Link>
      </section>
    ) : <>
      <div className="analytics-controls">
        <div className="analytics-control-group">
          <select className="analytics-input" aria-label="用量账户" value={account?.id ?? ""} disabled={!meta?.accounts.length} onChange={(event) => {
            navigate(date, period, event.target.value);
          }}>
            {!meta?.accounts.length && <option value="">{meta ? "暂无可分析的账户" : error ? "无法读取账户" : "读取账户…"}</option>}
            {meta?.accounts.map((item) => <option key={item.id} value={item.id}>{item.name}{item.archived ? "（已归档）" : ""}</option>)}
          </select>
          <div className="filters" role="group" aria-label="统计周期">{entries(usagePeriods).map(([key, label]) => <button key={key} type="button" className={`filter${period === key ? " active" : ""}`} aria-pressed={period === key}
            onClick={() => navigate("", key)}>{label}</button>)}</div>
        </div>
        <div className="analytics-control-group analytics-navigation">
          <button className="icon-button" title="上一周期" aria-label="上一周期" disabled={!previous || !data || data.start <= (account?.firstDate ?? "2000-01-01")}
            onClick={() => previous && navigate(account?.firstDate && previous < account.firstDate ? account.firstDate : previous)}><ChevronLeft size={17} /></button>
          <input className="analytics-input" type="date" aria-label="选择历史日期" min={account?.firstDate ?? "2000-01-01"} max={today} value={date || today || ""} disabled={!today}
            onChange={(event) => { if (event.currentTarget.validity.valid && event.target.value) navigate(event.target.value); }} />
          <button className="icon-button" title="下一周期" aria-label="下一周期" disabled={!next || !today || next > today} onClick={() => next && navigate(next)}><ChevronRight size={17} /></button>
        </div>
      </div>
      {error && <div className="notice page-error" role="alert">{error} <button className="button small" onClick={() => void refresh()}>重新读取</button>{accountId && <button className="button small" onClick={() => navigate("", period, "")}>返回默认账户</button>}</div>}
      {!data ? !error && <div className="empty" role="status">正在读取用量…</div> : <>
        {isLocalSynced && !account?.firstDate && !data.days.length && (
          <p className="notice" role="status">{account?.name} 暂无上报记录，请先在对应的本机同步页完成配对和首次同步。</p>
        )}
        <div className="analytics-context">
          <span>{data.start}{data.end !== data.start && ` 至 ${data.end}`} · 北京时间{isGeminiSource ? " · 来自你的 Gemini 共享/独享同步（等效官方价仅供参考，不计入 API 实扣）" : isCodexSource ? " · 来自你的 Codex 本机定时同步（仅统计请求数与 Tokens，不计入 API 实扣）" : isWorkbuddySource ? " · 来自你的 WorkBuddy 本机定时同步（仅统计请求数与 Tokens，不计入 API 实扣）" : isDshSource ? " · 来自你的 DeepSeek Harness 本机定时同步（默认仅统计 deepseek-official 官方渠道，按官方峰谷单价估算 CNY 花费，不计入中转站 API 实扣）" : isPiSource ? " · 来自你的 Pi Agent 本机定时同步（默认统计全部 provider，按 pi 本地定价估算 USD 花费，不计入中转站 API 实扣）" : ""}</span>
          {!hidden && isPiSource && data.days.some(day => day.costIncomplete) && <span>部分 Pi 记录缺少定价，金额只统计已知部分，缺价样本不计入单位费用。</span>}
          {data.days.some(day => day.provisional) && <span>含站点当日快照，待历史同步后核对，暂无对应模型明细。</span>}
          <span>有记录：{data.days.length} / {dates.length} 天</span>
        </div>
        <dl className="analytics-summary">
          {entries(metricLabels).map(([key, label]) => {
            const Icon = metricIcons[key];
            const total = sumReported(data.days.map((day) => day[key]));
            return <div key={key}><dt><Icon size={17} aria-hidden="true" />{label}</dt><dd>{key === "actualCost" ? (costs.length ? costs.map(([unit, value]) => <span className="analytics-cost" key={unit}>{hidden ? amountMask : (data.days.some(day => day.costIncomplete) ? "至少 " : "") + costLabel(value, unit)}</span>) : "无数据") : countLabel(total.value)}</dd>
              <small>已报告 {total.reported} / {dates.length} 天</small></div>;
          })}
        </dl>
        <div className="analytics-content">
          <section className="analytics-section" aria-labelledby="trend-heading">
            <div className="analytics-heading"><h2 id="trend-heading"><ChartColumnIncreasing size={18} aria-hidden="true" />每日趋势</h2><div className="analytics-control-group">
              <div className="filters" role="group" aria-label="趋势指标">{entries(metricLabels).filter(([key]) => !hidden || key !== "actualCost").map(([key, label]) => <button key={key} className={`filter${metric === key ? " active" : ""}`} aria-pressed={metric === key} onClick={() => setMetric(key)}>{label}</button>)}</div>
              {metric === "actualCost" && (costs.length > 1 ? <select className="analytics-input" aria-label={`${metricLabels.actualCost}币种`} value={currency} onChange={(event) => setCurrencyChoice(event.target.value)}>{costs.map(([unit]) => <option key={unit}>{unit}</option>)}</select> : currency && <span className="secondary-text">{currency}</span>)}
            </div></div>
            <UsageTrend dates={dates} days={data.days} metric={metric} metricLabel={metricLabels[metric]} currency={currency} selected={selected} onSelect={(day) => setSelection(selected === day ? null : day)} />
            <div className="analytics-chart-footer">
              {dates.length > 14 && <select className="analytics-input analytics-day-select" aria-label="查看单日模型" value={selected ?? ""} onChange={(event) => setSelection(event.target.value || null)}>
                <option value="">整个周期</option>
                {dates.map((day) => <option key={day} value={day}>{dateLabel(day)}{data.days.some(({ date }) => date === day) ? "" : " · 无数据"}</option>)}
              </select>}
              <div className="analytics-chart-foot" aria-live="polite">{selectedDay
                ? `${selected} · ${countLabel(selectedDay.requests)} 请求 · ${countLabel(selectedDay.tokens)} Tokens · ${selectedCost}`
                : selected ? `${selected} · 无数据` : "空白日期无数据"}</div>
            </div>
          </section>
          <ModelEfficiency key={`${data.accountId}:${data.start}:${data.end}:${selected ?? "period"}`}
            days={data.days} metric={metric} currency={currency} costMetricLabel={metricLabels.actualCost} isEstimatedCost={isLocalSynced} selected={selected} clear={() => setSelection(null)} />
        </div>
      </>}
      <p className="analytics-note">{isCodexSource
        ? "Codex 用量按北京时间自然日汇总，每周从周一开始。官方周额度按重置时间计算，两者的起止时间可能不同。"
        : "按北京时间自然日汇总，自然周从周一开始。未报告的指标不计作零用量。"}</p>
    </>}
    {message && <button className="toast" role="status" onClick={() => setMessage("")}>{message}</button>}
  </ClientPage>;
}
