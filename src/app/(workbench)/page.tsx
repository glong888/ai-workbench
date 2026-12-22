"use client";

import { useMemo, useState } from "react";
import { ArrowUpRight, CalendarDays, Compass, Eye, EyeOff, ReceiptText, PanelsTopLeft } from "lucide-react";
import Link from "next/link";
import { useApi } from "@/components/ClientPage";
import { FinanceSummary } from "@/components/FinanceSummary";
import { amountMask, useAmountsHiddenControl } from "@/components/HomePrivacy";
import { ResourceBoard } from "@/components/ResourceBoard";
import { PageSkeleton } from "@/components/Skeleton";
import { useAccountRefresh } from "@/components/useAccountRefresh";
import { UsageOverview } from "@/components/UsageOverview";
import { dashboardAlerts, upcomingRenewals } from "@/lib/dashboard-alerts";
import { formatMoneyDisplay, minorToCost, type MonthBill } from "@/lib/finance";
import { emptyResources, type Resources } from "@/lib/resources";
import type { Subscription } from "@/lib/types";
import type { UsageOverview as UsageSummary } from "@/lib/usage-overview";
import discoverStyles from "./discover/discover.module.css";
import styles from "./home.module.css";

interface HomeNewsItem { id: string; sourceName: string; section: string; title: string; titleZh: string; url: string; publishedAt: string; summary: string; }
interface Overview extends Resources { today: string; usage: UsageSummary | null }
interface Ledger { workspaceId?: number; subscriptions: Subscription[]; bill: MonthBill | null }
const emptyLedger: Ledger = { subscriptions: [], bill: null };

