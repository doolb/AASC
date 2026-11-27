param(
    [string]$PluginHome = (Join-Path $env:LOCALAPPDATA 'AASC\VirtualDesktopStreamer'),
    [int]$Port = 38960,
    [switch]$AudioOnly,
    [ValidateSet('All','Keyboard','Mouse','Gamepad')][string]$Feature = 'All',
    [Parameter(Mandatory = $true)][string]$ReportPath
)
$ErrorActionPreference = 'Stop'
$socket = $null
$player = $null
$token = $null
$deadline = [Threading.CancellationTokenSource]::new(60000)
$report = [ordered]@{ passed = $false; phase = 'initializing'; checks = @() }
$startedAt = Get-Date

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AascMediaProbe {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] public struct Pad { public ushort Buttons; public byte LeftTrigger,RightTrigger; public short LX,LY,RX,RY; }
    [StructLayout(LayoutKind.Sequential)] public struct State { public uint Packet; public Pad Gamepad; }
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int code);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int code);
    [DllImport("xinput1_4.dll",EntryPoint="XInputGetState")] public static extern uint GetPad(uint index,out State state);
}
'@
$originalCursor = New-Object AascMediaProbe+Point
[void][AascMediaProbe]::GetCursorPos([ref]$originalCursor)

function Send-Message($Value) {
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Compress))
    $segment = [ArraySegment[byte]]::new($bytes)
    $socket.SendAsync($segment, [Net.WebSockets.WebSocketMessageType]::Text, $true, $deadline.Token).GetAwaiter().GetResult()
}
function Read-Frame {
    $bytes = New-Object byte[] 65536
    $stream = [IO.MemoryStream]::new()
    try {
        do {
            $result = $socket.ReceiveAsync([ArraySegment[byte]]::new($bytes), $deadline.Token).GetAwaiter().GetResult()
            if ($result.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close) { throw 'Plugin closed connection' }
            $stream.Write($bytes, 0, $result.Count)
        } while (-not $result.EndOfMessage)
        $payload = $stream.ToArray()
        if ($result.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Text) { return [pscustomobject]@{ type = 'json'; value = ([Text.Encoding]::UTF8.GetString($payload) | ConvertFrom-Json) } }
        return [pscustomobject]@{ type = 'binary'; bytes = $payload }
    } finally { $stream.Dispose() }
}
function Expect-Reply([string]$Type) {
    $frame = Read-Frame
    if ($frame.type -ne 'json' -or $frame.value.type -ne $Type) { throw ('Expected ' + $Type + ', received ' + ($frame.value | ConvertTo-Json -Compress)) }
    return $frame.value
}
function Connect-Plugin([string]$Credential,[switch]$UntrustedOrigin) {
    $script:socket = [Net.WebSockets.ClientWebSocket]::new()
    if ($UntrustedOrigin) { $socket.Options.SetRequestHeader('Origin','http://outside.example') }
    $socket.ConnectAsync([Uri]('ws://127.0.0.1:' + $Port + '/session'), $deadline.Token).GetAwaiter().GetResult()
    Send-Message @{ type = 'session.authenticate'; token = $Credential }
}
function Input-Command($Command) {
    $Command.type = 'input.send'
    Send-Message $Command
    $null = Expect-Reply 'input.accepted'
}
function Wait-Key([int]$Code,[bool]$Down) {
    for ($attempt = 0; $attempt -lt 160; $attempt++) {
        if (([AascMediaProbe]::GetAsyncKeyState($Code) -lt 0) -eq $Down) { return }
        Start-Sleep -Milliseconds 25
    }
    throw ('Key state did not match for VK ' + $Code)
}
try {
    $token = [IO.File]::ReadAllText((Join-Path $PluginHome 'admin-token.txt'))
    $report.phase = 'authentication'
    if (-not $AudioOnly) {
    Connect-Plugin ('x' * 64) -UntrustedOrigin
    $errorReply = Expect-Reply 'session.error'
    if ($errorReply.error -ne 'unauthorized') { throw 'Wrong token was not rejected' }
    $socket.Abort(); $socket.Dispose(); $socket = $null
    $report.checks += 'wrong-token-rejected'
    }
    Connect-Plugin $token
    $ready = Expect-Reply 'session.ready'
    $report.capabilities = $ready
    if (-not $ready.audio -or -not $ready.input -or -not $ready.gamepad) { throw 'Host capabilities unavailable' }
    $report.checks += 'authenticated-host-session'
    if (-not $AudioOnly) {
    if ($Feature -in @('All','Keyboard')) {
    $report.phase = 'keyboard'
    Input-Command @{ kind = 'KeyDown'; code = 124 }
    Wait-Key 124 $true
    Input-Command @{ kind = 'KeyUp'; code = 124 }
    Wait-Key 124 $false
    $report.checks += 'actual-keyboard-down-up'
    }
    if ($Feature -in @('All','Mouse')) {
    $report.phase = 'mouse'
    Input-Command @{ kind = 'MouseMove'; x = 0.5; y = 0.5 }
    Start-Sleep -Milliseconds 200
    $cursor = New-Object AascMediaProbe+Point
    [void][AascMediaProbe]::GetCursorPos([ref]$cursor)
    $centerX = [AascMediaProbe]::GetSystemMetrics(0) / 2
    $centerY = [AascMediaProbe]::GetSystemMetrics(1) / 2
    $report.cursor = @{ x = $cursor.X; y = $cursor.Y; expectedX = $centerX; expectedY = $centerY }
    if ([Math]::Abs($cursor.X - $centerX) -gt 8 -or [Math]::Abs($cursor.Y - $centerY) -gt 8) { throw 'Host absolute mouse position does not match' }
    Input-Command @{ kind = 'MouseDown'; code = 1 }
    Wait-Key 1 $true
    Input-Command @{ kind = 'MouseUp'; code = 1 }
    Wait-Key 1 $false
    Input-Command @{kind='MouseRelative';x=12;y=-8}
    Start-Sleep -Milliseconds 120
    $relative=New-Object AascMediaProbe+Point;[void][AascMediaProbe]::GetCursorPos([ref]$relative)
    if($relative.X -le $cursor.X -or $relative.Y -ge $cursor.Y){throw 'Relative mouse did not move in requested direction'}
    Start-Sleep -Milliseconds 180
    $settled=New-Object AascMediaProbe+Point;[void][AascMediaProbe]::GetCursorPos([ref]$settled)
    if($settled.X -ne $relative.X -or $settled.Y -ne $relative.Y){throw 'Relative mouse repeated after one command'}
    Input-Command @{kind='MouseMove';x=.5;y=.5;virtualDesktop=$true}
    Start-Sleep -Milliseconds 120
    $virtual=New-Object AascMediaProbe+Point;[void][AascMediaProbe]::GetCursorPos([ref]$virtual)
    $vx=[AascMediaProbe]::GetSystemMetrics(76)+[AascMediaProbe]::GetSystemMetrics(78)/2
    $vy=[AascMediaProbe]::GetSystemMetrics(77)+[AascMediaProbe]::GetSystemMetrics(79)/2
    if([Math]::Abs($virtual.X-$vx) -gt 8 -or [Math]::Abs($virtual.Y-$vy) -gt 8){throw 'Virtual desktop coordinates differ'}
    Input-Command @{kind='MouseDown';code=4};Wait-Key 5 $true
    Input-Command @{kind='MouseUp';code=4};Wait-Key 5 $false
    $report.checks += 'actual-mouse-position-buttons-relative-virtual-desktop-side-button'
    }
    if ($Feature -in @('All','Gamepad')) {
    $report.phase = 'gamepad'
    Input-Command @{ kind = 'Gamepad'; buttons = 4096; leftTrigger = 33; rightTrigger = 66; leftX = 12345; leftY = -12345; rightX = 2345; rightY = -2345 }
    $padIndex = $null
    for ($attempt = 0; $attempt -lt 80 -and $null -eq $padIndex; $attempt++) {
        for ($index = 0; $index -lt 4; $index++) {
            $state = New-Object AascMediaProbe+State
            if ([AascMediaProbe]::GetPad($index,[ref]$state) -eq 0 -and ($state.Gamepad.Buttons -band 4096) -and $state.Gamepad.LX -eq 12345) { $padIndex = $index; break }
        }
        if ($null -eq $padIndex) { Start-Sleep -Milliseconds 25 }
    }
    if ($null -eq $padIndex) { throw 'Host virtual gamepad did not reach XInput' }
    $report.gamepadIndex = $padIndex
    $actualPad = $state.Gamepad
    $report.gamepad = @{ buttons=$actualPad.Buttons; leftTrigger=$actualPad.LeftTrigger; rightTrigger=$actualPad.RightTrigger; leftX=$actualPad.LX; leftY=$actualPad.LY; rightX=$actualPad.RX; rightY=$actualPad.RY }
    if ($actualPad.Buttons -ne 4096 -or $actualPad.LeftTrigger -ne 33 -or $actualPad.RightTrigger -ne 66 -or $actualPad.LY -ne -12345 -or $actualPad.RX -ne 2345 -or $actualPad.RY -ne -2345) { throw 'XInput gamepad fields do not match' }
    Input-Command @{ kind = 'Gamepad'; buttons = 0 }
    $report.checks += 'actual-xinput-gamepad'
    }
    if ($Feature -in @('All','Keyboard')) {
    $report.phase = 'disconnect-release'
    Input-Command @{ kind = 'KeyDown'; code = 125 }
    Wait-Key 125 $true
    $socket.Abort(); $socket.Dispose(); $socket = $null
    Wait-Key 125 $false
    $report.checks += 'disconnect-releases-keyboard'
    } else { $socket.Abort(); $socket.Dispose(); $socket = $null }
    }
    if ($AudioOnly -or $Feature -eq 'All') {
    if ($null -eq $socket) { Connect-Plugin $token; $null = Expect-Reply 'session.ready' }
    $report.phase = 'audio'
    Send-Message @{ type = 'audio.start' }
    $format = Expect-Reply 'audio.ready'
    $report.audioFormat = $format
    if ($format.sampleRate -ne 48000 -or $format.channels -ne 2 -or $format.bitsPerSample -ne 16) { throw 'Unexpected audio format' }
    # 生成短促的低幅度测试音，检验实际系统回环 PCM；WAV 仅在内存中构造。
    $wave = [IO.MemoryStream]::new()
    $writer = [IO.BinaryWriter]::new($wave)
    $sampleCount = 48000
    $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF')); $writer.Write([int](36 + $sampleCount * 4)); $writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt ')); $writer.Write([int]16)
    $writer.Write([int16]1); $writer.Write([int16]2); $writer.Write([int]48000); $writer.Write([int]192000); $writer.Write([int16]4); $writer.Write([int16]16)
    $writer.Write([Text.Encoding]::ASCII.GetBytes('data')); $writer.Write([int]($sampleCount * 4))
    for ($sample = 0; $sample -lt $sampleCount; $sample++) { $value = [int16](4000 * [Math]::Sin(2 * [Math]::PI * 440 * $sample / 48000)); $writer.Write($value); $writer.Write($value) }
    $writer.Flush(); $wave.Position = 0
    $player = [Media.SoundPlayer]::new($wave); $player.Play()
    $received = 0; $peak = 0
    $audioDeadline = (Get-Date).AddSeconds(6)
    while ((Get-Date) -lt $audioDeadline -and ($received -lt 48000 -or $peak -lt 20)) {
        $frame = Read-Frame
        if ($frame.type -ne 'binary') { throw ('Audio stream failed: ' + ($frame.value | ConvertTo-Json -Compress)) }
        if ($frame.bytes.Length % 4 -ne 0) { throw 'PCM frame alignment is invalid' }
        $received += $frame.bytes.Length
        for ($offset = 0; $offset -lt $frame.bytes.Length; $offset += 2) { $level = [Math]::Abs([int][BitConverter]::ToInt16($frame.bytes,$offset)); if ($level -gt $peak) { $peak = $level } }
    }
    $report.audio = @{ bytes = $received; peak = $peak }
    if ($received -lt 48000 -or $peak -lt 20) { throw 'No audible host PCM received' }
    $report.checks += 'actual-system-loopback-pcm'
    }
    $report.passed = $true
    $report.phase = 'verified'
} catch {
    $report.error = $_.Exception.ToString()
    if ($report.phase -in @('keyboard','mouse','gamepad')) {
        try {
            $mapped = [IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting('VirtualDesktop.InputInjection')
            $accessor = $mapped.CreateViewAccessor()
            try {
                $snapshot = New-Object byte[] ([Math]::Min(128,$accessor.Capacity))
                [void]$accessor.ReadArray(0,$snapshot,0,$snapshot.Length)
                $report.sharedSnapshot = [BitConverter]::ToString($snapshot)
                $report.processes = @(Get-Process | Where-Object { $_.ProcessName -like 'VirtualDesktop*' } | Select-Object Id,ProcessName,SessionId,Path)
                $runtimeServer = Get-Process -Name 'VirtualDesktop.Server' -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($runtimeServer -and $runtimeServer.Path) { Copy-Item -LiteralPath $runtimeServer.Path -Destination (Join-Path (Split-Path $ReportPath -Parent) 'runtime-server-input-probe.exe') -Force }
            } finally { $accessor.Dispose(); $mapped.Dispose() }
        } catch { $report.snapshotError = $_.Exception.Message }
    }
    $hostError = Join-Path $PluginHome 'data\remote-gamepad\last-host-error.log'
    if ((Test-Path -LiteralPath $hostError) -and (Get-Item -LiteralPath $hostError).LastWriteTime -ge $startedAt) { $report.hostError = [IO.File]::ReadAllText($hostError) }
} finally {
    if ($player) { $player.Stop(); $player.Dispose() }
    if ($socket) { $socket.Abort(); $socket.Dispose() }
    [void][AascMediaProbe]::SetCursorPos($originalCursor.X,$originalCursor.Y)
    $deadline.Dispose()
    $token = $null
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
}
if (-not $report.passed) { throw ('Media regression failed in phase: ' + $report.phase) }
