"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Link2, Plus, Search, X } from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { LibraryEditor } from "@/components/LibraryEditor";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { EntryByline, EntrySource, LibraryEntryContent } from "@/components/LibraryEntryContent";
import { informationKinds, type LibrarySummary, libraryFilter, librarySharePath, resourceKinds, searchFields, type LibraryEntry, type LibraryFields, type LibraryFilter, type SearchField } from "@/lib/library";

type Scope = "team" | "mine";
interface LibraryResponse { entries: { title: string }[] }

interface LibraryPageResult { entries: LibrarySummary[]; page: number; total: number; pageSize: number }

function EntryPreview({ entry }: { entry: LibrarySummary }) {
  const [expanded, setExpanded] = useState(false);
  const detail = useApi<LibraryEntry | null>(expanded ? `/api/library/${entry.id}` : null, null, 0);
  return <details className="library-body" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{entry.kind === "skill" ? "预览 Skill" : "查看内容"}</summary>
    {detail.loading && <p role="status">正在读取…</p>}
    {detail.error ? <p role="alert">{detail.error} <button className="button small" onClick={() => void detail.refresh()}>重试</button></p>
      : detail.data && <LibraryEntryContent entry={detail.data} />}
  </details>;
}

export function LibraryPage() {
  const params = useSearchParams();
  const scope = params.get("scope") === "mine" ? "mine" : "team";
  const filter = libraryFilter(params.get("kind"));
  const channel = params.get("channel") ?? "";
  const selection = filter === "updates" ? "mode=information" : filter ? `mode=all&kind=${filter}` : "mode=all";
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [field, setField] = useState<SearchField>("all");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const criteria = `${selection}&${new URLSearchParams({ scope, q: term, field, channel })}`;
  const [position, setPosition] = useState({ criteria, page: 1 });
  const page = criteria === position.criteria ? position.page : 1;
  const query = useApi<LibraryPageResult>(`/api/library?${criteria}&page=${page}`,
    { entries: [], total: 0, page, pageSize: 20 }, 0);
  const { entries: matches, total, page: current, pageSize } = query.data;
  const pages = Math.ceil(total / pageSize);
  function goTo(next: number) {
    setPosition({ criteria, page: next });
    document.querySelector(".library-toolbar")?.scrollIntoView({ block: "start" });
  }
  const [editor, setEditor] = useState<LibraryEntry | "new" | null>(null);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const editSeqRef = useRef(0);
  const editing = editor === "new" ? null : editor;
  const needsChannels = Boolean(editor);
  const suggestions = useApi<LibraryResponse>(needsChannels ? `/api/library?mode=resources&kind=channel&scope=${scope}&titles=1` : null, { entries: [] }, 0);
  const channels = suggestions.data.entries.map(entry => entry.title);
  const filtered = Boolean(search.trim() || filter || channel);

  function navigate(nextFilter: LibraryFilter, nextScope: Scope, nextChannel = "") {
    const next = new URLSearchParams();
    if (nextScope === "mine") next.set("scope", "mine");
    if (nextFilter) next.set("kind", nextFilter);
    if (nextChannel) next.set("channel", nextChannel);
    const href = next.size ? `/resources?${next}` : "/resources";
    if (href !== window.location.pathname + window.location.search) window.history.pushState(null, "", href);
  }

  function clearFilters() { setSearch(""); setField("all"); navigate("", scope); }

  async function open(entry: LibrarySummary | "new") {
    const seq = ++editSeqRef.current;
    setError("");
    if (entry === "new") {
      setLoadingEditId(null);
      setEditor(entry);
      return;
    }
    setLoadingEditId(entry.id);
    try {
      const detail = await apiRequest<LibraryEntry>(`/api/library/${entry.id}`);
      if (editSeqRef.current !== seq) return;
      if (!detail.editable) throw new Error("无法编辑此条目");
      setEditor(detail);
    } catch (cause) {
      if (editSeqRef.current !== seq) return;
      setError(cause instanceof Error ? cause.message : "载入条目失败，请重试");
    } finally {
      if (editSeqRef.current === seq) setLoadingEditId(null);
    }
  }

  async function write(body: object, success: string, moveToMine = false) {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await apiRequest("/api/library", { method: "POST", body: JSON.stringify(body) });
      setEditor(null);
      setMessage(success);
      if (moveToMine) { setPosition({ criteria: "", page: 1 }); setSearch(""); setField("all"); navigate("", "mine"); }
      if (!moveToMine || scope === "mine") await query.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); }
    finally { setSaving(false); }
  }

  function submit(fields: LibraryFields) {
    void write({ action: "save", id: editing?.id, ...fields }, editing ? "已保存" : "已存为私有", !editing);
  }

  async function copyEntry(id: string) {
    setError("");
    setMessage("");
    try {
      const entry = await apiRequest<LibraryEntry>(`/api/library/${id}`);
      await navigator.clipboard.writeText(entry.body);
      setMessage("已复制内容");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "复制失败，请展开原文复制");
    }
  }

  async function copyShareLink(path: string) {
    const url = new URL(path, window.location.origin);
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        ? "已复制本机链接。通过 SSH 访问的同事需要先在自己的电脑建立同端口的隧道。" : "已复制团队链接。成员登录后可查看。");
    }
    catch { setMessage("可从已发布条目的标题复制链接地址。"); }
  }

  return <>
    <WorkspaceHeader area="team"><button className="button primary" onClick={() => open("new")}><Plus size={15} aria-hidden="true" />新建条目</button></WorkspaceHeader>
    <section className="team-library" aria-label="资料与动态"><div className="library-toolbar">
      <div className="ledger-controls" role="group" aria-label="可见范围">{(["team", "mine"] as const).map((value) => <button type="button" key={value} aria-pressed={scope === value} onClick={() => { navigate(filter, value, channel); setError(""); setMessage(""); }}>{value === "team" ? "团队共享" : "我的条目"}</button>)}</div>
      <div className="field"><select aria-label="筛选类型" value={filter} onChange={(event) => navigate(libraryFilter(event.target.value), scope)}><option value="">全部类型</option>
        <optgroup label="资料与经验">{Object.entries(resourceKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</optgroup>
        <optgroup label="团队动态"><option value="updates">全部动态</option>{Object.entries(informationKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</optgroup>
      </select></div>
      <div className="library-search"><Search size={15} aria-hidden="true" /><input type="search" maxLength={256} value={search} aria-label="搜索条目" placeholder={field === "all" ? "搜索资料与动态" : `搜索${searchFields[field]}`} onChange={(event) => setSearch(event.target.value)} />
        <select aria-label="搜索范围" value={field} onChange={(event) => setField(event.target.value as SearchField)}>{Object.entries(searchFields).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div>
      {(filtered || field !== "all") && <button className="button small" onClick={clearFilters}>清除筛选</button>}
    </div>
    {channel && <button className="button small channel-filter" onClick={() => navigate(filter, scope)} aria-label={`清除渠道筛选 ${channel}`}>{channel} · 案例与指南 <X size={14} aria-hidden="true" /></button>}
    {(query.error || (!editor && error)) && <p className="notice page-error" role="alert">{query.error || error}</p>}
    {message && <p className="library-feedback secondary" role="status">{message}</p>}
    {!query.loading && !query.error && filtered && <p className="library-feedback secondary" role="status">找到 {total} 个条目</p>}
    {!matches.length && !query.error && (query.loading || !filtered) && <p className="empty">{query.loading ? "正在读取…" : scope === "team" ? "暂无团队发布。可先新建条目，再发布给同事。" : "你还没有条目"}</p>}
    <div className="library-list">
      {matches.map((entry) => {
        const sharePath = entry.publishedAt && librarySharePath(entry.id);
        return <article key={entry.id + entry.updatedAt} className="library-entry" aria-label={entry.title} data-ag-spotlight="">
        <div className="entry-overview">
        <h2>{sharePath ? <a className="entry-title" href={sharePath} title="打开团队分享">{entry.title}</a> : entry.title}</h2>
        <EntryByline entry={entry} mine={scope === "mine"} compact />
        {entry.task && <p className="secondary-text">{entry.task}</p>}
        {entry.tags && <div className="library-meta">{entry.tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean).map((tag, index) => <span className="tag" key={`${tag}:${index}`}>{tag}</span>)}</div>}
        </div>
        <div className="library-actions">
          <EntrySource entry={entry} />
          {entry.hasBody && ["prompt", "template", "skill"].includes(entry.kind) &&
            <button className="button small" onClick={() => void copyEntry(entry.id)}>复制内容</button>}
          {entry.kind === "channel" && <button type="button" className="button small" onClick={() => { setSearch(""); setField("all"); navigate("", scope, entry.title); }}>相关案例与指南</button>}
          {sharePath && <button type="button" className="button small" onClick={() => void copyShareLink(sharePath)}><Link2 size={14} aria-hidden="true" />复制团队链接</button>}
          {entry.editable && <>
            {!entry.publishedAt && <button type="button" className="button small" disabled={saving} onClick={() => {
              if (window.confirm(`发布“${entry.title}”？所有已登录的团队成员都能查看，请确认内容中没有账号、密钥或私人信息。`)) void write({ action: "publish", id: entry.id }, "已发布到团队");
            }}>发布到团队</button>}
            <details className="entry-management"><summary>管理条目</summary><div className="library-actions">
              <button type="button" className="button small" disabled={saving || Boolean(loadingEditId)} onClick={() => void open(entry)}>
                {loadingEditId === entry.id ? "载入中…" : "编辑"}
              </button>
              {entry.publishedAt && <button type="button" className="button small" disabled={saving} onClick={() => void write({ action: "withdraw", id: entry.id }, "已撤回，条目仅自己可见")}>撤回</button>}
              <button type="button" className="button small danger" disabled={saving} onClick={() => { if (window.confirm(`删除“${entry.title}”？`)) void write({ action: "delete", id: entry.id }, "已删除"); }}>删除</button>
            </div></details>
          </>}
        </div>
        <EntryPreview entry={entry} />
      </article>; })}
    </div>
    {pages > 1 && <nav className="library-actions" aria-label="资料分页">
      <button className="button small" disabled={current <= 1} onClick={() => goTo(current - 1)}>上一页</button>
      <span role="status">第 {current} / {pages} 页 · 共 {total} 条</span>
      <button className="button small" disabled={current >= pages} onClick={() => goTo(current + 1)}>下一页</button>
    </nav>}
    </section>
    {editor && <LibraryEditor key={editing?.id ?? "new-entry"} entry={editing} initialKind={filter === "updates" ? "notice" : filter || (channel ? "case" : "link")} initialChannel={channel} channels={channels} busy={saving} error={error}
      onClose={() => { if (!saving) { editSeqRef.current += 1; setEditor(null); } }} onSave={submit} />}
  </>;
}
