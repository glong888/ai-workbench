[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'sync', 'status', 'install-task', 'uninstall-task')]
    [string] $Action = 'setup',

    [Parameter(Position = 1)]
    [ValidateSet('mock', 'local')]
    [string] $Mode = 'local',

    [Parameter(Position = 2)]
    [string] $WorkbenchUrl,

    [string] $PiHome,

    [string[]] $AllowProviders,

    [switch] $ClearAllowProviders,

    [switch] $ForceRePair,

    [int] $IntervalMinutes = 5,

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

$script:ReportPath = '/api/pi-connector/snapshots'
$script:TokenPattern = '^aiw_pi_[A-Za-z0-9_-]{43}$'
$script:WindowDays = 31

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
    return Join-Path $env:LOCALAPPDATA 'AI Workbench\Pi Agent Usage'
}

function Get-SettingsPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "$SelectedMode.json"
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

function Get-StateScopeKey([string] $Origin, [string] $ResolvedHome, [string] $PairId = '') {
    $normOrigin = ([string]$Origin).Trim().ToLowerInvariant()
    $normHome = ([string]$ResolvedHome).Trim().ToLowerInvariant()
    $normPair = ([string]$PairId).Trim()
    if (-not $normOrigin -and -not $normHome -and -not $normPair) { return 'default' }
    return (Get-Sha256Hex "$normOrigin|$normHome|$normPair").Substring(0, 16)
}

