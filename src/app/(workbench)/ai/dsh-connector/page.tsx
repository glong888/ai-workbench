"use client";

import { useState, useSyncExternalStore } from "react";
import { DSH_ANALYTICS_ACCOUNT_ID } from "@/lib/usage-analytics";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { WindowsSilentFixBanner } from "@/components/WindowsSilentFixBanner";
import { apiRequest, useApi } from "@/components/ClientPage";
import { DshSnapshot, formatDshTime } from "@/components/DshSnapshot";
import type { DshConnectorMode, DshConnectorState } from "@/lib/dsh-connector";

const endpoint = "/api/dsh-connector";
const subscribeToOrigin = () => () => {};

function workbenchOrigin(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
  return /^[a-z0-9:.\[\]-]+$/i.test(url.host) ? url.origin : null;
}

const MAX_ALLOWED_PROVIDERS = 20;

function parseExtraProviders(raw: string): { providers: string[]; exceeded: boolean } {
  const unique = new Set<string>(["deepseek-official"]);
  let exceeded = false;
  for (const part of raw.split(/[,，\s]+/)) {
    const clean = part.trim().toLowerCase();
    if (!clean || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(clean) || unique.has(clean)) continue;
    if (unique.size >= MAX_ALLOWED_PROVIDERS) {
      exceeded = true;
      continue;
    }
    unique.add(clean);
  }
  return { providers: [...unique], exceeded };
}

