[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'sync', 'mcp', 'install-task', 'repair-task', 'self-test', 'uninstall-task')]
    [string] $Action = 'setup',

    [Parameter(Position = 1)]
    [ValidateSet('mock', 'local')]
    [string] $Mode = 'local',

    [Parameter(Position = 2)]
    [string] $WorkbenchUrl,

    [string] $CodexExe,

    [int] $IntervalMinutes = 5,

    [string] $SelfTestFile = '',

    [string] $SelfTestNonce = '',

    [switch] $Quiet,

    [switch] $SkipTask
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor ([Net.SecurityProtocolType]12288)
    } catch { }
} catch { }
if ($Action -ne 'mcp') {
    try {
        if (-not [Console]::IsOutputRedirected) {
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        }
    } catch { }
}
$script:ReportPath = '/api/codex-connector/snapshots'
$script:TokenPattern = '^aiw_quota_[A-Za-z0-9_-]{43}$'
$script:SkillText = @'
---
name: aiw-codex-quota
description: Trigger a paired AI Workbench Codex quota sync interactively or from a Codex desktop scheduled task.
---

# AI Workbench Codex quota sync

Call the `sync_codex_quota` tool on the configured `aiw-codex-quota` MCP server once with an empty argument object. The local connector reads and uploads the snapshot directly.

Report only the receipt status and sample time, or the tool's short error. `stored` means Workbench accepted a new snapshot. `ignored` means the snapshot did not replace the displayed sample.

If the tool is unavailable or requires approval, report that and stop. Never ask for credentials, inspect account files or browser data, substitute shell or browser commands, make network requests yourself, or infer quota numbers.
'@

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

function Resolve-CodexHome([string] $ConfiguredHome = '') {
    $raw = if (-not [string]::IsNullOrWhiteSpace($ConfiguredHome)) {
        $ConfiguredHome.Trim()
    } elseif (-not [string]::IsNullOrWhiteSpace($env:CODEX_HOME)) {
        $env:CODEX_HOME.Trim()
    } else {
        Join-Path $HOME '.codex'
    }
    try { return [IO.Path]::GetFullPath($raw) }
    catch { return $raw }
}

function Get-InstallDirectory {
    if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { throw 'Windows LOCALAPPDATA is unavailable.' }
    return Join-Path $env:LOCALAPPDATA 'AI Workbench\Codex Quota'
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
        $safe = ([string]$Message) -replace 'aiw_quota_[A-Za-z0-9_-]+', '[REDACTED]' -replace 'Bearer\s+\S+', 'Bearer [REDACTED]' -replace '[\r\n]+', ' '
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
        } else { [IO.File]::Move($temporary, $VbsPath) }
    } finally { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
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

function Get-UsageRowsFingerprint($Rows) {
    $sb = [Text.StringBuilder]::new()
    $rowList = if ($null -ne $Rows) { @($Rows) } else { @() }
    $sorted = @($rowList | Sort-Object { [string](Get-Property $_ 'date') }, { [string](Get-Property $_ 'model') })
    foreach ($r in $sorted) {
        if ($null -eq $r) { continue }
        $null = $sb.Append([string](Get-Property $r 'date')).Append('|')
        $null = $sb.Append([string](Get-Property $r 'model')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'requests')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'inputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'cachedInputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'outputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'reasoningOutputTokens')).Append('|')
        $null = $sb.Append((Get-LongProp $r 'totalTokens')).Append("`n")
    }
    return Get-Sha256Hex ($sb.ToString())
}

function Get-CodexPayloadFingerprint($Quota, $UsageRows) {
    $sb = [Text.StringBuilder]::new()
    $null = $sb.Append('plan=').Append([string](Get-Property $Quota 'plan')).Append("`n")
    $credits = Get-Property $Quota 'credits'
    if ($null -ne $credits) {
        $null = $sb.Append('credits=').Append([string](Get-Property $credits 'balance')).Append('|').Append([string](Get-Property $credits 'unlimited')).Append("`n")
    }
    $rawLimits = Get-Property $Quota 'limits'
    $limits = if ($null -ne $rawLimits) { @(@($rawLimits) | Sort-Object { [string](Get-Property $_ 'id') }) } else { @() }
    foreach ($lim in $limits) {
        if ($null -eq $lim) { continue }
        $null = $sb.Append('lim=').Append([string](Get-Property $lim 'id'))
        foreach ($slotName in @('primary', 'secondary')) {
            $slot = Get-Property $lim $slotName
            if ($null -ne $slot) {
                $used = Get-Property $slot 'usedPercent'
                $usedStr = if ($null -ne $used) { ([double]$used).ToString('0.####', [Globalization.CultureInfo]::InvariantCulture) } else { '' }
                $null = $sb.Append('|').Append($slotName).Append('=').Append($usedStr).Append(',').Append([string](Get-Property $slot 'durationMinutes')).Append(',').Append([string](Get-Property $slot 'resetAt'))
            }
        }
        $null = $sb.Append("`n")
    }
    $null = $sb.Append('usage=').Append((Get-UsageRowsFingerprint $UsageRows))
    return Get-Sha256Hex ($sb.ToString())
}

function Get-EarliestFutureResetIso($Quota, [DateTimeOffset] $NowUtc) {
    $earliest = $null
    $rawLimits = Get-Property $Quota 'limits'
    $limits = if ($null -ne $rawLimits) { @($rawLimits) } else { @() }
    foreach ($lim in $limits) {
        if ($null -eq $lim) { continue }
        foreach ($slotName in @('primary', 'secondary')) {
            $slot = Get-Property $lim $slotName
            if ($null -eq $slot) { continue }
            $rt = Try-ParseUtcIso (Get-Property $slot 'resetAt')
            if ($null -ne $rt -and $rt -gt $NowUtc) {
                if ($null -eq $earliest -or $rt -lt $earliest) { $earliest = $rt }
            }
        }
    }
    if ($null -eq $earliest) { return $null }
    return $earliest.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
}

function Get-TaskName([string] $SelectedMode) {
    if ($SelectedMode -eq 'local') { return 'AIWorkbenchCodexQuotaSync' }
    return "AIWorkbenchCodexQuotaSync-$SelectedMode"
}

function Get-DeviceId {
    $rawHost = if ($env:COMPUTERNAME) { $env:COMPUTERNAME } else { [Environment]::MachineName }
    $clean = ([string]$rawHost).ToLowerInvariant() -replace '[^a-z0-9._-]+', '-'
    $clean = $clean.Trim('-')
    if (-not $clean) { $clean = 'host' }
    $prefix = if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) { 'win' } else { 'unix' }
    $id = "$prefix-$clean"
    if ($id.Length -gt 64) { $id = $id.Substring(0, 64) }
    return $id
}

function Get-LongProp($Object, [string] $Name) {
    $val = Get-Property $Object $Name
    if ($null -eq $val) { return 0L }
    $parsed = 0L
    if ([long]::TryParse([string]$val, [Globalization.NumberStyles]::Integer, [Globalization.CultureInfo]::InvariantCulture, [ref]$parsed) -and $parsed -gt 0) {
        return $parsed
    }
    return 0L
}

function Read-CachedCodexBuckets($Entry) {
    $list = [System.Collections.Generic.List[object]]::new()
    $rawBuckets = Get-Property $Entry 'buckets'
    if ($null -ne $rawBuckets) {
        foreach ($cb in @($rawBuckets)) {
            if ($null -eq $cb) { continue }
            $bDate = [string](Get-Property $cb 'date')
            $bModel = [string](Get-Property $cb 'model')
            if (-not $bDate -or -not $bModel) { continue }
            $list.Add([ordered]@{
                date = $bDate
                model = $bModel
                requests = Get-LongProp $cb 'requests'
                inputTokens = Get-LongProp $cb 'inputTokens'
                cachedInputTokens = Get-LongProp $cb 'cachedInputTokens'
                outputTokens = Get-LongProp $cb 'outputTokens'
                reasoningOutputTokens = Get-LongProp $cb 'reasoningOutputTokens'
                totalTokens = Get-LongProp $cb 'totalTokens'
            })
        }
    }
    return ,($list.ToArray())
}

