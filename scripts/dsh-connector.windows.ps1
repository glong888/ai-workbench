[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'sync', 'status', 'install-task', 'repair-task', 'self-test', 'uninstall-task')]
    [string] $Action = 'setup',

    [Parameter(Position = 1)]
    [ValidateSet('mock', 'local')]
    [string] $Mode = 'local',

    [Parameter(Position = 2)]
    [string] $WorkbenchUrl,

    [string] $DshHome,

    [string[]] $AllowProviders,

    [int] $IntervalMinutes = 5,

    [string] $SelfTestFile = '',

    [string] $SelfTestNonce = '',

    [switch] $Quiet,

    [switch] $SkipTask,

    [switch] $DryRun
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor ([Net.SecurityProtocolType]12288)
    } catch { }
} catch { }
try {
    if (-not [Console]::IsOutputRedirected) {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    }
} catch { }

$script:ReportPath = '/api/dsh-connector/snapshots'
$script:TokenPattern = '^aiw_dsh_[A-Za-z0-9_-]{43}$'
$script:WindowDays = 31
$script:DefaultAllowedProviders = @('deepseek-official')

function Get-Property($Object, [string] $Name) {
    if ($null -eq $Object) { return $null }
    if ($Object -is [System.Collections.IDictionary]) {
        if ($Object.Contains($Name)) { return ,$Object[$Name] }
        return $null
    }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -ne $property) { return ,$property.Value }
    return $null
}

function Get-InstallDirectory {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { throw 'Windows LOCALAPPDATA 环境变量不可用。' }
    return Join-Path $env:LOCALAPPDATA 'AI Workbench\DeepSeek Harness Usage'
}

function Get-SettingsPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "$SelectedMode.json"
}

function Get-StateScopeKey([string] $Origin, [string] $ResolvedHome, [string] $PairId = '') {
    $normOrigin = ([string]$Origin).Trim().ToLowerInvariant()
    $normHome = ([string]$ResolvedHome).Trim().ToLowerInvariant()
    $normPair = ([string]$PairId).Trim()
    if (-not $normOrigin -and -not $normHome -and -not $normPair) { return 'default' }
    return (Get-Sha256Hex "$normOrigin|$normHome|$normPair").Substring(0, 16)
}

function Get-WatermarkPath([string] $SelectedMode, [string] $ScopeKey = '') {
    if ($ScopeKey) {
        return Join-Path (Get-InstallDirectory) "$SelectedMode-state-$ScopeKey.json"
    }
    return Join-Path (Get-InstallDirectory) "$SelectedMode-state.json"
}

function Get-SyncMetaPath([string] $SelectedMode, [string] $ScopeKey = '') {
    if ($ScopeKey) {
        return Join-Path (Get-InstallDirectory) "sync-meta-$SelectedMode-$ScopeKey.json"
    }
    return Join-Path (Get-InstallDirectory) "sync-meta-$SelectedMode.json"
}

function Get-SyncLockPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "sync-$SelectedMode.lock"
}

function Get-SilentLauncherPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "sync-$SelectedMode.vbs"
}

function Get-SilentJsLauncherPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "sync-$SelectedMode.js"
}

function Get-LastErrorPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "last-error-$SelectedMode.txt"
}

function Format-Win32Arg([string] $Arg) {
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

function Build-CommandLine([string] $Executable, [string[]] $ArgList) {
    $parts = [System.Collections.Generic.List[string]]::new()
    $parts.Add((Format-Win32Arg $Executable))
    foreach ($a in @($ArgList)) { $parts.Add((Format-Win32Arg ([string]$a))) }
    return ($parts.ToArray() -join ' ')
}

function Escape-JScriptString([string] $Text) {
    if ($null -eq $Text) { return '' }
    return $Text.Replace('\', '\\').Replace('"', '\"').Replace("'", "\'").Replace("`r", '\r').Replace("`n", '\n')
}

function Write-SilentJsLauncher([string] $JsPath, [string] $CommandLine) {
    $escaped = Escape-JScriptString $CommandLine
    $content = "var shell = new ActiveXObject(""WScript.Shell"");`r`nvar code = shell.Run(""$escaped"", 0, true);`r`nWScript.Quit(code);`r`n"
    $temporary = "$JsPath.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($temporary, $content, [Text.Encoding]::Unicode)
        if ([IO.File]::Exists($JsPath)) {
            [IO.File]::Replace($temporary, $JsPath, [System.Management.Automation.Language.NullString]::Value)
        } else { [IO.File]::Move($temporary, $JsPath) }
    } finally { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
}

function Write-QuietErrorLog([string] $SelectedMode, [string] $Message) {
    try {
        $dir = Get-InstallDirectory
        if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return }
        $safe = ([string]$Message) -replace 'aiw_dsh_[A-Za-z0-9_-]+', '[REDACTED]' -replace 'Bearer\s+\S+', 'Bearer [REDACTED]' -replace '[\r\n]+', ' '
        if ($safe.Length -gt 240) { $safe = $safe.Substring(0, 240) }
        $line = "$([DateTimeOffset]::Now.ToString('yyyy-MM-ddTHH:mm:ssK', [Globalization.CultureInfo]::InvariantCulture)) $safe"
        Write-ConnectorFile (Get-LastErrorPath $SelectedMode) ($line + "`r`n") $false
    } catch { }
}

function Clear-QuietErrorLog([string] $SelectedMode) {
    try { Remove-Item -LiteralPath (Get-LastErrorPath $SelectedMode) -Force -ErrorAction SilentlyContinue } catch { }
}

function Get-Sha256Hex([string] $Text) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
        $hash = $sha.ComputeHash($bytes)
        return [BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()
    } finally {
        $sha.Dispose()
    }
}

function Get-StaggeredStartTime([int] $IntervalMins, [int] $SlotOffsetMins) {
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

function Write-SilentVbsLauncher([string] $VbsPath, [string] $CommandLine) {
    $escaped = $CommandLine.Replace('"', '""')
    $content = "Option Explicit`r`nDim shell, code`r`nSet shell = CreateObject(""WScript.Shell"")`r`ncode = shell.Run(""$escaped"", 0, True)`r`nWScript.Quit code`r`n"
    $temporary = "$VbsPath.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($temporary, $content, [Text.Encoding]::Unicode)
        if ([IO.File]::Exists($VbsPath)) {
            [IO.File]::Replace($temporary, $VbsPath, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($temporary, $VbsPath)
        }
    } finally {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
}

function Test-WscriptVbscriptAvailable([string] $WscriptExe, [string] $ProbeDir) {
    if (-not [IO.File]::Exists($WscriptExe)) { return $false }
    $probePath = Join-Path $ProbeDir "wsh-probe-$([Guid]::NewGuid().ToString('N')).vbs"
    try {
        $cmdExe = if ($env:ComSpec) { $env:ComSpec } else { [IO.Path]::Combine($env:WINDIR, 'System32\cmd.exe') }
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
        } finally { $proc.Dispose() }
    } catch {
        return $false
    } finally {
        Remove-Item -LiteralPath $probePath -Force -ErrorAction SilentlyContinue
    }
}

function Enter-SyncLock([string] $SelectedMode, [bool] $WaitForLock) {
    $dir = Get-InstallDirectory
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return $null }
    $lockPath = Get-SyncLockPath $SelectedMode
    $deadline = if ($WaitForLock) { [DateTime]::UtcNow.AddSeconds(5) } else { [DateTime]::UtcNow }
    while ($true) {
        try {
            return [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch {
            if ([DateTime]::UtcNow -ge $deadline) { return $false }
            Start-Sleep -Milliseconds 150
        }
    }
}

function Try-ParseUtcIso($Value) {
    if ($null -eq $Value) { return $null }
    if ($Value -is [DateTimeOffset]) { return $Value.ToUniversalTime() }
    if ($Value -is [DateTime]) {
        $dt = [DateTime]$Value
        if ($dt.Kind -eq [DateTimeKind]::Local) { return [DateTimeOffset]::new($dt.ToUniversalTime(), [TimeSpan]::Zero) }
        return [DateTimeOffset]::new([DateTime]::SpecifyKind($dt, [DateTimeKind]::Utc), [TimeSpan]::Zero)
    }
    if (-not ($Value -is [string]) -or [string]::IsNullOrWhiteSpace($Value)) { return $null }
    $parsed = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) {
        return $parsed.ToUniversalTime()
    }
    return $null
}

function Read-SyncMeta([string] $SelectedMode, [string] $ScopeKey = '') {
    $path = Get-SyncMetaPath $SelectedMode $ScopeKey
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    try { return ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)) -ErrorAction Stop }
    catch { return $null }
}

function Write-SyncMeta([string] $SelectedMode, [string] $ScopeKey, $MetaObj) {
    try {
        $dir = Get-InstallDirectory
        if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return }
        Write-ConnectorFile (Get-SyncMetaPath $SelectedMode $ScopeKey) (ConvertTo-Json -InputObject $MetaObj -Compress -Depth 6) $false
    } catch { }
}

