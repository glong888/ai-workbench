"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { apiRequest, useApi } from "@/components/ClientPage";
import { WorkbuddySnapshot } from "@/components/WorkbuddySnapshot";
import type { WorkbuddyConnectorMode, WorkbuddyConnectorState } from "@/lib/workbuddy-connector";

const endpoint = "/api/workbuddy-connector";
const subscribeToOrigin = () => () => {};

function workbenchOrigin(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
  return /^[a-z0-9:.\[\]-]+$/i.test(url.host) ? url.origin : null;
}

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知" : date.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

export default function WorkbuddyConnectorPage() {
  const state = useApi<{ enabled: boolean; connectors: WorkbuddyConnectorState[] }>(endpoint, { enabled: false, connectors: [] });
  const [issued, setIssued] = useState<{ mode: WorkbuddyConnectorMode; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const browserOrigin = useSyncExternalStore(subscribeToOrigin, () => window.location.origin, () => "");
  const setupUrl = address ?? browserOrigin;
  const validOrigin = workbenchOrigin(setupUrl);
  const now = new Date().getTime();
  const connector = state.data.connectors.find(({ mode }) => mode === "local") ?? { mode: "local" as const, expiresAt: null, report: null };
  const active = Boolean(connector.expiresAt && Date.parse(connector.expiresAt) > now);

  async function manage(action: "issue" | "revoke") {
    setBusy(true);
    setIssued(null);
    setMessage("");
    try {
      const result = await apiRequest<{ token?: string }>(endpoint, { method: "POST", body: JSON.stringify({ action, mode: "local" }) });
      if (result.token) setIssued({ mode: "local", token: result.token });
      setMessage(action === "issue" ? "上传密钥已生成，仅显示一次，请立刻复制。" : "上传密钥已撤销，本机需要重新配对。");
      await state.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作失败");
    } finally { setBusy(false); }
  }

  async function copy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setMessage("已复制。");
    } catch {
      setCopied(null);
      setMessage("无法自动复制，请手动选中文本复制。");
    }
  }

  const setupCommand = validOrigin ? `npm run workbuddy-connector -- setup ${validOrigin}` : "";
  const syncCommand = "npm run workbuddy-connector -- sync";

  return <>
    <WorkspaceHeader area="ai">
      <Link className="button" href="/ai/usage">用量分析 <ArrowRight size={14} aria-hidden="true" /></Link>
      <button className="button" onClick={() => void state.refresh()}>刷新</button>
    </WorkspaceHeader>
    {state.error && <div className="notice page-error" role="alert">{state.error}</div>}
    {state.loading && <p className="empty" role="status">正在读取本机用量快照…</p>}
    {!state.data.enabled && !state.loading && !state.error && <p className="notice page-error">当前实例尚未启用 WorkBuddy 本机同步（需设置 <code>AIW_WORKBUDDY_CONNECTOR_ENABLED=true</code>）。</p>}
    {message && <p className="notice page-error" role="status">{message}</p>}

    <div className="resource-grid">
      <section className="resource-card">
        <h2>个人 WorkBuddy 用量</h2>
        <p className="resource-sub">从本机读取 WorkBuddy 的用量事件（按天 × 模型聚合 Token 与积分），只上传聚合结果，不上传对话内容、代码或凭据。</p>
        {connector.report
          ? <WorkbuddySnapshot report={connector.report} now={now} />
          : <p className="resource-sub">等待电脑首次上传用量快照</p>}
        <p className="resource-footer">{connector.expiresAt ? `上传密钥${active ? "有效至" : "已过期于"} ${formatTime(connector.expiresAt)}` : "尚未生成上传密钥"}</p>
        <div className="detail-actions">
          <button className="button small primary" disabled={busy || !state.data.enabled} onClick={() => {
            if (!active || window.confirm("生成新上传密钥会立即使旧密钥失效。是否继续？")) void manage("issue");
          }}>{active ? "生成新的上传密钥" : "生成上传密钥"}</button>
          {connector.expiresAt && <button className="button small danger" disabled={busy} onClick={() => void manage("revoke")}>撤销上传密钥</button>}
        </div>
        {issued && <div className="field resource-detail-body">
          <label htmlFor="wb-token">一次性显示的上传密钥，请复制到 setup 命令的隐藏输入提示</label>
          <input id="wb-token" readOnly autoComplete="off" spellCheck={false} value={issued.token} onFocus={(event) => event.target.select()} />
          <div className="detail-actions">
            <button className="button small" onClick={() => void copy("token", issued.token)}>{copied === "token" ? "已复制密钥" : "复制上传密钥"}</button>
            <button className="button small" onClick={() => setIssued(null)}>隐藏密钥</button>
          </div>
        </div>}

        {state.data.enabled && <div className="notice connector-guide">
          <h3>本机配置步骤</h3>
          <div className="connector-guide-body">
            <ol>
              <li>在装有 WorkBuddy 桌面端的电脑上检出本仓库并运行 <code>npm ci</code>（Node.js ≥ 22.19）。</li>
              <li>点上方「生成上传密钥」，复制密钥；回到终端运行下面的 <code>setup</code> 命令，在隐藏输入提示中粘贴。</li>
              <li>运行 <code>sync</code> 验证上报。之后可用系统计划任务每 30–60 分钟同步一次；也可把 sync 交给 WorkBuddy 自己的自动化。</li>
            </ol>
            <div className="field">
              <label htmlFor="wb-workbench-url">WorkBuddy 可访问的爱之家站点地址</label>
              <input id="wb-workbench-url" type="url" spellCheck={false} value={setupUrl} onChange={(event) => { setAddress(event.target.value); setCopied(null); }} />
            </div>
            {!validOrigin && <p className="secondary-text">请输入 HTTPS 根地址或本机 SSH 隧道地址。</p>}
            <label className="secondary-text" htmlFor="wb-setup-command">首次配对（会提示粘贴上传密钥）</label>
            <textarea id="wb-setup-command" className="connector-command" rows={2} readOnly value={setupCommand} onFocus={(event) => event.currentTarget.select()} />
            <div className="detail-actions">
              <button className="button small primary" disabled={!validOrigin} onClick={() => void copy("setup", setupCommand)}>{copied === "setup" ? "已复制" : "复制配对命令"}</button>
              <button className="button small" onClick={() => void copy("sync", syncCommand)}>{copied === "sync" ? "已复制" : "复制同步命令"}</button>
            </div>
            <p className="secondary-text">只读扫描 <code>~/.workbuddy/projects/*/*.jsonl</code> 中的 <code>model-usage</code>、<code>credit-usage</code>、<code>context-usage</code> 事件；可用 <code>--dry-run</code> 先预览聚合结果，或用 <code>npm run workbuddy-connector -- status</code> 检查本机数据。</p>
          </div>
        </div>}
      </section>
    </div>
  </>;
}