function Get-CodexSessionUsageScan([int] $LookbackDays = 8, [string] $CachePath = $null, [string] $ConfiguredCodexHome = '') {
    $result = [System.Collections.Generic.List[object]]::new()
    $filesChanged = $false
    $scanComplete = $true
    try {
        $codexHome = Resolve-CodexHome $ConfiguredCodexHome
        $searchRoots = @(@((Join-Path $codexHome 'sessions'), (Join-Path $codexHome 'archived_sessions')) | Where-Object { Test-Path -LiteralPath $_ -PathType Container })
        if ($searchRoots.Count -eq 0) { return @{ rows = @(); changed = $false; complete = $true } }

        $utcNow = [DateTimeOffset]::UtcNow
        $mtimeCutoff = $utcNow.AddDays(-($LookbackDays + 1)).UtcDateTime
        $dateCutoff = $utcNow.AddHours(8).AddDays(-($LookbackDays - 1)).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)

        $prevFiles = @{}
        $cacheUsable = $false
        if ($CachePath -and (Test-Path -LiteralPath $CachePath -PathType Leaf)) {
            try {
                $rawCache = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($CachePath, [Text.Encoding]::UTF8)) -ErrorAction Stop
                $cVer = Get-LongProp $rawCache 'version'
                $cCutoff = [string](Get-Property $rawCache 'minDateCutoff')
                $rawFilesNode = Get-Property $rawCache 'files'
                if ($cVer -eq 2L -and $cCutoff -and $cCutoff -le $dateCutoff -and $null -ne $rawFilesNode) {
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
        $agg = @{}
        $seenFileNames = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

        foreach ($root in $searchRoots) {
            $files = @(Get-ChildItem -LiteralPath $root -Filter '*.jsonl' -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTimeUtc -ge $mtimeCutoff } | Sort-Object LastWriteTimeUtc -Descending)
            foreach ($file in $files) {
                if (-not $seenFileNames.Add($file.Name)) { continue }
                $fileKey = $file.FullName.ToLowerInvariant()
                $mtimeTicksStr = [string]$file.LastWriteTimeUtc.Ticks
                $fileLen = [long]$file.Length

                $cachedEntry = if ($cacheUsable -and $prevFiles.ContainsKey($fileKey)) { $prevFiles[$fileKey] } else { $null }
                $hit = $false
                $fileBuckets = @()
                if ($null -ne $cachedEntry) {
                    $cTicks = [string](Get-Property $cachedEntry 'mtimeTicks')
                    $cLen = Get-LongProp $cachedEntry 'length'
                    if ($cTicks -eq $mtimeTicksStr -and $cLen -eq $fileLen) {
                        $hit = $true
                        $fileBuckets = Read-CachedCodexBuckets $cachedEntry
                    }
                }

                $readOk = $hit
                if (-not $hit) {
                    $filesChanged = $true
                    $fileAgg = @{}
                    $currentModel = 'codex'
                    $prevTotal = $null
                    $stream = $null
                    $reader = $null
                    try {
                        $stream = [IO.FileStream]::new($file.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
                        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true)
                        while ($null -ne ($line = $reader.ReadLine())) {
                            if ([string]::IsNullOrWhiteSpace($line)) { continue }
                            if (-not ($line.Contains('"token_count"') -or $line.Contains('"turn_context"') -or $line.Contains('"session_meta"'))) { continue }
                            try { $entry = ConvertFrom-Json -InputObject $line -ErrorAction Stop }
                            catch { continue }

                            $entryType = [string](Get-Property $entry 'type')
                            $payload = Get-Property $entry 'payload'
                            if ($null -eq $payload) { continue }

                            if ($entryType -eq 'turn_context' -or $entryType -eq 'session_meta') {
                                $m = Get-Property $payload 'model'
                                if ($m -is [string] -and -not [string]::IsNullOrWhiteSpace($m)) {
                                    $cleanModel = $m.Trim()
                                    if ($cleanModel.Length -gt 80) { $cleanModel = $cleanModel.Substring(0, 80) }
                                    $currentModel = $cleanModel
                                }
                                continue
                            }

                            if ($entryType -ne 'event_msg' -or ([string](Get-Property $payload 'type')) -ne 'token_count') { continue }
                            $info = Get-Property $payload 'info'
                            if ($null -eq $info) { continue }

                            $infoModel = Get-Property $info 'model'
                            if ($infoModel -is [string] -and -not [string]::IsNullOrWhiteSpace($infoModel)) {
                                $cleanInfoModel = $infoModel.Trim()
                                if ($cleanInfoModel.Length -gt 80) { $cleanInfoModel = $cleanInfoModel.Substring(0, 80) }
                                $currentModel = $cleanInfoModel
                            }

                            $tot = Get-Property $info 'total_token_usage'
                            $last = Get-Property $info 'last_token_usage'
                            $lInput = 0L; $lCached = 0L; $lOutput = 0L; $lReasoning = 0L; $lTotal = 0L
                            if ($null -ne $last) {
                                $lInput = Get-LongProp $last 'input_tokens'
                                $lCached = Get-LongProp $last 'cached_input_tokens'
                                $lOutput = Get-LongProp $last 'output_tokens'
                                $lReasoning = Get-LongProp $last 'reasoning_output_tokens'
                                $lTotal = Get-LongProp $last 'total_tokens'
                                if ($lTotal -le 0) { $lTotal = $lInput + $lOutput }
                            }

                            $dInput = 0L; $dCached = 0L; $dOutput = 0L; $dReasoning = 0L; $dTotal = 0L

                            if ($null -ne $tot) {
                                $cInput = Get-LongProp $tot 'input_tokens'
                                $cCached = Get-LongProp $tot 'cached_input_tokens'
                                $cOutput = Get-LongProp $tot 'output_tokens'
                                $cReasoning = Get-LongProp $tot 'reasoning_output_tokens'
                                $cTotal = Get-LongProp $tot 'total_tokens'
                                if ($cTotal -le 0) { $cTotal = $cInput + $cOutput }

                                if ($null -eq $prevTotal) {
                                    # First event in a file: prefer last_token_usage so resumed/forked sessions never double-count inherited totals.
                                    if ($lTotal -gt 0) {
                                        $dInput = $lInput; $dCached = $lCached; $dOutput = $lOutput; $dReasoning = $lReasoning; $dTotal = $lTotal
                                    } else {
                                        $dInput = $cInput; $dCached = $cCached; $dOutput = $cOutput; $dReasoning = $cReasoning; $dTotal = $cTotal
                                    }
                                } elseif ($cTotal -eq $prevTotal.total -and $cInput -eq $prevTotal.input -and $cOutput -eq $prevTotal.output) {
                                    continue
                                } elseif ($cTotal -gt $prevTotal.total) {
                                    $dInput = [Math]::Max(0L, $cInput - $prevTotal.input)
                                    $dCached = [Math]::Max(0L, $cCached - $prevTotal.cached)
                                    $dOutput = [Math]::Max(0L, $cOutput - $prevTotal.output)
                                    $dReasoning = [Math]::Max(0L, $cReasoning - $prevTotal.reasoning)
                                    $dTotal = [Math]::Max(0L, $cTotal - $prevTotal.total)
                                    if ($lTotal -gt 0 -and $dTotal -gt ($lTotal * 2) -and $dTotal -gt 2000000L) {
                                        $dInput = $lInput; $dCached = $lCached; $dOutput = $lOutput; $dReasoning = $lReasoning; $dTotal = $lTotal
                                    }
                                } else {
                                    if ($lTotal -gt 0) {
                                        $dInput = $lInput; $dCached = $lCached; $dOutput = $lOutput; $dReasoning = $lReasoning; $dTotal = $lTotal
                                    } else {
                                        $prevTotal = @{ input = $cInput; cached = $cCached; output = $cOutput; reasoning = $cReasoning; total = $cTotal }
                                        continue
                                    }
                                }
                                $prevTotal = @{ input = $cInput; cached = $cCached; output = $cOutput; reasoning = $cReasoning; total = $cTotal }
                            } elseif ($lTotal -gt 0) {
                                $dInput = $lInput; $dCached = $lCached; $dOutput = $lOutput; $dReasoning = $lReasoning; $dTotal = $lTotal
                            } else {
                                continue
                            }

                            if ($dTotal -le 0) { continue }

                            $tsRaw = Get-Property $entry 'timestamp'
                            $parsedEventUtc = Try-ParseUtcIso $tsRaw
                            $eventTime = if ($null -ne $parsedEventUtc) { $parsedEventUtc } else { [DateTimeOffset]::new($file.LastWriteTimeUtc, [TimeSpan]::Zero) }
                            $beijingDate = $eventTime.AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                            if ($beijingDate -lt $dateCutoff) { continue }

                            $fKey = "$beijingDate|$currentModel"
                            if (-not $fileAgg.ContainsKey($fKey)) {
                                $fileAgg[$fKey] = [ordered]@{
                                    date = $beijingDate
                                    model = $currentModel
                                    requests = 0L
                                    inputTokens = 0L
                                    cachedInputTokens = 0L
                                    outputTokens = 0L
                                    reasoningOutputTokens = 0L
                                    totalTokens = 0L
                                }
                            }
                            $fb = $fileAgg[$fKey]
                            $fb.requests += 1L
                            $fb.inputTokens += $dInput
                            $fb.cachedInputTokens += $dCached
                            $fb.outputTokens += $dOutput
                            $fb.reasoningOutputTokens += $dReasoning
                            $fb.totalTokens += $dTotal
                        }
                        $readOk = $true
                        $fileBuckets = @($fileAgg.Values)
                        $cacheDirty = $true
                    } catch {
                        # Never cache partial/failed reads; keep prior cached buckets (with old mtime/length) so next run retries.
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
                        buckets = @($fileBuckets)
                    }
                } elseif ($null -ne $cachedEntry) {
                    $fileBuckets = Read-CachedCodexBuckets $cachedEntry
                    $nextFiles[$fileKey] = [ordered]@{
                        mtimeTicks = [string](Get-Property $cachedEntry 'mtimeTicks')
                        length = Get-LongProp $cachedEntry 'length'
                        buckets = @($fileBuckets)
                    }
                } else {
                    $fileBuckets = @()
                    $scanComplete = $false
                }

                foreach ($fb in @($fileBuckets)) {
                    if ($fb.date -lt $dateCutoff) { continue }
                    $key = "$($fb.date)|$($fb.model)"
                    if (-not $agg.ContainsKey($key)) {
                        $agg[$key] = [ordered]@{
                            date = $fb.date
                            model = $fb.model
                            requests = 0L
                            inputTokens = 0L
                            cachedInputTokens = 0L
                            outputTokens = 0L
                            reasoningOutputTokens = 0L
                            totalTokens = 0L
                        }
                    }
                    $bucket = $agg[$key]
                    $bucket.requests += [long]$fb.requests
                    $bucket.inputTokens += [long]$fb.inputTokens
                    $bucket.cachedInputTokens += [long]$fb.cachedInputTokens
                    $bucket.outputTokens += [long]$fb.outputTokens
                    $bucket.reasoningOutputTokens += [long]$fb.reasoningOutputTokens
                    $bucket.totalTokens += [long]$fb.totalTokens
                }
            }
        }

        if ($CachePath) {
            if (-not $cacheDirty -and $prevFiles.Count -ne $nextFiles.Count) {
                $cacheDirty = $true
            }
            if ($cacheDirty) {
                try {
                    $cacheDir = [IO.Path]::GetDirectoryName($CachePath)
                    if ($cacheDir -and (Test-Path -LiteralPath $cacheDir -PathType Container)) {
                        $cachePayload = [ordered]@{
                            version = 2
                            minDateCutoff = $dateCutoff
                            files = $nextFiles
                        }
                        Write-ConnectorFile $CachePath (ConvertTo-Json -InputObject $cachePayload -Compress -Depth 8) $false
                    }
                } catch { }
            }
        }

        foreach ($row in ($agg.Values | Sort-Object { $_.date }, { $_.model } -Descending | Select-Object -First 200)) {
            $result.Add($row)
        }
    } catch {
        return @{ rows = @(); changed = $true; complete = $false }
    }
    return @{ rows = $result.ToArray(); changed = $filesChanged; complete = $scanComplete }
}