function Get-DshPayloadFingerprint($Summary, $Rows) {
    $sb = [Text.StringBuilder]::new()
    $ct = Get-Property $Summary 'estimatedCostTodayCny'
    $cw = Get-Property $Summary 'estimatedCostWindowCny'
    $ctStr = if ($null -ne $ct) { ([double]$ct).ToString('0.######', [Globalization.CultureInfo]::InvariantCulture) } else { '' }
    $cwStr = if ($null -ne $cw) { ([double]$cw).ToString('0.######', [Globalization.CultureInfo]::InvariantCulture) } else { '' }
    $rawAllowed = Get-Property $Summary 'allowedProviders'
    $allowedStr = if ($null -ne $rawAllowed) { (@($rawAllowed) | Sort-Object) -join ',' } else { '' }
    $rawIgnored = Get-Property $Summary 'ignoredProviders'
    $ignoredParts = @()
    if ($null -ne $rawIgnored) {
        foreach ($ig in (@($rawIgnored) | Sort-Object { [string](Get-Property $_ 'provider') })) {
            if ($null -eq $ig) { continue }
            $ignoredParts += "$([string](Get-Property $ig 'provider')):$(Get-LongProp $ig 'sessions')"
        }
    }
    $ignoredStr = $ignoredParts -join ','
    $null = $sb.Append("s=$(Get-LongProp $Summary 'windowDays')|$(Get-LongProp $Summary 'sessionsScanned')|$(Get-LongProp $Summary 'sessionsIncluded')|$(Get-LongProp $Summary 'sessionsIgnored')|$ctStr|$cwStr|$allowedStr|$ignoredStr`n")
    $rowList = if ($null -ne $Rows) { @($Rows) } else { @() }
    $sorted = @($rowList | Sort-Object { [string](Get-Property $_ 'date') }, { [string](Get-Property $_ 'provider') }, { [string](Get-Property $_ 'model') })
    foreach ($r in $sorted) {
        if ($null -eq $r) { continue }
        $rc = Get-Property $r 'estimatedCostCny'
        $rcStr = if ($null -ne $rc) { ([double]$rc).ToString('0.######', [Globalization.CultureInfo]::InvariantCulture) } else { '' }
        $null = $sb.Append([string](Get-Property $r 'date')).Append('|')
        $null = $sb.Append([string](Get-Property $r 'provider')).Append('|')
        $null = $sb.Append([string](Get-Property $r 'model')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'requests')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'uncachedInputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'cachedInputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'cacheWriteTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'outputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'totalTokens')).Append('|')
        $null = $sb.Append($rcStr).Append("`n")
    }
    return Get-Sha256Hex ($sb.ToString())
}

function Get-TaskName([string] $SelectedMode) {
    if ($SelectedMode -eq 'local') { return 'AIWorkbenchDshUsageSync' }
    return "AIWorkbenchDshUsageSync-$SelectedMode"
}

function Get-DeviceInfo {
    $rawHost = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { [Environment]::MachineName }
    $clean = ([string]$rawHost).ToLowerInvariant() -replace '[^a-z0-9._-]+', '-'
    $clean = $clean.Trim('-')
    if (-not $clean) { $clean = 'host' }
    $id = "dsh-$clean"
    if ($id.Length -gt 63) { $id = $id.Substring(0, 63) }
    $hostLabel = ([string]$rawHost).Trim()
    if (-not $hostLabel) { $hostLabel = 'windows-pc' }
    if ($hostLabel.Length -gt 80) { $hostLabel = $hostLabel.Substring(0, 80) }
    $plat = "win32-$([Environment]::OSVersion.Version.ToString())"
    if ($plat.Length -gt 40) { $plat = $plat.Substring(0, 40) }
    return @{
        deviceId = $id
        hostname = $hostLabel
        platform = $plat
    }
}

function Get-WorkbenchOrigin([string] $Value) {
    if ([string]::IsNullOrWhiteSpace($Value)) { throw '请提供爱之家站点地址（例如 https://ai.ximulong.cn）。' }
    $uri = $null
    if (-not [Uri]::TryCreate($Value.Trim(), [UriKind]::Absolute, [ref]$uri)) {
        throw '爱之家站点地址格式无效。'
    }
    $isHttps = $uri.Scheme -eq 'https'
    $isLocalHttp = $uri.Scheme -eq 'http' -and ($uri.Host -in @('localhost', '127.0.0.1', '::1', '[::1]'))
    if ((-not $isHttps -and -not $isLocalHttp) -or $uri.UserInfo -or $uri.AbsolutePath -ne '/' -or $uri.Query -or $uri.Fragment) {
        throw '请输入 HTTPS 根地址，或本机测试/SSH 隧道地址（如 http://127.0.0.1:13100）。'
    }
    return $uri.GetLeftPart([UriPartial]::Authority)
}

function Test-WorkbenchConnection([string] $Origin) {
    $healthUri = "$Origin/api/health"
    try {
        $null = Invoke-RestMethod -UseBasicParsing -Method Get -Uri $healthUri -TimeoutSec 10 -MaximumRedirection 0 -ErrorAction Stop
    } catch {
        throw "无法连接爱之家站点（$Origin）。请检查网络、站点地址或 SSH 隧道是否开启。"
    }
}

function Resolve-DshHome([string] $ExplicitPath) {
    $candidate = $null
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        $candidate = $ExplicitPath.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:DSH_HOME)) {
        $candidate = $env:DSH_HOME.Trim()
    } else {
        $candidate = Join-Path $HOME '.dsh'
    }
    if (-not (Test-Path -LiteralPath $candidate -PathType Container)) {
        throw "找不到 DeepSeek Harness 数据目录：$candidate（如安装了自定义目录，请加 -DshHome 参数或设置 DSH_HOME 环境变量）。"
    }
    return (Resolve-Path -LiteralPath $candidate).Path
}

function Get-NormalizedAllowedProviders($RawList) {
    $list = [System.Collections.Generic.List[string]]::new()
    $seen = @{}
    if ($null -ne $RawList) {
        foreach ($entry in @($RawList)) {
            if ($null -eq $entry) { continue }
            foreach ($part in ([string]$entry -split ',')) {
                $clean = ($part.Trim().ToLowerInvariant() -replace '[\p{Cc}\p{Cf}]', '')
                if ($clean.Length -gt 64) { $clean = $clean.Substring(0, 64) }
                if ($clean -and -not $seen.ContainsKey($clean)) {
                    $seen[$clean] = $true
                    $null = $list.Add($clean)
                }
            }
        }
    }
    if ($list.Count -eq 0) {
        foreach ($def in $script:DefaultAllowedProviders) {
            $null = $list.Add($def)
        }
    }
    if ($list.Count -gt 20) {
        throw "白名单渠道数量（$($list.Count)）超过服务端上限（最多 20 个），请精简 -AllowProviders 后重试。"
    }
    return ,([string[]]$list.ToArray())
}

function Get-LongProp($Object, [string] $Name) {
    $val = Get-Property $Object $Name
    if ($null -eq $val) { return 0L }
    $str = ([string]$val).Trim()
    if (-not $str) { return 0L }
    $parsedLong = 0L
    if ([long]::TryParse($str, [Globalization.NumberStyles]::Integer, [Globalization.CultureInfo]::InvariantCulture, [ref]$parsedLong)) {
        if ($parsedLong -gt 0L) { return $parsedLong }
        return 0L
    }
    $dbl = 0.0
    if ([double]::TryParse($str, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$dbl) -and -not [double]::IsNaN($dbl) -and -not [double]::IsInfinity($dbl) -and $dbl -gt 0 -and $dbl -le [double][long]::MaxValue) {
        return [long][Math]::Truncate($dbl)
    }
    return 0L
}

function Get-DoubleProp($Object, [string] $Name) {
    $val = Get-Property $Object $Name
    if ($null -eq $val) { return $null }
    $dbl = 0.0
    if ([double]::TryParse([string]$val, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$dbl) -and -not [double]::IsNaN($dbl) -and -not [double]::IsInfinity($dbl) -and $dbl -ge 0) {
        return $dbl
    }
    return $null
}

function Get-CleanLabel($RawValue, [string] $Fallback, [int] $MaxLength) {
    if ($null -eq $RawValue) { return $Fallback }
    $clean = ([string]$RawValue).Trim() -replace '[\p{Cc}\p{Cf}]', ''
    if ([string]::IsNullOrWhiteSpace($clean)) { return $Fallback }
    if ($clean.Length -gt $MaxLength) { return $clean.Substring(0, $MaxLength) }
    return $clean
}

function Get-BeijingDateFromUtc([DateTimeOffset] $Utc) {
    return $Utc.AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
}

