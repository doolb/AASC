param(
 [Parameter(Mandatory=$true)][string]$BaselineDirectory,
 [Parameter(Mandatory=$true)][string]$CandidateDirectory,
 [Parameter(Mandatory=$true)][string]$OutputDirectory,
 [ValidateRange(3,20)][int]$Rounds=3
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$OutputDirectory=(Resolve-Path $OutputDirectory).Path
$report=@{ok=$false;rounds=$Rounds;results=@();provenance=@();comparisons=@();cpuBenchmark=$false}
$directories=@{baseline=(Resolve-Path $BaselineDirectory).Path;candidate=(Resolve-Path $CandidateDirectory).Path}
function Run-Probe([string]$Directory,[string[]]$Arguments) {
 $raw=& (Join-Path $Directory 'Dx12ComputeProbe.exe') @Arguments
 if($LASTEXITCODE -ne 0){throw ($raw -join "`n")}
 return ($raw -join "`n")|ConvertFrom-Json
}
function Median($Values) {
 $sorted=@($Values|Sort-Object);$n=$sorted.Count
 if($n%2){return $sorted[[int][Math]::Floor($n/2)]}
 return ($sorted[$n/2-1]+$sorted[$n/2])/2
}
try {
 foreach($version in @('baseline','candidate')) {
  $directory=$directories[$version];$manifest=Get-Content (Join-Path $directory 'manifest.json') -Raw|ConvertFrom-Json
  foreach($file in $manifest.files) {
   $path=Join-Path $directory $file.path
   if((Get-Item $path).Length -ne $file.bytes -or (Get-FileHash $path).Hash.ToLowerInvariant() -ne $file.sha256){throw "Manifest mismatch: $path"}
  }
  $report.provenance+=@{version=$version;directory=$directory;manifest=$manifest}
  $compiled=Run-Probe $directory @('--compile-shaders',(Join-Path $directory 'shaders'))
  if(!$compiled.success){throw 'Explicit shader compilation failed'}
 }
 $empty=Join-Path $OutputDirectory ('memory-empty-'+[Guid]::NewGuid().ToString('N'))
 New-Item -ItemType Directory $empty | Out-Null
 # 每轮反转顺序，两个版本依次执行，不让并行负载污染GPU计时。
 for($round=0;$round -lt $Rounds;$round++) {
  $order=@('baseline','candidate');if($round%2){$order=@('candidate','baseline')}
  foreach($shape in @(@('gradient-720p','gradient',720),@('noise-720p','noise',720),@('gradient-800p','gradient',800))) {
   foreach($version in $order) {
    $directory=$directories[$version]
    $arguments=@('--shader-dir',(Join-Path $directory 'shaders'),'--width','1280','--height',[string]$shape[2],'--pattern',$shape[1],'--qp','26','--iterations','100','--input','shared-texture','--sequence','alternating','--video-mode','intra','--entropy','gpu','--verification','packet','--encode-sink','memory','--cpu-benchmark','off')
    Push-Location $empty
    try {$result=Run-Probe $directory $arguments} finally {Pop-Location}
    if(!$result.success -or $result.adapter.name -ne 'NVIDIA GeForce RTX 2080 Ti' -or $result.adapter.software -or $result.packetComparedFrames -ne 105 -or $result.videoFrames -ne 100 -or $result.fileFrames -ne 0 -or $null -ne $result.fileWriteFlushMs -or @(Get-ChildItem $empty -Force).Count){throw 'Invalid benchmark provenance/correctness/no-file result'}
    if($result.gpuPathToPacketMs.samples.Count -ne 100){throw 'Incomplete timing samples'}
    $report.results+=@{round=$round;name=$shape[0];version=$version;report=$result}
    Write-Host "$($shape[0]) round=$round $version p50=$($result.gpuPathToPacketMs.p50)"
   }
  }
 }
 foreach($name in @('gradient-720p','noise-720p','gradient-800p')) {
  $rows=@($report.results|Where-Object{$_.name -eq $name})
  $hashes=@($rows|ForEach-Object{$_.report.firstSixSha256}|Select-Object -Unique)
  if($hashes.Count -ne 1){throw "Baseline/candidate bitstreams differ: $name"}
  $base=@($rows|Where-Object{$_.version -eq 'baseline'});$candidate=@($rows|Where-Object{$_.version -eq 'candidate'})
  $p50base=Median @($base|ForEach-Object{$_.report.gpuPathToPacketMs.p50})
  $p50candidate=Median @($candidate|ForEach-Object{$_.report.gpuPathToPacketMs.p50})
  $consistent=$true
  for($i=0;$i -lt $Rounds;$i++) {
   if($candidate[$i].report.gpuPathToPacketMs.p50 -ge $base[$i].report.gpuPathToPacketMs.p50 -or $candidate[$i].report.gpuPathToPacketMs.p95 -gt $base[$i].report.gpuPathToPacketMs.p95*1.05){$consistent=$false}
  }
  $report.comparisons+=@{name=$name;bitstreamSha256=$hashes[0];baselineMedianP50Ms=$p50base;candidateMedianP50Ms=$p50candidate;baselineMedianP95Ms=(Median @($base|ForEach-Object{$_.report.gpuPathToPacketMs.p95}));candidateMedianP95Ms=(Median @($candidate|ForEach-Object{$_.report.gpuPathToPacketMs.p95}));speedup=$p50base/$p50candidate;consistentlyImproved=$consistent}
 }
 $report.ok=$true
} catch {$report.error=$_.Exception.ToString()}
$report|ConvertTo-Json -Depth 16|Set-Content (Join-Path $OutputDirectory 'parallel-benchmark.json') -Encoding UTF8
if(!$report.ok){throw $report.error}
$report.comparisons|ForEach-Object{[pscustomobject]$_}|Format-Table name,baselineMedianP50Ms,candidateMedianP50Ms,speedup,consistentlyImproved
