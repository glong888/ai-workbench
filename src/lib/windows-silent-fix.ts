import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

export interface EmbeddedRepairFile {
  path: string;
  sha256: string;
  b64: string;
}

const SINGLE_SCRIPTS: readonly { fileName: string; target: string }[] = [
  { fileName: "codex-connector.windows.ps1", target: "codex/ai-workbench-codex-quota.ps1" },
  { fileName: "workbuddy-connector.windows.ps1", target: "workbuddy/ai-workbench-workbuddy-sync.ps1" },
  { fileName: "dsh-connector.windows.ps1", target: "dsh/ai-workbench-dsh-sync.ps1" },
  { fileName: "pi-connector.windows.ps1", target: "pi/ai-workbench-pi-sync.ps1" },
];

export const WINDOWS_SILENT_FIX_FILENAME = "ai-workbench-fix-silent-sync.ps1";

function ensurePs1Utf8Bom(raw: Buffer, relPath: string): Buffer {
  if (!relPath.endsWith(".ps1")) return raw;
  const hasBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  return hasBom ? raw : Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), raw]);
}

async function collectAgySyncFiles(rootDir: string, currentDir: string, out: EmbeddedRepairFile[]): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const item of entries) {
    if (item.name.startsWith(".") || item.name === "node_modules") continue;
    const full = join(currentDir, item.name);
    if (item.isDirectory()) {
      await collectAgySyncFiles(rootDir, full, out);
    } else if (item.isFile()) {
      const rel = relative(rootDir, full).replace(/\\/g, "/");
      if (rel === "sync.sh" || rel === "setup-win.bat") continue;
      const target = `agy-quota-sync/${rel}`;
      const raw = await readFile(full);
      const data = ensurePs1Utf8Bom(raw, target);
      out.push({
        path: target,
        sha256: createHash("sha256").update(data).digest("hex"),
        b64: data.toString("base64"),
      });
    }
  }
}

export async function collectWindowsSilentFixFiles(repoRoot = process.cwd()): Promise<EmbeddedRepairFile[]> {
  const scriptsRoot = join(/*turbopackIgnore: true*/ repoRoot, "scripts");
  const files: EmbeddedRepairFile[] = [];
  for (const item of SINGLE_SCRIPTS) {
    const raw = await readFile(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ scriptsRoot, item.fileName));
    const data = ensurePs1Utf8Bom(raw, item.target);
    files.push({
      path: item.target,
      sha256: createHash("sha256").update(data).digest("hex"),
      b64: data.toString("base64"),
    });
  }
  const agyRoot = join(/*turbopackIgnore: true*/ scriptsRoot, "agy-quota-sync");
  await collectAgySyncFiles(agyRoot, agyRoot, files);
  return files;
}

export async function buildWindowsSilentFixBundle(repoRoot = process.cwd()): Promise<{
  filename: string;
  script: Buffer;
  sha256: string;
}> {
  const script = await buildWindowsSilentFixScript(repoRoot);
  return {
    filename: WINDOWS_SILENT_FIX_FILENAME,
    script,
    sha256: createHash("sha256").update(script).digest("hex"),
  };
}

/**
 * Dynamically builds the self-contained Windows all-in-one silent sync upgrader/repair script
 * from the live repository connector sources (zero code drift, SHA-256 verified extraction,
 * offline per-client `-Action repair-task` invocation, preserves DPAPI credentials & task state).
 */