export default function HomePage() {
  const { data, error, refresh } = useApi<Overview>("/api/overview?section=core", { ...emptyResources, today: "", usage: null }, 60_000);
  const ledger = useApi(data.usage ? "/api/overview?section=billing" : null, emptyLedger, 180_000);
  const news = useApi<{ latestNews: HomeNewsItem[] }>(data.usage ? "/api/overview?section=news" : null, { latestNews: [] }, 900_000);
  const mismatched = ledger.data.bill !== null && ledger.data.workspaceId !== data.workspaceId;
  const { subscriptions, bill } = mismatched ? emptyLedger : ledger.data;
  // Amount privacy is provided by AppShell keyed by the signed-in account,
  // so this eye stays in sync with the top bar, palette and settings switch.
  const { hidden, toggle } = useAmountsHiddenControl();
  const [message, setMessage] = useState("");
  const reload = async () => { await Promise.all([refresh(), ledger.refresh()]); };
  const { refreshAccount, refreshing } = useAccountRefresh(reload, setMessage);
  const now = new Date().getTime();
  const dueSoon = upcomingRenewals(subscriptions, bill?.today ?? data.today);
  const alerts = dashboardAlerts(data, now, ledger.error ? null : bill, dueSoon);
  const dateText = useMemo(() => data.today ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "full", timeZone: "UTC" }).format(new Date(data.today)) : "正在读取日期", [data.today]);

  const billing = <>
    {mismatched && !ledger.error && <div className="notice page-error" role="alert">账户已切换，请重新读取账单。 <button className="button small" onClick={() => void reload()}>重新读取</button></div>}
    {ledger.error && <div className="notice page-error" role="alert">账单更新失败 · {ledger.error} <button className="button small" onClick={() => void ledger.refresh()}>重新读取</button></div>}
    {ledger.loading && <p className="empty" role="status">正在读取账单…</p>}
    {bill && <FinanceSummary bill={bill} subscriptions={subscriptions} home>
      {dueSoon.length > 0 && <div className={`upcoming-renewals ${styles.renewals}`}>
        <div className="section-heading"><h3>14 天内续费或到期</h3><Link className="text-link" href="/finance#subscriptions">管理订阅 <ArrowUpRight size={14} /></Link></div>
        {dueSoon.map((item) => <div className="renewal-row" key={item.id}>
          <span>{item.name}</span>
          <span className="secondary-text"><time dateTime={item.renewDate!}>{item.renewDate}</time> {item.autoRenew ? "自动续费" : "到期"} · {item.priceMinor === null || !item.currency ? "价格未知" : hidden ? amountMask : formatMoneyDisplay(minorToCost(item.priceMinor), item.currency)}</span>
        </div>)}
      </div>}
    </FinanceSummary>}
  </>;

  const resources = <ResourceBoard key={data.workspaceId} data={data} now={now} refresh={refresh} onRefresh={refreshAccount} refreshing={refreshing}>
    <section className={styles.intro} aria-label="我的额度与余额">
      <PanelsTopLeft size={30} aria-hidden="true" />
      <h2>接入第一个 AI 账户</h2>
      <p>接入中转站、套餐或本机同步后，就能在这里查看用量、余额和额度提醒。</p>
      <Link className="button primary" href="/ai?guide=1">打开接入指引 <ArrowUpRight size={15} /></Link>
    </section>
  </ResourceBoard>;

  return <>
    <header className={styles.header}>
      <div><h1>工作台总览</h1><p><CalendarDays size={15} aria-hidden="true" />{dateText}</p></div>
      <div className={styles.actions}>
        {data.usage && <>
          <button type="button" className="button" aria-pressed={hidden} onClick={toggle}
            aria-label={hidden ? "显示金额" : "隐藏金额"}
            title={hidden ? "显示金额（与顶部按钮、指令面板、设置开关同步）" : "隐藏金额（与顶部按钮、指令面板、设置开关同步）"}>
            {hidden ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            <span className="sr-only">{hidden ? "显示金额" : "隐藏金额"}</span>
          </button>
          <a className="button" href="#monthly-bill"><ReceiptText size={16} aria-hidden="true" />本月账单</a>
        </>}
        <Link className="button primary" href="/ai/usage">用量明细 <ArrowUpRight size={16} aria-hidden="true" /></Link>
      </div>
    </header>
    {error && <div className="notice page-error" role="alert">{data.usage && "刷新失败，已保留上次数据。"}{error} <button className="button small" onClick={() => void reload()}>重新读取</button></div>}
    {data.usage ? <UsageOverview key={data.workspaceId} usage={data.usage} billing={billing} resources={resources} alerts={alerts} /> : !error && <PageSkeleton />}
    <section className={`${discoverStyles.homeDiscoverBar} ${styles.news}`} aria-label="AI 发现速览" data-ag-spotlight="">
      <div className={discoverStyles.cardHead}>
        <h2><Compass size={17} style={{ display: "inline", verticalAlign: "-3px", marginRight: 6, color: "var(--cyan)" }} aria-hidden="true" />AI 发现</h2>
        <div className={discoverStyles.actionRow}>
          <Link className="button small primary" href="/discover?wizard=1" data-ag-magnetic="0.18">AI 选型与直达</Link>
          <Link className="button small" href="/team/models">全站模型调用榜</Link>
          <Link className="button small" href="/discover/rankings?tab=releases">新模型上线</Link>
          <Link className="button small" href="/discover/rankings">AI 排行榜</Link>
          <Link className="button small" href="/discover/news">AI 早报与渠道</Link>
          <Link className="button small" href="/discover/skills">Skill 仓库</Link>
        </div>
      </div>
      {news.error && <p className="notice" role="alert">资讯更新失败 <button className="button small" onClick={() => void news.refresh()}>重新读取</button></p>}
      {news.data.latestNews.length > 0 && (
        <div className={discoverStyles.homeNewsGrid}>
          {news.data.latestNews.map((item) => (
            <a key={item.id} href={item.url} target="_blank" rel="noopener noreferrer" className={discoverStyles.homeNewsCard} data-ag-spotlight="">
              <span className="secondary-text">{item.sourceName} · {item.section}</span>
              <strong>{item.titleZh || item.title}</strong>
              {item.summary && <p>{item.summary}</p>}
            </a>
          ))}
        </div>
      )}
    </section>
    {message && <button className="toast" onClick={() => setMessage("")}>{message}</button>}
  </>;
}
