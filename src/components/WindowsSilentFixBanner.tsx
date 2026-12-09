"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Download, ShieldCheck } from "lucide-react";

function buildVerifiedSilentFixCommand(expectedSha256: string) {
  return [
    `& {`,
    `  $expectedSha = '${expectedSha256}'`,
    `  $rawDl = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'`,
    `  $expDl = if ($rawDl) { [Environment]::ExpandEnvironmentVariables([string]$rawDl) } else { $null }`,
    `  $dirs = @($expDl, "$HOME\\Downloads", "$HOME\\Desktop", 'D:\\Downloads', 'D:\\Download', 'E:\\Downloads', 'E:\\Download', (Get-Location).Path) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique`,
    `  $src = $dirs | ForEach-Object { Get-ChildItem -LiteralPath $_ -Filter 'ai-workbench-fix-silent-sync*.ps1' -File -ErrorAction SilentlyContinue } | Sort-Object LastWriteTime -Descending | Where-Object { (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash -ieq $expectedSha } | Select-Object -First 1 -ExpandProperty FullName`,
    `  if (-not $src) { $src = ((Read-Host '请拖入刚下载的 ai-workbench-fix-silent-sync.ps1 并按回车') -replace '^&\\s*', '').Trim([char[]]'"'' ') }`,
    `  if (-not $src -or -not (Test-Path -LiteralPath $src -PathType Leaf)) {`,
    `    Write-Warning '未找到脚本文件，请先点击网页按钮下载 ai-workbench-fix-silent-sync.ps1。'`,
    `    return`,
    `  }`,
    `  if (-not $PSVersionTable.ContainsKey('PSEdition') -or $PSVersionTable.PSEdition -eq 'Desktop') { Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1') -Global -ErrorAction Stop }`,
    `  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value`,
    `  if ([string]::IsNullOrWhiteSpace($sid)) { throw '无法获取当前 Windows 账户 SID。' }`,
    `  $ti = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'`,
    `  $assertDir = {`,
    `    param([string]$d, [string[]]$allow, [bool]$strict, [int]$mask)`,
    `    if (-not (Test-Path -LiteralPath $d -PathType Container)) { throw "目录不存在：$d" }`,
    `    if (([IO.File]::GetAttributes($d) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "目录存在符号链接风险：$d" }`,
    `    $acl = Get-Acl -LiteralPath $d`,
    `    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($sid, 'S-1-5-18', 'S-1-5-32-544', $ti)) { throw "目录所有者不受信任：$d" }`,
    `    if ($strict -and -not $acl.AreAccessRulesProtected) { throw "目录仍继承父权限：$d" }`,
    `    foreach ($r in @($acl.Access)) {`,
    `      if ($r.AccessControlType -ne 'Allow' -or (([int]$r.FileSystemRights -band $mask) -eq 0)) { continue }`,
    `      $io = (($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0)`,
    `      if ($io -and -not $strict) { continue }`,
    `      $rs = $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value`,
    `      if ($io -and $rs -eq 'S-1-3-0') { continue }`,
    `      if ($rs -notin $allow) { throw "目录权限过宽（$rs）：$d" }`,
    `    }`,
    `  }`,
    `  $base = [Environment]::GetFolderPath('LocalApplicationData')`,
    `  if ([string]::IsNullOrWhiteSpace($base)) { throw '无法定位 LocalApplicationData。' }`,
    `  $anc = [IO.Path]::GetDirectoryName($base.TrimEnd('\\', '/'))`,
    `  while ($anc) {`,
    `    & $assertDir $anc @($sid, 'S-1-5-18', 'S-1-5-32-544', $ti) $false 0x100D0040`,
    `    $nx = [IO.Path]::GetDirectoryName($anc.TrimEnd('\\', '/'))`,
    `    if (-not $nx -or $nx.Equals($anc, [StringComparison]::OrdinalIgnoreCase)) { break }`,
    `    $anc = $nx`,
    `  }`,
    `  & $assertDir $base @($sid, 'S-1-5-18', 'S-1-5-32-544') $false 0x500D0156`,
    `  $aiw = Join-Path $base 'AI Workbench'`,
    `  if (-not (Test-Path -LiteralPath $aiw -PathType Container)) { $null = New-Item -ItemType Directory -Path $aiw -Force }`,
    `  & $assertDir $aiw @($sid, 'S-1-5-18', 'S-1-5-32-544') $false 0x500D0156`,
    `  $safeParent = Join-Path $aiw 'silent-fix-tmp'`,
    `  if (-not (Test-Path -LiteralPath $safeParent -PathType Container)) { $null = New-Item -ItemType Directory -Path $safeParent -Force }`,
    `  & $assertDir $safeParent @($sid, 'S-1-5-18', 'S-1-5-32-544') $false 0x500D0156`,
    `  & icacls.exe $safeParent '/inheritance:r' '/grant:r' "*$($sid):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null`,
    `  if ($LASTEXITCODE -ne 0) { throw "无法锁定临时校验父目录权限（icacls 退出码 $LASTEXITCODE），已中止执行。" }`,
    `  & $assertDir $safeParent @($sid, 'S-1-5-18') $true 0x500D0156`,
    `  $runDir = Join-Path $safeParent ("aiw-verify-" + [Guid]::NewGuid().ToString('N'))`,
    `  $null = New-Item -ItemType Directory -Path $runDir -Force`,
    `  try {`,
    `    $copy = Join-Path $runDir 'ai-workbench-fix-silent-sync.ps1'`,
    `    Copy-Item -LiteralPath $src -Destination $copy -Force`,
    `    if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -ine $expectedSha) {`,
    `      Write-Error '脚本 SHA-256 校验未通过，已拒绝执行！请从本站重新下载最新版。'`,
    `    } else {`,
    `      Unblock-File -LiteralPath $copy -ErrorAction Stop`,
    `      powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $copy`,
    `    }`,
    `  } finally {`,
    `    Remove-Item -LiteralPath $runDir -Recurse -Force -ErrorAction SilentlyContinue`,
    `  }`,
    `}`,
  ].join("\n");
}