function Get-CodexSessionUsage([int] $LookbackDays = 8) {
    return (Get-CodexSessionUsageScan $LookbackDays $null '').rows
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
            if ([DateTime]::UtcNow -ge $deadline) { throw '另一个 Codex 同步安装/修复进程正在运行，请稍后重试。' }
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

function Set-CodexTaskSingleAction($TaskDef, [string] $ActionPath, [string] $ActionArgs, [string] $WorkDir, [switch] $ReplaceMatchingOnly) {
    if ($ReplaceMatchingOnly -and $TaskDef.Actions.Count -gt 0) {
        $matched = [System.Collections.Generic.List[object]]::new()
        for ($i = 1; $i -le $TaskDef.Actions.Count; $i++) {
            $act = $TaskDef.Actions.Item($i)
            if ($act.Type -eq 0 -and ("$($act.Path) $($act.Arguments)" -match '(?i)(ai-workbench-codex-quota\.ps1|sync-(?:local|mock)\.(?:vbs|js))')) {
                $matched.Add($act)
            }
        }
        if ($matched.Count -eq 1) {
            $matched[0].Path = $ActionPath
            $matched[0].Arguments = $ActionArgs
            $matched[0].WorkingDirectory = $WorkDir
            return
        }
        throw "原有任务动作无法唯一识别 Codex 同步动作（匹配数=$($matched.Count)），已中止覆盖以保护自定义任务动作。"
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

function New-CodexTaskDefinition($Service, [string] $ActionPath, [string] $ActionArgs, [string] $WorkDir, [DateTime] $StartTime, [int] $IntervalMins, [bool] $Enabled) {
    $taskDef = $Service.NewTask(0)
    $taskDef.RegistrationInfo.Description = 'AI Workbench Codex quota and usage periodic sync'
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

    Set-CodexTaskSingleAction $taskDef $ActionPath $ActionArgs $WorkDir
    return $taskDef
}

function Register-CodexSyncTask(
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
        Register-CodexSyncTaskLocked $SelectedMode $InstalledScript $Minutes -PreserveSchedule:$PreserveSchedule -FailClosed:$FailClosed -SilentOutput:$SilentOutput -ProbeScript $ProbeScript -BeforeCommit $BeforeCommit
    }
}

function Register-CodexSyncTaskLocked(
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
    $startTime = Get-StaggeredStartTime $clamped 1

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
            $probeDef = New-CodexTaskDefinition $service $tPath $tArgs $workDir $farFuture $clamped $true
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
            Set-CodexTaskSingleAction $finalDef $finalPath $finalArgs $workDir -ReplaceMatchingOnly
        } else {
            $finalDef = New-CodexTaskDefinition $service $finalPath $finalArgs $workDir $startTime $clamped $targetEnabled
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
            Write-Host "已注册 Windows 计划任务 '$taskName'（$schedLabel，通过 $selectedEngine 无窗增量同步 Codex 额度与用量，零黑框）。" -ForegroundColor Green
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
        Set-CodexTaskSingleAction $fallbackDef $psExe $finalPsArgStr $workDir -ReplaceMatchingOnly
    } else {
        $fallbackDef = New-CodexTaskDefinition $service $psExe $finalPsArgStr $workDir $startTime $clamped $targetEnabled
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

function Unregister-CodexSyncTask([string] $SelectedMode) {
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

function Write-ConnectorFile([string] $Path, [string] $Text, [bool] $Bom) {
    $temporary = "$Path.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($temporary, $Text, [Text.UTF8Encoding]::new($Bom))
        if ([IO.File]::Exists($Path)) {
            [IO.File]::Replace($temporary, $Path, [System.Management.Automation.Language.NullString]::Value)
        } else { [IO.File]::Move($temporary, $Path) }
    } finally { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
}

function Protect-FileAcl([string] $Path) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        [IO.File]::SetUnixFileMode($Path, [IO.UnixFileMode]::UserRead -bor [IO.UnixFileMode]::UserWrite -bor [IO.UnixFileMode]::UserExecute)
        return
    }
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $Path '/inheritance:r' '/grant:r' "*${identity}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Unable to restrict the connector directory to this Windows account.' }
}

function Get-CodexPath([string] $ExplicitPath) {
    if ($ExplicitPath) {
        $fileName = [IO.Path]::GetFileName($ExplicitPath).ToLowerInvariant()
        if (-not [IO.Path]::IsPathRooted($ExplicitPath) -or ($fileName -notin @('codex.exe', 'codex.cmd')) -or -not (Test-Path -LiteralPath $ExplicitPath -PathType Leaf)) {
            throw '请填写官方 codex.exe 或 codex.cmd 的完整路径。'
        }
        return $ExplicitPath
    }
    $exeCandidates = [System.Collections.Generic.List[string]]::new()
    $cmdCandidates = [System.Collections.Generic.List[string]]::new()
    $npmRoots = [System.Collections.Generic.List[string]]::new()
    foreach ($commandName in @('codex.exe', 'codex.cmd', 'codex')) {
        $command = Get-Command $commandName -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $command -or -not $command.Source) { continue }
        if ($command.Source.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) {
            $exeCandidates.Add($command.Source)
        } elseif ($command.Source.EndsWith('.cmd', [StringComparison]::OrdinalIgnoreCase)) {
            $cmdCandidates.Add($command.Source)
            $npmRoots.Add([IO.Path]::GetDirectoryName($command.Source))
        } elseif ($command.Source.EndsWith('.ps1', [StringComparison]::OrdinalIgnoreCase)) {
            $parentDir = [IO.Path]::GetDirectoryName($command.Source)
            $npmRoots.Add($parentDir)
            $siblingCmd = Join-Path $parentDir 'codex.cmd'
            if (Test-Path -LiteralPath $siblingCmd -PathType Leaf) { $cmdCandidates.Add($siblingCmd) }
        }
    }

    $userData = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
    $localData = $env:LOCALAPPDATA
    if ($localData) {
        $standalone = Join-Path $localData 'Programs\OpenAI\Codex\bin\codex.exe'
        if (Test-Path -LiteralPath $standalone -PathType Leaf) { $exeCandidates.Add($standalone) }
        foreach ($pattern in @(
            (Join-Path $localData 'OpenAI\Codex\bin\*\codex.exe'),
            (Join-Path $localData 'OpenAI\Codex\bin\codex.exe'),
            (Join-Path $userData 'packages\standalone\releases\*\bin\codex.exe')
        )) {
            Get-Item -Path $pattern -ErrorAction SilentlyContinue | ForEach-Object { $exeCandidates.Add($_.FullName) }
        }
    }

    $roamingData = $env:APPDATA
    if ($roamingData) {
        $defaultNpm = Join-Path $roamingData 'npm'
        $npmRoots.Add($defaultNpm)
        $npmCmd = Join-Path $defaultNpm 'codex.cmd'
        if (Test-Path -LiteralPath $npmCmd -PathType Leaf) { $cmdCandidates.Add($npmCmd) }
    }
    foreach ($npmRoot in $npmRoots | Select-Object -Unique) {
        if (-not $npmRoot) { continue }
        foreach ($pattern in @(
            (Join-Path $npmRoot 'node_modules\@openai\codex\vendor\*\codex\codex.exe'),
            (Join-Path $npmRoot 'node_modules\@openai\codex\node_modules\@openai\codex-*\vendor\*\codex\codex.exe'),
            (Join-Path $npmRoot 'node_modules\@openai\codex-*\vendor\*\codex\codex.exe')
        )) {
            Get-Item -Path $pattern -ErrorAction SilentlyContinue | ForEach-Object { $exeCandidates.Add($_.FullName) }
        }
    }

    $package = if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) { Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Select-Object -First 1 }
    if ($package -and $package.InstallLocation) {
        foreach ($relative in @('app\resources\codex.exe', 'resources\codex.exe')) {
            $candidate = Join-Path $package.InstallLocation $relative
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { $exeCandidates.Add($candidate) }
        }
    }

    foreach ($candidate in (@($exeCandidates) + @($cmdCandidates)) | Select-Object -Unique) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    throw '找不到官方 Codex CLI。请在 Codex 官方文档安装 Windows CLI，然后重新运行此安装程序：https://developers.openai.com/codex/cli'
}

