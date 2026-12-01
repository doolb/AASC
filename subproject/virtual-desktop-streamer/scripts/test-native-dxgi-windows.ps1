param([Parameter(Mandatory=$true)][string]$ProbeDirectory,[Parameter(Mandatory=$true)][string]$OutputDirectory,[switch]$ChangeDisplayModes,[switch]$Resize)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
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

Add-Type @'
using System.Runtime.InteropServices;
public static class DisplayAwake {
 [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);
 [DllImport("user32.dll")] public static extern System.IntPtr SendMessage(System.IntPtr h,uint m,System.IntPtr w,System.IntPtr l);
}
'@
[void][DisplayAwake]::SetThreadExecutionState([uint32]2147483651)
[void][DisplayAwake]::SendMessage([IntPtr]0xffff,0x112,[IntPtr]0xf170,[IntPtr](-1))
[void][DxgiDisplayProbe]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $OutputDirectory|Out-Null
$device=[Windows.Forms.Screen]::PrimaryScreen.DeviceName
$original=[DxgiDisplayProbe]::Read($device,-1)
$cursor=New-Object DxgiDisplayProbe+Point
[void][DxgiDisplayProbe]::GetCursorPos([ref]$cursor)
$form=New-Object Windows.Forms.Form
$form.Text='AASC GPU capture test';$form.Width=300;$form.Height=160;$form.TopMost=$true
$child=$null;$changed=$false;$failure=$null
try {
 $form.Show();$form.Refresh();[Windows.Forms.Application]::DoEvents()
 $w=[BitConverter]::ToInt32($original,172);$h=[BitConverter]::ToInt32($original,176)
 $arguments='"'+(Join-Path $ProbeDirectory 'shaders')+'" '+$w+' '+$h+' - 1000'
 $child=Start-Process (Join-Path $ProbeDirectory 'NativeEncoderProbe.exe') -ArgumentList $arguments -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $OutputDirectory 'capture.json') -RedirectStandardError (Join-Path $OutputDirectory 'capture.log')
 $null=$child.Handle
 $start=[DateTime]::UtcNow;$stage=0
 while(-not $child.HasExited -and ([DateTime]::UtcNow-$start).TotalSeconds -lt 60) {
  $seconds=([DateTime]::UtcNow-$start).TotalSeconds
  # 先保留静态画面，再只移动鼠标；显示模式测试单独触发会话重建。
  if($seconds -gt 1){[void][DxgiDisplayProbe]::SetCursorPos(350+([int]($seconds*10)%40),230)}
  if($ChangeDisplayModes -and $seconds -gt 2 -and $stage -eq 0){
   $rotated=[DxgiDisplayProbe]::Rotate180($original)
   if($Resize){
    $rotated=$null
    for($index=0;$index -lt 1024;$index++){
     $candidate=[DxgiDisplayProbe]::Read($device,$index)
     if(-not $candidate){break}
     $cw=[BitConverter]::ToInt32($candidate,172);$ch=[BitConverter]::ToInt32($candidate,176)
     if(($cw -ne $w -or $ch -ne $h) -and $cw*$ch -le 4194304 -and [DxgiDisplayProbe]::Apply($device,$candidate,2) -eq 0){$rotated=$candidate;break}
    }
    if(-not $rotated){throw 'no alternate resolution'}
   }
   if([DxgiDisplayProbe]::Apply($device,$rotated,2) -ne 0){throw 'rotation unsupported'}
   $changed=$true
   if([DxgiDisplayProbe]::Apply($device,$rotated,4) -ne 0){throw 'rotation failed'}
   $stage=1
  }
  if($ChangeDisplayModes -and $seconds -gt 4 -and $stage -eq 1){
   if([DxgiDisplayProbe]::Apply($device,$original,0) -ne 0){throw 'restore failed'}
   $stage=2
  }
  [Windows.Forms.Application]::DoEvents();Start-Sleep -Milliseconds 50
 }
 if(-not $child.HasExited){$child.Kill();throw 'capture timeout'}
 $child.WaitForExit()
 if($child.ExitCode -ne 0){throw ('capture process failed: '+$child.ExitCode)}
 $result=[IO.File]::ReadAllText((Join-Path $OutputDirectory 'capture.json'))|ConvertFrom-Json
 if(-not $result.ok -or $result.cached -lt 1 -or $result.pointerEvents -lt 1){throw 'missing cache/pointer coverage'}
 if($ChangeDisplayModes -and ($stage -ne 2 -or $result.rebuilds -lt 2)){throw 'missing mode rebuild coverage'}
} catch {$failure=$_.Exception.ToString()}
finally {
 if($child -and -not $child.HasExited){$child.Kill()}
 if($changed -and [DxgiDisplayProbe]::Apply($device,$original,0) -ne 0){$failure='display restore failed'}
 [void][DxgiDisplayProbe]::SetCursorPos($cursor.X,$cursor.Y)
 $form.Close();$form.Dispose()
 [void][DisplayAwake]::SetThreadExecutionState([uint32]2147483648)
}
@{ok=($null -eq $failure);error=$failure;changedModes=$changed}|ConvertTo-Json|Set-Content (Join-Path $OutputDirectory 'result.json') -Encoding UTF8
if($failure){throw $failure}
