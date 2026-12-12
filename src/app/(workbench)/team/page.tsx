"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useApi } from "@/components/ClientPage";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { PodiumDisplay } from "@/components/PodiumDisplay";
import { AvatarDisplay } from "@/components/AvatarDisplay";
import { YesterdayChampion } from "@/components/YesterdayChampion";
import { ChampionQuoteDialog } from "@/components/ChampionQuoteDialog";
import { DEFAULT_USD_TO_CNY, formatMoneyDisplay, toCnyRate } from "@/lib/finance";
import { DEFAULT_CNY_RATE } from "@/lib/shared-quota";
import type { TeamMember, TeamReport } from "@/lib/team-spend";
import { usagePeriods, type UsagePeriod } from "@/lib/usage-analytics";
import { formatUsageCount } from "@/lib/usage-format";
import styles from "./team.module.css";

type Metric = "requests" | "tokens";
const CNY_UNIFIED = "__CNY_TOTAL__";

function formatCurrencyAmount(value: number | null | undefined, currency: string) {
  return value == null ? "未报告" : formatMoneyDisplay(value, currency);
}

function formatCnyFromUsd(usd: number, rate = DEFAULT_CNY_RATE) {
  const cny = usd * rate;
  return cny >= 100 ? `¥${cny.toFixed(0)}` : `¥${cny.toFixed(1)}`;
}

function compare(a: number | null, b: number | null) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function UsageRanking({ users, metric }: { users: TeamMember[]; metric: Metric }) {
  const ranked = users
    .map((member) => ({ member, value: member[metric] }))
    .sort((a, b) => compare(a.value, b.value) || a.member.label.localeCompare(b.member.label));
  
  if (!ranked.some((item) => item.value !== null)) {
    return <p className="empty">本周期暂无已报告用量</p>;
  }

  const podium = ranked.filter((item): item is { member: TeamMember; value: number } => item.value !== null && item.value > 0).slice(0, 3);
  const remaining = ranked.slice(podium.length);

  return <>
    <PodiumDisplay members={podium} metricLabel={metric === "requests" ? "请求数" : "Tokens"} />
    {remaining.length > 0 && <ol className={styles.ranking} role="list" start={podium.length + 1}>{remaining.map(({ member, value }, index) => {
    const actualRank = index + podium.length + 1;
    const partial = metric === "requests" ? member.partialRequests : member.partialTokens;
    return <li className={styles.row} key={member.label}>
      <span className={styles.rank} aria-hidden="true">{value !== null ? actualRank : "—"}</span>
      <div className={styles.nameWrap}>
        <div className={styles.memberName}><AvatarDisplay userId={member.userId} avatarUrl={member.avatarUrl} size="small" /><span className={styles.name}>{member.label}</span></div>
      </div>
      <span className={styles.rankingValue} title={value?.toLocaleString("zh-CN")}>{value === null ? "未报告" : formatUsageCount(value)}
        {value !== null && partial && <small>含部分未同步</small>}
      </span>
    </li>;
    })}</ol>}
  </>;
}

function memberUnifiedCny(member: TeamMember) {
  let apiCny: number | null = null;
  let subCny: number | null = null;
  let dailyCny: number | null = null;
  let apiDays = 0;
  let apiMissingRows = 0;
  let unpricedSubscriptions = 0;
  let isPartial = false;

  for (const item of member.costs) {
    const rate = toCnyRate(item.currency, DEFAULT_USD_TO_CNY);
    if (rate === null) {
      isPartial = true;
      continue;
    }
    if (item.apiCost !== null) apiCny = (apiCny ?? 0) + Math.round(item.apiCost * rate);
    if (item.subscriptionCost !== null) subCny = (subCny ?? 0) + Math.round(item.subscriptionCost * rate);
    if (item.subscriptionDailyAverage !== null) dailyCny = (dailyCny ?? 0) + Math.round(item.subscriptionDailyAverage * rate);
    apiDays = Math.max(apiDays, item.apiDays);
    apiMissingRows += item.apiMissingRows;
    unpricedSubscriptions += item.unpricedSubscriptions;
    if (item.isPartial) isPartial = true;
  }

  const knownTotal = apiCny === null && subCny === null ? null : (apiCny ?? 0) + (subCny ?? 0);
  if (member.costs.length === 0) return null;
  return {
    apiCost: apiCny,
    apiDays,
    apiMissingRows,
    subscriptionDailyAverage: dailyCny,
    subscriptionCost: subCny,
    unpricedSubscriptions,
    knownTotal,
    isPartial,
  };
}

