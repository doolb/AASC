param([Parameter(Mandatory=$true)][string]$ProbeDirectory,[Parameter(Mandatory=$true)][string]$Fixtures,[Parameter(Mandatory=$true)][string]$OutputDirectory,[ValidateRange(1,1000)][int]$Samples=100)
$ErrorActionPreference='Stop'
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$reportPath=Join-Path $OutputDirectory 'decode-matrix.json'
$report=@{ok=$false;cases=@();hardwareComparisonAvailable=$false;samples=$Samples}
try {
 $exe=Join-Path $ProbeDirectory 'Dx12DecodeProbe.exe'
 $shader=Join-Path $ProbeDirectory 'shaders/decode.hlsl'
 # 只有显式预编译阶段写入字节码；正式解码循环从内存输入，不写视频文件。
 $compiled=& $exe --compile-shaders $shader
 if($LASTEXITCODE -ne 0){throw 'decoder shader compilation failed'}
 foreach($file in @(Get-ChildItem -LiteralPath $Fixtures -Filter '*.h264' | Sort-Object Name)) {
  $metadata=[IO.File]::ReadAllText([IO.Path]::ChangeExtension($file.FullName,'.json'))|ConvertFrom-Json
  $raw=& $exe $file.FullName ($file.FullName+'.expected.i420') $metadata.width $metadata.height $shader $Samples
  if($LASTEXITCODE -ne 0){throw ($file.Name+': '+($raw -join ''))}
  $result=($raw -join '')|ConvertFrom-Json
  if(-not $result.ok -or -not $result.gpuTruncationRejected){throw 'missing GPU correctness result'}
  $report.cases+=@{name=$file.Name;result=$result}
 }
 if($report.cases.Count -ne 45){throw 'expected 45 generated fixtures'}
 $report.ok=$true
} catch {$report.error=$_.Exception.ToString()}
$report|ConvertTo-Json -Depth 10|Set-Content -LiteralPath $reportPath -Encoding UTF8
if(-not $report.ok){throw $report.error}
