param(
    [Parameter(Mandatory=$true)][string]$WorkersDirectory,
    [Parameter(Mandatory=$true)][string]$ReportPath,
    [string]$PluginAssemblyPath,
    [string]$AascDataRoot='D:\AASC-Data',
    [string]$RuntimeRoot,
    [string]$BackupRoot,
    [string]$PluginHome=(Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer')
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'host-endpoint.ps1')
$project=Split-Path $PSScriptRoot -Parent
$isBundle=-not(Test-Path -LiteralPath (Join-Path $project 'src\Plugin.Host\Plugin.Host.csproj') -PathType Leaf)
if(-not $RuntimeRoot){$RuntimeRoot=Join-Path $AascDataRoot 'Tools\BrowserMedia'}
if(-not $PluginAssemblyPath){
    foreach($candidate in @((Join-Path $project 'plugins\RemoteGamepad\bin\Release\net471\Aasc.Streamer.Plugin.RemoteGamepad.dll'),(Join-Path $PSScriptRoot 'AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll'),(Join-Path $project 'AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll'))){
        if(Test-Path -LiteralPath $candidate -PathType Leaf){$PluginAssemblyPath=$candidate;break}
    }
    if(-not $PluginAssemblyPath){$PluginAssemblyPath=Join-Path $project 'plugins\RemoteGamepad\bin\Release\net471\Aasc.Streamer.Plugin.RemoteGamepad.dll'}
}
$createdRule=$null;$changed=$false;$backup=$null
$report=[ordered]@{passed=$false;checkedUtc=[DateTime]::UtcNow.ToString('o')}
function Reject-Links([string]$path){
    $ancestor=[IO.Path]::GetFullPath($path)
    while($ancestor){
        if((Test-Path -LiteralPath $ancestor) -and ((Get-Item -LiteralPath $ancestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Reparse point in deployment path'}
        $ancestor=[IO.Path]::GetDirectoryName($ancestor)
    }
}
function Action-Plugin([string]$action){
    $null=Invoke-RestMethod ($base+'plugins/remote-gamepad/'+$action) -Method Post -ContentType 'application/json' -Headers $headers -Body ('{"type":"plugin.'+$action+'"}') -TimeoutSec 20
}
function Upload-Plugin([string]$file){
    $hash=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    $uploadHeaders=@{Authorization=$headers.Authorization;'X-Content-SHA256'=$hash}
    $null=Invoke-RestMethod ($base+'plugins/remote-gamepad') -Method Put -ContentType 'application/octet-stream' -Headers $uploadHeaders -Body ([IO.File]::ReadAllBytes($file)) -TimeoutSec 20
}
try {
    $manifest=[IO.File]::ReadAllText((Join-Path $WorkersDirectory 'browser-media-manifest.json'))|ConvertFrom-Json
    if($manifest.version -notmatch '^[0-9a-f]{12}$' -or -not ($manifest.files|Where-Object{$_.path -eq 'BrowserMedia.exe'}) -or -not ($manifest.files|Where-Object{$_.path -eq 'core/Client.Core.exe'})){throw 'Invalid paired browser media manifest'}
    Reject-Links $RuntimeRoot;Reject-Links $WorkersDirectory;Reject-Links $PluginHome;Reject-Links $PluginAssemblyPath
    foreach($entry in $manifest.files){
        if($entry.path -notmatch '^[A-Za-z0-9_./+-]+$' -or $entry.path.Contains('..') -or [IO.Path]::IsPathRooted($entry.path)){throw 'Invalid package path'}
        $source=Join-Path $WorkersDirectory $entry.path;Reject-Links $source
        if((Get-Item -LiteralPath $source).Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant() -ne $entry.sha256){throw 'Source file verification failed'}
    }
    $destination=Join-Path $RuntimeRoot ($manifest.version+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))
    [IO.Directory]::CreateDirectory($destination)|Out-Null
    foreach($entry in $manifest.files){
        $target=Join-Path $destination $entry.path
        [IO.Directory]::CreateDirectory((Split-Path $target -Parent))|Out-Null
        Copy-Item -LiteralPath (Join-Path $WorkersDirectory $entry.path) -Destination $target
        if((Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant() -ne $entry.sha256){throw 'Deployed file verification failed'}
    }
    $hostConfig=[IO.File]::ReadAllText((Join-Path $PluginHome 'host.json'))|ConvertFrom-Json
    $token=[IO.File]::ReadAllText((Join-Path $PluginHome 'admin-token.txt'))
    $base=(Get-HostEndpoint $hostConfig);$headers=@{Authorization='AascToken '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($token))};$token=$null
    $configPath=Join-Path $PluginHome 'data\remote-gamepad\remote-gamepad.json'
    $pluginPath=Join-Path $PluginHome 'plugins\remote-gamepad.dll'
    $backup=if($BackupRoot){Join-Path $BackupRoot ('browser-media-'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))}elseif($isBundle){Join-Path (Join-Path $PSScriptRoot 'backup') ('browser-media-'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))}else{Join-Path $destination 'backup'}
    Reject-Links $backup;[IO.Directory]::CreateDirectory($backup)|Out-Null
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $backup '/inheritance:r' '/grant:r' ('*'+$sid+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'|Out-Null
    if($LASTEXITCODE -ne 0){throw 'Cannot protect deployment backup'}
    Copy-Item -LiteralPath $configPath -Destination (Join-Path $backup 'remote-gamepad.json')
    Copy-Item -LiteralPath $pluginPath -Destination (Join-Path $backup 'remote-gamepad.dll')
    $config=[IO.File]::ReadAllText($configPath)|ConvertFrom-Json
    $worker=Join-Path $destination 'BrowserMedia.exe'
    $rule='AASC-Streamer-WebRTC-'+(Split-Path $destination -Leaf)
    if(Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue){throw 'Unexpected existing WebRTC firewall rule'}
    # UDP 只对新组件、本机绑定地址与局域网设备开放，不放宽其他程序的规则。
    $mediaLocalAddress=if($hostConfig.'listen-address' -eq '0.0.0.0'){'Any'}elseif($hostConfig.'listen-address'){$hostConfig.'listen-address'}else{([Uri]$base).Host}
    $null=New-NetFirewallRule -Name $rule -DisplayName $rule -Direction Inbound -Action Allow -Enabled True -Protocol UDP -Program $worker -LocalAddress $mediaLocalAddress -RemoteAddress LocalSubnet -Profile Any
    $createdRule=$rule
    Action-Plugin 'disable';$changed=$true
    $config|Add-Member -NotePropertyName 'browserMediaPath' -NotePropertyValue $worker -Force
    $config|Add-Member -NotePropertyName 'corePath' -NotePropertyValue (Join-Path $destination 'core\Client.Core.exe') -Force
    [IO.File]::WriteAllText($configPath,($config|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
    Upload-Plugin $PluginAssemblyPath;Action-Plugin 'enable'
    $status=Invoke-RestMethod ($base+'plugins') -Headers $headers -TimeoutSec 10
    $media=@($status.plugins|Where-Object{$_.id -eq 'remote-gamepad'})
    if($media.Count -ne 1 -or -not $media[0].running -or $media[0].error){throw 'Media plugin did not start'}
    $page=Invoke-WebRequest ('http://'+([Uri]$base).Host+':'+$config.port+'/') -UseBasicParsing -TimeoutSec 10
    if($page.StatusCode -ne 200 -or $page.Content -notmatch 'RTCPeerConnection'){throw 'WebRTC page unavailable'}
    $report.passed=$true;$report.runtimeDirectory=$destination;$report.worker=$worker;$report.version=$manifest.version
    $report.filesVerified=$manifest.files.Count;$report.firewallRule=$rule;$report.pluginSha256=(Get-FileHash -LiteralPath $pluginPath).Hash.ToLowerInvariant();$report.mediaPort=$config.port
}catch{
    $report.error=$_.Exception.GetType().Name;$report.detail=$_.Exception.Message
    if($changed){
        try{
            Action-Plugin 'disable';Copy-Item -LiteralPath (Join-Path $backup 'remote-gamepad.json') -Destination $configPath -Force
            Upload-Plugin (Join-Path $backup 'remote-gamepad.dll');Action-Plugin 'enable';$report.rolledBack=$true
        }catch{$report.rollbackError=$_.Exception.GetType().Name}
    }
    if($createdRule){Remove-NetFirewallRule -Name $createdRule -ErrorAction SilentlyContinue}
}finally{
    $headers=$null;$report|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $ReportPath -Encoding UTF8
}
if(-not $report.passed){throw 'WebRTC component installation failed; see deployment report'}
