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

    [string] $WorkbuddyHome,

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

$script:ReportPath = '/api/workbuddy-connector/snapshots'
$script:TokenPattern = '^aiw_wb_[A-Za-z0-9_-]{43}$'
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
    return Join-Path $env:LOCALAPPDATA 'AI Workbench\WorkBuddy Usage'
}

function Get-SettingsPath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "$SelectedMode.json"
}

function Get-UsageCachePath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "usage-cache-$SelectedMode.json"
}

function Get-SyncStatePath([string] $SelectedMode) {
    return Join-Path (Get-InstallDirectory) "sync-state-$SelectedMode.json"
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
        $safe = ([string]$Message) -replace 'aiw_wb_[A-Za-z0-9_-]+', '[REDACTED]' -replace 'Bearer\s+\S+', 'Bearer [REDACTED]' -replace '[\r\n]+', ' '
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

function Try-ParseUtcIso($Value) {
    if (-not ($Value -is [string]) -or [string]::IsNullOrWhiteSpace($Value)) { return $null }
    $parsed = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsed)) {
        return $parsed.ToUniversalTime()
    }
    return $null
}

function Read-SyncState([string] $SelectedMode) {
    $path = Get-SyncStatePath $SelectedMode
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    try { return ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)) -ErrorAction Stop }
    catch { return $null }
}

function Write-SyncState([string] $SelectedMode, $StateObj) {
    try {
        $dir = Get-InstallDirectory
        if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return }
        Write-ConnectorFile (Get-SyncStatePath $SelectedMode) (ConvertTo-Json -InputObject $StateObj -Compress -Depth 6) $false
    } catch { }
}

function Get-WorkbuddyPayloadFingerprint($Quota, $Rows) {
    $sb = [Text.StringBuilder]::new()
    $ct = Get-Property $Quota 'creditsToday'
    $cw = Get-Property $Quota 'creditsWindow'
    $ctx = Get-Property $Quota 'contextTokens'
    $ctStr = if ($null -ne $ct) { ([double]$ct).ToString('0.####', [Globalization.CultureInfo]::InvariantCulture) } else { '' }
    $cwStr = if ($null -ne $cw) { ([double]$cw).ToString('0.####', [Globalization.CultureInfo]::InvariantCulture) } else { '' }
    $ctxStr = if ($null -ne $ctx) { [string]([long]$ctx) } else { '' }
    $null = $sb.Append("q=$ctStr|$cwStr|$ctxStr`n")
    $sorted = @($Rows | Sort-Object { [string](Get-Property $_ 'date') }, { [string](Get-Property $_ 'model') })
    foreach ($r in $sorted) {
        $rc = Get-Property $r 'credits'
        $rcStr = if ($null -ne $rc) { ([double]$rc).ToString('0.####', [Globalization.CultureInfo]::InvariantCulture) } else { '' }
        $null = $sb.Append([string](Get-Property $r 'date')).Append('|')
        $null = $sb.Append([string](Get-Property $r 'model')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'requests')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'inputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'cachedInputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'outputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'reasoningOutputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'totalTokens')).Append('|')
        $null = $sb.Append($rcStr).Append("`n")
    }
    return Get-Sha256Hex ($sb.ToString())
}

function Get-TaskName([string] $SelectedMode) {
    if ($SelectedMode -eq 'local') { return 'AIWorkbenchWorkBuddyUsageSync' }
    return "AIWorkbenchWorkBuddyUsageSync-$SelectedMode"
}

function Get-DeviceInfo {
    $rawHost = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { [Environment]::MachineName }
    $clean = ([string]$rawHost).ToLowerInvariant() -replace '[^a-z0-9._-]+', '-'
    $clean = $clean.Trim('-')
    if (-not $clean) { $clean = 'host' }
    $id = "wb-$clean"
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

function Resolve-WorkbuddyHome([string] $ExplicitPath) {
    $candidate = $null
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        $candidate = $ExplicitPath.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:WORKBUDDY_HOME)) {
        $candidate = $env:WORKBUDDY_HOME.Trim()
    } else {
        $candidate = Join-Path $HOME '.workbuddy'
    }
    if (-not (Test-Path -LiteralPath $candidate -PathType Container)) {
        throw "找不到 WorkBuddy 数据目录：$candidate（如安装了自定义目录，请加 -WorkbuddyHome 参数或设置 WORKBUDDY_HOME 环境变量）。"
    }
    return (Resolve-Path -LiteralPath $candidate).Path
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

function Try-ParseBoundedContextTokens($RawValue) {
    if ($null -eq $RawValue) { return $null }
    $str = ([string]$RawValue).Trim()
    if (-not $str) { return $null }
    $parsedLong = 0L
    if ([long]::TryParse($str, [Globalization.NumberStyles]::Integer, [Globalization.CultureInfo]::InvariantCulture, [ref]$parsedLong)) {
        if ($parsedLong -ge 0L -and $parsedLong -le 10000000000L) { return $parsedLong }
        return $null
    }
    $dbl = 0.0
    if ([double]::TryParse($str, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$dbl) -and -not [double]::IsNaN($dbl) -and -not [double]::IsInfinity($dbl) -and $dbl -ge 0.0 -and $dbl -le 10000000000.0) {
        return [long][Math]::Truncate($dbl)
    }
    return $null
}

