"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Newspaper,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Settings2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { LibraryEditor } from "@/components/LibraryEditor";
import { Modal } from "@/components/Modal";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import type { NewsItem, NewsSource } from "@/db/news";
import type { DigestEntry } from "@/lib/rss";
import { librarySharePath, type LibraryEntry, type LibraryFields } from "@/lib/library";
import { sanitizeExternalHref } from "@/lib/ai-catalog";
import styles from "@/app/(workbench)/discover/discover.module.css";

type Tab = "daily" | "channels";

interface NewsResponse {
  items: NewsItem[];
  isAdmin: boolean;
  aiEnabled: boolean;
  stats: { totalSources: number; failedSources: number; lastOkAt: string | null };
  sources?: NewsSource[];
}

interface LibraryResponse {
  scope: "team" | "mine";
  entries: LibraryEntry[];
}

const timeFmt = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatTime(iso: string | null): string {
  if (!iso) return "尚未同步";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return timeFmt.format(new Date(ms));
}

function issueLabel(item: NewsItem): string {
  const dateMatch = item.title.match(/\d{4}-\d{2}-\d{2}/) ?? item.titleZh.match(/\d{4}-\d{2}-\d{2}/);
  if (dateMatch) return dateMatch[0];
  return (item.titleZh || item.title).slice(0, 18);
}

const CHANNEL_FILTERS = [
  { id: "all", label: "全部渠道" },
  { id: "cn", label: "国内直连" },
  { id: "pay", label: "微信 / 支付宝" },
  { id: "free", label: "免费层" },
  { id: "relay", label: "中转 / 按量 API" },
] as const;

