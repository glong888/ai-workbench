param(
  [ValidateSet('setup', 'sync', 'set-url', 'install-task', 'uninstall-task', 'status')]
  [string]$Action = 'sync',
  [string]$WorkbenchUrl = '',
  [string]$DeviceId = '',
  [int]$IntervalMinutes = 5,
  [switch]$Quiet,
  [switch]$SkipTask
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$SelfScript = if ($PSCommandPath) { $PSCommandPath } else { Join-Path $ScriptDir 'sync-win.ps1' }
$SyncScript = Join-Path $ScriptDir 'sync.mjs'
$SilentLauncher = Join-Path $ScriptDir 'sync-silent.vbs'
$TaskName = 'AIWorkbenchAgyQuotaSync'
Unblock-File -LiteralPath $SelfScript -ErrorAction SilentlyContinue

function Find-CompatibleNode {
  $candidates = New-Object System.Collections.Generic.List[string]
  $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { $candidates.Add($cmd.Source) }
  foreach ($p in @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )) {
    if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) { $candidates.Add($p) }
  }
  foreach ($exe in ($candidates | Select-Object -Unique)) {
    & $exe -e "import('node:sqlite').then(m => process.exit(m.DatabaseSync ? 0 : 1)).catch(() => process.exit(1))" *> $null
    if ($LASTEXITCODE -eq 0) { return $exe }
  }
  throw '未检测到支持 node:sqlite 的 Node.js (>= 22.13)。请先安装 Node.js 22+ (https://nodejs.org/)。'
}

function Get-StaggeredStartTime([int]$IntervalMins, [int]$SlotOffsetMins) {
  $nowLocal = Get-Date
  $baseHour = [DateTime]::new($nowLocal.Year, $nowLocal.Month, $nowLocal.Day, $nowLocal.Hour, 0, 0, $nowLocal.Kind)
  $elapsedMins = [int][Math]::Floor(($nowLocal - $baseHour).TotalMinutes)
  $slotMod = $SlotOffsetMins % $IntervalMins
  $nextSlotMin = ([int][Math]::Floor($elapsedMins / $IntervalMins) * $IntervalMins) + $slotMod
  $startTime = $baseHour.AddMinutes($nextSlotMin).AddSeconds(15)
  while ($startTime -le $nowLocal.AddSeconds(20)) {
    $startTime = $startTime.AddMinutes($IntervalMins)
  }
  return $startTime
}

