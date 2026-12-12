"use client";

import { useMemo, useState } from "react";
import { ArrowUpRight, Compass } from "lucide-react";
import Link from "next/link";
import { ClientPage, useApi } from "@/components/ClientPage";
import { ResourceCard } from "@/components/ResourceCard";
import { SharedQuotaCard } from "@/components/SharedQuotaCard";
import { CodexQuota } from "@/components/CodexQuota";
import { WorkbuddySnapshot } from "@/components/WorkbuddySnapshot";
import { DshSnapshot } from "@/components/DshSnapshot";
import { PiSnapshot } from "@/components/PiSnapshot";
import { PageSkeleton } from "@/components/Skeleton";
import type { QuotaReport } from "@/lib/codex-connector";
import type { WorkbuddyReport } from "@/lib/workbuddy-connector";
import type { DshReport } from "@/lib/dsh-connector";
import type { PiReport } from "@/lib/pi-connector";
import type { HomeSharedQuotaSummary } from "@/lib/shared-quota";
import { FinanceSummary } from "@/components/FinanceSummary";
import { formatMoneyDisplay, minorToCost, type MonthBill } from "@/lib/finance";
import { useAccountRefresh } from "@/components/useAccountRefresh";
import { UsageOverview } from "@/components/UsageOverview";
import type { UsageOverview as UsageSummary } from "@/lib/usage-overview";
import type { Account, Subscription } from "@/lib/types";
import discoverStyles from "@/app/(workbench)/discover/discover.module.css";

interface HomeNewsItem { id: string; sourceName: string; section: string; title: string; titleZh: string; url: string; publishedAt: string; summary: string; }
interface Overview { today: string; timezone: string; accounts: Account[]; usage: UsageSummary | null; personalCodex: { report: QuotaReport | null } | null; personalWorkbuddy?: { report: WorkbuddyReport | null } | null; personalDsh?: { report: DshReport | null } | null; personalPi?: { report: PiReport | null } | null; sharedQuotas?: HomeSharedQuotaSummary[]; }