function Start-CodexAppServer([string] $CodexPath, [string] $CodexHome = '') {
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    if ($CodexPath.EndsWith('.cmd', [StringComparison]::OrdinalIgnoreCase)) {
        $start.FileName = if ($env:ComSpec) { $env:ComSpec } else { 'cmd.exe' }
        $start.Arguments = "/d /s /c `"`"$CodexPath`" app-server --listen stdio://`""
    } else {
        $start.FileName = $CodexPath
        $start.Arguments = 'app-server --listen stdio://'
    }
    $start.WorkingDirectory = $HOME
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.EnvironmentVariables['HOME'] = $HOME
    $start.EnvironmentVariables['USERPROFILE'] = $HOME
    if (-not [string]::IsNullOrWhiteSpace($CodexHome)) {
        $start.EnvironmentVariables['CODEX_HOME'] = $CodexHome
    }
    foreach ($name in @($start.EnvironmentVariables.Keys)) {
        if ($name -notmatch '^(path|home|userprofile|username|userdomain|userdnsdomain|computername|sessionname|appdata|localappdata|systemroot|windir|systemdrive|comspec|temp|tmp|public|programfiles(\(x86\))?|commonprogramfiles(\(x86\))?|programdata|homedrive|homepath|os|number_of_processors|processor_architecture|processor_identifier|processor_level|processor_revision|pathext|codex_home|https?_proxy|all_proxy|no_proxy|ssl_cert_(file|dir)|codex_ca_certificate)$') {
            $start.EnvironmentVariables.Remove($name)
        }
    }
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $start
    if (-not $process.Start()) { throw '无法启动官方 Codex App Server。' }
    $null = $process.BeginErrorReadLine()
    return $process
}

function Send-Rpc([System.Diagnostics.Process] $Process, [object] $Message) {
    $json = ConvertTo-Json -InputObject $Message -Compress -Depth 30
    $Process.StandardInput.WriteLine($json)
    $Process.StandardInput.Flush()
}

