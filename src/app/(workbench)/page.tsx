"use client";

import { useMemo, useState } from "react";
import { ArrowUpRight, Compass, LoaderCircle, RefreshCw } from "lucide-react";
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
import { formatUsageCost } from "@/lib/usage-format";
import { useAccountRefresh } from "@/components/useAccountRefresh";
import { UsageOverview } from "@/components/UsageOverview";
import type { UsageOverview as UsageSummary } from "@/lib/usage-overview";
import type { Account, Subscription } from "@/lib/types";
import discoverStyles from "@/app/(workbench)/discover/discover.module.css";

interface HomeNewsItem { id: string; sourceName: string; section: string; title: string; titleZh: string; url: string; publishedAt: string; summary: string; }
interface Overview { today: string; timezone: string; accounts: Account[]; subscriptions: Subscription[]; bill: MonthBill | null; usage: UsageSummary | null; personalCodex: { report: QuotaReport | null } | null; personalWorkbuddy?: { report: WorkbuddyReport | null } | null; personalDsh?: { report: DshReport | null } | null; personalPi?: { report: PiReport | null } | null; sharedQuotas?: HomeSharedQuotaSummary[]; latestNews?: HomeNewsItem[]; }

function daysUntil(date: string | null, today: string): number | null {
  if (!date) return null;
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

function isPlanAccount(account: Account) {
  return account.adapter === "glmcoding" || account.adapter === "opencodego" || account.adapter === "codex";
}

function hostLabel(baseUrl: string | null) {
  if (!baseUrl) return "Sub2API 中转站";
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  }
}

type WalletDisplayItem =
  | { kind: "single"; account: Account }
  | { kind: "merged-sub2api"; key: string; host: string; currency: string; balance: number; accounts: Account[]; sampledAt: string | null; hasError: boolean };

function groupWalletAccounts(accounts: Account[]): WalletDisplayItem[] {
  const result: WalletDisplayItem[] = [];
  const sub2apiGroups = new Map<string, Account[]>();

  for (const account of accounts) {
    const snap = account.sub2apiUsage?.snapshot;
    if (account.adapter === "sub2api" && account.baseUrl && snap?.currency && snap.walletBalance != null) {
      const normalizedBase = account.baseUrl.trim().replace(/\/+$/, "").toLowerCase();
      const groupKey = `${normalizedBase}|${snap.currency}|${snap.walletBalance}`;
      const list = sub2apiGroups.get(groupKey) ?? [];
      list.push(account);
      sub2apiGroups.set(groupKey, list);
    } else {
      result.push({ kind: "single", account });
    }
  }

  for (const [key, group] of sub2apiGroups) {
    if (group.length === 1) {
      result.push({ kind: "single", account: group[0] });
    } else {
      const snap = group[0].sub2apiUsage!.snapshot!;
      const sampledAt = group
        .map((acc) => acc.sub2apiUsage?.sampledAt ?? null)
        .filter((v): v is string => Boolean(v))
        .sort()
        .at(-1) ?? null;
      const hasError = group.some((acc) => acc.sub2apiUsage?.status === "error");
      result.push({
        kind: "merged-sub2api",
        key,
        host: hostLabel(group[0].baseUrl),
        currency: snap.currency!,
        balance: snap.walletBalance!,
        accounts: group,
        sampledAt,
        hasError,
      });
    }
  }
  return result;
}

