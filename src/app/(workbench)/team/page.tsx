"use client";

import { Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, MessageCircle, Trophy } from "lucide-react";
import { useApi } from "@/components/ClientPage";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { PodiumDisplay } from "@/components/PodiumDisplay";
import podiumStyles from "@/components/PodiumDisplay.module.css";
import { PodiumCommentModal } from "@/components/PodiumCommentModal";
import { buildRainDrops, PodiumCommentRain, type PodiumRainDrop } from "@/components/PodiumCommentRain";
import { AvatarDisplay } from "@/components/AvatarDisplay";
import { DailyChampionCard } from "@/components/DailyChampionCard";
import { amountMask, useAmountsHidden } from "@/components/HomePrivacy";
import { ChampionQuoteDialog } from "@/components/ChampionQuoteDialog";
import type { ChampionStatus } from "@/lib/champion";
import { DEFAULT_USD_TO_CNY, formatMoneyDisplay, toCnyRate } from "@/lib/finance";
import { podiumScopeKey, type PodiumCommentRecord, type PodiumCommentScope, type PodiumCommentsResponse } from "@/lib/podium-comments";
import { DEFAULT_CNY_RATE } from "@/lib/shared-quota";
import type { TeamMember, TeamReport } from "@/lib/team-spend";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, usagePeriods, type UsagePeriod } from "@/lib/usage-analytics";
import { formatUsageCount } from "@/lib/usage-format";
import styles from "./team.module.css";

const AUTO_RAIN_STORAGE_KEY = "aiw.podiumRainAuto";
const AUTO_RAIN_EVENT = "aiw-podium-rain-pref";

function subscribeAutoRainPref(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const handler = () => onStoreChange();
  window.addEventListener("storage", handler);
  window.addEventListener(AUTO_RAIN_EVENT, handler);
  return () => {
    window.removeEventListener("storage", handler);
    window.removeEventListener(AUTO_RAIN_EVENT, handler);
  };
}

