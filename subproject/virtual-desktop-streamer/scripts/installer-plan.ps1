# 只做输入校验和安装决策。此文件不创建目录，不启停任何进程，供预检和离线自测共用。
. (Join-Path $PSScriptRoot 'host-endpoint.ps1')
$script:StreamerFactoryHash = '5add9376b645184500b22336d526230156ef0d7385321b650d36798e5072c080'
$script:StreamerPatchInputHash = '8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51'
$script:StreamerSetupHash = '1f979dd7eee4ca7112057e511d804eecc5e9ae6e51876e72ddec881de424d1c3'
$script:StreamerBootstrapHash = '095f989c253e3ff948b0c16c41a07535bcd29bcea5c372309bc1fe6d3ee7492c'
# 已部署的旧引导与未加插件的 8412fb16… 只允许作为升级来源，不作为新包目标，也不能当作原件二次打补丁。
$script:StreamerPreviousHashes = @(
    'd00043669e6c5cd2302bed56fde31bf90ac4453e334e67bdd59674529820baf3',
    '8504486e3f03017151947914681d6e947affd489230477869c436fb9518ab938',
    'ec7b72833188e7de09e4e5ba52f2adb427861ccd23ab0d0c65e1c7f710e0b608',
    '8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51'
)

function Get-StreamerSetupArguments([string]$InstallDirectory, [string]$LogPath) {
    # 原包为 Advanced Installer 引导程序，自有开关必须在 MSI 参数之前。RUNAPPLICATION
    # 禁止安装完成页先启动宿主，等插件和用户环境准备好后再从原交互会话启动。
    foreach ($value in @($InstallDirectory, $LogPath)) {
        if ($value -notmatch '^[a-zA-Z]:\\[^\\]' -or $value -match '[\x00-\x1f"<>|?*]' -or $value.EndsWith('\')) {
            throw '原版安装路径无效，请选择本地目录。'
        }
    }
    return '/exenoupdates /exenoui /qn /norestart RUNAPPLICATION=0 APPDIR="' + $InstallDirectory + '" /L*v "' + $LogPath + '"'
}

function Get-StreamerSetupResult([int]$Code) {
    switch ($Code) {
        0    { return 'installed' }
        3010 { return 'reboot' }
        1641 { return 'reboot' }
        1602 { throw '原版安装已取消，未部署插件。' }
        1618 { throw 'Windows 正在安装其他程序，请稍后重试。' }
        default { throw ('原版安装失败，退出码 ' + $Code + '。请查看原版安装日志。') }
    }
}

function Get-StreamerInstallAction([string]$CurrentHash, [string]$PatchedHash, [bool]$Registered) {
    # 安装预检和独立脚本作用域内的二进制复检共用入口加载的同一组摘要。
    if ($PatchedHash -ne $StreamerBootstrapHash) { throw '安装包引导摘要与目标版本不一致。' }
    if (-not $CurrentHash) {
        if ($Registered) { throw '系统已登记 Streamer，但安装文件缺失。请先修复原版安装。' }
        return 'install'
    }
    if ($CurrentHash -eq $StreamerFactoryHash) { return 'add-plugin' }
    if ($CurrentHash -eq $PatchedHash) { return 'reuse' }
    if ($CurrentHash -in $StreamerPreviousHashes) { return 'upgrade' }
    throw '检测到不支持的 Streamer 文件。为保留现有安装，已停止，未覆盖该文件。'
}

function Assert-StreamerPath([string]$Path) {
    $current = [IO.Path]::GetFullPath($Path)
    while ($current) {
        $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw ('请使用真实目录，安装路径包含链接或联接：' + $current)
        }
        $current = [IO.Path]::GetDirectoryName($current)
    }
}

function Assert-SeparateDirectories([string[]]$Directories) {
    $prefixes = @()
    foreach ($directory in $Directories) {
        $prefix = [IO.Path]::GetFullPath($directory).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
        foreach ($existing in $prefixes) {
            if ($prefix.StartsWith($existing, [StringComparison]::OrdinalIgnoreCase) -or
                $existing.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
                throw '请选择互相独立的 EXE、插件 Data、Tools 和备份目录。'
            }
        }
        $prefixes += $prefix
    }
}

# ConvertFrom-Json 的原始异常有时会附带整段 JSON，不能直接写到安装报告或显示在向导中。
function Read-SetupConfig([string]$Path) {
    try {
        $config = [IO.File]::ReadAllText($Path) | ConvertFrom-Json -ErrorAction Stop
        if ($config -isnot [pscustomobject]) { throw '无效的配置对象' }
        return $config
    } catch { throw ('无法读取配置，请检查 ' + [IO.Path]::GetFileName($Path) + '。') }
}

function Assert-StreamerFile([string]$Path, [string]$Hash) {
    Assert-StreamerPath $Path
    if ($Hash -notmatch '^[0-9a-f]{64}$' -or -not [IO.File]::Exists($Path) -or
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Hash) {
        throw ('安装文件缺失或摘要不匹配：' + [IO.Path]::GetFileName($Path))
    }
}