export async function buildWindowsSilentFixScript(repoRoot = process.cwd()): Promise<Buffer> {
  const files = await collectWindowsSilentFixFiles(repoRoot);
  for (const f of files) {
    if (!/^[a-zA-Z0-9._/-]+$/.test(f.path) || f.path.includes("..")) {
      throw new Error(`Invalid embedded path: ${f.path}`);
    }
  }
  const manifestJson = JSON.stringify(files);
  if (manifestJson.includes("\n'@") || manifestJson.includes("\r'@")) {
    throw new Error("Unexpected here-string terminator inside manifest JSON");
  }

  const scriptBody = `# AI Workbench — Windows 全机零弹窗后台同步一键修复与升级工具
# 自动检测本机已配对的 Antigravity / Codex / WorkBuddy / DeepSeek Harness / Pi Agent 同步任务，
# 免重输密钥原地升级为最新三层无窗引擎（conhost --headless -> JScript -> VBScript），并保留原有启停与同步周期。

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    if (-not [Console]::IsOutputRedirected) {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    }
} catch { }

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    Write-Error '此脚本仅用于 Windows 系统。'
    exit 1
}

$manifestJson = @'
${manifestJson}
'@

function Get-BytesSha256Hex([byte[]] $Bytes) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
}

function Format-Win32Arg([string] $Arg) {
    if ($null -eq $Arg) { return '""' }
    if ($Arg.Length -gt 0 -and $Arg -notmatch '[\\s"]') { return $Arg }
    $sb = [Text.StringBuilder]::new()
    $null = $sb.Append('"')
    $bs = 0
    for ($i = 0; $i -lt $Arg.Length; $i++) {
        $ch = $Arg[$i]
        if ($ch -eq '\\') { $bs++ }
        elseif ($ch -eq '"') {
            if ($bs -gt 0) { $null = $sb.Append('\\', $bs * 2); $bs = 0 }
            $null = $sb.Append('\\"')
        } else {
            if ($bs -gt 0) { $null = $sb.Append('\\', $bs); $bs = 0 }
            $null = $sb.Append($ch)
        }
    }
    if ($bs -gt 0) { $null = $sb.Append('\\', $bs * 2) }
    $null = $sb.Append('"')
    return $sb.ToString()
}

function Invoke-RepairSubScript([string] $PsExe, [string] $ScriptPath, [string[]] $ExtraArgs) {
    $argsList = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $ScriptPath) + @($ExtraArgs)
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $PsExe
    $start.Arguments = (@($argsList | ForEach-Object { Format-Win32Arg ([string]$_) }) -join ' ')
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    $proc = [System.Diagnostics.Process]::Start($start)
    if ($null -eq $proc) { return @{ exitCode = -1; parsed = $null; raw = '无法启动子进程' } }
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        # Allow child script enough time to run 3-tier self-tests and cleanly roll back on failure.
        if (-not $proc.WaitForExit(120000)) {
            try { $proc.Kill() } catch { }
            return @{ exitCode = -1; timedOut = $true; parsed = $null; raw = '单任务修复超时（>120秒），子进程已被中止，请核查任务计划程序中的当前状态或重试' }
        }
        $stdout = if ($outTask.Wait(2000)) { $outTask.Result } else { '' }
        $stderr = if ($errTask.Wait(2000)) { $errTask.Result } else { '' }
        $lines = @($stdout -split "\`r?\`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        $parsed = $null
        for ($idx = $lines.Count - 1; $idx -ge 0; $idx--) {
            try {
                $obj = ConvertFrom-Json -InputObject $lines[$idx].Trim() -ErrorAction Stop
                if ($null -ne $obj -and $null -ne $obj.PSObject.Properties['status']) {
                    $parsed = $obj
                    break
                }
            } catch { }
        }
        $rawMsg = if ($stderr.Trim()) { $stderr.Trim() } elseif ($stdout.Trim()) { $stdout.Trim() } else { "退出码 $($proc.ExitCode)" }
        return @{ exitCode = $proc.ExitCode; timedOut = $false; parsed = $parsed; raw = $rawMsg }
    } finally {
        $proc.Dispose()
    }
}

function Import-WindowsPowerShellSecurityModule {
    if ($PSVersionTable.ContainsKey('PSEdition') -and $PSVersionTable.PSEdition -ne 'Desktop') { return }
    $securityDir = Join-Path (Join-Path $PSHOME 'Modules') 'Microsoft.PowerShell.Security'
    $expectedBase = [IO.Path]::GetFullPath($securityDir).TrimEnd('\\')
    $loaded = @(Get-Module -Name 'Microsoft.PowerShell.Security')
    if ($loaded.Count -gt 0 -and $loaded[0].ModuleBase -and [IO.Path]::GetFullPath([string]$loaded[0].ModuleBase).TrimEnd('\\').Equals($expectedBase, [StringComparison]::OrdinalIgnoreCase)) { return }
    $securityManifest = Join-Path $securityDir 'Microsoft.PowerShell.Security.psd1'
    Import-Module -Name $securityManifest -Global -ErrorAction Stop
}

function Assert-TrustedPrivateDir([string] $DirPath, [string] $CurrentSid, [string[]] $AllowedWriteSids, [bool] $RequireProtectedAcl, [int] $DangerousMask = 0x500D0156) {
    Import-WindowsPowerShellSecurityModule
    if ([string]::IsNullOrWhiteSpace($DirPath) -or -not (Test-Path -LiteralPath $DirPath -PathType Container)) {
        throw "工作目录不存在：$DirPath"
    }
    if (([IO.File]::GetAttributes($DirPath) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "工作目录存在符号链接或重解析点风险，已中止执行：$DirPath"
    }
    $acl = Get-Acl -LiteralPath $DirPath
    $ownerSid = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    $trustedInstallerSid = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
    if ($ownerSid -notin @($CurrentSid, 'S-1-5-18', 'S-1-5-32-544', $trustedInstallerSid)) {
        throw "工作目录所有者不受信任（$ownerSid），已中止执行：$DirPath"
    }
    if ($RequireProtectedAcl -and -not $acl.AreAccessRulesProtected) {
        throw "工作目录仍继承外部 ACL，已中止执行：$DirPath"
    }
    foreach ($r in @($acl.Access)) {
        if ($r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
        if (([int]$r.FileSystemRights -band $DangerousMask) -eq 0) { continue }
        $isInheritOnly = (($r.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0)
        # On existing ancestors, InheritOnly ACEs (e.g. Windows C:\ Authenticated Users (OI)(CI)(IO)(M)) do not apply to the directory itself; children are verified directly.
        if ($isInheritOnly -and -not $RequireProtectedAcl) { continue }
        $rSid = $r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
        if ($isInheritOnly -and $rSid -eq 'S-1-3-0') { continue }
        if ($rSid -notin $AllowedWriteSids) {
            throw "工作目录权限过宽（主体 $rSid 具有写/删权限），已中止执行：$DirPath"
        }
    }
}

$psExe = [IO.Path]::Combine($env:WINDIR, 'System32\\WindowsPowerShell\\v1.0\\powershell.exe')
if (-not [IO.File]::Exists($psExe)) { $psExe = [IO.Path]::Combine($PSHOME, 'powershell.exe') }

Write-Host ''
Write-Host '=== AI Workbench Windows 后台静默同步全机修复工具 ===' -ForegroundColor Cyan
Write-Host '正在验证私有父目录权限并校验解包最新无窗同步客户端（纯离线、免重输密钥、保留原启停状态）...'

$stageDir = $null
$hadFailure = $false
try {
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if ([string]::IsNullOrWhiteSpace($sid)) { throw '无法获取当前 Windows 账户 SID，已中止解包。' }
    $trustedInstallerSid = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
    $localApp = [Environment]::GetFolderPath('LocalApplicationData')
    if ([string]::IsNullOrWhiteSpace($localApp)) { throw '无法定位当前用户的 LocalApplicationData 目录，已中止解包。' }
    # Verify ancestor chain up to volume root has no reparse points and no untrusted delete/re-ACL rights.
    $anc = [IO.Path]::GetDirectoryName($localApp.TrimEnd('\\', '/'))
    while ($anc) {
        Assert-TrustedPrivateDir -DirPath $anc -CurrentSid $sid -AllowedWriteSids @($sid, 'S-1-5-18', 'S-1-5-32-544', $trustedInstallerSid) -RequireProtectedAcl $false -DangerousMask 0x100D0040
        $nextAnc = [IO.Path]::GetDirectoryName($anc.TrimEnd('\\', '/'))
        if (-not $nextAnc -or $nextAnc.Equals($anc, [StringComparison]::OrdinalIgnoreCase)) { break }
        $anc = $nextAnc
    }
    Assert-TrustedPrivateDir -DirPath $localApp -CurrentSid $sid -AllowedWriteSids @($sid, 'S-1-5-18', 'S-1-5-32-544') -RequireProtectedAcl $false
    $aiwRoot = Join-Path $localApp 'AI Workbench'
    if (-not (Test-Path -LiteralPath $aiwRoot -PathType Container)) {
        $null = New-Item -ItemType Directory -Path $aiwRoot -Force
    }
    Assert-TrustedPrivateDir -DirPath $aiwRoot -CurrentSid $sid -AllowedWriteSids @($sid, 'S-1-5-18', 'S-1-5-32-544') -RequireProtectedAcl $false
    $safeParent = Join-Path $aiwRoot 'silent-fix-tmp'
    if (-not (Test-Path -LiteralPath $safeParent -PathType Container)) {
        $null = New-Item -ItemType Directory -Path $safeParent -Force
    }
    Assert-TrustedPrivateDir -DirPath $safeParent -CurrentSid $sid -AllowedWriteSids @($sid, 'S-1-5-18', 'S-1-5-32-544') -RequireProtectedAcl $false
    $aclStart = [System.Diagnostics.ProcessStartInfo]::new()
    $aclStart.FileName = 'icacls.exe'
    $aclStart.Arguments = "$(Format-Win32Arg $safeParent) /inheritance:r /grant:r $(Format-Win32Arg "*\${sid}:(OI)(CI)F") $(Format-Win32Arg '*S-1-5-18:(OI)(CI)F')"
    $aclStart.UseShellExecute = $false
    $aclStart.CreateNoWindow = $true
    $aclStart.RedirectStandardOutput = $true
    $aclStart.RedirectStandardError = $true
    $aclProc = [System.Diagnostics.Process]::Start($aclStart)
    if ($null -eq $aclProc) { throw '无法启动 icacls.exe 收紧私有临时父目录权限，已中止解包。' }
    try {
        if (-not $aclProc.WaitForExit(10000)) {
            try { $aclProc.Kill() } catch { }
            throw '收紧私有临时父目录权限超时，已中止执行。'
        }
        if ($aclProc.ExitCode -ne 0) {
            throw "无法将私有临时父目录权限限制为仅当前用户与 SYSTEM 访问（icacls 退出码 $($aclProc.ExitCode)），已中止执行。"
        }
    } finally { $aclProc.Dispose() }
    Assert-TrustedPrivateDir -DirPath $safeParent -CurrentSid $sid -AllowedWriteSids @($sid, 'S-1-5-18') -RequireProtectedAcl $true
    # Create stage directory strictly inside an already-verified current-user+SYSTEM-only parent (zero post-create ACL window).
    $stageDir = Join-Path $safeParent "aiw-silent-fix-$([Guid]::NewGuid().ToString('N'))"
    $null = New-Item -ItemType Directory -Path $stageDir -Force
    $entries = ConvertFrom-Json -InputObject $manifestJson -ErrorAction Stop
    foreach ($entry in @($entries)) {
        $rel = [string]$entry.path
        if ([string]::IsNullOrWhiteSpace($rel) -or $rel -notmatch '^[a-zA-Z0-9._/-]+$' -or $rel.Contains('..')) {
            throw "内嵌文件路径异常：$rel"
        }
        $bytes = [Convert]::FromBase64String([string]$entry.b64)
        $actualSha = Get-BytesSha256Hex $bytes
        if ($actualSha -ne ([string]$entry.sha256).ToLowerInvariant()) {
            throw "内嵌文件完整性校验失败：$rel"
        }
        $destPath = Join-Path $stageDir ($rel -replace '/', '\\')
        $destDir = [IO.Path]::GetDirectoryName($destPath)
        if ($destDir -and -not (Test-Path -LiteralPath $destDir -PathType Container)) {
            $null = New-Item -ItemType Directory -Path $destDir -Force
        }
        [IO.File]::WriteAllBytes($destPath, $bytes)
        try { Unblock-File -LiteralPath $destPath -ErrorAction SilentlyContinue } catch { }
    }

    $targets = @(
        @{ label = 'Antigravity 共享额度'; script = (Join-Path $stageDir 'agy-quota-sync\\sync-win.ps1'); args = @('-Action', 'repair-task') },
        @{ label = 'Codex 本机同步'; script = (Join-Path $stageDir 'codex\\ai-workbench-codex-quota.ps1'); args = @('-Action', 'repair-task', '-Mode', 'local') },
        @{ label = 'WorkBuddy 本机同步'; script = (Join-Path $stageDir 'workbuddy\\ai-workbench-workbuddy-sync.ps1'); args = @('-Action', 'repair-task', '-Mode', 'local') },
        @{ label = 'DeepSeek Harness 同步'; script = (Join-Path $stageDir 'dsh\\ai-workbench-dsh-sync.ps1'); args = @('-Action', 'repair-task', '-Mode', 'local') },
        @{ label = 'Pi Agent 本机同步'; script = (Join-Path $stageDir 'pi\\ai-workbench-pi-sync.ps1'); args = @('-Action', 'repair-task', '-Mode', 'local') }
    )

    $repairedCount = 0
    $updatedOnlyCount = 0
    $skippedCount = 0
    $errorCount = 0
    $unverifiedRollbackCount = 0

    Write-Host ''
    foreach ($t in $targets) {
        try {
            $res = Invoke-RepairSubScript -PsExe $psExe -ScriptPath $t.script -ExtraArgs $t.args
            $p = $res.parsed
            $st = if ($null -ne $p) { [string]$p.status } else { 'error' }
            switch ($st) {
                'repaired' {
                    $repairedCount++
                    $schedText = if ($p.enabled -eq $false) { '保持已禁用' } elseif ($null -ne $p.PSObject.Properties['scheduleLabel'] -and $p.scheduleLabel) { [string]$p.scheduleLabel } else { "每 $($p.interval) 分钟自动运行" }
                    Write-Host ("[OK]   {0,-22} -> 已切换无窗引擎: {1} ({2})" -f $t.label, $p.engine, $schedText) -ForegroundColor Green
                }
                'scripts-updated-no-task' {
                    $updatedOnlyCount++
                    Write-Host ("[INFO] {0,-22} -> {1}" -f $t.label, $p.message) -ForegroundColor Cyan
                }
                'not-configured' {
                    $skippedCount++
                    Write-Host ("[SKIP] {0,-22} -> 本机未安装/未配对，已跳过" -f $t.label) -ForegroundColor DarkGray
                }
                default {
                    $errorCount++
                    $hadFailure = $true
                    $rbConfirmed = ($null -ne $p -and $null -ne $p.PSObject.Properties['rolledBack'] -and $p.rolledBack -eq $true -and -not $res.timedOut)
                    if (-not $rbConfirmed) { $unverifiedRollbackCount++ }
                    $errMsg = if ($null -ne $p -and $p.PSObject.Properties['message'] -and $p.message) { [string]$p.message } else { $res.raw }
                    $rbNote = if ($rbConfirmed) { '（已确认回滚原配置）' } else { '（未能确认自动回滚，请检查任务状态）' }
                    Write-Host ("[FAIL] {0,-22} -> {1} {2}" -f $t.label, $errMsg, $rbNote) -ForegroundColor Red
                }
            }
        } catch {
            $errorCount++
            $unverifiedRollbackCount++
            $hadFailure = $true
            Write-Host ("[FAIL] {0,-22} -> {1} （未能确认自动回滚，请检查任务状态）" -f $t.label, $_.Exception.Message) -ForegroundColor Red
        }
    }

    Write-Host ''
    if ($errorCount -eq 0 -and ($repairedCount -gt 0 -or $updatedOnlyCount -gt 0)) {
        Write-Host "全部完成：已无窗升级 $repairedCount 个定时任务、更新 $updatedOnlyCount 个离线脚本（跳过 $skippedCount 个未安装项）。后续后台同步不再弹黑框或抢焦点。" -ForegroundColor Green
    } elseif ($errorCount -eq 0) {
        Write-Host "未检测到本机已配对的 AI Workbench 同步客户端（共跳过 $skippedCount 项）。如需首次安装，请在工作台对应连接页执行配对步骤。" -ForegroundColor Yellow
    } elseif ($unverifiedRollbackCount -gt 0) {
        Write-Host "存在 $errorCount 项失败（其中 $unverifiedRollbackCount 项未能确认完成回滚，请核查上方红色提示及任务计划程序状态）。" -ForegroundColor Yellow
    } else {
        Write-Host "部分任务未通过无窗自检（成功 $repairedCount / 失败 $errorCount），所有失败项均已确认回滚保留原配置。请检查上方红色提示或安全软件拦截策略。" -ForegroundColor Yellow
    }
} finally {
    if ($stageDir -and (Test-Path -LiteralPath $stageDir -PathType Container)) {
        Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

if ($hadFailure) { exit 2 }
`;

  const bodyBuf = Buffer.from(scriptBody.replace(/\r?\n/g, "\r\n"), "utf8");
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bodyBuf]);
}
