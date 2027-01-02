# 一体安装使用 install-windows.ps1 传入的目录。外层向导负责 UAC、受保护的解包目录和原用户启动。
# 所有可执行文件来自内嵌清单。进度协议只传阶段、状态及 PID，不输出令牌、账号或业务配置。
function Write-SetupProgress([int]$Percent, [string]$Message) {
    if ($LaunchViaUi) { $setupOutput.WriteLine(('VD|progress|' + $Percent + '|' + $Message)) }
    else { Write-Host $Message }
}

function Get-SetupHome {
    return [Environment]::GetEnvironmentVariable('VD_PLUGIN_HOME', 'User')
}

function Set-SetupHome($Value) {
    # Framework 的 User 级设置会发送 WM_SETTINGCHANGE。原值为空时移除本次创建的用户变量。
    [Environment]::SetEnvironmentVariable('VD_PLUGIN_HOME', $Value, 'User')
    $env:VD_PLUGIN_HOME = $Value
}

function Protect-SetupPath([string]$Path, [switch]$Token) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $rights = if ($Token) { ':F' } else { ':(OI)(CI)F' }
    & "$env:SystemRoot\System32\icacls.exe" $Path '/inheritance:r' '/grant:r' ('*' + $sid + $rights) ('*S-1-5-18' + $rights) ('*S-1-5-32-544' + $rights) | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '无法保护插件目录或管理令牌，请使用支持 Windows 权限的磁盘。' }
}

# 先把新内容写到目标同目录的独占临时文件，成功后再替换目录项，不直接改写原文件指向的内容。
# 同一方法用于恢复旧文件。目录由部署流程建立，所有临时文件由本函数独占并负责清理。
function Write-SetupFile([string]$Path, [string]$Source, [string]$Text) {
    Assert-StreamerPath $Path
    $temp = Join-Path ([IO.Path]::GetDirectoryName($Path)) ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        if ($Source) { [IO.File]::Copy($Source, $temp, $false) }
        else {
            $stream = [IO.File]::Open($temp, 'CreateNew', 'Write', 'None')
            try {
                $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
                $stream.Write($bytes, 0, $bytes.Length)
            } finally { $stream.Dispose() }
        }
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temp, $Path, [NullString]::Value) }
        else { [IO.File]::Move($temp, $Path) }
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Start-SetupHost([string]$Exe, [string]$HomePath, [switch]$Restore) {
    if (-not $LaunchViaUi) {
        $env:VD_PLUGIN_HOME = $HomePath
        return Start-Process -FilePath $Exe -WorkingDirectory ([IO.Path]::GetDirectoryName($Exe)) -PassThru
    }
    $action = if ($Restore) { 'restore' } else { 'start' }
    $setupOutput.WriteLine(('VD|' + $action))
    $line = [Console]::In.ReadLine()
    if ($line -notmatch '^[1-9][0-9]{0,8}$') { throw '无法在原用户桌面启动 Streamer。' }
    $process = Get-Process -Id ([int]$line)
    if ($process.Path -ne $Exe) { throw '启动的进程与所选宿主目录不一致。' }
    return $process
}

function Stop-SetupHost([string]$Exe) {
    $running = @(Get-Process -Name 'VirtualDesktop.Streamer' -ErrorAction SilentlyContinue)
    foreach ($app in $running) {
        if ($app.Path -ne $Exe -or $app.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId) {
            throw '另一个目录或用户会话正在运行 Streamer，请先退出该实例。'
        }
    }
    foreach ($app in $running) {
        [void]$app.CloseMainWindow()
        if (-not $app.WaitForExit(5000)) {
            $app.Kill()
            if (-not $app.WaitForExit(5000)) { throw '原宿主未能退出，已停止安装。' }
        }
    }
    return ($running.Count -gt 0)
}

function Invoke-OriginalSetup([string]$Program, [string]$Directory, [string]$Log) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $Program
    $start.WorkingDirectory = [IO.Path]::GetDirectoryName($Program)
    $start.UseShellExecute = $false
    $start.Arguments = Get-StreamerSetupArguments $Directory $Log
    # 等待引导程序本身，避免把新安装的常驻服务或托盘进程当作尚未结束的安装进程。
    $process = [Diagnostics.Process]::Start($start)
    try { $process.WaitForExit(); return $process.ExitCode }
    finally { $process.Dispose() }
}