function Get-UtcFromEpochMs([long] $EpochMs) {
    $epoch = [DateTimeOffset]::new(1970, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
    return $epoch.AddMilliseconds([double]$EpochMs)
}

function Test-DeepSeekPeakHourBeijing([DateTimeOffset] $Utc) {
    $bj = $Utc.AddHours(8)
    $dow = [int]$bj.DayOfWeek
    if ($dow -eq 0 -or $dow -eq 6) { return $false }
    $hour = $bj.Hour
    return (($hour -ge 9 -and $hour -lt 12) -or ($hour -ge 14 -and $hour -lt 18))
}

function Get-DeepSeekOfficialCostCny([string] $Provider, [string] $Model, [long] $Uncached, [long] $CacheRead, [long] $Output, [DateTimeOffset] $Utc) {
    if ($Provider.ToLowerInvariant() -ne 'deepseek-official') { return $null }
    $m = $Model.Trim().ToLowerInvariant()
    $uncachedRate = 0.0
    $cacheRate = 0.0
    $outputRate = 0.0
    $peakMult = 1.0
    if ($m -match '^deepseek-(?:v4(?:\.\d+)?-)?flash(?:[-_.\w]*)?$') {
        $uncachedRate = 1.0
        $cacheRate = 0.02
        $outputRate = 4.0
        $peakMult = 2.0
    } elseif ($m -match '^deepseek-(?:v4(?:\.\d+)?-)?pro(?:[-_.\w]*)?$') {
        $uncachedRate = 4.5
        $cacheRate = 0.15
        $outputRate = 13.5
        $peakMult = 2.0
    } elseif ($m -match '^deepseek-(?:chat|reasoner)(?:[-_.\w]*)?$') {
        $uncachedRate = 2.0
        $cacheRate = 0.2
        $outputRate = 3.0
        $peakMult = 1.0
    } else {
        return $null
    }
    $mult = if ($peakMult -gt 1.0 -and (Test-DeepSeekPeakHourBeijing $Utc)) { $peakMult } else { 1.0 }
    $cost = (([double][Math]::Max(0L, $Uncached) * $uncachedRate) + ([double][Math]::Max(0L, $CacheRead) * $cacheRate) + ([double][Math]::Max(0L, $Output) * $outputRate)) * $mult / 1000000.0
    return [Math]::Round($cost, 6)
}

function Read-WatermarkState([string] $SelectedMode, [string] $ScopeKey = '', [bool] $AllowLegacyFallback = $false) {
    $empty = @{
        version = 2
        sessions = @{}
        daily = @{}
    }
    $path = Get-WatermarkPath $SelectedMode $ScopeKey
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        if ($AllowLegacyFallback -and $ScopeKey) {
            $legacyPath = Get-WatermarkPath $SelectedMode ''
            if (Test-Path -LiteralPath $legacyPath -PathType Leaf) { $path = $legacyPath }
            else { return $empty }
        } else {
            return $empty
        }
    }
    try {
        $raw = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)) -ErrorAction Stop
        $sessions = @{}
        $rawSessions = Get-Property $raw 'sessions'
        if ($null -ne $rawSessions) {
            foreach ($prop in $rawSessions.PSObject.Properties) {
                $val = $prop.Value
                $rawTicks = Get-Property $val 'fileMtimeTicks'
                $ticksStr = if ($rawTicks -is [string] -and $rawTicks -match '^\d+$') { $rawTicks } else { '' }
                $sessions[$prop.Name] = @{
                    steps = Get-LongProp $val 'steps'
                    uncachedInputTokens = Get-LongProp $val 'uncachedInputTokens'
                    cachedInputTokens = Get-LongProp $val 'cachedInputTokens'
                    cacheWriteTokens = Get-LongProp $val 'cacheWriteTokens'
                    outputTokens = Get-LongProp $val 'outputTokens'
                    provider = (Get-CleanLabel (Get-Property $val 'provider') 'unknown' 64).ToLowerInvariant()
                    model = Get-CleanLabel (Get-Property $val 'model') 'unknown' 80
                    lastSeenAt = [string](Get-Property $val 'lastSeenAt')
                    fileMtimeTicks = $ticksStr
                    fileLength = Get-LongProp $val 'fileLength'
                }
            }
        }
        $daily = @{}
        $rawDaily = Get-Property $raw 'daily'
        if ($null -ne $rawDaily) {
            foreach ($prop in $rawDaily.PSObject.Properties) {
                $val = $prop.Value
                $dDate = [string](Get-Property $val 'date')
                if ($dDate -notmatch '^\d{4}-\d{2}-\d{2}$') { continue }
                $dProv = (Get-CleanLabel (Get-Property $val 'provider') 'deepseek-official' 64).ToLowerInvariant()
                $dModel = Get-CleanLabel (Get-Property $val 'model') 'unknown' 80
                $daily["$dDate`t$dProv`t$dModel"] = @{
                    date = $dDate
                    provider = $dProv
                    model = $dModel
                    requests = Get-LongProp $val 'requests'
                    uncachedInputTokens = Get-LongProp $val 'uncachedInputTokens'
                    cachedInputTokens = Get-LongProp $val 'cachedInputTokens'
                    cacheWriteTokens = Get-LongProp $val 'cacheWriteTokens'
                    outputTokens = Get-LongProp $val 'outputTokens'
                    totalTokens = Get-LongProp $val 'totalTokens'
                    estimatedCostCny = Get-DoubleProp $val 'estimatedCostCny'
                }
            }
        }
        return @{
            version = 2
            sessions = $sessions
            daily = $daily
        }
    } catch {
        return $empty
    }
}

function Add-DailyDelta($DailyMap, [string] $Date, [string] $Provider, [string] $Model, [long] $Requests, [long] $Uncached, [long] $CacheRead, [long] $CacheWrite, [long] $Output, $CostCny) {
    $total = $Uncached + $CacheRead + $CacheWrite + $Output
    if ($Requests -le 0L -and $total -le 0L) { return }
    $key = "$Date`t$Provider`t$Model"
    if (-not $DailyMap.ContainsKey($key)) {
        $DailyMap[$key] = @{
            date = $Date
            provider = $Provider
            model = $Model
            requests = 0L
            uncachedInputTokens = 0L
            cachedInputTokens = 0L
            cacheWriteTokens = 0L
            outputTokens = 0L
            totalTokens = 0L
            estimatedCostCny = $null
        }
    }
    $entry = $DailyMap[$key]
    $entry.requests = [long]$entry.requests + $Requests
    $entry.uncachedInputTokens = [long]$entry.uncachedInputTokens + $Uncached
    $entry.cachedInputTokens = [long]$entry.cachedInputTokens + $CacheRead
    $entry.cacheWriteTokens = [long]$entry.cacheWriteTokens + $CacheWrite
    $entry.outputTokens = [long]$entry.outputTokens + $Output
    $entry.totalTokens = [long]$entry.totalTokens + $total
    if ($null -ne $CostCny) {
        $prevCost = if ($null -ne $entry.estimatedCostCny) { [double]$entry.estimatedCostCny } else { 0.0 }
        $entry.estimatedCostCny = [Math]::Round($prevCost + [double]$CostCny, 6)
    }
}

