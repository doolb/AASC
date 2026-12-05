param(
    [string]$InstallDirectory = 'C:\Program Files\Virtual Desktop Streamer',
    [string]$PluginHome = (Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer'),
    [Parameter(Mandatory = $true)][string]$ReportPath,
    [string]$ListenerPrefix,
    [string]$ListenAddress,
    [int]$Port,
    [switch]$AllowLanHttp,
    [string]$MediaDirectory,
    [switch]$RequireMedia,
    [string]$AascDataRoot,
    [string]$BackupRoot,
    [switch]$OpenBrowser
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'host-endpoint.ps1')
$project = Split-Path $PSScriptRoot -Parent
$isBundle = -not (Test-Path -LiteralPath (Join-Path $project 'src\Plugin.Host\Plugin.Host.csproj') -PathType Leaf)
function Resolve-PackageFile([string]$repoRelative, [string]$bundleRelative) {
    foreach ($candidate in @((Join-Path $project $repoRelative), (Join-Path $PSScriptRoot $bundleRelative), (Join-Path $project $bundleRelative))) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    return (Join-Path $project $repoRelative)
}
if (-not $BackupRoot) {
    if ($isBundle) { $BackupRoot = Join-Path $PSScriptRoot 'backup' }
    elseif ($AascDataRoot) { $BackupRoot = Join-Path $AascDataRoot 'Tools\StreamerBackups' }
}
if ($RequireMedia -and -not $MediaDirectory -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'patch-manifest.json') -PathType Leaf)) {
    $MediaDirectory = $PSScriptRoot
}
$exe = Join-Path $InstallDirectory 'VirtualDesktop.Streamer.exe'
$backup = $null
$changed = $false
$started = $null
$entries = @()
$createdFirewallRule = $null
$firewallRuleName = $null
$mediaCreatedFirewallRule = $null
$mediaFirewallRuleName = $null

function Stop-Target {
    foreach ($process in @(Get-Process -Name 'VirtualDesktop.Streamer' -ErrorAction SilentlyContinue)) {
        if ($process.Path -ne $exe) { throw 'Unexpected Streamer path; refusing to stop' }
        [void]$process.CloseMainWindow()
        if (-not $process.WaitForExit(5000)) {
            Stop-Process -Id $process.Id -Force
            [void]$process.WaitForExit(5000)
        }
    }
}