function Confirm-OriginalSetup([string]$Exe, [string]$Expected) {
    Assert-StreamerFile $Exe $Expected
    $ffmpeg = Join-Path ([IO.Path]::GetDirectoryName($Exe)) 'ffmpeg.exe'
    Assert-StreamerPath $ffmpeg
    if (-not [IO.File]::Exists($ffmpeg)) { throw '原版安装不完整，未找到 ffmpeg.exe。' }
    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        if (Get-Service -Name 'VirtualDesktop.Service.exe' -ErrorAction SilentlyContinue) { return }
        Start-Sleep -Seconds 1
    }
    throw '未找到原版 Virtual Desktop 服务。请重启或修复原版后重新运行安装器。'
}

function Get-SetupDataRoot([string]$HomePath) {
    # 保持自定义插件主目录与既有 Tools 独立。只识别本项目的标准组件层次，不运行配置指定的 EXE。
    $mediaFile = Join-Path $HomePath 'data\remote-gamepad\remote-gamepad.json'
    if ([IO.File]::Exists($mediaFile)) {
        $cfg = Read-SetupConfig $mediaFile
        if ($cfg.browserMediaPath -match '^([a-zA-Z]:\\[^:*?"<>|\x00-\x1f]+)\\Tools\\BrowserMedia\\[a-z0-9_-]+\\BrowserMedia\.exe$') {
            $parent = [IO.Path]::GetFullPath($Matches[1])
            if ($parent -eq $Matches[1] -and [IO.File]::Exists($cfg.browserMediaPath)) {
                Assert-StreamerPath $cfg.browserMediaPath
                return $parent
            }
        }
    }
    return [IO.Path]::GetDirectoryName($HomePath)
}

function New-SetupDirectory([string]$Path, [hashtable]$State) {
    if ([IO.Directory]::Exists($Path)) { return }
    $parent = [IO.Path]::GetDirectoryName($Path)
    if (-not $parent) { throw ('找不到磁盘：' + $Path) }
    New-SetupDirectory $parent $State
    [void][IO.Directory]::CreateDirectory($Path)
    $State.directories.Add($Path)
}

