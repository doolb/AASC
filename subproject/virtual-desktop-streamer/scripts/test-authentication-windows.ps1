param([Parameter(Mandatory=$true)][string]$ReportPath,[switch]$RestartStreamer)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'host-endpoint.ps1')
$homePath=Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer'
$tokenPath=Join-Path $homePath 'admin-token.txt'
$original=[IO.File]::ReadAllText($tokenPath)
$config=[IO.File]::ReadAllText((Join-Path $homePath 'host.json'))|ConvertFrom-Json
$media=[IO.File]::ReadAllText((Join-Path $homePath 'data\remote-gamepad\remote-gamepad.json'))|ConvertFrom-Json
$report=[ordered]@{passed=$false;checks=@();restored=$false;restart=$false}
function Receive-Json($socket,$cancel){
 $buffer=New-Object byte[] 4096;$stream=[IO.MemoryStream]::new()
 try{
  do{$part=$socket.ReceiveAsync([ArraySegment[byte]]::new($buffer),$cancel.Token).GetAwaiter().GetResult();if($part.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close){throw 'Unexpected WS close'};$stream.Write($buffer,0,$part.Count)}while(-not $part.EndOfMessage)
  return ([Text.Encoding]::UTF8.GetString($stream.ToArray())|ConvertFrom-Json)
 }finally{$stream.Dispose()}
}
function Send-Json($socket,$cancel,$value){
 $bytes=[Text.Encoding]::UTF8.GetBytes(($value|ConvertTo-Json -Depth 5 -Compress))
 try{[void]$socket.SendAsync([ArraySegment[byte]]::new($bytes),[Net.WebSockets.WebSocketMessageType]::Text,$true,$cancel.Token).GetAwaiter().GetResult()}finally{[Array]::Clear($bytes,0,$bytes.Length)}
}
function Set-Token([string]$value){
 $cancel=[Threading.CancellationTokenSource]::new(15000);$socket=[Net.WebSockets.ClientWebSocket]::new()
 try{
  [void]$socket.ConnectAsync([Uri]('ws://127.0.0.1:'+$media.port+'/session'),$cancel.Token).GetAwaiter().GetResult()
  Send-Json $socket $cancel @{type='session.authenticate';protocol=2;token=''}
  do{$ready=Receive-Json $socket $cancel;if($ready.type -eq 'session.error'){throw 'Local authentication failed'}}while($ready.type -ne 'session.ready')
  if(-not $ready.authentication.supported){throw 'Host settings bridge is unavailable'}
  $requestId=[Guid]::NewGuid().ToString('N')
  Send-Json $socket $cancel @{type='config.set';scope='host.auth';id=$requestId;token=$value}
  do{$reply=Receive-Json $socket $cancel;if($reply.type -eq 'session.error'){throw 'Host rejected settings'}}while($reply.type -ne 'config.current' -or $reply.scope -ne 'host.auth' -or $reply.id -ne $requestId)
  $state=$reply.data|ConvertFrom-Json
  if(-not $state.configured -or $reply.PSObject.Properties.Name -contains 'token' -or $state.PSObject.Properties.Name -contains 'token'){throw 'Unexpected settings response'}
  return $state.revision
 }finally{$socket.Abort();$socket.Dispose();$cancel.Dispose()}
}
function Check-Authentication([string]$value){
 $client=[Net.WebClient]::new();$client.Encoding=[Text.Encoding]::UTF8
 try{
  # 即便测试运行在本机，也用外部 Origin 强制验证令牌，避免误通过免令牌路径。
  $client.Headers['Origin']='http://authentication-test.invalid'
  $client.Headers['Authorization']='AascToken '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))
  $null=$client.DownloadString((Get-HostEndpoint $config)+'plugins')
  $client.Headers['Authorization']='AascToken '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value+'wrong'))
  $rejected=$false
  try{$null=$client.DownloadString((Get-HostEndpoint $config)+'plugins')}catch [Net.WebException]{$rejected=$_.Exception.Response.StatusCode -eq [Net.HttpStatusCode]::Unauthorized}
  if(-not $rejected){throw 'Incorrect token was accepted'}
  $client.Headers.Clear()
  $current=$client.UploadString(('http://127.0.0.1:'+([Uri](Get-HostEndpoint $config)).Port+'/local-token'),'POST','')|ConvertFrom-Json
  if($current.token -cne $value -or [IO.File]::ReadAllText($tokenPath) -cne $value){throw 'Persisted or locally displayed token differs'}
 }finally{$client.Dispose()}
}
try{
 foreach($value in @('x',('q'*5000),'  中文 Token  ')){
  $revision=Set-Token $value;Check-Authentication $value
  $report.checks+=@{characters=$value.Length;revision=$revision;authenticated=$true;localRead=$true}
 }
 if($RestartStreamer){
  $exe='C:\Program Files\Virtual Desktop Streamer\VirtualDesktop.Streamer.exe'
  $processes=@(Get-Process -Name 'VirtualDesktop.Streamer' -ErrorAction Stop)
  foreach($process in $processes){if($process.Path -ne $exe){throw 'Unexpected Streamer path'}}
  foreach($process in $processes){[void]$process.CloseMainWindow();if(-not $process.WaitForExit(5000)){Stop-Process -Id $process.Id -Force;[void]$process.WaitForExit(5000)}}
  $app=Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe -Parent) -PassThru
  for($attempt=0;$attempt -lt 30;$attempt++){
   Start-Sleep -Seconds 1;$app.Refresh();if($app.HasExited){throw 'Streamer exited after restart'}
   try{Check-Authentication $value;break}catch{if($attempt -eq 29){throw}}
  }
  $report.restart=$true
 }
 $report.passed=$true
}catch{$report.error=$_.Exception.GetType().Name}
finally{
 try{$null=Set-Token $original;Check-Authentication $original;$report.restored=$true}catch{$report.passed=$false;$report.restoreError=$_.Exception.GetType().Name}
 $original=$value=$null
 $report.checkedUtc=[DateTime]::UtcNow.ToString('o');$report|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $ReportPath -Encoding UTF8
}
if(-not $report.passed){throw 'Authentication regression failed; see private-value-free report'}
