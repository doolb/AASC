param(
    [Parameter(Mandatory=$true)][string]$ReportPath,
    [string]$AascDataRoot='D:\AASC-Data',
    [string]$BackupRoot,
    [string]$PluginAssemblyPath,
    [string]$PluginHome=(Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer')
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'host-endpoint.ps1')
$project=Split-Path $PSScriptRoot -Parent
$isBundle=-not(Test-Path -LiteralPath (Join-Path $project 'src\Plugin.Host\Plugin.Host.csproj') -PathType Leaf)
if(-not $BackupRoot){$BackupRoot=if($isBundle){Join-Path $PSScriptRoot 'backup'}else{Join-Path $AascDataRoot 'Tools\StreamerBackups'}}
$source=$PluginAssemblyPath
if(-not $source){
    foreach($candidate in @((Join-Path $project 'plugins\RemoteGamepad\bin\Release\net471\Aasc.Streamer.Plugin.RemoteGamepad.dll'),(Join-Path $PSScriptRoot 'AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll'),(Join-Path $project 'AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll'))){
        if(Test-Path -LiteralPath $candidate -PathType Leaf){$source=$candidate;break}
    }
    if(-not $source){$source=Join-Path $project 'plugins\RemoteGamepad\bin\Release\net471\Aasc.Streamer.Plugin.RemoteGamepad.dll'}
}
$target=Join-Path $PluginHome 'plugins\remote-gamepad.dll'
$config=Get-Content -Raw -LiteralPath (Join-Path $PluginHome 'host.json')|ConvertFrom-Json
$options=Join-Path $PluginHome 'data\remote-gamepad\remote-gamepad.json'
$before=(Get-FileHash -LiteralPath $options -Algorithm SHA256).Hash
$token=[IO.File]::ReadAllText((Join-Path $PluginHome 'admin-token.txt')).Trim()
$headers=@{Authorization='Bearer '+$token};$api=(Get-HostEndpoint $config)+'plugins/remote-gamepad'
$oldBytes=[IO.File]::ReadAllBytes($target);$oldHash=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
$backup=Join-Path $BackupRoot ('client-ui-'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))
[IO.Directory]::CreateDirectory($backup)|Out-Null
[IO.File]::WriteAllBytes((Join-Path $backup 'remote-gamepad.dll'),$oldBytes)
function Put-Plugin([byte[]]$bytes,[string]$hash){$headers['X-Content-SHA256']=$hash;$null=Invoke-WebRequest -UseBasicParsing -Uri $api -Method Put -Headers $headers -ContentType 'application/octet-stream' -Body $bytes -TimeoutSec 20}
function State([string]$action){$null=Invoke-RestMethod -Uri ($api+'/'+$action) -Method Post -Headers $headers -ContentType 'application/json' -Body ('{"type":"plugin.'+$action+'"}') -TimeoutSec 20}
$streamer=@(Get-Process -Name 'VirtualDesktop.Streamer' -ErrorAction Stop)[0].Path
$exeHash=(Get-FileHash -LiteralPath $streamer -Algorithm SHA256).Hash.ToLowerInvariant()
$changed=$false
try{
 State 'disable';$changed=$true
 $hash=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant();Put-Plugin ([IO.File]::ReadAllBytes($source)) $hash;State 'enable'
 $page=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:38960/' -TimeoutSec 15
 if($page.Content -notmatch 'id="homePanel"' -or $page.Content -notmatch 'id="toolDrawer"'){throw 'New browser UI was not served'}
 if((Get-FileHash -LiteralPath $options -Algorithm SHA256).Hash -ne $before){throw 'UI deployment changed media configuration'}
 if((Get-FileHash -LiteralPath $streamer -Algorithm SHA256).Hash.ToLowerInvariant() -ne $exeHash){throw 'Streamer EXE changed during UI deployment'}
 @{passed=$true;exeSha256=$exeHash;sha256=$hash;backup=$backup;configurationPreserved=$true;pageStatus=$page.StatusCode;checkedUtc=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath $ReportPath -Encoding UTF8
}catch{
 if($changed){try{State 'disable';Put-Plugin $oldBytes $oldHash;State 'enable'}catch{throw ('UI rollback failed: '+$_.Exception.Message)}}
 throw
}finally{$token=$null;$headers.Clear()}
