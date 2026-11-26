param(
    [Parameter(Mandatory=$true)][string]$ClientPath,
    [string]$BrowserExecutableFolder
)
$ErrorActionPreference='Stop'
if(-not (Test-Path -LiteralPath $ClientPath -PathType Leaf)){throw 'Client executable does not exist'}
# 显式设置本次子进程的运行时目录，不改变父进程和系统环境。
$start=[Diagnostics.ProcessStartInfo]::new()
$start.FileName=$ClientPath;$start.WorkingDirectory=Split-Path $ClientPath -Parent;$start.UseShellExecute=$false
if($BrowserExecutableFolder){
    $runtime=Join-Path $BrowserExecutableFolder 'msedgewebview2.exe'
    if(-not (Test-Path -LiteralPath $runtime -PathType Leaf)){throw 'Fixed WebView2 runtime is missing'}
    $signature=Get-AuthenticodeSignature -LiteralPath $runtime
    if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation'){throw 'WebView2 runtime Microsoft signature verification failed'}
    $start.EnvironmentVariables['WEBVIEW2_BROWSER_EXECUTABLE_FOLDER']=$BrowserExecutableFolder
}
# 不修改当前用户或系统的环境变量；固定运行时只影响本次客户端及其子进程。
[Diagnostics.Process]::Start($start)|Out-Null