export function WindowsSilentFixBanner() {
  const [sha256, setSha256] = useState("");
  const [metaError, setMetaError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/connectors/silent-fix/download?meta=1", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("meta failed"))))
      .then((data: { sha256?: unknown }) => {
        if (!active) return;
        const hash = typeof data?.sha256 === "string" && /^[a-f0-9]{64}$/i.test(data.sha256) ? data.sha256.toLowerCase() : "";
        if (hash) setSha256(hash);
        else setMetaError(true);
      })
      .catch(() => {
        if (active) setMetaError(true);
      });
    return () => { active = false; };
  }, []);

  const command = sha256 ? buildVerifiedSilentFixCommand(sha256) : "";

  async function handleCopy() {
    if (!command) return;
    setCopyError("");
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 3000);
    } catch {
      setCopied(false);
      setCopyError("无法自动复制，请展开下方命令手动复制。");
    }
  }

  return (
    <section className="notice connector-guide" aria-label="Windows 后台无窗同步一键升级" style={{ marginBottom: 14 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "8px 12px" }}>
        <div style={{ display: "grid", gap: 3, minWidth: 0, flex: "1 1 320px" }}>
          <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14.5 }}>
            <ShieldCheck size={16} style={{ color: "var(--cyan)", flexShrink: 0 }} aria-hidden="true" />
            Windows 电脑还在定时弹 PowerShell 黑框？一键全机免密钥静音升级
          </strong>
          <p className="secondary-text" style={{ margin: 0, fontSize: 13 }}>
            一次自动检测本机已配对的 Antigravity / Codex / WorkBuddy / DeepSeek / Pi 同步任务，原地升级为真无窗后台同步（先校验精确 SHA-256 哈希，再保留原密钥、启停状态与同步周期）。
          </p>
        </div>
        <div className="detail-actions" style={{ margin: 0 }}>
          <a className="button small primary" href="/api/connectors/silent-fix/download">
            <Download size={14} aria-hidden="true" />
            1. 下载全机静音修复脚本
          </a>
          <button type="button" className="button small" disabled={!command} onClick={() => void handleCopy()}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied ? "已复制校验运行命令" : "2. 复制校验运行命令"}
          </button>
        </div>
      </div>
      {metaError && <p className="secondary-text" role="status" style={{ margin: "6px 0 0", fontSize: 12.5 }}>无法获取脚本 SHA-256 校验指纹，请刷新页面后重试。</p>}
      {copyError && <p className="secondary-text" role="status" style={{ margin: "6px 0 0", fontSize: 12.5 }}>{copyError}</p>}
      {command && (
        <details style={{ marginTop: 8 }}>
          <summary className="secondary-text" style={{ cursor: "pointer", fontSize: 12.5 }}>
            查看带 SHA-256 强校验的运行命令（指纹 {sha256.slice(0, 12)}…，下载后粘贴到 PowerShell 回车）
          </summary>
          <textarea
            className="connector-command"
            rows={5}
            readOnly
            aria-label="Windows 一键静音修复 PowerShell 命令"
            value={command}
            style={{ marginTop: 6 }}
            onFocus={(event) => event.currentTarget.select()}
          />
        </details>
      )}
    </section>
  );
}
