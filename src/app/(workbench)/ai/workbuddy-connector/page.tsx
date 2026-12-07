"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { apiRequest, useApi } from "@/components/ClientPage";
import { formatWorkbuddyTime, WorkbuddySnapshot } from "@/components/WorkbuddySnapshot";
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

export default function WorkbuddyConnectorPage() {
  const state = useApi<{ enabled: boolean; connectors: WorkbuddyConnectorState[] }>(endpoint, { enabled: false, connectors: [] });
  const [issued, setIssued] = useState<{ mode: WorkbuddyConnectorMode; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState<WorkbuddyConnectorMode | null>(null);
  const [setupAddress, setSetupAddress] = useState<string | null>(null);
  const browserOrigin = useSyncExternalStore(subscribeToOrigin, () => window.location.origin, () => "");
  const setupUrl = setupAddress ?? browserOrigin;
  const validOrigin = workbenchOrigin(setupUrl);
  const [sshTarget, setSshTarget] = useState("");
  const now = new Date().getTime();

  function buildRunnerCommand(args: string) {
    const findScript = [
      `$dirs = @((Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}', "$HOME\\Downloads", "$HOME\\Desktop", 'D:\\Downloads', 'D:\\Download', 'E:\\Downloads', 'E:\\Download', (Get-Location).Path) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique`,
      `$file = $dirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Filter 'ai-workbench-workbuddy-sync*.ps1' -File -ErrorAction SilentlyContinue } | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName`,
      `if (-not $file) { $file = (Read-Host 'Drag ai-workbench-workbuddy-sync.ps1 here and press Enter').Trim([char[]]'"'' ') }`,
      `if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) {`,
      `  Unblock-File -LiteralPath $file -ErrorAction Stop`,
      `  powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $file ${args}`,
      `} else { Write-Warning 'Script not found. Download ai-workbench-workbuddy-sync.ps1 first.' }`,
    ];
    return findScript.join("\n");
  }

  function setupCommand(mode: WorkbuddyConnectorMode) {
    if (!validOrigin) return "";
    return buildRunnerCommand(`-Action setup -Mode ${mode} -WorkbenchUrl '${validOrigin}'`);
  }

  async function manage(mode: WorkbuddyConnectorMode, action: "issue" | "revoke") {
    setBusy(true);
    setIssued(null);
    setMessage("");
    try {
      const result = await apiRequest<{ token?: string }>(endpoint, { method: "POST", body: JSON.stringify({ action, mode }) });
      if (result.token) setIssued({ mode, token: result.token });
      setMessage(action === "issue" ? "上传密钥已生成。请复制后，在 Windows 安装程序的隐藏输入提示中使用。" : "上传密钥已撤销，本机需要重新配对。");
      await state.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作失败");
    } finally { setBusy(false); }
  }

  async function copyCommand(mode: WorkbuddyConnectorMode, customText?: string, feedback?: string) {
    try {
      await navigator.clipboard.writeText(customText ?? setupCommand(mode));
      setCopied(customText ? null : mode);
      setMessage(feedback ?? "PowerShell 配置命令已复制。");
    } catch {
      setCopied(null);
      setMessage("无法自动复制。请选中下方命令并手动复制。");
    }
  }

  async function copyToken(mode: WorkbuddyConnectorMode, token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setMessage("上传密钥已复制。请粘贴到 PowerShell 的隐藏输入提示中。");
    } catch {
      const field = document.getElementById(`wb-token-${mode}`);
      if (field instanceof HTMLInputElement) { field.focus(); field.select(); }
      setMessage("已选中上传密钥，按 Ctrl+C 复制，再粘贴到 PowerShell 隐藏输入提示中。");
    }
  }

  async function copyWindowsTunnel() {
    const target = sshTarget.trim();
    if (target.length > 200 || !/^(?:[a-z0-9_][a-z0-9_.-]*@)?[a-z0-9][a-z0-9.-]*$/i.test(target)) {
      setMessage("请输入已获准登录爱之家服务器的 SSH 用户和主机，例如 ubuntu@server.example.com。");
      return;
    }
    const command = `ssh.exe -N -o ExitOnForwardFailure=yes -L 127.0.0.1:13100:127.0.0.1:3100 '${target}'`;
    setSetupAddress("http://127.0.0.1:13100");
    setCopied(null);
    try {
      await navigator.clipboard.writeText(command);
      setMessage("隧道命令已复制。先在 Windows 的另一个 PowerShell 窗口运行并保持开启，再运行配置命令。");
    } catch {
      setMessage(`请先在 Windows 的另一个 PowerShell 窗口运行并保持开启：${command}`);
    }
  }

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
      {state.data.connectors.map(({ mode, expiresAt, report }) => {
        const active = Boolean(expiresAt && Date.parse(expiresAt) > now);
        return <section className="resource-card" key={mode}>
          <h2>{mode === "local" ? "个人 WorkBuddy 用量" : "模拟 WorkBuddy 用量"}</h2>
          <p className="resource-sub">
            {mode === "local"
              ? "从本机 WorkBuddy 会话事件定时汇总最近 31 天按天 × 模型的请求数、Tokens 与积分（只上传聚合数值，不上传对话内容或凭据）。"
              : "用于验证安装和上传流程。"}
          </p>
          {report ? <WorkbuddySnapshot report={report} now={now} /> : <p className="resource-sub">等待电脑首次上传用量快照</p>}
          <p className="resource-footer">{expiresAt ? `上传密钥${active ? "有效至" : "已过期于"} ${formatWorkbuddyTime(expiresAt)}` : "尚未生成上传密钥"}</p>
          <div className="detail-actions">
            <button className="button small primary" disabled={busy || !state.data.enabled} onClick={() => {
              if (!active || window.confirm("生成新上传密钥会立即使旧密钥失效。旧密钥还没配置到电脑时，可以继续。是否生成？")) void manage(mode, "issue");
            }}>{active ? "生成新的上传密钥" : "生成上传密钥"}</button>
            {expiresAt && <button className="button small danger" disabled={busy} onClick={() => void manage(mode, "revoke")}>撤销上传密钥</button>}
          </div>
          {issued?.mode === mode && <div className="field resource-detail-body">
            <label htmlFor={`wb-token-${mode}`}>一次性显示的上传密钥，请复制到 PowerShell 的隐藏输入提示</label>
            <input id={`wb-token-${mode}`} readOnly autoComplete="off" spellCheck={false} value={issued.token} onFocus={(event) => event.target.select()} />
            <div className="detail-actions">
              <button className="button small" onClick={() => void copyToken(mode, issued.token)}>复制上传密钥</button>
              <button className="button small" onClick={() => setIssued(null)}>隐藏密钥</button>
            </div>
          </div>}
          {state.data.enabled && <div className="notice connector-guide">
            <h3>Windows 一键配置步骤（零依赖）</h3>
            <div className="connector-guide-body">
              <a className="button small" href={`${endpoint}/download`}>下载 Windows 同步程序</a>
              <ol>
                <li><strong>下载脚本</strong>：点击上方「下载 Windows 同步程序」（无需安装 Git 或 Node.js；重复下载带 <code>(1)</code> 也无需改名，命令会自动挑最新文件并兼容默认下载目录、<code>D/E:\Download(s)</code> 与桌面）。</li>
                <li><strong>运行下方唯一命令</strong>：打开 Windows PowerShell，复制粘贴下方整段命令回车。</li>
                <li><strong>自动识别新装 / 升级</strong>：首次配对时，按提示点上方「生成上传密钥」并粘贴回车；<strong>本机若已配对过会自动免密钥原地升级</strong>，并自动注册每 30 分钟后台静默计划任务（不消耗模型额度，同步后自动汇入首页总览、用量分析、团队排行与全站模型调用榜）。</li>
              </ol>
              <div className="field">
                <label htmlFor={`wb-workbench-url-${mode}`}>Windows 可访问的爱之家站点地址</label>
                <input id={`wb-workbench-url-${mode}`} type="url" spellCheck={false} value={setupUrl} onChange={(event) => { setSetupAddress(event.target.value); setCopied(null); }} />
              </div>
              {!validOrigin && <p className="secondary-text">请输入 HTTPS 根地址或本机 SSH 隧道地址。</p>}
              <label className="secondary-text" htmlFor={`wb-windows-setup-${mode}`}>Windows PowerShell 一键配置 / 升级命令</label>
              <textarea id={`wb-windows-setup-${mode}`} className="connector-command" rows={6} readOnly value={setupCommand(mode)} onFocus={(event) => event.currentTarget.select()} />
              <button className="button small primary" disabled={!validOrigin} onClick={() => void copyCommand(mode)}>{copied === mode ? "已复制命令" : "复制 PowerShell 命令"}</button>
              <p className="secondary-text" style={{ margin: 0 }}>
                只读扫描 <code>~/.workbuddy/projects/*/*.jsonl</code> 中的 <code>model-usage</code>、<code>credit-usage</code>、<code>context-usage</code> 事件；如需仅本地预览，可运行脚本时追加 <code>-Action status</code> 或 <code>-Action sync -DryRun</code>。
              </p>
              <details className="connector-tunnel">
                <summary>通过 Windows SSH 隧道连接（仅内网测试需要）</summary>
                <p className="secondary-text">在运行 WorkBuddy 的 Windows 电脑上使用自己的 SSH 权限创建隧道；正式站 HTTPS 访问无需隧道。</p>
                <div className="field">
                  <label htmlFor={`wb-ssh-target-${mode}`}>有权访问爱之家服务器的 SSH 用户和主机</label>
                  <input id={`wb-ssh-target-${mode}`} value={sshTarget} onChange={(event) => setSshTarget(event.target.value)} placeholder="ubuntu@server.example.com" autoComplete="off" />
                </div>
                <button className="button small" disabled={!sshTarget.trim()} onClick={() => void copyWindowsTunnel()}>复制 Windows 隧道命令</button>
              </details>
            </div>
          </div>}
        </section>;
      })}
    </div>
  </>;
}