function Write-SilentVbsLauncher([string]$VbsPath, [string]$CommandLine) {
  $escaped = $CommandLine.Replace('"', '""')
  $content = "Option Explicit`r`nDim shell, code`r`nSet shell = CreateObject(""WScript.Shell"")`r`ncode = shell.Run(""$escaped"", 0, True)`r`nWScript.Quit code`r`n"
  $tmp = "$VbsPath.$([Guid]::NewGuid().ToString('N')).tmp"
  try {
    [IO.File]::WriteAllText($tmp, $content, [Text.Encoding]::Unicode)
    if ([IO.File]::Exists($VbsPath)) {
      [IO.File]::Replace($tmp, $VbsPath, [System.Management.Automation.Language.NullString]::Value)
    } else {
      [IO.File]::Move($tmp, $VbsPath)
    }
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

function Test-WscriptVbscriptAvailable([string]$WscriptExe, [string]$ProbeDir) {
  if (-not [IO.File]::Exists($WscriptExe)) { return $false }
  $probePath = Join-Path $ProbeDir "wsh-probe-$([Guid]::NewGuid().ToString('N')).vbs"
  try {
    $cmdExe = if ($env:ComSpec) { $env:ComSpec } else { Join-Path $env:WINDIR 'System32\cmd.exe' }
    $probeCmd = ("`"$cmdExe`" /d /c exit 42").Replace('"', '""')
    $probeCode = "Option Explicit`r`nDim shell, code`r`nSet shell = CreateObject(""WScript.Shell"")`r`ncode = shell.Run(""$probeCmd"", 0, True)`r`nWScript.Quit code`r`n"
    [IO.File]::WriteAllText($probePath, $probeCode, [Text.Encoding]::Unicode)
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $WscriptExe
    $start.Arguments = "//B //Nologo `"$probePath`""
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $proc = [System.Diagnostics.Process]::Start($start)
    if ($null -eq $proc) { return $false }
    try {
      if (-not $proc.WaitForExit(5000)) {
        try { $proc.Kill() } catch { }
        return $false
      }
      return ($proc.ExitCode -eq 42)
    } finally {
      $proc.Dispose()
    }
  } catch {
    return $false
  } finally {
    Remove-Item -LiteralPath $probePath -Force -ErrorAction SilentlyContinue
  }
}

function Register-SyncTask([string]$NodeExe, [int]$Minutes) {
  $clamped = [Math]::Max(2, [Math]::Min(120, $Minutes))
  $startTime = Get-StaggeredStartTime -IntervalMins $clamped -SlotOffsetMins 0
  Unblock-File -LiteralPath $SelfScript -ErrorAction SilentlyContinue
  Unblock-File -LiteralPath $SyncScript -ErrorAction SilentlyContinue

  $wscriptExe = Join-Path $env:WINDIR 'System32\wscript.exe'
  $useVbs = Test-WscriptVbscriptAvailable -WscriptExe $wscriptExe -ProbeDir $ScriptDir
  if ($useVbs) {
    $nodeCmd = "`"$NodeExe`" `"$SyncScript`" sync --quiet"
    Write-SilentVbsLauncher -VbsPath $SilentLauncher -CommandLine $nodeCmd
    $actionPath = $wscriptExe
    $actionArgs = "//B //Nologo `"$SilentLauncher`""
  } else {
    $psExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $actionPath = $psExe
    $actionArgs = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$SelfScript`" -Action sync -Quiet"
  }

  $service = New-Object -ComObject 'Schedule.Service'
  $service.Connect()
  $rootFolder = $service.GetFolder('\')
  $taskDef = $service.NewTask(0)
  $taskDef.RegistrationInfo.Description = 'AI Workbench Antigravity shared quota periodic sync'
  $taskDef.Principal.LogonType = 3
  $taskDef.Settings.Enabled = $true
  $taskDef.Settings.Hidden = $true
  $taskDef.Settings.DisallowStartIfOnBatteries = $false
  $taskDef.Settings.StopIfGoingOnBatteries = $false
  $taskDef.Settings.StartWhenAvailable = $true
  $taskDef.Settings.MultipleInstances = 2
  $taskDef.Settings.ExecutionTimeLimit = 'PT4M'

  $trigger = $taskDef.Triggers.Create(1)
  $trigger.StartBoundary = $startTime.ToString('yyyy-MM-ddTHH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
  $trigger.Enabled = $true
  $trigger.Repetition.Interval = "PT${clamped}M"
  $trigger.Repetition.StopAtDurationEnd = $false

  $action = $taskDef.Actions.Create(0)
  $action.Path = $actionPath
  $action.Arguments = $actionArgs
  $action.WorkingDirectory = $ScriptDir

  # 6 = TASK_CREATE_OR_UPDATE, 3 = TASK_LOGON_INTERACTIVE_TOKEN (no admin required)
  $null = $rootFolder.RegisterTaskDefinition($TaskName, $taskDef, 6, $null, $null, 3)
  if ($useVbs) {
    Write-Host "已注册 Windows 计划任务 '$TaskName'（每 $clamped 分钟通过 wscript 静默直调 Node 同步，无黑框）。" -ForegroundColor Green
  } else {
    Write-Host "已注册 Windows 计划任务 '$TaskName'（每 $clamped 分钟通过 PowerShell 后台同步，因 VBScript 启动器探测失败已自动回退）。" -ForegroundColor Green
  }
}

function Unregister-SyncTask {
  try {
    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $service.GetFolder('\').DeleteTask($TaskName, 0)
  } catch {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $SilentLauncher -Force -ErrorAction SilentlyContinue
}

$node = Find-CompatibleNode

switch ($Action) {
  'setup' {
    if (-not $WorkbenchUrl) {
      $inputUrl = Read-Host '请输入 Workbench 地址（备案前 SSH 隧道直接回车默认 http://127.0.0.1:13100）'
      $WorkbenchUrl = if ($inputUrl.Trim()) { $inputUrl.Trim() } else { 'http://127.0.0.1:13100' }
    }
    $sec = Read-Host '请粘贴网页端生成的上传密钥 (aiw_sq_...，输入不回显)' -AsSecureString
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try {
      $plainToken = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
      [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
    $argsList = @($SyncScript, 'setup', $WorkbenchUrl)
    if ($DeviceId) { $argsList += @('--device', $DeviceId) }
    $env:AIW_SHARED_QUOTA_TOKEN = $plainToken
    try {
      & $node @argsList
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
      Remove-Item Env:AIW_SHARED_QUOTA_TOKEN -ErrorAction SilentlyContinue
      $plainToken = ''
    }
    if (-not $SkipTask) {
      $ans = Read-Host "是否立即注册每 $IntervalMinutes 分钟自动后台同步的 Windows 计划任务？(Y/n)"
      if (-not $ans.Trim() -or $ans.Trim().ToLower().StartsWith('y')) {
        Register-SyncTask -NodeExe $node -Minutes $IntervalMinutes
      }
    }
  }
  'sync' {
    $argsList = @($SyncScript, 'sync')
    if ($Quiet) { $argsList += '--quiet' }
    & $node @argsList
    exit $LASTEXITCODE
  }
  'set-url' {
    if (-not $WorkbenchUrl) {
      $WorkbenchUrl = (Read-Host '请输入新的 Workbench HTTPS 根地址（例如 https://aiw.example.com）').Trim()
    }
    & $node $SyncScript 'set-url' $WorkbenchUrl
    exit $LASTEXITCODE
  }
  'install-task' {
    Register-SyncTask -NodeExe $node -Minutes $IntervalMinutes
  }
  'uninstall-task' {
    Unregister-SyncTask
    Write-Host "已移除 Windows 计划任务 '$TaskName'。"
  }
  'status' {
    & $node $SyncScript 'status'
    $taskState = $null
    try {
      $service = New-Object -ComObject 'Schedule.Service'
      $service.Connect()
      $t = $service.GetFolder('\').GetTask($TaskName)
      if ($t) { $taskState = if ($t.Enabled) { '已启用' } else { '已禁用' } }
    } catch { }
    if ($taskState) { Write-Host "计划任务状态   : 已注册 ($taskState)" }
    else { Write-Host '计划任务状态   : 未注册' }
  }
}