function Get-DshUsageScan([string] $ResolvedHome, [string] $SelectedMode, [string[]] $AllowedProviders, [int] $WindowDays, [string] $ScopeKey = '', [bool] $FreshBaseline = $false, [bool] $AllowLegacyFallback = $false) {
    $nowUtc = [DateTimeOffset]::UtcNow
    $nowIso = $nowUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
    $today = Get-BeijingDateFromUtc $nowUtc
    $minDate = $nowUtc.AddHours(8).AddDays(-($WindowDays - 1)).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)

    $allowed = Get-NormalizedAllowedProviders $AllowedProviders
    $allowedSet = @{}
    foreach ($p in $allowed) { $allowedSet[$p] = $true }

    $prevState = if ($FreshBaseline) { @{ version = 2; sessions = @{}; daily = @{} } } else { Read-WatermarkState $SelectedMode $ScopeKey $AllowLegacyFallback }
    $nextSessions = @{}
    foreach ($k in $prevState.sessions.Keys) {
        $nextSessions[$k] = $prevState.sessions[$k]
    }
    $dailyMap = @{}
    $watermarkChanged = $false
    foreach ($k in $prevState.daily.Keys) {
        $row = $prevState.daily[$k]
        if ($row.date -lt $minDate -or $row.date -gt $today) {
            $watermarkChanged = $true
            continue
        }
        # Retain all in-window providers locally so tightening and re-widening the allowlist never clobbers earlier daily totals.
        $dailyMap[$k] = @{
            date = $row.date
            provider = $row.provider
            model = $row.model
            requests = [long]$row.requests
            uncachedInputTokens = [long]$row.uncachedInputTokens
            cachedInputTokens = [long]$row.cachedInputTokens
            cacheWriteTokens = [long]$row.cacheWriteTokens
            outputTokens = [long]$row.outputTokens
            totalTokens = [long]$row.totalTokens
            estimatedCostCny = $row.estimatedCostCny
        }
    }

    $sessionsDir = Join-Path $ResolvedHome 'storages\session_projcache\sessions'
    $files = @()
    if (Test-Path -LiteralPath $sessionsDir -PathType Container) {
        $files = @(Get-ChildItem -LiteralPath $sessionsDir -Filter '*.json' -File -ErrorAction SilentlyContinue)
    }

    $sessionsScanned = 0
    $sessionsIncluded = 0
    $sessionsIgnored = 0
    $ignoredCounts = @{}

    foreach ($file in $files) {
        $sessionId = [IO.Path]::GetFileNameWithoutExtension($file.Name)
        $mtimeTicksStr = [string]$file.LastWriteTimeUtc.Ticks
        $fileLen = [long]$file.Length
        $prevExisting = if ($nextSessions.ContainsKey($sessionId)) { $nextSessions[$sessionId] } else { $null }
        if ($null -ne $prevExisting -and $prevExisting.fileMtimeTicks -and $prevExisting.fileMtimeTicks -eq $mtimeTicksStr -and [long]$prevExisting.fileLength -eq $fileLen) {
            $sessionsScanned++
            if (-not $allowedSet.ContainsKey($prevExisting.provider)) {
                $sessionsIgnored++
                $prevCnt = if ($ignoredCounts.ContainsKey($prevExisting.provider)) { [int]$ignoredCounts[$prevExisting.provider] } else { 0 }
                $ignoredCounts[$prevExisting.provider] = $prevCnt + 1
            } else {
                $sessionsIncluded++
            }
            continue
        }

        $parsed = $null
        try {
            $parsed = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($file.FullName, [Text.Encoding]::UTF8)) -ErrorAction Stop
        } catch {
            continue
        }

        $sessionsScanned++
        $record = Get-Property $parsed 'record'
        $rowsNode = Get-Property $record 'rows'
        $identityNode = Get-Property $record 'identity'
        if ($null -eq $rowsNode) { continue }

        $tokenUsageNode = Get-Property (Get-Property $rowsNode 'tokenUsage') 'val'
        $totalsNode = Get-Property $tokenUsageNode 'totals'
        $statsNode = Get-Property (Get-Property $rowsNode 'sessionStats') 'val'
        $modelSelNode = Get-Property (Get-Property $rowsNode 'modelSelection') 'val'
        $lastUsedNode = Get-Property $modelSelNode 'lastUsed'
        $metaNode = Get-Property (Get-Property $rowsNode 'sessionListMetadata') 'val'

        $steps = Get-LongProp $statsNode 'steps'
        $uncached = Get-LongProp $totalsNode 'uncachedInputTokens'
        $cacheRead = Get-LongProp $totalsNode 'cacheReadTokens'
        $cacheWrite = Get-LongProp $totalsNode 'cacheWriteTokens'
        $output = Get-LongProp $totalsNode 'outputTokens'
        $total = $uncached + $cacheRead + $cacheWrite + $output

        if ($steps -le 0L -and $total -le 0L) { continue }

        $provider = (Get-CleanLabel (Get-Property $lastUsedNode 'provider') 'unknown' 64).ToLowerInvariant()
        $model = Get-CleanLabel (Get-Property $lastUsedNode 'model') 'unknown' 80
        $watermarkChanged = $true

        $watermark = @{
            steps = $steps
            uncachedInputTokens = $uncached
            cachedInputTokens = $cacheRead
            cacheWriteTokens = $cacheWrite
            outputTokens = $output
            provider = $provider
            model = $model
            lastSeenAt = $nowIso
            fileMtimeTicks = $mtimeTicksStr
            fileLength = $fileLen
        }

        if (-not $allowedSet.ContainsKey($provider)) {
            $sessionsIgnored++
            $prevCnt = if ($ignoredCounts.ContainsKey($provider)) { [int]$ignoredCounts[$provider] } else { 0 }
            $ignoredCounts[$provider] = $prevCnt + 1
            $nextSessions[$sessionId] = $watermark
            continue
        }

        $sessionsIncluded++
        $prev = if ($nextSessions.ContainsKey($sessionId)) { $nextSessions[$sessionId] } else { $null }

        $lastPromptMs = Get-LongProp $metaNode 'lastPromptAt'
        if ($null -eq $prev) {
            $createdAtMs = Get-LongProp $identityNode 'createdAt'
            $eventUtc = if ($lastPromptMs -gt 0L) {
                Get-UtcFromEpochMs $lastPromptMs
            } elseif ($createdAtMs -gt 0L) {
                Get-UtcFromEpochMs $createdAtMs
            } else {
                [DateTimeOffset]$file.LastWriteTimeUtc
            }
            $sessionDate = Get-BeijingDateFromUtc $eventUtc
            if ($sessionDate -ge $minDate -and $sessionDate -le $today) {
                $costCny = Get-DeepSeekOfficialCostCny $provider $model $uncached $cacheRead $output $eventUtc
                Add-DailyDelta $dailyMap $sessionDate $provider $model $steps $uncached $cacheRead $cacheWrite $output $costCny
            }
            $nextSessions[$sessionId] = $watermark
            continue
        }

        $dSteps = [Math]::Max(0L, $steps - [long]$prev.steps)
        $dUncached = [Math]::Max(0L, $uncached - [long]$prev.uncachedInputTokens)
        $dCacheRead = [Math]::Max(0L, $cacheRead - [long]$prev.cachedInputTokens)
        $dCacheWrite = [Math]::Max(0L, $cacheWrite - [long]$prev.cacheWriteTokens)
        $dOutput = [Math]::Max(0L, $output - [long]$prev.outputTokens)

        if ($dSteps -gt 0L -or $dUncached -gt 0L -or $dCacheRead -gt 0L -or $dCacheWrite -gt 0L -or $dOutput -gt 0L) {
            $deltaUtc = $nowUtc
            if ($lastPromptMs -gt 0L) {
                $promptUtc = Get-UtcFromEpochMs $lastPromptMs
                $prevSeenUtc = Try-ParseUtcIso $prev.lastSeenAt
                $promptDate = Get-BeijingDateFromUtc $promptUtc
                if ($promptUtc -le $nowUtc.AddMinutes(5) -and $promptDate -ge $minDate -and $promptDate -le $today -and ($null -eq $prevSeenUtc -or $promptUtc -ge $prevSeenUtc.AddMinutes(-5))) {
                    $deltaUtc = $promptUtc
                }
            }
            $deltaDate = Get-BeijingDateFromUtc $deltaUtc
            $costCny = Get-DeepSeekOfficialCostCny $provider $model $dUncached $dCacheRead $dOutput $deltaUtc
            Add-DailyDelta $dailyMap $deltaDate $provider $model $dSteps $dUncached $dCacheRead $dCacheWrite $dOutput $costCny
        }

        $nextSessions[$sessionId] = $watermark
    }

    $rows = [System.Collections.ArrayList]::new()
    $nextDaily = @{}
    $costToday = 0.0
    $hasCostToday = $false
    $costWindow = 0.0
    $hasCostWindow = $false
    $firstDate = $null

    if ($dailyMap.Count -gt 0) {
        foreach ($k in @($dailyMap.Keys | Sort-Object)) {
            $row = $dailyMap[$k]
            if ($row.date -lt $minDate -or $row.date -gt $today) { continue }
            if ([long]$row.requests -le 0L -and [long]$row.totalTokens -le 0L) { continue }
            $nextDaily[$k] = $row
            if (-not $allowedSet.ContainsKey($row.provider)) { continue }
            $null = $rows.Add($row)
        }
    }

    $emittedRows = $rows.ToArray()
    foreach ($row in $emittedRows) {
        if ($null -eq $firstDate -or $row.date -lt $firstDate) { $firstDate = $row.date }
        if ($null -ne $row.estimatedCostCny) {
            $costWindow += [double]$row.estimatedCostCny
            $hasCostWindow = $true
            if ($row.date -eq $today) {
                $costToday += [double]$row.estimatedCostCny
                $hasCostToday = $true
            }
        }
    }

    $ignoredList = [System.Collections.ArrayList]::new()
    if ($ignoredCounts.Count -gt 0) {
        $sortedIgnored = @($ignoredCounts.GetEnumerator() | Sort-Object @{ Expression = 'Value'; Descending = $true }, @{ Expression = 'Key'; Descending = $false } | Select-Object -First 20)
        foreach ($item in $sortedIgnored) {
            $null = $ignoredList.Add(@{
                provider = [string]$item.Key
                sessions = [int]$item.Value
            })
        }
    }

    return @{
        rows = @($emittedRows)
        summary = @{
            windowDays = $WindowDays
            sessionsScanned = $sessionsScanned
            sessionsIncluded = $sessionsIncluded
            sessionsIgnored = $sessionsIgnored
            allowedProviders = @($allowed)
            ignoredProviders = @($ignoredList.ToArray())
            estimatedCostTodayCny = if ($hasCostToday) { [Math]::Round($costToday, 6) } else { $null }
            estimatedCostWindowCny = if ($hasCostWindow) { [Math]::Round($costWindow, 6) } else { $null }
        }
        nextState = @{
            version = 2
            sessions = $nextSessions
            daily = $nextDaily
        }
        watermarkChanged = $watermarkChanged
        firstDate = $firstDate
    }
}

function Get-MockScan {
    $today = Get-BeijingDateFromUtc ([DateTimeOffset]::UtcNow)
    return @{
        rows = @(@{
            date = $today
            provider = 'deepseek-official'
            model = 'deepseek-flash'
            requests = 24L
            uncachedInputTokens = 120000L
            cachedInputTokens = 8500000L
            cacheWriteTokens = 0L
            outputTokens = 45000L
            totalTokens = 8665000L
            estimatedCostCny = 0.47
        })
        summary = @{
            windowDays = $script:WindowDays
            sessionsScanned = 3
            sessionsIncluded = 2
            sessionsIgnored = 1
            allowedProviders = @('deepseek-official')
            ignoredProviders = @(@{ provider = 'custom-relay'; sessions = 1 })
            estimatedCostTodayCny = 0.47
            estimatedCostWindowCny = 0.47
        }
        nextState = $null
        firstDate = $today
    }
}

function Write-ConnectorFile([string] $Path, [string] $Text, [bool] $Bom) {
    $temporary = "$Path.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($temporary, $Text, [Text.UTF8Encoding]::new($Bom))
        if ([IO.File]::Exists($Path)) {
            [IO.File]::Replace($temporary, $Path, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($temporary, $Path)
        }
    } finally {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
}

function Protect-FileAcl([string] $Path) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $Path '/inheritance:r' '/grant:r' "*${identity}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '无法将本机配对目录权限限制为仅当前 Windows 用户。' }
}

function Get-Configuration([string] $SelectedMode) {
    $path = Get-SettingsPath $SelectedMode
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw '找不到本机配对配置，请先运行 setup 完成配对。'
    }
    try { $config = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)) -ErrorAction Stop }
    catch { throw '本机配对配置损坏，请重新运行 setup 配对。' }
    if ((Get-Property $config 'tokenProtected') -notmatch '^.+$') { throw '本机上传密钥缺失，请重新运行 setup 配对。' }
    return $config
}

function Import-WindowsPowerShellSecurityModule {
    if ($PSVersionTable.ContainsKey('PSEdition') -and $PSVersionTable.PSEdition -ne 'Desktop') { return }
    $securityDir = Join-Path (Join-Path $PSHOME 'Modules') 'Microsoft.PowerShell.Security'
    $expectedBase = [IO.Path]::GetFullPath($securityDir).TrimEnd('\')
    $loaded = @(Get-Module -Name 'Microsoft.PowerShell.Security')
    if ($loaded.Count -gt 0 -and $loaded[0].ModuleBase -and [IO.Path]::GetFullPath([string]$loaded[0].ModuleBase).TrimEnd('\').Equals($expectedBase, [StringComparison]::OrdinalIgnoreCase)) { return }

    # An inherited module path can point Windows PowerShell at another edition's security module.
    $securityManifest = Join-Path $securityDir 'Microsoft.PowerShell.Security.psd1'
    Import-Module -Name $securityManifest -Global -ErrorAction Stop
}

function Get-PlainToken($Config) {
    Import-WindowsPowerShellSecurityModule
    try { $secure = ConvertTo-SecureString ([string]$Config.tokenProtected) -ErrorAction Stop }
    catch { throw '无法解锁本机上传密钥，请使用最初配置此电脑的 Windows 账号运行。' }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
    if ($token -notmatch $script:TokenPattern) { throw '本机上传密钥格式错误，请在爱之家重新生成。' }
    return $token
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
    } catch { return $true }
}

function Get-ExistingTaskIntervalMinutes($ExistingTask, [int] $FallbackMinutes) {
    try {
        foreach ($t in @($ExistingTask.Definition.Triggers)) {
            $iv = [string]$t.Repetition.Interval
            if ($iv -match '^PT(\d+)M$') { return [Math]::Max(5, [Math]::Min(120, [int]$Matches[1])) }
            if ($iv -match '^PT(\d+)H$') { return [Math]::Max(5, [Math]::Min(120, ([int]$Matches[1]) * 60)) }
        }
    } catch { }
    return $FallbackMinutes
}

function Wait-SelfTestReceipt([string] $ReceiptPath, [string] $ExpectedNonce, [int] $TimeoutMs = 6000) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $ReceiptPath -PathType Leaf) {
            try {
                $raw = [IO.File]::ReadAllText($ReceiptPath, [Text.Encoding]::UTF8)
                if (-not [string]::IsNullOrWhiteSpace($raw)) {
                    $parsed = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
                    if ($parsed.ok -eq $true -and [string]$parsed.nonce -eq $ExpectedNonce) { return $true }
                }
            } catch { }
        }
        Start-Sleep -Milliseconds 150
    }
    return $false
}

