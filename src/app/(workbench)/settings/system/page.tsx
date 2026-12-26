"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Archive, ArrowUpRight, Copy, DatabaseBackup, ExternalLink, KeyRound, Save, Shield, ShieldCheck } from "lucide-react";
import { useIsAdmin } from "@/components/AdminContext";
import { apiRequest, useApi } from "@/components/ClientPage";
import type { workspaceSyncStatus } from "@/lib/sync/worker-status";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";

interface SettingsResponse { settings: Record<string, string>; }

export default function SystemSettingsPage() {
  const isAdmin = useIsAdmin();
  const { data, error, refresh, acceptSaved } = useApi<SettingsResponse>("/api/settings", { settings: {} }, 0);
  const sync = useApi<ReturnType<typeof workspaceSyncStatus> | null>("/api/sync-requests", null, 15_000);
  const status = sync.data;
  const [interval, setIntervalValue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const configured = data.settings.syncIntervalMinutes;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !interval) return;
    setSaving(true); setMessage(""); setActionError("");
    try {
      const result = await apiRequest<SettingsResponse>("/api/settings", { method: "PATCH", body: JSON.stringify({ syncIntervalMinutes: Number(interval) }) });
      acceptSaved(result);
      setIntervalValue(null); setMessage("同步间隔已保存。");
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : "保存失败"); }
    finally { setSaving(false); }
  }

  async function backup() {
    if (backingUp) return;
    setBackingUp(true); setMessage(""); setActionError("");
    try {
      const result = await apiRequest<{ file: string }>("/api/backup", { method: "POST" });
      setMessage(`已备份当前工作区 · ${result.file}`);
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : "备份失败"); }
    finally { setBackingUp(false); }
  }

  async function copyCommand() {
    try { await navigator.clipboard.writeText("npm run setup"); setMessage("已复制 npm run setup"); }
    catch { setMessage("请选中 npm run setup 并复制。"); }
  }

  return <>
    <WorkspaceHeader area="settings" />
    {(error || actionError) && <p className="notice page-error" role="alert">{actionError || error} {error && <button className="button small" onClick={() => void refresh()}>重新读取</button>}</p>}
    {message && <p className="notice page-error" role="status">{message}</p>}
    <div className="profile-layout">
      <section className="panel"><div className="panel-header"><div><h2>同步策略</h2><p>设置当前工作区的自动同步间隔。Worker 每 5 秒检查手动请求。</p></div><ShieldCheck size={20} aria-hidden="true" /></div>
        {sync.error ? <p className="notice" role="alert">同步状态读取失败 <button type="button" className="button small" onClick={() => void sync.refresh()}>重试</button></p>
          : status && <div className="form">
            <div className={status.online ? "profile-hint" : "notice"}>
              <strong>{status.online ? "同步服务在线" : "未检测到同步服务心跳"}</strong>
              {status.lastSeen && <> · 最后心跳 {new Date(status.lastSeen).toLocaleString("zh-CN")}</>}
              {!status.online && <p>{isAdmin ? "请检查 Worker 是否运行，以及数据目录是否与 Web 一致。" : "已提交的任务会保留，请联系管理员检查同步服务。"}</p>}
            </div>
            <p className="profile-hint">本工作区手动刷新 · {status.queued} 个排队，{status.running} 个处理中
              {status.queued > 0 && `，最长已等待 ${status.waitSeconds} 秒`}。{status.lastOk ? `最近一次成功或部分同步于 ${new Date(status.lastOk).toLocaleString("zh-CN")}。` : "暂无成功同步记录。"}</p>
          </div>}
        <form className="form" onSubmit={save}><div className="form-row">
          <label className="field">工作台时区<input value={data.settings.timezone ?? ""} placeholder="读取中…" readOnly /></label>
          <label className="field">自动同步间隔（分钟）<input type="number" min="1" max="1440" step="1" required disabled={!configured || saving} value={interval ?? configured ?? ""} onChange={(event) => setIntervalValue(event.target.value)} /></label>
        </div><div className="form-actions"><button className="button primary" disabled={!configured || !interval || interval === configured || saving}><Save size={14} />{saving ? "保存中…" : "保存同步设置"}</button></div></form>
      </section>
      {isAdmin && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>站长管理后台</h2>
              <p>成员账号分配、自助邀请链接、站点 AI 一键接入与早报订阅源已整合至管理后台。</p>
            </div>
            <Shield size={20} aria-hidden="true" />
          </div>
          <div className="form-actions">
            <Link className="button primary" href="/settings/admin">
              进入管理后台 <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </section>
      )}
      <section className="panel"><div className="panel-header"><h2>凭据保护</h2><KeyRound size={20} aria-hidden="true" /></div>
        <div className="form"><p className="profile-hint">中转站凭据与站点 AI 密钥均以 AES-256-GCM 加密保存。首次安装时运行 <code>npm run setup</code> 创建主密钥，迁移或恢复时需使用原主密钥。</p>
          <div className="form-actions"><button className="button" onClick={() => void copyCommand()}><Copy size={14} />复制初始化命令</button><a className="button" href="/api/settings/template" target="_blank" rel="noreferrer"><ExternalLink size={14} />查看配置模板</a></div>
        </div>
      </section>
      <section className="panel"><div className="panel-header"><h2>工作区备份</h2><Archive size={20} aria-hidden="true" /></div>
        <div className="form"><p className="profile-hint">手动与定时备份均以 AES-256-GCM 加密为 <code>.db.enc</code> 保存在服务器上，当前工作区保留最近 14 份。恢复时需使用原备份密钥或主密钥。</p>
          <div className="form-actions"><button className="button primary" disabled={backingUp} onClick={() => void backup()}><DatabaseBackup size={14} />{backingUp ? "正在备份…" : "备份当前工作区"}</button></div>
        </div>
      </section>
    </div>
  </>;
}