export default function DshConnectorPage() {
  const state = useApi<{ enabled: boolean; connectors: DshConnectorState[] }>(endpoint, { enabled: false, connectors: [] });
  const [issued, setIssued] = useState<{ mode: DshConnectorMode; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState<DshConnectorMode | null>(null);
  const [setupAddress, setSetupAddress] = useState<string | null>(null);
  const [extraProviders, setExtraProviders] = useState("");
  const browserOrigin = useSyncExternalStore(subscribeToOrigin, () => window.location.origin, () => "");
  const setupUrl = setupAddress ?? browserOrigin;
  const validOrigin = workbenchOrigin(setupUrl);
  const [sshTarget, setSshTarget] = useState("");
  const now = new Date().getTime();

  function buildRunnerCommand(args: string, allowProviders: string[] = []) {
    const providerLines = allowProviders.length > 0
      ? [`  $allowProviders = @(`, ...allowProviders.map((p) => `    '${p}'`), `  )`]
      : [];
    const providerArg = allowProviders.length > 0 ? ` -AllowProviders ($allowProviders -join ',')` : "";
    return [
      `& {`,
      `  $rawDl = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'`,
      `  $expDl = if ($rawDl) { [Environment]::ExpandEnvironmentVariables([string]$rawDl) } else { $null }`,
      `  $dirs = @($expDl, "$HOME\\Downloads", "$HOME\\Desktop", 'D:\\Downloads', 'D:\\Download', 'E:\\Downloads', 'E:\\Download', (Get-Location).Path) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique`,
      `  $file = $dirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Filter 'ai-workbench-dsh-sync*.ps1' -File -ErrorAction SilentlyContinue } | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName`,
      `  if (-not $file) { $file = ((Read-Host 'Drag ai-workbench-dsh-sync.ps1 here and press Enter') -replace '^&\\s*', '').Trim([char[]]'"'' ') }`,
      ...providerLines,
      `  if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) {`,
      `    Unblock-File -LiteralPath $file -ErrorAction Stop`,
      `    powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $file ${args}${providerArg}`,
      `  } else {`,
      `    Write-Warning 'Script not found. Download ai-workbench-dsh-sync.ps1 first.'`,
      `  }`,
      `}`,
    ].join("\n");
  }

  const parsedProviders = parseExtraProviders(extraProviders);

  function setupCommand(mode: DshConnectorMode) {
    if (!validOrigin) return "";
    const extraList = parsedProviders.providers.length > 1 ? parsedProviders.providers : [];
    return buildRunnerCommand(`-Action setup -Mode ${mode} -WorkbenchUrl '${validOrigin}'`, extraList);
  }

  async function manage(mode: DshConnectorMode, action: "issue" | "revoke") {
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

  async function copyCommand(mode: DshConnectorMode, customText?: string, feedback?: string) {
    try {
      await navigator.clipboard.writeText(customText ?? setupCommand(mode));
      setCopied(customText ? null : mode);
      setMessage(feedback ?? "PowerShell 配置命令已复制。");
    } catch {
      setCopied(null);
      setMessage("无法自动复制。请选中下方命令并手动复制。");
    }
  }

  async function copyToken(mode: DshConnectorMode, token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setMessage("上传密钥已复制。请粘贴到 PowerShell 的隐藏输入提示中。");
    } catch {
      const field = document.getElementById(`dsh-token-${mode}`);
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
      <Link className="button" href="/ai?guide=1">接入官 Key 查余额 <ArrowRight size={14} aria-hidden="true" /></Link>
      <Link className="button" href={`/ai/usage?account=${DSH_ANALYTICS_ACCOUNT_ID}`}>用量分析 <ArrowRight size={14} aria-hidden="true" /></Link>
      <button className="button" onClick={() => void state.refresh()}>刷新</button>
    </WorkspaceHeader>
    {state.error && <div className="notice page-error" role="alert">{state.error}</div>}
    {state.loading && <p className="empty" role="status">正在读取本机用量快照…</p>}
    {!state.data.enabled && !state.loading && !state.error && (
      <p className="notice page-error">当前实例尚未启用 DeepSeek Harness 本机同步（需设置 <code>AIW_DSH_CONNECTOR_ENABLED=true</code>）。</p>
    )}
    {message && <p className="notice page-error" role="status">{message}</p>}
    <WindowsSilentFixBanner />
    <div className="resource-grid">
      {state.data.connectors.map(({ mode, expiresAt, report }) => {
        const active = Boolean(expiresAt && Date.parse(expiresAt) > now);
        return <section className="resource-card" key={mode}>
          <h2>{mode === "local" ? "个人 DeepSeek Harness 用量" : "模拟 DeepSeek Harness 用量"}</h2>
          <p className="resource-sub">
            {mode === "local"
              ? "只读扫描本机 DeepSeek Harness 会话缓存，默认仅统计 deepseek-official 官方渠道（自动排除其他中转站防止重复统计），按天拆分增量并结合官方峰谷单价估算 CNY 花费。"
              : "用于验证安装和上传流程。"}
          </p>
          {report ? <DshSnapshot report={report} now={now} /> : <p className="resource-sub">等待电脑首次上传用量快照</p>}
          <p className="resource-footer">{expiresAt ? `上传密钥${active ? "有效至" : "已过期于"} ${formatDshTime(expiresAt)}` : "尚未生成上传密钥"}</p>
          {state.data.enabled ? <div className="notice connector-guide">
            <h3>Windows 3 步快速配置（零依赖）</h3>
            <div className="connector-guide-body">
              <div className="connector-steps">
                <div className="connector-step">
                  <div className="connector-step-head">
                    <span className="connector-step-num" aria-hidden="true">1</span>
                    <span className="connector-step-title">下载同步脚本</span>
                  </div>
                  <p className="connector-step-desc">无需安装 Git、Node.js 或 zstd；自动识别 <code>DSH_HOME</code> 或 <code>~/.dsh</code>，默认仅采集 <code>deepseek-official</code> 官方渠道防重算。</p>
                  <div className="detail-actions">
                    <a className="button small primary" href={`${endpoint}/download`}>下载 Windows 同步程序</a>
                  </div>
                </div>

                <div className="connector-step">
                  <div className="connector-step-head">
                    <span className="connector-step-num" aria-hidden="true">2</span>
                    <span className="connector-step-title">打开 Windows PowerShell 运行命令</span>
                  </div>
                  <p className="connector-step-desc">点击下方复制按钮，粘贴到 PowerShell 窗口回车。本机若已配对过会自动免密钥升级并保持每 5 分钟静默增量同步（无黑框、无变动自动跳过），直接完成。</p>
                  {!validOrigin && <p className="secondary-text" style={{ margin: 0 }}>请在下方「高级选项」中填写有效的 HTTPS 根地址或本机 SSH 隧道地址。</p>}
                  <textarea id={`dsh-windows-setup-${mode}`} className="connector-command" rows={4} readOnly value={setupCommand(mode)} onFocus={(event) => event.currentTarget.select()} />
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
                  <p className="connector-step-desc">当 PowerShell 提示输入上传密钥时，点下方按钮生成（自动复制到剪贴板），切回窗口右键粘贴回车（输入时隐藏不回显）。如需同时看账户剩余余额，可点击右上角「接入官 Key 查余额」互补。</p>
                  <div className="detail-actions">
                    <button className="button small primary" disabled={busy || !state.data.enabled} onClick={() => {
                      if (!active || window.confirm("生成新上传密钥会立即使旧密钥失效。旧密钥还没配置到电脑时，可以继续。是否生成？")) void manage(mode, "issue");
                    }}>{active ? "重新生成上传密钥" : "生成上传密钥"}</button>
                    {expiresAt && <button className="button small danger" disabled={busy} onClick={() => void manage(mode, "revoke")}>撤销上传密钥</button>}
                  </div>
                  {issued?.mode === mode && <div className="field" style={{ marginTop: 4 }}>
                    <label htmlFor={`dsh-token-${mode}`}>一次性显示的上传密钥，粘贴到 PowerShell 后回车即可</label>
                    <input id={`dsh-token-${mode}`} readOnly autoComplete="off" spellCheck={false} value={issued.token} onFocus={(event) => event.target.select()} />
                    <div className="detail-actions">
                      <button className="button small" onClick={() => void copyToken(mode, issued.token)}>复制上传密钥</button>
                      <button className="button small" onClick={() => setIssued(null)}>隐藏密钥</button>
                    </div>
                  </div>}
                </div>
              </div>

              <details className="connector-tunnel">
                <summary>高级选项（防重算渠道白名单、站点地址与内网 SSH 隧道）</summary>
                <div className="field">
                  <label htmlFor={`dsh-extra-providers-${mode}`}>额外放行的 provider（默认仅 deepseek-official，最多额外 19 个；已在工作台绑过的中转站请勿填入）</label>
                  <input id={`dsh-extra-providers-${mode}`} value={extraProviders} onChange={(event) => { setExtraProviders(event.target.value); setCopied(null); }} placeholder="留空仅统计官号，例如：my-untracked-provider" autoComplete="off" spellCheck={false} />
                  {parsedProviders.exceeded && <p className="secondary-text" style={{ margin: "4px 0 0", color: "var(--red)" }}>已超过上限（含官方渠道最多 20 个），超出部分已自动截断。</p>}
                </div>
                <div className="field">
                  <label htmlFor={`dsh-workbench-url-${mode}`}>Windows 可访问的爱之家站点地址（默认当前站点）</label>
                  <input id={`dsh-workbench-url-${mode}`} type="url" spellCheck={false} value={setupUrl} onChange={(event) => { setSetupAddress(event.target.value); setCopied(null); }} />
                </div>
                <p className="secondary-text" style={{ margin: 0 }}>
                  只读扫描 <code>$DSH_HOME/storages/session_projcache/sessions/*.json</code> 中的 <code>tokenUsage</code>、<code>sessionStats</code> 与 <code>modelSelection</code>（不上传正文与凭据）；本地预览可追加 <code>-Action status</code> 或 <code>-Action sync -DryRun</code>。
                </p>
                <div className="field">
                  <label htmlFor={`dsh-ssh-target-${mode}`}>内网测试用 SSH 隧道主机（正式站 HTTPS 无需填写）</label>
                  <input id={`dsh-ssh-target-${mode}`} value={sshTarget} onChange={(event) => setSshTarget(event.target.value)} placeholder="ubuntu@server.example.com" autoComplete="off" />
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