function CostRanking({ users, currency, periodDays }: { users: TeamMember[]; currency: string; periodDays: number }) {
  const isUnified = currency === CNY_UNIFIED;
  const displayCurrency = isUnified ? "CNY" : currency;
  const ranked = users.map((member) => ({
    member,
    cost: isUnified ? memberUnifiedCny(member) : (member.costs.find((item) => item.currency === currency) ?? null),
  })).sort((a, b) => compare(a.cost?.knownTotal ?? null, b.cost?.knownTotal ?? null) || a.member.label.localeCompare(b.member.label));
  const hasAnySpend = ranked.some(({ cost }) => cost?.knownTotal != null);
  const hasAnyGemini = ranked.some(({ member }) => (member.gemini?.costUsd ?? 0) > 0);
  const hasAnyDsh = ranked.some(({ member }) => (member.dsh?.costCny ?? 0) > 0);
  const hasAnyPi = ranked.some(({ member }) => (member.pi?.requests ?? 0) > 0 || (member.pi?.tokens ?? 0) > 0);

  return <>
    {!hasAnySpend && (
      <p className="empty">
        {hasAnyGemini || hasAnyDsh || hasAnyPi ? "本周期暂无已知花费（展开成员可查看 Gemini / DeepSeek / Pi Agent 估算消耗）" : "该币种本周期暂无已知金额"}
      </p>
    )}
    <ol className={`${styles.ranking} ${styles.costRanking}`} role="list">{ranked.map(({ member, cost }, index) => {
      const rank = cost?.knownTotal != null ? index + 1 : "—";
      const gem = member.gemini && member.gemini.costUsd > 0 ? member.gemini : null;
      const dsh = member.dsh && member.dsh.costCny > 0 ? member.dsh : null;
      const pi = member.pi && (member.pi.requests > 0 || member.pi.tokens > 0) ? member.pi : null;
      const canExpand = Boolean(cost || gem || dsh || pi || member.unpricedApiRows > 0 || member.unknownPlanCurrency);
      const row = <>
        <span className={styles.rank} aria-hidden="true">{rank}</span>
        <div className={styles.nameWrap}>
            <div className={styles.memberName}><AvatarDisplay userId={member.userId} avatarUrl={member.avatarUrl} size="small" /><span className={styles.name}>{member.label}</span></div>
          {(cost?.apiCost != null || cost?.subscriptionCost != null) && (
            <span className={styles.nameMeta}>
              {cost?.apiCost != null && <span>中转实扣 {formatCurrencyAmount(cost.apiCost, displayCurrency)}</span>}
              {cost?.subscriptionCost != null && <span>订阅分摊 {formatCurrencyAmount(cost.subscriptionCost, displayCurrency)}</span>}
            </span>
          )}
        </div>
        <span className={styles.rankingValue}>{member.spendHidden ? "已隐藏" : formatCurrencyAmount(cost?.knownTotal, displayCurrency)}
          {cost?.knownTotal != null && cost.isPartial && <small>部分金额</small>}
        </span>
      </>;
      return <li key={member.label}>
        {canExpand ? <details className={styles.costDetails}>
          <summary className={styles.row}>{row}<ChevronDown size={16} aria-hidden="true" /><span className={styles.srOnly}>费用明细</span></summary>
          <dl className={styles.breakdown}>
            <div><dt>中转实扣</dt><dd>{formatCurrencyAmount(cost?.apiCost, displayCurrency)}{cost && cost.apiDays > 0 && <small>{cost.apiDays}/{periodDays} 天有实扣记录</small>}
              {!!cost?.apiMissingRows && <small>{cost.apiMissingRows} 条记录缺少金额</small>}
              {member.unpricedApiRows > 0 && <small>{member.unpricedApiRows} 条记录缺少币种</small>}</dd></div>
            {periodDays > 1 && <div><dt>统计期末订阅日分摊</dt><dd>{formatCurrencyAmount(cost?.subscriptionDailyAverage, displayCurrency)}</dd></div>}
            <div><dt>订阅分摊</dt><dd>{formatCurrencyAmount(cost?.subscriptionCost, displayCurrency)}{!!cost?.unpricedSubscriptions && <small>{cost.unpricedSubscriptions} 项有未知费用</small>}{!!member.unknownPlanCurrency && <small>{member.unknownPlanCurrency} 项缺少币种或历史价格</small>}</dd></div>
            {gem && (
              <div>
                <dt>Gemini 等效消耗</dt>
                <dd>
                  {formatCnyFromUsd(gem.costUsd)}
                  <small>${gem.costUsd.toFixed(2)} · {formatUsageCount(gem.tokens)} Tokens（套餐内用量）</small>
                </dd>
              </div>
            )}
            {dsh && (
              <div>
                <dt>DeepSeek 官方估算</dt>
                <dd>
                  ¥{dsh.costCny.toFixed(2)}
                  <small>{formatUsageCount(dsh.tokens)} Tokens · {formatUsageCount(dsh.requests)} 次（按官方峰谷价估算）</small>
                </dd>
              </div>
            )}
            {pi && (
              <div>
                <dt>Pi Agent 本地估算</dt>
                <dd>
                  {member.spendHidden ? "已隐藏" : pi.costUsd > 0 ? formatCnyFromUsd(pi.costUsd) : "未知"}
                  <small>
                    {!member.spendHidden && pi.costUsd > 0 ? `$${pi.costUsd.toFixed(2)} · ` : ""}
                    {formatUsageCount(pi.tokens)} Tokens · {formatUsageCount(pi.requests)} 次
                    {member.spendHidden ? "" : pi.costUsd > 0 ? "（pi 本地定价，按 1 USD ≈ ¥6.7 折算）" : "（缺少本地定价）"}
                  </small>
                </dd>
              </div>
            )}
          </dl>
        </details> : <div className={styles.row}>{row}</div>}
      </li>;
    })}</ol>
  </>;
}

