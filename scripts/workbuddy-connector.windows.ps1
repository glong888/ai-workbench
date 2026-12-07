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

    [string] $WorkbuddyHome,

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

$script:ReportPath = '/api/workbuddy-connector/snapshots'
$script:TokenPattern = '^aiw_wb_[A-Za-z0-9_-]{43}$'
$script:WindowDays = 31

function Get-Property($Object, [string] $Name) {
    if ($null -eq $Object) { return $null }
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
    $dbl = 0.0
    if ([double]::TryParse([string]$val, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$dbl) -and -not [double]::IsNaN($dbl) -and -not [double]::IsInfinity($dbl) -and $dbl -gt 0) {
        return [long][Math]::Truncate($dbl)
    }
    return 0L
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

function Get-WorkbuddyUsageScan([string] $HomeDir, [int] $LookbackDays = 31) {
    $utcNow = [DateTimeOffset]::UtcNow
    $nowMs = $utcNow.ToUnixTimeMilliseconds()
    $today = $utcNow.AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    $earliest = $utcNow.AddHours(8).AddDays(-($LookbackDays - 1)).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    $mtimeCutoff = $utcNow.AddDays(-($LookbackDays + 2)).UtcDateTime

    $agg = @{}
    $creditsByDate = @{}
    $seenRequests = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $eventSeq = 0L
    $filesScanned = 0
    $eventsScanned = 0
    $contextTokens = $null
    $latestContextTs = -1L
    $firstDate = $null

    $projectsDir = Join-Path $HomeDir 'projects'
    if (Test-Path -LiteralPath $projectsDir -PathType Container) {
        $projectDirs = @(Get-ChildItem -LiteralPath $projectsDir -Directory -ErrorAction SilentlyContinue)
        foreach ($proj in $projectDirs) {
            $files = @(Get-ChildItem -LiteralPath $proj.FullName -Filter '*.jsonl' -File -ErrorAction SilentlyContinue | Where-Object { $_.Length -le 536870912 -and $_.LastWriteTimeUtc -ge $mtimeCutoff })
            foreach ($file in $files) {
                $filesScanned++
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
                        if ($tsMs -le 0 -or $tsMs -gt ($nowMs + 300000L)) { continue }

                        $date = [DateTimeOffset]::FromUnixTimeMilliseconds($tsMs).AddHours(8).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                        if ($date -lt $earliest -or $date -gt $today) { continue }

                        $eventsScanned++
                        if ($null -eq $firstDate -or $date -lt $firstDate) { $firstDate = $date }

                        if ($entryType -eq 'context-usage') {
                            $ctxVal = Get-Property $entry 'contextTokens'
                            if ($null -ne $ctxVal) {
                                $ctxNum = Get-LongProp $entry 'contextTokens'
                                if ($tsMs -ge $latestContextTs) {
                                    $latestContextTs = $tsMs
                                    $contextTokens = $ctxNum
                                }
                            }
                            continue
                        }

                        $creditVal = Get-DoubleProp $provider 'credit'
                        if ($creditVal -le 0.0 -and $null -ne $rawUsage) {
                            $creditVal = Get-DoubleProp $rawUsage 'credit'
                        }

                        if ($entryType -eq 'credit-usage') {
                            $prevCredit = if ($creditsByDate.ContainsKey($date)) { [double]$creditsByDate[$date] } else { 0.0 }
                            $creditsByDate[$date] = $prevCredit + $creditVal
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
                            if ([string]::IsNullOrWhiteSpace($msgId)) { $msgId = "line-$eventSeq" }
                            $dedupeKey = "$traceId|$msgId"
                        }
                        if (-not $seenRequests.Add($dedupeKey)) { continue }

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

                        $prevCredit = if ($creditsByDate.ContainsKey($date)) { [double]$creditsByDate[$date] } else { 0.0 }
                        $creditsByDate[$date] = $prevCredit + $creditVal

                        $modelName = Get-NormalizedModel $provider
                        $key = "$date|$modelName"
                        if (-not $agg.ContainsKey($key)) {
                            $agg[$key] = @{
                                date = $date
                                model = $modelName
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
                        $b.requests += $reqs
                        $b.inputTokens += $inTok
                        $b.cachedInputTokens += $cachedTok
                        $b.outputTokens += $outTok
                        $b.reasoningOutputTokens += $reasonTok
                        $b.totalTokens += $totTok
                        $b.credits += $creditVal
                    }
                } catch {
                    # Ignore locked or partially rotated session files.
                } finally {
                    if ($null -ne $reader) { $reader.Dispose() }
                    elseif ($null -ne $stream) { $stream.Dispose() }
                }
            }
        }
    }

    $rows = [System.Collections.Generic.List[object]]::new()
    $sorted = @($agg.Values | Where-Object { $_.requests -gt 0L -or $_.totalTokens -gt 0L } | Sort-Object @{ Expression = { $_.date }; Descending = $false }, @{ Expression = { $_.totalTokens }; Descending = $true } | Select-Object -First 400)
    foreach ($r in $sorted) {
        $rowCredits = if ($r.credits -gt 0.0) { [Math]::Round([double]$r.credits, 4) } else { $null }
        $rowObj = @{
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
        quota = @{
            planLabel = $null
            creditsToday = $todayCredits
            creditsWindow = $windowCreditsOut
            windowDays = $LookbackDays
            contextTokens = $contextTokens
            contextWindow = $null
        }
        filesScanned = $filesScanned
        eventsScanned = $eventsScanned
        firstDate = $firstDate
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

function Get-PlainToken($Config) {
    try { $secure = ConvertTo-SecureString ([string]$Config.tokenProtected) -ErrorAction Stop }
    catch { throw '无法解锁本机上传密钥，请使用最初配置此电脑的 Windows 账号运行。' }
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $secure.Dispose() }
    if ($token -notmatch $script:TokenPattern) { throw '本机上传密钥格式错误，请在爱之家重新生成。' }
    return $token
}

function Register-WorkbuddySyncTask([string] $SelectedMode, [string] $InstalledScript, [int] $Minutes) {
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
    $taskDef.RegistrationInfo.Description = 'AI Workbench WorkBuddy local usage periodic sync'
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
    Write-Host "已注册 Windows 计划任务 '$taskName'（每 $clamped 分钟后台静默同步 WorkBuddy 用量）。" -ForegroundColor Green
    return $true
}

function Unregister-WorkbuddySyncTask([string] $SelectedMode) {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
    $taskName = Get-TaskName $SelectedMode
    try {
        $service = New-Object -ComObject 'Schedule.Service'
        $service.Connect()
        $service.GetFolder('\').DeleteTask($taskName, 0)
        Write-Host "已移除 Windows 计划任务 '$taskName'。"
    } catch { }
}

function Send-Snapshot([string] $SelectedMode, $Config, [string] $Token, $PreScanned = $null) {
    $now = [DateTimeOffset]::UtcNow
    $device = Get-DeviceInfo
    $scan = $PreScanned
    if ($null -eq $scan) {
        if ($SelectedMode -eq 'mock') {
            $scan = Get-MockScan
        } else {
            $homeDir = Resolve-WorkbuddyHome ([string](Get-Property $Config 'workbuddyHome'))
            $scan = Get-WorkbuddyUsageScan $homeDir $script:WindowDays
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

function Invoke-Sync([string] $SelectedMode) {
    if ($DryRun) {
        $scan = if ($SelectedMode -eq 'mock') { Get-MockScan } else {
            $cfgHome = $null
            try { $cfgHome = [string](Get-Property (Get-Configuration $SelectedMode) 'workbuddyHome') } catch { }
            $targetHome = if ($WorkbuddyHome) { $WorkbuddyHome } else { $cfgHome }
            $resolved = Resolve-WorkbuddyHome $targetHome
            Get-WorkbuddyUsageScan $resolved $script:WindowDays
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
    try { return Send-Snapshot $SelectedMode $config $token }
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
                if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
                    Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
                }
                $receipt = Invoke-Sync $SelectedMode
                $taskRegistered = $false
                if (-not $SkipTask -and $SelectedMode -eq 'local' -and [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
                    try {
                        $taskRegistered = Register-WorkbuddySyncTask $SelectedMode $installedScript $IntervalMinutes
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

    $null = New-Item -ItemType Directory -Path $installDirectory -Force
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
    if ([IO.Path]::GetFullPath($PSCommandPath) -ne [IO.Path]::GetFullPath($installedScript)) {
        Write-ConnectorFile $installedScript ([IO.File]::ReadAllText($PSCommandPath)) $true
    }
    $taskRegistered = $false
    try {
        $taskRegistered = Register-WorkbuddySyncTask $SelectedMode $installedScript $IntervalMinutes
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
        'uninstall-task' { Unregister-WorkbuddySyncTask $Mode }
    }
} catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}
