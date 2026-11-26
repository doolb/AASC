param([Parameter(Mandatory=$true)][string]$ReportPath)
$ErrorActionPreference='Stop'
$socket=$null
$timeout=[Threading.CancellationTokenSource]::new(30000)
$report=[ordered]@{passed=$false;checkedUtc=[DateTime]::UtcNow.ToString('o');checks=@()}
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class AascFeedbackProbe {
 [StructLayout(LayoutKind.Sequential)] public struct Vibration {public ushort Left,Right;}
 [StructLayout(LayoutKind.Sequential)] public struct Pad {public ushort Buttons;public byte LT,RT;public short LX,LY,RX,RY;}
 [StructLayout(LayoutKind.Sequential)] public struct State {public uint Packet;public Pad Pad;}
 [DllImport("xinput1_4.dll",EntryPoint="XInputGetState")]public static extern uint Read(uint index,out State state);
 [DllImport("xinput1_4.dll",EntryPoint="XInputSetState")]public static extern uint Vibrate(uint index,ref Vibration value);
}
'@
function Send($value){$bytes=[Text.Encoding]::UTF8.GetBytes(($value|ConvertTo-Json -Compress));$socket.SendAsync([ArraySegment[byte]]::new($bytes),[Net.WebSockets.WebSocketMessageType]::Text,$true,$timeout.Token).GetAwaiter().GetResult()}
function Read {
$buffer=New-Object byte[] 65536
$result=$socket.ReceiveAsync([ArraySegment[byte]]::new($buffer),$timeout.Token).GetAwaiter().GetResult()
if($result.MessageType -ne [Net.WebSockets.WebSocketMessageType]::Text){throw 'Expected JSON feedback'}
return ([Text.Encoding]::UTF8.GetString($buffer,0,$result.Count)|ConvertFrom-Json)
}
try {
$homePath=Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer'
$credential=[IO.File]::ReadAllText((Join-Path $homePath 'admin-token.txt')).Trim()
$socket=[Net.WebSockets.ClientWebSocket]::new();$socket.ConnectAsync([Uri]'ws://127.0.0.1:38960/session',$timeout.Token).GetAwaiter().GetResult()
Send @{type='session.authenticate';token=$credential;protocol=2};$credential=$null
$ready=Read;if($ready.type -ne 'session.ready' -or -not $ready.rumble){throw 'Feedback capability unavailable'}
if((Read).type -ne 'config.current'){throw 'Config snapshot missing'}
Send @{type='input.send';kind='Gamepad';buttons=4096}
if((Read).type -ne 'input.accepted'){throw 'Gamepad was not accepted'}
$padIndex=$null
for($n=0;$n -lt 80 -and $null -eq $padIndex;$n++){
 for($index=0;$index -lt 4;$index++){$state=New-Object AascFeedbackProbe+State;if([AascFeedbackProbe]::Read($index,[ref]$state) -eq 0 -and $state.Pad.Buttons -eq 4096){$padIndex=$index;break}}
 if($null -eq $padIndex){Start-Sleep -Milliseconds 25}
}
if($null -eq $padIndex){throw 'Virtual gamepad missing'}
$motors=New-Object AascFeedbackProbe+Vibration;$motors.Left=32768;$motors.Right=16384
if([AascFeedbackProbe]::Vibrate($padIndex,[ref]$motors) -ne 0){throw 'XInput vibration failed'}
$reply=Read
if($reply.type -ne 'input.feedback'){throw ('Expected input.feedback, got '+$reply.type)}
$levels=@($reply.data.Split(',')|ForEach-Object{[double]::Parse($_,[Globalization.CultureInfo]::InvariantCulture)})
if([Math]::Abs($levels[0]-.5) -gt .03 -or [Math]::Abs($levels[1]-.25) -gt .03){throw 'Motor feedback amplitudes differ'}
$report.levels=$levels;$report.checks+='real-xinput-vibration-to-host-to-plugin'
$motors.Left=0;$motors.Right=0;[void][AascFeedbackProbe]::Vibrate($padIndex,[ref]$motors)
Send @{type='input.release'}
Send @{type='telemetry.start'}
$found=$false
for($n=0;$n -lt 8 -and -not $found;$n++){$reply=Read;if($reply.type -eq 'telemetry.sample'){$sample=$reply.data|ConvertFrom-Json;if($sample.memoryTotalBytes -le 0){throw 'No physical memory sample'};$report.telemetry=$sample;$found=$true}}
if(-not $found){throw 'No telemetry sample'}
$report.checks+='real-telemetry-worker';$report.passed=$true
}catch{$report.error=$_.Exception.ToString()}
finally {if($socket){$socket.Abort();$socket.Dispose()};$timeout.Dispose();$report|ConvertTo-Json -Depth 8|Set-Content -LiteralPath $ReportPath -Encoding UTF8}
if(-not $report.passed){throw $report.error}
