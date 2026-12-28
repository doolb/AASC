#Requires -Version 5.1
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [string]$HostOutput = "$PSScriptRoot\..\tools\WindowsUnifiedHost\bin\Release\net10.0-windows\win-x64",
    [string]$ClientOutput = "$PSScriptRoot\..\..\virtual-desktop-client\src\Client.Wpf\bin\Release\net10.0-windows\win-x64",
    [string]$FfmpegRoot = 'D:\Temp\vd-streamer-rebuild-run',
    [string]$GpuRoot = 'D:\AASC\VirtualDesktopStreamer\plugins\gpu-encoder',
    [ValidateSet('auto','libopenh264','libx264','h264_nvenc','h264_qsv','h264_amf')][string]$Encoder = 'auto',
    [ValidateRange(6,60)][int]$Seconds = 10,
    [switch]$AllowIdleExit,
    [switch]$PreflightOnly,
    [switch]$CheckCompute
)
$ErrorActionPreference = 'Stop'
$production = 'C:\Program Files\Virtual Desktop Streamer\VirtualDesktop.Streamer.exe'
$channels = @(38810,38820,38830,38840)
$base = Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktop.Net10'
$runId = [Guid]::NewGuid().ToString('N')
$work = Join-Path $base "Check-$runId"
$bin = Join-Path $work 'host'
$client = Join-Path $work 'client'
# 生成一次性测试账号。客户端和宿主进行正常授权和发现，测试结束后移除本次身份。
$account = 'aasc' + $runId.Substring(0,12)
$utf8 = New-Object System.Text.UTF8Encoding($false)
$results = [ordered]@{run=$runId;started=[DateTime]::UtcNow.ToString('o');passed=$false}
$original = $null
$mustRestore = $false
$originalDigest = ''
$originalFiles = @{}
$profiles = New-Object 'System.Collections.Generic.List[string]'