function TeamRankings({ period, date, setToday, metric, setMetric, currencyChoice, setCurrencyChoice }: {
  period: UsagePeriod; date: string; setToday: (date: string) => void;
  metric: Metric; setMetric: (value: Metric) => void;
  currencyChoice: string; setCurrencyChoice: (value: string) => void;
}) {
  const { data, error, refresh } = useApi<TeamReport | null>(`/api/team-usage?period=${period}${date ? `&date=${encodeURIComponent(date)}` : ""}`, null, 60_000);
  const reportedToday = data?.today;
  const hasForeignCurrency = Boolean(data?.currencies.some((c) => c !== "CNY"));
  const hasAnyGemini = Boolean(data?.users.some((u) => (u.gemini?.tokens ?? 0) > 0 || (u.gemini?.requests ?? 0) > 0));
  const hasAnyDsh = Boolean(data?.users.some((u) => (u.dsh?.costCny ?? 0) > 0));
  const hasAnyPi = Boolean(data?.users.some((u) => (u.pi?.requests ?? 0) > 0 || (u.pi?.tokens ?? 0) > 0));
  const defaultCurrency = hasForeignCurrency ? CNY_UNIFIED : (data?.currencies[0] ?? (hasAnyGemini || hasAnyDsh || hasAnyPi ? "CNY" : undefined));
  const currency = currencyChoice === CNY_UNIFIED && hasForeignCurrency
    ? CNY_UNIFIED
    : data?.currencies.includes(currencyChoice)
      ? currencyChoice
      : defaultCurrency;

  // Keep the date control available while a new period is loading.
  useEffect(() => { if (reportedToday) setToday(reportedToday); }, [reportedToday, setToday]);
  if (error && !data) return <div className="notice page-error" role="alert">{error} <button className="button small" onClick={() => void refresh()}>重新读取</button></div>;
  if (!data) return <p className="empty" role="status">正在读取团队用量…</p>;

  const label = date ? ({ day: "当日", week: "当周", month: "当月" } as const)[period] : usagePeriods[period];
  const unknownCurrency = data.users.reduce((total, user) => total + user.unpricedApiRows, 0);
  const unknownPlanCurrency = data.users.reduce((total, user) => total + (user.unknownPlanCurrency ?? 0), 0);

  return <>
    {error && <div className="notice page-error" role="alert">刷新失败，正在显示上次同步的排行。<button className="button small" onClick={() => void refresh()}>重新读取</button></div>}
    
    <p className={styles.periodLabel}>
      {data.start}{data.start !== data.end && ` 至 ${data.end}`} · 北京时间 · {data.users.length} 位成员 · 每日 23:50 按总 Tokens 评选昨日冠军
    </p>
    <section className={styles.section} aria-labelledby="usage-ranking-heading">
      <div className={styles.sectionHeader}>
        <h2 id="usage-ranking-heading">{label}用量榜</h2>
        <div className={styles.headerActions}>
          <div className="filters" role="group" aria-label="用量排行指标">
            {([["tokens", "Tokens"], ["requests", "请求数"]] as const).map(([key, name]) => (
              <button key={key} type="button" className={`filter${metric === key ? " active" : ""}`} aria-pressed={metric === key} onClick={() => setMetric(key)}>{name}</button>
            ))}
          </div>
        </div>
      </div>
      <UsageRanking users={data.users} metric={metric} />
    </section>
    <section className={styles.section} aria-labelledby="spend-ranking-heading">
      <div className={styles.sectionHeader}><h2 id="spend-ranking-heading">{label}花费榜</h2>
        {hasForeignCurrency ? (
          <label className={styles.currencySelect}>
            显示口径
            <select className="analytics-input" value={currency ?? CNY_UNIFIED} onChange={(event) => setCurrencyChoice(event.target.value)}>
              <option value={CNY_UNIFIED}>折合人民币（¥）</option>
              {data.currencies.map((unit) => <option key={unit} value={unit}>{unit === "CNY" ? "仅人民币（CNY）" : `仅 ${unit}`}</option>)}
            </select>
          </label>
        ) : currency && <span className={styles.currencyLabel}>{currency === "CNY" ? "人民币（CNY）" : currency}</span>}
      </div>
      {currency ? <CostRanking users={data.users} currency={currency} periodDays={data.periodDays} /> : <p className="empty">本周期暂无带币种的花费记录</p>}
      {!currency && unknownCurrency > 0 && <p className={styles.disclosure}>{unknownCurrency} 条 API 记录缺少币种。</p>}
      {!currency && unknownPlanCurrency > 0 && <p className={styles.disclosure}>{unknownPlanCurrency} 项套餐缺少币种或历史价格。</p>}
      {(currency || hasAnyGemini || hasAnyPi) && <details className={styles.disclosure}><summary>费用与估算统计口径</summary>
        <p>中转站每 1 USD 记作 ¥1。月付订阅按当月天数、年付订阅按当年天数分摊。周榜和月榜逐日累计，已到期订阅仍计入有效日期。实际以外币支付的订阅按参考汇率折算，1 USD ≈ ¥{DEFAULT_USD_TO_CNY}。</p>
        {hasAnyGemini && <p>Gemini 同步的请求数与 Tokens 计入用量榜。官方 API 等效消耗按 1 USD ≈ ¥6.7 折算并单独列在成员明细里，不参与花费榜排序。</p>}
        {hasAnyPi && <p>Pi Agent 同步的请求数与 Tokens 计入用量榜。本地模型定价估算按 1 USD ≈ ¥6.7 折算并单独列在成员明细里，缺少定价显示未知，不参与花费榜排序。</p>}
      </details>}
    </section>
  </>;
}

