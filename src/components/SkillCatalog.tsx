"use client";

import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { ArrowUpRight, Columns2, Download, FileUp, Link2, Play, Plus, Search, Sparkles, Terminal } from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { CopyLibraryText } from "@/components/CopyLibraryText";
import { LibraryEditor } from "@/components/LibraryEditor";
import { Modal } from "@/components/Modal";
import { SkillDemoPreview, type SkillCompareQuotaStatus, type SkillDemoDetail } from "@/components/SkillDemoPreview";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import {
  effectiveSkillDistribution,
  hasSkillDemo,
  inferSkillCategory,
  librarySharePath,
  SKILL_CATEGORIES,
  SKILL_DISTRIBUTIONS,
  type LibraryEntry,
  type LibraryFields,
  type SkillCategory,
  type SkillDistribution,
} from "@/lib/library";
import { parseSkillMarkdown, SKILL_MD_MAX_CHARS } from "@/lib/skill-package";
import styles from "@/app/(workbench)/discover/discover.module.css";

type Scope = "team" | "mine";
interface LibraryResponse { scope: Scope; entries: LibraryEntry[]; }

const toolPresets = ["全部", "Antigravity", "Claude Code", "Codex", "OpenCode", "Cursor", "Pi"] as const;
const categoryOrder: SkillCategory[] = ["frontend", "ppt", "video", "docs", "engineering", "domain", "other"];
const distributionFilters: Array<{ key: "all" | SkillDistribution; label: string }> = [
  { key: "all", label: "全部方式" },
  { key: "inline", label: "ZIP 即用" },
  { key: "cli", label: "CLI 套件" },
  { key: "link", label: "官方源码" },
];

const emptyQuota: SkillCompareQuotaStatus = {
  enabled: false,
  configured: false,
  isAdmin: false,
  dailyLimit: 5,
  usedToday: 0,
  remainingToday: 0,
};