function Read-Rpc([System.Diagnostics.Process] $Process, [int] $ExpectedId, [DateTime] $Deadline) {
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($Process.HasExited) { throw '官方 Codex App Server 提前退出；请确认 Codex 已登录且没有使用 API Key。' }
        $read = $Process.StandardOutput.ReadLineAsync()
        $remaining = [int][Math]::Max(1, ($deadline - [DateTime]::UtcNow).TotalMilliseconds)
        if (-not $read.Wait($remaining)) { throw '读取 Codex 官方额度超时；请检查网络和登录状态。' }
        $line = $read.GetAwaiter().GetResult()
        if ($null -eq $line) { throw '官方 Codex App Server 已关闭。' }
        try { $response = ConvertFrom-Json -InputObject $line -ErrorAction Stop }
        catch { continue }
        if ($null -ne (Get-Property $response 'method')) { continue }
        if ((Get-Property $response 'id') -ne $ExpectedId) { continue }
        if ($null -ne (Get-Property $response 'error')) { throw "官方 Codex 接口拒绝读取账户或额度（请求 $ExpectedId）；请确认已用 ChatGPT 登录。" }
        return Get-Property $response 'result'
    }
    throw '读取 Codex 官方额度超时；请检查网络和登录状态。'
}

function Get-WorkbenchOrigin([string] $SiteUrl) {
    $uri = $null
    if (-not [Uri]::TryCreate($SiteUrl, [UriKind]::Absolute, [ref]$uri) -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/') {
        throw '请填写 Workbench 根地址，不要加 /login 或其他路径。'
    }
    if ($uri.Scheme -ne 'https' -and -not ($uri.Scheme -eq 'http' -and $uri.Host -in @('localhost', '127.0.0.1', '[::1]'))) {
        throw '请使用 Workbench 的 HTTPS 地址或这台电脑上的 SSH 隧道地址。'
    }
    return $uri.GetLeftPart([UriPartial]::Authority)
}

function Test-WorkbenchConnection([string] $Origin) {
    try {
        $health = Invoke-RestMethod -UseBasicParsing -Uri ($Origin + '/api/health') -TimeoutSec 8 -MaximumRedirection 0
        if ($health.status -eq 'ok' -and $health.service -eq 'ai-workbench') { return }
    } catch { }
    throw '这台电脑无法连接 Workbench。请先用本机浏览器打开该地址，使用 SSH 隧道时请保持连接。'
}

function Get-OfficialQuota([string] $CodexPath, [string] $ExpectedFingerprint, [string] $HmacKey, [string] $CodexHome = '') {
    $process = Start-CodexAppServer $CodexPath $CodexHome
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    try {
        Send-Rpc $process @{ id = 1; method = 'initialize'; params = @{ clientInfo = @{ name = 'ai_workbench_local_quota'; title = 'AI Workbench'; version = '0.1.0' } } }
        $null = Read-Rpc $process 1 $deadline
        Send-Rpc $process @{ method = 'initialized'; params = @{} }
        Send-Rpc $process @{ id = 2; method = 'account/read'; params = @{ refreshToken = $false } }
        $accountResult = Read-Rpc $process 2 $deadline
        $account = Get-Property $accountResult 'account'
        if ((Get-Property $account 'type') -ne 'chatgpt') { throw '官方 Codex CLI 未识别到 ChatGPT 登录。请先在官方 Codex CLI 使用 ChatGPT 账户登录。' }
        $plan = Get-Property $account 'planType'
        if ($null -eq $plan -or ([string]$plan).ToLowerInvariant() -ne 'plus') { throw '本试点目前仅支持个人 ChatGPT Plus。' }
        $email = Get-Property $account 'email'
        if (-not ($email -is [string]) -or [string]::IsNullOrWhiteSpace($email)) { throw 'Codex 官方接口未返回用于本机账户绑定的标识。' }
        $hmac = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($HmacKey))
        try {
            $digest = $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($email.Trim().ToLowerInvariant()))
            $fingerprint = [BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant()
        } finally { $hmac.Dispose() }
        if ($ExpectedFingerprint -and $ExpectedFingerprint -ne $fingerprint) { throw '当前登录的 Codex 账户与配对账户不同。请换回原账户或在 Workbench 重新配对。' }

        Send-Rpc $process @{ id = 3; method = 'account/rateLimits/read'; params = @{} }
        $quotaResult = Read-Rpc $process 3 $deadline
        return @{ quota = Convert-OfficialQuota $quotaResult; fingerprint = $fingerprint; sampledAt = [DateTimeOffset]::UtcNow }
    } finally {
        try {
            if (-not $process.HasExited) {
                try { $process.StandardInput.Close() } catch { }
                if (-not $process.WaitForExit(1000)) {
                    if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT -and (Get-Command taskkill.exe -ErrorAction SilentlyContinue)) {
                        $killStart = [System.Diagnostics.ProcessStartInfo]::new()
                        $killStart.FileName = 'taskkill.exe'
                        $killStart.Arguments = "/PID $($process.Id) /T /F"
                        $killStart.UseShellExecute = $false
                        $killStart.CreateNoWindow = $true
                        $killStart.RedirectStandardOutput = $true
                        $killStart.RedirectStandardError = $true
                        $killProcess = [System.Diagnostics.Process]::Start($killStart)
                        if ($killProcess) {
                            try { $null = $killProcess.WaitForExit(3000) } finally { $killProcess.Dispose() }
                        }
                    } else {
                        try { $process.Kill($true) } catch { $process.Kill() }
                    }
                    $null = $process.WaitForExit(3000)
                }
            }
        } catch { }
        $process.Dispose()
    }
}

function Convert-QuotaWindow($Window) {
    if ($null -eq $Window) { return $null }
    $used = Get-Property $Window 'usedPercent'
    $duration = Get-Property $Window 'windowDurationMins'
    $reset = Get-Property $Window 'resetsAt'
    $usedValue = $null
    if ($null -ne $used) {
        $number = 0.0
        if ([double]::TryParse([string]$used, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$number) -and $number -ge 0 -and $number -le 100) { $usedValue = $number }
    }
    $durationValue = $null
    $long = 0L
    if ($null -ne $duration -and [long]::TryParse([string]$duration, [ref]$long) -and $long -gt 0 -and $long -le 525600) { $durationValue = $long }
    $resetValue = $null
    $seconds = 0L
    if ($null -ne $reset -and [long]::TryParse([string]$reset, [ref]$seconds) -and $seconds -gt 0) {
        try { $resetValue = [DateTimeOffset]::FromUnixTimeSeconds($seconds).UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ') } catch { }
    }
    if ($null -eq $usedValue -and $null -eq $resetValue) { return $null }
    return @{ usedPercent = $usedValue; durationMinutes = $durationValue; resetAt = $resetValue }
}

function Convert-OfficialQuota($Result) {
    $buckets = [ordered]@{}
    $legacy = Get-Property $Result 'rateLimits'
    if ($legacy) {
        $id = Get-Property $legacy 'limitId'
        if (-not $id) { $id = 'codex' }
        $buckets[[string]$id] = $legacy
    }
    $grouped = Get-Property $Result 'rateLimitsByLimitId'
    if ($grouped) {
        foreach ($entry in $grouped.PSObject.Properties) {
            $bucket = $entry.Value
            $id = Get-Property $bucket 'limitId'
            if (-not $id) { $id = $entry.Name }
            $buckets[[string]$id] = $bucket
        }
    }
    if ($buckets.Count -eq 0) { throw '官方 Codex 接口未返回额度窗口。' }
    $limits = [System.Collections.Generic.List[object]]::new()
    foreach ($key in $buckets.Keys) {
        if ($key -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$') { continue }
        $bucket = $buckets[$key]
        $primary = Convert-QuotaWindow (Get-Property $bucket 'primary')
        $secondary = Convert-QuotaWindow (Get-Property $bucket 'secondary')
        if ($primary -or $secondary) { $limits.Add(@{ id = $key; primary = $primary; secondary = $secondary }) }
    }
    $main = $buckets['codex']
    $credits = Get-Property $main 'credits'
    if (-not $credits) { $credits = Get-Property $legacy 'credits' }
    $creditValue = $null
    if ($credits) {
        $balance = Get-Property $credits 'balance'
        if ($balance -isnot [string] -or $balance -notmatch '^-?\d+(\.\d+)?$' -or $balance.Length -gt 40) { $balance = $null }
        $unlimited = Get-Property $credits 'unlimited'
        if ($unlimited -isnot [bool]) { $unlimited = $null }
        if ($null -ne $balance -or $unlimited -eq $true) { $creditValue = @{ balance = $balance; unlimited = $unlimited } }
    }
    return @{ plan = 'plus'; limits = @($limits.ToArray() | Select-Object -First 16); credits = $creditValue }
}

function Get-Configuration([string] $SelectedMode) {
    $path = Get-SettingsPath $SelectedMode
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "本机尚未配置 $SelectedMode 模式，请先在 Workbench 下载并运行安装程序。" }
    try { $config = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path)) -ErrorAction Stop }
    catch { throw '本机配对配置无法读取；请重新运行 Workbench 上的安装步骤。' }
    if ((Get-Property $config 'mode') -ne $SelectedMode) { throw '本机配对模式与 MCP 配置不符。' }
    if ((Get-Property $config 'tokenProtected') -notmatch '^.+$') { throw '本机上传密钥缺失；请重新配对。' }
    if ($SelectedMode -eq 'local' -and ($config.bindingKey -notmatch '^[A-Za-z0-9_-]{43}$' -or $config.fingerprint -notmatch '^[a-f0-9]{64}$')) {
        throw '本机账户绑定缺失，请重新配对。'
    }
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
    catch { throw '无法解锁本机上传密钥；请用配置此电脑的 Windows 用户运行 Codex。' }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
    if ($token -notmatch $script:TokenPattern) { throw '本机上传密钥格式错误；请在 Workbench 重新生成。' }
    return $token
}

