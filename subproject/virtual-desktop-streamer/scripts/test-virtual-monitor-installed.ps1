param(
    [Parameter(Mandatory=$true)][string]$PluginHome,
    [Parameter(Mandatory=$true)][string]$ReportPath
)
$ErrorActionPreference='Stop'
$remote=[IO.File]::ReadAllText((Join-Path $PluginHome 'data/remote-gamepad/remote-gamepad.json'))|ConvertFrom-Json
$credential=[IO.File]::ReadAllText((Join-Path $PluginHome 'admin-token.txt')).Trim()
$socket=[Net.WebSockets.ClientWebSocket]::new()
$cancel=[Threading.CancellationTokenSource]::new(45000)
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
 $watch=[Diagnostics.Stopwatch]::StartNew()
 $reply=Request $value
 $records.Add(@{request=$value;reply=$reply;elapsedMs=$watch.Elapsed.TotalMilliseconds})
 if($reply.error){throw $reply.error}
 return ($reply.data|ConvertFrom-Json)
}
try {
 $null=$socket.ConnectAsync([Uri]('ws://127.0.0.1:'+$remote.port+'/session'),$cancel.Token).GetAwaiter().GetResult()
 [void](Request @{type='session.authenticate';protocol=2;token=$credential})
 $credential=$null
 $initial=Checked @{type='monitor.status';id='status'}
 $config=Checked @{type='config.set';scope='display.virtual';id='config';monitorMode='auto';width=1920;height=1080}
 if($config.mode -ne 'auto' -or $config.width -ne 1920 -or $config.height -ne 1080){throw 'authoritative config mismatch'}
 $ensured=Checked @{type='monitor.ensure';id='ensure'}
 if(@($initial.outputs|Where-Object valid).Count -gt 0 -and ($initial.outputs.target -join '|') -ne ($ensured.outputs.target -join '|')){throw 'existing screen topology changed'}
 if(@($ensured.outputs|Where-Object valid).Count -lt 1){throw 'no valid screen'}
 $denied=Request @{type='monitor.remove';id='foreign';target='not-owned'}
 $records.Add(@{request=@{type='monitor.remove';target='not-owned'};reply=$denied})
 if($denied.error -ne 'monitor_ownership_conflict'){throw 'ownership guard failed'}
 $final=Checked @{type='monitor.status';id='final'}
} catch {$failure=$_.Exception.ToString()}
finally {
 $credential=$null;$socket.Abort();$socket.Dispose();$cancel.Cancel();$cancel.Dispose()
 $parent=[IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($ReportPath));New-Item -ItemType Directory -Force $parent|Out-Null
 @{ok=($null -eq $failure);error=$failure;machine=[Environment]::MachineName;initial=$initial;final=$final;records=$records}|ConvertTo-Json -Depth 12|Set-Content $ReportPath -Encoding UTF8
}
if($failure){throw $failure}