function Get-DoubleProp($Object, [string] $Name) {
    $val = Get-Property $Object $Name
    if ($null -eq $val) { return 0.0 }
    $dbl = 0.0
    if ([double]::TryParse([string]$val, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$dbl) -and -not [double]::IsNaN($dbl) -and -not [double]::IsInfinity($dbl) -and $dbl -gt 0) {
        return $dbl
    }
    return 0.0
}

function Get-SumDetailProp($Items, [string] $PropName) {
    if ($null -eq $Items) { return 0L }
    $sum = 0L
    foreach ($item in @($Items)) {
        $sum += Get-LongProp $item $PropName
    }
    return $sum
}

function Get-NormalizedModel($ProviderData) {
    $raw = [string](Get-Property $ProviderData 'model')
    if ([string]::IsNullOrWhiteSpace($raw)) {
        $raw = [string](Get-Property $ProviderData 'requestModelName')
    }
    $clean = ($raw.Trim() -replace '[\p{Cc}\p{Cf}]', '')
    if ([string]::IsNullOrWhiteSpace($clean)) { return 'unknown' }
    if ($clean.Length -gt 80) { return $clean.Substring(0, 80) }
    return $clean
}

function Read-CachedWorkbuddyFileEntry($Entry) {
    $eventsList = [System.Collections.Generic.List[object]]::new()
    $creditsList = [System.Collections.Generic.List[object]]::new()
    $fileEvents = [int](Get-LongProp $Entry 'eventsScanned')
    $fileLatestCtxTs = -1L
    $rawCtxTs = Get-Property $Entry 'latestContextTs'
    if ($null -ne $rawCtxTs) {
        $parsedCtxTs = 0L
        if ([long]::TryParse([string]$rawCtxTs, [Globalization.NumberStyles]::Integer, [Globalization.CultureInfo]::InvariantCulture, [ref]$parsedCtxTs)) {
            $fileLatestCtxTs = $parsedCtxTs
        }
    }
    $fileCtxTok = Try-ParseBoundedContextTokens (Get-Property $Entry 'contextTokens')

    $rawEvents = Get-Property $Entry 'events'
    if ($null -ne $rawEvents) {
        foreach ($ce in @($rawEvents)) {
            if ($null -eq $ce) { continue }
            $eKey = [string](Get-Property $ce 'key')
            $eDate = [string](Get-Property $ce 'date')
            $eModel = [string](Get-Property $ce 'model')
            if (-not $eKey -or -not $eDate -or -not $eModel) { continue }
            $eventsList.Add([ordered]@{
                key = $eKey
                date = $eDate
                model = $eModel
                requests = Get-LongProp $ce 'requests'
                inputTokens = Get-LongProp $ce 'inputTokens'
                cachedInputTokens = Get-LongProp $ce 'cachedInputTokens'
                outputTokens = Get-LongProp $ce 'outputTokens'
                reasoningOutputTokens = Get-LongProp $ce 'reasoningOutputTokens'
                totalTokens = Get-LongProp $ce 'totalTokens'
                credit = Get-DoubleProp $ce 'credit'
            })
        }
    }
    $rawCreds = Get-Property $Entry 'creditEvents'
    if ($null -ne $rawCreds) {
        foreach ($cc in @($rawCreds)) {
            if ($null -eq $cc) { continue }
            $cDate = [string](Get-Property $cc 'date')
            if (-not $cDate) { continue }
            $creditsList.Add([ordered]@{
                date = $cDate
                credit = Get-DoubleProp $cc 'credit'
            })
        }
    }
    return @{
        eventsScanned = $fileEvents
        latestContextTs = $fileLatestCtxTs
        contextTokens = $fileCtxTok
        events = $eventsList.ToArray()
        creditEvents = $creditsList.ToArray()
        deferredDate = [string](Get-Property $Entry 'deferredDate')
        deferredMs = Get-LongProp $Entry 'deferredMs'
    }
}

