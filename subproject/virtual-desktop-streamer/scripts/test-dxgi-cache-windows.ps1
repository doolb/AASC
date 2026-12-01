param(
    [Parameter(Mandatory=$true)][string]$AssemblyPath,
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [switch]$ChangeDisplayModes
)
$ErrorActionPreference = 'Stop'
# 必须在交互桌面运行；临时方向和分辨率变更始终在 finally 恢复，不写注册表。
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class DxgiDisplayProbe {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window,int command);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern bool EnumDisplaySettingsEx(string device,int index,IntPtr mode,uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int ChangeDisplaySettingsEx(string device,IntPtr mode,IntPtr window,uint flags,IntPtr param);
    public static byte[] Read(string device,int index) {
        IntPtr memory=Marshal.AllocHGlobal(220);
        try { Marshal.Copy(new byte[220],0,memory,220); Marshal.WriteInt16(memory,68,220);
            if(!EnumDisplaySettingsEx(device,index,memory,0))return null;
            byte[] bytes=new byte[220];Marshal.Copy(memory,bytes,0,220);return bytes;
        } finally { Marshal.FreeHGlobal(memory); }
    }
    public static int Apply(string device,byte[] mode,uint flags) {
        IntPtr memory=Marshal.AllocHGlobal(220);
        try { Marshal.Copy(mode,0,memory,220);return ChangeDisplaySettingsEx(device,memory,IntPtr.Zero,flags,IntPtr.Zero); }
        finally {Marshal.FreeHGlobal(memory);}
    }
    public static byte[] Rotate180(byte[] original) {
        byte[] mode=(byte[])original.Clone();
        Array.Copy(BitConverter.GetBytes((BitConverter.ToUInt32(mode,84)+2)%4),0,mode,84,4);
        Array.Copy(BitConverter.GetBytes(BitConverter.ToUInt32(mode,72)|0x80u),0,mode,72,4);
        return mode;
    }
}
'@
[void][DxgiDisplayProbe]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$results = New-Object System.Collections.Generic.List[object]
$flags = [Reflection.BindingFlags]'Instance,Public,NonPublic'
$assembly = [Reflection.Assembly]::LoadFrom((Resolve-Path $AssemblyPath))
$type = $assembly.GetType('Aasc.Streamer.Plugin.RemoteGamepad.DirectScreenCapture', $true)
$capture = [Activator]::CreateInstance($type, $true)
$method = $type.GetMethod('Capture', $flags)
$cache = $type.GetField('dxgi', $flags).GetValue($capture)
$device = [System.Windows.Forms.Screen]::PrimaryScreen.DeviceName
$original = [DxgiDisplayProbe]::Read($device, -1)
$cursor = New-Object DxgiDisplayProbe+Point
[void][DxgiDisplayProbe]::GetCursorPos([ref]$cursor)
$foreground = [DxgiDisplayProbe]::GetForegroundWindow()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'AASC DXGI cache validation'
$form.Size = New-Object System.Drawing.Size(240,160)
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(30,30)
$form.BackColor = [System.Drawing.Color]::DarkRed
$form.TopMost = $true
$form.FormBorderStyle = 'None'
$form.WindowState = 'Maximized'
$label = New-Object System.Windows.Forms.Label
$label.Text = 'TOP LEFT - DXGI'
$label.BackColor = [System.Drawing.Color]::Yellow
$label.ForeColor = [System.Drawing.Color]::Black
$label.Location = New-Object System.Drawing.Point(40,40)
$label.Size = New-Object System.Drawing.Size(220,80)
$form.Controls.Add($label)
$changed = $false
$failure = $null

function Read-Snapshot([string]$Name, [string]$Mode = 'dxgi') {
    [System.Windows.Forms.Application]::DoEvents()
    $previous = $cache.GetType().GetField('latest', $flags).GetValue($cache)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $frame = $method.Invoke($capture, @($Mode, [int]85))
    $watch.Stop()
    $latest = $cache.GetType().GetField('latest', $flags).GetValue($cache)
    $source = $cache.GetType().GetField('source', $flags).GetValue($cache)
    $pointerOnly = $false
    if ($source) { $pointerOnly = $source.GetType().GetProperty('LastFramePointerOnly', $flags).GetValue($source, $null) }
    $stream = New-Object IO.MemoryStream(,$frame.Data)
    try {
        $decoded = [System.Drawing.Image]::FromStream($stream)
        try {
            if ($decoded.Width -ne $frame.Width -or $decoded.Height -ne $frame.Height) { throw 'JPEG dimensions mismatch' }
            $currentMode = [DxgiDisplayProbe]::Read($device,-1)
            $physicalWidth = [BitConverter]::ToInt32($currentMode,172)
            $physicalHeight = [BitConverter]::ToInt32($currentMode,176)
            if ($frame.Width -ne $physicalWidth -or $frame.Height -ne $physicalHeight) { throw ('Current screen dimensions mismatch: {0}x{1} vs {2}x{3}' -f $frame.Width,$frame.Height,$physicalWidth,$physicalHeight) }
        } finally { $decoded.Dispose() }
    } finally { $stream.Dispose() }
    [IO.File]::WriteAllBytes((Join-Path $OutputDirectory ($Name + '.jpg')), $frame.Data)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash($frame.Data)).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
    $sessionId = 0
    if ($source) { $sessionId = [System.Runtime.CompilerServices.RuntimeHelpers]::GetHashCode($source) }
    $entry = [pscustomobject]@{name=$Name;capture=$frame.Capture;width=$frame.Width;height=$frame.Height;ms=$watch.Elapsed.TotalMilliseconds;cacheReused=[object]::ReferenceEquals($previous,$latest);pointerOnly=$pointerOnly;sessionId=$sessionId;sha256=$hash}
    $results.Add($entry)
    return $entry
}