try {
    if ($RequireMedia -and -not $MediaDirectory) { throw 'MediaDirectory is required for media installation' }
    # 默认只更新 DLL；媒体升级必须提供经过版本校验的独立补丁产物。
    $exeHash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
    $mediaExe = $null
    $mediaHash = $null
    if ($MediaDirectory) {
        $mediaExe = Join-Path $MediaDirectory 'VirtualDesktop.Streamer.exe'
        $manifest = [IO.File]::ReadAllText((Join-Path $MediaDirectory 'patch-manifest.json')) | ConvertFrom-Json
        $mediaHash = (Get-FileHash -LiteralPath $mediaExe -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($manifest.patchVersion -ne 3 -or -not $manifest.mediaHooks -or $manifest.inputSha256 -ne '8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51' -or $manifest.outputSha256 -ne $mediaHash) { throw 'Invalid media patch manifest' }
        foreach ($component in @(@{ Name='Aasc.Streamer.Plugin.Host.dll'; Hash=$manifest.hostSha256 }, @{ Name='Aasc.Streamer.Plugin.Sdk.dll'; Hash=$manifest.sdkSha256 })) {
            if ((Get-FileHash -LiteralPath (Join-Path $MediaDirectory $component.Name) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $component.Hash) { throw ('Media bundle component hash mismatch: ' + $component.Name) }
        }
    }
    if ($exeHash -ne 'ac9ca19e31675cf60ada1bb9bc69692127ebc3f293e740e4b7d17393a2b2fda9' -and $exeHash -ne $mediaHash) { throw 'Streamer EXE is not an accepted patched version' }
    $defaultHome = Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer'
    $configuredHome = [Environment]::GetEnvironmentVariable('VD_PLUGIN_HOME')
    if ($configuredHome -and [IO.Path]::GetFullPath($configuredHome) -ne [IO.Path]::GetFullPath($PluginHome)) { throw 'VD_PLUGIN_HOME differs from installation target' }
    if (-not $configuredHome -and [IO.Path]::GetFullPath($PluginHome) -ne [IO.Path]::GetFullPath($defaultHome)) { throw 'Set VD_PLUGIN_HOME before selecting a custom home' }
    $sources = @(
        @{ Source = (Resolve-PackageFile 'src\Plugin.Host\bin\Release\net471\Aasc.Streamer.Plugin.Host.dll' 'Aasc.Streamer.Plugin.Host.dll'); Target = (Join-Path $InstallDirectory 'Aasc.Streamer.Plugin.Host.dll') },
        @{ Source = (Resolve-PackageFile 'src\Plugin.Sdk\bin\Release\net471\Aasc.Streamer.Plugin.Sdk.dll' 'Aasc.Streamer.Plugin.Sdk.dll'); Target = (Join-Path $InstallDirectory 'Aasc.Streamer.Plugin.Sdk.dll') },
        @{ Source = (Resolve-PackageFile 'plugins\PluginDashboard\bin\Release\net471\Aasc.Streamer.Plugin.Dashboard.dll' 'AASC\VirtualDesktopStreamer\plugins\plugin-dashboard.dll'); Target = (Join-Path $PluginHome 'plugins\plugin-dashboard.dll') }
    )
    if ($mediaExe) {
        $sources[0].Source = Join-Path $MediaDirectory 'Aasc.Streamer.Plugin.Host.dll'
        $sources[1].Source = Join-Path $MediaDirectory 'Aasc.Streamer.Plugin.Sdk.dll'
        $sources += @(
            @{ Source = $mediaExe; Target = $exe },
            @{ Source = (Resolve-PackageFile 'plugins\RemoteGamepad\bin\Release\net471\Aasc.Streamer.Plugin.RemoteGamepad.dll' 'AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll'); Target = (Join-Path $PluginHome 'plugins\remote-gamepad.dll') }
        )
    }
    foreach ($entry in $sources) { $entry.Hash = (Get-FileHash -LiteralPath $entry.Source -Algorithm SHA256).Hash }
    $configPath = Join-Path $PluginHome 'host.json'
    $tokenPath = Join-Path $PluginHome 'admin-token.txt'
    $statePath = Join-Path $PluginHome 'enabled.json'
    $token = $null
    if (Test-Path -LiteralPath $configPath) {
        $config = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
        $token = [IO.File]::ReadAllText($tokenPath)
    } else {
        if (Test-Path -LiteralPath $tokenPath) { throw 'An existing token has no matching configuration' }
        $bytes = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $token = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
        $config = [pscustomobject]@{ enabled = $false; 'listen-address' = '127.0.0.1'; port = 38890; tokenSha256 = ''; maxUploadBytes = 16777216 }
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $tokenHash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($token))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
    if ($config.tokenSha256 -and $config.tokenSha256 -ne $tokenHash) { throw 'Existing token hash does not match' }
    $config.tokenSha256 = $tokenHash
    $config.enabled = $true
    if ($ListenerPrefix -and ($PSBoundParameters.ContainsKey('ListenAddress') -or $PSBoundParameters.ContainsKey('Port'))) { throw 'Choose legacy prefix or listen-address/port' }
    if ($ListenerPrefix) {
        $config.PSObject.Properties.Remove('listen-address'); $config.PSObject.Properties.Remove('port')
        $config | Add-Member -NotePropertyName prefix -NotePropertyValue $ListenerPrefix -Force
    }
    if ($PSBoundParameters.ContainsKey('ListenAddress') -or $PSBoundParameters.ContainsKey('Port')) {
        if (-not $PSBoundParameters.ContainsKey('ListenAddress') -or -not $PSBoundParameters.ContainsKey('Port')) { throw 'ListenAddress and Port are both required' }
        $config | Add-Member -NotePropertyName 'listen-address' -NotePropertyValue $ListenAddress -Force
        $config | Add-Member -NotePropertyName port -NotePropertyValue $Port -Force
    }
    $allowHttp = [bool]$config.allowLanHttp
    if ($PSBoundParameters.ContainsKey('AllowLanHttp')) { $allowHttp = [bool]$AllowLanHttp }
    $config | Add-Member -NotePropertyName 'allowLanHttp' -NotePropertyValue $allowHttp -Force
    # 与宿主共用同一个校验器，部署脚本不另写一套地址许可规则。
    # 从已构建的字节加载校验类型，兼容共享目录部署；不更改 PowerShell 的远程程序集加载策略。
    $validationAssembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($sources[0].Source))
    $validation = [Activator]::CreateInstance($validationAssembly.GetType('Aasc.Streamer.Plugin.Host.HostConfig', $true))
    $validation.Enabled = $true
    if ($config.prefix) { $validation.Prefix = $config.prefix }
    if ($null -ne $config.'listen-address') { $validation.ListenAddress = $config.'listen-address' }
    if ($null -ne $config.port) { $validation.Port = [int]$config.port }
    $validation.TokenRevision = [long]$config.tokenRevision
    $validation.AllowLanHttp = $allowHttp
    $validation.TokenSha256 = $tokenHash
    $validation.MaxUploadBytes = $config.maxUploadBytes
    $prefixes = @($validation.GetPrefixes())
    $listenUri = [Uri]$validation.Prefix
    $listenAny = $validation.ListenOnAny
    $lanListener = $listenAny -or $prefixes.Count -gt 1
    $firewallAddress = if ($listenAny) { 'Any' } else { $listenUri.Host }
    $storageType = $validationAssembly.GetType('Aasc.Streamer.Plugin.Host.Storage', $true)
    $config = [Text.Encoding]::UTF8.GetString($storageType.GetMethod('Json').Invoke($null, @($validation))) | ConvertFrom-Json
    $connectPrefix = Get-HostEndpoint $config
    if ($lanListener) {
        # 只开放本机实际拥有的局域网地址，不改其他应用或全局防火墙策略。
        if (-not $listenAny) { $null = Get-NetIPAddress -IPAddress $listenUri.Host -AddressFamily IPv4 -ErrorAction Stop }
        $firewallRuleName = 'AASC-Streamer-Plugin-HTTP-' + $listenUri.Host.Replace('.', '-') + '-' + $listenUri.Port
        $existingRule = Get-NetFirewallRule -Name $firewallRuleName -ErrorAction SilentlyContinue
        if ($existingRule) {
            $addressFilter = $existingRule | Get-NetFirewallAddressFilter
            $portFilter = $existingRule | Get-NetFirewallPortFilter
            if ($existingRule.Enabled.ToString() -ne 'True' -or $existingRule.Direction.ToString() -ne 'Inbound' -or
                $existingRule.Action.ToString() -ne 'Allow' -or $existingRule.Profile.ToString() -ne 'Any' -or
                @($addressFilter.LocalAddress).Count -ne 1 -or $addressFilter.LocalAddress -ne $firewallAddress -or
                @($addressFilter.RemoteAddress).Count -ne 1 -or $addressFilter.RemoteAddress -ne 'LocalSubnet' -or
                $portFilter.Protocol -notin @('TCP', '6') -or $portFilter.LocalPort -ne $listenUri.Port.ToString()) {
                throw 'Existing named firewall rule differs; refusing to overwrite it'
            }
        }
    }
    $enabled = @()
    if (Test-Path -LiteralPath $statePath) { $enabled = @(([IO.File]::ReadAllText($statePath) | ConvertFrom-Json).enabled) }
    $enabled = @(@($enabled) + @('plugin-dashboard') | Sort-Object -Unique)
    $mediaConfigPath = $null
    $mediaPort = 38960
    if ($mediaExe) {
        $enabled = @(@($enabled) + @('remote-gamepad') | Sort-Object -Unique)
        $mediaConfigPath = Join-Path $PluginHome 'data\remote-gamepad\remote-gamepad.json'
        if (Test-Path -LiteralPath $mediaConfigPath) { $mediaPort = ([IO.File]::ReadAllText($mediaConfigPath) | ConvertFrom-Json).port }
        if ($mediaPort -lt 1024 -or $mediaPort -gt 65535 -or $mediaPort -eq $listenUri.Port) { throw 'Invalid media port' }
        if ($lanListener) {
            $mediaFirewallRuleName = 'AASC-Streamer-Plugin-Media-' + $listenUri.Host.Replace('.', '-') + '-' + $mediaPort
            $mediaExistingRule = Get-NetFirewallRule -Name $mediaFirewallRuleName -ErrorAction SilentlyContinue
            if ($mediaExistingRule) {
                $addressFilter = $mediaExistingRule | Get-NetFirewallAddressFilter
                $portFilter = $mediaExistingRule | Get-NetFirewallPortFilter
                if ($mediaExistingRule.Enabled.ToString() -ne 'True' -or $mediaExistingRule.Direction.ToString() -ne 'Inbound' -or $mediaExistingRule.Action.ToString() -ne 'Allow' -or $mediaExistingRule.Profile.ToString() -ne 'Any' -or
                    @($addressFilter.LocalAddress).Count -ne 1 -or $addressFilter.LocalAddress -ne $firewallAddress -or @($addressFilter.RemoteAddress).Count -ne 1 -or $addressFilter.RemoteAddress -ne 'LocalSubnet' -or
                    $portFilter.Protocol -notin @('TCP','6') -or $portFilter.LocalPort -ne $mediaPort.ToString()) { throw 'Existing media firewall rule differs' }
            }
        }
    }

    # 拒绝路径重解析点，避免部署或回滚跟随链接写入其他位置。
    $targets = @($sources | ForEach-Object { $_.Target }) + @($configPath, $tokenPath, $statePath)
    if ($mediaConfigPath) { $targets += $mediaConfigPath }
    foreach ($path in $targets) {
        $ancestor = [IO.Path]::GetFullPath($path)
        while ($ancestor) {
            if ((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Reparse point in target path' }
            $ancestor = [IO.Path]::GetDirectoryName($ancestor)
        }
    }
    $backupParent = $InstallDirectory
    if ($BackupRoot) { $backupParent = $BackupRoot; New-Item -ItemType Directory -Path $backupParent -Force | Out-Null }
    $backup = Join-Path $backupParent ('aasc-dashboard-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $backup | Out-Null
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $backup '/inheritance:r' '/grant:r' ('*' + $sid + ':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot protect deployment backup' }
    for ($index = 0; $index -lt $targets.Count; $index++) {
        $path = $targets[$index]
        $saved = Join-Path $backup ($index.ToString() + '.bak')
        $existed = Test-Path -LiteralPath $path -PathType Leaf
        if ((Test-Path -LiteralPath $path) -and -not $existed) { throw 'A deployment target is not a regular file' }
        if ($existed) { Copy-Item -LiteralPath $path -Destination $saved }
        $entries += [pscustomobject]@{ target = $path; saved = $saved; existed = $existed }
    }
    $entries | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $backup 'restore.json') -Encoding UTF8
    Stop-Target
    $changed = $true
    New-Item -ItemType Directory -Path (Join-Path $PluginHome 'plugins') -Force | Out-Null
    & icacls.exe $PluginHome '/inheritance:r' '/grant:r' ('*' + $sid + ':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot protect plugin configuration directory' }
    foreach ($entry in $sources) {
        Copy-Item -LiteralPath $entry.Source -Destination $entry.Target -Force
        if ((Get-FileHash -LiteralPath $entry.Target -Algorithm SHA256).Hash -ne $entry.Hash) { throw 'Deployed DLL hash mismatch' }
    }
    $utf8 = New-Object Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($tokenPath, $token, $utf8)
    & icacls.exe $tokenPath '/inheritance:r' '/grant:r' ('*' + $sid + ':F') '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot protect management token' }
    [IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json), $utf8)
    [IO.File]::WriteAllText($statePath, (@{ enabled = @($enabled) } | ConvertTo-Json), $utf8)
    if ($mediaConfigPath -and -not (Test-Path -LiteralPath $mediaConfigPath)) {
        New-Item -ItemType Directory -Path (Split-Path $mediaConfigPath -Parent) -Force | Out-Null
        [IO.File]::WriteAllText($mediaConfigPath, (@{ port = $mediaPort } | ConvertTo-Json), $utf8)
    }
    if ($firewallRuleName -and -not $existingRule) {
        New-NetFirewallRule -Name $firewallRuleName -DisplayName $firewallRuleName -Direction Inbound -Action Allow -Enabled True -Protocol TCP -LocalAddress $firewallAddress -LocalPort $listenUri.Port -RemoteAddress LocalSubnet -Profile Any | Out-Null
        $createdFirewallRule = $firewallRuleName
    }
    if ($mediaFirewallRuleName -and -not $mediaExistingRule) {
        New-NetFirewallRule -Name $mediaFirewallRuleName -DisplayName $mediaFirewallRuleName -Direction Inbound -Action Allow -Enabled True -Protocol TCP -LocalAddress $firewallAddress -LocalPort $mediaPort -RemoteAddress LocalSubnet -Profile Any | Out-Null
        $mediaCreatedFirewallRule = $mediaFirewallRuleName
    }
    $started = Start-Process -FilePath $exe -WorkingDirectory $InstallDirectory -PassThru
    $headers = @{ Authorization = 'AascToken ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($token)) }
    $status = $null
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Seconds 1
        $started.Refresh()
        if ($started.HasExited) { throw 'Streamer exited during dashboard startup' }
        try { $status = Invoke-RestMethod ($connectPrefix + 'plugins') -Headers $headers -TimeoutSec 2; break }
        catch { if ($attempt -eq 29) { throw } }
    }
    $dashboard = @($status.plugins | Where-Object { $_.id -eq 'plugin-dashboard' })
    if ($dashboard.Count -ne 1 -or -not $dashboard[0].installed -or -not $dashboard[0].enabled -or -not $dashboard[0].running -or $dashboard[0].error) { throw 'Dashboard plugin is not healthy' }
    if ($mediaExe) {
        $mediaPlugin = @($status.plugins | Where-Object { $_.id -eq 'remote-gamepad' })
        if ($mediaPlugin.Count -ne 1 -or -not $mediaPlugin[0].running -or -not $mediaPlugin[0].enabled -or $mediaPlugin[0].error) { throw ('Media plugin is not healthy: '+($mediaPlugin | ConvertTo-Json -Compress)) }
        $mediaPage = Invoke-WebRequest ('http://' + ([Uri]$connectPrefix).Host + ':' + $mediaPort + '/') -UseBasicParsing -TimeoutSec 5
        if ($mediaPage.StatusCode -ne 200 -or $mediaPage.Content -notmatch 'session.authenticate') { throw 'Media plugin page is unavailable' }
    }
    $page = Invoke-WebRequest ($connectPrefix + 'web/plugin-dashboard/') -UseBasicParsing -TimeoutSec 5
    if ($page.StatusCode -ne 200 -or $page.Content -notmatch 'plugin.list') { throw 'Dashboard HTML did not load' }
    if ($lanListener) {
        $localPage = Invoke-WebRequest ('http://127.0.0.1:' + $listenUri.Port + '/web/plugin-dashboard/') -UseBasicParsing -TimeoutSec 5
        if ($localPage.StatusCode -ne 200) { throw 'Original loopback page is unavailable' }
    }
    $expectedExeHash = $exeHash
    if ($mediaHash) { $expectedExeHash = $mediaHash }
    if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expectedExeHash) { throw 'Streamer EXE hash mismatch' }
    # 回执绑定实际部署的文件，便于区分脚本启动与新版本真正加载。
    $deployedFiles = @($sources | ForEach-Object { @{ name=[IO.Path]::GetFileName($_.Target); sha256=(Get-FileHash -LiteralPath $_.Target -Algorithm SHA256).Hash.ToLowerInvariant() } })
    if ($OpenBrowser) { Start-Process $connectPrefix }
    [pscustomobject]@{ passed = $true; files = $deployedFiles; processId = $started.Id; url = $connectPrefix; prefixes = $prefixes; allowLanHttp = $allowHttp; firewallRule = $firewallRuleName; firewallRemoteAddress = $(if ($firewallRuleName) { 'LocalSubnet' } else { $null }); plugins = @($status.plugins); backup = $backup; tokenPath = $tokenPath; exeSha256 = $expectedExeHash; pageStatus = $page.StatusCode; mediaPort = $(if ($mediaExe) { $mediaPort } else { $null }); mediaFirewallRule = $mediaFirewallRuleName } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
} catch {
    $message = $_.Exception.Message
    $rollback = 'not-needed'
    $firewallRollback = 'not-needed'
    if ($createdFirewallRule) {
        try { Remove-NetFirewallRule -Name $createdFirewallRule; $firewallRollback = 'new-rule-removed' }
        catch { $firewallRollback = 'remove-error: ' + $_.Exception.Message }
    }
    if ($mediaCreatedFirewallRule) { try { Remove-NetFirewallRule -Name $mediaCreatedFirewallRule } catch { $firewallRollback = 'media-remove-error: ' + $_.Exception.Message } }
    if ($changed) {
        try {
            Stop-Target
            foreach ($entry in $entries) {
                if ($entry.existed) { Copy-Item -LiteralPath $entry.saved -Destination $entry.target -Force }
                elseif (Test-Path -LiteralPath $entry.target -PathType Leaf) { Remove-Item -LiteralPath $entry.target -Force }
            }
            Start-Process -FilePath $exe -WorkingDirectory $InstallDirectory | Out-Null
            $rollback = 'previous-files-restored'
        } catch { $rollback = 'restore-error: ' + $_.Exception.Message }
    }
    [pscustomobject]@{ passed = $false; error = $message; backup = $backup; rollback = $rollback; firewallRollback = $firewallRollback } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
    throw
} finally {
    $token = $null
    $headers = $null
}
