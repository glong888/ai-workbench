"use client";

import { useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Link2, Plus, Search, X } from "lucide-react";
import { apiRequest, useApi } from "@/components/ClientPage";
import { LibraryEditor } from "@/components/LibraryEditor";
import type { SkillDemoDetail } from "@/components/SkillDemoPreview";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { EntryByline, EntryCopyAction, EntrySource, LibraryEntryContent } from "@/components/LibraryEntryContent";
import { entryMatches, informationKinds, isChannelExperience, libraryFilter, librarySharePath, resourceKinds, searchFields, type LibraryEntry, type LibraryFields, type LibraryFilter, type SearchField } from "@/lib/library";

type Scope = "team" | "mine";
interface LibraryResponse { scope: Scope; entries: LibraryEntry[]; }

export function LibraryPage() {
  const params = useSearchParams();
  const scope = params.get("scope") === "mine" ? "mine" : "team";
  const filter = libraryFilter(params.get("kind"));
  const channel = params.get("channel") ?? "";
  const selection = filter === "updates" ? "mode=information" : filter ? `mode=all&kind=${filter}` : "mode=all";
  const query = useApi<LibraryResponse>(`/api/library?${selection}&scope=${scope}`, { scope, entries: [] });
  const [search, setSearch] = useState("");
  const [field, setField] = useState<SearchField>("all");
  const [editor, setEditor] = useState<LibraryEntry | "new" | null>(null);
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const editSeqRef = useRef(0);
  const editing = editor === "new" ? null : editor;
  const matches = query.data.entries.filter((entry) => (!channel || isChannelExperience(entry, channel)) && entryMatches(entry, filter, search, field));
  const needsChannels = Boolean(editor && filter && filter !== "channel");
  const suggestions = useApi<LibraryResponse>(needsChannels ? `/api/library?mode=resources&kind=channel&scope=${scope}` : null, { scope, entries: [] }, 0);
  const channelEntries = needsChannels ? suggestions.data.entries : query.data.entries.filter(entry => entry.kind === "channel");
  const channels = [...new Set(channelEntries.map(entry => entry.title))].sort();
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

  async function open(entry: LibraryEntry | "new") {
    const seq = ++editSeqRef.current;
    setError("");
    if (entry === "new" || entry.kind !== "skill") {
      setLoadingEditId(null);
      setEditor(entry);
      return;
    }
    setLoadingEditId(entry.id);
    try {
      const detail = await apiRequest<SkillDemoDetail>(`/api/library/${entry.id}/demo`);
      if (editSeqRef.current !== seq) return;
      setEditor({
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
      });
    } catch (cause) {
      if (editSeqRef.current !== seq) return;
      setError(cause instanceof Error ? `载入 Skill 完整演示数据失败，请重试：${cause.message}` : "载入 Skill 完整演示数据失败，请重试");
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
      if (moveToMine) { setSearch(""); setField("all"); navigate("", "mine"); }
      if (!moveToMine || scope === "mine") await query.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); }
    finally { setSaving(false); }
  }

  function submit(fields: LibraryFields) {
    void write({ action: "save", id: editing?.id, ...fields }, editing ? "已保存" : "已存为私有", !editing);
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
      <div className="library-search"><Search size={15} aria-hidden="true" /><input type="search" value={search} aria-label="搜索条目" placeholder={field === "all" ? "搜索资料与动态" : `搜索${searchFields[field]}`} onChange={(event) => setSearch(event.target.value)} />
        <select aria-label="搜索范围" value={field} onChange={(event) => setField(event.target.value as SearchField)}>{Object.entries(searchFields).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div>
      {(filtered || field !== "all") && <button className="button small" onClick={clearFilters}>清除筛选</button>}
    </div>
    {channel && <button className="button small channel-filter" onClick={() => navigate(filter, scope)} aria-label={`清除渠道筛选 ${channel}`}>{channel} · 案例与指南 <X size={14} aria-hidden="true" /></button>}
    {(query.error || (!editor && error)) && <p className="notice page-error" role="alert">{query.error || error}</p>}
    {message && <p className="library-feedback secondary" role="status">{message}</p>}
    {!query.loading && !query.error && filtered && <p className="library-feedback secondary" role="status">找到 {matches.length} 个条目</p>}
    {!matches.length && !query.error && (query.loading || !filtered) && <p className="empty">{query.loading ? "正在读取…" : scope === "team" ? "暂无团队发布。可先新建条目，再发布给同事。" : "你还没有条目"}</p>}
    <div className="library-list">
      {matches.map((entry) => {
        const sharePath = entry.publishedAt && librarySharePath(entry.id);
        return <article key={entry.id} className="library-entry" aria-label={entry.title} data-ag-spotlight="">
        <div className="entry-overview">
        <h2>{sharePath ? <a className="entry-title" href={sharePath} title="打开团队分享">{entry.title}</a> : entry.title}</h2>
        <EntryByline entry={entry} mine={scope === "mine"} compact />
        {entry.task && <p className="secondary-text">{entry.task}</p>}
        {entry.tags && <div className="library-meta">{entry.tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean).map((tag, index) => <span className="tag" key={`${tag}:${index}`}>{tag}</span>)}</div>}
        </div>
        <div className="library-actions">
          <EntrySource entry={entry} />
          <EntryCopyAction entry={entry} />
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
        {(entry.body || entry.task || entry.tool || entry.model || entry.channel || entry.version || entry.license) && <details className="library-body" open={Object.hasOwn(informationKinds, entry.kind) || undefined}><summary>{entry.kind === "skill" ? "预览 Skill" : "查看内容"}</summary><LibraryEntryContent entry={entry} /></details>}
      </article>; })}
    </div></section>
    {editor && <LibraryEditor key={editing?.id ?? "new-entry"} entry={editing} initialKind={filter === "updates" ? "notice" : filter || (channel ? "case" : "link")} initialChannel={channel} channels={channels} busy={saving} error={error}
      onClose={() => { if (!saving) { editSeqRef.current += 1; setEditor(null); } }} onSave={submit} />}
  </>;
}
