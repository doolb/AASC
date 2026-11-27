param(
    [Parameter(Mandatory=$true)][string]$ClientPath,
    [string]$BrowserExecutableFolder
)
$ErrorActionPreference='Stop'
if(-not (Test-Path -LiteralPath $ClientPath -PathType Leaf)){throw 'Client executable does not exist'}
# 显式设置本次子进程的运行时目录，不改变父进程和系统环境。
$start=[Diagnostics.ProcessStartInfo]::new()
$start.FileName=$ClientPath;$start.WorkingDirectory=Split-Path $ClientPath -Parent;$start.UseShellExecute=$false
# 新客户端使用WPF原生控件；保留旧参数签名以兼容已有启动脚本。
[Diagnostics.Process]::Start($start)|Out-Null