$script:InstallLockHeld = $false
$script:LauncherRollbackFailed = $false

function Invoke-WithInstallLock([string] $LockDir, [scriptblock] $Body) {
    if ($script:InstallLockHeld) { return (& $Body) }
    if (-not (Test-Path -LiteralPath $LockDir -PathType Container)) {
        $null = New-Item -ItemType Directory -Path $LockDir -Force
        Protect-FileAcl $LockDir
    }
    $lockPath = Join-Path $LockDir 'task-install.lock'
    $stream = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ($null -eq $stream) {
        try {
            $stream = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch [IO.IOException] {
            if ([DateTime]::UtcNow -ge $deadline) { throw '另一个 DeepSeek Harness 同步安装/修复进程正在运行，请稍后重试。' }
            Start-Sleep -Milliseconds 150
        }
    }
    $script:InstallLockHeld = $true
    try { return (& $Body) } finally {
        $script:InstallLockHeld = $false
        try { $stream.Dispose() } catch { }
    }
}

function Get-ScheduledTaskOrNull($RootFolder, [string] $Name) {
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

function Set-DshTaskSingleAction($TaskDef, [string] $ActionPath, [string] $ActionArgs, [string] $WorkDir, [switch] $ReplaceMatchingOnly) {
    if ($ReplaceMatchingOnly -and $TaskDef.Actions.Count -gt 0) {
        $matched = [System.Collections.Generic.List[object]]::new()
        for ($i = 1; $i -le $TaskDef.Actions.Count; $i++) {
            $act = $TaskDef.Actions.Item($i)
            if ($act.Type -eq 0 -and ("$($act.Path) $($act.Arguments)" -match '(?i)(ai-workbench-dsh-sync\.ps1|sync-(?:local|mock)\.(?:vbs|js))')) {
                $matched.Add($act)
            }
        }
        if ($matched.Count -eq 1) {
            $matched[0].Path = $ActionPath
            $matched[0].Arguments = $ActionArgs
            $matched[0].WorkingDirectory = $WorkDir
            return
        }
        throw "原有任务动作无法唯一识别 DeepSeek Harness 同步动作（匹配数=$($matched.Count)），已中止覆盖以保护自定义任务动作。"
    }
    $TaskDef.Actions.Clear()
    $action = $TaskDef.Actions.Create(0)
    $action.Path = $ActionPath
    $action.Arguments = $ActionArgs
    $action.WorkingDirectory = $WorkDir
}

function Get-ExistingScheduleLabel($ExistingTask, [int] $FallbackMinutes) {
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

function New-DshTaskDefinition($Service, [string] $ActionPath, [string] $ActionArgs, [string] $WorkDir, [DateTime] $StartTime, [int] $IntervalMins, [bool] $Enabled) {
    $taskDef = $Service.NewTask(0)
    $taskDef.RegistrationInfo.Description = 'AI Workbench DeepSeek Harness local usage periodic sync'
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

    Set-DshTaskSingleAction $taskDef $ActionPath $ActionArgs $WorkDir
    return $taskDef
}

function Register-DshSyncTask(
    [string] $SelectedMode,
    [string] $InstalledScript,
    [int] $Minutes,
    [switch] $PreserveSchedule,
    [switch] $FailClosed,
    [switch] $SilentOutput,
    [string] $ProbeScript = '',
    [scriptblock] $BeforeCommit = $null
) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return $false }
    $lockDir = [IO.Path]::GetDirectoryName($InstalledScript)
    return Invoke-WithInstallLock $lockDir {
        Register-DshSyncTaskLocked $SelectedMode $InstalledScript $Minutes -PreserveSchedule:$PreserveSchedule -FailClosed:$FailClosed -SilentOutput:$SilentOutput -ProbeScript $ProbeScript -BeforeCommit $BeforeCommit
    }
}

function Register-DshSyncTaskLocked(
    [string] $SelectedMode,
    [string] $InstalledScript,
    [int] $Minutes,
    [switch] $PreserveSchedule,
    [switch] $FailClosed,
    [switch] $SilentOutput,
    [string] $ProbeScript = '',
    [scriptblock] $BeforeCommit = $null
) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return $false }
    $script:LauncherRollbackFailed = $false
    $taskName = Get-TaskName $SelectedMode
    $psExe = [IO.Path]::Combine($env:WINDIR, 'System32\WindowsPowerShell\v1.0\powershell.exe')
    if (-not [IO.File]::Exists($psExe)) {
        $psExe = [IO.Path]::Combine($PSHOME, 'powershell.exe')
    }
    $probeTarget = if ($ProbeScript) { $ProbeScript } else { $InstalledScript }
    try { Unblock-File -LiteralPath $probeTarget -ErrorAction SilentlyContinue } catch { }
    try { Unblock-File -LiteralPath $InstalledScript -ErrorAction SilentlyContinue } catch { }
    $workDir = [IO.Path]::GetDirectoryName($InstalledScript)

    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $rootFolder = $service.GetFolder('\')
    $existingTask = Get-ScheduledTaskOrNull $rootFolder $taskName
    if ($null -ne $existingTask -and -not (Test-TaskBelongsToCurrentUser $existingTask)) {
        throw "计划任务 '$taskName' 属于其他 Windows 账户，已中止修改。"
    }

    $targetEnabled = if ($PreserveSchedule -and $null -ne $existingTask) { [bool]$existingTask.Enabled } else { $true }
    $clamped = [Math]::Max(5, [Math]::Min(120, $Minutes))
    if ($PreserveSchedule -and $null -ne $existingTask) {
        $clamped = Get-ExistingTaskIntervalMinutes $existingTask $clamped
    }
    $startTime = Get-StaggeredStartTime $clamped 3

    $conhostExe = [IO.Path]::Combine($env:WINDIR, 'System32\conhost.exe')
    $wscriptExe = [IO.Path]::Combine($env:WINDIR, 'System32\wscript.exe')
    $jsPath = Get-SilentJsLauncherPath $SelectedMode
    $vbsPath = Get-SilentLauncherPath $SelectedMode

    $finalPsArgs = @('-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'RemoteSigned', '-File', $InstalledScript, '-Action', 'sync', '-Mode', $SelectedMode, '-Quiet')
    $finalPsCmd = Build-CommandLine $psExe $finalPsArgs
    $finalPsArgStr = (@($finalPsArgs | ForEach-Object { Format-Win32Arg ([string]$_) }) -join ' ')

    $engines = [System.Collections.Generic.List[string]]::new()
    if ([IO.File]::Exists($conhostExe)) { $engines.Add('conhost-headless') }
    if ([IO.File]::Exists($wscriptExe)) {
        $engines.Add('wscript-js')
        $engines.Add('wscript-vbs')
    }

    $selectedEngine = $null
    $farFuture = (Get-Date).AddYears(1)
    foreach ($eng in $engines) {
        $candNonce = [Guid]::NewGuid().ToString('N')
        $candOut = Join-Path $workDir "self-test-$candNonce.json"
        $candLauncher = if ($eng -eq 'wscript-js') { Join-Path $workDir "self-test-$candNonce.js" } elseif ($eng -eq 'wscript-vbs') { Join-Path $workDir "self-test-$candNonce.vbs" } else { '' }
        $selfTestTaskName = "$taskName-SelfTest-$candNonce"
        $createdProbeTask = $false
        $testPsCmd = Build-CommandLine $psExe @('-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'RemoteSigned', '-File', $probeTarget, '-Action', 'self-test', '-Mode', $SelectedMode, '-SelfTestFile', $candOut, '-SelfTestNonce', $candNonce)
        try {
            if ($eng -eq 'conhost-headless') {
                $tPath = $conhostExe; $tArgs = "--headless $testPsCmd"
            } elseif ($eng -eq 'wscript-js') {
                Write-SilentJsLauncher $candLauncher $testPsCmd
                $tPath = $wscriptExe; $tArgs = "//B //Nologo $(Format-Win32Arg $candLauncher)"
            } else {
                Write-SilentVbsLauncher $candLauncher $testPsCmd
                $tPath = $wscriptExe; $tArgs = "//B //Nologo $(Format-Win32Arg $candLauncher)"
            }
            $probeDef = New-DshTaskDefinition $service $tPath $tArgs $workDir $farFuture $clamped $true
            $probeDef.Settings.MultipleInstances = 0
            # 2 = TASK_CREATE (per-candidate isolated name avoids late-receipt / concurrent interference)
            $reg = $rootFolder.RegisterTaskDefinition($selfTestTaskName, $probeDef, 2, $null, $null, 3)
            $createdProbeTask = $true
            $null = $reg.Run($null)
            if (Wait-SelfTestReceipt $candOut $candNonce 6000) {
                $selectedEngine = $eng
                try { $reg.Stop(0) } catch { }
                break
            }
            try { $reg.Stop(0) } catch { }
        } catch { } finally {
            if ($createdProbeTask) { try { $rootFolder.DeleteTask($selfTestTaskName, 0) } catch { } }
            Remove-Item -LiteralPath $candOut -Force -ErrorAction SilentlyContinue
            if ($candLauncher) { Remove-Item -LiteralPath $candLauncher -Force -ErrorAction SilentlyContinue }
        }
    }

    if ($null -ne $selectedEngine) {
        $finalPath = ''
        $finalArgs = ''
        if ($selectedEngine -eq 'conhost-headless') {
            $finalPath = $conhostExe; $finalArgs = "--headless $finalPsCmd"
        } elseif ($selectedEngine -eq 'wscript-js') {
            $finalPath = $wscriptExe; $finalArgs = "//B //Nologo $(Format-Win32Arg $jsPath)"
        } else {
            $finalPath = $wscriptExe; $finalArgs = "//B //Nologo $(Format-Win32Arg $vbsPath)"
        }

        if ($PreserveSchedule -and $null -ne $existingTask) {
            # Validate and update existing definition BEFORE mutating installed script or launchers.
            $finalDef = $existingTask.Definition
            $finalDef.Settings.Hidden = $true
            Set-DshTaskSingleAction $finalDef $finalPath $finalArgs $workDir -ReplaceMatchingOnly
        } else {
            $finalDef = New-DshTaskDefinition $service $finalPath $finalArgs $workDir $startTime $clamped $targetEnabled
        }

        if ($null -ne $BeforeCommit) { & $BeforeCommit }
        try { Unblock-File -LiteralPath $InstalledScript -ErrorAction SilentlyContinue } catch { }

        $writtenLauncher = ''
        $hadLauncherBefore = $false
        $backupLauncherBytes = $null
        try {
            if ($selectedEngine -eq 'wscript-js') {
                $writtenLauncher = $jsPath
                if ([IO.File]::Exists($jsPath)) { $hadLauncherBefore = $true; $backupLauncherBytes = [IO.File]::ReadAllBytes($jsPath) }
                Write-SilentJsLauncher $jsPath $finalPsCmd
            } elseif ($selectedEngine -eq 'wscript-vbs') {
                $writtenLauncher = $vbsPath
                if ([IO.File]::Exists($vbsPath)) { $hadLauncherBefore = $true; $backupLauncherBytes = [IO.File]::ReadAllBytes($vbsPath) }
                Write-SilentVbsLauncher $vbsPath $finalPsCmd
            }

            # Commit updated task definition BEFORE deleting obsolete launchers so failure never breaks old task.
            $null = $rootFolder.RegisterTaskDefinition($taskName, $finalDef, 6, $null, $null, 3)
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
            Remove-Item -LiteralPath $jsPath -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $vbsPath -Force -ErrorAction SilentlyContinue
        } elseif ($selectedEngine -eq 'wscript-js') {
            Remove-Item -LiteralPath $vbsPath -Force -ErrorAction SilentlyContinue
        } else {
            Remove-Item -LiteralPath $jsPath -Force -ErrorAction SilentlyContinue
        }
        $schedLabel = if ($PreserveSchedule -and $null -ne $existingTask) { Get-ExistingScheduleLabel $existingTask $clamped } else { "每 $clamped 分钟自动运行" }
        if (-not $SilentOutput) {
            Write-Host "已注册 Windows 计划任务 '$taskName'（$schedLabel，通过 $selectedEngine 无窗增量同步 DeepSeek Harness 用量，零黑框）。" -ForegroundColor Green
        }
        if ($FailClosed) { return @{ ok = $true; engine = $selectedEngine; interval = $clamped; enabled = $targetEnabled; scheduleLabel = $schedLabel } }
        return $true
    }

    if ($FailClosed) {
        throw "计划任务上下文下 3 种无窗引擎（conhost-headless / wscript-js / wscript-vbs）均未通过自检，可能被安全软件拦截，已保留原任务未作改动。"
    }

    if ($PreserveSchedule -and $null -ne $existingTask) {
        $fallbackDef = $existingTask.Definition
        $fallbackDef.Settings.Hidden = $true
        Set-DshTaskSingleAction $fallbackDef $psExe $finalPsArgStr $workDir -ReplaceMatchingOnly
    } else {
        $fallbackDef = New-DshTaskDefinition $service $psExe $finalPsArgStr $workDir $startTime $clamped $targetEnabled
    }
    if ($null -ne $BeforeCommit) { & $BeforeCommit }
    $null = $rootFolder.RegisterTaskDefinition($taskName, $fallbackDef, 6, $null, $null, 3)
    Remove-Item -LiteralPath $jsPath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $vbsPath -Force -ErrorAction SilentlyContinue
    if (-not $SilentOutput) {
        Write-Warning "已注册计划任务 '$taskName'（每 $clamped 分钟），但 3 种无窗启动引擎均未通过本机自检，已回退 PowerShell（可能闪烁黑框，请检查安全软件拦截策略）。"
    }
    return $true
}

function Unregister-DshSyncTask([string] $SelectedMode) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
    $taskName = Get-TaskName $SelectedMode
    $installDir = Get-InstallDirectory
    Invoke-WithInstallLock $installDir {
        $service = New-Object -ComObject 'Schedule.Service'
        $service.Connect()
        $rootFolder = $service.GetFolder('\')
        $existing = Get-ScheduledTaskOrNull $rootFolder $taskName
        if ($null -ne $existing) {
            $rootFolder.DeleteTask($taskName, 0)
            Write-Host "已移除 Windows 计划任务 '$taskName'。"
        }
        Remove-Item -LiteralPath (Get-SilentLauncherPath $SelectedMode) -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath (Get-SilentJsLauncherPath $SelectedMode) -Force -ErrorAction SilentlyContinue
        Clear-QuietErrorLog $SelectedMode
    }
}

function Persist-WatermarkState([string] $SelectedMode, [string] $ScopeKey, $NextState) {
    if ($null -eq $NextState) { return }
    $installDirectory = Get-InstallDirectory
    if (-not (Test-Path -LiteralPath $installDirectory -PathType Container)) {
        $null = New-Item -ItemType Directory -Path $installDirectory -Force
        Protect-FileAcl $installDirectory
    }
    Write-ConnectorFile (Get-WatermarkPath $SelectedMode $ScopeKey) (ConvertTo-Json -InputObject $NextState -Compress -Depth 8) $false
}

function Resolve-ConfigScopeKey($Config) {
    $explicitScope = [string](Get-Property $Config 'stateScope')
    if (-not [string]::IsNullOrWhiteSpace($explicitScope)) { return $explicitScope.Trim() }
    $origin = [string](Get-Property $Config 'origin')
    $homeVal = [string](Get-Property $Config 'dshHome')
    $pairId = [string](Get-Property $Config 'pairId')
    return Get-StateScopeKey $origin $homeVal $pairId
}

function Send-Snapshot([string] $SelectedMode, $Config, [string] $Token, $PreScanned = $null, [bool] $Background = $false, [bool] $AllowLegacyFallback = $false, [bool] $CallerHoldsLock = $false) {
    $scopeKey = if ($SelectedMode -eq 'local') { Resolve-ConfigScopeKey $Config } else { 'mock' }
    $lockHandle = $null
    if ($SelectedMode -eq 'local' -and -not $CallerHoldsLock) {
        $lockHandle = Enter-SyncLock $SelectedMode (-not $Background)
        if ($lockHandle -is [bool] -and $lockHandle -eq $false) {
            if ($Background) {
                return @{
                    status = 'skipped-locked'
                    rows = 0
                    sampledAt = ([DateTimeOffset]::UtcNow).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                }
            }
            throw '另一个 DeepSeek Harness 同步进程正在运行，请稍后重试。'
        }
    }
    try {
        $now = [DateTimeOffset]::UtcNow
        $device = Get-DeviceInfo
        $scan = $PreScanned
        if ($null -eq $scan) {
            if ($SelectedMode -eq 'mock') {
                $scan = Get-MockScan
            } else {
                $homeDir = Resolve-DshHome ([string](Get-Property $Config 'dshHome'))
                $allowed = Get-NormalizedAllowedProviders (Get-Property $Config 'allowedProviders')
                $scan = Get-DshUsageScan $homeDir $SelectedMode $allowed $script:WindowDays $scopeKey $false $AllowLegacyFallback
            }
        }

        $payloadHash = ''
        if ($SelectedMode -eq 'local') {
            $payloadHash = Get-DshPayloadFingerprint $scan.summary $scan.rows
            if ($Background -and $null -eq $PreScanned) {
                $prevMeta = Read-SyncMeta $SelectedMode $scopeKey
                if ($null -ne $prevMeta) {
                    $lastHash = [string](Get-Property $prevMeta 'lastPayloadHash')
                    $lastUploaded = Try-ParseUtcIso (Get-Property $prevMeta 'lastUploadedUtc')
                    if ($payloadHash -eq $lastHash -and $null -ne $lastUploaded -and ($now - $lastUploaded).TotalMinutes -lt 30.0) {
                        if ($scan.watermarkChanged -and $null -ne $scan.nextState) {
                            Persist-WatermarkState $SelectedMode $scopeKey $scan.nextState
                        }
                        return @{
                            status = 'skipped-unchanged'
                            rows = $scan.rows.Count
                            sessionsScanned = $scan.summary.sessionsScanned
                            sessionsIncluded = $scan.summary.sessionsIncluded
                            sessionsIgnored = $scan.summary.sessionsIgnored
                            sampledAt = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                        }
                    }
                }
            }
        }

        $uri = (Get-WorkbenchOrigin ([string]$Config.origin)) + $script:ReportPath
        $headers = @{ Authorization = "Bearer $Token" }
        $allRows = @($scan.rows)
        $batchSize = 400
        $batchCount = if ($allRows.Count -gt 0) { [int][Math]::Ceiling($allRows.Count / [double]$batchSize) } else { 1 }
        $allStored = $true
        $lastReceiptStatus = 'stored'
        $lastSampledIso = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)

        try {
            for ($bi = 0; $bi -lt $batchCount; $bi++) {
                $batchSampledIso = $now.AddMilliseconds($bi).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                $batchRows = @()
                if ($allRows.Count -gt 0) {
                    $startIdx = $bi * $batchSize
                    $endIdx = [Math]::Min($allRows.Count - 1, $startIdx + $batchSize - 1)
                    $batchRows = @($allRows[$startIdx..$endIdx])
                }
                $payloadObj = @{
                    version = 1
                    mode = $SelectedMode
                    eventId = [Guid]::NewGuid().ToString()
                    sampledAt = $batchSampledIso
                    deviceId = $device.deviceId
                    device = @{
                        hostname = $device.hostname
                        platform = $device.platform
                        appVersion = $null
                    }
                    summary = $scan.summary
                }
                if ($batchRows.Count -gt 0) {
                    $payloadObj.usage = $batchRows
                }
                $body = ConvertTo-Json -InputObject $payloadObj -Compress -Depth 12
                $bodyBytes = [Text.Encoding]::UTF8.GetBytes($body)
                $receipt = Invoke-RestMethod -UseBasicParsing -Method Post -Uri $uri -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bodyBytes -TimeoutSec 15 -MaximumRedirection 0 -ErrorAction Stop
                $receiptStatus = Get-Property $receipt 'status'
                if ($receiptStatus -notin @('stored', 'ignored')) { throw '爱之家返回了无法识别的收件状态。' }
                $lastReceiptStatus = $receiptStatus
                $lastSampledIso = $batchSampledIso
                if ($receiptStatus -ne 'stored') { $allStored = $false }
            }

            if ($SelectedMode -eq 'local' -and $allStored) {
                if ($null -ne $scan.nextState) {
                    Persist-WatermarkState $SelectedMode $scopeKey $scan.nextState
                }
                Write-SyncMeta $SelectedMode $scopeKey ([ordered]@{
                    version = 1
                    lastPayloadHash = $payloadHash
                    lastUploadedUtc = $lastSampledIso
                })
            }
            return @{
                status = if ($allStored) { 'stored' } else { 'ignored' }
                rows = $allRows.Count
                batches = $batchCount
                sessionsScanned = $scan.summary.sessionsScanned
                sessionsIncluded = $scan.summary.sessionsIncluded
                sessionsIgnored = $scan.summary.sessionsIgnored
                sampledAt = $lastSampledIso
            }
        } catch {
            $status = 0
            try { $status = [int]$_.Exception.Response.StatusCode } catch { }
            if ($status -eq 401) { throw '爱之家拒绝了上传密钥。请检查密钥是否已撤销或重新生成。' }
            if ($status -eq 400) { throw '爱之家拒绝了快照。请检查电脑系统时间、渠道白名单上限与同步模式。' }
            if ($status -eq 404) { throw '找不到 DeepSeek Harness 上报接口。请确认站点已启用 AIW_DSH_CONNECTOR_ENABLED=true。' }
            if ($status -eq 429) { throw '上报过于频繁，请稍后再试。' }
            if ($status -ge 300 -and $status -lt 400) { throw '上传请求被重定向，请确认使用 HTTPS 根地址。' }
            throw '无法上传 DeepSeek Harness 用量快照。请检查网络、站点地址或上传密钥后重试。'
        }
    } finally {
        if ($lockHandle -is [IDisposable]) { $lockHandle.Dispose() }
    }
}

function Invoke-Sync([string] $SelectedMode, [bool] $Background = $false, $OverrideConfig = $null, [bool] $CallerHoldsLock = $false) {
    if ($DryRun) {
        $scan = if ($SelectedMode -eq 'mock') { Get-MockScan } else {
            $cfgHome = $null
            $cfgAllowed = $null
            $cfgScope = ''
            $allowLegacy = $false
            try {
                $cfg = if ($null -ne $OverrideConfig) { $OverrideConfig } else { Get-Configuration $SelectedMode }
                $cfgHome = [string](Get-Property $cfg 'dshHome')
                $cfgAllowed = Get-Property $cfg 'allowedProviders'
                $cfgScope = Resolve-ConfigScopeKey $cfg
                $allowLegacy = [string]::IsNullOrWhiteSpace([string](Get-Property $cfg 'pairId'))
            } catch { }
            $targetHome = if ($DshHome) { $DshHome } else { $cfgHome }
            $targetAllowed = if ($AllowProviders -and $AllowProviders.Count -gt 0) { $AllowProviders } else { $cfgAllowed }
            $resolved = Resolve-DshHome $targetHome
            Get-DshUsageScan $resolved $SelectedMode (Get-NormalizedAllowedProviders $targetAllowed) $script:WindowDays $cfgScope $false $allowLegacy
        }
        return @{
            dryRun = $true
            summary = $scan.summary
            rows = $scan.rows.Count
            usage = $scan.rows
        }
    }
    $lockHandle = $null
    if ($SelectedMode -eq 'local' -and -not $CallerHoldsLock) {
        $lockHandle = Enter-SyncLock $SelectedMode (-not $Background)
        if ($lockHandle -is [bool] -and $lockHandle -eq $false) {
            if ($Background) {
                return @{
                    status = 'skipped-locked'
                    rows = 0
                    sampledAt = ([DateTimeOffset]::UtcNow).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                }
            }
            throw '另一个 DeepSeek Harness 同步进程正在运行，请稍后重试。'
        }
    }
    try {
        $config = if ($null -ne $OverrideConfig) { $OverrideConfig } else { Get-Configuration $SelectedMode }
        $allowLegacyFallback = [string]::IsNullOrWhiteSpace([string](Get-Property $config 'pairId'))
        $token = Get-PlainToken $config
        try { return Send-Snapshot $SelectedMode $config $token $null $Background $allowLegacyFallback $true }
        finally { $token = $null }
    } finally {
        if ($lockHandle -is [IDisposable]) { $lockHandle.Dispose() }
    }
}

function Setup-Connector([string] $SelectedMode, [string] $SiteUrl) {
    $origin = Get-WorkbenchOrigin $SiteUrl
    Test-WorkbenchConnection $origin
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-dsh-sync.ps1'

    # Already paired for the same origin: hold mode lock across config read, upload validation, and config write.
    $existingPath = Get-SettingsPath $SelectedMode
    if (Test-Path -LiteralPath $existingPath -PathType Leaf) {
        $upgradeLock = Enter-SyncLock $SelectedMode $true
        $upgradeLockAcquired = ($upgradeLock -is [IDisposable])
        try {
            $existingOrigin = $null
            $existingConfig = $null
            try {
                $existingConfig = Get-Configuration $SelectedMode
                $existingOrigin = [string](Get-Property $existingConfig 'origin')
            } catch { }
            if ($existingOrigin -eq $origin) {
                try {
                    $candidateConfig = $existingConfig
                    $configModified = $false
                    if (($AllowProviders -and $AllowProviders.Count -gt 0) -or $DshHome) {
                        $nextHome = if ($DshHome) { Resolve-DshHome $DshHome } else { [string](Get-Property $existingConfig 'dshHome') }
                        [string[]] $nextAllowed = if ($AllowProviders -and $AllowProviders.Count -gt 0) { Get-NormalizedAllowedProviders $AllowProviders } else { Get-NormalizedAllowedProviders (Get-Property $existingConfig 'allowedProviders') }
                        $prevPairId = [string](Get-Property $existingConfig 'pairId')
                        $nextScope = if ($nextHome -eq [string](Get-Property $existingConfig 'dshHome') -and -not [string]::IsNullOrWhiteSpace([string](Get-Property $existingConfig 'stateScope'))) {
                            [string](Get-Property $existingConfig 'stateScope')
                        } else {
                            Get-StateScopeKey $origin $nextHome $prevPairId
                        }
                        $candidateConfig = [pscustomobject]@{
                            version = 1
                            mode = $SelectedMode
                            origin = $origin
                            tokenProtected = [string](Get-Property $existingConfig 'tokenProtected')
                            dshHome = $nextHome
                            allowedProviders = $nextAllowed
                            pairId = $prevPairId
                            stateScope = $nextScope
                        }
                        $configModified = $true
                    }
                    $receipt = Invoke-Sync $SelectedMode $false $candidateConfig $upgradeLockAcquired
                    if ($receipt.status -ne 'stored') {
                        throw "服务端未接收本次同步快照（status=$($receipt.status)）。"
                    }
                    $upgradeState = @{ taskRegistered = $false }
                    Invoke-WithInstallLock $installDirectory {
                        if ($configModified) {
                            Write-ConnectorFile $existingPath (ConvertTo-Json -InputObject $candidateConfig -Compress -Depth 6) $false
                        }
                        if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                            Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
                        }
                        if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
                            try {
                                $upgradeState.taskRegistered = Register-DshSyncTask $SelectedMode $installedScript $IntervalMinutes -PreserveSchedule
                            } catch {
                                Write-Warning "自动注册 Windows 计划任务失败（不影响本次同步）：$($_.Exception.Message)"
                            }
                        }
                    }
                    $msg = if ($upgradeState.taskRegistered) { "检测到本机已配对，已自动更新脚本、注册每 $IntervalMinutes 分钟静默定时任务并完成同步（免重配密钥）" } else { '检测到本机已配对，已自动更新脚本并完成同步（免重配密钥）' }
                    Write-Host "${msg}。回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
                    return
                } catch {
                    Write-Warning "本机已有配对但自动同步未通过（$($_.Exception.Message)），将转为重新配对。"
                }
            }
        } finally {
            if ($upgradeLock -is [IDisposable]) { $upgradeLock.Dispose() }
        }
    }

    $resolvedHome = $null
    $allowedProviders = Get-NormalizedAllowedProviders $AllowProviders
    $pairId = [Guid]::NewGuid().ToString('N')
    $scopeKey = ''
    $scan = $null
    if ($SelectedMode -eq 'local') {
        $resolvedHome = Resolve-DshHome $DshHome
        $scopeKey = Get-StateScopeKey $origin $resolvedHome $pairId
        Write-Host "正在扫描本机 DeepSeek Harness 用量缓存（$resolvedHome）…"
        # Fresh pairing always builds a clean baseline from current local sessions so prior pairings/accounts never bleed over.
        $scan = Get-DshUsageScan $resolvedHome $SelectedMode $allowedProviders $script:WindowDays $scopeKey $true $false
        $costText = if ($null -ne $scan.summary.estimatedCostWindowCny) { "，近 $($script:WindowDays) 天官方估算 ¥$([Math]::Round([double]$scan.summary.estimatedCostWindowCny, 2))" } else { '' }
        Write-Host "扫描完成：共 $($scan.summary.sessionsScanned) 个会话，命中白名单 [$($allowedProviders -join ', ')] $($scan.summary.sessionsIncluded) 个，聚合 $($scan.rows.Count) 行${costText}（对话正文不出本机）。"
        if ($scan.summary.sessionsIgnored -gt 0) {
            $ignoredSummary = ($scan.summary.ignoredProviders | ForEach-Object { "$($_.provider)($($_.sessions))" }) -join ', '
            Write-Host "已自动忽略 $($scan.summary.sessionsIgnored) 个非白名单渠道会话（防与中转站重算）：$ignoredSummary" -ForegroundColor Yellow
        }
    } else {
        $scan = Get-MockScan
    }

    Write-Host "用量快照将上传至 $origin"
    Import-WindowsPowerShellSecurityModule
    $secureInput = Read-Host '请粘贴该爱之家账号的 DeepSeek Harness 上传密钥（输入隐藏）' -AsSecureString
    $protectedToken = ConvertFrom-SecureString $secureInput
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureInput)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secureInput.Dispose() }
    if ($token -notmatch $script:TokenPattern) {
        $token = $null
        throw '上传密钥格式无效（应为 aiw_dsh_ 开头）。请在爱之家页面重新生成并复制完整密钥。'
    }

    $settings = @{
        version = 1
        mode = $SelectedMode
        origin = $origin
        tokenProtected = $protectedToken
        dshHome = $resolvedHome
        allowedProviders = $allowedProviders
        pairId = $pairId
        stateScope = $scopeKey
    }
    # Verify token and upload before persisting local pairing.
    $receipt = Send-Snapshot $SelectedMode ([pscustomobject]$settings) $token $scan $false $false $false
    if ($receipt.status -ne 'stored') {
        throw "服务端未接收首次同步快照（status=$($receipt.status)），请重试配对。"
    }
    $token = $null

    Invoke-WithInstallLock $installDirectory {
        Protect-FileAcl $installDirectory
        if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
            Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
        }
        Write-ConnectorFile (Get-SettingsPath $SelectedMode) (ConvertTo-Json -InputObject $settings -Compress -Depth 6) $false

        if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
            try {
                $null = Register-DshSyncTask $SelectedMode $installedScript $IntervalMinutes
            } catch {
                Write-Warning "自动注册 Windows 计划任务失败（不影响已保存的配对）：$($_.Exception.Message)"
            }
        }
    }
    Write-Host "配置完成！上传回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
    Write-Host '请刷新爱之家网页查看 DeepSeek Harness 用量、总览与全站模型调用榜；后续将由 Windows 计划任务后台自动同步。'
}