function Get-RegisteredStreamerDirectory {
    # 1.34.19 原包在 HKLM 写入实际 APPDIR；另检查卸载记录，避免对未知版本启动降级安装。
    $directories = @()
    foreach ($prefix in @('HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node')) {
        $path = Join-Path $prefix 'Virtual Desktop, Inc.\Virtual Desktop Streamer'
        $product = Get-ItemProperty -LiteralPath $path -ErrorAction SilentlyContinue
        if ($product.Path) { $directories += $product.Path }
        $uninstall = Join-Path $prefix 'Microsoft\Windows\CurrentVersion\Uninstall\*'
        foreach ($app in @(Get-ItemProperty -Path $uninstall -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'Virtual Desktop Streamer' })) {
            if ($app.DisplayVersion -and $app.DisplayVersion -notin @('1.34.19', '1.34.19.0')) {
                throw ('已安装 Streamer ' + $app.DisplayVersion + '。此安装包只支持 1.34.19.0，不自动降级。')
            }
            if ($app.InstallLocation) { $directories += $app.InstallLocation }
        }
    }
    $registered = @($directories | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\') } | Sort-Object -Unique)
    if ($registered.Count -gt 1) { throw '发现多个 Streamer 安装位置，请先核对系统安装记录。' }
    if ($registered.Count -eq 1) { return $registered[0] }
}

function Test-StreamerPackage([string]$Source) {
    # EXE 层已按压缩包摘要与逐项清单提取。执行前再次检查原安装程序和插件引导的身份。
    $index = [IO.File]::ReadAllText((Join-Path $Source 'installer.json')) | ConvertFrom-Json
    if ($index.schema -ne 1 -or $index.version -notmatch '^[a-f0-9]{12}$') { throw '不支持的安装清单。' }
    Assert-StreamerFile (Join-Path $Source 'VirtualDesktop.Streamer.Setup.exe') $script:StreamerSetupHash
    $patch = [IO.File]::ReadAllText((Join-Path $Source 'patch-manifest.json')) | ConvertFrom-Json
    if ($patch.patchVersion -ne 3 -or -not $patch.mediaHooks -or $patch.inputSha256 -ne $script:StreamerPatchInputHash -or
        $patch.outputSha256 -ne $script:StreamerBootstrapHash) {
        throw '插件引导与原版安装程序不匹配。'
    }
    Assert-StreamerFile (Join-Path $Source 'VirtualDesktop.Streamer.exe') $patch.outputSha256
    Assert-StreamerFile (Join-Path $Source 'Aasc.Streamer.Plugin.Host.dll') $patch.hostSha256
    Assert-StreamerFile (Join-Path $Source 'Aasc.Streamer.Plugin.Sdk.dll') $patch.sdkSha256
    $v = $index.version
    $required = @(
        'AASC/VirtualDesktopStreamer/plugins/plugin-dashboard.dll',
        'AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll',
        "AASC/Tools/BrowserMedia/$v/BrowserMedia.exe",
        "AASC/Tools/BrowserMedia/$v/core/Client.Core.exe",
        "AASC/Tools/StreamerPlugins/$v/features/PluginFeatures.exe",
        "AASC/Tools/StreamerPlugins/$v/assemblies/VirtualDesktop.Net.dll"
    )
    foreach ($relative in $required) {
        $entry = @($index.files | Where-Object { $_.path -ceq $relative })
        if ($entry.Count -ne 1) { throw ('缺少组件清单：' + $relative) }
        Assert-StreamerFile (Join-Path $Source $relative) $entry[0].sha256
    }
    $longest = 0
    foreach ($item in $index.files) {
        if ($item.path.StartsWith('AASC/Tools/')) { $longest = [Math]::Max($longest, ($item.path.Length - 'AASC/Tools'.Length)) }
    }
    return [pscustomobject]@{ version = $v; patchedHash = $patch.outputSha256; toolSuffixLength = $longest }
}

