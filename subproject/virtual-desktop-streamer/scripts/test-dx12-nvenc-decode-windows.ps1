param(
 [Parameter(Mandatory=$true)][string]$ProbeDirectory,
 [Parameter(Mandatory=$true)][string]$InputDirectory,
 [Parameter(Mandatory=$true)][string]$OutputDirectory,
 [string]$FFmpeg='C:\Program Files\Virtual Desktop Streamer\ffmpeg.exe',
 [ValidateRange(1,1000)][int]$Samples=6
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$report=@{ok=$false;samples=$Samples;cases=@();backend='d3d12-compute';hardwareDecoder='h264_cuvid'}
# 使用Process分开收集标准输出/错误，避免PowerShell把FFmpeg诊断变成控制流程错误。
function Invoke-Checked([string]$Exe,[string[]]$Arguments,[string]$Name) {
 $info=New-Object Diagnostics.ProcessStartInfo
 $info.FileName=$Exe;$info.UseShellExecute=$false;$info.CreateNoWindow=$true
 $info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $info.Arguments=($Arguments|ForEach-Object {'"'+$_.Replace('"','\"')+'"'}) -join ' '
 $process=New-Object Diagnostics.Process;$process.StartInfo=$info
 try {
  if(!$process.Start()){throw "cannot start $Name"}
  $handle=$process.Handle
  $output=$process.StandardOutput.ReadToEndAsync();$errors=$process.StandardError.ReadToEndAsync()
  if(!$process.WaitForExit(1800000)){$process.Kill();throw "$Name timed out"}
  $stdout=$output.GetAwaiter().GetResult();$stderr=$errors.GetAwaiter().GetResult()
  [IO.File]::WriteAllText((Join-Path $OutputDirectory ($Name+'.stderr.txt')),$stderr)
  [IO.File]::WriteAllText((Join-Path $OutputDirectory ($Name+'.stdout.txt')),$stdout)
  if($process.ExitCode -ne 0){throw "$Name exit=$($process.ExitCode): $stdout $stderr"}
  return $stdout
 } finally {$process.Dispose()}
}
try {
 $exe=Join-Path $ProbeDirectory 'Dx12DecodeProbe.exe';$shader=Join-Path $ProbeDirectory 'shaders/decode.hlsl'
 $compile=Invoke-Checked $exe @('--compile-shaders',$shader) 'compile'|ConvertFrom-Json
 if(!$compile.ok){throw 'shader compile failed'}
 foreach($name in @('nvenc-gradient-720p','nvenc-noise-720p','nvenc-gradient-800p','nvenc-baseline-gradient-720p')) {
  $height=720;if($name -match '800p'){$height=800}
  $inputFile=Join-Path $InputDirectory ($name+'.h264')
  $software=Join-Path $OutputDirectory ($name+'.software.i420');$hardware=Join-Path $OutputDirectory ($name+'.nvdec.i420')
  # 仅验证阶段保存6帧；Compute测量循环内部不写媒体文件。
  Invoke-Checked $FFmpeg @('-v','error','-xerror','-err_detect','explode','-i',$inputFile,'-fps_mode','passthrough','-pix_fmt','yuv420p','-f','rawvideo','-y',$software) ($name+'-software')|Out-Null
  Invoke-Checked $FFmpeg @('-v','error','-xerror','-hwaccel','cuda','-hwaccel_output_format','cuda','-c:v','h264_cuvid','-i',$inputFile,'-vf','hwdownload,format=nv12,format=yuv420p','-fps_mode','passthrough','-f','rawvideo','-y',$hardware) ($name+'-nvdec')|Out-Null
  $expectedBytes=1280*$height*3/2*6
  if((Get-Item $software).Length -ne $expectedBytes -or (Get-Item $hardware).Length -ne $expectedBytes){throw "$name frame count/size mismatch"}
  $referenceHash=(Get-FileHash $software -Algorithm SHA256).Hash
  if((Get-FileHash $hardware -Algorithm SHA256).Hash -ne $referenceHash){throw "$name NVDEC pixel mismatch"}
  $compute=Invoke-Checked $exe @($inputFile,$software,'1280',[string]$height,$shader,[string]$Samples) ($name+'-compute')|ConvertFrom-Json
  if(!$compute.ok -or !$compute.gpuTruncationRejected){throw "$name missing GPU validation"}
  $report.cases+=@{name=$name;inputSha256=(Get-FileHash $inputFile).Hash;pixelSha256=$referenceHash;frames=6;compute=$compute}
  Write-Host "${name}: Compute and NVDEC matched six software reference frames"
 }
 $report.ok=$true
} catch {$report.error=$_.Exception.ToString()}
$report|ConvertTo-Json -Depth 10|Set-Content -LiteralPath (Join-Path $OutputDirectory 'nvenc-compute-matrix.json') -Encoding UTF8
if(!$report.ok){throw $report.error}