function Show-Status([string] $SelectedMode) {
    $paired = $false
    $cfgHome = $null
    $cfgAllowed = $null
    $cfgScope = ''
    $allowLegacy = $false
    try {
        $cfg = Get-Configuration $SelectedMode
        $paired = $true
        $cfgHome = [string](Get-Property $cfg 'dshHome')
        $cfgAllowed = Get-Property $cfg 'allowedProviders'
        $cfgScope = Resolve-ConfigScopeKey $cfg
        $allowLegacy = [string]::IsNullOrWhiteSpace([string](Get-Property $cfg 'pairId'))
    } catch { }
    $targetHome = if ($DshHome) { $DshHome } else { $cfgHome }
    $targetAllowed = if ($AllowProviders -and $AllowProviders.Count -gt 0) { $AllowProviders } else { $cfgAllowed }
    $resolved = Resolve-DshHome $targetHome
    $scan = Get-DshUsageScan $resolved $SelectedMode (Get-NormalizedAllowedProviders $targetAllowed) $script:WindowDays $cfgScope $false $allowLegacy
    $summary = @{
        paired = $paired
        home = $resolved
        firstDate = $scan.firstDate
        rows = $scan.rows.Count
        summary = $scan.summary
    }
    Write-Host ($summary | ConvertTo-Json -Depth 6)
}

