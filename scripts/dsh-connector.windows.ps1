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

    [string] $DshHome,

    [string[]] $AllowProviders,

    [int] $IntervalMinutes = 30,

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

function Get-WatermarkPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "$SelectedMode-state.json"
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
    return ,([string[]]$list.ToArray())
}

function Get-LongProp($Object, [string] $Name) {
    $val = Get-Property $Object $Name
    if ($null -eq $val) { return 0L }
    $dbl = 0.0
    if ([double]::TryParse([string]$val, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$dbl) -and -not [double]::IsNaN($dbl) -and -not [double]::IsInfinity($dbl) -and $dbl -gt 0) {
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

function Read-WatermarkState([string] $SelectedMode) {
    $path = Get-WatermarkPath $SelectedMode
    $empty = @{
        version = 1
        sessions = @{}
        daily = @{}
    }
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $empty }
    try {
        $raw = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)) -ErrorAction Stop
        $sessions = @{}
        $rawSessions = Get-Property $raw 'sessions'
        if ($null -ne $rawSessions) {
            foreach ($prop in $rawSessions.PSObject.Properties) {
                $val = $prop.Value
                $sessions[$prop.Name] = @{
                    steps = Get-LongProp $val 'steps'
                    uncachedInputTokens = Get-LongProp $val 'uncachedInputTokens'
                    cachedInputTokens = Get-LongProp $val 'cachedInputTokens'
                    cacheWriteTokens = Get-LongProp $val 'cacheWriteTokens'
                    outputTokens = Get-LongProp $val 'outputTokens'
                    provider = (Get-CleanLabel (Get-Property $val 'provider') 'unknown' 64).ToLowerInvariant()
                    model = Get-CleanLabel (Get-Property $val 'model') 'unknown' 80
                    lastSeenAt = [string](Get-Property $val 'lastSeenAt')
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
            version = 1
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

function Get-DshUsageScan([string] $ResolvedHome, [string] $SelectedMode, [string[]] $AllowedProviders, [int] $WindowDays) {
    $nowUtc = [DateTimeOffset]::UtcNow
    $nowIso = $nowUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
    $today = Get-BeijingDateFromUtc $nowUtc
    $minDate = $nowUtc.AddHours(8).AddDays(-($WindowDays - 1)).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)

    $allowed = Get-NormalizedAllowedProviders $AllowedProviders
    $allowedSet = @{}
    foreach ($p in $allowed) { $allowedSet[$p] = $true }

    $prevState = Read-WatermarkState $SelectedMode
    $nextSessions = @{}
    foreach ($k in $prevState.sessions.Keys) {
        $nextSessions[$k] = $prevState.sessions[$k]
    }
    $dailyMap = @{}
    foreach ($k in $prevState.daily.Keys) {
        $row = $prevState.daily[$k]
        if ($row.date -lt $minDate -or $row.date -gt $today) { continue }
        if (-not $allowedSet.ContainsKey($row.provider)) { continue }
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
        $sessionId = [IO.Path]::GetFileNameWithoutExtension($file.Name)

        $watermark = @{
            steps = $steps
            uncachedInputTokens = $uncached
            cachedInputTokens = $cacheRead
            cacheWriteTokens = $cacheWrite
            outputTokens = $output
            provider = $provider
            model = $model
            lastSeenAt = $nowIso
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

        if ($null -eq $prev) {
            $lastPromptMs = Get-LongProp $metaNode 'lastPromptAt'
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
            $costCny = Get-DeepSeekOfficialCostCny $provider $model $dUncached $dCacheRead $dOutput $nowUtc
            Add-DailyDelta $dailyMap $today $provider $model $dSteps $dUncached $dCacheRead $dCacheWrite $dOutput $costCny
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
            $null = $rows.Add($row)
            $nextDaily[$k] = $row
        }
    }

    $emittedRows = $rows.ToArray()
    if ($emittedRows.Count -gt 400) {
        $emittedRows = @($emittedRows[($emittedRows.Count - 400)..($emittedRows.Count - 1)])
    }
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
            version = 1
            sessions = $nextSessions
            daily = $nextDaily
        }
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

function Get-PlainToken($Config) {
    try { $secure = ConvertTo-SecureString ([string]$Config.tokenProtected) -ErrorAction Stop }
    catch { throw '无法解锁本机上传密钥，请使用最初配置此电脑的 Windows 账号运行。' }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
    if ($token -notmatch $script:TokenPattern) { throw '本机上传密钥格式错误，请在爱之家重新生成。' }
    return $token
}

function Register-DshSyncTask([string] $SelectedMode, [string] $InstalledScript, [int] $Minutes) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return $false }
    $clamped = [Math]::Max(5, [Math]::Min(120, $Minutes))
    $taskName = Get-TaskName $SelectedMode
    $psExe = [IO.Path]::Combine($env:WINDIR, 'System32\WindowsPowerShell\v1.0\powershell.exe')
    if (-not [IO.File]::Exists($psExe)) {
        $psExe = [IO.Path]::Combine($PSHOME, 'powershell.exe')
    }
    try { Unblock-File -LiteralPath $InstalledScript -ErrorAction SilentlyContinue } catch { }
    $workDir = [IO.Path]::GetDirectoryName($InstalledScript)
    $argStr = "-NoLogo -NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File `"$InstalledScript`" -Action sync -Mode $SelectedMode -Quiet"

    $service = New-Object -ComObject 'Schedule.Service'
    $service.Connect()
    $rootFolder = $service.GetFolder('\')
    $taskDef = $service.NewTask(0)
    $taskDef.RegistrationInfo.Description = 'AI Workbench DeepSeek Harness local usage periodic sync'
    $taskDef.Principal.LogonType = 3
    $taskDef.Settings.Enabled = $true
    $taskDef.Settings.Hidden = $true
    $taskDef.Settings.DisallowStartIfOnBatteries = $false
    $taskDef.Settings.StopIfGoingOnBatteries = $false
    $taskDef.Settings.StartWhenAvailable = $true
    $taskDef.Settings.MultipleInstances = 2
    $taskDef.Settings.ExecutionTimeLimit = 'PT5M'

    $trigger = $taskDef.Triggers.Create(1)
    $trigger.StartBoundary = [DateTime]::Now.AddMinutes(1).ToString('yyyy-MM-ddTHH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
    $trigger.Enabled = $true
    $trigger.Repetition.Interval = "PT${clamped}M"
    $trigger.Repetition.StopAtDurationEnd = $false

    $action = $taskDef.Actions.Create(0)
    $action.Path = $psExe
    $action.Arguments = $argStr
    $action.WorkingDirectory = $workDir

    # 6 = TASK_CREATE_OR_UPDATE, 3 = TASK_LOGON_INTERACTIVE_TOKEN (no admin required)
    $null = $rootFolder.RegisterTaskDefinition($taskName, $taskDef, 6, $null, $null, 3)
    Write-Host "已注册 Windows 计划任务 '$taskName'（每 $clamped 分钟后台静默同步 DeepSeek Harness 用量）。" -ForegroundColor Green
    return $true
}

function Unregister-DshSyncTask([string] $SelectedMode) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
    $taskName = Get-TaskName $SelectedMode
    try {
        $service = New-Object -ComObject 'Schedule.Service'
        $service.Connect()
        $service.GetFolder('\').DeleteTask($taskName, 0)
        Write-Host "已移除 Windows 计划任务 '$taskName'。"
    } catch { }
}

function Persist-WatermarkState([string] $SelectedMode, $NextState) {
    if ($null -eq $NextState) { return }
    $installDirectory = Get-InstallDirectory
    if (-not (Test-Path -LiteralPath $installDirectory -PathType Container)) {
        $null = New-Item -ItemType Directory -Path $installDirectory -Force
        Protect-FileAcl $installDirectory
    }
    Write-ConnectorFile (Get-WatermarkPath $SelectedMode) (ConvertTo-Json -InputObject $NextState -Compress -Depth 8) $false
}

function Send-Snapshot([string] $SelectedMode, $Config, [string] $Token, $PreScanned = $null) {
    $now = [DateTimeOffset]::UtcNow
    $device = Get-DeviceInfo
    $scan = $PreScanned
    if ($null -eq $scan) {
        if ($SelectedMode -eq 'mock') {
            $scan = Get-MockScan
        } else {
            $homeDir = Resolve-DshHome ([string](Get-Property $Config 'dshHome'))
            $allowed = Get-NormalizedAllowedProviders (Get-Property $Config 'allowedProviders')
            $scan = Get-DshUsageScan $homeDir $SelectedMode $allowed $script:WindowDays
        }
    }

    $payloadObj = @{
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
    }
    if ($scan.rows.Count -gt 0) {
        $payloadObj.usage = @($scan.rows)
    }

    $body = ConvertTo-Json -InputObject $payloadObj -Compress -Depth 12
    $uri = (Get-WorkbenchOrigin ([string]$Config.origin)) + $script:ReportPath
    $headers = @{ Authorization = "Bearer $Token" }
    $bodyBytes = [Text.Encoding]::UTF8.GetBytes($body)
    try {
        $receipt = Invoke-RestMethod -UseBasicParsing -Method Post -Uri $uri -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bodyBytes -TimeoutSec 15 -MaximumRedirection 0 -ErrorAction Stop
        $receiptStatus = Get-Property $receipt 'status'
        if ($receiptStatus -notin @('stored', 'ignored')) { throw '爱之家返回了无法识别的收件状态。' }
        if ($SelectedMode -eq 'local' -and $null -ne $scan.nextState) {
            Persist-WatermarkState $SelectedMode $scan.nextState
        }
        return @{
            status = $receiptStatus
            rows = $scan.rows.Count
            sessionsScanned = $scan.summary.sessionsScanned
            sessionsIncluded = $scan.summary.sessionsIncluded
            sessionsIgnored = $scan.summary.sessionsIgnored
            sampledAt = $payloadObj.sampledAt
        }
    } catch {
        $status = 0
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        if ($status -eq 401) { throw '爱之家拒绝了上传密钥。请检查密钥是否已撤销或重新生成。' }
        if ($status -eq 400) { throw '爱之家拒绝了快照。请检查电脑系统时间与同步模式。' }
        if ($status -eq 404) { throw '找不到 DeepSeek Harness 上报接口。请确认站点已启用 AIW_DSH_CONNECTOR_ENABLED=true。' }
        if ($status -eq 429) { throw '上报过于频繁，请稍后再试。' }
        if ($status -ge 300 -and $status -lt 400) { throw '上传请求被重定向，请确认使用 HTTPS 根地址。' }
        throw '无法上传 DeepSeek Harness 用量快照。请检查网络、站点地址或上传密钥后重试。'
    }
}

function Invoke-Sync([string] $SelectedMode) {
    if ($DryRun) {
        $scan = if ($SelectedMode -eq 'mock') { Get-MockScan } else {
            $cfgHome = $null
            $cfgAllowed = $null
            try {
                $cfg = Get-Configuration $SelectedMode
                $cfgHome = [string](Get-Property $cfg 'dshHome')
                $cfgAllowed = Get-Property $cfg 'allowedProviders'
            } catch { }
            $targetHome = if ($DshHome) { $DshHome } else { $cfgHome }
            $targetAllowed = if ($AllowProviders -and $AllowProviders.Count -gt 0) { $AllowProviders } else { $cfgAllowed }
            $resolved = Resolve-DshHome $targetHome
            Get-DshUsageScan $resolved $SelectedMode (Get-NormalizedAllowedProviders $targetAllowed) $script:WindowDays
        }
        return @{
            dryRun = $true
            summary = $scan.summary
            rows = $scan.rows.Count
            usage = $scan.rows
        }
    }
    $config = Get-Configuration $SelectedMode
    $token = Get-PlainToken $config
    try { return Send-Snapshot $SelectedMode $config $token }
    finally { $token = $null }
}

function Setup-Connector([string] $SelectedMode, [string] $SiteUrl) {
    $origin = Get-WorkbenchOrigin $SiteUrl
    Test-WorkbenchConnection $origin
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-dsh-sync.ps1'

    # Already paired for the same origin: upgrade script, refresh scheduled task, and sync without re-entering token.
    $existingPath = Get-SettingsPath $SelectedMode
    if (Test-Path -LiteralPath $existingPath -PathType Leaf) {
        $existingOrigin = $null
        $existingConfig = $null
        try {
            $existingConfig = Get-Configuration $SelectedMode
            $existingOrigin = [string](Get-Property $existingConfig 'origin')
        } catch { }
        if ($existingOrigin -eq $origin) {
            try {
                if (($AllowProviders -and $AllowProviders.Count -gt 0) -or $DshHome) {
                    $updatedSettings = @{
                        version = 1
                        mode = $SelectedMode
                        origin = $origin
                        tokenProtected = [string](Get-Property $existingConfig 'tokenProtected')
                        dshHome = if ($DshHome) { Resolve-DshHome $DshHome } else { [string](Get-Property $existingConfig 'dshHome') }
                        allowedProviders = @(if ($AllowProviders -and $AllowProviders.Count -gt 0) { Get-NormalizedAllowedProviders $AllowProviders } else { Get-NormalizedAllowedProviders (Get-Property $existingConfig 'allowedProviders') })
                    }
                    Write-ConnectorFile $existingPath (ConvertTo-Json -InputObject $updatedSettings -Compress -Depth 6) $false
                }
                if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                    Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
                }
                $receipt = Invoke-Sync $SelectedMode
                $taskRegistered = $false
                if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
                    try {
                        $taskRegistered = Register-DshSyncTask $SelectedMode $installedScript $IntervalMinutes
                    } catch {
                        Write-Warning "自动注册 Windows 计划任务失败（不影响本次同步）：$($_.Exception.Message)"
                    }
                }
                $msg = if ($taskRegistered) { "检测到本机已配对，已自动更新脚本、注册每 $IntervalMinutes 分钟定时任务并完成同步（免重配密钥）" } else { '检测到本机已配对，已自动更新脚本并完成同步（免重配密钥）' }
                Write-Host "${msg}。回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
                return
            } catch {
                Write-Warning "本机已有配对但自动同步未通过（$($_.Exception.Message)），将转为重新配对。"
            }
        }
    }

    $resolvedHome = $null
    $allowedProviders = Get-NormalizedAllowedProviders $AllowProviders
    $scan = $null
    if ($SelectedMode -eq 'local') {
        $resolvedHome = Resolve-DshHome $DshHome
        Write-Host "正在扫描本机 DeepSeek Harness 用量缓存（$resolvedHome）…"
        $scan = Get-DshUsageScan $resolvedHome $SelectedMode $allowedProviders $script:WindowDays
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
    }
    # Verify token and upload before persisting local pairing.
    $receipt = Send-Snapshot $SelectedMode ([pscustomobject]$settings) $token $scan
    $token = $null

    $null = New-Item -ItemType Directory -Path $installDirectory -Force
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
    Write-Host "配置完成！上传回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
    Write-Host '请刷新爱之家网页查看 DeepSeek Harness 用量、总览与全站模型调用榜；后续将由 Windows 计划任务后台自动同步。'
}

function Show-Status([string] $SelectedMode) {
    $paired = $false
    $cfgHome = $null
    $cfgAllowed = $null
    try {
        $cfg = Get-Configuration $SelectedMode
        $paired = $true
        $cfgHome = [string](Get-Property $cfg 'dshHome')
        $cfgAllowed = Get-Property $cfg 'allowedProviders'
    } catch { }
    $targetHome = if ($DshHome) { $DshHome } else { $cfgHome }
    $targetAllowed = if ($AllowProviders -and $AllowProviders.Count -gt 0) { $AllowProviders } else { $cfgAllowed }
    $resolved = Resolve-DshHome $targetHome
    $scan = Get-DshUsageScan $resolved $SelectedMode (Get-NormalizedAllowedProviders $targetAllowed) $script:WindowDays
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
    if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
        Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
    }
    $taskRegistered = $false
    try {
        $taskRegistered = Register-DshSyncTask $SelectedMode $installedScript $IntervalMinutes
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
                $receipt = Invoke-Sync $Mode | ConvertTo-Json -Compress -Depth 6
                if (-not $Quiet) { Write-Host $receipt }
            } catch {
                if ($Quiet) { exit 0 }
                throw
            }
        }
        'status' { Show-Status $Mode }
        'install-task' { Install-TaskAndSync $Mode }
        'uninstall-task' { Unregister-DshSyncTask $Mode }
    }
} catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}