function Send-Snapshot([string] $SelectedMode, $Config, [string] $Token, $VerifiedSample = $null, [bool] $Background = $false) {
    $now = [DateTimeOffset]::UtcNow
    $usageRows = @()
    $usageHash = ''
    $prevState = $null

    $cfgCodexHome = [string](Get-Property $Config 'codexHome')
    $usageComplete = $true
    if ($SelectedMode -eq 'local') {
        $scan = Get-CodexSessionUsageScan 8 (Get-UsageCachePath $SelectedMode) $cfgCodexHome
        $usageRows = @($scan.rows)
        $usageComplete = [bool]$scan.complete
        $usageHash = Get-UsageRowsFingerprint $usageRows
        $prevState = Read-SyncState $SelectedMode
        if ($Background -and $null -eq $VerifiedSample -and $null -ne $prevState) {
            $lastUsageHash = [string](Get-Property $prevState 'lastUsageHash')
            $lastQuotaCheck = Try-ParseUtcIso (Get-Property $prevState 'lastQuotaCheckUtc')
            $lastUploaded = Try-ParseUtcIso (Get-Property $prevState 'lastUploadedUtc')
            $nextReset = Try-ParseUtcIso (Get-Property $prevState 'nextResetUtc')
            $usageChanged = ($scan.changed -or ($usageHash -ne $lastUsageHash))
            $resetPassed = ($null -ne $nextReset -and $now -ge $nextReset)
            $heartbeatDue = ($null -eq $lastUploaded -or ($now - $lastUploaded).TotalMinutes -ge 30.0)
            $quotaCheckDue = ($null -eq $lastQuotaCheck -or ($now - $lastQuotaCheck).TotalMinutes -ge 15.0)
            if (-not $usageChanged -and -not $resetPassed -and -not $heartbeatDue -and -not $quotaCheckDue) {
                return @{ status = 'skipped-idle'; sampledAt = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture) }
            }
        }
    }

    if ($SelectedMode -eq 'mock') {
        $quota = @{ plan = 'plus'; limits = @(@{
            id = 'codex'
            primary = @{ usedPercent = 24; durationMinutes = 300; resetAt = $now.AddHours(2).ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
            secondary = @{ usedPercent = 42; durationMinutes = 10080; resetAt = $now.AddDays(3).ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
        }); credits = $null }
    } else {
        $sample = $VerifiedSample
        if ($null -eq $sample) { $sample = Get-OfficialQuota ([string]$Config.codexPath) ([string]$Config.fingerprint) ([string]$Config.bindingKey) $cfgCodexHome }
        $quota = $sample.quota
        $now = $sample.sampledAt
    }

    $payloadHash = ''
    $nextResetIso = $null
    if ($SelectedMode -eq 'local') {
        $payloadHash = Get-CodexPayloadFingerprint $quota $usageRows
        $nextResetIso = Get-EarliestFutureResetIso $quota $now
        if ($Background -and $null -eq $VerifiedSample -and $null -ne $prevState) {
            $lastPayloadHash = [string](Get-Property $prevState 'lastPayloadHash')
            $lastUploaded = Try-ParseUtcIso (Get-Property $prevState 'lastUploadedUtc')
            if ($payloadHash -eq $lastPayloadHash -and $null -ne $lastUploaded -and ($now - $lastUploaded).TotalMinutes -lt 30.0) {
                Write-SyncState $SelectedMode ([ordered]@{
                    version = 1
                    lastQuotaCheckUtc = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                    nextResetUtc = $nextResetIso
                    lastUsageHash = $usageHash
                    lastPayloadHash = $lastPayloadHash
                    lastUploadedUtc = $lastUploaded.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                })
                return @{ status = 'skipped-unchanged'; sampledAt = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture) }
            }
        }
    }

    $payloadObj = @{
        version = 1
        mode = $SelectedMode
        eventId = [Guid]::NewGuid().ToString()
        sampledAt = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        quota = $quota
    }
    if ($SelectedMode -eq 'local') {
        $payloadObj.deviceId = Get-DeviceId
        if ($usageComplete -and $usageRows.Count -gt 0) {
            $payloadObj.usage = $usageRows
        }
    }
    $body = ConvertTo-Json -InputObject $payloadObj -Compress -Depth 16
    $uri = (Get-WorkbenchOrigin $Config.origin) + $script:ReportPath
    $headers = @{ Authorization = "Bearer $Token" }
    $bodyBytes = [Text.Encoding]::UTF8.GetBytes($body)
    try {
        $receipt = Invoke-RestMethod -UseBasicParsing -Method Post -Uri $uri -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $bodyBytes -TimeoutSec 15 -MaximumRedirection 0 -ErrorAction Stop
        $receiptStatus = Get-Property $receipt 'status'
        if ($receiptStatus -notin @('stored', 'ignored')) { throw 'Workbench 返回了无法识别的收件状态。' }
        $sampledIso = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
        if ($SelectedMode -eq 'local') {
            Write-SyncState $SelectedMode ([ordered]@{
                version = 1
                lastQuotaCheckUtc = $sampledIso
                nextResetUtc = $nextResetIso
                lastUsageHash = $usageHash
                lastPayloadHash = $payloadHash
                lastUploadedUtc = $sampledIso
            })
        }
        return @{ status = $receiptStatus; sampledAt = $sampledIso }
    } catch {
        $status = 0
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        if ($status -eq 401) { throw 'Workbench 拒绝了上传密钥。请检查是否已撤销或重新生成密钥。' }
        if ($status -eq 400) { throw 'Workbench 拒绝了快照。请检查电脑时间和同步模式。' }
        if ($status -eq 404) { throw '找不到 Workbench 上传接口。请检查服务器地址和试点是否启用。' }
        if ($status -ge 300 -and $status -lt 400) { throw 'Workbench 重定向了上传请求。请通过 HTTPS 或保持本机 SSH 隧道，并检查服务器地址。' }
        throw '无法上传 Codex 额度。请检查网络、Workbench 地址或上报授权后重试。'
    }
}