function Install-TaskAndSync([string] $SelectedMode) {
    $null = Get-Configuration $SelectedMode
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-dsh-sync.ps1'
    $installState = @{ taskRegistered = $false }
    Invoke-WithInstallLock $installDirectory {
        if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
            Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
        }
        try {
            $installState.taskRegistered = Register-DshSyncTask $SelectedMode $installedScript $IntervalMinutes
        } catch {
            Write-Warning "自动注册 Windows 计划任务失败（仍会继续本次同步）：$($_.Exception.Message)"
        }
    }
    $receipt = Invoke-Sync $SelectedMode
    $statusText = if ($installState.taskRegistered) { '已完成升级、注册定时任务并同步' } else { '已更新脚本并完成本次同步' }
    Write-Host "${statusText}。回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
}

function Invoke-DshSelfTest([string] $SelectedMode, [string] $OutPath, [string] $Nonce) {
    if ([string]::IsNullOrWhiteSpace($OutPath) -or [string]::IsNullOrWhiteSpace($Nonce)) {
        throw 'self-test 缺少 -SelfTestFile 或 -SelfTestNonce 参数。'
    }
    $config = Get-Configuration $SelectedMode
    $token = Get-PlainToken $config
    $token = $null
    $payload = (@{ ok = $true; nonce = $Nonce; mode = $SelectedMode; at = [DateTimeOffset]::UtcNow.ToString('o') } | ConvertTo-Json -Compress)
    Write-ConnectorFile $OutPath $payload $false
}

