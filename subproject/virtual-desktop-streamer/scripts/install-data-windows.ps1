param(
    [string]$AascDataRoot = 'D:\AASC-Data',
    [string]$PluginHome,
    [string]$InstallDirectory = 'C:\Program Files\Virtual Desktop Streamer',
    [string]$SourceDataDirectory,
    [string]$BackupRoot,
    [string]$ListenAddress,
    [int]$Port,
    [switch]$AllowLanHttp,
    [string]$Token,
    [switch]$SkipTools,
    [switch]$OverwriteConfig,
    [hashtable]$SetupState,
    [Parameter(Mandatory = $true)][string]$ReportPath
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'host-endpoint.ps1')

$project = Split-Path $PSScriptRoot -Parent
$isBundle = -not (Test-Path -LiteralPath (Join-Path $project 'src\Plugin.Host\Plugin.Host.csproj') -PathType Leaf)
if (-not $PluginHome) { $PluginHome = Join-Path $AascDataRoot 'VirtualDesktopStreamer' }
if (-not $BackupRoot) {
    $BackupRoot = if ($isBundle) { Join-Path $PSScriptRoot 'backup' } else { Join-Path $AascDataRoot 'Tools\StreamerBackups' }
}
if (-not $SourceDataDirectory) {
    foreach ($candidate in @((Join-Path $PSScriptRoot 'AASC'), (Join-Path $project 'AASC'))) {
        if (Test-Path -LiteralPath $candidate -PathType Container) { $SourceDataDirectory = $candidate; break }
    }
    if (-not $SourceDataDirectory) { throw 'Cannot find AASC seed directory; pass -SourceDataDirectory' }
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

function Copy-TreeFiltered([string]$sourceRoot, [string]$targetRoot, [string[]]$excludeDirs, [bool]$overwriteExisting) {
    if (-not (Test-Path -LiteralPath $sourceRoot -PathType Container)) { return 0 }
    $copied = 0
    $baseLen = [IO.Path]::GetFullPath($sourceRoot).TrimEnd('\', '/').Length
    foreach ($item in @(Get-ChildItem -LiteralPath $sourceRoot -Recurse -Force)) {
        $full = [IO.Path]::GetFullPath($item.FullName)
        $rel = $full.Substring($baseLen).TrimStart('\', '/')
        if (-not $rel) { continue }
        $parts = $rel -split '[\\/]'
        $skip = $false
        foreach ($ex in $excludeDirs) {
            if ($parts -contains $ex) { $skip = $true; break }
        }
        if ($skip) { continue }
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw ('Reparse point in seed source: ' + $item.FullName) }
        $dest = Join-Path $targetRoot $rel
        if ($item.PSIsContainer) {
            [IO.Directory]::CreateDirectory($dest) | Out-Null
        } else {
            [IO.Directory]::CreateDirectory((Split-Path $dest -Parent)) | Out-Null
            if ($overwriteExisting -or -not (Test-Path -LiteralPath $dest -PathType Leaf)) {
                Copy-Item -LiteralPath $item.FullName -Destination $dest -Force
                $copied++
            }
        }
    }
    return $copied
}

function Backup-IfExists([string]$targetFile, [string]$backupDir, [string]$name) {
    if (Test-Path -LiteralPath $targetFile -PathType Leaf) {
        [IO.Directory]::CreateDirectory($backupDir) | Out-Null
        Copy-Item -LiteralPath $targetFile -Destination (Join-Path $backupDir $name) -Force
        return $true
    }
    return $false
}

function Ensure-FirewallRule([string]$ruleName, [string]$protocol, [string]$localAddress, [string]$localPort, [string]$programPath) {
    $existing = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
    if ($existing) {
        $addrFilter = $existing | Get-NetFirewallAddressFilter
        $portFilter = $existing | Get-NetFirewallPortFilter
        $progFilter = $existing | Get-NetFirewallApplicationFilter
        $programMatch = if ($programPath) { $progFilter.Program -eq $programPath } else { $true }
        $portMatch = if ($localPort) { $portFilter.LocalPort -eq $localPort } else { $true }
        if ($existing.Enabled.ToString() -ne 'True' -or $existing.Direction.ToString() -ne 'Inbound' -or
            $existing.Action.ToString() -ne 'Allow' -or $existing.Profile.ToString() -ne 'Any' -or
            @($addrFilter.LocalAddress).Count -ne 1 -or $addrFilter.LocalAddress -ne $localAddress -or
            @($addrFilter.RemoteAddress).Count -ne 1 -or $addrFilter.RemoteAddress -ne 'LocalSubnet' -or
            -not $portMatch -or -not $programMatch) {
            throw ('Existing firewall rule differs: ' + $ruleName)
        }
        return $false
    }
    $params = @{
        Name          = $ruleName
        DisplayName   = $ruleName
        Direction     = 'Inbound'
        Action        = 'Allow'
        Enabled       = 'True'
        Protocol      = $protocol
        LocalAddress  = $localAddress
        RemoteAddress = 'LocalSubnet'
        Profile       = 'Any'
    }
    if ($localPort) { $params.LocalPort = [int]$localPort }
    if ($programPath) { $params.Program = $programPath }
    New-NetFirewallRule @params | Out-Null
    if ($SetupState) { $SetupState.rules.Add($ruleName) }
    return $true
}

function Broadcast-UserEnvironmentChange {
    $envType = 'Win32.NativeMethodsEnv' -as [type]
    if (-not $envType) {
        $envType = Add-Type -Namespace 'Win32' -Name 'NativeMethodsEnv' -PassThru -MemberDefinition @'
[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
'@
    }
    $res = [UIntPtr]::Zero
    [void]$envType::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Environment', 0x0002, 5000, [ref]$res)
}

Assert-NoReparsePoint $SourceDataDirectory
Assert-NoReparsePoint $AascDataRoot
Assert-NoReparsePoint $PluginHome
Assert-NoReparsePoint $BackupRoot

$utf8 = New-Object Text.UTF8Encoding($false)
$backupDir = Join-Path $BackupRoot ('data-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
if (-not $SetupState) { $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }

[IO.Directory]::CreateDirectory($AascDataRoot) | Out-Null
[IO.Directory]::CreateDirectory($PluginHome) | Out-Null
if ($SetupState -and -not $SetupState.existing) {
    # 一体安装先限制新 Data 的访问范围，再写入新的随机令牌。已有目录和令牌的权限保持原样。
    Protect-SetupPath $PluginHome
}

$vdClientFiles = Copy-TreeFiltered (Join-Path $SourceDataDirectory 'VDClient') (Join-Path $AascDataRoot 'VDClient') @() ([bool]$OverwriteConfig)
$toolsFiles = 0
if (-not $SkipTools) {
    $toolsFiles = Copy-TreeFiltered (Join-Path $SourceDataDirectory 'Tools') (Join-Path $AascDataRoot 'Tools') @('StreamerBackups') $false
}
$streamerSeed = Join-Path $SourceDataDirectory 'VirtualDesktopStreamer'
$seedConfigFiles = Copy-TreeFiltered $streamerSeed $PluginHome @('logs', 'plugins', 'host.json', 'admin-token.txt', 'enabled.json', 'remote-gamepad.json') $false

# 仅在目标 plugins/ 下尚无对应 DLL 时拷入初始副本，已存在的运行 DLL 交给 install-binaries-windows.ps1 停服替换。
$seedPluginsDir = Join-Path $streamerSeed 'plugins'
$targetPluginsDir = Join-Path $PluginHome 'plugins'
[IO.Directory]::CreateDirectory($targetPluginsDir) | Out-Null
$seedPluginsCopied = 0
if (-not $SetupState -and (Test-Path -LiteralPath $seedPluginsDir -PathType Container)) {
    foreach ($dll in @(Get-ChildItem -LiteralPath $seedPluginsDir -Filter '*.dll' -File)) {
        $destDll = Join-Path $targetPluginsDir $dll.Name
        if (-not (Test-Path -LiteralPath $destDll -PathType Leaf)) {
            Copy-Item -LiteralPath $dll.FullName -Destination $destDll -Force
            $seedPluginsCopied++
        }
    }
}

$hostJsonPath = Join-Path $PluginHome 'host.json'
$tokenPath = Join-Path $PluginHome 'admin-token.txt'
$enabledPath = Join-Path $PluginHome 'enabled.json'
$seedHostPath = Join-Path $streamerSeed 'host.json'
$seedTokenPath = Join-Path $streamerSeed 'admin-token.txt'
$seedEnabledPath = Join-Path $streamerSeed 'enabled.json'

if ($OverwriteConfig) {
    [void](Backup-IfExists $hostJsonPath $backupDir 'host.json')
    [void](Backup-IfExists $tokenPath $backupDir 'admin-token.txt')
    [void](Backup-IfExists $enabledPath $backupDir 'enabled.json')
}

$effectiveToken = $null
if ($Token) {
    $effectiveToken = $Token
} elseif ((-not (Test-Path -LiteralPath $tokenPath -PathType Leaf)) -or $OverwriteConfig) {
    if (-not $SetupState -and (Test-Path -LiteralPath $seedTokenPath -PathType Leaf)) {
        $effectiveToken = [IO.File]::ReadAllText($seedTokenPath)
    } else {
        $bytes = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $effectiveToken = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    }
} else {
    $effectiveToken = [IO.File]::ReadAllText($tokenPath)
}

if ((-not (Test-Path -LiteralPath $hostJsonPath -PathType Leaf)) -or $OverwriteConfig) {
    if (Test-Path -LiteralPath $seedHostPath -PathType Leaf) {
        $hostConfig = [IO.File]::ReadAllText($seedHostPath) | ConvertFrom-Json
    } else {
        $hostConfig = [pscustomobject]@{ allowLanHttp = $true; enabled = $true; 'listen-address' = '0.0.0.0'; maxUploadBytes = 16777216; port = 38890; tokenRevision = 1; tokenSha256 = '' }
    }
} else {
    $hostConfig = if ($SetupState) { Read-SetupConfig $hostJsonPath } else { [IO.File]::ReadAllText($hostJsonPath) | ConvertFrom-Json }
}

if ($PSBoundParameters.ContainsKey('ListenAddress')) {
    $hostConfig | Add-Member -NotePropertyName 'listen-address' -NotePropertyValue $ListenAddress -Force
}
if ($PSBoundParameters.ContainsKey('Port') -and $Port -gt 0) {
    $hostConfig | Add-Member -NotePropertyName 'port' -NotePropertyValue $Port -Force
}
if ($PSBoundParameters.ContainsKey('AllowLanHttp')) {
    $hostConfig | Add-Member -NotePropertyName 'allowLanHttp' -NotePropertyValue ([bool]$AllowLanHttp) -Force
}
if (-not $SetupState -or -not $SetupState.existing) {
    $hostConfig | Add-Member -NotePropertyName 'enabled' -NotePropertyValue $true -Force
}

$sha = [Security.Cryptography.SHA256]::Create()
try { $tokenHash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($effectiveToken))).Replace('-', '').ToLowerInvariant() }
finally { $sha.Dispose() }
$hostConfig | Add-Member -NotePropertyName 'tokenSha256' -NotePropertyValue $tokenHash -Force

if (-not $SetupState -or -not $SetupState.existing) {
    [IO.File]::WriteAllText($tokenPath, $effectiveToken, $utf8)
    [IO.File]::WriteAllText($hostJsonPath, ($hostConfig | ConvertTo-Json -Depth 6), $utf8)
}

if ((-not (Test-Path -LiteralPath $enabledPath -PathType Leaf)) -or $OverwriteConfig) {
    if (Test-Path -LiteralPath $seedEnabledPath -PathType Leaf) {
        Copy-Item -LiteralPath $seedEnabledPath -Destination $enabledPath -Force
    } else {
        [IO.File]::WriteAllText($enabledPath, (@{ enabled = @('plugin-dashboard', 'remote-gamepad') } | ConvertTo-Json), $utf8)
    }
}

# 更新或初始化 remote-gamepad.json，将固定路径对齐当前 -AascDataRoot 与 -InstallDirectory。
$rgDir = Join-Path $PluginHome 'data\remote-gamepad'
[IO.Directory]::CreateDirectory($rgDir) | Out-Null
$rgJsonPath = Join-Path $rgDir 'remote-gamepad.json'
$seedRgJsonPath = Join-Path $streamerSeed 'data\remote-gamepad\remote-gamepad.json'
if (Test-Path -LiteralPath $rgJsonPath -PathType Leaf) {
    if (-not $SetupState) { [void](Backup-IfExists $rgJsonPath $backupDir 'remote-gamepad.json') }
    $rgConfig = if ($SetupState) { Read-SetupConfig $rgJsonPath } else { [IO.File]::ReadAllText($rgJsonPath) | ConvertFrom-Json }
} elseif (Test-Path -LiteralPath $seedRgJsonPath -PathType Leaf) {
    $rgConfig = [IO.File]::ReadAllText($seedRgJsonPath) | ConvertFrom-Json
} else {
    $rgConfig = [pscustomobject]@{ port = 38960 }
}

$toolsRoot = Join-Path $AascDataRoot 'Tools'
function Get-ComponentDirectory([string]$Name) {
    $parent = Join-Path $toolsRoot $Name
    # 一体包绑定清单中的确切版本，旧版本的修改时间即使更晚也不能影响安装结果。
    if ($SetupState) { return Get-Item -LiteralPath (Join-Path $parent $SetupState.version) }
    return Get-ChildItem -LiteralPath $parent -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
}
$browserMediaDir = Get-ComponentDirectory 'BrowserMedia'
$streamerPluginsDir = Get-ComponentDirectory 'StreamerPlugins'

$browserMediaExe = if ($browserMediaDir) { Join-Path $browserMediaDir.FullName 'BrowserMedia.exe' } else { $null }
$browserCoreExe = if ($browserMediaDir) { Join-Path $browserMediaDir.FullName 'core\Client.Core.exe' } else { $null }
$browserFeaturesExe = if ($browserMediaDir) { Join-Path $browserMediaDir.FullName 'features\PluginFeatures.exe' } else { $null }
$pluginFeaturesExe = if ($streamerPluginsDir) { Join-Path $streamerPluginsDir.FullName 'features\PluginFeatures.exe' } else { $null }
$assembliesDir = if ($streamerPluginsDir) { Join-Path $streamerPluginsDir.FullName 'assemblies' } else { $null }
$unifiedCoreExe = if ($streamerPluginsDir) { Join-Path $streamerPluginsDir.FullName 'core\Client.Core.exe' } else { $null }

if ($browserMediaExe -and (Test-Path -LiteralPath $browserMediaExe -PathType Leaf)) {
    $rgConfig | Add-Member -NotePropertyName 'browserMediaPath' -NotePropertyValue $browserMediaExe -Force
}
if ($browserCoreExe -and (Test-Path -LiteralPath $browserCoreExe -PathType Leaf)) {
    $rgConfig | Add-Member -NotePropertyName 'corePath' -NotePropertyValue $browserCoreExe -Force
} elseif ($unifiedCoreExe -and (Test-Path -LiteralPath $unifiedCoreExe -PathType Leaf)) {
    $rgConfig | Add-Member -NotePropertyName 'corePath' -NotePropertyValue $unifiedCoreExe -Force
}
if ($browserFeaturesExe -and (Test-Path -LiteralPath $browserFeaturesExe -PathType Leaf)) {
    $rgConfig | Add-Member -NotePropertyName 'featuresPath' -NotePropertyValue $browserFeaturesExe -Force
} elseif ($pluginFeaturesExe -and (Test-Path -LiteralPath $pluginFeaturesExe -PathType Leaf)) {
    $rgConfig | Add-Member -NotePropertyName 'featuresPath' -NotePropertyValue $pluginFeaturesExe -Force
}
if ($assembliesDir -and (Test-Path -LiteralPath $assembliesDir -PathType Container)) {
    $rgConfig | Add-Member -NotePropertyName 'assembliesDirectory' -NotePropertyValue $assembliesDir -Force
}
$ffmpegExe = Join-Path $InstallDirectory 'ffmpeg.exe'
$rgConfig | Add-Member -NotePropertyName 'ffmpegPath' -NotePropertyValue $ffmpegExe -Force
if (-not $rgConfig.port) { $rgConfig | Add-Member -NotePropertyName 'port' -NotePropertyValue 38960 -Force }
if ($SetupState) { Write-SetupFile $rgJsonPath -Text ($rgConfig | ConvertTo-Json -Depth 100) }
else { [IO.File]::WriteAllText($rgJsonPath, ($rgConfig | ConvertTo-Json -Depth 100), $utf8) }

if ($SetupState) {
    if (-not $SetupState.existing) { Protect-SetupPath $tokenPath -Token }
    Set-SetupHome $PluginHome
} else {
    & icacls.exe $PluginHome '/inheritance:r' '/grant:r' ('*' + $sid + ':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot protect plugin home directory' }
    & "$env:SystemRoot\System32\icacls.exe" $tokenPath '/inheritance:r' '/grant:r' ('*' + $sid + ':F') '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot protect management token' }
    [Environment]::SetEnvironmentVariable('VD_PLUGIN_HOME', $PluginHome, 'User')
    $env:VD_PLUGIN_HOME = $PluginHome
    Broadcast-UserEnvironmentChange
}

$createdRules = @()
$listenHost = if ($hostConfig.'listen-address') { $hostConfig.'listen-address' } else { '127.0.0.1' }
$listenPort = if ($hostConfig.port) { [int]$hostConfig.port } else { 38890 }
$lanEnabled = $hostConfig.enabled -and [bool]$hostConfig.allowLanHttp -and ($listenHost -ne '127.0.0.1' -and $listenHost -ne '::1')
$enableMedia = $true
if ($SetupState) {
    $listenHost = $SetupState.network.address
    $listenPort = $SetupState.network.port
    $lanEnabled = $SetupState.network.lan
    $enableMedia = $SetupState.network.mediaEnabled
}
if ($lanEnabled) {
    $fwAddr = if ($listenHost -eq '0.0.0.0') { 'Any' } else { $listenHost }
    $httpRule = 'AASC-Streamer-Plugin-HTTP-' + $listenHost.Replace('.', '-') + '-' + $listenPort
    if ($hostConfig.enabled -and (Ensure-FirewallRule $httpRule 'TCP' $fwAddr $listenPort.ToString() $null)) { $createdRules += $httpRule }
}
if ($lanEnabled -and $enableMedia) {
    $mediaPort = [int]$rgConfig.port
    $mediaRule = 'AASC-Streamer-Plugin-Media-' + $listenHost.Replace('.', '-') + '-' + $mediaPort
    if (Ensure-FirewallRule $mediaRule 'TCP' $fwAddr $mediaPort.ToString() $null) { $createdRules += $mediaRule }
    if ($rgConfig.browserMediaPath -and 'remote-gamepad' -notin $SetupState.packages -and (Test-Path -LiteralPath $rgConfig.browserMediaPath -PathType Leaf)) {
        $rtcRule = 'AASC-Streamer-WebRTC-' + (Split-Path (Split-Path $rgConfig.browserMediaPath -Parent) -Leaf)
        if (Ensure-FirewallRule $rtcRule 'UDP' $fwAddr $null $rgConfig.browserMediaPath) { $createdRules += $rtcRule }
    }
}

$effectiveBackup = if (Test-Path -LiteralPath $backupDir -PathType Container) { $backupDir } else { $null }
$effectiveToken = $null
[pscustomobject]@{
    passed            = $true
    aascDataRoot      = $AascDataRoot
    pluginHome        = $PluginHome
    sourceDataDir     = $SourceDataDirectory
    backupDirectory   = $effectiveBackup
    vdClientFiles     = $vdClientFiles
    toolsFiles        = $toolsFiles
    seedConfigFiles   = $seedConfigFiles
    seedPluginsCopied = $seedPluginsCopied
    ffmpegExists      = (Test-Path -LiteralPath $ffmpegExe -PathType Leaf)
    firewallRules     = $createdRules
    checkedUtc        = [DateTime]::UtcNow.ToString('o')
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