export function SkillCatalog() {
  const [scope, setScope] = useState<Scope>("team");
  const query = useApi<LibraryResponse>(`/api/library?mode=resources&scope=${scope}`, { scope, entries: [] });
  const compareStatus = useApi<SkillCompareQuotaStatus>("/api/ai/skill-compare", emptyQuota);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<"all" | SkillCategory>("all");
  const [toolFilter, setToolFilter] = useState<string>("全部");
  const [distFilter, setDistFilter] = useState<"all" | SkillDistribution>("all");
  const [onlyLive, setOnlyLive] = useState(false);
  const [editor, setEditor] = useState<{ entry: LibraryEntry | null; draft?: Partial<LibraryFields> } | null>(null);
  const [demoModal, setDemoModal] = useState<{ title: string; loading: boolean; error: string; detail: SkillDemoDetail | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editSeqRef = useRef(0);
  const demoSeqRef = useRef(0);

  const effectiveQuota: SkillCompareQuotaStatus = compareStatus.data;

  const skills = useMemo(
    () => query.data.entries.filter((entry) => entry.kind === "skill"),
    [query.data.entries],
  );
  const channels = useMemo(
    () => [...new Set(query.data.entries.filter((entry) => entry.kind === "channel").map((entry) => entry.title))].sort(),
    [query.data.entries],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<SkillCategory, number> = {
      frontend: 0,
      ppt: 0,
      video: 0,
      docs: 0,
      engineering: 0,
      domain: 0,
      other: 0,
    };
    for (const entry of skills) {
      counts[inferSkillCategory(entry)] += 1;
    }
    return counts;
  }, [skills]);

  const matches = skills.filter((entry) => {
    const cat = inferSkillCategory(entry);
    const dist = effectiveSkillDistribution(entry);
    if (categoryFilter !== "all" && cat !== categoryFilter) return false;
    if (distFilter !== "all" && dist !== distFilter) return false;
    if (onlyLive && !(entry.demoLive && dist === "inline")) return false;
    if (toolFilter !== "全部") {
      const hay = `${entry.tool} ${entry.tags} ${entry.title}`.toLowerCase();
      if (!hay.includes(toolFilter.toLowerCase())) return false;
    }
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [
      entry.title,
      entry.task,
      entry.tool,
      entry.tags,
      entry.body,
      entry.author,
      entry.version,
      entry.prerequisites ?? "",
      entry.installCmd ?? "",
      SKILL_CATEGORIES[cat],
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  async function write(body: object, success: string, moveToMine = false) {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await apiRequest("/api/library", { method: "POST", body: JSON.stringify(body) });
      setEditor(null);
      setMessage(success);
      if (moveToMine) {
        setSearch("");
        setToolFilter("全部");
        setCategoryFilter("all");
        setDistFilter("all");
        setOnlyLive(false);
      }
      if (moveToMine && scope !== "mine") setScope("mine");
      else await query.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setSaving(false);
    }
  }

  function handleSave(fields: LibraryFields) {
    const editing = editor?.entry;
    void write(
      { action: "save", id: editing?.id, ...fields, kind: "skill" },
      editing ? "Skill 已更新" : "Skill 已存为私有，可在「我的 Skill」发布给团队",
      !editing,
    );
  }

  async function openDemoModal(entry: LibraryEntry) {
    const seq = ++demoSeqRef.current;
    setDemoModal({ title: entry.title, loading: true, error: "", detail: null });
    try {
      const detail = await apiRequest<SkillDemoDetail>(`/api/library/${entry.id}/demo`);
      if (demoSeqRef.current !== seq) return;
      setDemoModal({ title: detail.title, loading: false, error: "", detail });
    } catch (cause) {
      if (demoSeqRef.current !== seq) return;
      setDemoModal({
        title: entry.title,
        loading: false,
        error: cause instanceof Error ? cause.message : "无法读取演示内容",
        detail: null,
      });
    }
  }

  function closeDemoModal() {
    demoSeqRef.current += 1;
    setDemoModal(null);
  }

  async function openEditModal(entry: LibraryEntry) {
    const seq = ++editSeqRef.current;
    setError("");
    setLoadingEditId(entry.id);
    try {
      const detail = await apiRequest<SkillDemoDetail>(`/api/library/${entry.id}/demo`);
      if (editSeqRef.current !== seq) return;
      setEditor({
        entry: {
          ...entry,
          title: detail.title,
          task: detail.task,
          tool: detail.tool,
          model: detail.model ?? entry.model,
          channel: detail.channel ?? entry.channel,
          tags: detail.tags,
          url: detail.url,
          version: detail.version,
          license: detail.license,
          body: detail.body ?? entry.body,
          promptExample: detail.promptExample,
          outcome: detail.outcome,
          category: detail.rawCategory ?? detail.category,
          distribution: detail.distribution,
          installCmd: detail.installCmd,
          prerequisites: detail.prerequisites,
          demoBaseline: detail.demoBaseline,
          demoOutcome: detail.demoOutcome,
          demoRenderMode: detail.demoRenderMode,
          demoLive: detail.demoLive,
          updatedAt: detail.updatedAt,
        },
      });
    } catch (cause) {
      if (editSeqRef.current !== seq) return;
      setError(cause instanceof Error ? `载入 Skill 完整演示数据失败，请重试：${cause.message}` : "载入 Skill 完整演示数据失败，请重试");
    } finally {
      if (editSeqRef.current === seq) {
        setLoadingEditId(null);
      }
    }
  }

  async function handleFileImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const seq = ++editSeqRef.current;
    setLoadingEditId(null);
    if (file.size > 200_000) {
      setError("导入的 Markdown 文件不能超过 200 KB");
      return;
    }
    try {
      const raw = await file.text();
      if (editSeqRef.current !== seq) return;
      if (raw.trim().length > SKILL_MD_MAX_CHARS) {
        setError(`导入失败：SKILL.md 超过 ${SKILL_MD_MAX_CHARS.toLocaleString()} 字符上限，拒绝截断以免规则失效`);
        return;
      }
      const parsed = parseSkillMarkdown(raw, file.name);
      if (editSeqRef.current !== seq) return;
      setError("");
      setEditor({
        entry: null,
        draft: {
          kind: "skill",
          title: parsed.title,
          task: parsed.task,
          tags: parsed.tags,
          version: parsed.version,
          license: parsed.license,
          tool: parsed.tool,
          body: parsed.body,
          category: inferSkillCategory({ category: "", title: parsed.title, task: parsed.task, tags: parsed.tags }),
          distribution: "inline",
        },
      });
    } catch (cause) {
      if (editSeqRef.current !== seq) return;
      setError(cause instanceof Error ? cause.message : "无法读取所选文件，请确认为 UTF-8 编码的 Markdown 文件");
    }
  }

  async function copyShareLink(path: string) {
    const url = new URL(path, window.location.origin);
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage("已复制团队分享链接，成员登录后可直接查看。");
    } catch {
      setMessage(`分享链接：${url.href}`);
    }
  }

  const visibleCategories = categoryOrder.filter((cat) => cat !== "other" || categoryCounts.other > 0);

  return (
    <div className={styles.pageStack}>
      <WorkspaceHeader area="discover">
        <input
          ref={fileInputRef}
          type="file"
          accept=".md,.markdown,text/markdown,text/plain"
          style={{ display: "none" }}
          onChange={(e) => void handleFileImport(e)}
        />
        <button type="button" className="button" onClick={() => fileInputRef.current?.click()}>
          <FileUp size={15} aria-hidden="true" />
          导入 SKILL.md
        </button>
        <button type="button" className="button primary" onClick={() => { editSeqRef.current += 1; setLoadingEditId(null); setError(""); setEditor({ entry: null }); }}>
          <Plus size={15} aria-hidden="true" />
          新建 Skill
        </button>
      </WorkspaceHeader>

      <section className={styles.leadBar} aria-label="Skill 仓库说明">
        <div className={styles.leadCopy}>
          <h2>按场景分类的团队 Skill 仓库</h2>
          <p>
            精选 <strong>前端 UI · PPT 演示 · 视频制作 · 文档报告 · 研发提效</strong> 插件：纯单文件支持 <code>.zip</code> 即下即用，多文件套件提供一键 CLI 安装命令；点击「效果对比」可查看 <strong>无 Skill vs 有 Skill</strong> 真对照并支持指定 Skill 现场调用本站 AI 实测。
          </p>
        </div>
        <div className={styles.leadActions}>
          <span className="tag cyan"><Sparkles size={13} aria-hidden="true" />共 {skills.length} 个 Skill</span>
          {effectiveQuota.enabled && (
            <span className="tag">现场实测今日剩余 {effectiveQuota.remainingToday}/{effectiveQuota.dailyLimit}</span>
          )}
        </div>
      </section>

      {/* Primary scenario category tabs */}
      <div className={styles.skillCategoryBar} role="tablist" aria-label="按业务场景分类">
        <button
          type="button"
          role="tab"
          aria-selected={categoryFilter === "all"}
          className={styles.skillCategoryTab}
          onClick={() => setCategoryFilter("all")}
        >
          全部场景
          <span className={styles.skillCategoryCount}>{skills.length}</span>
        </button>
        {visibleCategories.map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={categoryFilter === cat}
            className={styles.skillCategoryTab}
            onClick={() => setCategoryFilter(cat)}
          >
            {SKILL_CATEGORIES[cat]}
            <span className={styles.skillCategoryCount}>{categoryCounts[cat]}</span>
          </button>
        ))}
      </div>

      <div className={styles.toolbar}>
        <div className="ledger-controls" role="group" aria-label="Skill 范围">
          <button type="button" aria-pressed={scope === "team"} onClick={() => { setScope("team"); setMessage(""); }}>团队共享</button>
          <button type="button" aria-pressed={scope === "mine"} onClick={() => { setScope("mine"); setMessage(""); }}>我的 Skill</button>
        </div>
        <div className={styles.chipRow} role="group" aria-label="按工具筛选">
          {toolPresets.map((tool) => (
            <button key={tool} type="button" className={styles.chipBtn} aria-pressed={toolFilter === tool} onClick={() => setToolFilter(tool)}>
              {tool}
            </button>
          ))}
        </div>
        <div className={styles.chipRow} role="group" aria-label="按分发方式筛选">
          {distributionFilters.map((item) => (
            <button key={item.key} type="button" className={styles.chipBtn} aria-pressed={distFilter === item.key} onClick={() => setDistFilter(item.key)}>
              {item.label}
            </button>
          ))}
          <button
            type="button"
            className={styles.chipBtn}
            aria-pressed={onlyLive}
            onClick={() => setOnlyLive((v) => !v)}
          >
            <Sparkles size={12} aria-hidden="true" />
            支持现场对比
          </button>
        </div>
        <div className="library-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={search}
            aria-label="搜索 Skill"
            placeholder="搜索 Skill 名称、用途、命令、依赖或标签"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {(query.error || (!editor && error)) && <p className="notice" role="alert">{query.error || error}</p>}
      {message && <p className="secondary-text" role="status">{message}</p>}

      {!matches.length && !query.error && (
        <div className={styles.card}>
          <p className="empty">
            {query.loading
              ? "正在读取 Skill 仓库…"
              : search || toolFilter !== "全部" || categoryFilter !== "all" || distFilter !== "all" || onlyLive
                ? "当前筛选条件下没有匹配的 Skill，试试切换分类或放宽筛选。"
                : scope === "team"
                  ? "团队还没有发布 Skill。点击右上角「导入 SKILL.md」或「新建 Skill」添加第一个吧。"
                  : "你还没有保存任何 Skill。"}
          </p>
        </div>
      )}

      {matches.length > 0 && (
        <div className={styles.cardGrid}>
          {matches.map((entry) => {
            const sharePath = entry.publishedAt && librarySharePath(entry.id);
            const tags = entry.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
            const category = inferSkillCategory(entry);
            const distribution = effectiveSkillDistribution(entry);
            const canZip = distribution === "inline" && Boolean(entry.body.trim());
            const showDemo = hasSkillDemo(entry);
            const isHtmlDemo = entry.demoRenderMode === "html";

            return (
              <article key={entry.id} className={styles.itemCard} aria-label={entry.title} data-ag-spotlight="">
                <div>
                  <h3 className={styles.itemTitle}>
                    {sharePath ? <a href={sharePath}>{entry.title}</a> : entry.title}
                  </h3>
                  <div className={styles.metaRow} style={{ marginTop: 6 }}>
                    <span className="tag cyan">{SKILL_CATEGORIES[category]}</span>
                    <span className="tag">{SKILL_DISTRIBUTIONS[distribution]}</span>
                    {entry.hasComparisonDemo && <span className="tag cyan">{isHtmlDemo ? "视觉对比" : "无/有对比"}</span>}
                    {entry.demoLive && canZip && <span className="tag cyan">可现场实测</span>}
                    {entry.version && <span className="tag">v{entry.version.replace(/^v/i, "")}</span>}
                    {entry.license && <span className="tag">{entry.license}</span>}
                    <span>{entry.author}</span>
                    {scope === "mine" && <span className="tag">{entry.publishedAt ? "团队可见" : "私有"}</span>}
                  </div>
                </div>

                {entry.task && <p className={styles.itemSummary}>{entry.task}</p>}

                {(entry.tool || entry.prerequisites) && (
                  <div className={styles.metaRow}>
                    {entry.tool && <span className="secondary-text" style={{ fontSize: 12.5 }}>适用：{entry.tool}</span>}
                    {entry.prerequisites && <span className="secondary-text" style={{ fontSize: 12.5 }}>· 依赖：{entry.prerequisites}</span>}
                  </div>
                )}

                {distribution === "cli" && entry.installCmd && (
                  <div className={styles.skillInstallBar}>
                    <Terminal size={13} aria-hidden="true" style={{ flexShrink: 0, color: "var(--cyan)" }} />
                    <code>{entry.installCmd}</code>
                  </div>
                )}

                {showDemo && (
                  <div className={styles.skillDemoSnippet}>
                    {entry.promptExample && (
                      <div style={{ color: "var(--forest)" }}>
                        <strong>试着这样说：</strong>
                        {entry.promptExample.length > 84 ? `${entry.promptExample.slice(0, 84)}…` : entry.promptExample}
                      </div>
                    )}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <span className="secondary-text" style={{ fontSize: 12.5 }}>
                        {entry.hasComparisonDemo
                          ? entry.demoLive && canZip
                            ? "支持无/有双栏对照 · 可换题调用本站 AI 现场对比"
                            : isHtmlDemo
                              ? "点击预览无 Skill vs 有 Skill 视觉渲染对比"
                              : "点击查看无 Skill vs 有 Skill 双栏效果对比"
                          : "点击可预览输入指令与真实产出效果"}
                      </span>
                      <button
                        type="button"
                        className="button small"
                        data-ag-label="对比"
                        onClick={() => void openDemoModal(entry)}
                      >
                        {entry.hasComparisonDemo ? <Columns2 size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                        {entry.hasComparisonDemo ? "效果对比" : "效果演示"}
                      </button>
                    </div>
                  </div>
                )}

                {tags.length > 0 && (
                  <div className={styles.metaRow}>
                    {tags.map((tag, idx) => <span className="tag" key={`${tag}-${idx}`}>{tag}</span>)}
                  </div>
                )}

                {canZip && entry.body && (
                  <details className="library-body">
                    <summary>预览 SKILL.md（{entry.body.length} 字）</summary>
                    <pre className={styles.codePreview} style={{ marginTop: 8 }}>{entry.body}</pre>
                  </details>
                )}

                <div className={styles.cardFooter}>
                  <div className={styles.actionRow}>
                    {canZip ? (
                      <>
                        <a className="button small primary" href={`/api/library/${entry.id}/download`} data-ag-magnetic="0.18" data-ag-label="下载">
                          <Download size={14} aria-hidden="true" />
                          下载 ZIP
                        </a>
                        {entry.body && <CopyLibraryText text={entry.body} label="复制正文" />}
                      </>
                    ) : distribution === "cli" && entry.installCmd ? (
                      <CopyLibraryText text={entry.installCmd} label="复制安装命令" />
                    ) : null}

                    {entry.url && (
                      <a
                        className={canZip || (distribution === "cli" && entry.installCmd) ? "button small" : "button small primary"}
                        href={entry.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        官方源码
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </a>
                    )}
                    {sharePath && (
                      <button type="button" className="button small" onClick={() => void copyShareLink(sharePath)}>
                        <Link2 size={14} aria-hidden="true" />
                        分享
                      </button>
                    )}
                  </div>

                  {entry.editable && (
                    <div className={styles.actionRow}>
                      {!entry.publishedAt && (
                        <button
                          type="button"
                          className="button small"
                          disabled={saving}
                          onClick={() => {
                            if (window.confirm(`发布 Skill“${entry.title}”到团队？请确认内容中不含密钥或敏感信息。`)) {
                              void write({ action: "publish", id: entry.id }, "已发布到团队 Skill 仓库");
                            }
                          }}
                        >
                          发布
                        </button>
                      )}
                      <button
                        type="button"
                        className="button small"
                        disabled={saving || Boolean(loadingEditId)}
                        onClick={() => void openEditModal(entry)}
                      >
                        {loadingEditId === entry.id ? "载入中…" : "编辑"}
                      </button>
                      {entry.publishedAt && (
                        <button type="button" className="button small" disabled={saving} onClick={() => void write({ action: "withdraw", id: entry.id }, "已撤回为私有")}>
                          撤回
                        </button>
                      )}
                      <button
                        type="button"
                        className="button small danger"
                        disabled={saving}
                        onClick={() => {
                          if (window.confirm(`确定删除 Skill“${entry.title}”？`)) {
                            void write({ action: "delete", id: entry.id }, "已删除");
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

      {demoModal && (
        <Modal title={`效果对比 · ${demoModal.title}`} size="xl" onClose={closeDemoModal}>
          {demoModal.loading ? (
            <div className={styles.skillDemoStage}>
              <p className="secondary-text">正在加载完整效果对比…</p>
            </div>
          ) : demoModal.error || !demoModal.detail ? (
            <div className={styles.skillDemoStage}>
              <p className="notice" role="alert">{demoModal.error || "暂无演示内容"}</p>
              <div className={styles.actionRow}>
                <button type="button" className="button small" onClick={closeDemoModal}>关闭</button>
              </div>
            </div>
          ) : (
            <SkillDemoPreview
              demo={demoModal.detail}
              quota={effectiveQuota}
              onQuotaChange={() => void compareStatus.refresh()}
              onClose={closeDemoModal}
            />
          )}
        </Modal>
      )}

      {editor && (
        <LibraryEditor
          key={editor.entry?.id ?? "new-skill"}
          entry={editor.entry}
          initialKind="skill"
          initialDraft={editor.draft}
          lockKind="skill"
          channels={channels}
          busy={saving}
          error={error}
          onClose={() => { if (!saving) { editSeqRef.current += 1; setEditor(null); } }}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
