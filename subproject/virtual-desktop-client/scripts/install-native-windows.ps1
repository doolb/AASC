param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$ReportPath,[switch]$UpdateShortcuts)
$ErrorActionPreference='Stop'
$manifest=[IO.File]::ReadAllText((Join-Path $Source 'native-manifest.json'))|ConvertFrom-Json
if($manifest.version -notmatch '^[0-9a-f]{12}$'){throw 'Invalid native package version'}
$destination=Join-Path 'D:\AASC-Data\Tools\NativeWpf' $manifest.version
foreach($entry in $manifest.files){
 $relative=$entry.path.Replace('/','\');$origin=[IO.Path]::GetFullPath((Join-Path $Source $relative));$target=[IO.Path]::GetFullPath((Join-Path $destination $relative))
 if(-not $origin.StartsWith([IO.Path]::GetFullPath($Source)+'\',[StringComparison]::OrdinalIgnoreCase) -or -not $target.StartsWith($destination+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Package path escaped its root'}
 if((Get-Item -LiteralPath $origin).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Package contains a link'}
 if((Get-Item -LiteralPath $origin).Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $origin -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('Source hash mismatch: '+$relative)}
 [IO.Directory]::CreateDirectory((Split-Path $target -Parent))|Out-Null
 if((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Destination contains a link'}
 Copy-Item -LiteralPath $origin -Destination $target -Force
 if((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256){throw ('Destination hash mismatch: '+$relative)}
}
foreach($name in @('*WebView2*','VirtualDesktop.Net.dll','ffmpeg.exe','Client.Core.exe')){if(Get-ChildItem -LiteralPath $destination -Filter $name -File -Recurse){throw ('Unexpected native client dependency: '+$name)}}
if($UpdateShortcuts){
 $shell=New-Object -ComObject WScript.Shell
 foreach($name in @('Virtual Desktop Native.lnk','Virtual Desktop Unified.lnk')){$link=$shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) $name));$link.TargetPath=Join-Path $destination 'Client.Wpf.exe';$link.Arguments='';$link.WorkingDirectory=$destination;$link.Save()}
}
@{passed=$true;version=$manifest.version;destination=$destination;files=$manifest.files.Count;nativeControls=$true;checkedUtc=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath $ReportPath -Encoding UTF8