export function NewsAndChannels() {
  const params = useSearchParams();
  const initialTab: Tab = params.get("tab") === "channels" ? "channels" : "daily";

  const [tab, setTab] = useState<Tab>(initialTab);
  const [search, setSearch] = useState("");
  const [selectedIssueId, setSelectedIssueId] = useState<number | null>(null);
  const [selectedSection, setSelectedSection] = useState<string>("all");
  const [expandedEntries, setExpandedEntries] = useState<Record<string, boolean>>({});
  const [channelScope, setChannelScope] = useState<"team" | "mine">("team");
  const [channelFilter, setChannelFilter] = useState<string>("all");

  const newsQuery = useApi<NewsResponse>("/api/news?category=all&limit=40", {
    items: [],
    isAdmin: false,
    aiEnabled: false,
    stats: { totalSources: 0, failedSources: 0, lastOkAt: null },
  }, 900_000);
  const libQuery = useApi<LibraryResponse>(tab === "channels" ? `/api/library?mode=resources&kind=channel&scope=${channelScope}` : null, {
    scope: channelScope,
    entries: [],
  });

  const [syncing, setSyncing] = useState(false);
  const [showSources, setShowSources] = useState(false);
  const [sourceSaving, setSourceSaving] = useState(false);
  const [sourceError, setSourceError] = useState("");

  const [channelEditor, setChannelEditor] = useState<LibraryEntry | "new" | null>(null);
  const [channelSaving, setChannelSaving] = useState(false);
  const [channelError, setChannelError] = useState("");
  const [message, setMessage] = useState("");

  const q = search.trim().toLowerCase();

  // Separate structured daily digest issues (Juya AI Daily) vs any custom plain RSS items.
  const digestIssues = newsQuery.data.items.filter((item) => Boolean(item.digest && item.digest.entries.length > 0));
  const plainNews = newsQuery.data.items.filter((item) => !item.digest || item.digest.entries.length === 0);

  const activeIssue = digestIssues.find((item) => item.id === selectedIssueId) ?? digestIssues[0] ?? null;
  const activeDigest = activeIssue?.digest ?? null;

  const sectionCounts = new Map<string, number>();
  if (activeDigest) {
    for (const entry of activeDigest.entries) {
      sectionCounts.set(entry.section, (sectionCounts.get(entry.section) ?? 0) + 1);
    }
  }
  const availableSections = activeDigest?.sections ?? [];
  const effectiveSection = selectedSection !== "all" && !sectionCounts.has(selectedSection) ? "all" : selectedSection;

  const filteredDigestEntries: DigestEntry[] = (activeDigest?.entries ?? []).filter((entry) => {
    if (effectiveSection !== "all" && entry.section !== effectiveSection) return false;
    if (!q) return true;
    return [entry.title, entry.summary, entry.section, ...entry.paragraphs].join(" ").toLowerCase().includes(q);
  });

  const groupedDigestSections: { section: string; entries: DigestEntry[] }[] = [];
  if (effectiveSection === "all" && !q) {
    for (const sec of availableSections) {
      const rows = filteredDigestEntries.filter((e) => e.section === sec);
      if (rows.length) groupedDigestSections.push({ section: sec, entries: rows });
    }
  } else if (filteredDigestEntries.length > 0) {
    groupedDigestSections.push({
      section: q ? `搜索结果（${filteredDigestEntries.length} 条）` : effectiveSection,
      entries: filteredDigestEntries,
    });
  }

  const filteredPlainNews = plainNews.filter((item) => {
    if (!q) return true;
    return [item.title, item.titleZh, item.aiSummary, item.rawExcerpt, item.aiTags, item.sourceName]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  const allChannels = libQuery.data.entries;
  const filteredChannels = allChannels.filter((entry) => {
    const hay = [entry.title, entry.task, entry.model, entry.pricing, entry.region, entry.tags, entry.body, entry.author]
      .join(" ")
      .toLowerCase();
    if (channelFilter === "cn" && !/(国内|直连|智谱|deepseek|通义|kimi|豆包|硅基)/.test(hay)) return false;
    if (channelFilter === "pay" && !/(微信|支付宝|人民币|¥|元)/.test(hay)) return false;
    if (channelFilter === "free" && !/(免费|¥0|\$0|零成本|开源)/.test(hay)) return false;
    if (channelFilter === "relay" && !/(中转|api|按量|sub2api|newapi|oneapi|openrouter)/.test(hay)) return false;
    if (!q) return true;
    return hay.includes(q);
  });

  function toggleEntryExpand(key: string) {
    setExpandedEntries((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function triggerSync() {
    if (syncing) return;
    setSyncing(true);
    setMessage("");
    try {
      const res = await apiRequest<{
        summary: { sourcesSucceeded: number; sourcesFailed: number; insertedItems: number; summarizedItems: number };
      }>("/api/news", { method: "POST", body: JSON.stringify({ action: "sync" }) });
      await newsQuery.refresh();
      const s = res.summary;
      setMessage(
        `早报同步完成：成功 ${s.sourcesSucceeded} 个源${s.sourcesFailed ? `（${s.sourcesFailed} 个失败，可在订阅源管理查看详情）` : ""}，新增 ${s.insertedItems} 期。`,
      );
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "抓取失败");
    } finally {
      setSyncing(false);
    }
  }

  async function handlePin(item: NewsItem) {
    try {
      await apiRequest("/api/news", {
        method: "POST",
        body: JSON.stringify({ action: "pin", id: item.id, pinned: !item.pinned }),
      });
      await newsQuery.refresh();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "操作失败");
    }
  }

  async function handleDeleteNews(item: NewsItem) {
    if (!window.confirm(`删除条目“${item.titleZh || item.title}”？`)) return;
    try {
      await apiRequest("/api/news", {
        method: "POST",
        body: JSON.stringify({ action: "delete", id: item.id }),
      });
      await newsQuery.refresh();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "删除失败");
    }
  }

  async function handleAddSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sourceSaving) return;
    const form = new FormData(event.currentTarget);
    const formEl = event.currentTarget;
    setSourceSaving(true);
    setSourceError("");
    try {
      await apiRequest("/api/news/sources", {
        method: "POST",
        body: JSON.stringify({
          action: "add",
          name: String(form.get("name") ?? "").trim(),
          category: "tech_news",
          url: String(form.get("url") ?? "").trim(),
        }),
      });
      formEl.reset();
      await newsQuery.refresh();
    } catch (cause) {
      setSourceError(cause instanceof Error ? cause.message : "添加订阅源失败");
    } finally {
      setSourceSaving(false);
    }
  }

  async function handleToggleSource(source: NewsSource) {
    setSourceSaving(true);
    setSourceError("");
    try {
      await apiRequest("/api/news/sources", {
        method: "POST",
        body: JSON.stringify({ action: "toggle", id: source.id, enabled: !source.enabled }),
      });
      await newsQuery.refresh();
    } catch (cause) {
      setSourceError(cause instanceof Error ? cause.message : "更新失败");
    } finally {
      setSourceSaving(false);
    }
  }

  async function handleDeleteSource(source: NewsSource) {
    if (!window.confirm(`删除订阅源“${source.name}”及其已抓取条目？`)) return;
    setSourceSaving(true);
    setSourceError("");
    try {
      await apiRequest("/api/news/sources", {
        method: "POST",
        body: JSON.stringify({ action: "delete", id: source.id }),
      });
      await newsQuery.refresh();
    } catch (cause) {
      setSourceError(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setSourceSaving(false);
    }
  }

  async function writeChannel(body: object, success: string, moveToMine = false) {
    setChannelSaving(true);
    setChannelError("");
    setMessage("");
    try {
      await apiRequest("/api/library", { method: "POST", body: JSON.stringify(body) });
      setChannelEditor(null);
      setMessage(success);
      if (moveToMine && channelScope !== "mine") setChannelScope("mine");
      else await libQuery.refresh();
    } catch (cause) {
      setChannelError(cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setChannelSaving(false);
    }
  }

  function handleSaveChannel(fields: LibraryFields) {
    const editing = channelEditor === "new" ? null : channelEditor;
    void writeChannel(
      { action: "save", id: editing?.id, ...fields, kind: "channel" },
      editing ? "渠道信息已更新" : "已存为私有渠道，可在「我的渠道」发布到团队",
      !editing,
    );
  }

  return (
    <div className={styles.pageStack}>
      <WorkspaceHeader area="discover">
        {newsQuery.data.isAdmin && tab === "daily" && (
          <>
            <button type="button" className="button" onClick={() => setShowSources(true)}>
              <Settings2 size={15} aria-hidden="true" />
              管理订阅源
            </button>
            <button type="button" className="button primary" disabled={syncing} onClick={() => void triggerSync()}>
              <RefreshCw size={15} className={syncing ? "sync-spinner" : undefined} aria-hidden="true" />
              {syncing ? "正在同步早报…" : "立即同步早报"}
            </button>
          </>
        )}
        {tab === "channels" && (
          <button type="button" className="button primary" onClick={() => { setChannelError(""); setChannelEditor("new"); }}>
            <Plus size={15} aria-hidden="true" />
            新增便宜渠道
          </button>
        )}
      </WorkspaceHeader>

      <section className={styles.leadBar} aria-label="AI 早报与渠道简介">
        <div className={styles.leadCopy}>
          <h2>每日 AI 早报 & 便宜订阅渠道</h2>
          <p>
            默认只保留高信噪比的「橘鸦 AI 早报」（每日 1 期，含要闻、模型发布、产品应用与开发生态），告别刷屏噪音；便宜订阅渠道由团队人工核验录入。
          </p>
        </div>
        <div className={styles.leadActions}>
          <span className="tag cyan"><Newspaper size={13} aria-hidden="true" />已收录 {digestIssues.length} 期早报</span>
          <span className="tag"><Rss size={13} aria-hidden="true" />{newsQuery.data.stats.totalSources} 个启用源</span>
          <span className="tag">最近同步 {formatTime(newsQuery.data.stats.lastOkAt)}</span>
        </div>
      </section>

      <div className={styles.toolbar}>
        <div className="ledger-controls" role="group" aria-label="栏目切换">
          <button type="button" aria-pressed={tab === "daily"} onClick={() => setTab("daily")}>每日 AI 早报</button>
          <button type="button" aria-pressed={tab === "channels"} onClick={() => setTab("channels")}>便宜订阅渠道</button>
        </div>

        {tab === "channels" && (
          <div className="ledger-controls" role="group" aria-label="渠道范围">
            <button type="button" aria-pressed={channelScope === "team"} onClick={() => setChannelScope("team")}>团队精选</button>
            <button type="button" aria-pressed={channelScope === "mine"} onClick={() => setChannelScope("mine")}>我的渠道</button>
          </div>
        )}

        <div className="library-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={search}
            aria-label="搜索早报或渠道"
            placeholder={tab === "channels" ? "搜索渠道名、价格、地区条件或模型" : "搜索当日早报中的模型、产品或关键词"}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {message && <p className="secondary-text" role="status">{message}</p>}
      {(newsQuery.error || libQuery.error) && <p className="notice" role="alert">{newsQuery.error || libQuery.error}</p>}

      {tab === "daily" && (
        <section className={styles.digestShell} aria-label="每日 AI 早报内容">
          {/* Date selector across recent Juya issues */}
          {digestIssues.length > 0 && activeIssue && activeDigest && (
            <>
              <div className={styles.issueStrip} role="group" aria-label="选择早报日期">
                {digestIssues.slice(0, 14).map((issue) => (
                  <button
                    key={issue.id}
                    type="button"
                    className={styles.issueBtn}
                    aria-pressed={issue.id === activeIssue.id}
                    onClick={() => {
                      setSelectedIssueId(issue.id);
                      setSelectedSection("all");
                      setExpandedEntries({});
                    }}
                  >
                    {issueLabel(issue)}
                  </button>
                ))}
              </div>

              {/* Active Issue Header */}
              <div className={styles.card} style={{ gap: 12 }}>
                <div className={styles.cardHead}>
                  <div>
                    <div className={styles.metaRow} style={{ marginBottom: 6 }}>
                      <span className="tag cyan">{activeIssue.sourceName}</span>
                      <span className="tag">共 {activeDigest.entries.length} 条精选</span>
                      <time dateTime={activeIssue.publishedAt}>{formatTime(activeIssue.publishedAt)}</time>
                    </div>
                    <h2 className={styles.resultTitle} style={{ fontSize: 19 }}>
                      {activeDigest.issueTitle || activeIssue.titleZh || activeIssue.title}
                    </h2>
                  </div>
                  <div className={styles.actionRow}>
                    {activeDigest.videos.map((video) => (
                      <a
                        key={video.url}
                        className="button small"
                        href={video.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <Play size={13} aria-hidden="true" />
                        {video.label}视频版
                      </a>
                    ))}
                    <a className="button small primary" href={activeIssue.url} target="_blank" rel="noopener noreferrer">
                      早报原站 <ArrowUpRight size={14} aria-hidden="true" />
                    </a>
                  </div>
                </div>

                {/* Section filter chips */}
                <div className={styles.chipRow} role="group" aria-label="按早报板块筛选">
                  <button
                    type="button"
                    className={styles.chipBtn}
                    aria-pressed={effectiveSection === "all"}
                    onClick={() => setSelectedSection("all")}
                  >
                    全部（{activeDigest.entries.length}）
                  </button>
                  {availableSections.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      className={styles.chipBtn}
                      aria-pressed={effectiveSection === sec}
                      onClick={() => setSelectedSection(sec)}
                    >
                      {sec}（{sectionCounts.get(sec) ?? 0}）
                    </button>
                  ))}
                </div>
              </div>

              {/* Structured Digest Entries */}
              {groupedDigestSections.length === 0 ? (
                <div className={styles.card}>
                  <p className="empty">本期早报中没有匹配「{search}」的条目。</p>
                </div>
              ) : (
                groupedDigestSections.map((group) => (
                  <div key={group.section} className={styles.digestGroup}>
                    <h3 className={styles.digestGroupTitle}>
                      <span>{group.section}</span>
                      <span className="tag">{group.entries.length} 条</span>
                    </h3>
                    {group.entries.map((entry, idx) => {
                      const entryKey = `${activeIssue.id}-${entry.number}-${idx}`;
                      const expanded = Boolean(expandedEntries[entryKey]);
                      const hasExtra = entry.paragraphs.length > 0 || entry.links.length > 1;
                      return (
                        <article key={entryKey} className={styles.digestEntry} data-ag-spotlight="">
                          <div className={styles.digestEntryHead}>
                            <div style={{ display: "grid", gap: 6, minWidth: 0, flex: "1 1 260px" }}>
                              <div className={styles.metaRow}>
                                <span className="tag cyan">{entry.section}</span>
                                <span className="tag">{entry.number}</span>
                              </div>
                              <h4 className={styles.itemTitle}>
                                {entry.url ? (
                                  <a href={entry.url} target="_blank" rel="noopener noreferrer">
                                    {entry.title} <ArrowUpRight size={14} style={{ display: "inline", verticalAlign: "-2px" }} aria-hidden="true" />
                                  </a>
                                ) : (
                                  entry.title
                                )}
                              </h4>
                            </div>
                            <div className={styles.actionRow}>
                              {hasExtra && (
                                <button
                                  type="button"
                                  className="button small"
                                  onClick={() => toggleEntryExpand(entryKey)}
                                >
                                  {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                                  {expanded ? "收起详情" : "展开详情"}
                                </button>
                              )}
                            </div>
                          </div>

                          {entry.summary && <p className={styles.itemSummary}>{entry.summary}</p>}

                          {expanded && hasExtra && (
                            <div className={styles.digestDetails}>
                              {entry.paragraphs.map((para, pIdx) => (
                                <p key={pIdx}>{para}</p>
                              ))}
                              {entry.links.length > 0 && (
                                <div className={styles.digestLinkList}>
                                  <span className="secondary-text">相关链接：</span>
                                  {entry.links.map((href, lIdx) => (
                                    <a key={lIdx} className="text-link" href={href} target="_blank" rel="noopener noreferrer">
                                      出处 {lIdx + 1} <ArrowUpRight size={12} aria-hidden="true" />
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                ))
              )}
            </>
          )}

          {/* Empty state when no issues yet */}
          {digestIssues.length === 0 && filteredPlainNews.length === 0 && (
            <div className={styles.card}>
              <p className="empty">
                {newsQuery.loading
                  ? "正在加载 AI 早报…"
                  : newsQuery.data.isAdmin
                    ? "尚未同步橘鸦 AI 早报。点击右上角「立即同步早报」即可立刻拉取最近几期中文早报，后台 Worker 也会每小时自动更新。"
                    : "暂无早报记录，等待后台 Worker 定时同步或站长手动刷新。"}
              </p>
            </div>
          )}

          {/* Optional extra custom RSS sources (if admin added any) */}
          {filteredPlainNews.length > 0 && (
            <div className={styles.digestGroup}>
              <h3 className={styles.digestGroupTitle}>
                <span>其他自定义订阅源</span>
                <span className="tag">{filteredPlainNews.length} 条</span>
              </h3>
              <div className={styles.newsList}>
                {filteredPlainNews.map((item) => {
                  const tags = item.aiTags.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
                  const displayTitle = item.titleZh || item.title;
                  const summary = item.aiSummary || item.rawExcerpt;
                  return (
                    <article key={item.id} className={styles.newsRow} data-ag-spotlight="">
                      <div className={styles.newsHead}>
                        <div>
                          <div className={styles.metaRow} style={{ marginBottom: 6 }}>
                            {item.pinned && <span className="tag warn">置顶</span>}
                            <span className="tag cyan">{item.sourceName}</span>
                            <time dateTime={item.publishedAt}>{formatTime(item.publishedAt)}</time>
                            {item.aiStatus === "done" && (
                              <span className="tag"><Sparkles size={12} aria-hidden="true" />AI 精读</span>
                            )}
                          </div>
                          <h4 className={styles.itemTitle}>
                            <a href={item.url} target="_blank" rel="noopener noreferrer">
                              {displayTitle} <ArrowUpRight size={14} style={{ display: "inline", verticalAlign: "-2px" }} aria-hidden="true" />
                            </a>
                          </h4>
                        </div>
                        {newsQuery.data.isAdmin && (
                          <div className={styles.actionRow}>
                            <button type="button" className="button small" onClick={() => void handlePin(item)}>
                              <Pin size={13} aria-hidden="true" />
                              {item.pinned ? "取消置顶" : "置顶"}
                            </button>
                            <button type="button" className="button small danger" onClick={() => void handleDeleteNews(item)}>
                              <Trash2 size={13} aria-hidden="true" />
                              删除
                            </button>
                          </div>
                        )}
                      </div>
                      {summary && <p className={styles.itemSummary}>{summary}</p>}
                      {tags.length > 0 && (
                        <div className={styles.metaRow}>
                          {tags.map((tag, idx) => <span className="tag" key={`${tag}-${idx}`}>{tag}</span>)}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {tab === "channels" && (
        <>
          <div className={styles.chipRow} role="group" aria-label="按条件筛选渠道">
            {CHANNEL_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={styles.chipBtn}
                aria-pressed={channelFilter === f.id}
                onClick={() => setChannelFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>

          {!filteredChannels.length && (
            <div className={styles.card}>
              <p className="empty">
                {libQuery.loading
                  ? "正在加载渠道列表…"
                  : q || channelFilter !== "all"
                    ? "当前筛选条件下暂无匹配的渠道。"
                    : "暂无便宜订阅渠道。点击右上角「新增便宜渠道」记录验证过的靠谱优惠与中转站（支持粘贴说明后由 AI 一键整理）。"}
              </p>
            </div>
          )}

          {filteredChannels.length > 0 && (
            <div className={styles.cardGrid}>
              {filteredChannels.map((entry) => {
                const sharePath = entry.publishedAt && librarySharePath(entry.id);
                const tags = entry.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
                return (
                  <article key={entry.id} className={styles.itemCard} data-ag-spotlight="">
                    <div>
                      <h3 className={styles.itemTitle}>
                        {sharePath ? <Link href={sharePath}>{entry.title}</Link> : entry.title}
                      </h3>
                      <div className={styles.metaRow} style={{ marginTop: 6 }}>
                        {entry.pricing && <span className="tag cyan">{entry.pricing}</span>}
                        {entry.region && <span className="tag">{entry.region}</span>}
                        {entry.model && <span className="tag">{entry.model}</span>}
                        {channelScope === "mine" && <span className="tag">{entry.publishedAt ? "团队可见" : "私有"}</span>}
                      </div>
                    </div>

                    {entry.task && <p className={styles.itemSummary}>{entry.task}</p>}
                    {entry.body && <p className={styles.itemMuted}>{entry.body.slice(0, 220)}{entry.body.length > 220 ? "…" : ""}</p>}

                    {tags.length > 0 && (
                      <div className={styles.metaRow}>
                        {tags.map((tag, idx) => <span className="tag" key={`${tag}-${idx}`}>{tag}</span>)}
                      </div>
                    )}

                    <div className={styles.cardFooter}>
                      <div className={styles.actionRow}>
                        {(() => {
                          const safeChannelUrl = sanitizeExternalHref(entry.url);
                          return safeChannelUrl ? (
                            <a className="button small primary" href={safeChannelUrl} target="_blank" rel="noopener noreferrer">
                              打开入口 <ArrowUpRight size={14} aria-hidden="true" />
                            </a>
                          ) : null;
                        })()}
                        {sharePath && <Link className="button small" href={sharePath}>查看完整指南</Link>}
                      </div>
                      {entry.editable && (
                        <div className={styles.actionRow}>
                          {!entry.publishedAt && (
                            <button
                              type="button"
                              className="button small"
                              disabled={channelSaving}
                              onClick={() => {
                                if (window.confirm(`发布渠道“${entry.title}”到团队？请确认链接中不含个人密钥。`)) {
                                  void writeChannel({ action: "publish", id: entry.id }, "已发布到团队便宜渠道");
                                }
                              }}
                            >
                              发布
                            </button>
                          )}
                          <button type="button" className="button small" disabled={channelSaving} onClick={() => { setChannelError(""); setChannelEditor(entry); }}>
                            编辑
                          </button>
                          <button
                            type="button"
                            className="button small danger"
                            disabled={channelSaving}
                            onClick={() => {
                              if (window.confirm(`删除渠道“${entry.title}”？`)) {
                                void writeChannel({ action: "delete", id: entry.id }, "已删除");
                              }
                            }}
                          >
                            删除
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {showSources && newsQuery.data.isAdmin && (
        <Modal title="管理早报 / RSS 订阅源" onClose={() => setShowSources(false)}>
          <div className="form">
            <p className="secondary-text" style={{ margin: 0 }}>
              默认仅启用「橘鸦 AI 早报」（<code>https://daily.juya.uk/rss.xml</code>）避免消息轰炸；如确实需要追加其他精选源可在下方添加。
            </p>
            <form className="form" onSubmit={handleAddSource}>
              <div className="form-row">
                <label className="field">
                  源名称
                  <input name="name" required maxLength={80} placeholder="例如 某个精选中文 AI 周刊" />
                </label>
                <label className="field">
                  RSS / Atom 链接
                  <input name="url" type="url" required maxLength={500} placeholder="https://example.com/rss.xml" />
                </label>
              </div>
              {sourceError && <p className="notice" role="alert">{sourceError}</p>}
              <div className="form-actions">
                <button className="button primary" disabled={sourceSaving}>
                  <Plus size={14} aria-hidden="true" />
                  添加订阅源
                </button>
              </div>
            </form>

            <div className={styles.matchList}>
              {(newsQuery.data.sources ?? []).map((src) => (
                <div key={src.id} className={styles.sourceRow}>
                  <div className={styles.sourceInfo}>
                    <strong>
                      {src.name}
                      {src.isBuiltin && <span className="tag cyan" style={{ marginLeft: 8 }}>默认推荐</span>}
                    </strong>
                    <span className="secondary-text">{src.url}</span>
                    <span className="secondary-text">
                      {src.lastOkAt ? `上次成功 ${formatTime(src.lastOkAt)}` : "尚未成功同步"}
                      {src.lastError ? ` · 最近报错：${src.lastError}` : ""}
                    </span>
                  </div>
                  <div className={styles.actionRow}>
                    <button type="button" className="button small" disabled={sourceSaving} onClick={() => void handleToggleSource(src)}>
                      {src.enabled ? "已启用" : "已停用"}
                    </button>
                    <button type="button" className="button small danger" disabled={sourceSaving} onClick={() => void handleDeleteSource(src)}>
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}

      {channelEditor && (
        <LibraryEditor
          entry={channelEditor === "new" ? null : channelEditor}
          initialKind="channel"
          lockKind="channel"
          channels={allChannels.map((c) => c.title)}
          busy={channelSaving}
          error={channelError}
          onClose={() => { if (!channelSaving) setChannelEditor(null); }}
          onSave={handleSaveChannel}
        />
      )}
    </div>
  );
}