function Copy-SetupTools([string]$Source, [string]$Root, [hashtable]$State) {
    $index = [IO.File]::ReadAllText((Join-Path $Source 'installer.json')) | ConvertFrom-Json
    $toolEntries = @($index.files | Where-Object { $_.path.StartsWith('AASC/Tools/') })
    $verified = @{}
    $count = 0
    foreach ($item in $toolEntries) {
        if ($item.path -notmatch '^AASC/Tools/(BrowserMedia|StreamerPlugins|WintabBridge)/([a-f0-9]{12})/[A-Za-z0-9_+./-]+$' -or
            $Matches[2] -ne $State.version -or $item.path -match '(^|/)\.{1,2}(/|$)') { throw '受管组件路径无效。' }
        $target = Join-Path $Root $item.path.Substring(5)
        $folder = [IO.Path]::GetDirectoryName($target)
        if (-not $verified.ContainsKey($folder)) {
            Assert-StreamerPath $folder
            New-SetupDirectory $folder $State
            $verified[$folder] = $true
        }
        # 不覆盖任何已有的运行文件。相同版本重新执行时逐项验摘要，旧版仍可供回退使用。
        if (-not [IO.File]::Exists($target)) {
            [IO.File]::Copy((Join-Path $Source $item.path), $target, $false)
            $State.created.Add($target)
        }
        if (([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $item.sha256) {
            throw ('组件内容与清单不符：' + $item.path)
        }
        $count++
        if (($count % 25) -eq 0) { Write-SetupProgress (48 + [int](20 * $count / $toolEntries.Count)) '正在校验媒体与控制组件' }
    }
    return $count
}

function Get-WintabSystemDirs {
    return [ordered]@{
        x64 = (Join-Path $env:SystemRoot 'System32')
        x86 = (Join-Path $env:SystemRoot 'SysWOW64')
    }
}

function Test-AascWintabDll([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return $false }
    $bytes = [IO.File]::ReadAllBytes($Path)
    $marker = [Text.Encoding]::ASCII.GetBytes('AASC_VIRTUAL_WINTAB_V1')
    for ($i = 0; $i -le ($bytes.Length - $marker.Length); $i++) {
        $match = $true
        for ($j = 0; $j -lt $marker.Length; $j++) {
            if ($bytes[$i + $j] -ne $marker[$j]) { $match = $false; break }
        }
        if ($match) { return $true }
    }
    return $false
}

function Register-DeleteOnReboot([string]$Path) {
    try {
        $moverType = 'Win32.NativeMoveFileExWintab' -as [type]
        if (-not $moverType) {
            $moverType = Add-Type -Namespace 'Win32' -Name 'NativeMoveFileExWintab' -PassThru -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern bool MoveFileEx(string lpExistingFileName, string lpNewFileName, int dwFlags);
'@
        }
        [void]$moverType::MoveFileEx($Path, [NullString]::Value, 4)
    } catch { }
}

function Replace-SystemWintabDll([string]$TargetPath, [string]$SourcePath) {
    Assert-StreamerPath $TargetPath
    $dir = [IO.Path]::GetDirectoryName($TargetPath)
    $temp = Join-Path $dir ('wintab32.' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::Copy($SourcePath, $temp, $false)
        if (-not [IO.File]::Exists($TargetPath)) {
            [IO.File]::Move($temp, $TargetPath)
            return
        }
        try {
            [IO.File]::Replace($temp, $TargetPath, [NullString]::Value)
        } catch {
            # 若绘图软件正加载旧 DLL，Windows 允许重命名已加载 DLL 后再落盘新 DLL，并登记重启后删除旧副本。
            $stale = Join-Path $dir ('wintab32.aasc-old.' + [guid]::NewGuid().ToString('N') + '.dll')
            [IO.File]::Move($TargetPath, $stale)
            Register-DeleteOnReboot $stale
            [IO.File]::Move($temp, $TargetPath)
        }
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Install-SetupWintabSystem([string]$Source, [string]$Version, [string]$Backup, [hashtable]$State) {
    $index = [IO.File]::ReadAllText((Join-Path $Source 'installer.json')) | ConvertFrom-Json
    $dirs = Get-WintabSystemDirs
    $installed = [Collections.Generic.List[string]]::new()
    foreach ($arch in @('x64', 'x86')) {
        $relPath = 'AASC/Tools/WintabBridge/' + $Version + '/' + $arch + '/wintab32.dll'
        $entry = $index.files | Where-Object { $_.path -eq $relPath } | Select-Object -First 1
        if (-not $entry) { continue }
        $sysDir = $dirs[$arch]
        if (-not $sysDir -or -not [IO.Directory]::Exists($sysDir)) { continue }
        $srcDll = Join-Path $Source $relPath
        Assert-StreamerFile $srcDll $entry.sha256

        $targetDll = Join-Path $sysDir 'wintab32.dll'
        $realDll = Join-Path $sysDir 'wintab32_real.dll'
        Assert-StreamerPath $targetDll
        Assert-StreamerPath $realDll

        $record = @{
            arch = $arch
            targetDll = $targetDll
            realDll = $realDll
            existed = [IO.File]::Exists($targetDll)
            createdReal = $false
            backupDll = $null
        }
        $State.wintabActions.Add($record)

        if ($record.existed) {
            $bak = Join-Path $Backup ('wintab32.' + $arch + '.before.dll')
            [IO.File]::Copy($targetDll, $bak, $true)
            $record.backupDll = $bak
            # 若目标原文件不是 AASC 虚拟 DLL（即本机原有 Wacom/绘王等真驱动），自动保留为 wintab32_real.dll 供透传。
            if (-not (Test-AascWintabDll $targetDll) -and -not [IO.File]::Exists($realDll)) {
                [IO.File]::Copy($targetDll, $realDll, $false)
                $record.createdReal = $true
            }
        }
        Replace-SystemWintabDll $targetDll $srcDll
        if (([IO.File]::GetAttributes($targetDll) -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-FileHash -LiteralPath $targetDll -Algorithm SHA256).Hash -ne $entry.sha256) {
            throw ('全局 Wintab DLL 校验失败：' + $targetDll)
        }
        $installed.Add($targetDll)
    }
    return @($installed.ToArray())
}

function Undo-SetupWintabSystem([hashtable]$State, [Collections.Generic.List[string]]$Errors) {
    if (-not $State.wintabActions) { return }
    for ($i = $State.wintabActions.Count - 1; $i -ge 0; $i--) {
        $rec = $State.wintabActions[$i]
        try {
            if ($rec.existed -and $rec.backupDll -and [IO.File]::Exists($rec.backupDll)) {
                Replace-SystemWintabDll $rec.targetDll $rec.backupDll
            } elseif (-not $rec.existed -and [IO.File]::Exists($rec.targetDll)) {
                [IO.File]::Delete($rec.targetDll)
            }
            if ($rec.createdReal -and [IO.File]::Exists($rec.realDll)) {
                [IO.File]::Delete($rec.realDll)
            }
        } catch {
            $Errors.Add('Wintab ' + $rec.targetDll)
        }
    }
}

function Save-SetupData([string]$HomePath, [string]$Backup, [hashtable]$State) {
    # 已有认证文件和启用清单在一体安装过程中只读，不再复制一份明文凭据。
    foreach ($name in @('host.json', 'admin-token.txt', 'enabled.json', 'data\remote-gamepad\remote-gamepad.json')) {
        $path = Join-Path $HomePath $name
        if (-not [IO.File]::Exists($path)) { $State.newSettings.Add($path); continue }
        if ($name -ne 'data\remote-gamepad\remote-gamepad.json') { continue }
        $saved = Join-Path $Backup 'remote-gamepad.before.json'
        [IO.File]::Copy($path, $saved, $false)
        $State.settings[$path] = $saved
    }
    if ([IO.Directory]::Exists($HomePath) -and -not $State.existing) {
        $State.homeAcl = Get-Acl -LiteralPath $HomePath
    }
    $State.previousHome = Get-SetupHome
    $State.snapshot = $true
}

function Grant-SetupListeners([hashtable]$State) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
    foreach ($url in $State.network.urls) {
        $shown = & $netsh http show urlacl ('url=' + $url) 2>&1 | Out-String
        if ($LASTEXITCODE -eq 0 -and $shown.Contains($url)) { continue }
        & $netsh http add urlacl ('url=' + $url) ('sddl=D:(A;;GX;;;' + $sid + ')') | Out-Null
        if ($LASTEXITCODE -ne 0) { throw ('无法为当前用户注册 HTTP 监听权限：' + $url) }
        $State.urls.Add($url)
    }
}

function Undo-SetupData([string]$HomePath, [hashtable]$State) {
    $errors = [Collections.Generic.List[string]]::new()
    Undo-SetupWintabSystem $State $errors
    foreach ($url in $State.urls) {
        try {
            & "$env:SystemRoot\System32\netsh.exe" http delete urlacl ('url=' + $url) | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'HTTP 监听权限恢复失败' }
        } catch { $errors.Add('HTTP ' + $url) }
    }
    foreach ($rule in $State.rules) {
        try { Remove-NetFirewallRule -Name $rule -ErrorAction Stop }
        catch { $errors.Add('防火墙 ' + $rule) }
    }
    if ($State.snapshot) {
        try { Set-SetupHome $State.previousHome } catch { $errors.Add('VD_PLUGIN_HOME') }
        foreach ($entry in $State.settings.GetEnumerator()) {
            try { Write-SetupFile $entry.Key -Source $entry.Value }
            catch { $errors.Add($entry.Key) }
        }
        if ($State.homeAcl) {
            try { Set-Acl -LiteralPath $HomePath -AclObject $State.homeAcl }
            catch { $errors.Add('插件目录权限') }
        }
    }
    # 只移除本次新增的确切文件，空目录自底向上移除。绝不递归删除用户目录或旧版本。
    foreach ($path in @($State.newSettings.ToArray()) + @($State.created.ToArray())) {
        try { Assert-StreamerPath $path; [IO.File]::Delete($path) }
        catch { $errors.Add($path) }
    }
    for ($index = $State.directories.Count - 1; $index -ge 0; $index--) {
        $folder = $State.directories[$index]
        try {
            Assert-StreamerPath $folder
            if ([IO.Directory]::Exists($folder) -and [IO.Directory]::GetFileSystemEntries($folder).Length -eq 0) {
                [IO.Directory]::Delete($folder, $false)
            }
        } catch { $errors.Add($folder) }
    }
    if ($errors.Count) { throw ('以下内容需检查：' + ($errors -join '、')) }
}

function New-SetupState($Plan, [string]$Version, [string]$Hash) {
    return @{
        existing = $Plan.existing; enabled = $Plan.enabled; serverEnabled = $Plan.serverEnabled
        version = $Version; beforeHash = $Hash; settings = @{}; network = $Plan.network; packages = $Plan.packages
        urls = [Collections.Generic.List[string]]::new()
        rules = [Collections.Generic.List[string]]::new()
        created = [Collections.Generic.List[string]]::new()
        directories = [Collections.Generic.List[string]]::new()
        newSettings = [Collections.Generic.List[string]]::new()
        wintabActions = [Collections.Generic.List[hashtable]]::new()
    }
}

function Invoke-StreamerSetup {
    $utf8 = [Text.UTF8Encoding]::new($false)
    if ($LaunchViaUi) {
        # GUI 下没有可见控制台。直接写重定向流，避免中文进度受 OEM 代码页或控制台句柄影响。
        $setupOutput = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8, 4096, $true)
        $setupOutput.AutoFlush = $true
    }
    $report = [ordered]@{ passed = $false; stage = 'preflight'; rollback = 'not-needed' }
    $state = $null
    $wasRunning = $false
    $binaryReport = $null
    $exe = Join-Path $InstallDirectory 'VirtualDesktop.Streamer.exe'
    try {
        Write-SetupProgress 28 '正在核对安装版本与现有配置'
        if (-not $PluginHome -or -not $BackupRoot) { throw '一体安装需要指定实际插件目录与独立备份目录。' }
        foreach ($path in @($InstallDirectory, $PluginHome, $BackupRoot, $ReportPath, $exe)) { Assert-StreamerPath $path }
        $bundle = Test-StreamerPackage $PSScriptRoot
        $registered = Get-RegisteredStreamerDirectory
        if ($registered -and $registered -ne $InstallDirectory) { throw ('检测到已安装的 Streamer，请选择原目录：' + $registered) }
        $hash = if ([IO.File]::Exists($exe)) { (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash } else { '' }
        $action = Get-StreamerInstallAction $hash $bundle.patchedHash ([bool]$registered)
        $plan = Get-StreamerDataPlan $PluginHome ([bool]$AllowLan)
        $dataRoot = Get-SetupDataRoot $PluginHome
        $tools = Join-Path $dataRoot 'Tools'
        Assert-StreamerPath $tools
        Assert-SeparateDirectories @($InstallDirectory, $PluginHome, $tools, $BackupRoot)
        if (($tools.Length + $bundle.toolSuffixLength) -ge 260) {
            throw 'Tools 下的运行组件路径过长，请使用层级较浅的 Data 目录。'
        }
        foreach ($name in @('plugins\plugin-dashboard.dll', 'plugins\remote-gamepad.dll')) {
            Assert-StreamerPath (Join-Path $PluginHome $name)
        }
        foreach ($name in @('Aasc.Streamer.Plugin.Host.dll', 'Aasc.Streamer.Plugin.Sdk.dll')) {
            Assert-StreamerPath (Join-Path $InstallDirectory $name)
        }
        $report.action = $action
        $report.installDirectory = $InstallDirectory
        $report.pluginHome = $PluginHome
        $report.tools = $tools
        $report.version = $bundle.version
        $report.reusedConfig = $plan.existing
        $report.reusedPackages = $plan.packages
        $report.backup = $BackupRoot
        $report.stage = 'original'
        if ($action -eq 'install') {
            Write-SetupProgress 34 '正在安装原版 1.34.19.0、服务和驱动'
            $code = Invoke-OriginalSetup (Join-Path $PSScriptRoot 'VirtualDesktop.Streamer.Setup.exe') $InstallDirectory (Join-Path $BackupRoot 'original.log')
            $report.originalExitCode = $code
            if ((Get-StreamerSetupResult $code) -eq 'reboot') {
                $report.stage = 'reboot'
                if ($LaunchViaUi) { $setupOutput.WriteLine('VD|reboot') }
                return
            }
            $hash = $script:StreamerFactoryHash
        }
        Confirm-OriginalSetup $exe $hash
        $state = New-SetupState $plan $bundle.version $hash
        $report.stage = 'tools'
        Write-SetupProgress 47 '正在准备配套组件'
        $report.toolFiles = Copy-SetupTools $PSScriptRoot $dataRoot $state
        Write-SetupProgress 68 '正在部署全局虚拟数位板（Wintab）'
        $report.wintabInstalled = Install-SetupWintabSystem $PSScriptRoot $bundle.version $BackupRoot $state
        $report.stage = 'data'
        Write-SetupProgress 70 '正在备份和配置插件目录'
        $wasRunning = Stop-SetupHost $exe
        Save-SetupData $PluginHome $BackupRoot $state
        foreach ($dir in @($PluginHome, (Join-Path $PluginHome 'plugins'), (Join-Path $PluginHome 'data\remote-gamepad'))) {
            New-SetupDirectory $dir $state
        }
        $params = @{
            PluginHome = $PluginHome; AascDataRoot = $dataRoot; InstallDirectory = $InstallDirectory
            BackupRoot = $BackupRoot; SetupState = $state; ReportPath = (Join-Path $BackupRoot 'data.json')
            SourceDataDirectory = (Join-Path $PSScriptRoot 'AASC'); SkipTools = $true
        }
        if (-not $plan.existing) {
            $params.ListenAddress = if ($AllowLan) { '0.0.0.0' } else { '127.0.0.1' }
            $params.AllowLanHttp = [bool]$AllowLan
        }
        & (Join-Path $PSScriptRoot 'install-data-windows.ps1') @params
        Grant-SetupListeners $state
        Write-SetupProgress 79 '正在部署插件并校验文件'
        $report.stage = 'plugins'
        $binaryReport = Join-Path $BackupRoot 'binaries.json'
        $bin = @{
            PluginHome = $PluginHome; AascDataRoot = $dataRoot; InstallDirectory = $InstallDirectory
            BackupRoot = $BackupRoot; SetupState = $state; ReportPath = $binaryReport
            MediaDirectory = $PSScriptRoot; IncludeExe = ($action -ne 'reuse')
        }
        & (Join-Path $PSScriptRoot 'install-binaries-windows.ps1') @bin
        $report.managementEnabled = $plan.serverEnabled
        $report.enabledPlugins = $plan.enabled
        $report.stage = 'done'
        $report.passed = $true
        if ($LaunchViaUi -and -not $plan.serverEnabled) { $setupOutput.WriteLine('VD|disabled') }
        Write-SetupProgress 100 '安装完成'
    } catch {
        $reason = $_.Exception.Message
        $report.error = $reason
        if ($state) {
            $failures = [Collections.Generic.List[string]]::new()
            if ($binaryReport -and [IO.File]::Exists($binaryReport)) {
                try {
                    $binary = [IO.File]::ReadAllText($binaryReport) | ConvertFrom-Json
                    if ($binary.rollback -like 'restore-error*') { $failures.Add($binary.rollback) }
                } catch { $failures.Add('请核对二进制恢复报告') }
            }
            try { Undo-SetupData $PluginHome $state } catch { $failures.Add($_.Exception.Message) }
            if ($wasRunning -and -not $failures.Count) {
                try { [void](Start-SetupHost $exe $state.previousHome -Restore) }
                catch { $failures.Add('原宿主未能重新启动') }
            }
            $report.rollback = if ($failures.Count) { $failures -join '、' } else { 'restored' }
            if ($failures.Count) { $reason += ' 部分恢复未完成，请核对备份报告。' }
        }
        if ($LaunchViaUi) { $setupOutput.WriteLine(('VD|error|' + ($reason -replace '[\r\n|]', ' '))) }
        throw
    } finally {
        $report.checkedUtc = [DateTime]::UtcNow.ToString('o')
        [IO.File]::WriteAllText($ReportPath, ($report | ConvertTo-Json -Depth 6), $utf8)
        if ($LaunchViaUi) {
            if ($report.passed) { $setupOutput.WriteLine('VD|done') }
            $setupOutput.Dispose()
        }
    }
}