function daysUntil(date: string | null, today: string): number | null {
  if (!date) return null;
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

function isPlanAccount(account: Account) {
  return account.adapter === "glmcoding" || account.adapter === "opencodego" || account.adapter === "codex";
}

export default function HomePage() {
  const { data, error, refresh } = useApi<Overview>("/api/overview?section=core", { today: "", timezone: "Asia/Shanghai", accounts: [], usage: null, personalCodex: null, sharedQuotas: [] }, 60_000);
  const ledger = useApi<{ subscriptions: Subscription[]; bill: MonthBill | null }>(data.usage ? "/api/overview?section=billing" : null, { subscriptions: [], bill: null }, 180_000);
  const news = useApi<{ latestNews: HomeNewsItem[] }>(data.usage ? "/api/overview?section=news" : null, { latestNews: [] }, 900_000);
  const { subscriptions, bill } = ledger.data;
  const [message, setMessage] = useState("");
  const reload = async () => { await Promise.all([refresh(), ledger.refresh()]); };
  const { refreshAccount, refreshing } = useAccountRefresh(reload, setMessage);
  const now = new Date().getTime();
  const dueSoon = subscriptions.filter((item) => { const days = daysUntil(item.renewDate, bill?.today ?? data.today); return days !== null && days <= 14 && days >= 0; });
  const dateText = useMemo(() => data.today ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "full", timeZone: data.timezone }).format(new Date(`${data.today}T12:00:00Z`)) : "正在读取日期", [data.today, data.timezone]);

  const planAccounts = useMemo(() => {
    const order = (a: Account) => (a.adapter === "glmcoding" ? 0 : a.adapter === "opencodego" ? 1 : 2);
    return data.accounts.filter(isPlanAccount).sort((a, b) => order(a) - order(b) || a.id - b.id);
  }, [data.accounts]);

  const walletAccounts = data.accounts.filter((account) => !isPlanAccount(account));

  const hasPlanGroup = planAccounts.length > 0 || (data.sharedQuotas?.length ?? 0) > 0 || Boolean(data.personalCodex) || Boolean(data.personalWorkbuddy?.report) || Boolean(data.personalDsh?.report) || Boolean(data.personalPi?.report);
  const hasWalletGroup = walletAccounts.length > 0;
  const hasAnyResource = hasPlanGroup || hasWalletGroup;

  const billing = <>
    {ledger.error && <div className="notice page-error" role="alert">账单更新失败 · {ledger.error} <button className="button small" onClick={() => void ledger.refresh()}>重新读取</button></div>}
    {ledger.loading && <p className="empty" role="status">正在读取账单…</p>}
    {bill && <FinanceSummary bill={bill} subscriptions={subscriptions} home>
    {dueSoon.length > 0 && <div className="upcoming-renewals">
      <div className="section-heading"><h3>14 天内续费或到期</h3><Link className="text-link" href="/finance#subscriptions">管理订阅 <ArrowUpRight size={14} /></Link></div>
      {dueSoon.map((item) => <div className="renewal-row" key={item.id}><span>{item.name}</span><span className="secondary-text">{item.renewDate} · {item.priceMinor === null || !item.currency ? "价格未知" : formatMoneyDisplay(minorToCost(item.priceMinor), item.currency)}</span></div>)}
    </div>}
    </FinanceSummary>}
  </>;

  const resources = <section aria-label="我的额度与余额">
    <div className="section-heading"><h2>我的额度与余额</h2><Link className="text-link" href="/ai">管理账户 <ArrowUpRight size={14} /></Link></div>
    {!hasAnyResource ? (
      <div className={discoverStyles.leadBar} style={{ marginTop: 14 }}>
        <div className={discoverStyles.leadCopy}>
          <strong>还没有接入中转站或包月订阅</strong>
          <p>30 秒接入你的 Sub2API / New API 中转站、智谱 GLM 或 ChatGPT/Claude 包月，自动追踪余额与续费日。</p>
        </div>
        <Link className="button small primary" href="/ai?guide=1">打开接入指引 <ArrowUpRight size={14} /></Link>
      </div>
    ) : (
      <>
        {hasPlanGroup && (
          <div className="resource-group">
            <div className="resource-group-title">套餐额度</div>
            <div className="resource-grid">
              {planAccounts.map((account) => (
                <ResourceCard key={account.id} account={account} balanceOnly onRefresh={refreshAccount} refreshing={refreshing.has(account.id)} weeklyResetNow={now} />
              ))}
              {(data.sharedQuotas ?? []).map((pool) => (
                <SharedQuotaCard key={`shared-${pool.poolId}`} pool={pool} weeklyResetNow={now} />
              ))}
              {data.personalCodex && (
                <article className="resource-card" aria-label="个人 Codex 额度" data-ag-spotlight="">
                  <div className="resource-top">
                    <div>
                      <h3 className="resource-name">个人 Codex 额度</h3>
                      <div className="resource-sub">ChatGPT · 本机同步</div>
                    </div>
                    <Link className="text-link" href="/ai/codex-connector">{data.personalCodex.report ? "同步设置" : "配置同步"} <ArrowUpRight size={14} /></Link>
                  </div>
                  {data.personalCodex.report ? <CodexQuota report={data.personalCodex.report} now={now} showWeeklyReset barStyle /> : <p className="resource-sub">等待电脑首次上传额度</p>}
                </article>
              )}
              {data.personalWorkbuddy?.report && (
                <article className="resource-card" aria-label="个人 WorkBuddy 用量" data-ag-spotlight="">
                  <div className="resource-top">
                    <div>
                      <h3 className="resource-name">个人 WorkBuddy 用量</h3>
                      <div className="resource-sub">WorkBuddy · 本机同步</div>
                    </div>
                    <Link className="text-link" href="/ai/workbuddy-connector">同步设置 <ArrowUpRight size={14} /></Link>
                  </div>
                  <WorkbuddySnapshot report={data.personalWorkbuddy.report} now={now} compact />
                </article>
              )}
              {data.personalDsh?.report && (
                <article className="resource-card" aria-label="个人 DeepSeek Harness 用量" data-ag-spotlight="">
                  <div className="resource-top">
                    <div>
                      <h3 className="resource-name">个人 DeepSeek Harness 用量</h3>
                      <div className="resource-sub">DeepSeek 官方 · 本机同步</div>
                    </div>
                    <Link className="text-link" href="/ai/dsh-connector">同步设置 <ArrowUpRight size={14} /></Link>
                  </div>
                  <DshSnapshot report={data.personalDsh.report} now={now} compact />
                </article>
              )}
              {data.personalPi?.report && (
                <article className="resource-card" aria-label="个人 Pi Agent 用量" data-ag-spotlight="">
                  <div className="resource-top">
                    <div>
                      <h3 className="resource-name">个人 Pi Agent 用量</h3>
                      <div className="resource-sub">pi / PI-Desktop · 本机同步</div>
                    </div>
                    <Link className="text-link" href="/ai/pi-connector">同步设置 <ArrowUpRight size={14} /></Link>
                  </div>
                  <PiSnapshot report={data.personalPi.report} now={now} compact />
                </article>
              )}
            </div>
          </div>
        )}
        {hasWalletGroup && (
          <div className="resource-group">
            <div className="resource-group-title">中转站余额</div>
            <div className="resource-grid">
              {walletAccounts.map((account) => (
                <ResourceCard key={account.id} account={account} balanceOnly onRefresh={refreshAccount} refreshing={refreshing.has(account.id)} weeklyResetNow={now} />
              ))}
            </div>
          </div>
        )}
      </>
    )}
  </section>;

  return <ClientPage>
    <div className="topbar"><div><h1>AI 工作台</h1><p className="topbar-copy">{dateText}</p></div><Link className="text-link" href="/ai/usage">查看用量明细 <ArrowUpRight size={14} /></Link></div>
    {error && <div className="notice page-error" role="alert">{data.usage && "刷新失败，已保留上次数据。"}{error} <button className="button small" onClick={() => void reload()}>重新读取</button></div>}
    {data.usage ? <UsageOverview usage={data.usage} billing={billing} resources={resources} /> : !error && <PageSkeleton />}
    <section className={discoverStyles.homeDiscoverBar} aria-label="AI 发现速览" data-ag-spotlight="">
      <div className={discoverStyles.cardHead}>
        <div>
          <h2><Compass size={17} style={{ display: "inline", verticalAlign: "-3px", marginRight: 6, color: "var(--cyan)" }} aria-hidden="true" />AI 发现</h2>
          <p className={discoverStyles.cardSub}>不知道该选哪款 AI 或哪种用法？或想逛最新模型动态与 Skill 仓库，从这里直达。</p>
        </div>
        <div className={discoverStyles.actionRow}>
          <Link className="button small primary" href="/discover?wizard=1" data-ag-magnetic="0.18">AI 选型与直达</Link>
          <Link className="button small" href="/team/models">全站模型调用榜</Link>
          <Link className="button small" href="/discover/rankings">AI 榜单与比价</Link>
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
  </ClientPage>;
}
