param(
    [Parameter(Mandatory=$true)][string]$AssemblyDirectory,
    [Parameter(Mandatory=$true)][string]$ReportPath,
    [switch]$Cycle
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$directory=[IO.Path]::GetFullPath($AssemblyDirectory)
$report=[IO.Path]::GetFullPath($ReportPath)
New-Item -ItemType Directory -Force ([IO.Path]::GetDirectoryName($report))|Out-Null
$sdk=Join-Path $directory 'Aasc.Streamer.Plugin.Sdk.dll'
$hostDll=Join-Path $directory 'Aasc.Streamer.Plugin.Host.dll'
$pluginDll=Join-Path $directory 'Aasc.Streamer.Plugin.RemoteGamepad.dll'
foreach($file in @($sdk,$hostDll,$pluginDll)){[void][Reflection.Assembly]::LoadFrom($file)}
# 测试宿主只提供启动插件所需的媒体占位；显示拓扑与WCF使用完整真实后端。
Add-Type -ReferencedAssemblies @($sdk,$hostDll) -TypeDefinition @'
using System;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;
public sealed class MonitorTestMedia : IHostMediaBackend {
 public event Action Revoked { add {} remove {} }
 public HostMediaCapabilities GetCapabilities(){return new HostMediaCapabilities { Audio=true,Input=true };}
 public void StartAudio(Action<byte[],int,int> publish){}
 public void StopAudio(){}
 public void SendInput(HostInputCommand command){}
 public void ReleaseInput(){}
 public void Dispose(){}
}
'@
$service=[Aasc.Streamer.Plugin.Host.HostVirtualMonitors]::new($null,$null)
$initial=$service.GetVirtualMonitorState()
if($initial.Error){throw $initial.Error}
if($Cycle -and @($initial.Outputs|Where-Object Valid).Count -gt 0){throw 'Cycle requires no valid active display; existing screens are never removed by the fixture'}
$data=Join-Path ([IO.Path]::GetDirectoryName($report)) ('fixture-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $data|Out-Null
$reservation=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$reservation.Start();$port=$reservation.LocalEndpoint.Port;$reservation.Stop()
@{port=$port}|ConvertTo-Json|Set-Content (Join-Path $data 'remote-gamepad.json') -Encoding UTF8
@{autoSleep=$false;virtualMonitor=@{mode='manual';width=1920;height=1080}}|ConvertTo-Json|Set-Content (Join-Path $data 'remote-options.json') -Encoding UTF8
$hub=[Aasc.Streamer.Plugin.Host.HostMediaHub]::new([MonitorTestMedia]::new(),[Aasc.Streamer.Plugin.Host.HostConfig]::new(),$null,$service)
$services=$hub.CreateServices()
$plugin=[Aasc.Streamer.Plugin.RemoteGamepad.RemoteGamepadPlugin]::new()
$context=[Aasc.Streamer.Plugin.Sdk.PluginContext]::new();$context.HostMedia=$services;$context.DataDirectory=$data
$socket=[Net.WebSockets.ClientWebSocket]::new()
$cancel=[Threading.CancellationTokenSource]::new(90000)
$records=[Collections.Generic.List[object]]::new()
$failure=$null
function Request($value) {
 $bytes=[Text.Encoding]::UTF8.GetBytes(($value|ConvertTo-Json -Compress))
 $null=$socket.SendAsync([ArraySegment[byte]]::new($bytes),[Net.WebSockets.WebSocketMessageType]::Text,$true,$cancel.Token).GetAwaiter().GetResult()
 for($index=0;$index -lt 30;$index++) {
  $buffer=[IO.MemoryStream]::new()
  try {
   do {$chunk=New-Object byte[] 8192;$part=$socket.ReceiveAsync([ArraySegment[byte]]::new($chunk),$cancel.Token).GetAwaiter().GetResult();$buffer.Write($chunk,0,$part.Count)}while(-not $part.EndOfMessage)
   $reply=[Text.Encoding]::UTF8.GetString($buffer.ToArray())|ConvertFrom-Json
  } finally {$buffer.Dispose()}
  if(($value.id -and $reply.id -eq $value.id) -or (-not $value.id -and $reply.type -eq 'session.ready')){return $reply}
 }
 throw 'request reply missing'
}
function Checked($value) {
 $reply=Request $value
 $records.Add(@{request=$value;reply=$reply})
 if($reply.error){throw $reply.error}
 return ($reply.data|ConvertFrom-Json)
}
try {
 $plugin.Start($context)
 $null=$socket.ConnectAsync([Uri]('ws://127.0.0.1:'+$port+'/session'),$cancel.Token).GetAwaiter().GetResult()
 [void](Request @{type='session.authenticate';protocol=2})
 $before=Checked @{type='monitor.status';id='before'}
 $ensured=Checked @{type='monitor.ensure';id='ensure'}
 if(-not $Cycle -and ($before.outputs.target -join '|') -ne ($ensured.outputs.target -join '|')){throw 'ensure changed existing displays'}
 $vendor=@($ensured.outputs|Where-Object vendorMonitor)
 if($Cycle) {
  if($vendor.Count -ne 1 -or -not $vendor[0].owned -or $vendor[0].width -ne 1920 -or $vendor[0].height -ne 1080){throw '1080p creation not confirmed'}
  $target=$vendor[0].target
  $small=Checked @{type='monitor.mode';id='mode-small';target=$target;width=1280;height=720}
  if(@($small.outputs|Where-Object {$_.target -eq $target -and $_.width -eq 1280 -and $_.height -eq 720}).Count -ne 1){throw '720p mode not confirmed'}
  [void](Checked @{type='monitor.mode';id='mode-restore';target=$target;width=1920;height=1080})
  $removed=Checked @{type='monitor.remove';id='remove';target=$target}
  if(@($removed.outputs|Where-Object {$_.target -eq $target}).Count -ne 0){throw 'removal not confirmed'}
  [void](Checked @{type='monitor.ensure';id='recreate'})
 }
 $denied=Request @{type='monitor.remove';id='foreign';target='not-owned'}
 $records.Add(@{request=@{type='monitor.remove';target='not-owned'};reply=$denied})
 if($denied.error -ne 'monitor_ownership_conflict'){throw 'foreign removal was not rejected'}
} catch {$failure=$_.Exception.ToString()}
finally {
 $socket.Abort();$socket.Dispose();$cancel.Cancel();$cancel.Dispose()
 try {$plugin.Stop()}catch{if(-not $failure){$failure=$_.Exception.ToString()}}
 # Cycle模式若中途失败，仍尝试恢复一个1080p屏幕；已有有效屏幕保持原样。
 if($Cycle){$restored=$service.EnsureVirtualMonitor(1920,1080);if($restored.Error){$failure='restore failed: '+$restored.Error}}
 $final=$service.GetVirtualMonitorState()
 $services.Dispose();$hub.Dispose()
 @{ok=($null -eq $failure);error=$failure;cycle=[bool]$Cycle;session=[Diagnostics.Process]::GetCurrentProcess().SessionId;initial=$initial;final=$final;records=$records}|ConvertTo-Json -Depth 12|Set-Content $report -Encoding UTF8
}
if($failure){throw $failure}