try {
    # 冷启动允许按真实情况得到 DXGI 或 GDI；接下来窗口更新保证有可验证的桌面内容。
    [void](Read-Snapshot 'cold-auto' 'auto')
    [void][DxgiDisplayProbe]::ShowWindow($foreground,6)
    $form.Show(); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 300
    [void](Read-Snapshot 'seed')
    for ($index=0; $index -lt 10; $index++) {
        Start-Sleep -Milliseconds 80
        [void](Read-Snapshot ('static-' + $index))
    }
    if (-not ($results | Where-Object { $_.name -like 'static-*' -and $_.cacheReused })) { throw 'No static cache reuse observed' }
    $before = Read-Snapshot 'before-content'
    $form.BackColor = [System.Drawing.Color]::DarkBlue
    $form.Refresh(); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 200
    $after = Read-Snapshot 'after-content'
    if ($before.sha256 -eq $after.sha256 -or $after.cacheReused) { throw 'Desktop update did not replace cache' }
    for ($index=0; $index -lt 8; $index++) {
        [void][DxgiDisplayProbe]::SetCursorPos(350 + $index * 7, 230)
        Start-Sleep -Milliseconds 100
        [void](Read-Snapshot ('mouse-' + $index))
    }
    if ($ChangeDisplayModes) {
        $rotated = [DxgiDisplayProbe]::Rotate180($original)
        $test = [DxgiDisplayProbe]::Apply($device,$rotated,2)
        if ($test -ne 0) { throw ('Rotation test rejected: ' + $test) }
        $changed = $true
        $rc = [DxgiDisplayProbe]::Apply($device,$rotated,4)
        if ($rc -ne 0) { throw ('Rotation apply failed: ' + $rc) }
        Start-Sleep -Milliseconds 700
        [void](Read-Snapshot 'rotated-cold' 'auto')
        $form.BackColor = [System.Drawing.Color]::DarkGreen
        $form.Refresh(); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 200
        [void](Read-Snapshot 'rotated')
        [void](Read-Snapshot 'rotated-gdi' 'gdi')
        if ([DxgiDisplayProbe]::Apply($device,$original,0) -ne 0) { throw 'Rotation restore failed' }
        Start-Sleep -Milliseconds 500
        [void](Read-Snapshot 'rotation-restored-cold' 'auto')
        $form.BackColor = [System.Drawing.Color]::Purple
        $form.Refresh(); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 200
        [void](Read-Snapshot 'rotation-restored')
        $alternate = $null
        for ($index=0; $index -lt 1024; $index++) {
            $candidate = [DxgiDisplayProbe]::Read($device,$index)
            if (-not $candidate) { break }
            if ([BitConverter]::ToInt32($candidate,172) -eq [BitConverter]::ToInt32($original,172) -and [BitConverter]::ToInt32($candidate,176) -eq [BitConverter]::ToInt32($original,176)) { continue }
            if ([DxgiDisplayProbe]::Apply($device,$candidate,2) -eq 0) { $alternate=$candidate; break }
        }
        if ($alternate) {
            if ([DxgiDisplayProbe]::Apply($device,$alternate,4) -ne 0) { throw 'Resolution apply failed' }
            Start-Sleep -Milliseconds 700
            [void](Read-Snapshot 'resized-cold' 'auto')
            $form.BackColor = [System.Drawing.Color]::DarkRed
            $form.Refresh(); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 200
            [void](Read-Snapshot 'resized')
            [void](Read-Snapshot 'resized-gdi' 'gdi')
        } else { $results.Add([pscustomobject]@{name='resolution-switch';skipped='No supported alternate resolution'}) }
    }
} catch { $failure = $_.Exception.ToString() }
finally {
    if ($changed) {
        $rc = [DxgiDisplayProbe]::Apply($device,$original,0)
        $results.Add([pscustomobject]@{name='restore-display';result=$rc})
        if ($rc -ne 0) { $failure = 'Failed to restore display: ' + $rc }
    }
    [void][DxgiDisplayProbe]::SetCursorPos($cursor.X,$cursor.Y)
    $form.Close(); $form.Dispose()
    [void][DxgiDisplayProbe]::ShowWindow($foreground,9)
    [void][DxgiDisplayProbe]::SetForegroundWindow($foreground)
    try { Start-Sleep -Milliseconds 500; [void](Read-Snapshot 'final-restored') } catch { $failure = $_.Exception.ToString() }
    ([IDisposable]$capture).Dispose()
    [pscustomobject]@{success=($null -eq $failure);error=$failure;device=$device;results=$results} | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 (Join-Path $OutputDirectory 'report.json')
}
if ($failure) { throw $failure }
