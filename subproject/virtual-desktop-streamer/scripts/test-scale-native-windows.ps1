param([Parameter(Mandatory=$true)][string]$ProbeDirectory,[Parameter(Mandatory=$true)][string]$ReportDirectory)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type @'
using System.Runtime.InteropServices;
public static class ScaleTestDesktop {
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern void DisableProcessWindowsGhosting();
}
'@
[void][ScaleTestDesktop]::SetProcessDPIAware();[ScaleTestDesktop]::DisableProcessWindowsGhosting()
New-Item -ItemType Directory -Force $ReportDirectory | Out-Null
$screen=[Windows.Forms.Screen]::PrimaryScreen;$before=$screen.Bounds
$report=@{passed=$false;sourceWidth=$before.Width;sourceHeight=$before.Height;qp=26;mediaFiles=0;results=@()}
$form=New-Object Windows.Forms.Form;$bitmap=$null;$graphics=$null;$font=$null
try {
 $raw=& "$ProbeDirectory/Dx12ComputeProbe.exe" --compile-shaders "$ProbeDirectory/shaders"
 if($LASTEXITCODE -ne 0){throw ($raw -join "`n")}
 $raw=& "$ProbeDirectory/ScaleCheck.exe" "$ProbeDirectory/shaders"
 if($LASTEXITCODE -ne 0){throw ($raw -join "`n")}
 $report.pixelChecks=($raw -join "`n")|ConvertFrom-Json
 # 固定桌面测试图使每档采集内容一致；图片仅驻留内存，不修改显示模式或写媒体文件。
 $bitmap=New-Object Drawing.Bitmap($before.Width,$before.Height);$graphics=[Drawing.Graphics]::FromImage($bitmap)
 $graphics.Clear([Drawing.Color]::FromArgb(25,35,55));$font=New-Object Drawing.Font('Consolas',18)
 for($y=0;$y -lt $before.Height;$y+=60){
  for($x=0;$x -lt $before.Width;$x+=240){
   $brush=New-Object Drawing.SolidBrush([Drawing.Color]::FromArgb(($x*7+$y)%256,($x+$y*3)%256,($x*3+$y*5)%256))
   try{$graphics.FillRectangle($brush,$x,$y,238,58)}finally{$brush.Dispose()}
   $graphics.DrawString("AASC $x,$y",$font,[Drawing.Brushes]::White,$x+3,$y+12)
  }
 }
 $form.FormBorderStyle='None';$form.StartPosition='Manual';$form.Bounds=$before;$form.TopMost=$true;$form.BackgroundImage=$bitmap
 $form.Show();$form.Refresh();[Windows.Forms.Application]::DoEvents()
 foreach($entry in @(@('source',0,0),@('1080p',1920,1080),@('900p',1600,900),@('720p',1280,720),@('540p',960,540),@('360p',640,360),@('custom',1024,768))){
  [Windows.Forms.Application]::DoEvents()
  $raw=& "$ProbeDirectory/NativeEncoderProbe.exe" "$ProbeDirectory/shaders" $before.Width $before.Height '-' 100 $entry[1] $entry[2]
  if($LASTEXITCODE -ne 0){throw ($raw -join "`n")}
  $value=($raw -join "`n")|ConvertFrom-Json;$value|Add-Member name $entry[0];$report.results+=$value
 }
 $after=[Windows.Forms.Screen]::PrimaryScreen.Bounds
 if($before.Width -ne $after.Width -or $before.Height -ne $after.Height){throw 'Unexpected display mode change'}
 $report.displayModeUnchanged=$true;$report.passed=$true
} catch {$report.error=$_.Exception.ToString();$report.stack=$_.ScriptStackTrace;$report.position=$_.InvocationInfo.PositionMessage;throw}
finally {
 $form.Close();$form.Dispose();if($graphics){$graphics.Dispose()};if($font){$font.Dispose()};if($bitmap){$bitmap.Dispose()}
 [IO.File]::WriteAllText((Join-Path $ReportDirectory 'native-matrix.json'),($report|ConvertTo-Json -Depth 8))
}
