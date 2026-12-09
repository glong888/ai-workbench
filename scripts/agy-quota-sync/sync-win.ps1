param(
  [ValidateSet('setup', 'sync', 'set-url', 'install-task', 'repair-task', 'self-test', 'uninstall-task', 'status')]
  [string]$Action = 'sync',
  [string]$WorkbenchUrl = '',
  [string]$DeviceId = '',
  [int]$IntervalMinutes = 5,
  [string]$SelfTestFile = '',
  [string]$SelfTestNonce = '',
  [switch]$Quiet,
  [switch]$SkipTask
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { [IO.Path]::GetDirectoryName($MyInvocation.MyCommand.Path) }
$SelfScript = if ($PSCommandPath) { $PSCommandPath } else { Join-Path $ScriptDir 'sync-win.ps1' }
$TaskName = 'AIWorkbenchAgyQuotaSync'
try { Unblock-File -LiteralPath $SelfScript -ErrorAction SilentlyContinue } catch { }

function Get-InstallDirectory {
  if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw 'Windows LOCALAPPDATA 环境变量不可用。'
  }
  return Join-Path $env:LOCALAPPDATA 'AI Workbench\agy-quota-sync'
}

function Get-ConfigPath {
  if (-not [string]::IsNullOrWhiteSpace($env:AIW_SHARED_QUOTA_CONFIG)) {
    return [IO.Path]::GetFullPath($env:AIW_SHARED_QUOTA_CONFIG.Trim())
  }
  return Join-Path (Get-InstallDirectory) 'config.json'
}

