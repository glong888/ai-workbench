"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Activity, ArrowUpRight, RefreshCw, Search } from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { SiteModelBoard } from "@/components/SiteModelBoard";
import { ModelTimeline, type ReleaseRank } from "@/components/ModelTimeline";
import { ModelRankings } from "@/components/ModelRankings";
import { timestamp } from "@/components/RadarDetails";
import {
  LEADERBOARD_CATEGORIES, PRICEAI_HOME_URL, PRICING_CATEGORIES, PRICING_CATEGORY_META,
  type BoardSnapshot, type BoardStatus, type LeaderboardCategory, type ModelReleaseGroup,
  type PricingCategory, type RadarSyncStatus, type SubscriptionPriceEntry,
} from "@/lib/ai-radar";
import type { RadarSyncSummary } from "@/lib/ai-radar-sync";
import styles from "@/app/(workbench)/discover/discover.module.css";

interface RadarResponse {
  isAdmin: boolean;
  syncStatuses: RadarSyncStatus[];
  nowIso: string;
  boards?: BoardSnapshot[];
  defaults?: Record<LeaderboardCategory, BoardStatus>;
  releases?: ModelReleaseGroup[];
  ranks?: ReleaseRank[];
  prices?: SubscriptionPriceEntry[];
}

export function AiRadarBoard() {
  const params = useSearchParams();
  const view = params.get("tab");
  const tab = view === "releases" || view === "pricing" || view === "usage" ? view : "leaderboard";
  const category = LEADERBOARD_CATEGORIES.find(cat => cat === params.get("category")) ?? "text";
  const href = `/discover/rankings${tab === "leaderboard" || tab === "usage" ? "" : `?tab=${tab}`}`;
  const radar = useApi<RadarResponse | null>(tab === "usage" ? null : `/api/discover/radar?view=${tab}`, null, 120_000);
  const data = radar.data;
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState({ href: "", text: "" });
  const scope = tab === "pricing" ? "priceai" : tab === "leaderboard" ? category : "releases";
  async function sync() {
    if (syncing) return;
    setSyncing(true);
    setNotice({ href, text: "" });
    try {
      const { summary } = await apiRequest<{ summary: RadarSyncSummary }>("/api/discover/radar?view=status", {
        method: "POST", body: JSON.stringify({ action: "sync", scope }),
      });
      await radar.refresh();
      const result = summary.leaderboard ?? summary.releases ?? summary.priceai;
      setNotice({ href, text: result?.error || (summary.leaderboard?.partial ? "部分来源未能更新，已保留可用数据。" : "已检查最新数据。") });
    } catch (error) {
      setNotice({ href, text: error instanceof Error ? error.message : "同步失败" });
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className={styles.pageStack}>
      <WorkspaceHeader area="discover" activeHref={href}>
        {tab === "usage" ? <Link className="button small" href="/discover/rankings">返回 AI 排行榜</Link> : (
          <Link className="button small" href="/discover/rankings?tab=usage"><Activity size={15} />本站调用</Link>
        )}
        {data?.isAdmin && (
          <button className="button small" disabled={syncing} onClick={() => void sync()}>
            <RefreshCw size={14} className={syncing ? "sync-spinner" : undefined} />
            {syncing ? "检查中…" : tab === "leaderboard" ? "同步本榜" : tab === "releases" ? "同步模型" : "同步比价"}
          </button>
        )}
      </WorkspaceHeader>
      {tab === "usage" && <SiteModelBoard />}
      {tab !== "usage" && radar.loading && <p className="empty" role="status">正在读取数据…</p>}
      {radar.error && <p className="notice" role="alert">{radar.error} <button className="button small" onClick={() => void radar.refresh()}>重新读取</button></p>}
      {notice.href === href && notice.text && <div role="status" className="secondary-text">{notice.text}</div>}
      {data?.releases && <ModelTimeline key={params.get("q")} initialSearch={params.get("q") ?? ""} nowIso={data.nowIso}
        releases={data.releases} ranks={data.ranks ?? []} status={data.syncStatuses.find(s => s.sourceKey === "releases")} />}
      {data?.boards && data.defaults && <ModelRankings key={params.toString()} category={category} nowIso={data.nowIso}
        boards={data.boards} primary={data.defaults[category]} source={params.get("source")} model={params.get("model")} />}
      {data?.prices && <Pricing prices={data.prices} status={data.syncStatuses.find(s => s.sourceKey === "priceai")} />}
    </div>
  );
}

function Pricing({ prices, status }: { prices: SubscriptionPriceEntry[]; status?: RadarSyncStatus }) {
  const [category, setCategory] = useState<PricingCategory | "all">("all");
  const [directOnly, setDirectOnly] = useState(false);
  const [search, setSearch] = useState("");
  const filtered = prices.filter(item => (category === "all" || category === item.category)
    && (!directOnly || item.networkHint.includes("国内"))
    && `${item.service} ${item.planName} ${item.channelNote} ${item.networkHint}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <section className={styles.card} aria-label="各家 AI 订阅比价">
      <div className={styles.cardHead}>
        <div><h2>订阅比价</h2><p className={styles.cardSub}>官方标价与 <a className="text-link" href={PRICEAI_HOME_URL} target="_blank" rel="noopener noreferrer">PriceAI ↗</a> 渠道行情。购买前请核对质保条款。</p></div>
        <label className="library-search"><Search size={15}/><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索服务或套餐" /></label>
      </div>
      <div className={styles.chipRow}>
        {(["all", ...PRICING_CATEGORIES] as const).map(cat => <button key={cat} className={styles.chipBtn} aria-pressed={category === cat} onClick={() => setCategory(cat)}>{cat === "all" ? "全部服务" : PRICING_CATEGORY_META[cat].label}</button>)}
        <label className="check-label"><input type="checkbox" checked={directOnly} onChange={e => setDirectOnly(e.target.checked)} />仅看国内直连</label>
      </div>
      {status?.lastError && <p className="notice">渠道报价暂未更新。上次成功同步 {timestamp(status.lastOkAt)}，下方价格仅供参考。</p>}
      {!filtered.length && <p className="empty">没有符合条件的套餐。</p>}
      <div className={styles.cardGrid}>
        {filtered.map(item => <article className={styles.itemCard} key={item.slug}>
          <div className={styles.cardHead}><h3 className={styles.itemTitle}>{item.service} · {item.planName}</h3><span className="tag">{item.billingCycle}</span></div>
          <div className={styles.metaRow}>
            <strong>官方 {item.officialPriceUsd != null ? `$${item.officialPriceUsd}` : item.officialPriceCny == null ? "按需报价" : item.officialPriceCny === 0 ? "免费 / 按量" : `¥${item.officialPriceCny}`}</strong>
            {item.officialPriceUsd != null && item.officialPriceCny != null && <span>约 ¥{item.officialPriceCny}</span>}
            {item.channelLowCny != null && <strong className="tag cyan">渠道 ¥{item.channelLowCny} 起 · {item.stockStatus}</strong>}
          </div>
          <p className={styles.itemMuted}>{item.channelNote}</p>
          <div className={styles.metaRow}>{[item.networkHint, item.paymentHint].map(hint => hint && <span className="tag" key={hint}>{hint}</span>)}</div>
          <div className={styles.cardFooter}>
            <a className="text-link" href={PRICEAI_HOME_URL} target="_blank" rel="noopener noreferrer">PriceAI 查底价 <ArrowUpRight size={13}/></a>
            {item.sourceUrl && <a className="text-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">{item.sourceType === "priceai_live" ? `渠道 · ${timestamp(item.updatedAt)}` : "官网"} ↗</a>}
          </div>
        </article>)}
      </div>
    </section>
  );
}