function Get-CachePath([string] $SelectedMode, [string] $ScopeKey = '') {
    if ($ScopeKey) {
        return Join-Path (Get-InstallDirectory) "usage-cache-$SelectedMode-$ScopeKey.json"
    }
    return Join-Path (Get-InstallDirectory) "usage-cache-$SelectedMode.json"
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

function Get-EpochMsFromUtc([DateTimeOffset] $Utc) {
    $epoch = [DateTimeOffset]::new(1970, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
    return [long][Math]::Floor(($Utc.ToUniversalTime() - $epoch).TotalMilliseconds)
}

function Round-Usd([double] $Value) {
    return [Math]::Round($Value, 6, [MidpointRounding]::AwayFromZero)
}

function Get-TaskName([string] $SelectedMode) {
    if ($SelectedMode -eq 'local') { return 'AIWorkbenchPiUsageSync' }
    return "AIWorkbenchPiUsageSync-$SelectedMode"
}

function Get-DeviceInfo {
    $rawHost = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { [Environment]::MachineName }
    $clean = ([string]$rawHost).ToLowerInvariant() -replace '[^a-z0-9._-]+', '-'
    $clean = $clean.Trim('-')
    if (-not $clean) { $clean = 'host' }
    $id = "pi-$clean"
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
    if ([string]::IsNullOrWhiteSpace($Value)) { throw '请提供爱之家站点地址（例如 https://ai.example.com）。' }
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

function Resolve-PiHome([string] $ExplicitPath) {
    $candidate = $null
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        $candidate = $ExplicitPath.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:PI_CODING_AGENT_DIR)) {
        $candidate = $env:PI_CODING_AGENT_DIR.Trim()
    } else {
        $candidate = Join-Path $HOME '.pi\agent'
    }
    if (-not (Test-Path -LiteralPath $candidate -PathType Container)) {
        throw "找不到 Pi Agent 数据目录：$candidate（如安装了自定义目录，请加 -PiHome 参数或设置 PI_CODING_AGENT_DIR 环境变量）。"
    }
    # 兼容直接传入 ~/.pi 的写法：自动落到 agent 子目录。
    if (-not (Test-Path -LiteralPath (Join-Path $candidate 'sessions') -PathType Container) -and
        (Test-Path -LiteralPath (Join-Path $candidate 'agent\sessions') -PathType Container)) {
        $candidate = Join-Path $candidate 'agent'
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
    if ($list.Count -gt 20) {
        throw "白名单渠道数量（$($list.Count)）超过服务端上限（最多 20 个），请精简 -AllowProviders 后重试。"
    }
    # 空白名单表示采集全部 provider。
    return ,([string[]]$list.ToArray())
}

function Read-CachedPiFileEntry($Entry) {
    $buckets = [System.Collections.Generic.List[object]]::new()
    $rawBuckets = Get-Property $Entry 'buckets'
    if ($null -ne $rawBuckets) {
        foreach ($cb in @($rawBuckets)) {
            if ($null -eq $cb) { continue }
            $bDate = [string](Get-Property $cb 'date')
            $bProv = [string](Get-Property $cb 'provider')
            $bModel = [string](Get-Property $cb 'model')
            if ($bDate -notmatch '^\d{4}-\d{2}-\d{2}$' -or -not $bProv -or -not $bModel) { continue }
            $buckets.Add(@{
                date = $bDate
                provider = $bProv
                model = $bModel
                requests = Get-LongProp $cb 'requests'
                uncachedInputTokens = Get-LongProp $cb 'uncachedInputTokens'
                cachedInputTokens = Get-LongProp $cb 'cachedInputTokens'
                cacheWriteTokens = Get-LongProp $cb 'cacheWriteTokens'
                outputTokens = Get-LongProp $cb 'outputTokens'
                totalTokens = Get-LongProp $cb 'totalTokens'
                estimatedCostUsd = Get-DoubleProp $cb 'estimatedCostUsd'
            })
        }
    }
    $ignored = @()
    $rawIgnored = Get-Property $Entry 'ignoredProviders'
    if ($null -ne $rawIgnored) {
        foreach ($p in @($rawIgnored)) {
            $clean = [string]$p
            if ($clean) { $ignored += $clean }
        }
    }
    return @{
        hadUsage = [bool](Get-Property $Entry 'hadUsage')
        ignoredProviders = $ignored
        buckets = $buckets.ToArray()
    }
}

function Get-PiUsageScan([string] $AgentDir, [string[]] $AllowedProviders, [int] $WindowDays, [string] $CachePath = $null) {
    $utcNow = [DateTimeOffset]::UtcNow
    $nowMs = Get-EpochMsFromUtc $utcNow
    $today = Get-BeijingDateFromUtc $utcNow
    $minDate = $utcNow.AddHours(8).AddDays(-($WindowDays - 1)).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)

    $allowed = Get-NormalizedAllowedProviders $AllowedProviders
    $allowedSet = @{}
    foreach ($p in $allowed) { $allowedSet[$p] = $true }
    $allowKey = ($allowed -join ',')

    $prevFiles = @{}
    $cacheUsable = $false
    if ($CachePath -and (Test-Path -LiteralPath $CachePath -PathType Leaf)) {
        try {
            $rawCache = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($CachePath, [Text.Encoding]::UTF8)) -ErrorAction Stop
            $cVer = Get-LongProp $rawCache 'version'
            $cCutoff = [string](Get-Property $rawCache 'minDateCutoff')
            $cAllowKey = [string](Get-Property $rawCache 'allowKey')
            $rawFilesNode = Get-Property $rawCache 'files'
            if ($cVer -eq 3L -and $cCutoff -and $cCutoff -le $minDate -and $cAllowKey -eq $allowKey -and $null -ne $rawFilesNode) {
                foreach ($prop in $rawFilesNode.PSObject.Properties) {
                    $prevFiles[$prop.Name] = $prop.Value
                }
                $cacheUsable = $true
            }
        } catch {
            $prevFiles = @{}
            $cacheUsable = $false
        }
    }

    $agg = New-Object 'System.Collections.Generic.Dictionary[string,object]' ([System.StringComparer]::Ordinal)
    $nextFiles = @{}
    $sessionsScanned = 0
    $sessionsIncluded = 0
    $sessionsIgnored = 0
    $ignoredCounts = @{}
    $firstDate = $null
    $scanComplete = $true
    $windowReplaceSafe = $true
    $malformedNotes = [System.Collections.Generic.List[string]]::new()
    $filesCached = 0
    $recentCutoffUtc = $utcNow.AddDays(-($WindowDays + 4))

    $sessionsDir = Join-Path $AgentDir 'sessions'
    $sessionsDirExists = $false
    try {
        $sessionsDirExists = Test-Path -LiteralPath $sessionsDir -PathType Container -ErrorAction Stop
    } catch {
        $scanComplete = $false
    }
    if ($sessionsDirExists) {
        $projectDirs = @()
        try {
            $projectDirs = @(Get-ChildItem -LiteralPath $sessionsDir -Directory -Force -ErrorAction Stop)
        } catch {
            $scanComplete = $false
        }
        foreach ($proj in $projectDirs) {
            $files = @()
            try {
                $files = @(Get-ChildItem -LiteralPath $proj.FullName -Filter '*.jsonl' -File -Force -ErrorAction Stop)
            } catch {
                $scanComplete = $false
                continue
            }
            foreach ($file in $files) {
                if ([long]$file.Length -gt 536870912L) {
                    $scanComplete = $false
                    continue
                }
                $sessionsScanned++
                $fileKey = $file.FullName.ToLowerInvariant()
                $mtimeTicksStr = [string]$file.LastWriteTimeUtc.Ticks
                $fileLen = [long]$file.Length

                $cachedEntry = if ($cacheUsable -and $prevFiles.ContainsKey($fileKey)) { $prevFiles[$fileKey] } else { $null }
                $hit = $false
                $hadUsage = $false
                $ignoredProv = @()
                $bucketList = @()

                if ($null -ne $cachedEntry) {
                    $cTicks = [string](Get-Property $cachedEntry 'mtimeTicks')
                    $cLen = Get-LongProp $cachedEntry 'length'
                    $cRevalidateAfter = Get-LongProp $cachedEntry 'revalidateAfterMs'
                    $deferredDue = ($cRevalidateAfter -gt 0L -and $nowMs -ge $cRevalidateAfter)
                    if ($cTicks -eq $mtimeTicksStr -and $cLen -eq $fileLen -and (-not $deferredDue)) {
                        $hit = $true
                        $filesCached++
                        $restored = Read-CachedPiFileEntry $cachedEntry
                        $hadUsage = $restored.hadUsage
                        $ignoredProv = $restored.ignoredProviders
                        $bucketList = $restored.buckets
                        $nextFiles[$fileKey] = $cachedEntry
                    }
                }

                if (-not $hit) {
                    $fileBuckets = New-Object 'System.Collections.Generic.Dictionary[string,object]' ([System.StringComparer]::Ordinal)
                    $ignoredSet = @{}
                    $earliestDeferredMs = 0L
                    $readOk = $true
                    $lineNum = 0
                    $isRecentFile = ($file.LastWriteTimeUtc -ge $recentCutoffUtc.UtcDateTime)
                    $stream = $null
                    $reader = $null
                    try {
                        $stream = [IO.FileStream]::new($file.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
                        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true)
                        while ($null -ne ($line = $reader.ReadLine())) {
                            $lineNum++
                            if ([string]::IsNullOrWhiteSpace($line)) { continue }
                            $trimmedLine = $line.Trim()
                            if (-not ($trimmedLine.StartsWith('{') -and $trimmedLine.EndsWith('}'))) {
                                $readOk = $false
                                $windowReplaceSafe = $false
                                if ($malformedNotes.Count -lt 5) { $null = $malformedNotes.Add("$($file.Name):$lineNum") }
                                if ($isRecentFile) { $scanComplete = $false }
                                continue
                            }
                            if (-not $line.Contains('"assistant"') -or -not $line.Contains('"usage"')) { continue }
                            $entry = $null
                            try { $entry = ConvertFrom-Json -InputObject $line -ErrorAction Stop }
                            catch {
                                $readOk = $false
                                $windowReplaceSafe = $false
                                if ($malformedNotes.Count -lt 5) { $null = $malformedNotes.Add("$($file.Name):$lineNum") }
                                if ($isRecentFile) { $scanComplete = $false }
                                continue
                            }
                            if ([string](Get-Property $entry 'type') -ne 'message') { continue }
                            $msg = Get-Property $entry 'message'
                            if ([string](Get-Property $msg 'role') -ne 'assistant') { continue }
                            $usage = Get-Property $msg 'usage'
                            if ($null -eq $usage) { continue }
                            $hadUsage = $true

                            $tsMs = Get-LongProp $msg 'timestamp'
                            $eventUtc = $null
                            if ($tsMs -gt 0L) {
                                $eventUtc = Get-UtcFromEpochMs $tsMs
                            } else {
                                $eventUtc = Try-ParseUtcIso (Get-Property $entry 'timestamp')
                            }
                            if ($null -eq $eventUtc) { continue }
                            $date = Get-BeijingDateFromUtc $eventUtc
                            $tooFutureSkew = ($eventUtc -gt $utcNow.AddMinutes(5))
                            $afterToday = ($date -gt $today)
                            if ($tooFutureSkew -or $afterToday) {
                                $eligibleMs = $nowMs + 1000L
                                if ($tooFutureSkew) {
                                    $skewMs = Get-EpochMsFromUtc ($eventUtc.AddMinutes(-5))
                                    if ($skewMs -gt $eligibleMs) { $eligibleMs = $skewMs }
                                }
                                if ($afterToday) {
                                    try {
                                        $dayStartDto = [DateTimeOffset]::ParseExact("${date}T00:00:00+08:00", 'yyyy-MM-ddTHH:mm:sszzz', [Globalization.CultureInfo]::InvariantCulture)
                                        $dayStartMs = Get-EpochMsFromUtc $dayStartDto
                                        if ($dayStartMs -gt $eligibleMs) { $eligibleMs = $dayStartMs }
                                    } catch { }
                                }
                                if ($earliestDeferredMs -eq 0L -or $eligibleMs -lt $earliestDeferredMs) {
                                    $earliestDeferredMs = $eligibleMs
                                }
                                continue
                            }
                            if ($date -lt $minDate) { continue }

                            $provider = (Get-CleanLabel (Get-Property $msg 'provider') 'unknown' 64).ToLowerInvariant()
                            $model = Get-CleanLabel (Get-Property $msg 'model') 'unknown' 80
                            if ($allowedSet.Count -gt 0 -and -not $allowedSet.ContainsKey($provider)) {
                                $ignoredSet[$provider] = $true
                                continue
                            }

                            $uncached = Get-LongProp $usage 'input'
                            $cacheRead = Get-LongProp $usage 'cacheRead'
                            $cacheWrite = Get-LongProp $usage 'cacheWrite'
                            $output = Get-LongProp $usage 'output'
                            $total = [Math]::Max((Get-LongProp $usage 'totalTokens'), $uncached + $cacheRead + $cacheWrite + $output)
                            $cost = Get-DoubleProp (Get-Property $usage 'cost') 'total'
                            if ($null -ne $cost -and $cost -le 0.0) { $cost = $null }

                            $key = "$date`t$provider`t$model"
                            if (-not $fileBuckets.ContainsKey($key)) {
                                $fileBuckets[$key] = @{
                                    date = $date
                                    provider = $provider
                                    model = $model
                                    requests = 0L
                                    uncachedInputTokens = 0L
                                    cachedInputTokens = 0L
                                    cacheWriteTokens = 0L
                                    outputTokens = 0L
                                    totalTokens = 0L
                                    estimatedCostUsd = $null
                                }
                            }
                            $b = $fileBuckets[$key]
                            $b.requests = [long]$b.requests + 1L
                            $b.uncachedInputTokens = [long]$b.uncachedInputTokens + $uncached
                            $b.cachedInputTokens = [long]$b.cachedInputTokens + $cacheRead
                            $b.cacheWriteTokens = [long]$b.cacheWriteTokens + $cacheWrite
                            $b.outputTokens = [long]$b.outputTokens + $output
                            $b.totalTokens = [long]$b.totalTokens + $total
                            if ($null -ne $cost) {
                                $prevCost = if ($null -ne $b.estimatedCostUsd) { [double]$b.estimatedCostUsd } else { 0.0 }
                                $b.estimatedCostUsd = $prevCost + [double]$cost
                            }
                        }
                    } catch {
                        $readOk = $false
                        $scanComplete = $false
                    } finally {
                        if ($null -ne $reader) { $reader.Dispose() }
                        if ($null -ne $stream) { $stream.Dispose() }
                    }
                    $bucketList = @($fileBuckets.Values)
                    $ignoredProv = @($ignoredSet.Keys)
                    if ($readOk) {
                        $cacheRec = @{
                            mtimeTicks = $mtimeTicksStr
                            length = $fileLen
                            hadUsage = $hadUsage
                            ignoredProviders = $ignoredProv
                            buckets = $bucketList
                        }
                        if ($earliestDeferredMs -gt 0L) {
                            $cacheRec.revalidateAfterMs = $earliestDeferredMs
                        }
                        $nextFiles[$fileKey] = $cacheRec
                    } elseif ($null -ne $cachedEntry) {
                        # Never cache partial/failed reads; keep prior cached entry so next run retries.
                        $nextFiles[$fileKey] = $cachedEntry
                    }
                }

                $fileIncluded = $false
                foreach ($b in @($bucketList)) {
                    if ($null -eq $b) { continue }
                    $bDate = [string]$b.date
                    if ($bDate -lt $minDate -or $bDate -gt $today) { continue }
                    if ([long]$b.requests -le 0L -and [long]$b.totalTokens -le 0L) { continue }
                    $fileIncluded = $true
                    if ($null -eq $firstDate -or $bDate -lt $firstDate) { $firstDate = $bDate }
                    $key = "$bDate`t$($b.provider)`t$($b.model)"
                    if (-not $agg.ContainsKey($key)) {
                        $agg[$key] = @{
                            date = $bDate
                            provider = [string]$b.provider
                            model = [string]$b.model
                            requests = 0L
                            uncachedInputTokens = 0L
                            cachedInputTokens = 0L
                            cacheWriteTokens = 0L
                            outputTokens = 0L
                            totalTokens = 0L
                            estimatedCostUsd = $null
                        }
                    }
                    $a = $agg[$key]
                    $a.requests = [long]$a.requests + [long]$b.requests
                    $a.uncachedInputTokens = [long]$a.uncachedInputTokens + [long]$b.uncachedInputTokens
                    $a.cachedInputTokens = [long]$a.cachedInputTokens + [long]$b.cachedInputTokens
                    $a.cacheWriteTokens = [long]$a.cacheWriteTokens + [long]$b.cacheWriteTokens
                    $a.outputTokens = [long]$a.outputTokens + [long]$b.outputTokens
                    $a.totalTokens = [long]$a.totalTokens + [long]$b.totalTokens
                    if ($null -ne $b.estimatedCostUsd) {
                        $prevCost = if ($null -ne $a.estimatedCostUsd) { [double]$a.estimatedCostUsd } else { 0.0 }
                        $a.estimatedCostUsd = $prevCost + [double]$b.estimatedCostUsd
                    }
                }
                if ($fileIncluded) {
                    $sessionsIncluded++
                } elseif ($hadUsage) {
                    $sessionsIgnored++
                    foreach ($p in @($ignoredProv)) {
                        $clean = [string]$p
                        if (-not $clean) { continue }
                        $prevCnt = if ($ignoredCounts.ContainsKey($clean)) { [int]$ignoredCounts[$clean] } else { 0 }
                        $ignoredCounts[$clean] = $prevCnt + 1
                    }
                }
            }
        }
    }

    $rows = [System.Collections.ArrayList]::new()
    $costToday = 0.0
    $hasCostToday = $false
    $costWindow = 0.0
    $hasCostWindow = $false
    if ($agg.Count -gt 0) {
        $sortedKeys = [string[]](@($agg.Keys))
        [Array]::Sort($sortedKeys, [System.StringComparer]::Ordinal)
        foreach ($k in $sortedKeys) {
            $item = $agg[$k]
            if ($null -ne $item.estimatedCostUsd) {
                $rawCost = [double]$item.estimatedCostUsd
                $costWindow += $rawCost
                $hasCostWindow = $true
                if ($item.date -eq $today) {
                    $costToday += $rawCost
                    $hasCostToday = $true
                }
                $item.estimatedCostUsd = Round-Usd $rawCost
            }
            $null = $rows.Add($item)
        }
    }
    $allRows = $rows.ToArray()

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
        rows = @($allRows)
        windowStart = $minDate
        windowEnd = $today
        sessionsDirConfirmed = $sessionsDirExists
        windowReplaceSafe = $windowReplaceSafe
        malformedNotes = @($malformedNotes.ToArray())
        summary = @{
            windowDays = $WindowDays
            sessionsScanned = $sessionsScanned
            sessionsIncluded = $sessionsIncluded
            sessionsIgnored = $sessionsIgnored
            allowedProviders = @($allowed)
            ignoredProviders = @($ignoredList.ToArray())
            estimatedCostTodayUsd = if ($hasCostToday) { Round-Usd $costToday } else { $null }
            estimatedCostWindowUsd = if ($hasCostWindow) { Round-Usd $costWindow } else { $null }
        }
        nextCache = @{
            version = 3
            minDateCutoff = $minDate
            allowKey = $allowKey
            files = $nextFiles
        }
        scanComplete = $scanComplete
        filesCached = $filesCached
        firstDate = $firstDate
    }
}