function Format-Win32Arg([string]$Arg) {
  if ($null -eq $Arg) { return '""' }
  if ($Arg.Length -gt 0 -and $Arg -notmatch '[\s"]') { return $Arg }
  $sb = [Text.StringBuilder]::new()
  $null = $sb.Append('"')
  $backslashes = 0
  for ($i = 0; $i -lt $Arg.Length; $i++) {
    $ch = $Arg[$i]
    if ($ch -eq '\') {
      $backslashes++
    } elseif ($ch -eq '"') {
      if ($backslashes -gt 0) { $null = $sb.Append('\', $backslashes * 2); $backslashes = 0 }
      $null = $sb.Append('\"')
    } else {
      if ($backslashes -gt 0) { $null = $sb.Append('\', $backslashes); $backslashes = 0 }
      $null = $sb.Append($ch)
    }
  }
  if ($backslashes -gt 0) { $null = $sb.Append('\', $backslashes * 2) }
  $null = $sb.Append('"')
  return $sb.ToString()
}

function Build-CommandLine([string]$Executable, [string[]]$ArgList) {
  $parts = [System.Collections.Generic.List[string]]::new()
  $parts.Add((Format-Win32Arg $Executable))
  foreach ($a in @($ArgList)) {
    $parts.Add((Format-Win32Arg ([string]$a)))
  }
  return ($parts.ToArray() -join ' ')
}

function Escape-JScriptString([string]$Text) {
  if ($null -eq $Text) { return '' }
  return $Text.Replace('\', '\\').Replace('"', '\"').Replace("'", "\'").Replace("`r", '\r').Replace("`n", '\n')
}

function Escape-VBScriptString([string]$Text) {
  if ($null -eq $Text) { return '' }
  return $Text.Replace('"', '""').Replace("`r", '').Replace("`n", '')
}

function Write-TextFileAtomic([string]$Path, [string]$Text, [Text.Encoding]$Encoding) {
  $dir = [IO.Path]::GetDirectoryName($Path)
  if ($dir -and -not (Test-Path -LiteralPath $dir -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $dir -Force
  }
  $tmp = "$Path.$([Guid]::NewGuid().ToString('N')).tmp"
  try {
    [IO.File]::WriteAllText($tmp, $Text, $Encoding)
    if ([IO.File]::Exists($Path)) {
      [IO.File]::Replace($tmp, $Path, [System.Management.Automation.Language.NullString]::Value)
    } else {
      [IO.File]::Move($tmp, $Path)
    }
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

function Copy-FileAtomic([string]$SourcePath, [string]$DestPath, [bool]$EnsureUtf8Bom = $false) {
  $dir = [IO.Path]::GetDirectoryName($DestPath)
  if ($dir -and -not (Test-Path -LiteralPath $dir -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $dir -Force
  }
  $tmp = "$DestPath.$([Guid]::NewGuid().ToString('N')).tmp"
  try {
    if ($EnsureUtf8Bom) {
      $content = [IO.File]::ReadAllText($SourcePath, [Text.Encoding]::UTF8)
      [IO.File]::WriteAllText($tmp, $content, [Text.UTF8Encoding]::new($true))
    } else {
      [IO.File]::Copy($SourcePath, $tmp, $true)
    }
    if ([IO.File]::Exists($DestPath)) {
      [IO.File]::Replace($tmp, $DestPath, [System.Management.Automation.Language.NullString]::Value)
    } else {
      [IO.File]::Move($tmp, $DestPath)
    }
    try { Unblock-File -LiteralPath $DestPath -ErrorAction SilentlyContinue } catch { }
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

function Protect-InstallDirAcl([string]$DirPath) {
  if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $start = [System.Diagnostics.ProcessStartInfo]::new()
  $start.FileName = 'icacls.exe'
  $start.Arguments = (Build-CommandLine 'icacls.exe' @($DirPath, '/inheritance:r', '/grant:r', "*${sid}:(OI)(CI)F", '*S-1-5-18:(OI)(CI)F')).Substring((Format-Win32Arg 'icacls.exe').Length).TrimStart()
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $proc = [System.Diagnostics.Process]::Start($start)
  if ($null -eq $proc) { throw '无法执行 icacls.exe 收紧安装目录权限。' }
  try {
    $null = $proc.WaitForExit(10000)
    if ($proc.ExitCode -ne 0) {
      throw "无法将目录权限限制为仅当前 Windows 账户可访问（icacls 退出码 $($proc.ExitCode)）。"
    }
  } finally {
    $proc.Dispose()
  }
}

function Install-PackageFiles(
  [string]$SourceDir,
  [string]$TargetDir,
  [System.Collections.Generic.List[string]]$CreatedFiles = $null,
  [System.Collections.Generic.List[string]]$CreatedDirs = $null
) {
  $srcFull = [IO.Path]::GetFullPath($SourceDir).TrimEnd('\', '/')
  $dstFull = [IO.Path]::GetFullPath($TargetDir).TrimEnd('\', '/')
  if (-not (Test-Path -LiteralPath $dstFull -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $dstFull -Force
    Protect-InstallDirAcl $dstFull
  }
  if ($srcFull.Equals($dstFull, [StringComparison]::OrdinalIgnoreCase)) {
    foreach ($f in @('sync-win.ps1', 'sync.mjs')) {
      $p = Join-Path $dstFull $f
      if (Test-Path -LiteralPath $p -PathType Leaf) {
        try { Unblock-File -LiteralPath $p -ErrorAction SilentlyContinue } catch { }
      }
    }
    return
  }

  $srcSync = Join-Path $srcFull 'sync.mjs'
  $srcLib = Join-Path $srcFull 'lib'
  if (-not (Test-Path -LiteralPath $srcSync -PathType Leaf) -or -not (Test-Path -LiteralPath $srcLib -PathType Container)) {
    throw "源同步包不完整（缺少 sync.mjs 或 lib 目录）：$srcFull"
  }

  foreach ($rel in @('sync-win.ps1', 'sync.mjs', 'LICENSE', 'README.txt')) {
    $s = Join-Path $srcFull $rel
    if (Test-Path -LiteralPath $s -PathType Leaf) {
      $d = Join-Path $dstFull $rel
      if ($null -ne $CreatedFiles -and -not (Test-Path -LiteralPath $d -PathType Leaf)) { $CreatedFiles.Add($d) }
      Copy-FileAtomic -SourcePath $s -DestPath $d -EnsureUtf8Bom ($rel.EndsWith('.ps1'))
    }
  }
  $dstLib = Join-Path $dstFull 'lib'
  if (-not (Test-Path -LiteralPath $dstLib -PathType Container)) {
    if ($null -ne $CreatedDirs) { $CreatedDirs.Add($dstLib) }
    $null = New-Item -ItemType Directory -Path $dstLib -Force
  }
  Get-ChildItem -LiteralPath $srcLib -Filter '*.mjs' -File | ForEach-Object {
    $d = Join-Path $dstLib $_.Name
    if ($null -ne $CreatedFiles -and -not (Test-Path -LiteralPath $d -PathType Leaf)) { $CreatedFiles.Add($d) }
    Copy-FileAtomic -SourcePath $_.FullName -DestPath $d -EnsureUtf8Bom $false
  }
}

function Invoke-HiddenProcess([string]$Executable, [string[]]$ArgList, [int]$TimeoutMs = 10000) {
  $start = [System.Diagnostics.ProcessStartInfo]::new()
  $start.FileName = $Executable
  $quotedArgs = @($ArgList | ForEach-Object { Format-Win32Arg ([string]$_) }) -join ' '
  $start.Arguments = $quotedArgs
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $proc = [System.Diagnostics.Process]::Start($start)
  if ($null -eq $proc) { return @{ exitCode = -1; timedOut = $false; stdout = ''; stderr = '' } }
  try {
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit($TimeoutMs)) {
      try { $proc.Kill() } catch { }
      return @{ exitCode = -1; timedOut = $true; stdout = ''; stderr = '' }
    }
    $stdout = if ($outTask.Wait(1000)) { $outTask.Result } else { '' }
    $stderr = if ($errTask.Wait(1000)) { $errTask.Result } else { '' }
    return @{ exitCode = $proc.ExitCode; timedOut = $false; stdout = $stdout; stderr = $stderr }
  } finally {
    $proc.Dispose()
  }
}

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
    $probe = Invoke-HiddenProcess -Executable $exe -ArgList @('-e', "import('node:sqlite').then(m => process.exit(m.DatabaseSync ? 0 : 1)).catch(() => process.exit(1))") -TimeoutMs 6000
    if (-not $probe.timedOut -and $probe.exitCode -eq 0) { return $exe }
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

function Write-SilentJsLauncher([string]$JsPath, [string]$CommandLine) {
  $escaped = Escape-JScriptString $CommandLine
  $content = "var shell = new ActiveXObject(""WScript.Shell"");`r`nvar code = shell.Run(""$escaped"", 0, true);`r`nWScript.Quit(code);`r`n"
  Write-TextFileAtomic -Path $JsPath -Text $content -Encoding ([Text.Encoding]::Unicode)
}

function Write-SilentVbsLauncher([string]$VbsPath, [string]$CommandLine) {
  $escaped = Escape-VBScriptString $CommandLine
  $content = "Option Explicit`r`nDim shell, code`r`nSet shell = CreateObject(""WScript.Shell"")`r`ncode = shell.Run(""$escaped"", 0, True)`r`nWScript.Quit code`r`n"
  Write-TextFileAtomic -Path $VbsPath -Text $content -Encoding ([Text.Encoding]::Unicode)
}

function Test-WscriptVbscriptAvailable([string]$WscriptExe, [string]$ProbeDir) {
  if (-not [IO.File]::Exists($WscriptExe)) { return $false }
  $probePath = Join-Path $ProbeDir "wsh-probe-$([Guid]::NewGuid().ToString('N')).vbs"
  try {
    $cmdExe = if ($env:ComSpec) { $env:ComSpec } else { Join-Path $env:WINDIR 'System32\cmd.exe' }
    $probeCmd = Build-CommandLine $cmdExe @('/d', '/c', 'exit', '42')
    Write-SilentVbsLauncher -VbsPath $probePath -CommandLine $probeCmd
    $res = Invoke-HiddenProcess -Executable $WscriptExe -ArgList @('//B', '//Nologo', $probePath) -TimeoutMs 5000
    return (-not $res.timedOut -and $res.exitCode -eq 42)
  } catch {
    return $false
  } finally {
    Remove-Item -LiteralPath $probePath -Force -ErrorAction SilentlyContinue
  }
}

function Test-TaskBelongsToCurrentUser($ExistingTask) {
  if ($null -eq $ExistingTask) { return $true }
  try {
    $userId = [string]$ExistingTask.Definition.Principal.UserId
    if ([string]::IsNullOrWhiteSpace($userId)) { return $true }
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $curSid = [string]$identity.User.Value
    $curName = [string]$identity.Name
    $curShort = $env:USERNAME
    if ($userId.Equals($curSid, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ($userId.Equals($curName, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ($curShort -and $userId.Equals($curShort, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ($curShort -and $userId.EndsWith("\$curShort", [StringComparison]::OrdinalIgnoreCase)) { return $true }
    return $false
  } catch {
    return $true
  }
}

function Get-ExistingTaskIntervalMinutes($ExistingTask, [int]$FallbackMinutes) {
  try {
    foreach ($t in @($ExistingTask.Definition.Triggers)) {
      $iv = [string]$t.Repetition.Interval
      if ($iv -match '^PT(\d+)M$') {
        return [Math]::Max(2, [Math]::Min(120, [int]$Matches[1]))
      }
      if ($iv -match '^PT(\d+)H$') {
        return [Math]::Max(2, [Math]::Min(120, ([int]$Matches[1]) * 60))
      }
    }
  } catch { }
  return $FallbackMinutes
}

function Wait-SelfTestReceipt([string]$ReceiptPath, [string]$ExpectedNonce, [bool]$RequireConfig = $false, [int]$TimeoutMs = 6000) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-Path -LiteralPath $ReceiptPath -PathType Leaf) {
      try {
        $raw = [IO.File]::ReadAllText($ReceiptPath, [Text.Encoding]::UTF8)
        if (-not [string]::IsNullOrWhiteSpace($raw)) {
          $parsed = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
          if ($parsed.ok -eq $true -and [string]$parsed.nonce -eq $ExpectedNonce) {
            if (-not $RequireConfig -or $parsed.configLoaded -eq $true) {
              return $true
            }
          }
        }
      } catch { }
    }
    Start-Sleep -Milliseconds 150
  }
  return $false
}

$script:InstallLockHeld = $false
$script:LauncherRollbackFailed = $false

function Invoke-WithInstallLock([string]$LockDir, [scriptblock]$Body) {
  if ($script:InstallLockHeld) { return (& $Body) }
  if (-not (Test-Path -LiteralPath $LockDir -PathType Container)) {
    $null = New-Item -ItemType Directory -Path $LockDir -Force
    Protect-InstallDirAcl $LockDir
  }
  $lockPath = Join-Path $LockDir 'task-install.lock'
  $stream = $null
  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  while ($null -eq $stream) {
    try {
      $stream = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    } catch [IO.IOException] {
      if ([DateTime]::UtcNow -ge $deadline) {
        throw '另一个 AI Workbench 同步安装/修复进程正在操作当前目录，请稍后重试。'
      }
      Start-Sleep -Milliseconds 150
    }
  }
  $script:InstallLockHeld = $true
  try {
    return (& $Body)
  } finally {
    $script:InstallLockHeld = $false
    try { $stream.Dispose() } catch { }
  }
}

function Get-ScheduledTaskOrNull($RootFolder, [string]$Name) {
  try {
    return $RootFolder.GetTask($Name)
  } catch {
    $ex = $_.Exception
    while ($null -ne $ex) {
      if ($ex -is [IO.FileNotFoundException] -or $ex -is [IO.DirectoryNotFoundException]) { return $null }
      if ($ex.HResult -eq -2147024894 -or $ex.HResult -eq -2147024893) { return $null }
      $ex = $ex.InnerException
    }
    throw
  }
}

function Set-TaskSingleAction($TaskDef, [string]$ActionPath, [string]$ActionArgs, [string]$WorkDir, [switch]$ReplaceMatchingOnly) {
  if ($ReplaceMatchingOnly -and $TaskDef.Actions.Count -gt 0) {
    $matched = New-Object System.Collections.Generic.List[object]
    for ($i = 1; $i -le $TaskDef.Actions.Count; $i++) {
      $act = $TaskDef.Actions.Item($i)
      if ($act.Type -eq 0) {
        $sig = "$($act.Path) $($act.Arguments)"
        if ($sig -match '(?i)(sync\.mjs|sync-win\.ps1|sync-silent\.(?:vbs|js)|agy-quota-sync)') {
          $matched.Add($act)
        }
      }
    }
    if ($matched.Count -eq 1) {
      $matched[0].Path = $ActionPath
      $matched[0].Arguments = $ActionArgs
      $matched[0].WorkingDirectory = $WorkDir
      return
    }
    throw "原有任务动作无法唯一识别 Antigravity 同步动作（匹配数=$($matched.Count)），已中止覆盖以保护自定义任务动作。"
  }
  $TaskDef.Actions.Clear()
  $action = $TaskDef.Actions.Create(0)
  $action.Path = $ActionPath
  $action.Arguments = $ActionArgs
  $action.WorkingDirectory = $WorkDir
}

function Get-ExistingScheduleLabel($ExistingTask, [int]$FallbackMinutes) {
  if ($null -eq $ExistingTask) { return "每 $FallbackMinutes 分钟自动运行" }
  try {
    $parts = @()
    foreach ($t in @($ExistingTask.Definition.Triggers)) {
      $iv = [string]$t.Repetition.Interval
      if ($iv) { $parts += $iv }
    }
    if ($parts.Count -gt 0) { return "保留原有计划 ($($parts -join ', '))" }
  } catch { }
  return '保留原有触发计划'
}

function New-SyncTaskDefinition($Service, [string]$ActionPath, [string]$ActionArgs, [string]$WorkDir, [DateTime]$StartTime, [int]$IntervalMins, [bool]$Enabled) {
  $taskDef = $Service.NewTask(0)
  $taskDef.RegistrationInfo.Description = 'AI Workbench Antigravity shared quota periodic sync'
  $taskDef.Principal.LogonType = 3
  $taskDef.Settings.Enabled = $Enabled
  $taskDef.Settings.Hidden = $true
  $taskDef.Settings.DisallowStartIfOnBatteries = $false
  $taskDef.Settings.StopIfGoingOnBatteries = $false
  $taskDef.Settings.StartWhenAvailable = $true
  $taskDef.Settings.MultipleInstances = 2
  $taskDef.Settings.ExecutionTimeLimit = 'PT4M'

  $trigger = $taskDef.Triggers.Create(1)
  $trigger.StartBoundary = $StartTime.ToString('yyyy-MM-ddTHH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
  $trigger.Enabled = $true
  $trigger.Repetition.Interval = "PT${IntervalMins}M"
  $trigger.Repetition.StopAtDurationEnd = $false

  Set-TaskSingleAction -TaskDef $taskDef -ActionPath $ActionPath -ActionArgs $ActionArgs -WorkDir $WorkDir
  return $taskDef
}

function Register-SyncTask(
  [string]$NodeExe,
  [string]$InstallDir,
  [int]$Minutes,
  [switch]$PreserveSchedule,
  [switch]$FailClosed,
  [string]$ProbeSyncScript = '',
  [scriptblock]$BeforeCommit = $null
) {
  return Invoke-WithInstallLock -LockDir $InstallDir -Body {
    Register-SyncTaskLocked -NodeExe $NodeExe -InstallDir $InstallDir -Minutes $Minutes -PreserveSchedule:$PreserveSchedule -FailClosed:$FailClosed -ProbeSyncScript $ProbeSyncScript -BeforeCommit $BeforeCommit
  }
}

function Register-SyncTaskLocked(
  [string]$NodeExe,
  [string]$InstallDir,
  [int]$Minutes,
  [switch]$PreserveSchedule,
  [switch]$FailClosed,
  [string]$ProbeSyncScript = '',
  [scriptblock]$BeforeCommit = $null
) {
  $script:LauncherRollbackFailed = $false
  $installedSelf = Join-Path $InstallDir 'sync-win.ps1'
  $installedSync = Join-Path $InstallDir 'sync.mjs'
  $probeSync = if ($ProbeSyncScript) { $ProbeSyncScript } else { $installedSync }
  $jsLauncher = Join-Path $InstallDir 'sync-silent.js'
  $vbsLauncher = Join-Path $InstallDir 'sync-silent.vbs'

  $service = New-Object -ComObject 'Schedule.Service'
  $service.Connect()
  $rootFolder = $service.GetFolder('\')

  $existingTask = Get-ScheduledTaskOrNull $rootFolder $TaskName
  $backupXml = $null
  if ($null -ne $existingTask) {
    if (-not (Test-TaskBelongsToCurrentUser $existingTask)) {
      throw "计划任务 '$TaskName' 属于其他 Windows 账户，已中止修改以免越权覆盖。"
    }
    $backupXml = [string]$existingTask.Xml
  }

  $targetEnabled = if ($PreserveSchedule -and $null -ne $existingTask) { [bool]$existingTask.Enabled } else { $true }
  $clamped = [Math]::Max(2, [Math]::Min(120, $Minutes))
  if ($PreserveSchedule -and $null -ne $existingTask) {
    $clamped = Get-ExistingTaskIntervalMinutes -ExistingTask $existingTask -FallbackMinutes $clamped
  }
  $startTime = Get-StaggeredStartTime -IntervalMins $clamped -SlotOffsetMins 0

  $conhostExe = Join-Path $env:WINDIR 'System32\conhost.exe'
  $wscriptExe = Join-Path $env:WINDIR 'System32\wscript.exe'
  $psExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'

  $requireConfig = Test-Path -LiteralPath (Get-ConfigPath) -PathType Leaf
  $finalNodeCmd = Build-CommandLine $NodeExe @($installedSync, 'sync', '--quiet')

  $engines = New-Object System.Collections.Generic.List[string]
  if ([IO.File]::Exists($conhostExe)) { $engines.Add('conhost-headless') }
  if ([IO.File]::Exists($wscriptExe)) {
    $engines.Add('wscript-js')
    $engines.Add('wscript-vbs')
  }

  $selectedEngine = $null
  $farFuture = (Get-Date).AddYears(1)

  foreach ($eng in $engines) {
    $candNonce = [Guid]::NewGuid().ToString('N')
    $candOut = Join-Path $InstallDir "self-test-$candNonce.json"
    $candLauncher = if ($eng -eq 'wscript-js') { Join-Path $InstallDir "self-test-$candNonce.js" } elseif ($eng -eq 'wscript-vbs') { Join-Path $InstallDir "self-test-$candNonce.vbs" } else { '' }
    $selfTestTaskName = "$TaskName-SelfTest-$candNonce"
    $createdProbeTask = $false
    $testArgsArr = @($probeSync, 'self-test', $candOut, $candNonce)
    if ($requireConfig) { $testArgsArr += '--require-config' }
    $testNodeCmd = Build-CommandLine $NodeExe $testArgsArr

    try {
      if ($eng -eq 'conhost-headless') {
        $tPath = $conhostExe; $tArgs = "--headless $testNodeCmd"
      } elseif ($eng -eq 'wscript-js') {
        Write-SilentJsLauncher -JsPath $candLauncher -CommandLine $testNodeCmd
        $tPath = $wscriptExe; $tArgs = "//B //Nologo $(Format-Win32Arg $candLauncher)"
      } else {
        Write-SilentVbsLauncher -VbsPath $candLauncher -CommandLine $testNodeCmd
        $tPath = $wscriptExe; $tArgs = "//B //Nologo $(Format-Win32Arg $candLauncher)"
      }
      $probeDef = New-SyncTaskDefinition -Service $service -ActionPath $tPath -ActionArgs $tArgs -WorkDir $InstallDir -StartTime $farFuture -IntervalMins $clamped -Enabled $true
      $probeDef.Settings.MultipleInstances = 0
      # 2 = TASK_CREATE (never collides with or deletes another concurrent run's self-test task)
      $reg = $rootFolder.RegisterTaskDefinition($selfTestTaskName, $probeDef, 2, $null, $null, 3)
      $createdProbeTask = $true
      $null = $reg.Run($null)
      if (Wait-SelfTestReceipt -ReceiptPath $candOut -ExpectedNonce $candNonce -RequireConfig $requireConfig -TimeoutMs 6000) {
        $selectedEngine = $eng
        try { $reg.Stop(0) } catch { }
        break
      }
      try { $reg.Stop(0) } catch { }
    } catch {
      # Try next orthogonal silent engine candidate.
    } finally {
      if ($createdProbeTask) {
        try { $rootFolder.DeleteTask($selfTestTaskName, 0) } catch { }
      }
      Remove-Item -LiteralPath $candOut -Force -ErrorAction SilentlyContinue
      if ($candLauncher) { Remove-Item -LiteralPath $candLauncher -Force -ErrorAction SilentlyContinue }
    }
  }

  if ($null -ne $selectedEngine) {
    $finalPath = ''
    $finalArgs = ''
    if ($selectedEngine -eq 'conhost-headless') {
      $finalPath = $conhostExe
      $finalArgs = "--headless $finalNodeCmd"
    } elseif ($selectedEngine -eq 'wscript-js') {
      $finalPath = $wscriptExe
      $finalArgs = "//B //Nologo $(Format-Win32Arg $jsLauncher)"
    } else {
      $finalPath = $wscriptExe
      $finalArgs = "//B //Nologo $(Format-Win32Arg $vbsLauncher)"
    }

    if ($PreserveSchedule -and $null -ne $existingTask) {
      # Validate and update existing definition BEFORE mutating installed scripts or launchers.
      $finalDef = $existingTask.Definition
      $finalDef.Settings.Hidden = $true
      Set-TaskSingleAction -TaskDef $finalDef -ActionPath $finalPath -ActionArgs $finalArgs -WorkDir $InstallDir -ReplaceMatchingOnly
    } else {
      $finalDef = New-SyncTaskDefinition -Service $service -ActionPath $finalPath -ActionArgs $finalArgs -WorkDir $InstallDir -StartTime $startTime -IntervalMins $clamped -Enabled $targetEnabled
    }

    if ($null -ne $BeforeCommit) { & $BeforeCommit }

    $writtenLauncher = ''
    $hadLauncherBefore = $false
    $backupLauncherBytes = $null
    try {
      if ($selectedEngine -eq 'wscript-js') {
        $writtenLauncher = $jsLauncher
        if ([IO.File]::Exists($jsLauncher)) { $hadLauncherBefore = $true; $backupLauncherBytes = [IO.File]::ReadAllBytes($jsLauncher) }
        Write-SilentJsLauncher -JsPath $jsLauncher -CommandLine $finalNodeCmd
      } elseif ($selectedEngine -eq 'wscript-vbs') {
        $writtenLauncher = $vbsLauncher
        if ([IO.File]::Exists($vbsLauncher)) { $hadLauncherBefore = $true; $backupLauncherBytes = [IO.File]::ReadAllBytes($vbsLauncher) }
        Write-SilentVbsLauncher -VbsPath $vbsLauncher -CommandLine $finalNodeCmd
      }

      # Commit the updated task definition BEFORE deleting obsolete launcher files so failures never break the old task.
      $null = $rootFolder.RegisterTaskDefinition($TaskName, $finalDef, 6, $null, $null, 3)
    } catch {
      $origErr = $_.Exception.Message
      if ($writtenLauncher) {
        try {
          if ($hadLauncherBefore) {
            $tmpLauncher = "$writtenLauncher.$([Guid]::NewGuid().ToString('N')).tmp"
            try {
              [IO.File]::WriteAllBytes($tmpLauncher, $backupLauncherBytes)
              [IO.File]::Replace($tmpLauncher, $writtenLauncher, [System.Management.Automation.Language.NullString]::Value)
            } finally {
              Remove-Item -LiteralPath $tmpLauncher -Force -ErrorAction SilentlyContinue
            }
          } elseif (Test-Path -LiteralPath $writtenLauncher -PathType Leaf) {
            Remove-Item -LiteralPath $writtenLauncher -Force -ErrorAction Stop
          }
        } catch {
          $script:LauncherRollbackFailed = $true
          throw "$origErr（回滚启动器失败：$($_.Exception.Message)）"
        }
      }
      throw
    }

    if ($selectedEngine -eq 'conhost-headless') {
      Remove-Item -LiteralPath $jsLauncher -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $vbsLauncher -Force -ErrorAction SilentlyContinue
    } elseif ($selectedEngine -eq 'wscript-js') {
      Remove-Item -LiteralPath $vbsLauncher -Force -ErrorAction SilentlyContinue
    } else {
      Remove-Item -LiteralPath $jsLauncher -Force -ErrorAction SilentlyContinue
    }
    $schedLabel = if ($PreserveSchedule -and $null -ne $existingTask) { Get-ExistingScheduleLabel -ExistingTask $existingTask -FallbackMinutes $clamped } else { "每 $clamped 分钟自动运行" }
    return @{ ok = $true; engine = $selectedEngine; interval = $clamped; enabled = $targetEnabled; scheduleLabel = $schedLabel }
  }

  if ($FailClosed) {
    if ($backupXml) {
      try { $null = $rootFolder.RegisterTaskXml($TaskName, $backupXml, 6, $null, $null, 3) } catch { }
    }
    throw "计划任务上下文下 3 种无窗启动引擎（conhost-headless / wscript-js / wscript-vbs）均未通过自检，可能被本机安全软件拦截。已保留原任务设置未作修改。"
  }

  $fallbackArgs = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File $(Format-Win32Arg $installedSelf) -Action sync -Quiet"
  if ($PreserveSchedule -and $null -ne $existingTask) {
    $fallbackDef = $existingTask.Definition
    $fallbackDef.Settings.Hidden = $true
    Set-TaskSingleAction -TaskDef $fallbackDef -ActionPath $psExe -ActionArgs $fallbackArgs -WorkDir $InstallDir -ReplaceMatchingOnly
  } else {
    $fallbackDef = New-SyncTaskDefinition -Service $service -ActionPath $psExe -ActionArgs $fallbackArgs -WorkDir $InstallDir -StartTime $startTime -IntervalMins $clamped -Enabled $targetEnabled
  }
  if ($null -ne $BeforeCommit) { & $BeforeCommit }
  $null = $rootFolder.RegisterTaskDefinition($TaskName, $fallbackDef, 6, $null, $null, 3)
  Remove-Item -LiteralPath $jsLauncher -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $vbsLauncher -Force -ErrorAction SilentlyContinue
  return @{ ok = $true; engine = 'powershell-fallback'; interval = $clamped; enabled = $targetEnabled }
}

function Unregister-SyncTask {
  $installDir = Get-InstallDirectory
  Invoke-WithInstallLock -LockDir $installDir -Body {
    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $rootFolder = $service.GetFolder('\')
    $existing = Get-ScheduledTaskOrNull $rootFolder $TaskName
    if ($null -ne $existing) {
      $rootFolder.DeleteTask($TaskName, 0)
    }
    foreach ($dir in @($ScriptDir, $installDir) | Select-Object -Unique) {
      Remove-Item -LiteralPath (Join-Path $dir 'sync-silent.js') -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath (Join-Path $dir 'sync-silent.vbs') -Force -ErrorAction SilentlyContinue
    }
  }
}

function Test-LocalPairingSelfTest([string]$NodeExe, [string]$SyncScriptPath, [string]$WorkDir) {
  $nonce = [Guid]::NewGuid().ToString('N')
  $out = Join-Path $WorkDir "dpapi-check-$nonce.json"
  try {
    $res = Invoke-HiddenProcess -Executable $NodeExe -ArgList @($SyncScriptPath, 'self-test', $out, $nonce) -TimeoutMs 10000
    if ($res.timedOut -or $res.exitCode -ne 0) { return $null }
    if (-not (Test-Path -LiteralPath $out -PathType Leaf)) { return $null }
    $parsed = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($out, [Text.Encoding]::UTF8)) -ErrorAction Stop
    if ($parsed.ok -eq $true -and [string]$parsed.nonce -eq $nonce) { return $parsed }
    return $null
  } catch {
    return $null
  } finally {
    Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue
  }
}

$InstallDir = Get-InstallDirectory
$InstalledSyncScript = Join-Path $InstallDir 'sync.mjs'
$ActiveSyncScript = if (Test-Path -LiteralPath $InstalledSyncScript -PathType Leaf) { $InstalledSyncScript } else { Join-Path $ScriptDir 'sync.mjs' }

if ($Action -eq 'repair-task') {
  $configPath = Get-ConfigPath
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    Write-Output (@{ client = 'antigravity'; status = 'not-configured'; message = '本机未配置 Antigravity 同步' } | ConvertTo-Json -Compress)
    exit 0
  }
}

$node = if ($Action -eq 'uninstall-task') { '' } else {
  try { Find-CompatibleNode } catch {
    if ($Action -eq 'repair-task') {
      Write-Output (@{ client = 'antigravity'; status = 'error'; rolledBack = $true; message = $_.Exception.Message } | ConvertTo-Json -Compress)
      exit 2
    }
    throw
  }
}

switch ($Action) {
  'self-test' {
    if (-not $SelfTestFile -or -not $SelfTestNonce) {
      throw 'self-test 需要 -SelfTestFile 和 -SelfTestNonce 参数。'
    }
    & $node $ActiveSyncScript 'self-test' $SelfTestFile $SelfTestNonce
    exit $LASTEXITCODE
  }
  'setup' {
    if (-not $WorkbenchUrl) {
      $inputUrl = Read-Host '请输入 Workbench 地址（备案前 SSH 隧道直接回车默认 http://127.0.0.1:13100）'
      $WorkbenchUrl = if ($inputUrl.Trim()) { $inputUrl.Trim() } else { 'http://127.0.0.1:13100' }
    }
    $targetOrigin = $WorkbenchUrl.Trim().TrimEnd('/')
    $sourceSync = Join-Path $ScriptDir 'sync.mjs'

    # If already paired to the same Workbench URL by the current Windows user, upgrade in place without re-entering token.
    $configPath = Get-ConfigPath
    $upgradedInPlace = $false
    if (Test-Path -LiteralPath $configPath -PathType Leaf) {
      $check = Test-LocalPairingSelfTest -NodeExe $node -SyncScriptPath $sourceSync -WorkDir $ScriptDir
      if ($null -ne $check -and $check.configLoaded -eq $true -and ([string]$check.workbenchUrl).TrimEnd('/').Equals($targetOrigin, [StringComparison]::OrdinalIgnoreCase)) {
        & $node $sourceSync 'sync'
        if ($LASTEXITCODE -eq 0) {
          Invoke-WithInstallLock -LockDir $InstallDir -Body {
            Install-PackageFiles -SourceDir $ScriptDir -TargetDir $InstallDir
            $ActiveSyncScript = $InstalledSyncScript
            if (-not $SkipTask) {
              $reg = Register-SyncTask -NodeExe $node -InstallDir $InstallDir -Minutes $IntervalMinutes -PreserveSchedule
              if ($reg.engine -eq 'powershell-fallback') {
                Write-Warning "已更新脚本并完成同步，但所有无窗引擎被本机安全策略拦截，已回退 PowerShell（可能闪烁黑框）。"
              } else {
                Write-Host "检测到本机已配对，已自动免密钥原地升级脚本并注册每 $($reg.interval) 分钟无窗后台任务（引擎: $($reg.engine)）。" -ForegroundColor Green
              }
            } else {
              Write-Host '检测到本机已配对，已自动免密钥原地升级脚本并完成同步。' -ForegroundColor Green
            }
          }
          $upgradedInPlace = $true
        } else {
          Write-Warning '检测到已有配对但自动同步失败，将转为重新配对。'
        }
      }
    }
    if ($upgradedInPlace) { return }

    $sec = Read-Host '请粘贴网页端生成的上传密钥 (aiw_sq_...，输入不回显)' -AsSecureString
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try {
      $plainToken = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
      [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
    $setupState = @{ exitCode = 0 }
    Invoke-WithInstallLock -LockDir $InstallDir -Body {
      Install-PackageFiles -SourceDir $ScriptDir -TargetDir $InstallDir
      $ActiveSyncScript = $InstalledSyncScript
      $argsList = @($ActiveSyncScript, 'setup', $WorkbenchUrl)
      if ($DeviceId) { $argsList += @('--device', $DeviceId) }
      $env:AIW_SHARED_QUOTA_TOKEN = $plainToken
      try {
        & $node @argsList
        if ($LASTEXITCODE -ne 0) {
          $setupState.exitCode = $LASTEXITCODE
          return
        }
      } finally {
        Remove-Item Env:AIW_SHARED_QUOTA_TOKEN -ErrorAction SilentlyContinue
        $plainToken = ''
      }
      if (-not $SkipTask) {
        $reg = Register-SyncTask -NodeExe $node -InstallDir $InstallDir -Minutes $IntervalMinutes
        if ($reg.engine -eq 'powershell-fallback') {
          Write-Warning "已注册每 $($reg.interval) 分钟计划任务 '$TaskName'，但所有无窗引擎均未通过本机自检，已回退 PowerShell（可能闪烁黑框）。"
        } else {
          Write-Host "已注册每 $($reg.interval) 分钟无窗后台同步任务 '$TaskName'（引擎: $($reg.engine)，零黑框、不抢焦点）。" -ForegroundColor Green
        }
      }
    }
    if ($setupState.exitCode -ne 0) { exit $setupState.exitCode }
  }
  'sync' {
    $argsList = @($ActiveSyncScript, 'sync')
    if ($Quiet) { $argsList += '--quiet' }
    & $node @argsList
    exit $LASTEXITCODE
  }
  'set-url' {
    if (-not $WorkbenchUrl) {
      $WorkbenchUrl = (Read-Host '请输入新的 Workbench HTTPS 根地址（例如 https://ai.ximulong.cn）').Trim()
    }
    & $node $ActiveSyncScript 'set-url' $WorkbenchUrl
    exit $LASTEXITCODE
  }
  'install-task' {
    Invoke-WithInstallLock -LockDir $InstallDir -Body {
      Install-PackageFiles -SourceDir $ScriptDir -TargetDir $InstallDir
      $reg = Register-SyncTask -NodeExe $node -InstallDir $InstallDir -Minutes $IntervalMinutes
      if ($reg.engine -eq 'powershell-fallback') {
        Write-Warning "已注册计划任务 '$TaskName'（每 $($reg.interval) 分钟），但无窗引擎未通过自检，已回退 PowerShell（可能闪烁黑框）。"
      } else {
        Write-Host "已注册计划任务 '$TaskName'（每 $($reg.interval) 分钟，引擎: $($reg.engine)，零黑框）。" -ForegroundColor Green
      }
    }
  }
  'repair-task' {
    $configPath = Get-ConfigPath
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
      Write-Output (@{ client = 'antigravity'; status = 'not-configured'; message = '本机未配置 Antigravity 同步' } | ConvertTo-Json -Compress)
      exit 0
    }
    $script:RepairFailed = $false
    Invoke-WithInstallLock -LockDir $InstallDir -Body {
      $backupDir = Join-Path $InstallDir ".repair-backup-$([Guid]::NewGuid().ToString('N'))"
      $repairState = @{ backedUp = $false; filesTouched = $false }
      $createdFiles = New-Object System.Collections.Generic.List[string]
      $createdDirs = New-Object System.Collections.Generic.List[string]
      try {
        # Verify DPAPI credential decryption and query Task Scheduler BEFORE touching installed files.
        $preSync = Join-Path $ScriptDir 'sync.mjs'
        $preCheck = Test-LocalPairingSelfTest -NodeExe $node -SyncScriptPath $preSync -WorkDir $ScriptDir
        if ($null -eq $preCheck -or $preCheck.configLoaded -ne $true) {
          throw '无法由当前 Windows 账户解密本机 Antigravity 凭据，请用原配对账户运行或重新配对'
        }
        $service = New-Object -ComObject 'Schedule.Service'
        $service.Connect()
        $existingTask = Get-ScheduledTaskOrNull ($service.GetFolder('\')) $TaskName

        $commitPackageFiles = {
          if (Test-Path -LiteralPath $InstallDir -PathType Container) {
            $null = New-Item -ItemType Directory -Path $backupDir -Force
            foreach ($rel in @('sync-win.ps1', 'sync.mjs', 'LICENSE', 'README.txt')) {
              $orig = Join-Path $InstallDir $rel
              if (Test-Path -LiteralPath $orig -PathType Leaf) {
                Copy-Item -LiteralPath $orig -Destination (Join-Path $backupDir $rel) -Force
                $repairState.backedUp = $true
              }
            }
            $origLib = Join-Path $InstallDir 'lib'
            if (Test-Path -LiteralPath $origLib -PathType Container) {
              Copy-Item -LiteralPath $origLib -Destination (Join-Path $backupDir 'lib') -Recurse -Force
              $repairState.backedUp = $true
            }
          }
          $repairState.filesTouched = $true
          Install-PackageFiles -SourceDir $ScriptDir -TargetDir $InstallDir -CreatedFiles $createdFiles -CreatedDirs $createdDirs
        }

        if ($null -eq $existingTask) {
          & $commitPackageFiles
          Write-Output (@{ client = 'antigravity'; status = 'scripts-updated-no-task'; message = '已更新静默脚本（原无定时任务，保持未启用）' } | ConvertTo-Json -Compress)
          return
        }
        # Probe candidate silent engines against staged $preSync BEFORE overwriting $InstallDir files.
        $reg = Register-SyncTask -NodeExe $node -InstallDir $InstallDir -Minutes $IntervalMinutes -PreserveSchedule -FailClosed -ProbeSyncScript $preSync -BeforeCommit $commitPackageFiles
        Write-Output (@{ client = 'antigravity'; status = 'repaired'; engine = $reg.engine; interval = $reg.interval; enabled = $reg.enabled; scheduleLabel = $reg.scheduleLabel } | ConvertTo-Json -Compress)
      } catch {
        $errMsg = $_.Exception.Message
        $rolledBack = (-not $script:LauncherRollbackFailed)
        if ($repairState.filesTouched) {
          try {
            if ($repairState.backedUp) {
              foreach ($rel in @('sync-win.ps1', 'sync.mjs', 'LICENSE', 'README.txt')) {
                $b = Join-Path $backupDir $rel
                if (Test-Path -LiteralPath $b -PathType Leaf) {
                  Copy-FileAtomic -SourcePath $b -DestPath (Join-Path $InstallDir $rel) -EnsureUtf8Bom ($rel.EndsWith('.ps1'))
                }
              }
              $bLib = Join-Path $backupDir 'lib'
              if (Test-Path -LiteralPath $bLib -PathType Container) {
                Get-ChildItem -LiteralPath $bLib -Filter '*.mjs' -File | ForEach-Object {
                  Copy-FileAtomic -SourcePath $_.FullName -DestPath (Join-Path (Join-Path $InstallDir 'lib') $_.Name) -EnsureUtf8Bom $false
                }
              }
            }
            foreach ($cf in @($createdFiles)) {
              if (Test-Path -LiteralPath $cf -PathType Leaf) {
                Remove-Item -LiteralPath $cf -Force -ErrorAction Stop
              }
            }
            foreach ($cd in @($createdDirs)) {
              if ((Test-Path -LiteralPath $cd -PathType Container) -and @(Get-ChildItem -LiteralPath $cd -Force).Count -eq 0) {
                Remove-Item -LiteralPath $cd -Force -ErrorAction Stop
              }
            }
          } catch {
            $rolledBack = $false
            $errMsg = "$errMsg（回滚旧脚本失败：$($_.Exception.Message)）"
          }
        }
        Write-Output (@{ client = 'antigravity'; status = 'error'; rolledBack = $rolledBack; message = $errMsg } | ConvertTo-Json -Compress)
        $script:RepairFailed = $true
      } finally {
        if (Test-Path -LiteralPath $backupDir -PathType Container) {
          Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
        }
      }
    }
    if ($script:RepairFailed) { exit 2 }
    exit 0
  }
  'uninstall-task' {
    Unregister-SyncTask
    Write-Host "已移除 Windows 计划任务 '$TaskName'。"
  }
  'status' {
    & $node $ActiveSyncScript 'status'
    $taskState = $null
    $taskAction = ''
    try {
      $service = New-Object -ComObject 'Schedule.Service'
      $service.Connect()
      $t = $service.GetFolder('\').GetTask($TaskName)
      if ($t) {
        $taskState = if ($t.Enabled) { '已启用' } else { '已禁用' }
        $act = @($t.Definition.Actions)[0]
        if ($act) { $taskAction = "$($act.Path) $($act.Arguments)" }
      }
    } catch { }
    if ($taskState) {
      Write-Host "计划任务状态   : 已注册 ($taskState)"
      if ($taskAction) { Write-Host "启动命令       : $taskAction" }
    } else {
      Write-Host '计划任务状态   : 未注册'
    }
  }
}
