param(
    [Parameter(Mandatory=$true)][string]$StreamerPath,
    [Parameter(Mandatory=$true)][string]$PluginPath,
    [Parameter(Mandatory=$true)][string]$ReportPath,
    [string]$TestRoot = $env:TEMP
)
$ErrorActionPreference = 'Stop'
$previousHome = $env:VD_PLUGIN_HOME
$testProcess = $null
$testHome = $null
$restoreNormal = $false
$report = [ordered]@{ passed=$false; phase='initializing' }

function Stop-TestTarget($Process) {
    $Process.Refresh()
    if ($Process.HasExited) { return }
    [void]$Process.CloseMainWindow()
    if (-not $Process.WaitForExit(5000)) {
        Stop-Process -Id $Process.Id -Force
        [void]$Process.WaitForExit(5000)
    }
}

try {
    $StreamerPath = (Resolve-Path -LiteralPath $StreamerPath).Path
    $PluginPath = (Resolve-Path -LiteralPath $PluginPath).Path
    $testHome = Join-Path $TestRoot ('AascVdHostTest-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $testHome | Out-Null
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $probe.Start()
    $port = $probe.LocalEndpoint.Port
    $probe.Stop()
    $base = 'http://127.0.0.1:' + $port
    $random = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($random) } finally { $rng.Dispose() }
    $token = [BitConverter]::ToString($random).Replace('-','').ToLowerInvariant()
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($token))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
    $config = @{ enabled=$true; prefix=$base+'/'; tokenSha256=$digest; maxUploadBytes=16777216 }
    $configPath = Join-Path $testHome 'host.json'
    [IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))

    # 仅操作显式传入路径的 Streamer；不停止系统服务、其他副本或其他程序。
    foreach ($existing in @(Get-Process -Name 'VirtualDesktop.Streamer' -ErrorAction SilentlyContinue)) {
        if ($existing.Path -ne $StreamerPath) { throw 'Another Streamer instance uses a different path' }
        $restoreNormal = $true
        Stop-TestTarget $existing
    }
    $env:VD_PLUGIN_HOME = $testHome
    $testProcess = Start-Process -FilePath $StreamerPath -WorkingDirectory (Split-Path $StreamerPath) -PassThru
    $restoreNormal = $true
    $report.phase = 'waiting-for-api'
    $headers = @{ Authorization='Bearer '+$token }
    $deadline = (Get-Date).AddSeconds(45)
    $ready = $false
    while ((Get-Date) -lt $deadline) {
        $testProcess.Refresh()
        if ($testProcess.HasExited) { throw 'Test Streamer exited before API initialization' }
        try { $initial = Invoke-RestMethod ($base+'/plugins') -Headers $headers -TimeoutSec 2; $ready=$true; break }
        catch { Start-Sleep -Milliseconds 300 }
    }
    if (-not $ready) { throw 'Plugin management API did not initialize' }
    $report.phase = 'upload-enable-disable'
    $headers['X-Content-SHA256'] = (Get-FileHash -LiteralPath $PluginPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $null = Invoke-RestMethod ($base+'/plugins/diagnostics') -Method Put -Headers $headers -InFile $PluginPath -ContentType 'application/octet-stream' -TimeoutSec 15
    $enabled = Invoke-RestMethod ($base+'/plugins/diagnostics/enable') -Method Post -Headers $headers -ContentType 'application/json' -Body '{"type":"plugin.enable"}' -TimeoutSec 15
    $status = @($enabled.plugins | Where-Object { $_.id -eq 'diagnostics' })
    if ($status.Count -ne 1 -or -not $status[0].running -or -not $status[0].enabled) { throw 'Enabled status is incorrect' }
    $disabled = Invoke-RestMethod ($base+'/plugins/diagnostics/disable') -Method Post -Headers $headers -ContentType 'application/json' -Body '{"type":"plugin.disable"}' -TimeoutSec 15
    $status = @($disabled.plugins | Where-Object { $_.id -eq 'diagnostics' })
    if ($status.Count -ne 1 -or $status[0].running -or $status[0].enabled) { throw 'Disabled status is incorrect' }
    $lines = [IO.File]::ReadAllLines((Join-Path $testHome 'data\diagnostics\lifecycle.log'))
    if ($lines.Count -ne 2 -or $lines[0] -notlike '* Start API=1' -or $lines[1] -notlike '* Stop') { throw 'Actual plugin lifecycle log is incorrect' }
    $report.passed = $true
    $report.phase = 'verified'
    $report.testProcessId = $testProcess.Id
    $report.checks = @('authenticated-upload','actual-domain-start','authoritative-status','actual-domain-stop','lifecycle-log')
    $report.lifecycle = $lines
} catch {
    $report.error = $_.Exception.Message
} finally {
    # 无论测试是否通过，都结束临时监听，并恢复普通启动环境；报告不保存令牌。
    if ($testProcess) {
        try { Stop-TestTarget $testProcess }
        catch { $report.cleanupError=$_.Exception.Message; $report.passed=$false }
    }
    $env:VD_PLUGIN_HOME = $previousHome
    if ($testHome -and (Test-Path -LiteralPath (Join-Path $testHome 'host.json'))) {
        $config.enabled = $false
        [IO.File]::WriteAllText((Join-Path $testHome 'host.json'), ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    }
    if ($restoreNormal -and -not $report.Contains('cleanupError')) {
        try {
            $normal = Start-Process -FilePath $StreamerPath -WorkingDirectory (Split-Path $StreamerPath) -PassThru
            Start-Sleep -Seconds 8
            $normal.Refresh()
            $report.normalProcessId=$normal.Id
            $report.normalRunning=-not $normal.HasExited
            $report.windowTitle=$normal.MainWindowTitle
            $report.responding=$normal.Responding
            if ($normal.HasExited) { $report.passed=$false }
        } catch { $report.restartError=$_.Exception.Message; $report.passed=$false }
    }
    $report.testHome=$testHome
    $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
}
if (-not $report.passed) { exit 1 }