function Invoke-Sync([string] $SelectedMode, [bool] $Background = $false, [bool] $PersistMissingCodexHome = $false) {
    $config = Get-Configuration $SelectedMode
    $token = Get-PlainToken $config
    try {
        $receipt = Send-Snapshot $SelectedMode $config $token $null $Background
        if ($PersistMissingCodexHome -and $SelectedMode -eq 'local' -and [string]::IsNullOrWhiteSpace([string](Get-Property $config 'codexHome'))) {
            $updatedSettings = [ordered]@{
                version = 1
                mode = [string](Get-Property $config 'mode')
                origin = [string](Get-Property $config 'origin')
                tokenProtected = [string](Get-Property $config 'tokenProtected')
                fingerprint = [string](Get-Property $config 'fingerprint')
                bindingKey = [string](Get-Property $config 'bindingKey')
                codexPath = [string](Get-Property $config 'codexPath')
                codexHome = Resolve-CodexHome ''
            }
            Write-ConnectorFile (Get-SettingsPath $SelectedMode) ($updatedSettings | ConvertTo-Json -Compress) $false
        }
        return $receipt
    } finally { $token = $null }
}

function Test-McpEntry([string] $CodexPath, [string] $ShellPath, [string[]] $LaunchArgs) {
    $entries = & $CodexPath mcp list --json | Out-String
    if ($LASTEXITCODE -ne 0) { throw '无法读取本机 Codex MCP 配置。请检查 Codex CLI 是否正常。' }
    try { $servers = ConvertFrom-Json -InputObject $entries -ErrorAction Stop }
    catch { throw '无法识别 Codex MCP 配置。请更新官方 Codex CLI 后重试。' }
    $current = @($servers | Where-Object { $_.name -eq 'aiw-codex-quota' })
    if ($current.Count -eq 0) { return $false }
    $transport = $current[0].transport
    if ($current.Count -ne 1 -or $transport.type -ne 'stdio' -or $transport.command -ne $ShellPath -or ($transport.args -join "`0") -cne ($LaunchArgs -join "`0")) {
        throw 'Codex 中已有不同配置的 aiw-codex-quota。请先在 Codex 设置中核对同名服务和同步模式，再运行配置程序。'
    }
    if ($current[0].enabled -eq $false) { throw '请先在 Codex 设置中启用 aiw-codex-quota。' }
    $detailJson = & $CodexPath mcp get aiw-codex-quota --json | Out-String
    if ($LASTEXITCODE -ne 0) { throw '无法验证已注册的 Codex MCP。请检查本机 Codex 配置。' }
    $detail = ConvertFrom-Json -InputObject $detailJson
    if ($detail.disabled_tools -contains 'sync_codex_quota' -or ($null -ne $detail.enabled_tools -and $detail.enabled_tools -notcontains 'sync_codex_quota')) {
        throw '当前 Codex 配置已禁用 sync_codex_quota。请在 Codex 中核对该工具的设置。'
    }
    return $true
}

function Setup-Connector([string] $SelectedMode, [string] $SiteUrl) {
    $origin = Get-WorkbenchOrigin $SiteUrl
    Test-WorkbenchConnection $origin
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-codex-quota.ps1'

    # If this computer is already paired for the same Workbench URL, upgrade in place without re-entering a token.
    $existingPath = Get-SettingsPath $SelectedMode
    if (Test-Path -LiteralPath $existingPath -PathType Leaf) {
        $existingOrigin = $null
        try {
            $existingConfig = Get-Configuration $SelectedMode
            $existingOrigin = [string](Get-Property $existingConfig 'origin')
        } catch { }
        if ($existingOrigin -eq $origin) {
            try {
                $receipt = Invoke-Sync $SelectedMode $false $true
                $upgradeState = @{ taskRegistered = $false }
                Invoke-WithInstallLock $installDirectory {
                    if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                        Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
                    }
                    if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
                        try {
                            $upgradeState.taskRegistered = Register-CodexSyncTask $SelectedMode $installedScript $IntervalMinutes -PreserveSchedule
                        } catch {
                            Write-Warning "自动注册 Windows 计划任务失败（不影响本次同步）：$($_.Exception.Message)"
                        }
                    }
                }
                $msg = if ($upgradeState.taskRegistered) { "检测到本机已配对，已自动更新脚本、注册每 $IntervalMinutes 分钟静默定时任务并完成同步（免重配密钥）" } else { '检测到本机已配对，已自动更新脚本并完成同步（免重配密钥）' }
                Write-Host "${msg}。上传回执 $($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
                return
            } catch {
                Write-Warning "本机已有配对但自动同步未通过（$($_.Exception.Message)），将转为重新配对。"
            }
        }
    }

    $codexPath = Get-CodexPath $CodexExe
    $skillDirectory = Join-Path $HOME '.agents\skills\aiw-codex-quota'
    $skillPath = Join-Path $skillDirectory 'SKILL.md'
    $shellName = if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { 'pwsh' }
        elseif ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
    $shell = Join-Path $PSHOME $shellName
    $launchArgs = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', $installedScript, '-Action', 'mcp', '-Mode', $SelectedMode)
    $null = Test-McpEntry $codexPath $shell $launchArgs

    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $randomBytes = New-Object byte[] 32
    try { $random.GetBytes($randomBytes) }
    finally { $random.Dispose() }
    $bindingKey = [Convert]::ToBase64String($randomBytes).TrimEnd([char]'=').Replace('+', '-').Replace('/', '_')
    $resolvedCodexHome = Resolve-CodexHome ''
    $fingerprint = ''
    $verified = $null
    if ($SelectedMode -eq 'local') {
        Write-Host '正在使用官方 Codex App Server 验证 Plus 登录和读取额度…'
        $verified = Get-OfficialQuota $codexPath '' $bindingKey $resolvedCodexHome
        $fingerprint = $verified.fingerprint
    }

    Write-Host "额度快照将上传至 $origin"
    Import-WindowsPowerShellSecurityModule
    $secureInput = Read-Host '请粘贴该 Workbench 的上传密钥（输入隐藏）' -AsSecureString
    $protectedToken = ConvertFrom-SecureString $secureInput
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureInput)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secureInput.Dispose() }
    if ($token -notmatch $script:TokenPattern) { $token = $null; throw '上传密钥格式无效。请从 Workbench 重新生成并复制完整密钥。' }

    $settings = @{
        version = 1
        mode = $SelectedMode
        origin = $origin
        tokenProtected = $protectedToken
        fingerprint = $fingerprint
        bindingKey = $bindingKey
        codexPath = $codexPath
        codexHome = $resolvedCodexHome
    }
    # Verify the key and mode before saving a pairing or changing Codex configuration.
    $receipt = Send-Snapshot $SelectedMode ([pscustomobject]$settings) $token $verified
    $token = $null
    Invoke-WithInstallLock $installDirectory {
        Protect-FileAcl $installDirectory
        $lockPath = Join-Path $installDirectory 'setup.lock'
        try { $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
        catch { throw '无法锁定本机配对目录。请确认当前用户有写权限，并在其他配置窗口完成后重试。' }
        try {
            $registered = Test-McpEntry $codexPath $shell $launchArgs
            if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
            }
            if (-not $registered) {
                & $codexPath mcp add aiw-codex-quota '--' $shell @launchArgs | Out-Null
                if ($LASTEXITCODE -ne 0 -or -not (Test-McpEntry $codexPath $shell $launchArgs)) {
                    throw '快照已接收，本机 MCP 注册失败。检查 Codex 配置后可重新运行安装程序。'
                }
            }
            $null = New-Item -ItemType Directory -Path $skillDirectory -Force
            if (-not [IO.File]::Exists($skillPath)) { Write-ConnectorFile $skillPath ($script:SkillText.Trim() + "`r`n") $false }
            elseif ([IO.File]::ReadAllText($skillPath).Replace("`r`n", "`n").Trim() -cne $script:SkillText.Replace("`r`n", "`n").Trim()) {
                Write-Host "已保留现有 Skill。请确认 $skillPath 调用 sync_codex_quota。"
            }
            Write-ConnectorFile (Get-SettingsPath $SelectedMode) ($settings | ConvertTo-Json -Compress) $false
        } finally { $lock.Dispose() }
        if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
            try {
                $null = Register-CodexSyncTask $SelectedMode $installedScript $IntervalMinutes
            } catch {
                Write-Warning "自动注册 Windows 计划任务失败（不影响已保存的配对）：$($_.Exception.Message)"
            }
        }
    }
    Write-Host "配置完成。上传回执 $($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
    Write-Host '请刷新爱之家网页查看最新额度与用量；后续由 Windows 计划任务后台自动刷新，无需手动触发。'
}

