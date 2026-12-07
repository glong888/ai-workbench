"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Activity,
  ArrowUpRight,
  Coins,
  RefreshCw,
  Search,
  Sparkles,
  Trophy,
} from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { SiteModelBoard } from "@/components/SiteModelBoard";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import {
  CHINESE_VENDORS,
  LEADERBOARD_CATEGORIES,
  LEADERBOARD_CATEGORY_META,
  PRICEAI_HOME_URL,
  PRICING_CATEGORIES,
  PRICING_CATEGORY_META,
  type LeaderboardCategory,
  type LeaderboardEntry,
  type ModelReleaseEntry,
  type PricingCategory,
  type RadarSyncStatus,
  type SubscriptionPriceEntry,
} from "@/lib/ai-radar";
import styles from "@/app/(workbench)/discover/discover.module.css";

type MainTab = "leaderboard" | "releases" | "pricing" | "usage";
type OriginFilter = "all" | "cn" | "open" | "closed";

interface RadarResponse {
  leaderboards: Record<LeaderboardCategory, LeaderboardEntry[]>;
  releases: ModelReleaseEntry[];
  prices: SubscriptionPriceEntry[];
  syncStatuses: RadarSyncStatus[];
  isAdmin: boolean;
}

const dateTimeFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dateOnlyFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function formatDateTime(iso: string | null): string {
  if (!iso) return "尚未同步";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? dateTimeFmt.format(new Date(ms)) : iso;
}

function formatDateOnly(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? dateOnlyFmt.format(new Date(ms)) : iso;
}

function daysAgo(iso: string, nowMs: number): number | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((nowMs - ms) / 86_400_000));
}