function Get-PiPayloadFingerprint($Summary, $Rows, [string] $WindowStart = '', [string] $WindowEnd = '', [bool] $SessionsDirConfirmed = $false) {
    $sb = [Text.StringBuilder]::new()
    $ct = Get-Property $Summary 'estimatedCostTodayUsd'
    $cw = Get-Property $Summary 'estimatedCostWindowUsd'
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
    $dirFlag = if ($SessionsDirConfirmed) { '1' } else { '0' }
    $null = $sb.Append("w=$WindowStart|$WindowEnd|d=$dirFlag|s=$(Get-LongProp $Summary 'windowDays')|$(Get-LongProp $Summary 'sessionsScanned')|$(Get-LongProp $Summary 'sessionsIncluded')|$(Get-LongProp $Summary 'sessionsIgnored')|$ctStr|$cwStr|$allowedStr|$ignoredStr`n")
    $rowList = if ($null -ne $Rows) { @($Rows) } else { @() }
    $sorted = @($rowList | Sort-Object { [string](Get-Property $_ 'date') }, { [string](Get-Property $_ 'provider') }, { [string](Get-Property $_ 'model') })
    foreach ($r in $sorted) {
        if ($null -eq $r) { continue }
        $rc = Get-Property $r 'estimatedCostUsd'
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

function Get-MockScan {
    $today = Get-BeijingDateFromUtc ([DateTimeOffset]::UtcNow)
    return @{
        rows = @(@{
            date = $today
            provider = 'anthropic'
            model = 'claude-sonnet-4-5'
            requests = 18L
            uncachedInputTokens = 90000L
            cachedInputTokens = 1200000L
            cacheWriteTokens = 40000L
            outputTokens = 30000L
            totalTokens = 1360000L
            estimatedCostUsd = 0.42
        })
        windowStart = $today
        windowEnd = $today
        summary = @{
            windowDays = $script:WindowDays
            sessionsScanned = 2
            sessionsIncluded = 1
            sessionsIgnored = 0
            allowedProviders = @()
            ignoredProviders = @()
            estimatedCostTodayUsd = 0.42
            estimatedCostWindowUsd = 0.42
        }
        nextCache = $null
        scanComplete = $true
        filesCached = 0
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

function Get-PlainToken($Config) {
    try { $secure = ConvertTo-SecureString ([string]$Config.tokenProtected) -ErrorAction Stop }
    catch { throw '无法解锁本机上传密钥，请使用最初配置此电脑的 Windows 账号运行。' }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
    if ($token -notmatch $script:TokenPattern) { throw '本机上传密钥格式错误，请在爱之家重新生成。' }
    return $token
}

function Register-PiSyncTask([string] $SelectedMode, [string] $InstalledScript, [int] $Minutes) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return $false }
    $clamped = [Math]::Max(5, [Math]::Min(120, $Minutes))
    $taskName = Get-TaskName $SelectedMode
    $psExe = [IO.Path]::Combine($env:WINDIR, 'System32\WindowsPowerShell\v1.0\powershell.exe')
    if (-not [IO.File]::Exists($psExe)) {
        $psExe = [IO.Path]::Combine($PSHOME, 'powershell.exe')
    }
    try { Unblock-File -LiteralPath $InstalledScript -ErrorAction SilentlyContinue } catch { }
    $workDir = [IO.Path]::GetDirectoryName($InstalledScript)
    $psArgStr = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File `"$InstalledScript`" -Action sync -Mode $SelectedMode -Quiet"
    $wscriptExe = [IO.Path]::Combine($env:WINDIR, 'System32\wscript.exe')
    $useVbs = Test-WscriptVbscriptAvailable $wscriptExe $workDir
    if ($useVbs) {
        $vbsPath = Get-SilentLauncherPath $SelectedMode
        Write-SilentVbsLauncher $vbsPath "`"$psExe`" $psArgStr"
        $actionPath = $wscriptExe
        $actionArgs = "//B //Nologo `"$vbsPath`""
    } else {
        $actionPath = $psExe
        $actionArgs = $psArgStr
    }
    $startTime = Get-StaggeredStartTime $clamped 4

    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $rootFolder = $service.GetFolder('\')
    $taskDef = $service.NewTask(0)
    $taskDef.RegistrationInfo.Description = 'AI Workbench Pi Agent local usage periodic sync'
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
    $action.WorkingDirectory = $workDir

    # 6 = TASK_CREATE_OR_UPDATE, 3 = TASK_LOGON_INTERACTIVE_TOKEN (no admin required)
    $null = $rootFolder.RegisterTaskDefinition($taskName, $taskDef, 6, $null, $null, 3)
    if ($useVbs) {
        Write-Host "已注册 Windows 计划任务 '$taskName'（每 $clamped 分钟通过 wscript 静默增量同步 Pi Agent 用量，无黑框）。" -ForegroundColor Green
    } else {
        Write-Host "已注册 Windows 计划任务 '$taskName'（每 $clamped 分钟通过 PowerShell 后台增量同步 Pi Agent 用量，因 VBScript 启动器探测失败已自动回退）。" -ForegroundColor Green
    }
    return $true
}

function Unregister-PiSyncTask([string] $SelectedMode) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
    $taskName = Get-TaskName $SelectedMode
    try {
        $service = New-Object -ComObject 'Schedule.Service'
        $service.Connect()
        $service.GetFolder('\').DeleteTask($taskName, 0)
        Write-Host "已移除 Windows 计划任务 '$taskName'。"
    } catch { }
    Remove-Item -LiteralPath (Get-SilentLauncherPath $SelectedMode) -Force -ErrorAction SilentlyContinue
}

function Persist-PiFileCache([string] $SelectedMode, [string] $ScopeKey, $NextCache) {
    if ($null -eq $NextCache) { return }
    try {
        $installDirectory = Get-InstallDirectory
        if (-not (Test-Path -LiteralPath $installDirectory -PathType Container)) {
            $null = New-Item -ItemType Directory -Path $installDirectory -Force
            Protect-FileAcl $installDirectory
        }
        Write-ConnectorFile (Get-CachePath $SelectedMode $ScopeKey) (ConvertTo-Json -InputObject $NextCache -Compress -Depth 10) $false
    } catch { }
}

function Resolve-ConfigScopeKey($Config) {
    $explicitScope = [string](Get-Property $Config 'stateScope')
    if (-not [string]::IsNullOrWhiteSpace($explicitScope)) { return $explicitScope.Trim() }
    $origin = [string](Get-Property $Config 'origin')
    $homeVal = [string](Get-Property $Config 'piHome')
    $pairId = [string](Get-Property $Config 'pairId')
    return Get-StateScopeKey $origin $homeVal $pairId
}

function Send-Snapshot([string] $SelectedMode, $Config, [string] $Token, $PreScanned = $null, [bool] $Background = $false, [bool] $CallerHoldsLock = $false) {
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
            throw '另一个 Pi Agent 同步进程正在运行，请稍后重试。'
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
                $homeDir = Resolve-PiHome ([string](Get-Property $Config 'piHome'))
                $allowed = Get-NormalizedAllowedProviders (Get-Property $Config 'allowedProviders')
                $scan = Get-PiUsageScan $homeDir $allowed $script:WindowDays (Get-CachePath $SelectedMode $scopeKey)
            }
        }
        if ($SelectedMode -eq 'local' -and (-not $scan.scanComplete)) {
            throw 'Pi Agent 本地会话目录存在无法读取的文件，为避免覆盖服务端已有统计，已取消本次上报，稍后将自动重试。'
        }
        if ($SelectedMode -eq 'local' -and $scan.scanComplete -and $null -ne $scan.nextCache) {
            Persist-PiFileCache $SelectedMode $scopeKey $scan.nextCache
        }

        $sessionsConfirmed = [bool](Get-Property $scan 'sessionsDirConfirmed')
        $replaceSafe = if ($scan.ContainsKey('windowReplaceSafe')) { [bool]$scan.windowReplaceSafe } else { $true }
        $windowEligible = ($SelectedMode -eq 'local' -and $sessionsConfirmed -and $replaceSafe -and (-not [string]::IsNullOrWhiteSpace([string]$scan.windowStart)) -and (-not [string]::IsNullOrWhiteSpace([string]$scan.windowEnd)))
        if ($SelectedMode -eq 'local' -and (-not $replaceSafe) -and (-not $Background)) {
            $bad = @($scan.malformedNotes) -join ', '
            Write-Warning "检测到历史日志存在损坏行（$bad），已跳过整窗删除并仅执行增量上传。"
        }

        $payloadHash = ''
        if ($SelectedMode -eq 'local') {
            $payloadHash = Get-PiPayloadFingerprint $scan.summary $scan.rows ([string]$scan.windowStart) ([string]$scan.windowEnd) $windowEligible
            if ($Background -and $null -eq $PreScanned) {
                $prevMeta = Read-SyncMeta $SelectedMode $scopeKey
                if ($null -ne $prevMeta) {
                    $lastHash = [string](Get-Property $prevMeta 'lastPayloadHash')
                    $lastUploaded = Try-ParseUtcIso (Get-Property $prevMeta 'lastUploadedUtc')
                    if ($payloadHash -eq $lastHash -and $null -ne $lastUploaded -and ($now - $lastUploaded).TotalMinutes -lt 30.0) {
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
        $maxBatchRows = 2000
        $maxPayloadBytes = 500000

        $batches = [System.Collections.ArrayList]::new()
        $canReplaceWindow = $false
        if ($allRows.Count -le $maxBatchRows) {
            $probeObj = @{
                version = 1
                mode = $SelectedMode
                eventId = [Guid]::NewGuid().ToString()
                sampledAt = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                deviceId = $device.deviceId
                device = @{
                    hostname = $device.hostname
                    platform = $device.platform
                    appVersion = $null
                }
                summary = $scan.summary
                usage = [object[]]@($allRows)
            }
            if ($windowEligible) {
                $probeObj.replaceWindow = @{
                    startDate = [string]$scan.windowStart
                    endDate = [string]$scan.windowEnd
                }
            }
            $probeBytes = [Text.Encoding]::UTF8.GetByteCount((ConvertTo-Json -InputObject $probeObj -Compress -Depth 12))
            if ($probeBytes -le $maxPayloadBytes) {
                $null = $batches.Add(@($allRows))
                $canReplaceWindow = $windowEligible
            }
        }
        if ($batches.Count -eq 0) {
            $baseObj = @{
                version = 1
                mode = $SelectedMode
                eventId = [Guid]::NewGuid().ToString()
                sampledAt = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                deviceId = $device.deviceId
                device = @{
                    hostname = $device.hostname
                    platform = $device.platform
                    appVersion = $null
                }
                summary = $scan.summary
                usage = [object[]]@()
            }
            $overheadBytes = [Text.Encoding]::UTF8.GetByteCount((ConvertTo-Json -InputObject $baseObj -Compress -Depth 12)) + 256
            $rowBudget = [Math]::Max(4096, $maxPayloadBytes - $overheadBytes)
            $current = [System.Collections.ArrayList]::new()
            $currentBytes = 0
            foreach ($r in $allRows) {
                $rBytes = [Text.Encoding]::UTF8.GetByteCount((ConvertTo-Json -InputObject $r -Compress -Depth 6)) + 1
                if ($current.Count -gt 0 -and ($current.Count -ge $maxBatchRows -or ($currentBytes + $rBytes) -gt $rowBudget)) {
                    $null = $batches.Add(@($current.ToArray()))
                    $current = [System.Collections.ArrayList]::new()
                    $currentBytes = 0
                }
                $null = $current.Add($r)
                $currentBytes += $rBytes
            }
            if ($current.Count -gt 0 -or $batches.Count -eq 0) {
                $null = $batches.Add(@($current.ToArray()))
            }
            if ($SelectedMode -eq 'local' -and (-not $Background)) {
                Write-Warning "快照体积或行数（$($allRows.Count) 行）超过单批原子替换阈值（2000 行 / 500 KB，服务端上限 512 KiB），本次改用 $($batches.Count) 批增量覆盖上传（不会清除窗口内旧行）。"
            }
        }
        $batchCount = $batches.Count
        $allStored = $true
        $lastReceiptStatus = 'stored'
        $lastSampledIso = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)

        try {
            for ($bi = 0; $bi -lt $batchCount; $bi++) {
                $batchSampledIso = $now.AddMilliseconds($bi).ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                $batchRows = @($batches[$bi])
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
                if ($canReplaceWindow) {
                    $payloadObj.replaceWindow = @{
                        startDate = [string]$scan.windowStart
                        endDate = [string]$scan.windowEnd
                    }
                    $payloadObj.usage = [object[]]@($batchRows)
                } elseif ($batchRows.Count -gt 0) {
                    $payloadObj.usage = [object[]]@($batchRows)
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
            if ($status -eq 404) { throw '找不到 Pi Agent 上报接口。请确认站点已启用 AIW_PI_CONNECTOR_ENABLED=true。' }
            if ($status -eq 429) { throw '上报过于频繁，请稍后再试。' }
            if ($status -ge 300 -and $status -lt 400) { throw '上传请求被重定向，请确认使用 HTTPS 根地址。' }
            throw '无法上传 Pi Agent 用量快照。请检查网络、站点地址或上传密钥后重试。'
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
            try {
                $cfg = if ($null -ne $OverrideConfig) { $OverrideConfig } else { Get-Configuration $SelectedMode }
                $cfgHome = [string](Get-Property $cfg 'piHome')
                $cfgAllowed = Get-Property $cfg 'allowedProviders'
                $cfgScope = Resolve-ConfigScopeKey $cfg
            } catch { }
            $targetHome = if ($PiHome) { $PiHome } elseif (-not $ForceRePair) { $cfgHome } else { $null }
            $targetAllowed = if ($ClearAllowProviders) { @() } elseif ($AllowProviders -and $AllowProviders.Count -gt 0) { $AllowProviders } elseif (-not $ForceRePair) { $cfgAllowed } else { @() }
            $resolved = Resolve-PiHome $targetHome
            Get-PiUsageScan $resolved (Get-NormalizedAllowedProviders $targetAllowed) $script:WindowDays (Get-CachePath $SelectedMode $cfgScope)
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
            throw '另一个 Pi Agent 同步进程正在运行，请稍后重试。'
        }
    }
    try {
        $config = if ($null -ne $OverrideConfig) { $OverrideConfig } else { Get-Configuration $SelectedMode }
        $token = Get-PlainToken $config
        try { return Send-Snapshot $SelectedMode $config $token $null $Background $true }
        finally { $token = $null }
    } finally {
        if ($lockHandle -is [IDisposable]) { $lockHandle.Dispose() }
    }
}

function Setup-Connector([string] $SelectedMode, [string] $SiteUrl) {
    if ($ClearAllowProviders -and $AllowProviders -and $AllowProviders.Count -gt 0) {
        throw '不能同时指定 -AllowProviders 和 -ClearAllowProviders。'
    }
    $origin = Get-WorkbenchOrigin $SiteUrl
    Test-WorkbenchConnection $origin
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-pi-sync.ps1'

    # Already paired for the same origin: hold mode lock across config read, upload validation, and config write.
    $existingPath = Get-SettingsPath $SelectedMode
    $hadSettingsAtEntry = Test-Path -LiteralPath $existingPath -PathType Leaf
    $entrySettingsTicks = if ($hadSettingsAtEntry) { try { [long](Get-Item -LiteralPath $existingPath -ErrorAction Stop).LastWriteTimeUtc.Ticks } catch { 0L } } else { 0L }
    [string[]] $inheritedAllowedProviders = @()
    $inheritedPiHome = $null
    if ((-not $ForceRePair) -and (Test-Path -LiteralPath $existingPath -PathType Leaf)) {
        $upgradeLock = Enter-SyncLock $SelectedMode $true
        if ($upgradeLock -is [bool] -and $upgradeLock -eq $false) {
            throw '另一个 Pi Agent 同步进程正在运行，请稍后重试。'
        }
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
                    $inheritedAllowedProviders = Get-NormalizedAllowedProviders (Get-Property $existingConfig 'allowedProviders')
                    $prevHomeStr = [string](Get-Property $existingConfig 'piHome')
                    if (-not [string]::IsNullOrWhiteSpace($prevHomeStr)) { $inheritedPiHome = $prevHomeStr }
                } catch { }
                try {
                    $candidateConfig = $existingConfig
                    $configModified = $false
                    if (($AllowProviders -and $AllowProviders.Count -gt 0) -or $ClearAllowProviders -or $PiHome) {
                        $nextHome = if ($PiHome) { Resolve-PiHome $PiHome } else { [string](Get-Property $existingConfig 'piHome') }
                        [string[]] $nextAllowed = if ($ClearAllowProviders) { @() } elseif ($AllowProviders -and $AllowProviders.Count -gt 0) { Get-NormalizedAllowedProviders $AllowProviders } else { Get-NormalizedAllowedProviders (Get-Property $existingConfig 'allowedProviders') }
                        $prevPairId = [string](Get-Property $existingConfig 'pairId')
                        $nextScope = if ($nextHome -eq [string](Get-Property $existingConfig 'piHome') -and -not [string]::IsNullOrWhiteSpace([string](Get-Property $existingConfig 'stateScope'))) {
                            [string](Get-Property $existingConfig 'stateScope')
                        } else {
                            Get-StateScopeKey $origin $nextHome $prevPairId
                        }
                        $candidateConfig = [pscustomobject]@{
                            version = 1
                            mode = $SelectedMode
                            origin = $origin
                            tokenProtected = [string](Get-Property $existingConfig 'tokenProtected')
                            piHome = $nextHome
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
                    if ($configModified) {
                        Write-ConnectorFile $existingPath (ConvertTo-Json -InputObject $candidateConfig -Compress -Depth 6) $false
                    }
                    if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                        Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
                    }
                    $taskRegistered = $false
                    if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
                        try {
                            $taskRegistered = Register-PiSyncTask $SelectedMode $installedScript $IntervalMinutes
                        } catch {
                            Write-Warning "自动注册 Windows 计划任务失败（不影响本次同步）：$($_.Exception.Message)"
                        }
                    }
                    $msg = if ($taskRegistered) { "检测到本机已配对，已自动更新脚本、注册每 $IntervalMinutes 分钟静默定时任务并完成同步（免重配密钥）" } else { '检测到本机已配对，已自动更新脚本并完成同步（免重配密钥）' }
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
    [string[]] $allowedProviders = if ($ClearAllowProviders) {
        @()
    } elseif ($AllowProviders -and $AllowProviders.Count -gt 0) {
        Get-NormalizedAllowedProviders $AllowProviders
    } elseif ((-not $ForceRePair) -and $inheritedAllowedProviders.Count -gt 0) {
        $inheritedAllowedProviders
    } else {
        @()
    }
    $pairId = [Guid]::NewGuid().ToString('N')
    $scopeKey = ''
    $scan = $null
    if ($SelectedMode -eq 'local') {
        $effectivePiHome = if ($PiHome) { $PiHome } elseif ((-not $ForceRePair) -and $inheritedPiHome) { $inheritedPiHome } else { $null }
        $resolvedHome = Resolve-PiHome $effectivePiHome
        $scopeKey = Get-StateScopeKey $origin $resolvedHome $pairId
        Write-Host "正在扫描本机 Pi Agent 会话日志（$resolvedHome）…"
        # Preview scan before prompting for token.
        $scan = Get-PiUsageScan $resolvedHome $allowedProviders $script:WindowDays $null
        if (-not $scan.scanComplete) {
            throw 'Pi Agent 本地会话目录存在无法读取的文件，为避免上传残缺统计，已取消配对。请关闭占用后重试。'
        }
        $costText = if ($null -ne $scan.summary.estimatedCostWindowUsd) { "，近 $($script:WindowDays) 天本地定价估算 `$$([Math]::Round([double]$scan.summary.estimatedCostWindowUsd, 2))" } else { '' }
        $allowText = if ($allowedProviders.Count -gt 0) { "白名单 [$($allowedProviders -join ', ')] " } else { '全部渠道 ' }
        Write-Host "扫描完成：共 $($scan.summary.sessionsScanned) 个会话，${allowText}纳入 $($scan.summary.sessionsIncluded) 个，聚合 $($scan.rows.Count) 行${costText}（对话正文不出本机）。"
        if ($scan.summary.sessionsIgnored -gt 0) {
            $ignoredSummary = ($scan.summary.ignoredProviders | ForEach-Object { "$($_.provider)($($_.sessions))" }) -join ', '
            Write-Host "已按白名单忽略 $($scan.summary.sessionsIgnored) 个会话（防与中转站重算）：$ignoredSummary" -ForegroundColor Yellow
        }
    } else {
        $scan = Get-MockScan
    }

    Write-Host "用量快照将上传至 $origin"
    $secureInput = Read-Host '请粘贴该爱之家账号的 Pi Agent 上传密钥（输入隐藏）' -AsSecureString
    $protectedToken = ConvertFrom-SecureString $secureInput
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureInput)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secureInput.Dispose() }
    if ($token -notmatch $script:TokenPattern) {
        $token = $null
        throw '上传密钥格式无效（应为 aiw_pi_ 开头）。请在爱之家页面重新生成并复制完整密钥。'
    }

    $settings = @{
        version = 1
        mode = $SelectedMode
        origin = $origin
        tokenProtected = $protectedToken
        piHome = $resolvedHome
        allowedProviders = $allowedProviders
        pairId = $pairId
        stateScope = $scopeKey
    }
    $pairLock = $null
    $pairLockAcquired = $false
    if ($SelectedMode -eq 'local') {
        $null = New-Item -ItemType Directory -Path $installDirectory -Force
        Protect-FileAcl $installDirectory
        $pairLock = Enter-SyncLock $SelectedMode $true
        if ($pairLock -is [bool] -and $pairLock -eq $false) {
            $token = $null
            throw '另一个 Pi Agent 同步进程正在运行，请稍后重试配对。'
        }
        $pairLockAcquired = ($pairLock -is [IDisposable])
    }
    try {
        if (-not $ForceRePair) {
            $nowHasSettings = Test-Path -LiteralPath $existingPath -PathType Leaf
            $nowSettingsTicks = if ($nowHasSettings) { try { [long](Get-Item -LiteralPath $existingPath -ErrorAction Stop).LastWriteTimeUtc.Ticks } catch { 0L } } else { 0L }
            if ($nowHasSettings -ne $hadSettingsAtEntry -or $nowSettingsTicks -ne $entrySettingsTicks) {
                throw '等待输入密钥期间检测到另一个配置进程已更新本机配对，为避免覆盖最新配置已中止；如需强制覆盖请加 -ForceRePair。'
            }
        }
        # Re-scan after acquiring the lock so sampledAt reflects current disk state rather than pre-prompt data.
        if ($SelectedMode -eq 'local') {
            $scan = Get-PiUsageScan $resolvedHome $allowedProviders $script:WindowDays $null
            if (-not $scan.scanComplete) {
                throw 'Pi Agent 本地会话目录存在无法读取的文件，为避免上传残缺统计，已取消配对。请关闭占用后重试。'
            }
        }
        # Verify token and upload before persisting local pairing.
        $receipt = Send-Snapshot $SelectedMode ([pscustomobject]$settings) $token $scan $false $pairLockAcquired
        if ($receipt.status -ne 'stored') {
            throw "服务端未接收首次同步快照（status=$($receipt.status)），请重试配对。"
        }
        $token = $null

        $null = New-Item -ItemType Directory -Path $installDirectory -Force
        Protect-FileAcl $installDirectory
        if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
            Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
        }
        Write-ConnectorFile (Get-SettingsPath $SelectedMode) (ConvertTo-Json -InputObject $settings -Compress -Depth 6) $false
    } finally {
        $token = $null
        if ($pairLock -is [IDisposable]) { $pairLock.Dispose() }
    }

    if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
        try {
            $null = Register-PiSyncTask $SelectedMode $installedScript $IntervalMinutes
        } catch {
            Write-Warning "自动注册 Windows 计划任务失败（不影响已保存的配对）：$($_.Exception.Message)"
        }
    }
    Write-Host "配置完成！上传回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
    Write-Host '请刷新爱之家网页查看 Pi Agent 用量、总览与全站模型调用榜；后续将由 Windows 计划任务后台自动同步。'
}

function Show-Status([string] $SelectedMode) {
    $paired = $false
    $cfgHome = $null
    $cfgAllowed = $null
    $cfgScope = ''
    try {
        $cfg = Get-Configuration $SelectedMode
        $paired = $true
        $cfgHome = [string](Get-Property $cfg 'piHome')
        $cfgAllowed = Get-Property $cfg 'allowedProviders'
        $cfgScope = Resolve-ConfigScopeKey $cfg
    } catch { }
    $targetHome = if ($PiHome) { $PiHome } elseif (-not $ForceRePair) { $cfgHome } else { $null }
    $targetAllowed = if ($ClearAllowProviders) { @() } elseif ($AllowProviders -and $AllowProviders.Count -gt 0) { $AllowProviders } elseif (-not $ForceRePair) { $cfgAllowed } else { @() }
    $resolved = Resolve-PiHome $targetHome
    $scan = Get-PiUsageScan $resolved (Get-NormalizedAllowedProviders $targetAllowed) $script:WindowDays (Get-CachePath $SelectedMode $cfgScope)
    $summary = @{
        paired = $paired
        home = $resolved
        firstDate = $scan.firstDate
        rows = $scan.rows.Count
        filesCached = $scan.filesCached
        summary = $scan.summary
    }
    Write-Host ($summary | ConvertTo-Json -Depth 6)
}

function Install-TaskAndSync([string] $SelectedMode) {
    $null = Get-Configuration $SelectedMode
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-pi-sync.ps1'
    if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
        Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
    }
    $taskRegistered = $false
    try {
        $taskRegistered = Register-PiSyncTask $SelectedMode $installedScript $IntervalMinutes
    } catch {
        Write-Warning "自动注册 Windows 计划任务失败（仍会继续本次同步）：$($_.Exception.Message)"
    }
    $receipt = Invoke-Sync $SelectedMode
    $statusText = if ($taskRegistered) { '已完成升级、注册定时任务并同步' } else { '已更新脚本并完成本次同步' }
    Write-Host "${statusText}。回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
}

try {
    switch ($Action) {
        'setup' { Setup-Connector $Mode $WorkbenchUrl }
        'sync' {
            try {
                $receipt = Invoke-Sync $Mode ([bool]$Quiet) | ConvertTo-Json -Compress -Depth 6
                if (-not $Quiet) { Write-Host $receipt }
            } catch {
                if ($Quiet) { exit 1 }
                throw
            }
        }
        'status' { Show-Status $Mode }
        'install-task' { Install-TaskAndSync $Mode }
        'uninstall-task' { Unregister-PiSyncTask $Mode }
    }
} catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}