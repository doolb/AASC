param(
    [Parameter(Mandatory=$true)][string]$Source,
    [Parameter(Mandatory=$true)][string]$ReportPath,
    [switch]$UpdateShortcuts,
    [string]$Root='D:\AASC-Data\Tools\NativeWpf'
)
$ErrorActionPreference='Stop'
$manifest=[IO.File]::ReadAllText((Join-Path $Source 'native-manifest.json'))|ConvertFrom-Json
if($manifest.version -notmatch '^[0-9a-f]{12}$'){throw 'Invalid native package version'}
$destination=Join-Path $Root 'client'
$previous=Join-Path $Root 'previous-client'
$staging=Join-Path $Root ('client.new-'+[guid]::NewGuid().ToString('N').Substring(0,8))
if((Test-Path -LiteralPath $Root) -and ((Get-Item -LiteralPath $Root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Destination root is a link'}
[IO.Directory]::CreateDirectory($Root)|Out-Null
$sourceRoot=[IO.Path]::GetFullPath($Source)
$stagingRoot=[IO.Path]::GetFullPath($staging)
try{
 foreach($entry in $manifest.files){
  $relative=$entry.path.Replace('/','\');$origin=[IO.Path]::GetFullPath((Join-Path $Source $relative));$target=[IO.Path]::GetFullPath((Join-Path $staging $relative))
  if(-not $origin.StartsWith($sourceRoot+'\',[StringComparison]::OrdinalIgnoreCase) -or -not $target.StartsWith($stagingRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Package path escaped its root'}
  if((Get-Item -LiteralPath $origin -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Package contains a link'}
  if((Get-Item -LiteralPath $origin).Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $origin -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('Source hash mismatch: '+$relative)}
  [IO.Directory]::CreateDirectory((Split-Path $target -Parent))|Out-Null
  Copy-Item -LiteralPath $origin -Destination $target -Force
  if((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('Destination hash mismatch: '+$relative)}
 }
 Copy-Item -LiteralPath (Join-Path $Source 'native-manifest.json') -Destination (Join-Path $staging 'native-manifest.json') -Force
 foreach($name in @('*WebView2*','ffmpeg.exe','Client.Core.exe')){if(Get-ChildItem -LiteralPath $staging -Filter $name -File -Recurse){throw ('Unexpected native client dependency: '+$name)}}
 if((Test-Path -LiteralPath $previous) -and ((Get-Item -LiteralPath $previous -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Previous backup path is a link'}
 if((Test-Path -LiteralPath $destination) -and ((Get-Item -LiteralPath $destination -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Destination contains a link'}
 if(Test-Path -LiteralPath $previous){Remove-Item -LiteralPath $previous -Recurse -Force}
 if(Test-Path -LiteralPath $destination){Move-Item -LiteralPath $destination -Destination $previous -Force}
 Move-Item -LiteralPath $staging -Destination $destination -Force
 [IO.File]::WriteAllText((Join-Path $Root 'latest.txt'),"client/Client.Wpf.exe`n",[Text.UTF8Encoding]::new($false))
}catch{
 if((Test-Path -LiteralPath $staging)){Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue}
 throw
}
if($UpdateShortcuts){
 $shell=New-Object -ComObject WScript.Shell
 foreach($name in @('Virtual Desktop Native.lnk','Virtual Desktop Unified.lnk')){$link=$shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) $name));$link.TargetPath=Join-Path $destination 'Client.Wpf.exe';$link.Arguments='';$link.WorkingDirectory=$destination;$link.Save()}
}
@{passed=$true;version=$manifest.version;destination=$destination;previous=$previous;files=$manifest.files.Count;nativeControls=$true;checkedUtc=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath $ReportPath -Encoding UTF8
