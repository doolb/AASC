param(
    [ValidateSet('all', 'data', 'binaries', 'setup')][string]$Mode = 'all',
    [string]$AascDataRoot = 'D:\AASC-Data',
    [string]$PluginHome,
    [string]$InstallDirectory = 'C:\Program Files\Virtual Desktop Streamer',
    [string]$BackupRoot,
    [bool]$IncludeExe = $true,
    [switch]$SkipTools,
    [switch]$OverwriteConfig,
    [switch]$SkipVerify,
    [switch]$LaunchViaUi,
    [switch]$AllowLan,
    [Parameter(Mandatory = $true)][string]$ReportPath
)
$ErrorActionPreference = 'Stop'

if ($Mode -eq 'setup') {
    # 安装向导直接传入用户选择的最终 Data 目录，避免旧入口在调用阶段提前拼接默认目录。
    . (Join-Path $PSScriptRoot 'installer-plan.ps1')
    . (Join-Path $PSScriptRoot 'installer-deploy.ps1')
    Invoke-StreamerSetup
    return
}

$project = Split-Path $PSScriptRoot -Parent
$isBundle = -not (Test-Path -LiteralPath (Join-Path $project 'src\Plugin.Host\Plugin.Host.csproj') -PathType Leaf)
if (-not $PluginHome) { $PluginHome = Join-Path $AascDataRoot 'VirtualDesktopStreamer' }
if (-not $BackupRoot) {
    $BackupRoot = if ($isBundle) { Join-Path $PSScriptRoot 'backup' } else { Join-Path $AascDataRoot 'Tools\StreamerBackups' }
}

$reportDir = Split-Path ([IO.Path]::GetFullPath($ReportPath)) -Parent
[IO.Directory]::CreateDirectory($reportDir) | Out-Null
$tag = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
$dataResult = $null
$binariesResult = $null

if ($Mode -eq 'all' -or $Mode -eq 'data') {
    $dataReport = Join-Path $reportDir ('install-data-' + $tag + '.json')
    $dataParams = @{
        AascDataRoot     = $AascDataRoot
        PluginHome       = $PluginHome
        InstallDirectory = $InstallDirectory
        BackupRoot       = $BackupRoot
        ReportPath       = $dataReport
    }
    if ($SkipTools) { $dataParams.SkipTools = $true }
    if ($OverwriteConfig) { $dataParams.OverwriteConfig = $true }
    & (Join-Path $PSScriptRoot 'install-data-windows.ps1') @dataParams
    $dataResult = [IO.File]::ReadAllText($dataReport) | ConvertFrom-Json
    if (-not $dataResult.passed) { throw 'install-data-windows.ps1 failed' }
}

if ($Mode -eq 'all' -or $Mode -eq 'binaries') {
    $binReport = Join-Path $reportDir ('install-binaries-' + $tag + '.json')
    $binParams = @{
        AascDataRoot     = $AascDataRoot
        PluginHome       = $PluginHome
        InstallDirectory = $InstallDirectory
        BackupRoot       = $BackupRoot
        ReportPath       = $binReport
    }
    if ($IncludeExe) { $binParams.IncludeExe = $true }
    if ($SkipVerify) { $binParams.SkipVerify = $true }
    & (Join-Path $PSScriptRoot 'install-binaries-windows.ps1') @binParams
    $binariesResult = [IO.File]::ReadAllText($binReport) | ConvertFrom-Json
    if (-not $binariesResult.passed) { throw 'install-binaries-windows.ps1 failed' }
}

[pscustomobject]@{
    passed           = $true
    mode             = $Mode
    aascDataRoot     = $AascDataRoot
    pluginHome       = $PluginHome
    installDirectory = $InstallDirectory
    backupRoot       = $BackupRoot
    data             = $dataResult
    binaries         = $binariesResult
    checkedUtc       = [DateTime]::UtcNow.ToString('o')
} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
