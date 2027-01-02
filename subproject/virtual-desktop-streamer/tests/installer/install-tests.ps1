# Windows PowerShell 5.1 / PowerShell 7 均可执行。只在自建的临时树中写文件。
# 测试实际部署脚本，替换系统进程、权限、网络、注册表和用户环境的边界，禁止触碰现机。
param([string]$ExeSamples)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('vd-setup-test-' + [guid]::NewGuid().ToString('N'))
$stage = Join-Path $root '安装 包'
$source = Join-Path $PSScriptRoot '..\..\scripts'
$utf8 = [Text.UTF8Encoding]::new($false)
$scenario = @{}
$scenario.checks = 0
$initialEnv = $env:VD_PLUGIN_HOME
$version = '012345abcdef'
$factory = 'Virtual Desktop 原件'
$LaunchViaUi = $false
$AllowLan = $false
$scenario.registeredPath = $null
$scenario.fakeHome = 'D:\先前的目录'
$scenario.installCode = 0
$scenario.wrongTarget = $false
$scenario.launches = 0
$scenario.setups = 0
$scenario.requests = 0
$scenario.unhealthy = $false
$scenario.wasOpen = $false
$scenario.restores = 0
$scenario.firewall = @()

function Check([bool]$Ok, [string]$Name) {
    if (-not $Ok) { throw ('安装自测失败 ' + $Name) }
    $scenario.checks++
}
function Reject([scriptblock]$Run, [string]$Pattern) {
    try { & $Run }
    catch {
        if ($_.Exception.Message -notmatch $Pattern) { throw }
        $scenario.checks++
        return
    }
    throw ('未拒绝无效输入 ' + $Pattern)
}
function Put([string]$Path, [string]$Text) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    [IO.File]::WriteAllText($Path, $Text, $utf8)
}
function Hash([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Write-ExeSample([string]$Path, [string]$Expected) {
    # 无厂商文件时使用占位数据。指定样本时只读入核定版本的字节，绝不执行样本或将其写回输入目录。
    if (-not $ExeSamples) { Put $Path $Expected; return }
    $sample = Join-Path $ExeSamples ($Expected + '.exe')
    Assert-StreamerFile $sample $Expected
    [IO.File]::Copy($sample, $Path, $true)
    Check ((Hash $Path) -eq $Expected) '测试树中的实际 EXE 摘要'
}
function Json([string]$Path) { return [IO.File]::ReadAllText($Path) | ConvertFrom-Json }
function New-Run([string]$Name) {
    $script:InstallDirectory = Join-Path $root ($Name + '\EXE (64 位)')
    $script:PluginHome = Join-Path $root ($Name + '\AASC\自定义 Data')
    $script:BackupRoot = Join-Path $root ('报告\' + [guid]::NewGuid().ToString('N'))
    $script:ReportPath = Join-Path $BackupRoot 'install.json'
    $scenario.exePath = Join-Path $InstallDirectory 'VirtualDesktop.Streamer.exe'
    $script:mediaPath = Join-Path $PluginHome 'data\remote-gamepad\remote-gamepad.json'
    $script:authPath = Join-Path $PluginHome 'host.json'
    $script:tokenPath = Join-Path $PluginHome 'admin-token.txt'
    $scenario.enablePath = Join-Path $PluginHome 'enabled.json'
    $script:toolsRoot = Join-Path ([IO.Path]::GetDirectoryName($PluginHome)) 'Tools'
    $script:dashboard = Join-Path $PluginHome 'plugins\plugin-dashboard.dll'
    $script:fakeSys32 = Join-Path $root ($Name + '\fake-system32')
    $script:fakeSysWow64 = Join-Path $root ($Name + '\fake-syswow64')
    [void][IO.Directory]::CreateDirectory($script:fakeSys32)
    [void][IO.Directory]::CreateDirectory($script:fakeSysWow64)
    [void][IO.Directory]::CreateDirectory($BackupRoot)
}

try {
    [void][IO.Directory]::CreateDirectory($stage)
    foreach ($file in @('installer-plan.ps1', 'installer-deploy.ps1', 'host-endpoint.ps1',
        'install-data-windows.ps1', 'install-binaries-windows.ps1', 'install-windows.ps1')) {
        $src = Join-Path $source $file
        $syntax = $null
        [void][Management.Automation.Language.Parser]::ParseFile($src, [ref]$null, [ref]$syntax)
        Check ($syntax.Count -eq 0) ('PowerShell 语法 ' + $file)
        Copy-Item -LiteralPath $src -Destination (Join-Path $stage $file)
    }
    . (Join-Path $stage 'installer-plan.ps1')
    . (Join-Path $stage 'installer-deploy.ps1')
    $line = Get-StreamerSetupArguments 'D:\游戏 文件\Streamer (64)' 'C:\Logs 新\A.log'
    Check ($line -ceq '/exenoupdates /exenoui /qn /norestart RUNAPPLICATION=0 APPDIR="D:\游戏 文件\Streamer (64)" /L*v "C:\Logs 新\A.log"') '原版参数及空格'
    Reject { Get-StreamerSetupArguments 'D:\VD" ARG="1' 'C:\a.log' } '路径'
    Reject { Get-StreamerSetupArguments '\\server\folder' 'C:\a.log' } '路径'
    Check ((Get-StreamerSetupResult 0) -eq 'installed') '成功退出码'
    foreach ($code in @(1641, 3010)) { Check ((Get-StreamerSetupResult $code) -eq 'reboot') '需重启' }
    Reject { Get-StreamerSetupResult 1618 } '其他程序'
    Reject { Get-StreamerSetupResult 1603 } '1603'
    Check ((Get-StreamerInstallAction $StreamerFactoryHash $StreamerBootstrapHash $true) -eq 'add-plugin') '支持原版'
    Check ((Get-StreamerInstallAction $StreamerBootstrapHash $StreamerBootstrapHash $true) -eq 'reuse') '新版不重复替换'
    Check ($StreamerPreviousHashes.Count -eq 4 -and ($StreamerPreviousHashes | Select-Object -Unique).Count -eq 4) '四种已核对的旧版'
    foreach ($legacy in $StreamerPreviousHashes) {
        Check ((Get-StreamerInstallAction $legacy $StreamerBootstrapHash $true) -eq 'upgrade') '旧引导仅允许升级'
        Reject { Get-StreamerInstallAction $StreamerFactoryHash $legacy $true } '引导摘要'
    }
    Reject { Get-StreamerInstallAction '' $StreamerBootstrapHash $true } '缺失'
    Reject { Get-StreamerInstallAction 'other' $StreamerBootstrapHash $false } '不支持'
    Reject { Assert-SeparateDirectories @($root, $stage) } '独立'
    $settings = [pscustomobject]@{ enabled = $true; 'listen-address' = '0.0.0.0'; port = 42001; allowLanHttp = $true }
    $network = Get-SetupListenerPlan $settings 42002 @('remote-gamepad')
    Check ($network.probe -eq 'http://127.0.0.1:42001/' -and ($network.urls -join ',') -eq 'http://+:42001/,http://+:42002/') '通配监听和本机验证'
    $settings.'listen-address' = '192.168.1.90'
    $network = Get-SetupListenerPlan $settings 42002 @('plugin-dashboard')
    Check ($network.urls.Count -eq 2 -and -not $network.mediaEnabled -and $network.urls -contains 'http://192.168.1.90:42001/') '私网与本机、不开放停用的媒体端口'
    Reject { Get-SetupListenerPlan $settings 42001 @('remote-gamepad') } '端口不能相同'
    $settings.'listen-address' = '::1'
    $network = Get-SetupListenerPlan $settings 42002 @()
    Check ($network.probe -eq 'http://[::1]:42001/' -and $network.urls.Count -eq 1) 'IPv6 回环'
    $settings.'listen-address' = '8.8.8.8'
    Reject { Get-SetupListenerPlan $settings 42002 @() } '私有'
    $settings.'listen-address' = '10.1.2.3'
    $settings.allowLanHttp = $false
    Reject { Get-SetupListenerPlan $settings 42002 @() } '明确允许'
    $settings = [pscustomobject]@{ enabled = $true; prefix = 'http://127.0.0.1:41000/' }
    Check ((Get-SetupListenerPlan $settings 42002 @()).probe -eq $settings.prefix) '旧 prefix 端口'
    $settings.prefix = 'http://example.invalid:41444/'
    Reject { Get-SetupListenerPlan $settings 42002 @() } 'IP'

    # 构造可校验的最小清单，测试摘要只在当前测试进程内生效。
    $items = @()
    foreach ($name in @('VirtualDesktop.Streamer.Setup.exe', 'VirtualDesktop.Streamer.exe',
        'Aasc.Streamer.Plugin.Host.dll', 'Aasc.Streamer.Plugin.Sdk.dll',
        'AASC/VirtualDesktopStreamer/plugins/plugin-dashboard.dll', 'AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll',
        "AASC/Tools/BrowserMedia/$version/BrowserMedia.exe", "AASC/Tools/BrowserMedia/$version/core/Client.Core.exe",
        "AASC/Tools/StreamerPlugins/$version/features/PluginFeatures.exe", "AASC/Tools/StreamerPlugins/$version/assemblies/VirtualDesktop.Net.dll",
        "AASC/Tools/WintabBridge/$version/x64/wintab32.dll", "AASC/Tools/WintabBridge/$version/x86/wintab32.dll")) {
        $path = Join-Path $stage $name
        if ($name -eq 'VirtualDesktop.Streamer.exe') { Write-ExeSample $path $StreamerBootstrapHash }
        elseif ($name -like '*/wintab32.dll') { Put $path ('AASC_VIRTUAL_WINTAB_V1-' + $name) }
        else { Put $path ('sample-' + $name) }
        $items += @{ path = $name; sha256 = (Hash $path) }
    }
    Put (Join-Path $stage 'installer.json') (@{ schema = 1; version = $version; files = $items } | ConvertTo-Json -Depth 5)
    Put (Join-Path $root 'factory.exe') $factory
    $script:StreamerFactoryHash = Hash (Join-Path $root 'factory.exe')
    $script:StreamerPatchInputHash = $StreamerFactoryHash
    $script:StreamerSetupHash = $items[0].sha256
    Put (Join-Path $stage 'patch-manifest.json') (@{
        patchVersion = 3; mediaHooks = $true; inputSha256 = $StreamerPatchInputHash
        outputSha256 = $items[1].sha256; hostSha256 = $items[2].sha256; sdkSha256 = $items[3].sha256
    } | ConvertTo-Json)
    $script:StreamerBootstrapHash = $StreamerPreviousHashes[0]
    Reject { Test-StreamerPackage $stage } '引导与原版'
    $script:StreamerBootstrapHash = $items[1].sha256
    Check ((Test-StreamerPackage $stage).version -eq $version) '摘要与版本'
    $originalHash = $StreamerSetupHash
    $script:StreamerSetupHash = 'bad'
    Reject { Test-StreamerPackage $stage } '摘要'
    $script:StreamerSetupHash = $originalHash

    function Get-RegisteredStreamerDirectory { return $scenario.registeredPath }
    function Invoke-OriginalSetup([string]$Program, [string]$Directory, [string]$Log) {
        $scenario.setups++
        Check ($Program -eq (Join-Path $stage 'VirtualDesktop.Streamer.Setup.exe')) '仅运行固定原包'
        if ($scenario.installCode -eq 0 -and -not $scenario.wrongTarget) {
            Put (Join-Path $Directory 'VirtualDesktop.Streamer.exe') $factory
            Put (Join-Path $Directory 'ffmpeg.exe') 'ffmpeg'
        }
        return $scenario.installCode
    }
    function Get-Service { return $true }
    function Get-Process { throw '测试不应访问现机进程' }
    function Start-Process { throw '测试不应启动真实程序' }
    function Stop-SetupHost { return $scenario.wasOpen }
    function Start-SetupHost([string]$Exe, [string]$HomePath, [switch]$Restore) {
        $scenario.launches++
        if ($Restore) { $scenario.restores++ }
        Check ($Exe -eq $scenario.exePath) '只启动目标 EXE'
        return [Diagnostics.Process]::GetCurrentProcess()
    }
    function Get-SetupHome { return $scenario.fakeHome }
    function Set-SetupHome($Value) { $scenario.fakeHome = $Value }
    function Get-WintabSystemDirs { return [ordered]@{ x64 = $script:fakeSys32; x86 = $script:fakeSysWow64 } }
    function Protect-SetupPath { }
    function Grant-SetupListeners { }
    function Get-NetFirewallRule { }
    function New-NetFirewallRule {
        param($Name, $Protocol, $RemoteAddress)
        Check ($RemoteAddress -eq 'LocalSubnet') '仅开放本地子网'
        $scenario.firewall += $Name
    }
    function Remove-NetFirewallRule {
        param($Name)
        $scenario.firewall = @($scenario.firewall | Where-Object { $_ -ne $Name })
    }
    function Start-Sleep { }
    function Invoke-RestMethod {
        param([string]$Uri, $Headers, $TimeoutSec, $MaximumRedirection, [switch]$UseBasicParsing)
        $scenario.requests++
        Check ($Uri -eq 'http://127.0.0.1:38890/plugins' -and $MaximumRedirection -eq 0) '回环验证且禁止重定向'
        $enabled = (Json $scenario.enablePath).enabled
        $plugins = foreach ($id in @('plugin-dashboard', 'remote-gamepad')) {
            $on = $id -in $enabled
            [pscustomobject]@{ id = $id; installed = $true; enabled = $on; running = $on -and -not $scenario.unhealthy }
        }
        return [pscustomobject]@{ plugins = $plugins }
    }

    New-Run '首次'
    Invoke-StreamerSetup
    $report = Json $ReportPath
    Check ($report.passed -and $report.action -eq 'install' -and $scenario.setups -eq 1) '首次自动安装原版'
    Check ($report.pluginHome -eq $PluginHome -and $scenario.fakeHome -eq $PluginHome -and $report.tools -eq $toolsRoot) '实际 Data 位置'
    Check ((Hash $scenario.exePath) -eq $items[1].sha256 -and (Hash $dashboard) -eq $items[4].sha256) '写入插件与引导'
    Check ((Hash (Join-Path $script:fakeSys32 'wintab32.dll')) -eq $items[10].sha256 -and
        (Hash (Join-Path $script:fakeSysWow64 'wintab32.dll')) -eq $items[11].sha256) '全局安装 x64 与 x86 虚拟 wintab32.dll'
    Check (-not [IO.File]::Exists((Join-Path $script:fakeSys32 'wintab32_real.dll'))) '全新环境不生成多余 real 备份'
    $bin = Json (Join-Path $BackupRoot 'binaries.json')
    Check ((Hash (Join-Path $bin.backup '4.bak')) -eq $StreamerFactoryHash) '原版 EXE 备份'
    $config = Json $mediaPath
    Check ($config.ffmpegPath -eq (Join-Path $InstallDirectory 'ffmpeg.exe')) '对齐程序路径'
    Check ($config.corePath -eq (Join-Path $toolsRoot "BrowserMedia\$version\core\Client.Core.exe")) '独立 Tools 版本'
    Check ((Json $authPath).'listen-address' -eq '127.0.0.1' -and -not (Json $authPath).allowLanHttp) '仅本机'
    $tokenValue = [IO.File]::ReadAllText($tokenPath)
    Check ($tokenValue -cmatch '^[a-f0-9]{64}$') '新建独立令牌'
    foreach ($json in @(Get-ChildItem -LiteralPath $BackupRoot -Recurse -Filter '*.json')) {
        Check (-not [IO.File]::ReadAllText($json.FullName).Contains($tokenValue)) '报告不含明文管理令牌'
    }
    $beforeHost = Hash $authPath
    $beforeToken = Hash $tokenPath
    Put $scenario.enablePath '{"enabled":["plugin-dashboard"]}'
    $beforeEnabled = Hash $scenario.enablePath
    Put $mediaPath '{"port":39990,"account":"test-account","unrelated":{"device":"example"}}'
    Put (Join-Path $toolsRoot 'BrowserMedia\history\BrowserMedia.exe') '旧运行组件'
    Put (Join-Path $PluginHome 'data\保留.txt') '现有数据'
    New-Run '首次'
    $AllowLan = $true
    $LaunchViaUi = $true
    Invoke-StreamerSetup
    $LaunchViaUi = $false
    Check ((Json $ReportPath).action -eq 'reuse' -and $scenario.setups -eq 1) '不重复运行原版安装'
    Check ((Hash $authPath) -eq $beforeHost -and (Hash $tokenPath) -eq $beforeToken -and (Hash $scenario.enablePath) -eq $beforeEnabled) '重装不修改认证与启用状态'
    $config = Json $mediaPath
    Check ($config.account -eq 'test-account' -and $config.unrelated.device -eq 'example' -and $config.port -eq 39990) '保留账号、自定义字段及端口'
    Check ($config.browserMediaPath -eq (Join-Path $toolsRoot "BrowserMedia\$version\BrowserMedia.exe")) '较新的旧工具目录不参与选择'
    Check ($scenario.firewall.Count -eq 0) '重装不覆盖仅本机设置'
    # 在临时树中模拟两种旧引导，沿用已安装的用户数据并走真实 EXE 备份、替换和回滚逻辑。
    $versions = $StreamerPreviousHashes
    $script:StreamerPreviousHashes = @()
    foreach ($versionHash in $versions) {
        New-Run '首次'
        Write-ExeSample $scenario.exePath $versionHash
        $legacy = Hash $scenario.exePath
        $script:StreamerPreviousHashes += $legacy
        Invoke-StreamerSetup
        $bin = Json (Join-Path $BackupRoot 'binaries.json')
        # Windows PowerShell 5.1 可把整个 JSON 数组作为一个管道对象，先展开再按目标文件名取备份。
        $restores = Json (Join-Path $bin.backup 'restore.json')
        $savedExe = @($restores | Where-Object { $_.target -eq $scenario.exePath })
        Check ((Json $ReportPath).action -eq 'upgrade' -and $scenario.setups -eq 1 -and $bin.includeExe) '旧版升级不重装服务和驱动'
        Check ($savedExe.Count -eq 1 -and (Hash $savedExe[0].saved) -eq $legacy) '替换前备份真实旧版'
        Check ((Hash $scenario.exePath) -eq $StreamerBootstrapHash -and $bin.exeSha256 -eq $StreamerBootstrapHash) '写入新版并核对摘要'
        Check ((Hash $authPath) -eq $beforeHost -and (Hash $tokenPath) -eq $beforeToken -and (Hash $scenario.enablePath) -eq $beforeEnabled) '升级保留认证和启用状态'
    }
    Write-ExeSample $scenario.exePath $versionHash
    $scenario.wasOpen = $true
    $scenario.unhealthy = $true
    Put $dashboard '之前的 dashboard'
    Put $mediaPath '{"account":"原账号","port":39990}'
    $beforeMedia = Hash $mediaPath
    $oldDll = Hash $dashboard
    $scenario.fakeHome = '原路径'
    New-Run '首次'
    Reject { Invoke-StreamerSetup } 'not healthy'
    Check ((Json $ReportPath).rollback -eq 'restored' -and $scenario.restores -eq 1 -and $scenario.fakeHome -eq '原路径') '失败恢复原环境并重启旧进程'
    Check ((Hash $scenario.exePath) -eq $legacy -and (Json $ReportPath).action -eq 'upgrade') '升级失败恢复已安装的旧版 EXE'
    Check ((Hash $dashboard) -eq $oldDll -and (Hash $mediaPath) -eq $beforeMedia -and (Hash $tokenPath) -eq $beforeToken) '失败按字节恢复配置与 DLL'
    Check ([IO.File]::ReadAllText((Join-Path $PluginHome 'data\保留.txt')) -eq '现有数据') '不清理已有用户文件'
    $scenario.wasOpen = $false
    New-Run '新装失败'
    Reject { Invoke-StreamerSetup } 'not healthy'
    Check ((Hash $scenario.exePath) -eq $StreamerFactoryHash -and -not [IO.File]::Exists($dashboard)) '新装失败保留原厂文件'
    Check (-not [IO.Directory]::Exists($PluginHome) -and -not [IO.Directory]::Exists($toolsRoot)) '清理本次新增的 Data 和工具'
    Check ($scenario.firewall.Count -eq 0 -and $scenario.fakeHome -eq '原路径') '清理本次新增的规则和环境'
    $scenario.unhealthy = $false
    $AllowLan = $false
    New-Run '新装失败'
    $count = $scenario.setups
    Invoke-StreamerSetup
    Check ((Json $ReportPath).action -eq 'add-plugin' -and $scenario.setups -eq $count) '原件直接加插件'
    Check ((Hash $tokenPath) -ne $beforeToken) '不同 Data 使用不同令牌'
    $config = Json $authPath
    $config.enabled = $false
    Put $authPath ($config | ConvertTo-Json)
    $count = $scenario.requests
    New-Run '新装失败'
    Invoke-StreamerSetup
    Check (-not (Json $ReportPath).managementEnabled -and $scenario.requests -eq $count) '保留管理服务停用设置'
    New-Run '首次'
    $pointer = Join-Path $PluginHome 'plugins\plugin-dashboard\current.json'
    Put $pointer '{"version":"20261226-test"}'
    $pointerDigest = Hash $pointer
    $beforeFallback = Hash $dashboard
    Invoke-StreamerSetup
    Check ((Hash $pointer) -eq $pointerDigest -and (Hash $dashboard) -eq $beforeFallback -and
        (Json $ReportPath).reusedPackages -contains 'plugin-dashboard') '完整包指针与原回退文件保留'
    New-Run '未知'
    Put $scenario.exePath 'unknown'
    Reject { Invoke-StreamerSetup } '不支持'
    Check (-not [IO.Directory]::Exists($PluginHome) -and [IO.File]::ReadAllText($scenario.exePath) -eq 'unknown') '未知版本无变更'
    New-Run '冲突'
    $scenario.wrongTarget = $true
    Reject { Invoke-StreamerSetup } '缺失或摘要'
    Check ((Json $ReportPath).stage -eq 'original' -and -not [IO.Directory]::Exists($PluginHome)) '原包忽略目标目录时不安装插件'
    $scenario.wrongTarget = $false
    $scenario.registeredPath = 'other'
    Reject { Invoke-StreamerSetup } '原目录'
    $scenario.registeredPath = $null
    Put $authPath '{"enabled":true}'
    Reject { Invoke-StreamerSetup } '不完整'
    Put $tokenPath 'other'
    Reject { Invoke-StreamerSetup } '不一致'
    Put $authPath '{not-valid private-content'
    Reject { Invoke-StreamerSetup } '无法读取配置'
    Check (-not [IO.File]::ReadAllText($ReportPath).Contains('private-content')) '错误报告排除用户配置'
    New-Run '重启'
    $scenario.installCode = 3010
    $LaunchViaUi = $true
    Invoke-StreamerSetup
    Check ((Json $ReportPath).stage -eq 'reboot' -and -not [IO.Directory]::Exists($PluginHome)) '重启时停止插件部署'
    New-Run '取消'
    $scenario.installCode = 1602
    Reject { Invoke-StreamerSetup } '取消'
    Check ((Json $ReportPath).originalExitCode -eq 1602 -and -not [IO.Directory]::Exists($PluginHome)) '原包取消不改 Data'

    # 验证原有真实 Wacom/绘王 wintab32.dll 自动备份为 wintab32_real.dll、升级重装不覆写、以及失败完整回滚
    New-Run '原厂Wintab透传与回滚'
    $scenario.installCode = 0
    $LaunchViaUi = $false
    $wacomBytes = 'THIRD_PARTY_WACOM_WINTAB_DRIVER_BINARY'
    Put (Join-Path $script:fakeSys32 'wintab32.dll') $wacomBytes
    $wacomHash = Hash (Join-Path $script:fakeSys32 'wintab32.dll')
    $scenario.unhealthy = $true
    Reject { Invoke-StreamerSetup } 'not healthy'
    Check ((Hash (Join-Path $script:fakeSys32 'wintab32.dll')) -eq $wacomHash -and
        -not [IO.File]::Exists((Join-Path $script:fakeSys32 'wintab32_real.dll'))) '安装失败回滚恢复原厂 wintab32.dll 并清理 real 备份'
    $scenario.unhealthy = $false
    Invoke-StreamerSetup
    Check ((Hash (Join-Path $script:fakeSys32 'wintab32.dll')) -eq $items[10].sha256 -and
        (Hash (Join-Path $script:fakeSys32 'wintab32_real.dll')) -eq $wacomHash) '原厂驱动自动备份为 wintab32_real.dll 供透传'
    Invoke-StreamerSetup
    Check ((Hash (Join-Path $script:fakeSys32 'wintab32_real.dll')) -eq $wacomHash) '升级重装不覆盖已有原厂 wintab32_real.dll'

    Write-Host ('安装流程检查通过 ' + $scenario.checks + ' 项')
} finally {
    $env:VD_PLUGIN_HOME = $initialEnv
    if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root, $true) }
}