function Assert-PlainPath([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    $folder = [IO.Path]::GetDirectoryName($production)
    if ($full.Equals($folder,[StringComparison]::OrdinalIgnoreCase) -or $full.StartsWith($folder+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Production folder is never a staging directory'}
    while ($full) {
        if (Test-Path -LiteralPath $full) {
            if (([IO.File]::GetAttributes($full) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {throw 'Reparse point in isolated path'}
        }
        $next = [IO.Path]::GetDirectoryName($full)
        if ($next -eq $full) {break}
        $full = $next
    }
}
function Copy-BinaryTree([string]$Source,[string]$Destination,[string]$Entry) {
    $from = [IO.Path]::GetFullPath($Source)
    Assert-PlainPath $from
    if (!(Test-Path -LiteralPath "$from\$Entry" -PathType Leaf)) {throw "Missing build output $Entry"}
    if (Get-ChildItem -LiteralPath $from -Recurse -Attributes ReparsePoint) {throw 'Refusing to copy linked files'}
    [void][IO.Directory]::CreateDirectory($Destination)
    Get-ChildItem -LiteralPath $from | ForEach-Object {Copy-Item -LiteralPath $_.FullName -Destination $Destination -Recurse}
    if ((Get-FileHash -LiteralPath "$from\$Entry").Hash -ne (Get-FileHash -LiteralPath "$Destination\$Entry").Hash) {throw "Copy mismatch $Entry"}
}
function Initialize-TestFiles {
    if (![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {throw 'An interactive Windows desktop is required'}
    Assert-PlainPath $work
    if (Test-Path -LiteralPath $work) {throw 'Refusing to reuse an earlier check'}
    [void][IO.Directory]::CreateDirectory($work)
    Write-Host "Net10 check $work"
    $runtime = & "$env:ProgramFiles\dotnet\dotnet.exe" --list-runtimes
    if (!($runtime -match '^Microsoft.WindowsDesktop.App 10\.')) {throw 'Windows Desktop Runtime 10 missing'}
    Copy-BinaryTree $HostOutput $bin 'WindowsUnifiedHost.exe'
    Copy-BinaryTree $ClientOutput $client 'Client.Wpf.exe'
    Assert-PlainPath $FfmpegRoot
    foreach ($file in (Get-ChildItem -LiteralPath $FfmpegRoot -File | Where-Object Name -Match '^(ffmpeg\.exe|(avcodec|avdevice|avformat|avfilter|avutil|swresample|swscale|postproc)-\d+\.dll|(?:lib)?openh264[\d.-]*\.dll)$')) {
        Assert-PlainPath $file.FullName
        Copy-Item -LiteralPath $file.FullName -Destination $bin
    }
    & "$bin\ffmpeg.exe" -version | Select-Object -First 1 | Out-Host
    if ($LASTEXITCODE -ne 0) {throw 'FFmpeg load failed'}
    Assert-PlainPath $GpuRoot
    $version = (Get-Content -LiteralPath "$GpuRoot\current.json" -Raw -Encoding UTF8 | ConvertFrom-Json).version
    if ($version -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$') {throw 'Invalid GPU package version'}
    $package = "$GpuRoot\versions\$version"
    Assert-PlainPath $package
    $manifest = Get-Content -LiteralPath "$package\plugin-package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.id -ne 'gpu-encoder' -or $manifest.version -ne $version) {throw 'GPU package identity mismatch'}
    foreach ($f in $manifest.files) {
        if ($f.path -notmatch '^native/(AascGpuEncoder\.dll|shaders/[a-zA-Z0-9_+.-]+\.(h|cso|hlsl))$') {continue}
        $source = Join-Path $package $f.path
        $dest = Join-Path $bin $f.path
        Assert-PlainPath $source
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
        Copy-Item -LiteralPath $source -Destination $dest
        if ((Get-FileHash -LiteralPath $dest).Hash -ne $f.sha256) {throw 'GPU native file digest mismatch'}
    }
    foreach ($inputFile in @("$bin\native\AascGpuEncoder.dll","$bin\browser\BrowserMedia.exe","$client\Client.Wpf.dll")) {
        if (!(Test-Path -LiteralPath $inputFile -PathType Leaf)) {throw 'Missing staged dependency'}
    }
    $results.hostSha256 = (Get-FileHash "$bin\WindowsUnifiedHost.dll").Hash
    $results.clientSha256 = (Get-FileHash "$client\Client.Wpf.dll").Hash
}

function Assert-Listeners([int]$ProcessId,[int]$Offset) {
    # HTTP.sys 在 TCP 表显示 PID 4。逐个从请求队列核实注册进程，禁止仅按端口报告成功。
    $queues = (netsh http show servicestate view=requestq | Out-String)
    foreach ($port in @(38890,38960)) {
        $endpoint = $port + $Offset
        $registered = [regex]::Match($queues,"(?im)^\s*HTTP://\+:$($endpoint)/")
        if (!$registered.Success) {
            $queues -split "\r?\n" | Where-Object {$_ -match ":$($endpoint)\b"} | ForEach-Object {Write-Host $_}
            throw "No HTTP registration $endpoint"
        }
        $owners = [regex]::Matches($queues.Substring(0,$registered.Index),'(?im)^\s*ID:\s*(\d+),\s*image:')
        if (!$owners.Count -or [int]$owners[$owners.Count-1].Groups[1].Value -ne $ProcessId) {throw "Wrong HTTP process $endpoint"}
    }
    $tls = @(Get-NetTCPConnection -LocalPort (38961+$Offset) -State Listen -ErrorAction SilentlyContinue)
    if ($tls.Count -ne 1 -or $tls[0].OwningProcess -ne $ProcessId) {throw 'Gateway PID mismatch'}
    $listing = Invoke-RestMethod -Uri ("http://127.0.0.1:"+(38890+$Offset)+"/plugins") -TimeoutSec 4
    $names = @($listing.plugins | Where-Object running | ForEach-Object id | Sort-Object)
    if (($names -join ',') -ne 'gpu-encoder,plugin-dashboard,remote-gamepad') {throw 'Missing live plugin'}
    $udp = @(Get-NetUDPEndpoint -LocalPort (38850+$Offset) -ErrorAction SilentlyContinue)
    if (!$udp.Count -or @($udp | Where-Object OwningProcess -ne $ProcessId).Count) {throw 'Discovery PID mismatch'}
    return $names
}
function Invoke-MediaProbe([string]$Mode,[string]$Directory,[int]$ServerId,[int]$Offset) {
    $output = "$Directory\$Mode.json"
    $direct = $Mode -eq 'direct'
    $expected = if ($direct) {'direct'} else {'plugin'}
    $env:VD_PROBE_SECONDS = [string]$Seconds
    $env:VD_PROBE_SOURCE = if ($Mode -eq 'compute') {'compute'} else {'native'}
    $env:VD_PROBE_TRANSPORT = 'fmp4'
    $parameters = if ($direct) {
        "--direct-test 127.0.0.1 $account ""$output"""
    } else {
        "--native-test 127.0.0.1 $(38960+$Offset) ""$Directory\admin-token.txt"" ""$output"""
    }
    $probe = Start-Process -FilePath "$client\Client.Wpf.exe" -WorkingDirectory $client -ArgumentList $parameters -PassThru -RedirectStandardError "$output.stderr"
    # Windows PowerShell 5.1 在进程结束前必须保留句柄，否则 ExitCode 可能为空。
    [void]$probe.Handle
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $observed = @()
    try {
        while (!$probe.WaitForExit(300)) {
            if ($watch.Elapsed.TotalSeconds -gt $Seconds+45) {throw "Client timeout $Mode"}
            if ($direct -and $observed.Count -ne 4) {
                $observed = @(Get-NetTCPConnection -OwningProcess $ServerId -State Established -ErrorAction SilentlyContinue |
                    Where-Object {$channels -contains $_.LocalPort} | Select-Object -ExpandProperty LocalPort -Unique | Sort-Object)
            }
        }
        if ($probe.ExitCode -ne 0 -or !(Test-Path -LiteralPath $output)) {throw "No successful probe process $Mode code=$($probe.ExitCode)"}
        $r = Get-Content -LiteralPath $output -Raw -Encoding UTF8 | ConvertFrom-Json
        if (!$r.passed -or $r.connectionMode -ne $expected -or $r.frames -lt 30 -or $r.width -lt 1 -or $r.height -lt 1 -or !$r.audioPlaying -or $r.audioBytes -lt 1920) {throw "Media verification failed $Mode"}
        if ($direct -and $observed.Count -ne 4) {throw 'Direct probe lacks four simultaneous channels'}
        # 以实际取到的帧数核算整个探测窗口，不能直接使用请求的编码帧率。
        $fps = [Math]::Round($r.frames / [double]$Seconds, 2)
        if ($r.frames -lt 10 * $Seconds) {throw "Low frame rate $Mode ($fps fps)"}
        return [ordered]@{mode=$r.connectionMode;transport=$r.transport;frames=$r.frames;fps=$fps;dropped=$r.dropped;width=$r.width;height=$r.height;
            audioBytes=$r.audioBytes;audioPlaying=$r.audioPlaying;latency=$r.timings.frameLatency;received=$r.timings.received;presented=$r.timings.presented;ports=$observed;seconds=$Seconds}
    } finally {
        # 只可回收本次新建、路径和 PID 均匹配的测试客户端。
        if (!$probe.HasExited -and $probe.Path -eq "$client\Client.Wpf.exe") {
            [void]$probe.CloseMainWindow()
            if (!$probe.WaitForExit(4000)) {$probe.Kill();[void]$probe.WaitForExit(3000)}
        }
    }
}

function Invoke-HostCheck([bool]$Preview) {
    $phase = if ($Preview) {'preflight'} else {'live'}
    $flag = if ($Preview) {'--preflight'} else {'--verify'}
    $offset = if ($Preview) {1000} else {0}
    $name = "Check-$runId-$phase"
    $directory = "$base\$name"
    Assert-PlainPath $directory
    if (Test-Path -LiteralPath $directory) {throw 'Profile already exists'}
    [void][IO.Directory]::CreateDirectory($directory)
    $profiles.Add($directory)
    $settings = @{Accounts=@($account);Encoder=$Encoder;Monitor=0;Fps=60;Kbps=16000;Clipboard=$false}
    [IO.File]::WriteAllText("$directory\settings.json",($settings|ConvertTo-Json),$utf8)
    $process = Start-Process -FilePath "$bin\WindowsUnifiedHost.exe" -ArgumentList "--profile $name $flag" -WorkingDirectory $bin -PassThru
    [void]$process.Handle
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(35)
        do {
            Start-Sleep -Milliseconds 200
            if ($process.HasExited) {throw "Host exited before readiness $phase"}
            if ([DateTime]::UtcNow -gt $deadline) {throw "Host readiness timeout $phase"}
            $state = $null
            if (Test-Path -LiteralPath "$directory\status.json") {
                $state = Get-Content -LiteralPath "$directory\status.json" -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($state.error) {throw "Host startup failed $phase $($state.error)"}
            }
        } until ($state.ready)
        if ($state.pid -ne $process.Id -or !$state.gpu -or !$state.gatewayAuthenticated -or !$state.protocol -or $state.preflight -ne $Preview -or $process.Path -ne "$bin\WindowsUnifiedHost.exe") {throw 'Invalid host identity or capabilities'}
        $check = [ordered]@{pid=$process.Id;plugins=@(Assert-Listeners $process.Id $offset);gatewayAuthenticated=$state.gatewayAuthenticated}
        $results[$phase] = $check
        if (!$Preview) {$check.direct = Invoke-MediaProbe 'direct' $directory $process.Id $offset}
        $check.native = Invoke-MediaProbe 'native' $directory $process.Id $offset
        if ($Preview -and $CheckCompute) {$check.compute = Invoke-MediaProbe 'compute' $directory $process.Id $offset}
        $check.after = @(Assert-Listeners $process.Id $offset)
        Write-Host "Verified $phase PID $($process.Id)"
    } finally {
        [IO.File]::WriteAllText("$directory\stop.request",'stop',$utf8)
        if (!$process.WaitForExit(15000)) {
            # 生产进程不能强杀。唯一允许超时回收的是本次启动且路径匹配的隔离宿主。
            if ($process.Path -eq "$bin\WindowsUnifiedHost.exe") {$process.Kill();[void]$process.WaitForExit(5000)}
            throw "Isolated host stop timeout $phase"
        }
        if ($process.ExitCode -ne 0) {throw "Isolated host exit code $($process.ExitCode)"}
    }
}

function Get-ProductionInstance {
    $instances = @(Get-Process -Name VirtualDesktop.Streamer -ErrorAction SilentlyContinue)
    if ($instances.Count -gt 1) {throw 'Multiple Streamer instances found'}
    if (!$instances.Count) {return $null}
    $instance = $instances[0]
    if ($instance.Path -ne $production -or $instance.SessionId -ne (Get-Process -Id $PID).SessionId) {throw 'Unknown Streamer instance or session'}
    return $instance
}
function Assert-IdleStreamer($Instance) {
    # 网关和常驻 Relay 目录连接可空闲运行。媒体/隧道子进程、非监听的入站连接均视为有人使用。
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($Instance.Id)")
    foreach ($child in $children) {
        if ($child.Name -ne 'BrowserMedia.exe' -or $child.CommandLine -notmatch '\boriginal-(gateway|relay)\b') {throw 'Streamer has an active or unknown worker'}
        $workers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($child.ProcessId)")
        foreach ($worker in $workers) {
            if ($worker.ExecutablePath -ne "$env:WINDIR\System32\conhost.exe") {throw 'Streamer has active relay workers'}
        }
        if (Get-NetUDPEndpoint -OwningProcess $child.ProcessId -ErrorAction SilentlyContinue) {throw 'Streamer has active media sockets'}
    }
    $all = @(Get-NetTCPConnection)
    $active = @($all | Where-Object {($_.LocalPort -in ($channels+@(38890,38960,38961)) -or $_.OwningProcess -eq $Instance.Id) -and $_.State -notin 'Listen','Bound','TimeWait','Closed'})
    if ($active.Count) {throw 'Streamer has active TCP connections'}
    $discovery = @(Get-NetUDPEndpoint -LocalPort 38850)
    if (!$discovery.Count -or @($discovery|Where-Object OwningProcess -ne $Instance.Id).Count) {throw 'Production discovery owner changed'}
    if ($Instance.HasExited) {throw 'Production process changed'}
}
function Restore-Production {
    if (!$mustRestore) {return}
    $restored = Get-ProductionInstance
    if (!$restored) {
        $restored = Start-Process -FilePath $production -WorkingDirectory (Split-Path $production) -PassThru
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(50)
    do {
        Start-Sleep -Milliseconds 600
        $restored = Get-ProductionInstance
        if ([DateTime]::UtcNow -gt $deadline) {throw 'Production service readiness timeout'}
        if (!$restored) {continue}
        $udp = Get-NetUDPEndpoint -LocalPort 38850 -OwningProcess $restored.Id -ErrorAction SilentlyContinue
        $ports = @(Get-NetTCPConnection -LocalPort 38890,38960,38961 -State Listen -ErrorAction SilentlyContinue|Select-Object -ExpandProperty LocalPort -Unique)
    } until ($restored -and $udp -and $ports.Count -eq 3)
    if ($originalDigest -ne (Get-FileHash -LiteralPath $production).Hash) {throw 'Production executable digest changed'}
    foreach ($path in $originalFiles.Keys) {
        if ($originalFiles[$path] -ne (Get-FileHash -LiteralPath $path).Hash) {throw 'Production configuration digest changed'}
    }
    $results.verifiedProductionFiles = 1 + $originalFiles.Count
    $results.restored = $restored.Id
    Write-Host "Production restored PID $($restored.Id)"
}

try {
    Initialize-TestFiles
    Invoke-HostCheck $true
    if (!$PreflightOnly) {
        $original = Get-ProductionInstance
        if ($original) {
            if (!$AllowIdleExit) {throw 'Production is running. A normal idle exit requires -AllowIdleExit'}
            [void]$original.Handle
            $results.original = $original.Id
            $originalDigest = (Get-FileHash -LiteralPath $production).Hash
            foreach ($file in (Get-ChildItem -LiteralPath (Split-Path $production) -File | Where-Object Name -Match '\.(ini|config|json|xml)$')) {
                $originalFiles[$file.FullName] = (Get-FileHash -LiteralPath $file.FullName).Hash
            }
            Assert-IdleStreamer $original
            Start-Sleep -Milliseconds 800
            Assert-IdleStreamer $original
            $mustRestore = $true
            $exitRequest = Start-Process -FilePath $production -ArgumentList '-exit' -WorkingDirectory (Split-Path $production) -PassThru
            if (!$original.WaitForExit(15000) -or !$exitRequest.WaitForExit(5000)) {throw 'Graceful production exit failed'}
            if ($original.ExitCode -ne 0) {throw 'Unexpected production exit code'}
        }
        if (Get-NetUDPEndpoint -LocalPort 38850 -ErrorAction SilentlyContinue) {throw 'Discovery still occupied'}
        if (Get-NetTCPConnection -LocalPort ($channels+@(38890,38960,38961)) -State Listen,Bound,Established -ErrorAction SilentlyContinue) {throw 'Required ports still occupied'}
        Invoke-HostCheck $false
    }
    $results.passed = $true
} catch {
    $results.error = $_.Exception.Message
    $results.line = $_.InvocationInfo.ScriptLineNumber
    throw
} finally {
    try {Restore-Production}
    catch {$results.passed = $false;$results.restoreError = $_.Exception.Message;throw}
    finally {
        foreach ($directory in $profiles) {
            foreach ($file in @('settings.json','admin-token.txt','pfx-password.txt','controller.pfx','gateway.pfx','data\remote-gamepad\remote-gamepad.json')) {
                $target = Join-Path $directory $file
                if (Test-Path -LiteralPath $target -PathType Leaf) {Assert-PlainPath $target;Remove-Item -LiteralPath $target}
            }
        }
        if (Test-Path -LiteralPath $work) {
            $results.finished = [DateTime]::UtcNow.ToString('o')
            $report = $results | ConvertTo-Json -Depth 8
            [IO.File]::WriteAllText("$work\report.json",$report,$utf8)
            Write-Host $report
        }
    }
}
