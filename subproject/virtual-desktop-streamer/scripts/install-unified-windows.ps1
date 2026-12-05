param(
    [string]$MediaDirectory,
    [Parameter(Mandatory=$true)][string]$WorkersDirectory,
    [Parameter(Mandatory=$true)][string]$Account,
    [Parameter(Mandatory=$true)][string]$ReportPath,
    [string]$AascDataRoot='D:\AASC-Data',
    [string]$RuntimeRoot,
    [string]$BackupRoot,
    [string]$InstallDirectory='C:\Program Files\Virtual Desktop Streamer',
    [string]$FfmpegPath,
    [string]$PluginHome=(Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer')
)
$ErrorActionPreference='Stop'
$project=Split-Path $PSScriptRoot -Parent
$isBundle=-not(Test-Path -LiteralPath (Join-Path $project 'src\Plugin.Host\Plugin.Host.csproj') -PathType Leaf)
if(-not $RuntimeRoot){$RuntimeRoot=Join-Path $AascDataRoot 'Tools\StreamerPlugins'}
if(-not $BackupRoot){$BackupRoot=if($isBundle){Join-Path $PSScriptRoot 'backup'}else{Join-Path $AascDataRoot 'Tools\StreamerBackups'}}
if(-not $FfmpegPath){$FfmpegPath=Join-Path $InstallDirectory 'ffmpeg.exe'}
if(-not $MediaDirectory){
    if(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'patch-manifest.json') -PathType Leaf){$MediaDirectory=$PSScriptRoot}
    else{throw 'MediaDirectory is required'}
}
# 大体积组件仅写入版本目录，既有组件与原始 EXE 由现有部署器备份和回滚。
$manifestPath=Join-Path $WorkersDirectory 'workers-manifest.json'
$manifest=[IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
$destination=Join-Path $RuntimeRoot ('unified-'+$manifest.version+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))
if (Test-Path -LiteralPath $destination) { throw 'Runtime destination already exists; use a new package version' }
foreach($entry in $manifest.files) {
    if($entry.path -notmatch '^[A-Za-z0-9_./+-]+$' -or $entry.path.Contains('..') -or [IO.Path]::IsPathRooted($entry.path)) { throw 'Unsafe package path' }
    $source=Join-Path $WorkersDirectory $entry.path
    if((Get-Item -LiteralPath $source).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Package contains a reparse point' }
    if((Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant() -ne $entry.sha256) { throw ('Package hash mismatch: '+$entry.path) }
}
$ancestor=[IO.Path]::GetFullPath($RuntimeRoot)
while($ancestor) { if((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Runtime path contains a reparse point'};$ancestor=[IO.Path]::GetDirectoryName($ancestor) }
New-Item -ItemType Directory -Path $destination -Force | Out-Null
foreach($entry in $manifest.files) {
    $target=Join-Path $destination $entry.path
    New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $WorkersDirectory $entry.path) -Destination $target
    if((Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('Deployed hash mismatch: '+$entry.path)}
}
$configPath=Join-Path $PluginHome 'data\remote-gamepad\remote-gamepad.json'
$backup=Join-Path $destination 'previous-remote-gamepad.json'
$hadConfig=Test-Path -LiteralPath $configPath
$config=@{port=38960}
if($hadConfig){Copy-Item -LiteralPath $configPath -Destination $backup;$config=[IO.File]::ReadAllText($configPath)|ConvertFrom-Json}
$configValues=@{port=$config.port;corePath=(Join-Path $destination 'core\Client.Core.exe');featuresPath=(Join-Path $destination 'features\PluginFeatures.exe');assembliesDirectory=(Join-Path $destination 'assemblies');ffmpegPath=$FfmpegPath;account=$Account}
if(Test-Path -LiteralPath (Join-Path $destination 'browser-media\BrowserMedia.exe')){
    $configValues.browserMediaPath=Join-Path $destination 'browser-media\BrowserMedia.exe'
    if(-not(Test-Path -LiteralPath (Join-Path $destination 'browser-media\core\Client.Core.exe'))){throw 'Browser media requires its paired protocol worker'}
    $configValues.corePath=Join-Path $destination 'browser-media\core\Client.Core.exe'
}
try {
    [IO.File]::WriteAllText($configPath,($configValues | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
    & (Join-Path $PSScriptRoot 'install-dashboard-windows.ps1') -MediaDirectory $MediaDirectory -RequireMedia -InstallDirectory $InstallDirectory -PluginHome $PluginHome -AascDataRoot $AascDataRoot -BackupRoot $BackupRoot -ReportPath $ReportPath
    if(-not ([IO.File]::ReadAllText($ReportPath)|ConvertFrom-Json).passed){throw 'Base installer did not pass'}
    $result=[IO.File]::ReadAllText($ReportPath)|ConvertFrom-Json
    $result | Add-Member NoteProperty runtimeDirectory $destination
    $result | Add-Member NoteProperty workerFileCount $manifest.files.Count
    $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
} catch {
    if($hadConfig){Copy-Item -LiteralPath $backup -Destination $configPath -Force}else{Remove-Item -LiteralPath $configPath -Force -ErrorAction SilentlyContinue}
    throw
}