export default function HomePage() {
  const { data, error, refresh } = useApi<Overview>("/api/overview", { today: "", timezone: "Asia/Shanghai", accounts: [], subscriptions: [], bill: null, usage: null, personalCodex: null, sharedQuotas: [] });
  const [message, setMessage] = useState("");
  const { refreshAccount, refreshing } = useAccountRefresh(refresh, setMessage);
  const now = new Date().getTime();
  const dueSoon = data.subscriptions.filter((item) => { const days = daysUntil(item.renewDate, data.bill?.today ?? data.today); return days !== null && days <= 14 && days >= 0; });
  const dateText = useMemo(() => data.today ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "full", timeZone: data.timezone }).format(new Date(`${data.today}T12:00:00Z`)) : "正在读取日期", [data.today, data.timezone]);

  const planAccounts = useMemo(() => {
    const order = (a: Account) => (a.adapter === "glmcoding" ? 0 : a.adapter === "opencodego" ? 1 : 2);
    return data.accounts.filter(isPlanAccount).sort((a, b) => order(a) - order(b) || a.id - b.id);
  }, [data.accounts]);

  const walletItems = useMemo(
    () => groupWalletAccounts(data.accounts.filter((account) => !isPlanAccount(account))),
    [data.accounts],
  );

  const hasPlanGroup = planAccounts.length > 0 || (data.sharedQuotas?.length ?? 0) > 0 || Boolean(data.personalCodex) || Boolean(data.personalWorkbuddy?.report) || Boolean(data.personalDsh?.report) || Boolean(data.personalPi?.report);
  const hasWalletGroup = walletItems.length > 0;
  const hasAnyResource = hasPlanGroup || hasWalletGroup;

  const billing = data.bill && <FinanceSummary bill={data.bill} subscriptions={data.subscriptions} home>
    {dueSoon.length > 0 && <div className="upcoming-renewals">
      <div className="section-heading"><h3>14 天内续费或到期</h3><Link className="text-link" href="/finance#subscriptions">管理订阅 <ArrowUpRight size={14} /></Link></div>
      {dueSoon.map((item) => <div className="renewal-row" key={item.id}><span>{item.name}</span><span className="secondary-text">{item.renewDate} · {item.priceMinor === null || !item.currency ? "价格未知" : formatMoneyDisplay(minorToCost(item.priceMinor), item.currency)}</span></div>)}
    </div>}
  </FinanceSummary>;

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
              {walletItems.map((item) => {
                if (item.kind === "single") {
                  return (
                    <ResourceCard
                      key={item.account.id}
                      account={item.account}
                      balanceOnly
                      onRefresh={refreshAccount}
                      refreshing={refreshing.has(item.account.id)}
                      weeklyResetNow={now}
                    />
                  );
                }
                const leadAccount = item.accounts[0];
                const isBusy = item.accounts.some((acc) => refreshing.has(acc.id));
                return (
                  <article key={item.key} className="resource-card resource-wallet-compact" aria-label={`${item.host} 共享钱包`} data-ag-spotlight="">
                    <div className="resource-top">
                      <div>
                        <h3 className="resource-name">{item.host}</h3>
                        <div className="resource-sub">Sub2API 共享钱包 · {item.accounts.map((a) => a.name).join(" / ")}</div>
                      </div>
                      <button
                        type="button"
                        className="icon-button"
                        data-ag-label="刷新"
                        onClick={() => void refreshAccount(leadAccount)}
                        title={isBusy ? "正在刷新" : "刷新余额"}
                        aria-label={`刷新 ${item.host} 余额`}
                        disabled={isBusy}
                        aria-busy={isBusy}
                      >
                        {isBusy ? <LoaderCircle size={15} className="sync-spinner" /> : <RefreshCw size={15} />}
                      </button>
                    </div>
                    <dl className="resource-metrics">
                      <div>
                        <dt>钱包余额</dt>
                        <dd>{item.currency} {formatUsageCost(item.balance)}</dd>
                      </div>
                    </dl>
                    <div className="resource-footer">
                      <span className={`resource-status${item.hasError ? " error" : ""}`}>
                        {item.hasError ? "部分 Key 同步异常" : "更新于"}
                        {item.sampledAt && (
                          <>
                            {" "}
                            <time dateTime={item.sampledAt}>
                              {new Date(item.sampledAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                            </time>
                          </>
                        )}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </>
    )}
  </section>;

  return <ClientPage>
    <div className="topbar"><div><h1>AI 工作台</h1><p className="topbar-copy">{dateText}</p></div><Link className="text-link" href="/ai/usage">查看用量明细 <ArrowUpRight size={14} /></Link></div>
    {error && <div className="notice page-error" role="alert">{error}</div>}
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
      {(data.latestNews?.length ?? 0) > 0 && (
        <div className={discoverStyles.homeNewsGrid}>
          {data.latestNews!.map((item) => (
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
