param(
    [string]$AascDataRoot = 'D:\AASC-Data',
    [string]$PluginHome,
    [string]$InstallDirectory = 'C:\Program Files\Virtual Desktop Streamer',
    [string]$MediaDirectory,
    [string]$BackupRoot,
    [switch]$IncludeExe,
    [switch]$SkipVerify,
    [Parameter(Mandatory = $true)][string]$ReportPath
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'host-endpoint.ps1')

$project = Split-Path $PSScriptRoot -Parent
$isBundle = -not (Test-Path -LiteralPath (Join-Path $project 'src\Plugin.Host\Plugin.Host.csproj') -PathType Leaf)
if (-not $PluginHome) {
    $envHome = [Environment]::GetEnvironmentVariable('VD_PLUGIN_HOME')
    if ($envHome) { $PluginHome = $envHome } else { $PluginHome = Join-Path $AascDataRoot 'VirtualDesktopStreamer' }
}
if (-not $BackupRoot) {
    $BackupRoot = if ($isBundle) { Join-Path $PSScriptRoot 'backup' } else { Join-Path $AascDataRoot 'Tools\StreamerBackups' }
}
if (-not $MediaDirectory) {
    if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'patch-manifest.json') -PathType Leaf) { $MediaDirectory = $PSScriptRoot }
    elseif (Test-Path -LiteralPath (Join-Path $project 'patch-manifest.json') -PathType Leaf) { $MediaDirectory = $project }
}

function Resolve-BinarySource([string]$repoRelative, [string]$bundleRelative, [string]$mediaRelative) {
    $candidates = @()
    if ($MediaDirectory -and $mediaRelative) { $candidates += (Join-Path $MediaDirectory $mediaRelative) }
    $candidates += (Join-Path $project $repoRelative)
    $candidates += (Join-Path $PSScriptRoot $bundleRelative)
    $candidates += (Join-Path $project $bundleRelative)
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    throw ('Missing source binary: ' + $bundleRelative)
}