function Get-SetupListenerPlan($Config, [int]$MediaPort, [string[]]$Enabled) {
    # 与 HostConfig 和 ListenerAddress 保持同一组监听规则。仅通过回环做插件健康检查，
    # 不把用户配置中任意填写的主机名、路径或查询字符串传给 HTTP 客户端或 netsh。
    try { $endpoint = [Uri](Get-HostEndpoint $Config) }
    catch { throw '请检查 host.json 中的监听地址和端口。' }
    if (-not $endpoint.IsAbsoluteUri -or $endpoint.Scheme -ne 'http' -or $endpoint.AbsolutePath -ne '/' -or
        $endpoint.UserInfo -or $endpoint.Query -or $endpoint.Fragment -or $endpoint.Port -lt 1) {
        throw '只支持现有的 HTTP 根地址，请检查 host.json 中的监听配置。'
    }
    $address = $Config.'listen-address'
    if (-not $address) { $address = $endpoint.Host.Trim('[', ']') }
    $ip = $null
    if (-not [Net.IPAddress]::TryParse($address, [ref]$ip) -or $ip.ToString() -cne $address) {
        throw '插件监听地址不是有效的 IP。'
    }
    $hosts = @('127.0.0.1')
    $local = '127.0.0.1'
    $lan = -not [Net.IPAddress]::IsLoopback($ip)
    if ($lan) {
        $any = $Config.'listen-address' -eq '0.0.0.0'
        $private = $address -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)'
        if ($Config.allowLanHttp -isnot [bool] -or -not $Config.allowLanHttp -or (-not $any -and -not $private)) {
            throw '局域网需在原设置中明确允许，且使用私有 IPv4 或 0.0.0.0。'
        }
        if ($any) { $hosts = @('+') } else { $hosts += $address }
    } else {
        $local = if ($address -eq '::1') { '[::1]' } else { $address }
        $hosts = @($local)
    }
    $mediaEnabled = 'remote-gamepad' -cin $Enabled
    if ($Config.enabled -and $mediaEnabled -and $endpoint.Port -eq $MediaPort) { throw '管理和媒体端口不能相同。' }
    $ports = @()
    if ($Config.enabled) { $ports += $endpoint.Port }
    if ($mediaEnabled) { $ports += $MediaPort }
    $urls = foreach ($listen in $hosts) {
        foreach ($port in $ports) { 'http://' + $listen + ':' + $port + '/' }
    }
    return [pscustomobject]@{
        urls = @($urls); probe = 'http://' + $local + ':' + $endpoint.Port + '/'
        address = $address; port = $endpoint.Port; lan = $lan; mediaEnabled = $mediaEnabled
    }
}

function Get-StreamerDataPlan([string]$HomePath, [bool]$Lan = $false) {
    $hostFile = Join-Path $HomePath 'host.json'
    $tokenFile = Join-Path $HomePath 'admin-token.txt'
    $enabledFile = Join-Path $HomePath 'enabled.json'
    $mediaFile = Join-Path $HomePath 'data\remote-gamepad\remote-gamepad.json'
    foreach ($file in @($hostFile, $tokenFile, $enabledFile, $mediaFile)) {
        Assert-StreamerPath $file
        if ([IO.Directory]::Exists($file)) { throw ('配置文件路径被目录占用：' + $file) }
    }
    if ([IO.File]::Exists($hostFile) -ne [IO.File]::Exists($tokenFile)) {
        throw '发现不完整的插件认证配置。请检查所选 Data 目录中的 host.json 和 admin-token.txt。'
    }
    $listen = if ($Lan) { '0.0.0.0' } else { '127.0.0.1' }
    $config = [pscustomobject]@{ 'listen-address' = $listen; allowLanHttp = $Lan; port = 38890; enabled = $true }
    $mediaPort = 38960
    if ([IO.File]::Exists($hostFile)) {
        $config = Read-SetupConfig $hostFile
        if ($config.enabled -isnot [bool]) { throw '原有 host.json 缺少有效的管理服务状态。' }
        $token = [IO.File]::ReadAllText($tokenFile)
        if (-not $token) { throw '管理令牌为空，请先核对 Data 目录。' }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($token))).Replace('-', '') }
        finally { $sha.Dispose(); $token = $null }
        if ($config.tokenSha256 -ne $digest) { throw '原有管理令牌与配置不一致，保留现状，请核对 Data 目录。' }
    }
    if ([IO.File]::Exists($mediaFile)) {
        $media = Read-SetupConfig $mediaFile
        if ($media.port -and ($media.port -notmatch '^[0-9]{4,5}$' -or [int]$media.port -lt 1024 -or [int]$media.port -gt 65535)) {
            throw '原有插件端口超出有效范围。'
        }
        if ($media.port) { $mediaPort = [int]$media.port }
    }
    $enabled = @('plugin-dashboard', 'remote-gamepad')
    if ([IO.File]::Exists($enabledFile)) {
        $state = Read-SetupConfig $enabledFile
        if ($null -eq $state.enabled -or $state.enabled -isnot [array]) { throw '原有 enabled.json 格式无效。' }
        $enabled = @($state.enabled)
    }
    $packages = @()
    foreach ($id in @('plugin-dashboard', 'remote-gamepad')) {
        $pointer = Join-Path $HomePath ('plugins\' + $id + '\current.json')
        Assert-StreamerPath $pointer
        if ([IO.File]::Exists($pointer)) {
            # 完整插件包优先于同名 DLL；沿用用户生效版本，并保留单 DLL 作为其原有回退版本。
            $current = Read-SetupConfig $pointer
            if ($current.version -notmatch '^[a-z0-9][a-z0-9._-]{0,63}$' -or $current.version.EndsWith('.')) {
                throw ('已安装插件的版本指针无效：' + $id)
            }
            $packages += $id
        }
    }
    return [pscustomobject]@{
        enabled = $enabled; serverEnabled = [bool]$config.enabled; existing = [IO.File]::Exists($hostFile)
        packages = $packages; network = Get-SetupListenerPlan $config $mediaPort $enabled
    }
}
