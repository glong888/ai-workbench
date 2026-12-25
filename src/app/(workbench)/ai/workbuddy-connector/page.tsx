"use client";

import { useState, useSyncExternalStore } from "react";
import { WORKBUDDY_ANALYTICS_ACCOUNT_ID } from "@/lib/usage-analytics";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { WindowsSilentFixBanner } from "@/components/WindowsSilentFixBanner";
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
    return [
      `& {`,
      `  $rawDl = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'`,
      `  $expDl = if ($rawDl) { [Environment]::ExpandEnvironmentVariables([string]$rawDl) } else { $null }`,
      `  $dirs = @($expDl, "$HOME\\Downloads", "$HOME\\Desktop", 'D:\\Downloads', 'D:\\Download', 'E:\\Downloads', 'E:\\Download', (Get-Location).Path) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique`,
      `  $file = $dirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Filter 'ai-workbench-workbuddy-sync*.ps1' -File -ErrorAction SilentlyContinue } | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName`,
      `  if (-not $file) { $file = ((Read-Host 'Drag ai-workbench-workbuddy-sync.ps1 here and press Enter') -replace '^&\\s*', '').Trim([char[]]'"'' ') }`,
      `  if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) {`,
      `    Unblock-File -LiteralPath $file -ErrorAction Stop`,
      `    powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $file ${args}`,
      `  } else {`,
      `    Write-Warning 'Script not found. Download ai-workbench-workbuddy-sync.ps1 first.'`,
      `  }`,
      `}`,
    ].join("\n");
  }

  function setupCommand(mode: WorkbuddyConnectorMode) {
    if (!validOrigin) return "";
    return buildRunnerCommand(`-Action setup -Mode ${mode} -WorkbenchUrl '${validOrigin}'`);
  }

  async function manage(mode: WorkbuddyConnectorMode, action: "issue" | "revoke") {
    if (action === "revoke" && !window.confirm("使用这把上传密钥的所有设备将停止同步。恢复同步需生成新密钥并重新配对。确定撤销吗？")) return;
    setBusy(true);
    setIssued(null);
    setMessage("");
    try {
      const result = await apiRequest<{ token?: string }>(endpoint, { method: "POST", body: JSON.stringify({ action, mode }) });
      if (result.token) {
        setIssued({ mode, token: result.token });
        try {
          await navigator.clipboard.writeText(result.token);
          setMessage("上传密钥已生成并自动复制到剪贴板，切回 PowerShell 右键粘贴回车即可。");
        } catch {
          setMessage("上传密钥已生成。请点击「复制上传密钥」后，粘贴到 PowerShell 的隐藏输入提示中回车。");
        }
      } else {
        setMessage("上传密钥已撤销，本机需要重新配对。");
      }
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
      <Link className="button" href={`/ai/usage?account=${WORKBUDDY_ANALYTICS_ACCOUNT_ID}`}>用量分析 <ArrowRight size={14} aria-hidden="true" /></Link>
      <button className="button" onClick={() => void state.refresh()}>刷新</button>
    </WorkspaceHeader>
    {state.error && <div className="notice page-error" role="alert">{state.error}</div>}
    {state.loading && <p className="empty" role="status">正在读取本机用量快照…</p>}
    {!state.data.enabled && !state.loading && !state.error && <p className="notice page-error">当前实例尚未启用 WorkBuddy 本机同步（需设置 <code>AIW_WORKBUDDY_CONNECTOR_ENABLED=true</code>）。</p>}
    {message && <p className="notice page-error" role="status">{message}</p>}
    <WindowsSilentFixBanner />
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
          {state.data.enabled ? <div className="notice connector-guide">
            <h3>Windows 3 步快速配置（零依赖）</h3>
            <div className="connector-guide-body">
              <div className="connector-steps">
                <div className="connector-step">
                  <div className="connector-step-head">
                    <span className="connector-step-num" aria-hidden="true">1</span>
                    <span className="connector-step-title">下载同步脚本</span>
                  </div>
                  <p className="connector-step-desc">无需安装 Git 或 Node.js；重复下载带 <code>(1)</code> 也无需改名，命令会自动挑选最新文件。</p>
                  <div className="detail-actions">
                    <a className="button small primary" href={`${endpoint}/download`}>下载 Windows 同步程序</a>
                  </div>
                </div>

                <div className="connector-step">
                  <div className="connector-step-head">
                    <span className="connector-step-num" aria-hidden="true">2</span>
                    <span className="connector-step-title">打开 Windows PowerShell 运行命令</span>
                  </div>
                  <p className="connector-step-desc">点击下方复制按钮，粘贴到 PowerShell 窗口回车。本机若已配对过会自动免密钥原地升级并注册每 5 分钟静默增量同步（无黑框、无变动自动跳过），直接完成。</p>
                  {!validOrigin && <p className="secondary-text" style={{ margin: 0 }}>请在下方「高级选项」中填写有效的 HTTPS 根地址或本机 SSH 隧道地址。</p>}
                  <textarea id={`wb-windows-setup-${mode}`} className="connector-command" rows={4} readOnly value={setupCommand(mode)} onFocus={(event) => event.currentTarget.select()} />
                  <div className="detail-actions">
                    <button className="button small primary" disabled={!validOrigin} onClick={() => void copyCommand(mode)}>{copied === mode ? "已复制命令" : "复制 PowerShell 命令"}</button>
                  </div>
                </div>

                <div className="connector-step">
                  <div className="connector-step-head">
                    <span className="connector-step-num" aria-hidden="true">3</span>
                    <span className="connector-step-title">粘贴上传密钥完成配对</span>
                    <span className="connector-step-tag">仅首次配对需要 · 升级跳过</span>
                  </div>
                  <p className="connector-step-desc">当 PowerShell 提示输入上传密钥时，点下方按钮生成（自动复制到剪贴板），切回窗口右键粘贴回车（输入时隐藏不回显）。</p>
                  <div className="detail-actions">
                    <button className="button small primary" disabled={busy || !state.data.enabled} onClick={() => {
                      if (!active || window.confirm("生成新上传密钥会立即使旧密钥失效。旧密钥还没配置到电脑时，可以继续。是否生成？")) void manage(mode, "issue");
                    }}>{active ? "重新生成上传密钥" : "生成上传密钥"}</button>
                    {expiresAt && <button className="button small danger" disabled={busy} onClick={() => void manage(mode, "revoke")}>撤销上传密钥</button>}
                  </div>
                  {issued?.mode === mode && <div className="field" style={{ marginTop: 4 }}>
                    <label htmlFor={`wb-token-${mode}`}>一次性显示的上传密钥，粘贴到 PowerShell 后回车即可</label>
                    <input id={`wb-token-${mode}`} readOnly autoComplete="off" spellCheck={false} value={issued.token} onFocus={(event) => event.target.select()} />
                    <div className="detail-actions">
                      <button className="button small" onClick={() => void copyToken(mode, issued.token)}>复制上传密钥</button>
                      <button className="button small" onClick={() => setIssued(null)}>隐藏密钥</button>
                    </div>
                  </div>}
                </div>
              </div>

              <details className="connector-tunnel">
                <summary>高级选项（站点地址、本地预览与内网 SSH 隧道）</summary>
                <div className="field">
                  <label htmlFor={`wb-workbench-url-${mode}`}>Windows 可访问的爱之家站点地址（默认当前站点）</label>
                  <input id={`wb-workbench-url-${mode}`} type="url" spellCheck={false} value={setupUrl} onChange={(event) => { setSetupAddress(event.target.value); setCopied(null); }} />
                </div>
                <p className="secondary-text" style={{ margin: 0 }}>
                  只读扫描 <code>~/.workbuddy/projects/*/*.jsonl</code> 中的 <code>model-usage</code>、<code>credit-usage</code>、<code>context-usage</code> 事件（不上传正文与凭据）；本地预览可追加 <code>-Action status</code> 或 <code>-Action sync -DryRun</code>。
                </p>
                <div className="field">
                  <label htmlFor={`wb-ssh-target-${mode}`}>内网测试用 SSH 隧道主机（正式站 HTTPS 无需填写）</label>
                  <input id={`wb-ssh-target-${mode}`} value={sshTarget} onChange={(event) => setSshTarget(event.target.value)} placeholder="ubuntu@server.example.com" autoComplete="off" />
                </div>
                <button className="button small" disabled={!sshTarget.trim()} onClick={() => void copyWindowsTunnel()}>复制 Windows 隧道命令</button>
              </details>
            </div>
          </div> : expiresAt && <div className="detail-actions">
            <button className="button small danger" disabled={busy} onClick={() => void manage(mode, "revoke")}>撤销上传密钥</button>
          </div>}
        </section>;
      })}
    </div>
  </>;
}