function getAutoRainSnapshot(): boolean {
  try {
    return window.localStorage.getItem(AUTO_RAIN_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function setAutoRainSnapshot(next: boolean) {
  try {
    window.localStorage.setItem(AUTO_RAIN_STORAGE_KEY, next ? "true" : "false");
    window.dispatchEvent(new Event(AUTO_RAIN_EVENT));
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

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

function UsageRanking({
  users,
  metric,
  period,
  rangeStart,
  rangeEnd,
  periodLabel,
}: {
  users: TeamMember[];
  metric: Metric;
  period: UsagePeriod;
  rangeStart: string;
  rangeEnd: string;
  periodLabel: string;
}) {
  const ranked = users
    .map((member) => ({ member, value: member[metric] }))
    .sort((a, b) => compare(a.value, b.value) || (metric === "tokens"
      ? (b.member.requests ?? 0) - (a.member.requests ?? 0) || a.member.userId - b.member.userId
      : a.member.label.localeCompare(b.member.label)));

  const podium = ranked.filter((item): item is { member: TeamMember; value: number } => item.value !== null && item.value > 0).slice(0, 3);
  const top1 = podium[0]?.member ?? null;
  const metricText = metric === "requests" ? "请求数" : "Tokens";
  const scopeLabel = `${periodLabel}用量榜（${metricText}） · ${rangeStart}${rangeStart !== rangeEnd ? ` 至 ${rangeEnd}` : ""}`;
  const activeScope = top1 ? { period, rangeStart, rangeEnd, metric, targetUserId: top1.userId } : null;
  const scopeKey = activeScope ? podiumScopeKey(activeScope) : "";
  const autoRainEnabled = useSyncExternalStore(subscribeAutoRainPref, getAutoRainSnapshot, () => true);
  const [editor, setEditor] = useState<{
    scope: PodiumCommentScope; label: string; name: string; avatarUrl?: string;
  } | null>(null);
  const stale = !!editor && podiumScopeKey(editor.scope) !== scopeKey;
  const query = activeScope && new URLSearchParams({
    period, start: rangeStart, end: rangeEnd, metric, targetUserId: String(activeScope.targetUserId),
  });
  // Changing the refresh interval also revalidates on open. useApi cancels older reads on writes and scope changes.
  const feed = useApi<PodiumCommentsResponse | null>(query ? `/api/team-podium-comments?${query}` : null, null, editor ? 15_000 : 60_000);
  const visibleCount = feed.data?.totalCount ?? 0;
  const [drops, setDrops] = useState<PodiumRainDrop[]>([]);
  const playedKeysRef = useRef<Set<string>>(new Set());
  const localDropSeqRef = useRef(0);

  const enqueueRain = useCallback((items: readonly PodiumCommentRecord[], key: string) => {
    if (items.length === 0) return;
    const isMobile = typeof window !== "undefined" && window.matchMedia("(max-width: 700px)").matches;
    const nextDrops = buildRainDrops(items, {
      maxDrops: isMobile ? 7 : 12,
      staggerMs: isMobile ? 340 : 260,
      batchKey: `${key}-${Date.now()}`,
    });
    setDrops((prev) => [...prev, ...nextDrops].slice(-18));
  }, []);

  const handleDropFinished = useCallback((instanceId: string) => {
    setDrops((prev) => prev.filter((item) => item.instanceId !== instanceId));
  }, []);

  const handlePreviewLocalDrop = useCallback((
    localEmoji: { id: string; label: string; format: "webp" | "tgs"; mimeType: string; bytes: ArrayBuffer },
    targetUserId: number,
  ) => {
    localDropSeqRef.current += 1;
    const seq = localDropSeqRef.current;
    const previewComment: PodiumCommentRecord = {
      id: -seq,
      period,
      rangeStart,
      rangeEnd,
      metric,
      targetUserId,
      authorUserId: null,
      authorLabel: "本机试放",
      text: localEmoji.label,
      emojis: [],
      createdAt: "",
      canDelete: false,
    };
    const localDrops = buildRainDrops([previewComment], {
      maxDrops: 1,
      batchKey: `local-${localEmoji.id}-${seq}`,
      localAssets: [
        {
          format: localEmoji.format,
          bytes: localEmoji.bytes,
          mimeType: localEmoji.mimeType,
          label: localEmoji.label,
        },
      ],
    });
    setDrops((prev) => [...prev, ...localDrops].slice(-18));
  }, [metric, period, rangeEnd, rangeStart]);

  useEffect(() => {
    if (!scopeKey || !feed.data || playedKeysRef.current.has(scopeKey)) return;
    const { items } = feed.data;
    const frame = window.requestAnimationFrame(() => {
      playedKeysRef.current.add(scopeKey);
      if (autoRainEnabled) enqueueRain(items, scopeKey);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [autoRainEnabled, enqueueRain, feed.data, scopeKey]);

  if (!editor && !ranked.some((item) => item.value !== null)) {
    return <p className="empty">本周期暂无已报告用量</p>;
  }

  const remaining = ranked.slice(podium.length);

  return <>
    <PodiumCommentRain drops={drops.filter(drop => podiumScopeKey(drop.comment) === scopeKey)} onDropFinished={handleDropFinished} />
    <PodiumDisplay
      members={podium}
      metricLabel={metricText}
      top1Footer={top1 && activeScope ? (
        <button
          type="button"
          className={podiumStyles.commentTrigger}
          onClick={() => setEditor({ scope: activeScope, label: scopeLabel, name: top1.label, avatarUrl: top1.avatarUrl })}
          aria-label={visibleCount > 0 ? `查看并给 ${top1.label} 留言（已有 ${visibleCount} 条）` : `给榜首 ${top1.label} 留言`}
        >
          <MessageCircle size={13} aria-hidden="true" />
          <span>{visibleCount > 0 ? `留言 · ${visibleCount}` : "留个言"}</span>
        </button>
      ) : undefined}
    />
    {editor && (
      <PodiumCommentModal
        scope={stale || !activeScope ? editor.scope : activeScope}
        scopeLabel={stale ? editor.label : scopeLabel}
        targetName={editor.name}
        targetAvatarUrl={editor.avatarUrl}
        stale={stale}
        comments={stale ? [] : feed.data?.items ?? []}
        loading={feed.loading}
        loadError={feed.error}
        onRetry={() => void feed.refresh()}
        autoRainEnabled={autoRainEnabled}
        onToggleAutoRain={() => setAutoRainSnapshot(!autoRainEnabled)}
        onReplayRain={() => enqueueRain(feed.data?.items ?? [], `${scopeKey}-replay`)}
        onPreviewLocalDrop={(localEmoji) => handlePreviewLocalDrop(localEmoji, editor.scope.targetUserId)}
        onCommentCreated={(comment) => {
          void feed.refresh();
          enqueueRain([comment], `${scopeKey}-new-${comment.id}`);
        }}
        onCommentDeleted={() => void feed.refresh()}
        onClose={() => setEditor(null)}
      />
    )}
    {remaining.length > 0 && <ol className={styles.ranking} role="list" start={podium.length + 1}>{remaining.map(({ member, value }, index) => {
    const actualRank = index + podium.length + 1;
    const partial = metric === "requests" ? member.partialRequests : member.partialTokens;
    return <li className={styles.row} key={member.userId}>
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
  const hidden = useAmountsHidden();
  const amount = (value: number | null | undefined, unit: string) =>
    hidden && value != null ? amountMask : formatCurrencyAmount(value, unit);
  const cnyFromUsd = (usd: number) => hidden ? amountMask : formatCnyFromUsd(usd);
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
              {cost?.apiCost != null && <span>中转实扣 {amount(cost.apiCost, displayCurrency)}</span>}
              {cost?.subscriptionCost != null && <span>订阅分摊 {amount(cost.subscriptionCost, displayCurrency)}</span>}
            </span>
          )}
        </div>
        <span className={styles.rankingValue}>{member.spendHidden ? "已隐藏" : amount(cost?.knownTotal, displayCurrency)}
          {cost?.knownTotal != null && cost.isPartial && <small>部分金额</small>}
        </span>
      </>;
      return <li key={member.userId}>
        {canExpand ? <details className={styles.costDetails}>
          <summary className={styles.row}>{row}<ChevronDown size={16} aria-hidden="true" /><span className={styles.srOnly}>费用明细</span></summary>
          <dl className={styles.breakdown}>
            <div><dt>中转实扣</dt><dd>{amount(cost?.apiCost, displayCurrency)}{cost && cost.apiDays > 0 && <small>{cost.apiDays}/{periodDays} 天有实扣记录</small>}
              {!!cost?.apiMissingRows && <small>{cost.apiMissingRows} 条记录缺少金额</small>}
              {member.unpricedApiRows > 0 && <small>{member.unpricedApiRows} 条记录缺少币种</small>}</dd></div>
            {periodDays > 1 && <div><dt>统计期末订阅日分摊</dt><dd>{amount(cost?.subscriptionDailyAverage, displayCurrency)}</dd></div>}
            <div><dt>订阅分摊</dt><dd>{amount(cost?.subscriptionCost, displayCurrency)}{!!cost?.unpricedSubscriptions && <small>{cost.unpricedSubscriptions} 项有未知费用</small>}{!!member.unknownPlanCurrency && <small>{member.unknownPlanCurrency} 项缺少币种或历史价格</small>}</dd></div>
            {gem && (
              <div>
                <dt>Gemini 等效消耗</dt>
                <dd>
                  {cnyFromUsd(gem.costUsd)}
                  <small>{hidden ? "" : `$${gem.costUsd.toFixed(2)} · `}{formatUsageCount(gem.tokens)} Tokens（套餐内用量）</small>
                </dd>
              </div>
            )}
            {dsh && (
              <div>
                <dt>DeepSeek 官方估算</dt>
                <dd>
                  {hidden ? amountMask : `¥${dsh.costCny.toFixed(2)}`}
                  <small>{formatUsageCount(dsh.tokens)} Tokens · {formatUsageCount(dsh.requests)} 次（按官方峰谷价估算）</small>
                </dd>
              </div>
            )}
            {pi && (
              <div>
                <dt>Pi Agent 本地估算</dt>
                <dd>
                  {member.spendHidden ? "已隐藏" : pi.costUsd != null ? <>{!hidden && pi.costIncomplete && "至少 "}{cnyFromUsd(pi.costUsd)}</> : "未知"}
                  <small>
                    {!member.spendHidden && !hidden && pi.costUsd != null ? `$${pi.costUsd.toFixed(2)} · ` : ""}
                    {formatUsageCount(pi.tokens)} Tokens · {formatUsageCount(pi.requests)} 次
                    {member.spendHidden ? "" : pi.costUsd != null ? "（pi 本地定价，按 1 USD ≈ ¥6.7 折算）" : "（缺少本地定价）"}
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

function TeamRankings({ report, date, metric, setMetric, currencyChoice, setCurrencyChoice }: {
  report: ReturnType<typeof useApi<TeamReport | null>>; date: string;
  metric: Metric; setMetric: (value: Metric) => void;
  currencyChoice: string; setCurrencyChoice: (value: string) => void;
}) {
  const { data, error, refresh } = report;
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

  if (error && !data) return <div className="notice page-error" role="alert">{error} <button className="button small" onClick={() => void refresh()}>重新读取</button></div>;
  if (!data) return <p className="empty" role="status">正在读取团队用量…</p>;

  const label = date ? ({ day: "当日", week: "当周", month: "当月" } as const)[data.period] : usagePeriods[data.period];
  const unknownCurrency = data.users.reduce((total, user) => total + user.unpricedApiRows, 0);
  const unknownPlanCurrency = data.users.reduce((total, user) => total + (user.unknownPlanCurrency ?? 0), 0);

  return <>
    {error && <div className="notice page-error" role="alert">刷新失败，正在显示上次同步的排行。<button className="button small" onClick={() => void refresh()}>重新读取</button></div>}
    
    <p className={styles.periodLabel}>
      {data.start}{data.start !== data.end && ` 至 ${data.end}`} · 北京时间 · {data.users.length} 位成员 · 每日 23:50 按当日总 Tokens 评选 AI 之王，同分看请求数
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
      <UsageRanking
        users={data.users}
        metric={metric}
        period={data.period}
        rangeStart={data.start}
        rangeEnd={data.end}
        periodLabel={label}
      />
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

function TeamContent() {
  const params = useSearchParams();
  const editDate = params.get("quote");
  const rawPeriod = params.get("period");
  const period = rawPeriod === "week" || rawPeriod === "month" ? rawPeriod : "day";
  const rawDate = params.get("date") ?? "";
  const parsed = new Date(rawDate);
  const date = /^[1-9]\d{3}-\d{2}-\d{2}$/.test(rawDate) && Number.isFinite(parsed.getTime())
    && parsed.toISOString().startsWith(rawDate) && rawDate <= todayInTimezone(ANALYTICS_TIMEZONE) ? rawDate : "";
  const metric = params.get("metric") === "requests" ? "requests" : "tokens";
  const currencyChoice = params.get("currency") ?? "";
  function setFilter(key: string, value: string) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    if (url.href !== window.location.href) window.history.pushState(null, "", url);
  }
  const setPeriod = (value: UsagePeriod) => setFilter("period", value);
  const setDate = (value: string) => setFilter("date", value);
  const setMetric = (value: Metric) => setFilter("metric", value);
  const setCurrencyChoice = (value: string) => setFilter("currency", value);
  const report = useApi<TeamReport | null>(`/api/team-usage?period=${period}${date ? `&date=${encodeURIComponent(date)}` : ""}`, null, 60_000);
  const champion = useApi<ChampionStatus | null>(`/api/me/champion-status${date ? `?date=${encodeURIComponent(date)}` : ""}`, null);
  const today = champion.data?.today ?? report.lastData?.today ?? "";
  const myLatestDate = champion.lastData?.myLatestDate;

  function editQuote(awardDate: string | null) {
    const url = new URL(window.location.href);
    if (awardDate) url.searchParams.set("quote", awardDate);
    else url.searchParams.delete("quote");
    window.history.replaceState(null, "", url);
  }

  return <>
    <WorkspaceHeader area="team">
      {myLatestDate && <button type="button" className="button small" onClick={() => editQuote(myLatestDate)}>
        <Trophy size={15} aria-hidden="true" />我的冠军名言
      </button>}
    </WorkspaceHeader>
    <div className={styles.controls}>
      <div className="filters" role="group" aria-label="统计周期">{([["day", "日"], ["week", "周"], ["month", "月"]] as const).map(([key, label]) => <button key={key} type="button" className={`filter${period === key ? " active" : ""}`} aria-pressed={period === key} onClick={() => setPeriod(key)}>{label}</button>)}</div>
      <div className={styles.dateControls}><label className={styles.currencySelect}>统计日期<input type="date" className="analytics-input" min="1000-01-01" max={today || undefined} value={date || today} disabled={!today} onChange={(event) => { if (event.target.validity.valid) setDate(event.target.value === today ? "" : event.target.value); }} /></label>
        {date && <button className="button small" type="button" onClick={() => setDate("")}>回到当前</button>}</div>
    </div>
    {champion.error && <div className="notice page-error" role="alert">每日之星读取失败。<button type="button" className="button small" onClick={() => void champion.refresh()}>重新读取</button></div>}
    {champion.data && <DailyChampionCard status={champion.data} onEdit={editQuote} />}
    <TeamRankings key={`${period}:${date}`} report={report} date={date} metric={metric} setMetric={setMetric} currencyChoice={currencyChoice} setCurrencyChoice={setCurrencyChoice} />
    {editDate !== null && <ChampionQuoteDialog date={editDate} onDateChange={editQuote} onClose={() => editQuote(null)}
      onSaved={() => { void champion.refresh(); void report.refresh(); }} />}
  </>;
}

export default function TeamPage() {
  return <Suspense><TeamContent /></Suspense>;
}