export default function TeamPage() {
  const champion = useApi<{ today: string; isChampionToday: boolean; hasQuote: boolean; yesterdayChampion: { name: string; quote: string } | null } | null>("/api/me/champion-status", null);
  const championToday = champion.data?.today ?? "";
  const [submittedOn, setSubmittedOn] = useState("");
  const [period, setPeriod] = useState<UsagePeriod>("day");
  const [date, setDate] = useState("");
  const [today, setToday] = useState("");
  const [metric, setMetric] = useState<Metric>("tokens");
  const [currencyChoice, setCurrencyChoice] = useState("");
  return <>
    <WorkspaceHeader area="team">
      {champion.data?.isChampionToday && !champion.data.hasQuote && championToday !== submittedOn && (
        <ChampionQuoteDialog key={championToday} onSaved={() => { setSubmittedOn(championToday); void champion.refresh(); }} />
      )}
    </WorkspaceHeader>
    <div className={styles.controls}>
      <div className="filters" role="group" aria-label="统计周期">{([["day", "日"], ["week", "周"], ["month", "月"]] as const).map(([key, label]) => <button key={key} type="button" className={`filter${period === key ? " active" : ""}`} aria-pressed={period === key} onClick={() => setPeriod(key)}>{label}</button>)}</div>
      <div className={styles.dateControls}><label className={styles.currencySelect}>统计日期<input type="date" className="analytics-input" min="1000-01-01" max={today || undefined} value={date || today} disabled={!today} onChange={(event) => { if (event.target.validity.valid) setDate(event.target.value === today ? "" : event.target.value); }} /></label>
        {date && <button className="button small" type="button" onClick={() => setDate("")}>回到当前</button>}</div>
    </div>
    {champion.data?.yesterdayChampion && <YesterdayChampion {...champion.data.yesterdayChampion} />}
    <TeamRankings key={`${period}:${date}`} period={period} date={date} setToday={setToday} metric={metric} setMetric={setMetric} currencyChoice={currencyChoice} setCurrencyChoice={setCurrencyChoice} />
  </>;
}