function Assert-NoReparsePoint([string]$path) {
    $ancestor = [IO.Path]::GetFullPath($path)
    while ($ancestor) {
        if ((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw ('Reparse point in path: ' + $ancestor)
        }
        $ancestor = [IO.Path]::GetDirectoryName($ancestor)
    }
}

$exe = Join-Path $InstallDirectory 'VirtualDesktop.Streamer.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw ('Target Streamer EXE not found: ' + $exe) }

$sources = @(
    @{ Source = (Resolve-BinarySource 'src\Plugin.Host\bin\Release\net471\Aasc.Streamer.Plugin.Host.dll' 'Aasc.Streamer.Plugin.Host.dll' 'Aasc.Streamer.Plugin.Host.dll'); Target = (Join-Path $InstallDirectory 'Aasc.Streamer.Plugin.Host.dll') },
    @{ Source = (Resolve-BinarySource 'src\Plugin.Sdk\bin\Release\net471\Aasc.Streamer.Plugin.Sdk.dll' 'Aasc.Streamer.Plugin.Sdk.dll' 'Aasc.Streamer.Plugin.Sdk.dll'); Target = (Join-Path $InstallDirectory 'Aasc.Streamer.Plugin.Sdk.dll') },
    @{ Source = (Resolve-BinarySource 'plugins\PluginDashboard\bin\Release\net471\Aasc.Streamer.Plugin.Dashboard.dll' 'AASC\VirtualDesktopStreamer\plugins\plugin-dashboard.dll' ''); Target = (Join-Path $PluginHome 'plugins\plugin-dashboard.dll') },
    @{ Source = (Resolve-BinarySource 'plugins\RemoteGamepad\bin\Release\net471\Aasc.Streamer.Plugin.RemoteGamepad.dll' 'AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll' ''); Target = (Join-Path $PluginHome 'plugins\remote-gamepad.dll') }
)

$expectedExeHash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
if ($IncludeExe) {
    if (-not $MediaDirectory) { throw 'MediaDirectory with patch-manifest.json is required when -IncludeExe is set' }
    $manifestPath = Join-Path $MediaDirectory 'patch-manifest.json'
    $mediaExe = Join-Path $MediaDirectory 'VirtualDesktop.Streamer.exe'
    $manifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
    $mediaHash = (Get-FileHash -LiteralPath $mediaExe -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($manifest.patchVersion -ne 3 -or -not $manifest.mediaHooks -or
        $manifest.inputSha256 -ne '8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51' -or
        $manifest.outputSha256 -ne $mediaHash) {
        throw 'Invalid patch-manifest.json for patched EXE'
    }
    $sources += @{ Source = $mediaExe; Target = $exe }
    $expectedExeHash = $mediaHash
}

$captureService = $null
$captureWasRunning = $false
if ($IncludeExe -and $MediaDirectory) {
    $captureDirectory = Join-Path $MediaDirectory 'capture'
    $captureManifestPath = Join-Path $captureDirectory 'capture-patch-manifest.json'
    if (Test-Path -LiteralPath $captureManifestPath -PathType Leaf) {
        # 采集身份补丁只增加共享序号发布；固定摘要同时受宿主输入布局允许列表约束。
        Assert-NoReparsePoint $captureManifestPath
        $captureManifest = [IO.File]::ReadAllText($captureManifestPath) | ConvertFrom-Json
        $captureTarget = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Virtual Desktop'
        $captureExe = Join-Path $captureTarget 'VirtualDesktop.Server.exe'
        Assert-NoReparsePoint $captureExe
        $installedCaptureHash = (Get-FileHash -LiteralPath $captureExe -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($captureManifest.version -ne 1 -or
            $captureManifest.inputSha256 -ne 'a988f15dad6735d1c0c61a65fe83eb8b33bedc74b24fba804e97826c8c163a9c' -or
            $captureManifest.outputSha256 -ne '0f19d2a20abe608197cae60aad5224e13f8b5b77fa9cc002407d15bad75a260b' -or
            $installedCaptureHash -notin @($captureManifest.inputSha256, $captureManifest.outputSha256)) {
            throw 'Unsupported capture server or frame-sequence manifest'
        }
        foreach ($item in @(@{name='VirtualDesktop.Server.exe';hash=$captureManifest.outputSha256}, @{name='Aasc.Streamer.FrameSignals.dll';hash=$captureManifest.librarySha256})) {
            $source = Join-Path $captureDirectory $item.name
            Assert-NoReparsePoint $source
            if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.hash) { throw ('Capture source hash mismatch: ' + $item.name) }
            $sources += @{ Source=$source; Target=(Join-Path $captureTarget $item.name) }
        }
        $captureService = Get-Service -Name 'VirtualDesktop.Service.exe'
        $captureWasRunning = $captureService.Status -eq 'Running'
    }
}

foreach ($entry in $sources) {
    Assert-NoReparsePoint $entry.Source
    Assert-NoReparsePoint $entry.Target
    $entry.Hash = (Get-FileHash -LiteralPath $entry.Source -Algorithm SHA256).Hash.ToLowerInvariant()
}
Assert-NoReparsePoint $BackupRoot

$backup = Join-Path $BackupRoot ('binaries-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $backup -Force | Out-Null
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $backup '/inheritance:r' '/grant:r' ('*' + $sid + ':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot protect binary backup directory' }

$entries = @()
for ($index = 0; $index -lt $sources.Count; $index++) {
    $path = $sources[$index].Target
    $saved = Join-Path $backup ($index.ToString() + '.bak')
    $existed = Test-Path -LiteralPath $path -PathType Leaf
    if ((Test-Path -LiteralPath $path) -and -not $existed) { throw ('Target is not a regular file: ' + $path) }
    if ($existed) { Copy-Item -LiteralPath $path -Destination $saved -Force }
    $entries += [pscustomobject]@{ target = $path; saved = $saved; existed = $existed }
}
$entries | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backup 'restore.json') -Encoding UTF8

function Stop-TargetStreamer {
    foreach ($process in @(Get-Process -Name 'VirtualDesktop.Streamer' -ErrorAction SilentlyContinue)) {
        if ($process.Path -ne $exe) { throw 'Unexpected Streamer path; refusing to stop' }
        [void]$process.CloseMainWindow()
        if (-not $process.WaitForExit(5000)) {
            Stop-Process -Id $process.Id -Force
            [void]$process.WaitForExit(5000)
        }
    }
}

$changed = $false
$started = $null
try {
    Stop-TargetStreamer
    $changed = $true
    if ($captureWasRunning) { Stop-Service -Name $captureService.Name -Force }
    [IO.Directory]::CreateDirectory((Join-Path $PluginHome 'plugins')) | Out-Null
    foreach ($entry in $sources) {
        [IO.Directory]::CreateDirectory((Split-Path $entry.Target -Parent)) | Out-Null
        Copy-Item -LiteralPath $entry.Source -Destination $entry.Target -Force
        if ((Get-FileHash -LiteralPath $entry.Target -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.Hash) {
            throw ('Deployed file hash mismatch: ' + $entry.Target)
        }
    }

    if ($captureWasRunning) { Start-Service -Name $captureService.Name }
    $env:VD_PLUGIN_HOME = $PluginHome
    $started = Start-Process -FilePath $exe -WorkingDirectory $InstallDirectory -PassThru

    $plugins = @()
    if (-not $SkipVerify) {
        $configPath = Join-Path $PluginHome 'host.json'
        $tokenPath = Join-Path $PluginHome 'admin-token.txt'
        if (-not (Test-Path -LiteralPath $configPath -PathType Leaf) -or -not (Test-Path -LiteralPath $tokenPath -PathType Leaf)) {
            throw 'host.json or admin-token.txt missing; run install-data-windows.ps1 first or pass -SkipVerify'
        }
        $config = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
        $token = [IO.File]::ReadAllText($tokenPath)
        $connectPrefix = Get-HostEndpoint $config
        $headers = @{ Authorization = 'AascToken ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($token)) }
        $token = $null
        $status = $null
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            Start-Sleep -Seconds 1
            $started.Refresh()
            if ($started.HasExited) { throw 'Streamer exited during binary verification' }
            try { $status = Invoke-RestMethod ($connectPrefix + 'plugins') -Headers $headers -TimeoutSec 2; break }
            catch { if ($attempt -eq 29) { throw } }
        }
        $headers = $null
        $plugins = @($status.plugins)
        foreach ($requiredId in @('plugin-dashboard', 'remote-gamepad')) {
            $match = @($plugins | Where-Object { $_.id -eq $requiredId })
            if ($match.Count -ne 1 -or -not $match[0].installed -or -not $match[0].enabled -or -not $match[0].running -or $match[0].error) {
                throw ('Plugin not healthy after binary update: ' + $requiredId)
            }
        }
    }

    $deployed = @($sources | ForEach-Object { @{ target = $_.Target; sha256 = $_.Hash } })
    [pscustomobject]@{
        passed       = $true
        includeExe   = [bool]$IncludeExe
        exeSha256    = $expectedExeHash
        pluginHome   = $PluginHome
        backup       = $backup
        processId    = $started.Id
        files        = $deployed
        plugins      = $plugins
        checkedUtc   = [DateTime]::UtcNow.ToString('o')
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
} catch {
    $message = $_.Exception.Message
    $rollback = 'not-needed'
    if ($changed) {
        try {
            Stop-TargetStreamer
            if ($captureWasRunning) { Stop-Service -Name $captureService.Name -Force }
            foreach ($entry in $entries) {
                if ($entry.existed) { Copy-Item -LiteralPath $entry.saved -Destination $entry.target -Force }
                elseif (Test-Path -LiteralPath $entry.target -PathType Leaf) { Remove-Item -LiteralPath $entry.target -Force }
            }
            if ($captureWasRunning) { Start-Service -Name $captureService.Name }
            Start-Process -FilePath $exe -WorkingDirectory $InstallDirectory | Out-Null
            $rollback = 'previous-files-restored'
        } catch {
            $rollback = 'restore-error: ' + $_.Exception.Message
        }
    }
    [pscustomobject]@{
        passed     = $false
        error      = $message
        backup     = $backup
        rollback   = $rollback
        checkedUtc = [DateTime]::UtcNow.ToString('o')
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
    throw
}