function Install-TaskAndSync([string] $SelectedMode) {
    $null = Get-Configuration $SelectedMode
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-codex-quota.ps1'
    $installState = @{ taskRegistered = $false }
    Invoke-WithInstallLock $installDirectory {
        if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
            Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
        }
        try {
            $installState.taskRegistered = Register-CodexSyncTask $SelectedMode $installedScript $IntervalMinutes
        } catch {
            Write-Warning "自动注册 Windows 计划任务失败（仍会继续本次同步）：$($_.Exception.Message)"
        }
    }
    $receipt = Invoke-Sync $SelectedMode $false $true
    $statusText = if ($installState.taskRegistered) { '已完成升级、注册定时任务并同步' } else { '已更新脚本并完成本次同步' }
    Write-Host "${statusText}。上传回执 $($receipt | ConvertTo-Json -Compress)" -ForegroundColor Green
}

function Start-Mcp([string] $SelectedMode) {
    $utf8 = [Text.UTF8Encoding]::new($false)
    $reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8, $true)
    $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8)
    $writer.NewLine = "`n"
    $writer.AutoFlush = $true
    $supportedVersions = @('2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05')
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            try { $request = ConvertFrom-Json -InputObject $line -ErrorAction Stop }
            catch { continue }
            $id = Get-Property $request 'id'
            $method = [string](Get-Property $request 'method')
            if ($null -eq $id) { continue }
            $response = $null
            $errorResponse = $null
            switch ($method) {
                'initialize' {
                    $params = Get-Property $request 'params'
                    $requestedVersion = [string](Get-Property $params 'protocolVersion')
                    $negotiatedVersion = if ($requestedVersion -and ($supportedVersions -contains $requestedVersion)) { $requestedVersion } else { '2025-06-18' }
                    $response = @{ protocolVersion = $negotiatedVersion; capabilities = @{ tools = @{ listChanged = $false } }; serverInfo = @{ name = 'ai-workbench-codex-quota'; version = '0.1.0' } }
                }
                'ping' { $response = @{} }
                'tools/list' {
                    $response = @{ tools = @(@{ name = 'sync_codex_quota'; description = '读取配对的 Codex Plus 额度并直接上传到 Workbench。仅返回上传状态和采样时间。'; inputSchema = @{ type = 'object'; properties = @{}; additionalProperties = $false }; annotations = @{ readOnlyHint = $false; destructiveHint = $false; openWorldHint = $true } }) }
                }
                'tools/call' {
                    $params = Get-Property $request 'params'
                    $toolArguments = Get-Property $params 'arguments'
                    if ((Get-Property $params 'name') -ne 'sync_codex_quota' -or ($null -ne $toolArguments -and ($toolArguments -isnot [pscustomobject] -or @($toolArguments.PSObject.Properties).Count -ne 0))) {
                        $response = @{ content = @(@{ type = 'text'; text = '仅支持无参数调用 sync_codex_quota。' }); isError = $true }
                    } else {
                        try {
                            $receipt = Invoke-Sync $SelectedMode | ConvertTo-Json -Compress
                            $response = @{ content = @(@{ type = 'text'; text = $receipt }); isError = $false }
                        } catch {
                            $response = @{ content = @(@{ type = 'text'; text = $_.Exception.Message }); isError = $true }
                        }
                    }
                }
                default {
                    $errorResponse = @{ jsonrpc = '2.0'; id = $id; error = @{ code = -32601; message = 'Method not found' } }
                }
            }
            if ($null -ne $errorResponse) {
                $writer.WriteLine(($errorResponse | ConvertTo-Json -Compress -Depth 30))
            } else {
                $writer.WriteLine((@{ jsonrpc = '2.0'; id = $id; result = $response } | ConvertTo-Json -Compress -Depth 30))
            }
        }
    } finally {
        try { $writer.Flush() } catch { }
    }
}

function Invoke-CodexSelfTest([string] $SelectedMode, [string] $OutPath, [string] $Nonce) {
    if ([string]::IsNullOrWhiteSpace($OutPath) -or [string]::IsNullOrWhiteSpace($Nonce)) {
        throw 'self-test 缺少 -SelfTestFile 或 -SelfTestNonce 参数。'
    }
    $config = Get-Configuration $SelectedMode
    $token = Get-PlainToken $config
    $token = $null
    $payload = (@{ ok = $true; nonce = $Nonce; mode = $SelectedMode; at = [DateTimeOffset]::UtcNow.ToString('o') } | ConvertTo-Json -Compress)
    Write-ConnectorFile $OutPath $payload $false
}

function Repair-CodexSyncTask([string] $SelectedMode) {
    $settingsPath = Get-SettingsPath $SelectedMode
    if (-not (Test-Path -LiteralPath $settingsPath -PathType Leaf)) {
        Write-Output (@{ client = 'codex'; status = 'not-configured'; message = '本机未配置 Codex 同步' } | ConvertTo-Json -Compress)
        return
    }
    $installDirectory = Get-InstallDirectory
    $installedScript = Join-Path $installDirectory 'ai-workbench-codex-quota.ps1'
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
                Write-Output (@{ client = 'codex'; status = 'scripts-updated-no-task'; message = '已更新静默脚本（原无定时任务，保持未启用）' } | ConvertTo-Json -Compress)
                return
            }
            $reg = Register-CodexSyncTask $SelectedMode $installedScript $IntervalMinutes -PreserveSchedule -FailClosed -SilentOutput -ProbeScript $PSCommandPath -BeforeCommit $commitScript
            Write-Output (@{ client = 'codex'; status = 'repaired'; engine = $reg.engine; interval = $reg.interval; enabled = $reg.enabled; scheduleLabel = $reg.scheduleLabel } | ConvertTo-Json -Compress)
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
            Write-Output (@{ client = 'codex'; status = 'error'; rolledBack = $rolledBack; message = $errMsg } | ConvertTo-Json -Compress)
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
                $receipt = Invoke-Sync $Mode ([bool]$Quiet) | ConvertTo-Json -Compress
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
        'install-task' { Install-TaskAndSync $Mode }
        'repair-task' { Repair-CodexSyncTask $Mode }
        'self-test' { Invoke-CodexSelfTest $Mode $SelfTestFile $SelfTestNonce }
        'uninstall-task' { Unregister-CodexSyncTask $Mode }
        'mcp' { Start-Mcp $Mode }
    }
} catch {
    if ($Action -eq 'mcp') {
        try {
            $errWriter = [IO.StreamWriter]::new([Console]::OpenStandardError(), [Text.UTF8Encoding]::new($false))
            $errWriter.AutoFlush = $true
            $errWriter.WriteLine($_.Exception.Message)
        } catch { }
        exit 1
    }
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}
