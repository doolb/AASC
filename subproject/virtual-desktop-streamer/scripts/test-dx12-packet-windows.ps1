param([string]$ProbeDirectory,[string]$OutputDirectory,[Parameter(Mandatory=$true)][string]$FfmpegPath,[switch]$Nvdec)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$reportPath=$null
try {
    if(-not $ProbeDirectory) { $ProbeDirectory=Join-Path $PSScriptRoot '../artifacts/dx12-compute'; if(Test-Path (Join-Path $PSScriptRoot 'Dx12ComputeProbe.exe')) { $ProbeDirectory=$PSScriptRoot } }
    $ProbeDirectory=(Resolve-Path $ProbeDirectory).Path
    if(-not $OutputDirectory) { $OutputDirectory=Join-Path $ProbeDirectory 'packet-reports' }
    New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
    $OutputDirectory=(Resolve-Path $OutputDirectory).Path
    $reportPath=Join-Path $OutputDirectory 'report.json'
    @{success=$false;stage='running'} | ConvertTo-Json | Set-Content $reportPath -Encoding UTF8
    $manifest=Get-Content (Join-Path $ProbeDirectory 'manifest.json') -Raw | ConvertFrom-Json
    foreach($file in $manifest.files) {
        $p=Join-Path $ProbeDirectory $file.path
        if((Get-Item $p).Length -ne $file.bytes -or (Get-FileHash $p -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) { throw "Manifest mismatch: $p" }
    }
    $executable=Join-Path $ProbeDirectory 'Dx12ComputeProbe.exe'
    $shaders=Join-Path $ProbeDirectory 'shaders'
    # 显式构建步骤可写CSO；后续编码阶段只读缓存，在空工作目录检查无媒体写入。
    $built=& $executable --compile-shaders $shaders
    if($LASTEXITCODE -ne 0 -or -not (($built -join "`n") | ConvertFrom-Json).success) { throw "Shader build failed: $built" }
    $FfmpegPath=(Resolve-Path $FfmpegPath).Path
    $ffprobePath=(Resolve-Path (Join-Path (Split-Path $FfmpegPath -Parent) 'ffprobe.exe')).Path
    $cases=New-Object 'System.Collections.Generic.List[object]'
    foreach($qp in @(0,12,26,40,51)) { foreach($pattern in @('black','white','red','green','blue','gradient','checker','noise','mixed')) {
        $cases.Add(@{name="q$qp-$pattern";width=18;height=34;pattern=$pattern;qp=$qp;verification='full';input='shared-texture';sequence='alternating';video=$true;cpu='off'})
    } }
    foreach($dims in @(@(2,2),@(6,10),@(4096,2),@(2,4096))) {
        $cases.Add(@{name="edge-$($dims[0])x$($dims[1])";width=$dims[0];height=$dims[1];pattern='noise';qp=0;verification='packet';input='buffer';sequence='static';video=$true;cpu='off'})
    }
    foreach($shape in @(@('gradient-720p',1280,720,'gradient'),@('noise-720p',1280,720,'noise'),@('gradient-800p',1280,800,'gradient'))) {
        $cases.Add(@{name=$shape[0];width=$shape[1];height=$shape[2];pattern=$shape[3];qp=26;verification='packet';input='shared-texture';sequence='alternating';video=$true;cpu='off'})
    }
    $results=New-Object 'System.Collections.Generic.List[object]'
    $decodedCases=0
    foreach($case in $cases) {
        Write-Host "GPU packet $($case.name)"
        $videoPath=Join-Path $OutputDirectory "$($case.name).h264"
        $arguments=@('--video-mode','intra','--entropy','gpu','--verification',$case.verification,'--width',"$($case.width)",'--height',"$($case.height)",'--pattern',$case.pattern,'--qp',"$($case.qp)",'--sequence',$case.sequence,'--input',$case.input,'--shader-dir',$shaders,'--h264-output',$videoPath)
        $raw=& $executable @arguments; $exit=$LASTEXITCODE
        $raw | Set-Content (Join-Path $OutputDirectory "$($case.name).json") -Encoding UTF8
        $report=($raw -join "`n") | ConvertFrom-Json
        if($exit -ne 0 -or -not $report.success) { throw "GPU packet failed: $($case.name); $raw" }
        if($report.entropy -ne 'gpu' -or $report.packetComparedFrames -ne 105 -or $null -ne $report.cpuCavlcNalMs -or $report.fileFrames -ne 6 -or
            $report.firstSixSha256 -ne (Get-FileHash $videoPath -Algorithm SHA256).Hash.ToLowerInvariant() -or $report.firstSixBytes -ne (Get-Item $videoPath).Length) { throw 'Packet provenance/hash mismatch' }
        if($case.verification -eq 'full' -and ($report.intraMismatches -ne 0 -or $report.colorMismatches -ne 0 -or $report.transformMismatches -ne 0)) { throw 'Full verification failed' }
        if($case.verification -eq 'packet' -and ($report.intraSamples -ne 0 -or $report.colorSamples -ne 0 -or $null -ne $report.intraMismatches -or $null -ne $report.gpuTransformMs)) { throw 'Packet-only path performed validation readback' }
        $decode = @{ status='not-requested' }
        if ($case.video -and $FfmpegPath) {
            $decodedPath = "$videoPath.decoded.i420"
            & $FfmpegPath -v error -xerror -err_detect explode -i $videoPath -fps_mode passthrough -pix_fmt yuv420p -f rawvideo -y $decodedPath
            if ($LASTEXITCODE -ne 0) { throw "Strict H264 decode failed: $($case.name)" }
            $probeText = & $ffprobePath -v error -count_frames -show_frames -select_streams v:0 -show_entries 'stream=codec_name,profile,width,height,nb_read_frames,color_range,color_space,color_transfer,color_primaries,chroma_location:frame=duration_time,interlaced_frame' -of json $videoPath
            if ($LASTEXITCODE -ne 0) { throw 'FFprobe failed' }
            $metadata = ($probeText -join "`n") | ConvertFrom-Json
            $stream = $metadata.streams[0]
            if ($stream.width -ne $case.width -or $stream.height -ne $case.height -or [int]$stream.nb_read_frames -ne 6 -or
                $stream.codec_name -ne 'h264' -or $stream.color_range -ne 'tv' -or $stream.color_space -ne 'bt709' -or
                $stream.color_transfer -ne 'bt709' -or $stream.color_primaries -ne 'bt709' -or $stream.chroma_location -ne 'center') {
                throw 'H264 metadata differs from declared input'
            }
            foreach ($frame in $metadata.frames) {
                if ($frame.interlaced_frame -ne 0 -or [Math]::Abs([double]$frame.duration_time - 1.0/30.0) -gt 0.00001) {
                    throw 'Unexpected H264 frame timing'
                }
            }
            $actual = Get-FileHash -Algorithm SHA256 -LiteralPath $decodedPath
            $expected = Get-FileHash -Algorithm SHA256 -LiteralPath "$videoPath.expected.i420"
            $expectedBytes = $case.width*$case.height*3/2*6
            if ($actual.Hash -ne $expected.Hash -or (Get-Item $decodedPath).Length -ne $expectedBytes -or $report.videoFrames -ne 6) {
                throw 'Decoded I420 differs from CPU reference'
            }
            $decode = @{ status='passed'; sha256=$actual.Hash.ToLowerInvariant(); decodedBytes=$expectedBytes; stream=$stream }
            if($Nvdec -and $case.name -in @('gradient-720p','noise-720p','gradient-800p')) {
                $hardwarePath="$videoPath.nvdec.i420"
                & $FfmpegPath -v error -xerror -hwaccel cuda -hwaccel_output_format cuda -c:v h264_cuvid -i $videoPath -vf 'hwdownload,format=nv12,format=yuv420p' -fps_mode passthrough -f rawvideo -y $hardwarePath
                if($LASTEXITCODE -ne 0 -or (Get-Item $hardwarePath).Length -ne $expectedBytes -or (Get-FileHash $hardwarePath).Hash -ne $expected.Hash){throw 'NVDEC differs from independent reconstruction reference'}
                $decode.nvdecVerified=$true
            }
            $decodedCases++
        }

        $results.Add(@{name=$case.name;report=$report;decode=$decode})
    }
    $memoryDirectory=Join-Path $OutputDirectory ('memory-empty-'+[Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $memoryDirectory | Out-Null
    $memoryResults=New-Object 'System.Collections.Generic.List[object]'
    foreach($name in @('gradient-720p','noise-720p','gradient-800p')) {
        $case=@($cases | Where-Object { $_.name -eq $name })[0]
        $fileReport=@($results | Where-Object { $_.name -eq $name })[0].report
        foreach($backend in @('gpu-packet','gpu-full','cpu-full')) {
            Write-Host "Memory $name $backend"
            $parts=$backend.Split('-')
            $arguments=@('--video-mode','intra','--entropy',$parts[0],'--verification',$parts[1],'--width',"$($case.width)",'--height',"$($case.height)",'--pattern',$case.pattern,'--qp','26','--sequence','alternating','--input','shared-texture','--shader-dir',$shaders,'--cpu-benchmark','on')
            Push-Location $memoryDirectory
            try { $raw=& $executable @arguments; $exit=$LASTEXITCODE } finally { Pop-Location }
            $raw | Set-Content (Join-Path $OutputDirectory "memory-$name-$backend.json") -Encoding UTF8
            $report=($raw -join "`n") | ConvertFrom-Json
            if($exit -ne 0 -or -not $report.success -or $report.videoFrames -ne 100 -or $report.fileFrames -ne 0 -or $report.cpuComparedFrames -ne 100 -or
                $report.firstSixSha256 -ne $fileReport.firstSixSha256 -or $report.firstSixBytes -ne $fileReport.firstSixBytes -or
                $null -ne $report.fileWriteFlushMs -or $null -ne $report.fileOpenHeadersMs -or $null -ne $report.fileCloseMs -or $null -ne $report.networkQueueMs) { throw "Invalid memory case: $name $backend; $raw" }
            $metrics=@('gpuPathToPacketMs','cpuFullColorMs','cpuFullIntraMs','cpuFullCavlcMs','cpuFullEncodeMs')
            if($parts[0] -eq 'gpu') { $metrics+=@('gpuEntropyMs','gpuCompactMs','gpuPacketCopyMs','packetSubmitWaitMs','packetReadbackBytes'); if($null -ne $report.cpuCavlcNalMs) { throw 'Unexpected CPU packing' } }
            foreach($metric in $metrics) {
                if($null -eq $report.$metric -or $report.$metric.samples.Count -ne 100 -or @($report.$metric.samples | Where-Object { $_ -lt 0 }).Count) { throw "Invalid metric $metric" }
            }
            for($i=0;$i -lt 100;$i++) {
                $sum=$report.uploadSubmitReadbackMs.samples[$i]
                if($parts[0] -eq 'cpu') { $sum+=$report.cpuCavlcNalMs.samples[$i] }
                if([Math]::Abs($sum-$report.gpuPathToPacketMs.samples[$i]) -gt 0.00001) { throw 'Invalid same-frame total' }
            }
            if(@(Get-ChildItem $memoryDirectory -Force).Count) { throw 'Memory encoder created files' }
            $memoryResults.Add(@{name="$name-$backend";report=$report})
        }
    }
    # 接近总像素上限，覆盖最大切片容量、非整宏块裁剪与条带内跨行预测。
    Write-Host 'Memory boundary 1026x4088'
    Push-Location $memoryDirectory
    try { $raw=& $executable --video-mode intra --entropy gpu --verification packet --width 1026 --height 4088 --pattern noise --sequence alternating --shader-dir $shaders; $exit=$LASTEXITCODE } finally { Pop-Location }
    $raw | Set-Content (Join-Path $OutputDirectory 'boundary-memory.json') -Encoding UTF8
    $boundaryReport=($raw -join "`n") | ConvertFrom-Json
    if($exit -ne 0 -or -not $boundaryReport.success -or $boundaryReport.packetComparedFrames -ne 105 -or $boundaryReport.fileFrames -ne 0 -or @(Get-ChildItem $memoryDirectory -Force).Count) { throw "Invalid boundary case: $raw" }
    # 分别破坏片段容量与最终slice容量；只修改临时副本，并验证错误传播到主机。
    foreach($fault in @(@{name='fragment';needle='w.limit=4096';replacement='w.limit=FrameIndex+8'},@{name='slice';needle='w.limit=Capacity';replacement='w.limit=FrameIndex+8'})) {
        $overflow=Join-Path $OutputDirectory ('overflow-'+$fault.name+'-shaders')
        New-Item -ItemType Directory -Force $overflow | Out-Null
        Copy-Item (Join-Path $shaders '*.hlsl') $overflow
        Copy-Item (Join-Path $shaders '*.h') $overflow
        $source=Join-Path $overflow 'packet.hlsl'
        $text=[IO.File]::ReadAllText($source)
        if(!$text.Contains($fault.needle)){throw 'Overflow injection marker missing'}
        $text=$text.Replace($fault.needle,$fault.replacement)
        [IO.File]::WriteAllText($source,$text,(New-Object Text.UTF8Encoding($false)))
        $raw=& $executable --video-mode intra --entropy gpu --verification packet --width 18 --height 34 --pattern noise --qp 0 --shader-dir $overflow
        $exit=$LASTEXITCODE;$overflowReport=($raw -join "`n")|ConvertFrom-Json
        if($exit -eq 0 -or $overflowReport.success -or $overflowReport.stage -ne 'GPU packet bounds'){throw "Overflow $($fault.name) was not rejected: $raw"}
    }
    $summary=@{success=$true;cases=$results.ToArray();memoryCases=$memoryResults.ToArray();decodedCases=$decodedCases;overflowRejected=$true;overflowCases=2;boundaryCase=$boundaryReport;manifest=$manifest;
        operatingSystem=(Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,BuildNumber);
        processor=(Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors);
        decoder=(& $FfmpegPath -version)[0]}
    $summary | ConvertTo-Json -Depth 12 | Set-Content $reportPath -Encoding UTF8
    Write-Host "Passed $($results.Count) GPU packet cases, $decodedCases decode cases, $($memoryResults.Count) memory comparisons, overflow rejection."
} catch {
    if($reportPath) { @{success=$false;error=$_.Exception.Message} | ConvertTo-Json | Set-Content $reportPath -Encoding UTF8 }
    [Console]::Error.WriteLine($_.Exception.Message);exit 1
}
