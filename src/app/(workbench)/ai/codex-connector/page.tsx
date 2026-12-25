"use client";

import { useState, useSyncExternalStore } from "react";
import { WorkspaceHeader } from "@/components/WorkspaceHeader";
import { WindowsSilentFixBanner } from "@/components/WindowsSilentFixBanner";
import { apiRequest, useApi } from "@/components/ClientPage";
import { CodexModelUsage } from "@/components/CodexModelUsage";
import type { AnalyticsDay } from "@/lib/usage-analytics";
import { CodexQuota, formatQuotaTime } from "@/components/CodexQuota";
import { linuxArchive, linuxSha256 } from "@/lib/codex-week";
import styles from "./page.module.css";
import type { ConnectorMode, ConnectorState } from "@/lib/codex-connector";

const endpoint = "/api/codex-connector";
const subscribeToOrigin = () => () => {};

function workbenchOrigin(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
  return /^[a-z0-9:.\[\]-]+$/i.test(url.host) ? url.origin : null;
}

export default function CodexConnectorPage() {
  const state = useApi<{ enabled: boolean; connectors: ConnectorState[]; today: string; days: AnalyticsDay[] }>(
    endpoint, { enabled: false, connectors: [], today: "", days: [] },
  );
  const [expanded, setExpanded] = useState<Partial<Record<ConnectorMode, boolean>>>({});
  const [issued, setIssued] = useState<{ mode: ConnectorMode; token: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState<ConnectorMode | null>(null);
  const [setupAddress, setSetupAddress] = useState<string | null>(null);
  const browserOrigin = useSyncExternalStore(subscribeToOrigin, () => window.location.origin, () => "");
  const isWindows = useSyncExternalStore(subscribeToOrigin, () => /Windows/i.test(navigator.userAgent), () => false);
  const [platform, setPlatform] = useState<"linux" | "windows" | null>(null);
  const linux = (platform ?? (isWindows ? "windows" : "linux")) === "linux";
  const setupUrl = setupAddress ?? browserOrigin;
  const validOrigin = workbenchOrigin(setupUrl);
  const [sshTarget, setSshTarget] = useState("");
  const now = new Date().getTime();

  const linuxSetup = validOrigin ? `~/.local/bin/codex-cost setup --url '${validOrigin}'` : "";
  const linuxInstall = [
    `echo '${linuxSha256}  ${linuxArchive}' | sha256sum -c - &&`,
    `tar -xzf ${linuxArchive} &&`,
    `./${linuxArchive.replace(".tar.gz", "")}/install.sh`,
  ].join("\n");

  function buildRunnerCommand(args: string) {
    return [
      `& {`,
      `  $rawDl = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'`,
      `  $expDl = if ($rawDl) { [Environment]::ExpandEnvironmentVariables([string]$rawDl) } else { $null }`,
      `  $dirs = @($expDl, "$HOME\\Downloads", "$HOME\\Desktop", 'D:\\Downloads', 'D:\\Download', 'E:\\Downloads', 'E:\\Download', (Get-Location).Path) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique`,
      `  $file = $dirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Filter 'ai-workbench-codex-quota*.ps1' -File -ErrorAction SilentlyContinue } | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName`,
      `  if (-not $file) { $file = ((Read-Host 'Drag ai-workbench-codex-quota.ps1 here and press Enter') -replace '^&\\s*', '').Trim([char[]]'"'' ') }`,
      `  if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) {`,
      `    Unblock-File -LiteralPath $file -ErrorAction Stop`,
      `    powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $file ${args}`,
      `  } else {`,
      `    Write-Warning 'Script not found. Download ai-workbench-codex-quota.ps1 first.'`,
      `  }`,
      `}`,
    ].join("\n");
  }

  function setupCommand(mode: ConnectorMode) {
    if (!validOrigin) return "";
    return buildRunnerCommand(`-Action setup -Mode ${mode} -WorkbenchUrl '${validOrigin}'`);
  }

  async function manage(mode: ConnectorMode, action: "issue" | "revoke") {
    if (action === "revoke" && !window.confirm("使用这把上传密钥的所有设备将停止同步。恢复同步需生成新密钥并重新配对。确定撤销吗？")) return;
    setExpanded(current => ({ ...current, [mode]: true }));
    setBusy(true);
    setIssued(null);
    setMessage("");
    try {
      const result = await apiRequest<{ token?: string }>(endpoint, { method: "POST", body: JSON.stringify({ action, mode }) });
      if (result.token) {
        setIssued({ mode, token: result.token });
        try {
          await navigator.clipboard.writeText(result.token);
          setMessage("上传密钥已生成并自动复制到剪贴板，请在本机终端的隐藏输入提示中粘贴并回车。");
        } catch {
          setMessage("上传密钥已生成。请点击「复制上传密钥」后，粘贴到本机终端的隐藏输入提示中回车。");
        }
      } else {
        setMessage("上传密钥已撤销。");
      }
      await state.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "操作失败");
    } finally { setBusy(false); }
  }

  async function copyCommand(mode: ConnectorMode, customText?: string, feedback?: string) {
    try {
      await navigator.clipboard.writeText(customText ?? setupCommand(mode));
      setCopied(customText ? null : mode);
      setMessage(feedback ?? "PowerShell 配置命令已复制。");
    } catch {
      setCopied(null);
      setMessage("无法自动复制。请选中下方命令并手动复制。");
    }
  }

  async function copyToken(mode: ConnectorMode, token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setMessage("上传密钥已复制。请粘贴到本机终端的隐藏输入提示中。");
    } catch {
      const field = document.getElementById(`token-${mode}`);
      if (field instanceof HTMLInputElement) { field.focus(); field.select(); }
      setMessage("已选中上传密钥，按 Ctrl+C 复制，再粘贴到本机终端的隐藏输入提示中。");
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
        <a className="button" href="https://chatgpt.com/codex/settings/usage" target="_blank" rel="noreferrer">Codex 官方用量</a>
        <button className="button" onClick={() => void state.refresh()}>刷新</button>
    </WorkspaceHeader>
    {state.error && <div className="notice page-error" role="alert">{state.error}</div>}
    {state.loading && <p className="empty" role="status">正在读取额度快照…</p>}
    {!state.data.enabled && !state.loading && !state.error && <p className="notice page-error">当前实例尚未启用本机同步试点。</p>}
    <div className={styles.list}>
      {state.data.connectors.map(({ mode, expiresAt, report }) => {
        const active = Boolean(expiresAt && Date.parse(expiresAt) > now);
        const useLinux = mode === "local" && linux;
        const guide = (label: string, command: string, title: string) => <>
          <textarea className="connector-command" aria-label={label} rows={command === linuxInstall ? 5 : 2}
            readOnly value={command} onFocus={e => e.currentTarget.select()} />
          <div className="detail-actions">
            <button className="button small" disabled={!command} onClick={() => void copyCommand(mode, command, title + "成功。")}>{title}</button>
          </div>
        </>;
        return <section className={styles.card} key={mode}>
          <div className={styles.head}>
            <h2>{mode === "local" ? "个人 Codex 额度" : "模拟额度"}</h2>
            <span>{mode === "local" ? "额度和积分仅本人可见" : "仅用于测试 Windows 上传"}</span>
          </div>
          {report ? <CodexQuota report={report} now={now} detail /> : (
            <p className={styles.wait}>{active ? "等待电脑首次上传，请检查本机同步状态。" : "连接本机 Codex 后，可查看周额度、重置倒计时和用量。"}</p>
          )}
          {mode === "local" && state.data.today && (report || state.data.days.length > 0) && (
            <CodexModelUsage days={state.data.days} today={state.data.today} />
          )}
          <details className={styles.settings} open={expanded[mode] ?? (!active && !report)} onToggle={event => {
            const open = event.currentTarget.open;
            setExpanded(current => ({ ...current, [mode]: open }));
            if (!open && issued?.mode === mode) setIssued(null);
          }}>
            <summary>本机同步设置
              <span>{expiresAt ? `上传密钥${active ? "有效至" : "已过期于"} ${formatQuotaTime(expiresAt)}` : "尚未生成上传密钥"}</span>
            </summary>
            {state.data.enabled ? <>
              {mode === "local" && <div className={styles.switcher} role="group" aria-label="选择操作系统">
                {(["linux", "windows"] as const).map(os => <button key={os} className="button small"
                  aria-pressed={(os === "linux") === useLinux} onClick={() => {
                    setPlatform(os); setCopied(null); setMessage(""); setSetupAddress(null);
                  }}>{os === "linux" ? "Linux" : "Windows"}</button>)}
              </div>}
              <p className="resource-sub">仅上传额度、积分和用量汇总。最近 8 天的请求数与 Token 计入团队排行。所有时间均为北京时间。</p>
              {!useLinux && <WindowsSilentFixBanner />}
              <div className="connector-guide">
                <div className="connector-guide-body">
                  <div className="connector-steps">
                    {useLinux ? <>
                      <div className="connector-step">
                        <h3 className="connector-step-title">1 · 安装或更新 codex-cost</h3>
                        <p className="connector-step-desc">适用于 Arch Linux x86_64。请先登录官方 Codex CLI。在下载目录运行以下命令。已配对的电脑升级后保留密钥和定时器，无需重新配对。</p>
                        <div><a className="button small primary" href={`${endpoint}/download?platform=linux`}>下载 Linux 插件 0.1.2</a></div>
                        {guide("Linux 安装命令", linuxInstall, "复制安装命令")}
                      </div>
                      <div className="connector-step">
                        <h3 className="connector-step-title">2 · 首次配对</h3>
                        <p className="connector-step-desc">在终端运行配置命令，等到提示输入上传密钥时再生成。密钥输入后会立即同步一次。</p>
                        {!validOrigin && <p role="alert">请通过 HTTPS 或本机回环地址打开本站。</p>}
                        {guide("Linux 配对命令", linuxSetup, "复制配对命令")}
                      </div>
                    </> : <>
                      <div className="connector-step">
                        <div className="connector-step-head">
                          <span className="connector-step-num" aria-hidden="true">1</span>
                          <span className="connector-step-title">下载配置程序</span>
                        </div>
                        <p className="connector-step-desc">需本机已安装官方 <a className="text-link" href="https://developers.openai.com/codex/cli" target="_blank" rel="noreferrer">Codex CLI</a>；重复下载带 <code>(1)</code> 也无需改名，命令会自动挑最新文件。</p>
                        <div className="detail-actions">
                          <a className="button small primary" href={`${endpoint}/download`}>下载 Windows 配置程序</a>
                        </div>
                      </div>

                      <div className="connector-step">
                        <div className="connector-step-head">
                          <span className="connector-step-num" aria-hidden="true">2</span>
                          <span className="connector-step-title">打开 Windows PowerShell 运行命令</span>
                        </div>
                        <p className="connector-step-desc">点击下方复制按钮，粘贴到 PowerShell 窗口回车。本机若已配对过会自动免密钥原地升级并注册每 5 分钟静默增量同步任务（无黑框、空闲降频），直接完成。</p>
                        {!validOrigin && <p className="secondary-text" style={{ margin: 0 }}>请在下方「高级选项」中填写有效的 HTTPS 根地址或本机 SSH 隧道地址。</p>}
                        <textarea id={`codex-windows-setup-${mode}`} className="connector-command" rows={4} readOnly value={setupCommand(mode)} onFocus={(event) => event.currentTarget.select()} />
                        <div className="detail-actions">
                          <button className="button small primary" disabled={!validOrigin} onClick={() => void copyCommand(mode)}>{copied === mode ? "已复制命令" : "复制 PowerShell 命令"}</button>
                        </div>
                      </div>

                    </>}
                    <div className="connector-step">
                      <div className="connector-step-head">
                        <span className="connector-step-num" aria-hidden="true">3</span>
                        <span className="connector-step-title">粘贴上传密钥完成配对</span>
                        <span className="connector-step-tag">仅首次配对需要 · 升级跳过</span>
                      </div>
                      <p className="connector-step-desc">终端提示输入时，点击下方按钮生成密钥，再切回终端粘贴并回车。输入时不会显示密钥。</p>
                      <div className="detail-actions">
                        <button className="button small primary" disabled={busy || !state.data.enabled} onClick={() => {
                          if (!active || window.confirm("生成新上传密钥会立即使旧密钥失效。旧密钥还没配置到电脑时，可以继续。是否生成？")) void manage(mode, "issue");
                        }}>{active ? "重新生成上传密钥" : "生成上传密钥"}</button>
                        {expiresAt && <button className="button small danger" disabled={busy} onClick={() => void manage(mode, "revoke")}>撤销上传密钥</button>}
                      </div>
                      {issued?.mode === mode && <div className="field" style={{ marginTop: 4 }}>
                        <label htmlFor={`token-${mode}`}>一次性显示的上传密钥，仅粘贴到本机终端</label>
                        <input id={`token-${mode}`} readOnly autoComplete="off" spellCheck={false} value={issued.token} onFocus={(event) => event.target.select()} />
                        <div className="detail-actions">
                          <button className="button small" onClick={() => void copyToken(mode, issued.token)}>复制上传密钥</button>
                          <button className="button small" onClick={() => setIssued(null)}>隐藏密钥</button>
                        </div>
                      </div>}
                    </div>
                    {useLinux && <div className="connector-step">
                      <h3 className="connector-step-title">4 · 开启自动同步</h3>
                      <p className="connector-step-desc">首次上传成功后运行。systemd 每 5 分钟检查一次，空闲 15 分钟后改为每 30 分钟查询额度。数据不变时每小时上报一次。</p>
                      {guide("Linux 定时同步命令", "~/.local/bin/codex-cost enable", "复制启用命令")}
                      <p className="connector-step-desc">用 <code>codex-cost status</code> 查看定时器和上次成功时间，<code>codex-cost sync</code> 立即同步，<code>codex-cost doctor</code> 排查连接。</p>
                    </div>}
                  </div>

                  {!useLinux && <details className="connector-tunnel">
                    <summary>高级选项（站点地址与内网 SSH 隧道）</summary>
                    <div className="field">
                      <label htmlFor={`codex-workbench-url-${mode}`}>Windows 可访问的爱之家站点地址（默认当前站点）</label>
                      <input id={`codex-workbench-url-${mode}`} type="url" spellCheck={false} value={setupUrl} onChange={(event) => { setSetupAddress(event.target.value); setCopied(null); }} />
                    </div>
                    <p className="secondary-text" style={{ margin: 0 }}>正式站 HTTPS 访问无需隧道；仅内网测试时在运行 Codex 的 Windows 电脑创建 SSH 隧道（地址会切至 <code>http://127.0.0.1:13100</code>）。</p>
                    <div className="field">
                      <label htmlFor={`codex-ssh-target-${mode}`}>有权访问爱之家服务器的 SSH 用户和主机</label>
                      <input id={`codex-ssh-target-${mode}`} value={sshTarget} onChange={(event) => setSshTarget(event.target.value)} placeholder="ubuntu@server.example.com" autoComplete="off" />
                    </div>
                    <button className="button small" disabled={!sshTarget.trim()} onClick={() => void copyWindowsTunnel()}>复制 Windows 隧道命令</button>
                  </details>}
                </div>
              </div>
            </> : expiresAt && <div className="detail-actions">
              <button className="button small danger" disabled={busy} onClick={() => void manage(mode, "revoke")}>撤销上传密钥</button>
            </div>}
            {message && <p className={styles.feedback} role="status">{message}</p>}
          </details>
        </section>;
      })}
    </div>
  </>;
}