function Repair-DshSyncTask([string] $SelectedMode) {
    $settingsPath = Get-SettingsPath $SelectedMode
    if (-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)) {
        Write-Output (@{ client = 'dsh'; status = 'not-configured'; message = '本机未配置 DeepSeek Harness 同步' } | ConvertTo-Json -Compress)
        return
    }
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-dsh-sync.ps1'
    $script:RepairFailed = $false
    Invoke-WithInstallLock $installDirectory {
        $repairState = @{ backupScriptText = $null; hadExistingScript = $false; scriptModified = $false }
        try {
            $config = Get-Configuration $SelectedMode
            $token = Get-PlainToken $config
            $token = $null
            $taskName = Get-TaskName $SelectedMode
            $service = New-Object -ComObject 'Schedule.Service'
            $service.Connect()
            $existingTask = Get-ScheduledTaskOrNull ($service.GetFolder('\')) $taskName

            $commitScript = {
                if ([IO.File]::Exists($installedScript)) {
                    $repairState.hadExistingScript = $true
                    $repairState.backupScriptText = [IO.File]::ReadAllText($installedScript, [Text.Encoding]::UTF8)
                }
                if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                    $repairState.scriptModified = $true
                    Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath, [Text.Encoding]::UTF8)) $true
                }
            }

            if ($null -eq $existingTask) {
                & $commitScript
                Write-Output (@{ client = 'dsh'; status = 'scripts-updated-no-task'; message = '已更新静默脚本（原无定时任务，保持未启用）' } | ConvertTo-Json -Compress)
                return
            }
            $reg = Register-DshSyncTask $SelectedMode $installedScript $IntervalMinutes -PreserveSchedule -FailClosed -SilentOutput -ProbeScript $PSCommandPath -BeforeCommit $commitScript
            Write-Output (@{ client = 'dsh'; status = 'repaired'; engine = $reg.engine; interval = $reg.interval; enabled = $reg.enabled; scheduleLabel = $reg.scheduleLabel } | ConvertTo-Json -Compress)
        } catch {
            $errMsg = $_.Exception.Message
            $rolledBack = (-not $script:LauncherRollbackFailed)
            if ($repairState.scriptModified) {
                try {
                    if ($repairState.hadExistingScript) {
                        Write-ConnectorFile $installedScript $repairState.backupScriptText $true
                    } elseif (Test-Path -LiteralPath $installedScript -PathType Leaf) {
                        Remove-Item -LiteralPath $installedScript -Force -ErrorAction Stop
                    }
                } catch {
                    $rolledBack = $false
                    $errMsg = "$errMsg（回滚旧脚本失败：$($_.Exception.Message)）"
                }
            }
            Write-Output (@{ client = 'dsh'; status = 'error'; rolledBack = $rolledBack; message = $errMsg } | ConvertTo-Json -Compress)
            $script:RepairFailed = $true
        }
    }
    if ($script:RepairFailed) { exit 2 }
}

try {
    switch ($Action) {
        'setup' { Setup-Connector $Mode $WorkbenchUrl }
        'sync' {
            try {
                $receipt = Invoke-Sync $Mode ([bool]$Quiet) | ConvertTo-Json -Compress -Depth 6
                Clear-QuietErrorLog $Mode
                if (-not $Quiet) { Write-Host $receipt }
            } catch {
                if ($Quiet) {
                    Write-QuietErrorLog $Mode $_.Exception.Message
                    exit 1
                }
                throw
            }
        }
        'status' { Show-Status $Mode }
        'install-task' { Install-TaskAndSync $Mode }
        'repair-task' { Repair-DshSyncTask $Mode }
        'self-test' { Invoke-DshSelfTest $Mode $SelfTestFile $SelfTestNonce }
        'uninstall-task' { Unregister-DshSyncTask $Mode }
    }
} catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}