function Get-WorkbuddyUsageScan([string] $HomeDir, [int] $LookbackDays = 31, [string] $CachePath = $null) {
    $utcNow = [DateTimeOffset]::UtcNow
    $nowMs = $utcNow.ToUnixTimeMilliseconds()
    $today = $utcNow.AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    $earliest = $utcNow.AddHours(8).AddDays(-($LookbackDays - 1)).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    $mtimeCutoff = $utcNow.AddDays(-($LookbackDays + 2)).UtcDateTime

    $prevFiles = @{}
    $cacheUsable = $false
    if ($CachePath -and (Test-Path -LiteralPath $CachePath -PathType Leaf)) {
        try {
            $rawCache = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($CachePath, [Text.Encoding]::UTF8)) -ErrorAction Stop
            $cVer = Get-LongProp $rawCache 'version'
            $cCutoff = [string](Get-Property $rawCache 'minDateCutoff')
            $rawFilesNode = Get-Property $rawCache 'files'
            if ($cVer -eq 2L -and $cCutoff -and $cCutoff -le $earliest -and $null -ne $rawFilesNode) {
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

    $nextFiles = @{}
    $cacheDirty = -not $cacheUsable
    $agg = [System.Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
    $creditsByDate = @{}
    $globalSeenRequests = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $filesScanned = 0
    $filesCached = 0
    $eventsScanned = 0
    $contextTokens = $null
    $latestContextTs = -1L
    $firstDate = $null
    $scanComplete = $true

    $projectsDir = Join-Path $HomeDir 'projects'
    if (Test-Path -LiteralPath $projectsDir -PathType Container) {
        $projectDirs = @()
        try {
            $projectDirs = @(Get-ChildItem -LiteralPath $projectsDir -Directory -ErrorAction Stop)
        } catch {
            $scanComplete = $false
        }
        foreach ($proj in $projectDirs) {
            $files = @()
            try {
                $files = @(Get-ChildItem -LiteralPath $proj.FullName -Filter '*.jsonl' -File -ErrorAction Stop | Where-Object { $_.Length -le 536870912 -and $_.LastWriteTimeUtc -ge $mtimeCutoff })
            } catch {
                $scanComplete = $false
                continue
            }
            foreach ($file in $files) {
                $filesScanned++
                $fileKey = $file.FullName.ToLowerInvariant()
                $mtimeTicksStr = [string]$file.LastWriteTimeUtc.Ticks
                $fileLen = [long]$file.Length

                $cachedEntry = if ($cacheUsable -and $prevFiles.ContainsKey($fileKey)) { $prevFiles[$fileKey] } else { $null }
                $hit = $false
                $fileEvents = 0
                $fileEventsList = @()
                $fileCreditsList = @()
                $fileLatestCtxTs = -1L
                $fileCtxTok = $null
                $fileDeferredDate = ''
                $fileDeferredMs = 0L

                if ($null -ne $cachedEntry) {
                    $cTicks = [string](Get-Property $cachedEntry 'mtimeTicks')
                    $cLen = Get-LongProp $cachedEntry 'length'
                    $cDefDate = [string](Get-Property $cachedEntry 'deferredDate')
                    $cDefMs = Get-LongProp $cachedEntry 'deferredMs'
                    $deferredReady = ($cDefDate -and $today -ge $cDefDate) -or ($cDefMs -gt 0L -and ($nowMs + 300000L) -ge $cDefMs)
                    if ($cTicks -eq $mtimeTicksStr -and $cLen -eq $fileLen -and -not $deferredReady) {
                        $hit = $true
                        $filesCached++
                        $restored = Read-CachedWorkbuddyFileEntry $cachedEntry
                        $fileEvents = $restored.eventsScanned
                        $fileLatestCtxTs = $restored.latestContextTs
                        $fileCtxTok = $restored.contextTokens
                        $fileEventsList = $restored.events
                        $fileCreditsList = $restored.creditEvents
                        $fileDeferredDate = $restored.deferredDate
                        $fileDeferredMs = $restored.deferredMs
                    }
                }

                $readOk = $hit
                if (-not $hit) {
                    $parsedEventsList = [System.Collections.Generic.List[object]]::new()
                    $fileCredits = @{}
                    $fileSeenRequests = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
                    $eventSeq = 0L
                    $stream = $null
                    $reader = $null
                    try {
                        $stream = [IO.FileStream]::new($file.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
                        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true)
                        while ($null -ne ($line = $reader.ReadLine())) {
                            if ([string]::IsNullOrWhiteSpace($line)) { continue }
                            if (-not $line.Contains('"type"')) { continue }
                            if (-not ($line.Contains('"model-usage"') -or $line.Contains('"credit-usage"') -or $line.Contains('"context-usage"') -or $line.Contains('"providerData"'))) { continue }

                            $entry = $null
                            try { $entry = ConvertFrom-Json -InputObject $line -ErrorAction Stop }
                            catch { continue }

                            $entryType = [string](Get-Property $entry 'type')
                            if ($entryType -notin @('model-usage', 'credit-usage', 'context-usage', 'message', 'function_call')) { continue }

                            $provider = Get-Property $entry 'providerData'
                            $usageObj = Get-Property $provider 'usage'
                            $rawUsage = Get-Property $provider 'rawUsage'
                            if ($null -eq $usageObj -and $null -eq $rawUsage -and $entryType -ne 'credit-usage' -and $entryType -ne 'context-usage') { continue }

                            $eventSeq++
                            $tsRaw = Get-Property $entry 'timestamp'
                            $tsDouble = 0.0
                            if ($null -eq $tsRaw -or -not [double]::TryParse([string]$tsRaw, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$tsDouble)) { continue }
                            $tsMs = [long][Math]::Truncate($tsDouble)
                            if ($tsMs -le 0L) { continue }
                            if ($tsMs -gt ($nowMs + 300000L)) {
                                if ($fileDeferredMs -eq 0L -or $tsMs -lt $fileDeferredMs) { $fileDeferredMs = $tsMs }
                                continue
                            }

                            $date = [DateTimeOffset]::FromUnixTimeMilliseconds($tsMs).AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                            if ($date -gt $today) {
                                if (-not $fileDeferredDate -or $date -lt $fileDeferredDate) { $fileDeferredDate = $date }
                                continue
                            }
                            if ($date -lt $earliest) { continue }

                            $fileEvents++

                            if ($entryType -eq 'context-usage') {
                                $ctxNum = Try-ParseBoundedContextTokens (Get-Property $entry 'contextTokens')
                                if ($null -ne $ctxNum -and $tsMs -ge $fileLatestCtxTs) {
                                    $fileLatestCtxTs = $tsMs
                                    $fileCtxTok = $ctxNum
                                }
                                continue
                            }

                            $creditVal = Get-DoubleProp $provider 'credit'
                            if ($creditVal -le 0.0 -and $null -ne $rawUsage) {
                                $creditVal = Get-DoubleProp $rawUsage 'credit'
                            }

                            if ($entryType -eq 'credit-usage') {
                                $prevCredit = if ($fileCredits.ContainsKey($date)) { [double]$fileCredits[$date] } else { 0.0 }
                                $fileCredits[$date] = $prevCredit + $creditVal
                                continue
                            }

                            $convReqId = [string](Get-Property $provider 'conversationRequestId')
                            if (-not [string]::IsNullOrWhiteSpace($convReqId)) {
                                $stepSeqVal = Get-Property $provider 'stepSeq'
                                $stepStr = if ($null -ne $stepSeqVal) { [string]$stepSeqVal } else { '0' }
                                $dedupeKey = "$convReqId|$stepStr"
                            } else {
                                $traceId = [string](Get-Property $provider 'traceId')
                                $msgId = [string](Get-Property $provider 'messageId')
                                if ([string]::IsNullOrWhiteSpace($msgId)) { $msgId = [string](Get-Property $entry 'id') }
                                if ([string]::IsNullOrWhiteSpace($msgId)) { $msgId = "file:$fileKey|line-$eventSeq" }
                                $dedupeKey = "$traceId|$msgId"
                            }
                            if (-not $fileSeenRequests.Add("$date|$dedupeKey")) { continue }

                            $inTok = Get-LongProp $usageObj 'inputTokens'
                            if ($inTok -eq 0L -and $null -ne $rawUsage) { $inTok = Get-LongProp $rawUsage 'prompt_tokens' }
                            $outTok = Get-LongProp $usageObj 'outputTokens'
                            if ($outTok -eq 0L -and $null -ne $rawUsage) { $outTok = Get-LongProp $rawUsage 'completion_tokens' }
                            $totTok = Get-LongProp $usageObj 'totalTokens'
                            if ($totTok -eq 0L -and $null -ne $rawUsage) { $totTok = Get-LongProp $rawUsage 'total_tokens' }
                            if ($totTok -lt ($inTok + $outTok)) { $totTok = $inTok + $outTok }

                            $cachedTok = Get-SumDetailProp (Get-Property $usageObj 'inputTokensDetails') 'cached_tokens'
                            if ($cachedTok -eq 0L -and $null -ne $rawUsage) { $cachedTok = Get-LongProp $rawUsage 'prompt_cache_hit_tokens' }
                            if ($cachedTok -gt $inTok) { $cachedTok = $inTok }

                            $reasonTok = Get-SumDetailProp (Get-Property $usageObj 'outputTokensDetails') 'reasoning_tokens'
                            if ($reasonTok -eq 0L -and $null -ne $rawUsage) {
                                $compDet = Get-Property $rawUsage 'completion_tokens_details'
                                $reasonTok = Get-LongProp $compDet 'reasoning_tokens'
                                if ($reasonTok -eq 0L) { $reasonTok = Get-LongProp $rawUsage 'completion_thinking_tokens' }
                            }
                            if ($outTok -gt 0L -and $reasonTok -gt $outTok) { $reasonTok = $outTok }

                            $reqs = 1L
                            $rawReqs = Get-Property $usageObj 'requests'
                            if ($null -ne $rawReqs) { $reqs = Get-LongProp $usageObj 'requests' }

                            $modelName = Get-NormalizedModel $provider
                            $parsedEventsList.Add([ordered]@{
                                key = $dedupeKey
                                date = $date
                                model = $modelName
                                requests = $reqs
                                inputTokens = $inTok
                                cachedInputTokens = $cachedTok
                                outputTokens = $outTok
                                reasoningOutputTokens = $reasonTok
                                totalTokens = $totTok
                                credit = $creditVal
                            })
                        }
                        $readOk = $true
                        $fileEventsList = $parsedEventsList.ToArray()
                        $fileCreditsList = @()
                        foreach ($cKey in $fileCredits.Keys) {
                            $fileCreditsList += [ordered]@{ date = $cKey; credit = [double]$fileCredits[$cKey] }
                        }
                        $cacheDirty = $true
                    } catch {
                        # Never cache partial/failed reads; keep prior cached entry (with old mtime/length) so next run retries.
                        $readOk = $false
                    } finally {
                        if ($null -ne $reader) { $reader.Dispose() }
                        elseif ($null -ne $stream) { $stream.Dispose() }
                    }
                }

                if ($readOk) {
                    $nextFiles[$fileKey] = [ordered]@{
                        mtimeTicks = $mtimeTicksStr
                        length = $fileLen
                        eventsScanned = $fileEvents
                        latestContextTs = $fileLatestCtxTs
                        contextTokens = $fileCtxTok
                        deferredDate = $fileDeferredDate
                        deferredMs = $fileDeferredMs
                        events = @($fileEventsList)
                        creditEvents = @($fileCreditsList)
                    }
                } elseif ($null -ne $cachedEntry) {
                    $restored = Read-CachedWorkbuddyFileEntry $cachedEntry
                    $fileEvents = $restored.eventsScanned
                    $fileLatestCtxTs = $restored.latestContextTs
                    $fileCtxTok = $restored.contextTokens
                    $fileEventsList = $restored.events
                    $fileCreditsList = $restored.creditEvents
                    $nextFiles[$fileKey] = [ordered]@{
                        mtimeTicks = [string](Get-Property $cachedEntry 'mtimeTicks')
                        length = Get-LongProp $cachedEntry 'length'
                        eventsScanned = $fileEvents
                        latestContextTs = $fileLatestCtxTs
                        contextTokens = $fileCtxTok
                        deferredDate = $restored.deferredDate
                        deferredMs = $restored.deferredMs
                        events = @($fileEventsList)
                        creditEvents = @($fileCreditsList)
                    }
                } else {
                    $fileEvents = 0
                    $fileEventsList = @()
                    $fileCreditsList = @()
                    $fileLatestCtxTs = -1L
                    $fileCtxTok = $null
                    $scanComplete = $false
                }

                $eventsScanned += $fileEvents
                if ($null -ne $fileCtxTok -and $fileLatestCtxTs -gt 0L -and $fileLatestCtxTs -le ($nowMs + 300000L)) {
                    $ctxDate = [DateTimeOffset]::FromUnixTimeMilliseconds($fileLatestCtxTs).AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                    if ($ctxDate -ge $earliest -and $ctxDate -le $today -and $fileLatestCtxTs -ge $latestContextTs) {
                        $latestContextTs = $fileLatestCtxTs
                        $contextTokens = $fileCtxTok
                    }
                }
                foreach ($fc in @($fileCreditsList)) {
                    if ($fc.date -lt $earliest -or $fc.date -gt $today) { continue }
                    if ($null -eq $firstDate -or $fc.date -lt $firstDate) { $firstDate = $fc.date }
                    $prevCredit = if ($creditsByDate.ContainsKey($fc.date)) { [double]$creditsByDate[$fc.date] } else { 0.0 }
                    $creditsByDate[$fc.date] = $prevCredit + [double]$fc.credit
                }
                foreach ($fe in @($fileEventsList)) {
                    if ($fe.date -lt $earliest -or $fe.date -gt $today) { continue }
                    if (-not $globalSeenRequests.Add([string]$fe.key)) { continue }
                    if ($null -eq $firstDate -or $fe.date -lt $firstDate) { $firstDate = $fe.date }
                    $evCredit = [double]$fe.credit
                    if ($evCredit -gt 0.0) {
                        $prevCredit = if ($creditsByDate.ContainsKey($fe.date)) { [double]$creditsByDate[$fe.date] } else { 0.0 }
                        $creditsByDate[$fe.date] = $prevCredit + $evCredit
                    }
                    $key = "$($fe.date)|$($fe.model)"
                    if (-not $agg.ContainsKey($key)) {
                        $agg[$key] = [ordered]@{
                            date = $fe.date
                            model = $fe.model
                            requests = 0L
                            inputTokens = 0L
                            cachedInputTokens = 0L
                            outputTokens = 0L
                            reasoningOutputTokens = 0L
                            totalTokens = 0L
                            credits = 0.0
                        }
                    }
                    $b = $agg[$key]
                    $b.requests += [long]$fe.requests
                    $b.inputTokens += [long]$fe.inputTokens
                    $b.cachedInputTokens += [long]$fe.cachedInputTokens
                    $b.outputTokens += [long]$fe.outputTokens
                    $b.reasoningOutputTokens += [long]$fe.reasoningOutputTokens
                    $b.totalTokens += [long]$fe.totalTokens
                    $b.credits += $evCredit
                }
            }
        }
    }

    if ($CachePath -and $scanComplete) {
        if (-not $cacheDirty -and $prevFiles.Count -ne $nextFiles.Count) {
            $cacheDirty = $true
        }
        if ($cacheDirty) {
            try {
                $cacheDir = [IO.Path]::GetDirectoryName($CachePath)
                if ($cacheDir -and (Test-Path -LiteralPath $cacheDir -PathType Container)) {
                    $cachePayload = [ordered]@{
                        version = 2
                        minDateCutoff = $earliest
                        files = $nextFiles
                    }
                    Write-ConnectorFile $CachePath (ConvertTo-Json -InputObject $cachePayload -Compress -Depth 8) $false
                }
            } catch { }
        }
    }

    $rows = [System.Collections.Generic.List[object]]::new()
    $sorted = @($agg.Values | Where-Object { $_.requests -gt 0L -or $_.totalTokens -gt 0L } | Sort-Object @{ Expression = { $_.date }; Descending = $true }, @{ Expression = { $_.totalTokens }; Descending = $true }, @{ Expression = { $_.model }; Descending = $false } | Select-Object -First 400)
    foreach ($r in $sorted) {
        $rowCredits = if ($r.credits -gt 0.0) { [Math]::Round([double]$r.credits, 4) } else { $null }
        $rowObj = [ordered]@{
            date = $r.date
            model = $r.model
            requests = [Math]::Min(1000000L, [long]$r.requests)
            inputTokens = [Math]::Min(10000000000L, [long]$r.inputTokens)
            cachedInputTokens = [Math]::Min(10000000000L, [long]$r.cachedInputTokens)
            outputTokens = [Math]::Min(10000000000L, [long]$r.outputTokens)
            reasoningOutputTokens = [Math]::Min(10000000000L, [long]$r.reasoningOutputTokens)
            totalTokens = [Math]::Min(10000000000L, [long]$r.totalTokens)
            credits = $rowCredits
        }
        $rows.Add($rowObj)
    }

    $windowCredits = 0.0
    foreach ($val in $creditsByDate.Values) { $windowCredits += [double]$val }
    $todayCredits = if ($creditsByDate.ContainsKey($today)) { [Math]::Round([double]$creditsByDate[$today], 4) } else { $null }
    $windowCreditsOut = if ($windowCredits -gt 0.0) { [Math]::Round($windowCredits, 4) } else { $null }

    return @{
        rows = $rows.ToArray()
        quota = [ordered]@{
            planLabel = $null
            creditsToday = $todayCredits
            creditsWindow = $windowCreditsOut
            windowDays = $LookbackDays
            contextTokens = $contextTokens
            contextWindow = $null
        }
        filesScanned = $filesScanned
        filesCached = $filesCached
        eventsScanned = $eventsScanned
        firstDate = $firstDate
        complete = $scanComplete
    }
}

function Get-MockScan {
    $today = [DateTimeOffset]::UtcNow.AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    return @{
        rows = @(@{
            date = $today
            model = 'deepseek-v4.1-flash'
            requests = 12L
            inputTokens = 240000L
            cachedInputTokens = 180000L
            outputTokens = 12000L
            reasoningOutputTokens = 2000L
            totalTokens = 252000L
            credits = 2.4
        })
        quota = @{
            planLabel = 'WorkBuddy 订阅（模拟）'
            creditsToday = 2.4
            creditsWindow = 2.4
            windowDays = $script:WindowDays
            contextTokens = 88000L
            contextWindow = 300000L
        }
        filesScanned = 0
        eventsScanned = 0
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
            if ([DateTime]::UtcNow -ge $deadline) { throw '另一个 WorkBuddy 同步安装/修复进程正在运行，请稍后重试。' }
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

function Set-WorkbuddyTaskSingleAction($TaskDef, [string] $ActionPath, [string] $ActionArgs, [string] $WorkDir, [switch] $ReplaceMatchingOnly) {
    if ($ReplaceMatchingOnly -and $TaskDef.Actions.Count -gt 0) {
        $matched = [System.Collections.Generic.List[object]]::new()
        for ($i = 1; $i -le $TaskDef.Actions.Count; $i++) {
            $act = $TaskDef.Actions.Item($i)
            if ($act.Type -eq 0 -and ("$($act.Path) $($act.Arguments)" -match '(?i)(ai-workbench-workbuddy-sync\.ps1|sync-(?:local|mock)\.(?:vbs|js))')) {
                $matched.Add($act)
            }
        }
        if ($matched.Count -eq 1) {
            $matched[0].Path = $ActionPath
            $matched[0].Arguments = $ActionArgs
            $matched[0].WorkingDirectory = $WorkDir
            return
        }
        throw "原有任务动作无法唯一识别 WorkBuddy 同步动作（匹配数=$($matched.Count)），已中止覆盖以保护自定义任务动作。"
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

function New-WorkbuddyTaskDefinition($Service, [string] $ActionPath, [string] $ActionArgs, [string] $WorkDir, [DateTime] $StartTime, [int] $IntervalMins, [bool] $Enabled) {
    $taskDef = $Service.NewTask(0)
    $taskDef.RegistrationInfo.Description = 'AI Workbench WorkBuddy local usage periodic sync'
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

    Set-WorkbuddyTaskSingleAction $taskDef $ActionPath $ActionArgs $WorkDir
    return $taskDef
}

function Register-WorkbuddySyncTask(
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
        Register-WorkbuddySyncTaskLocked $SelectedMode $InstalledScript $Minutes -PreserveSchedule:$PreserveSchedule -FailClosed:$FailClosed -SilentOutput:$SilentOutput -ProbeScript $ProbeScript -BeforeCommit $BeforeCommit
    }
}

function Register-WorkbuddySyncTaskLocked(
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
    $startTime = Get-StaggeredStartTime $clamped 2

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
            $probeDef = New-WorkbuddyTaskDefinition $service $tPath $tArgs $workDir $farFuture $clamped $true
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
            Set-WorkbuddyTaskSingleAction $finalDef $finalPath $finalArgs $workDir -ReplaceMatchingOnly
        } else {
            $finalDef = New-WorkbuddyTaskDefinition $service $finalPath $finalArgs $workDir $startTime $clamped $targetEnabled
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
            Write-Host "已注册 Windows 计划任务 '$taskName'（$schedLabel，通过 $selectedEngine 无窗增量同步 WorkBuddy 用量，零黑框）。" -ForegroundColor Green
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
        Set-WorkbuddyTaskSingleAction $fallbackDef $psExe $finalPsArgStr $workDir -ReplaceMatchingOnly
    } else {
        $fallbackDef = New-WorkbuddyTaskDefinition $service $psExe $finalPsArgStr $workDir $startTime $clamped $targetEnabled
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

function Unregister-WorkbuddySyncTask([string] $SelectedMode) {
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

function Send-Snapshot([string] $SelectedMode, $Config, [string] $Token, $PreScanned = $null, [bool] $Background = $false) {
    $now = [DateTimeOffset]::UtcNow
    $device = Get-DeviceInfo
    $scan = $PreScanned
    if ($null -eq $scan) {
        if ($SelectedMode -eq 'mock') {
            $scan = Get-MockScan
        } else {
            $homeDir = Resolve-WorkbuddyHome ([string](Get-Property $Config 'workbuddyHome'))
            $scan = Get-WorkbuddyUsageScan $homeDir $script:WindowDays (Get-UsageCachePath $SelectedMode)
            if ($scan.ContainsKey('complete') -and -not $scan.complete) {
                throw 'WorkBuddy 本地会话目录存在无法读取的文件，为避免覆盖服务端已有统计，已取消本次上报，稍后将自动重试。'
            }
        }
    }

    $payloadHash = ''
    if ($SelectedMode -eq 'local') {
        $payloadHash = Get-WorkbuddyPayloadFingerprint $scan.quota $scan.rows
        if ($Background -and $null -eq $PreScanned) {
            $prevState = Read-SyncState $SelectedMode
            if ($null -ne $prevState) {
                $lastHash = [string](Get-Property $prevState 'lastPayloadHash')
                $lastUploaded = Try-ParseUtcIso (Get-Property $prevState 'lastUploadedUtc')
                if ($payloadHash -eq $lastHash -and $null -ne $lastUploaded -and ($now - $lastUploaded).TotalMinutes -lt 30.0) {
                    return @{
                        status = 'skipped-unchanged'
                        rows = $scan.rows.Count
                        filesScanned = $scan.filesScanned
                        sampledAt = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                    }
                }
            }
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
        quota = $scan.quota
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
        if ($SelectedMode -eq 'local') {
            Write-SyncState $SelectedMode ([ordered]@{
                version = 1
                lastPayloadHash = $payloadHash
                lastUploadedUtc = $payloadObj.sampledAt
            })
        }
        return @{
            status = $receiptStatus
            rows = $scan.rows.Count
            filesScanned = $scan.filesScanned
            sampledAt = $payloadObj.sampledAt
        }
    } catch {
        $status = 0
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        if ($status -eq 401) { throw '爱之家拒绝了上传密钥。请检查密钥是否已撤销或重新生成。' }
        if ($status -eq 400) { throw '爱之家拒绝了快照。请检查电脑系统时间与同步模式。' }
        if ($status -eq 404) { throw '找不到 WorkBuddy 上报接口。请确认站点已启用 AIW_WORKBUDDY_CONNECTOR_ENABLED=true。' }
        if ($status -eq 429) { throw '上报过于频繁，请稍后再试。' }
        if ($status -ge 300 -and $status -lt 400) { throw '上传请求被重定向，请确认使用 HTTPS 根地址。' }
        throw '无法上传 WorkBuddy 用量快照。请检查网络、站点地址或上传密钥后重试。'
    }
}

function Invoke-Sync([string] $SelectedMode, [bool] $Background = $false) {
    if ($DryRun) {
        $scan = if ($SelectedMode -eq 'mock') { Get-MockScan } else {
            $cfgHome = $null
            try { $cfgHome = [string](Get-Property (Get-Configuration $SelectedMode) 'workbuddyHome') } catch { }
            $targetHome = if ($WorkbuddyHome) { $WorkbuddyHome } else { $cfgHome }
            $resolved = Resolve-WorkbuddyHome $targetHome
            Get-WorkbuddyUsageScan $resolved $script:WindowDays $null
        }
        return @{
            dryRun = $true
            filesScanned = $scan.filesScanned
            eventsScanned = $scan.eventsScanned
            rows = $scan.rows.Count
            quota = $scan.quota
            usage = $scan.rows
        }
    }
    $config = Get-Configuration $SelectedMode
    $token = Get-PlainToken $config
    try { return Send-Snapshot $SelectedMode $config $token $null $Background }
    finally { $token = $null }
}

function Setup-Connector([string] $SelectedMode, [string] $SiteUrl) {
    $origin = Get-WorkbenchOrigin $SiteUrl
    Test-WorkbenchConnection $origin
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-workbuddy-sync.ps1'

    # Already paired for the same origin: upgrade script, refresh scheduled task, and sync without re-entering token.
    $existingPath = Get-SettingsPath $SelectedMode
    if (Test-Path -LiteralPath $existingPath -PathType Leaf) {
        $existingOrigin = $null
        try {
            $existingConfig = Get-Configuration $SelectedMode
            $existingOrigin = [string](Get-Property $existingConfig 'origin')
        } catch { }
        if ($existingOrigin -eq $origin) {
            try {
                $receipt = Invoke-Sync $SelectedMode
                $upgradeState = @{ taskRegistered = $false }
                Invoke-WithInstallLock $installDirectory {
                    if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                        Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
                    }
                    if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
                        try {
                            $upgradeState.taskRegistered = Register-WorkbuddySyncTask $SelectedMode $installedScript $IntervalMinutes -PreserveSchedule
                        } catch {
                            Write-Warning "自动注册 Windows 计划任务失败（不影响本次同步）：$($_.Exception.Message)"
                        }
                    }
                }
                $msg = if ($upgradeState.taskRegistered) { "检测到本机已配对，已自动更新脚本、注册每 $IntervalMinutes 分钟定时任务并完成同步（免重配密钥）" } else { '检测到本机已配对，已自动更新脚本并完成同步（免重配密钥）' }
                Write-Host "${msg}。回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
                return
            } catch {
                Write-Warning "本机已有配对但自动同步未通过（$($_.Exception.Message)），将转为重新配对。"
            }
        }
    }

    $resolvedHome = $null
    $scan = $null
    if ($SelectedMode -eq 'local') {
        $resolvedHome = Resolve-WorkbuddyHome $WorkbuddyHome
        Write-Host "正在扫描本机 WorkBuddy 用量事件（$resolvedHome）…"
        $scan = Get-WorkbuddyUsageScan $resolvedHome $script:WindowDays
        Write-Host "扫描完成：共扫描 $($scan.filesScanned) 个会话文件，命中 $($scan.eventsScanned) 条用量事件，聚合 $($scan.rows.Count) 行（近 $($script:WindowDays) 天，对话正文不出本机）。"
    } else {
        $scan = Get-MockScan
    }

    Write-Host "用量快照将上传至 $origin"
    Import-WindowsPowerShellSecurityModule
    $secureInput = Read-Host '请粘贴该爱之家账号的 WorkBuddy 上传密钥（输入隐藏）' -AsSecureString
    $protectedToken = ConvertFrom-SecureString $secureInput
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureInput)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secureInput.Dispose() }
    if ($token -notmatch $script:TokenPattern) {
        $token = $null
        throw '上传密钥格式无效（应为 aiw_wb_ 开头）。请在爱之家页面重新生成并复制完整密钥。'
    }

    $settings = @{
        version = 1
        mode = $SelectedMode
        origin = $origin
        tokenProtected = $protectedToken
        workbuddyHome = $resolvedHome
    }
    # Verify token and upload before persisting local pairing.
    $receipt = Send-Snapshot $SelectedMode ([pscustomobject]$settings) $token $scan
    $token = $null

    Invoke-WithInstallLock $installDirectory {
        Protect-FileAcl $installDirectory
        if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
            Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
        }
        Write-ConnectorFile (Get-SettingsPath $SelectedMode) ($settings | ConvertTo-Json -Compress) $false

        if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
            try {
                $null = Register-WorkbuddySyncTask $SelectedMode $installedScript $IntervalMinutes
            } catch {
                Write-Warning "自动注册 Windows 计划任务失败（不影响已保存的配对）：$($_.Exception.Message)"
            }
        }
    }
    Write-Host "配置完成！上传回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
    Write-Host '请刷新爱之家网页查看 WorkBuddy 用量、总览与全站模型调用榜；后续将由 Windows 计划任务后台自动同步。'
}

function Show-Status([string] $SelectedMode) {
    $paired = $false
    $cfgHome = $null
    try {
        $cfg = Get-Configuration $SelectedMode
        $paired = $true
        $cfgHome = [string](Get-Property $cfg 'workbuddyHome')
    } catch { }
    $targetHome = if ($WorkbuddyHome) { $WorkbuddyHome } else { $cfgHome }
            $resolved = Resolve-WorkbuddyHome $targetHome
    $scan = Get-WorkbuddyUsageScan $resolved $script:WindowDays
    $summary = @{
        paired = $paired
        home = $resolved
        filesScanned = $scan.filesScanned
        eventsScanned = $scan.eventsScanned
        firstDate = $scan.firstDate
        rows = $scan.rows.Count
        quota = $scan.quota
    }
    Write-Host ($summary | ConvertTo-Json -Depth 6)
}

function Install-TaskAndSync([string] $SelectedMode) {
    $null = Get-Configuration $SelectedMode
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-workbuddy-sync.ps1'
    $installState = @{ taskRegistered = $false }
    Invoke-WithInstallLock $installDirectory {
        if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
            Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
        }
        try {
            $installState.taskRegistered = Register-WorkbuddySyncTask $SelectedMode $installedScript $IntervalMinutes
        } catch {
            Write-Warning "自动注册 Windows 计划任务失败（仍会继续本次同步）：$($_.Exception.Message)"
        }
    }
    $receipt = Invoke-Sync $SelectedMode
    $statusText = if ($installState.taskRegistered) { '已完成升级、注册定时任务并同步' } else { '已更新脚本并完成本次同步' }
    Write-Host "${statusText}。回执：$($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
}

function Invoke-WorkbuddySelfTest([string] $SelectedMode, [string] $OutPath, [string] $Nonce) {
    if ([string]::IsNullOrWhiteSpace($OutPath) -or [string]::IsNullOrWhiteSpace($Nonce)) {
        throw 'self-test 缺少 -SelfTestFile 或 -SelfTestNonce 参数。'
    }
    $config = Get-Configuration $SelectedMode
    $token = Get-PlainToken $config
    $token = $null
    $payload = (@{ ok = $true; nonce = $Nonce; mode = $SelectedMode; at = [DateTimeOffset]::UtcNow.ToString('o') } | ConvertTo-Json -Compress)
    Write-ConnectorFile $OutPath $payload $false
}

function Repair-WorkbuddySyncTask([string] $SelectedMode) {
    $settingsPath = Get-SettingsPath $SelectedMode
    if (-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)) {
        Write-Output (@{ client = 'workbuddy'; status = 'not-configured'; message = '本机未配置 WorkBuddy 同步' } | ConvertTo-Json -Compress)
        return
    }
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-workbuddy-sync.ps1'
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
                Write-Output (@{ client = 'workbuddy'; status = 'scripts-updated-no-task'; message = '已更新静默脚本（原无定时任务，保持未启用）' } | ConvertTo-Json -Compress)
                return
            }
            $reg = Register-WorkbuddySyncTask $SelectedMode $installedScript $IntervalMinutes -PreserveSchedule -FailClosed -SilentOutput -ProbeScript $PSCommandPath -BeforeCommit $commitScript
            Write-Output (@{ client = 'workbuddy'; status = 'repaired'; engine = $reg.engine; interval = $reg.interval; enabled = $reg.enabled; scheduleLabel = $reg.scheduleLabel } | ConvertTo-Json -Compress)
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
            Write-Output (@{ client = 'workbuddy'; status = 'error'; rolledBack = $rolledBack; message = $errMsg } | ConvertTo-Json -Compress)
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
        'repair-task' { Repair-WorkbuddySyncTask $Mode }
        'self-test' { Invoke-WorkbuddySelfTest $Mode $SelfTestFile $SelfTestNonce }
        'uninstall-task' { Unregister-WorkbuddySyncTask $Mode }
    }
} catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}