function formatContext(ctx: number | null | undefined): string {
  if (!ctx || ctx <= 0) return "";
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(ctx % 1_000_000 === 0 ? 0 : 1)}M`;
  if (ctx >= 1000) return `${Math.round(ctx / 1000)}K`;
  return String(ctx);
}

function formatApiPrice(prompt: number | null | undefined, completion: number | null | undefined): string {
  if (prompt == null && completion == null) return "";
  if ((prompt ?? 0) === 0 && (completion ?? 0) === 0) return "免费 API";
  const p = prompt != null ? `$${prompt < 1 ? prompt.toFixed(2) : prompt.toFixed(1)}` : "—";
  const c = completion != null ? `$${completion < 1 ? completion.toFixed(2) : completion.toFixed(1)}` : "—";
  return `输入 ${p} / 输出 ${c} (每百万 tok)`;
}

function isChineseModel(vendor: string, name: string): boolean {
  if (CHINESE_VENDORS.has(vendor)) return true;
  return /deepseek|qwen|glm|kimi|minimax|doubao|hunyuan|ernie|step-|baichuan/i.test(name);
}

function formatBoardScore(score: number | null): string {
  if (score == null) return "已上榜";
  return score >= 500 ? `Elo ${score}` : `指数 ${score}`;
}

export function AiRadarBoard() {
  const params = useSearchParams();
  const initialTab: MainTab =
    params.get("tab") === "releases"
      ? "releases"
      : params.get("tab") === "pricing"
        ? "pricing"
        : params.get("tab") === "usage"
          ? "usage"
          : "leaderboard";

  const radarApi = useApi<RadarResponse>("/api/discover/radar", {
    leaderboards: { text: [], code: [], vision: [] },
    releases: [],
    prices: [],
    syncStatuses: [],
    isAdmin: false,
  });

  const [tab, setTab] = useState<MainTab>(initialTab);
  const [lbCategory, setLbCategory] = useState<LeaderboardCategory>("text");
  const [originFilter, setOriginFilter] = useState<OriginFilter>("all");
  const [vendorFilter, setVendorFilter] = useState<string>("all");
  const [freeOnly, setFreeOnly] = useState(false);
  const [priceCategory, setPriceCategory] = useState<PricingCategory | "all">("all");
  const [directCnOnly, setDirectCnOnly] = useState(false);
  const [search, setSearch] = useState("");

  const [syncing, setSyncing] = useState(false);
  const [banner, setBanner] = useState("");
  const [err, setErr] = useState("");

  const [mountNowMs] = useState(() => Date.now());
  const q = search.trim().toLowerCase();

  const { leaderboards, releases, prices, syncStatuses, isAdmin } = radarApi.data;
  const topText = leaderboards.text[0] ?? null;
  const topCode = leaderboards.code[0] ?? null;
  const latestRelease = releases[0] ?? null;

  const activeBoard = useMemo(() => {
    const rows = leaderboards[lbCategory] ?? [];
    return rows.filter((row) => {
      if (originFilter === "cn" && !isChineseModel(row.vendor, row.modelName)) return false;
      if (originFilter === "open" && row.license !== "open") return false;
      if (originFilter === "closed" && row.license === "open") return false;
      if (q && !`${row.modelName} ${row.vendor}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [leaderboards, lbCategory, originFilter, q]);

  const maxScore = useMemo(() => {
    const scores = activeBoard.map((r) => r.score ?? 0).filter((s) => s > 0);
    return scores.length ? Math.max(...scores) : 1500;
  }, [activeBoard]);
  const minScore = useMemo(() => {
    const scores = activeBoard.map((r) => r.score ?? 0).filter((s) => s > 0);
    return scores.length ? Math.min(...scores) - 30 : 1200;
  }, [activeBoard]);

  const topVendors = useMemo(() => {
    const counts = new Map<string, number>();
    for (const rel of releases) {
      if (!rel.vendor) continue;
      counts.set(rel.vendor, (counts.get(rel.vendor) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([v]) => v);
  }, [releases]);

  const filteredReleases = useMemo(() => {
    return releases.filter((rel) => {
      if (vendorFilter !== "all" && rel.vendor !== vendorFilter) return false;
      if (freeOnly && !((rel.promptPricePerM ?? 1) === 0 && (rel.completionPricePerM ?? 1) === 0)) return false;
      if (q && !`${rel.name} ${rel.modelId} ${rel.vendor} ${rel.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [releases, vendorFilter, freeOnly, q]);

  const filteredPrices = useMemo(() => {
    return prices.filter((item) => {
      if (priceCategory !== "all" && item.category !== priceCategory) return false;
      if (directCnOnly && !item.networkHint.includes("国内")) return false;
      if (q && !`${item.service} ${item.planName} ${item.channelNote} ${item.networkHint}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [prices, priceCategory, directCnOnly, q]);

  const priceAiStatus = syncStatuses.find((s) => s.sourceKey === "priceai");

  async function triggerSync(scope: "all" | "leaderboard" | "releases" | "priceai" = "all") {
    if (syncing) return;
    setSyncing(true);
    setBanner("");
    setErr("");
    try {
      const res = await apiRequest<RadarResponse & {
        summary?: {
          leaderboard?: { ok: boolean; count: number; error?: string };
          releases?: { ok: boolean; count: number; newlyAdded: number; error?: string };
          priceai?: { ok: boolean; count: number; error?: string };
        };
      }>("/api/discover/radar", {
        method: "POST",
        body: JSON.stringify({ action: "sync", scope }),
      });
      await radarApi.refresh();
      const parts: string[] = [];
      if (res.summary?.leaderboard) {
        parts.push(res.summary.leaderboard.ok ? `榜单 ${res.summary.leaderboard.count} 条` : `榜单暂不可用（${res.summary.leaderboard.error}）`);
      }
      if (res.summary?.releases) {
        parts.push(res.summary.releases.ok ? `模型目录 ${res.summary.releases.count} 款（新增 ${res.summary.releases.newlyAdded}）` : `模型目录失败`);
      }
      if (res.summary?.priceai) {
        parts.push(res.summary.priceai.ok ? `PriceAI 实时比价 ${res.summary.priceai.count} 项` : `PriceAI 保留官方基准（${res.summary.priceai.error}）`);
      }
      setBanner(`同步完成：${parts.join(" · ")}`);
    } catch (cause) {
      setErr(cause instanceof Error ? cause.message : "同步失败");
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className={styles.pageStack}>
      <WorkspaceHeader area="discover">
        <a
          className="button small"
          href={PRICEAI_HOME_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          打开 PriceAI 原站 <ArrowUpRight size={14} aria-hidden="true" />
        </a>
        {isAdmin && (
          <button
            type="button"
            className="button small primary"
            disabled={syncing}
            onClick={() => void triggerSync("all")}
          >
            <RefreshCw size={14} className={syncing ? "sync-spinner" : undefined} aria-hidden="true" />
            {syncing ? "正在同步…" : "立即同步榜单与比价"}
          </button>
        )}
      </WorkspaceHeader>

      {(err || radarApi.error) && (
        <p className="notice" role="alert" style={{ margin: 0 }}>{err || radarApi.error}</p>
      )}
      {banner && <p className="secondary-text" role="status" style={{ margin: 0 }}>{banner}</p>}

      {/* Top Snapshot Strip: Who is #1 right now? */}
      {tab !== "usage" && (
        <section className={styles.homeNewsGrid} aria-label="AI 实力与更新速览">
          <div className={styles.card} style={{ padding: "15px 18px", gap: 4 }}>
            <span className="secondary-text" style={{ fontSize: 13.5 }}>
              综合最强 #1（{topText?.sourceName || "能力榜"}）
            </span>
            <strong style={{ fontSize: 18, lineHeight: 1.3, color: "var(--forest)", overflowWrap: "anywhere" }}>
              {topText ? topText.modelName : "等待首次同步"}
            </strong>
            <span className="secondary-text" style={{ fontSize: 13 }}>
              {topText
                ? `${topText.vendor || "综合榜"}${topText.score != null ? ` · ${formatBoardScore(topText.score)}` : ""}`
                : "后台每 4 小时自动拉取最新评测排名"}
            </span>
          </div>
          <div className={styles.card} style={{ padding: "15px 18px", gap: 4 }}>
            <span className="secondary-text" style={{ fontSize: 13.5 }}>
              写代码最强 #1（{topCode?.sourceName || "编程榜"}）
            </span>
            <strong style={{ fontSize: 18, lineHeight: 1.3, color: "var(--forest)", overflowWrap: "anywhere" }}>
              {topCode ? topCode.modelName : "等待首次同步"}
            </strong>
            <span className="secondary-text" style={{ fontSize: 13 }}>
              {topCode
                ? `${topCode.vendor || "编程榜"}${topCode.score != null ? ` · ${formatBoardScore(topCode.score)}` : ""}`
                : "覆盖代码生成、排错与工程重构"}
            </span>
          </div>
          <div className={styles.card} style={{ padding: "15px 18px", gap: 4 }}>
            <span className="secondary-text" style={{ fontSize: 13.5 }}>最新上线模型（OpenRouter）</span>
            <strong style={{ fontSize: 18, lineHeight: 1.3, color: "var(--forest)", overflowWrap: "anywhere" }}>
              {latestRelease ? latestRelease.name : "等待首次同步"}
            </strong>
            <span className="secondary-text" style={{ fontSize: 13 }}>
              {latestRelease
                ? `${latestRelease.vendor} · ${formatDateOnly(latestRelease.releasedAt)} 上线 · 共追踪 ${releases.length} 款`
                : "新模型发布后自动同步上线时间与 API 价格"}
            </span>
          </div>
        </section>
      )}

      {/* Main Tab Bar + Search */}
      <div className={styles.toolbar}>
        <div className="ledger-controls" role="group" aria-label="AI 榜单与比价视图">
          <button
            type="button"
            aria-pressed={tab === "leaderboard"}
            onClick={() => setTab("leaderboard")}
          >
            <Trophy size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
            AI 最强榜单
          </button>
          <button
            type="button"
            aria-pressed={tab === "releases"}
            onClick={() => setTab("releases")}
          >
            <Sparkles size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
            新模型上线 ({releases.length})
          </button>
          <button
            type="button"
            aria-pressed={tab === "pricing"}
            onClick={() => setTab("pricing")}
          >
            <Coins size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
            订阅比价 ({prices.length})
          </button>
          <button
            type="button"
            aria-pressed={tab === "usage"}
            onClick={() => setTab("usage")}
          >
            <Activity size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} aria-hidden="true" />
            本站调用
          </button>
        </div>

        {tab !== "usage" && (
          <label className="library-search" style={{ maxWidth: 320, marginLeft: "auto" }}>
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                tab === "leaderboard"
                  ? "搜索模型或厂商（如 Claude / Gemini / DeepSeek）"
                  : tab === "releases"
                    ? "搜索新上线模型名称或厂商"
                    : "搜索 AI 订阅（如 ChatGPT / Cursor / 智谱）"
              }
            />
          </label>
        )}
      </div>

      {/* TAB 1: AI Leaderboard */}
      {tab === "leaderboard" && (
        <section className={styles.card} aria-label="AI 最强榜单">
          <div className={styles.cardHead}>
            <div>
              <h2>{LEADERBOARD_CATEGORY_META[lbCategory].label}排行榜</h2>
              <p className={styles.cardSub}>{LEADERBOARD_CATEGORY_META[lbCategory].desc}</p>
            </div>
            <div className={styles.chipRow} role="group" aria-label="选择榜单赛道">
              {LEADERBOARD_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={styles.chipBtn}
                  aria-pressed={lbCategory === cat}
                  onClick={() => setLbCategory(cat)}
                >
                  {LEADERBOARD_CATEGORY_META[cat].label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.chipRow} role="group" aria-label="按来源筛选模型">
            {(
              [
                ["all", "全部模型"],
                ["cn", "国产模型"],
                ["open", "开源模型"],
                ["closed", "闭源旗舰"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={styles.chipBtn}
                aria-pressed={originFilter === id}
                onClick={() => setOriginFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {activeBoard.length === 0 ? (
            <div className="empty" style={{ display: "grid", justifyItems: "center", gap: 10 }}>
              <span>
                {(leaderboards[lbCategory]?.length ?? 0) === 0
                  ? "暂未拉取该赛道实时榜单（后台 worker 每 4 小时自动同步）。"
                  : "当前筛选条件下没有匹配的模型。"}
              </span>
              {isAdmin && (leaderboards[lbCategory]?.length ?? 0) === 0 && (
                <button
                  type="button"
                  className="button small primary"
                  disabled={syncing}
                  onClick={() => void triggerSync("leaderboard")}
                >
                  <RefreshCw size={14} className={syncing ? "sync-spinner" : undefined} aria-hidden="true" />
                  立即拉取 LMArena 榜单
                </button>
              )}
            </div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {activeBoard.slice(0, 40).map((row) => {
                const rankDelta = row.prevRank != null ? row.prevRank - row.rank : null;
                const scoreSpan = Math.max(10, maxScore - minScore);
                const pct = row.score ? Math.max(12, Math.min(100, ((row.score - minScore) / scoreSpan) * 100)) : 0;
                const apiPriceText = formatApiPrice(row.promptPricePerM, row.completionPricePerM);
                const ctxText = formatContext(row.contextLength);
                const rankTone = row.rank === 1 ? "cyan" : row.rank <= 3 ? "warn" : "";

                return (
                  <div
                    key={`${row.category}-${row.modelKey}`}
                    className={styles.matchItem}
                    style={{
                      background: row.rank <= 3 ? "var(--panel)" : "var(--panel-soft)",
                      borderColor: row.rank === 1 ? "var(--accent-line)" : "var(--line)",
                      gap: "8px 14px",
                    }}
                  >
                    <div className={styles.matchInfo} style={{ flex: "1 1 260px", gap: 5 }}>
                      <div className={styles.metaRow}>
                        <span className={`tag ${rankTone}`} style={{ fontWeight: 700, minWidth: 36, justifyContent: "center" }}>
                          #{row.rank}
                        </span>
                        <strong style={{ fontSize: 15, color: "var(--text)", overflowWrap: "anywhere" }}>
                          {row.modelName}
                        </strong>
                        {row.vendor && <span className="tag">{row.vendor}</span>}
                        {row.license === "open" && <span className="tag cyan">开源</span>}
                        {rankDelta !== null && rankDelta > 0 && (
                          <span className="tag cyan" title={`较上次排名上升 ${rankDelta} 位`}>↑{rankDelta}</span>
                        )}
                        {rankDelta !== null && rankDelta < 0 && (
                          <span className="tag" title={`较上次排名下降 ${Math.abs(rankDelta)} 位`}>↓{Math.abs(rankDelta)}</span>
                        )}
                      </div>
                      <div className={styles.metaRow} style={{ fontSize: 13 }}>
                        {ctxText && <span>上下文 {ctxText}</span>}
                        {apiPriceText && <span>{apiPriceText}</span>}
                        {row.votes != null && row.votes > 0 && <span>{row.votes.toLocaleString()} 次盲测投票</span>}
                      </div>
                    </div>

                    <div style={{ minWidth: 150, display: "grid", gap: 4, justifyItems: "end" }}>
                      <strong style={{ fontSize: 16, fontVariantNumeric: "tabular-nums", color: "var(--forest)" }}>
                        {formatBoardScore(row.score)}
                        {row.ci != null ? <small style={{ fontWeight: 400, color: "var(--muted)", marginLeft: 4 }}>±{row.ci}</small> : null}
                      </strong>
                      {row.score != null && (
                        <div className="plan-bar" style={{ width: 136 }} aria-hidden="true">
                          <div className="plan-bar-fill" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: New Model Releases */}
      {tab === "releases" && (
        <section className={styles.card} aria-label="最新上线 AI 模型">
          <div className={styles.cardHead}>
            <div>
              <h2>新模型上线动态</h2>
              <p className={styles.cardSub}>
                自动同步 OpenRouter 官方公开模型目录，按发布时间倒序展示，近 14 天新发布模型自动高亮。
              </p>
            </div>
            <label className="check-label">
              <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} />
              <span>仅看免费 API 模型</span>
            </label>
          </div>

          {topVendors.length > 0 && (
            <div className={styles.chipRow} role="group" aria-label="按厂商筛选新模型">
              <button
                type="button"
                className={styles.chipBtn}
                aria-pressed={vendorFilter === "all"}
                onClick={() => setVendorFilter("all")}
              >
                全部厂商
              </button>
              {topVendors.map((vendor) => (
                <button
                  key={vendor}
                  type="button"
                  className={styles.chipBtn}
                  aria-pressed={vendorFilter === vendor}
                  onClick={() => setVendorFilter(vendor)}
                >
                  {vendor}
                </button>
              ))}
            </div>
          )}

          {filteredReleases.length === 0 ? (
            <div className="empty" style={{ display: "grid", justifyItems: "center", gap: 10 }}>
              <span>
                {releases.length === 0
                  ? "暂未拉取新模型目录（后台 worker 每 4 小时自动检查新上线模型）。"
                  : "当前筛选条件下没有匹配的模型。"}
              </span>
              {isAdmin && releases.length === 0 && (
                <button
                  type="button"
                  className="button small primary"
                  disabled={syncing}
                  onClick={() => void triggerSync("releases")}
                >
                  <RefreshCw size={14} className={syncing ? "sync-spinner" : undefined} aria-hidden="true" />
                  立即拉取 OpenRouter 新模型
                </button>
              )}
            </div>
          ) : (
            <div className={styles.cardGrid}>
              {filteredReleases.slice(0, 60).map((rel) => {
                const age = daysAgo(rel.releasedAt, mountNowMs);
                const isFresh = age !== null && age <= 14;
                const priceText = formatApiPrice(rel.promptPricePerM, rel.completionPricePerM);
                const ctxText = formatContext(rel.contextLength);
                return (
                  <article key={rel.modelId} className={styles.itemCard} style={{ gap: 9 }}>
                    <div className={styles.metaRow} style={{ justifyContent: "space-between" }}>
                      <div className={styles.metaRow}>
                        {rel.vendor && <span className="tag">{rel.vendor}</span>}
                        {isFresh && <span className="tag cyan">新上线</span>}
                      </div>
                      <span className="secondary-text" style={{ fontSize: 12.5 }}>
                        {formatDateOnly(rel.releasedAt)}
                        {age !== null && age <= 30 ? `（${age === 0 ? "今天" : `${age} 天前`}）` : ""}
                      </span>
                    </div>
                    <h3 className={styles.itemTitle} style={{ fontSize: 15.5 }}>
                      {rel.sourceUrl ? (
                        <a href={rel.sourceUrl} target="_blank" rel="noopener noreferrer">
                          {rel.name}
                        </a>
                      ) : (
                        rel.name
                      )}
                    </h3>
                    <code style={{ fontSize: 12, width: "fit-content", maxWidth: "100%", overflowWrap: "anywhere" }}>
                      {rel.modelId}
                    </code>
                    {rel.description && (
                      <p className={styles.itemMuted} style={{ fontSize: 13.5 }}>
                        {rel.description}
                      </p>
                    )}
                    <div className={styles.cardFooter} style={{ fontSize: 13 }}>
                      <div className={styles.metaRow}>
                        {ctxText && <span className="tag">上下文 {ctxText}</span>}
                        {rel.modalities && <span className="tag">{rel.modalities}</span>}
                      </div>
                      {priceText && <span style={{ fontWeight: 600, color: "var(--forest)" }}>{priceText}</span>}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: Subscription Price Comparison (Official Baseline + PriceAI Live) */}
      {tab === "pricing" && (
        <section className={styles.card} aria-label="各家 AI 订阅比价">
          <div className={styles.cardHead}>
            <div>
              <h2>各家 AI 订阅比价（官方正价 + PriceAI 联动）</h2>
              <p className={styles.cardSub}>
                对照官方订阅标准价与{" "}
                <a className="text-link" href={PRICEAI_HOME_URL} target="_blank" rel="noopener noreferrer">
                  PriceAI (priceai.cc) <ArrowUpRight size={13} aria-hidden="true" />
                </a>{" "}
                渠道行情；第三方代充/合租价格波动大且存在风控差异，下单前请核对质保条款。
              </p>
            </div>
            <label className="check-label">
              <input type="checkbox" checked={directCnOnly} onChange={(e) => setDirectCnOnly(e.target.checked)} />
              <span>仅看国内直连</span>
            </label>
          </div>

          <div className={styles.chipRow} role="group" aria-label="按用途筛选订阅">
            <button
              type="button"
              className={styles.chipBtn}
              aria-pressed={priceCategory === "all"}
              onClick={() => setPriceCategory("all")}
            >
              全部服务
            </button>
            {PRICING_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className={styles.chipBtn}
                aria-pressed={priceCategory === cat}
                onClick={() => setPriceCategory(cat)}
              >
                {PRICING_CATEGORY_META[cat].label}
              </button>
            ))}
          </div>

          {priceAiStatus?.lastError && (
            <p className="notice" style={{ margin: 0, fontSize: 13.5 }}>
              <strong>PriceAI 实时抓取提示：</strong>
              {priceAiStatus.lastError}（下方仍展示完整官方正价基准，也可点击右上角「打开 PriceAI 原站」直查实时库存）。
            </p>
          )}

          <div className={styles.cardGrid}>
            {filteredPrices.map((item) => (
              <article key={item.slug} className={styles.itemCard} style={{ gap: 10 }}>
                <div className={styles.cardHead} style={{ gap: 6 }}>
                  <div style={{ minWidth: 0 }}>
                    <h3 className={styles.itemTitle} style={{ fontSize: 16 }}>
                      {item.service} · {item.planName}
                    </h3>
                  </div>
                  <span className={`tag ${item.sourceType === "priceai_live" ? "cyan" : ""}`}>
                    {item.sourceType === "priceai_live" ? "PriceAI 实时" : "官方基准"}
                  </span>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: item.channelLowCny != null ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)",
                    gap: 10,
                    padding: "10px 12px",
                    borderRadius: "var(--radius-md)",
                    background: "var(--panel-soft)",
                    border: "1px solid var(--line)",
                  }}
                >
                  <div>
                    <div className="secondary-text" style={{ fontSize: 12.5 }}>官方标价（{item.billingCycle}）</div>
                    <strong style={{ fontSize: 17, fontVariantNumeric: "tabular-nums", color: "var(--text)" }}>
                      {item.officialPriceUsd != null
                        ? `$${item.officialPriceUsd}`
                        : item.officialPriceCny != null
                          ? (item.officialPriceCny === 0 ? "免费 / 按量" : `¥${item.officialPriceCny}`)
                          : "按需报价"}
                    </strong>
                    {item.officialPriceUsd != null && item.officialPriceCny != null && (
                      <div className="secondary-text" style={{ fontSize: 12 }}>约 ¥{item.officialPriceCny}</div>
                    )}
                  </div>

                  {item.channelLowCny != null && (
                    <div>
                      <div className="secondary-text" style={{ fontSize: 12.5 }}>
                        PriceAI 渠道底价 {item.stockStatus ? `· ${item.stockStatus}` : ""}
                      </div>
                      <strong style={{ fontSize: 17, fontVariantNumeric: "tabular-nums", color: "var(--cyan)" }}>
                        ¥{item.channelLowCny} 起
                      </strong>
                    </div>
                  )}
                </div>

                <p className={styles.itemMuted} style={{ fontSize: 13.5 }}>{item.channelNote}</p>

                <div className={styles.metaRow} style={{ fontSize: 12.5 }}>
                  {item.networkHint && <span className="tag">{item.networkHint}</span>}
                  {item.paymentHint && <span className="tag">{item.paymentHint}</span>}
                </div>

                <div className={styles.cardFooter}>
                  <span className="secondary-text" style={{ fontSize: 12.5 }}>
                    {item.sourceName}
                  </span>
                  <div className={styles.actionRow}>
                    <a
                      className="text-link"
                      style={{ fontSize: 13 }}
                      href={PRICEAI_HOME_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      PriceAI 查底价 <ArrowUpRight size={13} aria-hidden="true" />
                    </a>
                    {item.sourceUrl && item.sourceUrl !== PRICEAI_HOME_URL && (
                      <a
                        className="text-link"
                        style={{ fontSize: 13 }}
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        官网 <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {tab === "usage" && <SiteModelBoard />}

      {/* Transparent Sync Health Strip */}
      {tab !== "usage" && (
        <section className={styles.leadBar} aria-label="榜单与比价数据源同步状态">
          <div className={styles.metaRow} style={{ gap: "8px 16px" }}>
            <strong style={{ fontSize: 13.5, color: "var(--text)" }}>自动同步状态（每 4 小时）：</strong>
            {syncStatuses.map((st) => (
              <span key={st.sourceKey} className="secondary-text" style={{ fontSize: 13 }}>
                {st.sourceLabel}：
                {st.lastOkAt ? `已更新 ${formatDateTime(st.lastOkAt)}（${st.itemCount} 条）` : "待同步"}
                {st.lastError ? ` · 提示：${st.lastError}` : ""}
              </span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
