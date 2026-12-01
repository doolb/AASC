param(
    [string]$ProbeDirectory,
    [string]$OutputDirectory,
    [string]$FfmpegPath,
    [ValidateRange(100,1000)][int]$Iterations = 100,
    [ValidateRange(-1,128)][int]$Adapter = -1
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$reportPath = $null
try {
    # 同一个脚本既能从源码目录运行，也能从独立分发工具目录运行。
    if (-not $ProbeDirectory) {
        $ProbeDirectory = Join-Path $PSScriptRoot '../artifacts/dx12-compute'
        if (Test-Path (Join-Path $PSScriptRoot 'Dx12ComputeProbe.exe')) { $ProbeDirectory = $PSScriptRoot }
    }
    $ProbeDirectory = (Resolve-Path $ProbeDirectory).Path
    if (-not $OutputDirectory) { $OutputDirectory = Join-Path $ProbeDirectory 'reports' }
    New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
    $OutputDirectory = (Resolve-Path $OutputDirectory).Path
    $reportPath = Join-Path $OutputDirectory 'report.json'
    @{ success=$false; stage='running' } | ConvertTo-Json | Set-Content -LiteralPath $reportPath -Encoding UTF8
    $executable = Join-Path $ProbeDirectory 'Dx12ComputeProbe.exe'
    $ffprobePath = $null
    if ($FfmpegPath) {
        $FfmpegPath = (Resolve-Path $FfmpegPath).Path
        $ffprobePath = (Resolve-Path (Join-Path (Split-Path $FfmpegPath -Parent) 'ffprobe.exe')).Path
    }
    $manifest = Get-Content -LiteralPath (Join-Path $ProbeDirectory 'manifest.json') -Raw | ConvertFrom-Json
    foreach ($file in $manifest.files) {
        $actual = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $ProbeDirectory $file.path)
        if ($actual.Hash.ToLowerInvariant() -ne $file.sha256) { throw "Hash mismatch: $($file.path)" }
    }
    $cases = New-Object 'System.Collections.Generic.List[object]'
    foreach ($pattern in @('black','white','red','green','blue','gradient','checker','noise','mixed')) {
        $cases.Add(@{ name = "small-$pattern"; width = 18; height = 34; pattern = $pattern })
    }
    $cases.Add(@{ name = 'minimum'; width = 2; height = 2; pattern = 'mixed' })
    $cases.Add(@{ name = 'partial-block'; width = 6; height = 10; pattern = 'noise' })
    $cases.Add(@{ name = '720p'; width = 1280; height = 720; pattern = 'noise' })
    $cases.Add(@{ name = '800p'; width = 1280; height = 800; pattern = 'noise' })
    foreach ($case in $cases) { $case.input='buffer'; $case.sequence='static'; $case.video=$false; $case.mode="ipcm"; $case.qp=26 }
    foreach ($case in $cases.ToArray()) {
        $sharedCase = $case.Clone()
        $sharedCase.name = "shared-$($case.name)"
        $sharedCase.input = 'shared-texture'; $sharedCase.sequence = 'alternating'
        $sharedCase.video = $case.name -in @('minimum','partial-block','small-mixed','720p','800p')
        $cases.Add($sharedCase)
    }
    # 压缩用例均输出六帧；除buffer对照外使用共享纹理和交替画面。
    foreach ($case in $cases.ToArray() | Where-Object { $_.input -eq 'shared-texture' }) {
        $compressed = $case.Clone(); $compressed.name="intra-$($case.name)"
        $compressed.mode='intra'; $compressed.video=$true
        if ($case.name -eq 'shared-800p') { $compressed.pattern='gradient' }
        $cases.Add($compressed)
    }
    foreach ($qp in @(0,12,40,51)) {
        $cases.Add(@{ name="intra-noise-q$qp"; width=18; height=34; pattern='noise'; input='shared-texture';
            sequence='alternating'; video=$true; mode='intra'; qp=$qp })
    }
    $cases.Add(@{ name='intra-gradient-720p'; width=1280; height=720; pattern='gradient'; input='shared-texture';
        sequence='alternating'; video=$true; mode='intra'; qp=26 })
    $cases.Add(@{ name='intra-buffer'; width=18; height=34; pattern='noise'; input='buffer';
        sequence='alternating'; video=$true; mode='intra'; qp=26 })
    $results = New-Object 'System.Collections.Generic.List[object]'
    $decodedCases = 0
    foreach ($case in $cases) {
        Write-Host "Testing $($case.name) $($case.width)x$($case.height)"
        $arguments = @('--width', "$($case.width)", '--height', "$($case.height)", '--pattern', $case.pattern,
            '--iterations', "$Iterations", '--shader-dir', (Join-Path $ProbeDirectory 'shaders'),
            '--input', $case.input, '--sequence', $case.sequence, '--video-mode', $case.mode, '--qp', "$($case.qp)")
        $videoPath = Join-Path $OutputDirectory "$($case.name).h264"
        if ($case.video) { $arguments += @('--h264-output', $videoPath) }
        if ($Adapter -ge 0) { $arguments += @('--adapter', "$Adapter") }
        if ($case.name -eq 'minimum') { $arguments += @('--dump-prefix', (Join-Path $OutputDirectory 'minimum')) }
        $raw = & $executable @arguments
        $exit = $LASTEXITCODE
        $raw | Set-Content -LiteralPath (Join-Path $OutputDirectory "$($case.name).json") -Encoding UTF8
        $report = ($raw -join "`n") | ConvertFrom-Json
        if ($exit -ne 0 -or -not $report.success) { throw "GPU case failed: $($case.name); $raw" }
        $expectedScope = 'compute-kernels-only-no-video-bitstream'
        if ($case.video) { $expectedScope = 'h264-ipcm-bitstream-baseline' }
        if ($case.mode -eq 'intra') { $expectedScope = 'h264-intra-compression' }
        if ($report.adapter.software -or $report.scope -ne $expectedScope -or $report.input -ne $case.input -or
            $report.sequence -ne $case.sequence) { throw 'Invalid GPU provenance' }
        if ($case.input -eq 'shared-texture' -and ($report.sharedFrames -ne ($Iterations+5) -or $report.interopCpuReadback)) {
            throw 'Shared texture handoff was not verified'
        }
        if ($report.colorMismatches -ne 0 -or $report.transformMismatches -ne 0 -or
            $report.verifiedIterations -ne ($Iterations + 5) -or $report.uploadSubmitReadbackMs.samples.Count -ne $Iterations) {
            throw "Invalid verification report: $($case.name)"
        }
        if ($case.mode -eq 'intra') {
            $blocks=[Math]::Ceiling($case.width/16.0)*[Math]::Ceiling($case.height/16.0)
            if ($report.intraMismatches -ne 0 -or $report.intraSamples -ne $blocks*776 -or $report.qp -ne $case.qp -or
                $report.videoMode -ne 'h264-intra-cavlc') { throw 'Invalid intra compression result' }
            if ($null -ne $report.gpuIntraMs -and $report.gpuIntraMs.samples.Count -ne $Iterations) { throw 'Missing intra timestamps' }
        }
        foreach ($metric in @('uploadRecordMs','submitFenceWaitMs','readbackMapCopyMs')) {
            if ($report.$metric.samples.Count -ne $Iterations -or @($report.$metric.samples | Where-Object { $_ -lt 0 }).Count) { throw "Invalid $metric" }
        }
        if ($null -ne $report.networkQueueMs -or $report.networkStatus -ne 'not-connected') { throw 'Unexpected network measurement' }
        if ($case.video) {
            if ($report.encodeSink -ne 'file' -or $report.fileFrames -ne 6 -or $report.cpuCavlcNalMs.samples.Count -ne 6 -or
                $report.fileWriteFlushMs.samples.Count -ne 6 -or $report.firstSixBytes -ne (Get-Item $videoPath).Length -or
                $report.firstSixSha256 -ne (Get-FileHash -Algorithm SHA256 $videoPath).Hash.ToLowerInvariant()) { throw 'Invalid file sink metrics/hash' }
        }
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
            $decodedCases++
        }
        $results.Add(@{ name = $case.name; report = $report; decode=$decode })
    }
    # 空工作目录检测内存模式没有创建视频/参考文件；JSON报告由测试脚本写到外部目录。
    $memoryDirectory = Join-Path $OutputDirectory ('memory-empty-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $memoryDirectory | Out-Null
    $memoryResults = New-Object 'System.Collections.Generic.List[object]'
    foreach ($name in @('intra-buffer','intra-gradient-720p','intra-shared-720p','intra-shared-800p')) {
        $case = @($cases | Where-Object { $_.name -eq $name })[0]
        $fileReport = @($results | Where-Object { $_.name -eq $name })[0].report
        Write-Host "Memory + full CPU encoding: $name"
        $arguments = @('--width',"$($case.width)",'--height',"$($case.height)",'--pattern',$case.pattern,
            '--input',$case.input,'--sequence','alternating','--video-mode','intra','--cpu-benchmark','on',
            '--iterations',"$Iterations",'--shader-dir',(Join-Path $ProbeDirectory 'shaders'))
        if ($Adapter -ge 0) { $arguments += @('--adapter',"$Adapter") }
        Push-Location $memoryDirectory
        try { $raw = & $executable @arguments; $exit = $LASTEXITCODE } finally { Pop-Location }
        $report = ($raw -join "`n") | ConvertFrom-Json
        $raw | Set-Content -LiteralPath (Join-Path $OutputDirectory "memory-$name.json") -Encoding UTF8
        if ($exit -ne 0 -or -not $report.success -or $report.encodeSink -ne 'memory' -or
            $report.videoFrames -ne $Iterations -or $report.fileFrames -ne 0 -or $null -ne $report.fileWriteFlushMs -or
            $null -ne $report.fileOpenHeadersMs -or $null -ne $report.fileCloseMs -or $report.cpuComparedFrames -ne $Iterations -or
            $report.firstSixSha256 -ne $fileReport.firstSixSha256 -or $report.firstSixBytes -ne $fileReport.firstSixBytes -or
            $report.intraMismatches -ne 0 -or $report.verifiedIterations -ne ($Iterations+5) -or
            $null -ne $report.networkQueueMs -or $report.networkStatus -ne 'not-connected') { throw "Invalid memory/CPU case: $name; $raw" }
        foreach ($metric in @('cpuCavlcNalMs','gpuPathToPacketMs','cpuFullColorMs','cpuFullIntraMs','cpuFullCavlcMs','cpuFullEncodeMs',
            'uploadRecordMs','submitFenceWaitMs','readbackMapCopyMs')) {
            if ($report.$metric.samples.Count -ne $Iterations -or @($report.$metric.samples | Where-Object { $_ -lt 0 }).Count) { throw "Invalid memory $metric" }
        }
        for ($i=0; $i -lt $Iterations; $i++) {
            $sum = $report.uploadSubmitReadbackMs.samples[$i]+$report.cpuCavlcNalMs.samples[$i]
            if ([Math]::Abs($sum-$report.gpuPathToPacketMs.samples[$i]) -gt 0.00001) { throw 'Incorrect same-frame timing total' }
        }
        if (@(Get-ChildItem -LiteralPath $memoryDirectory -Force).Count -ne 0) { throw 'Memory encoder created files' }
        $memoryResults.Add(@{ name="memory-$name"; report=$report })
    }
    $minimumPixels = [IO.File]::ReadAllBytes((Join-Path $OutputDirectory 'minimum.i420'))
    if (($minimumPixels -join ',') -ne '63,173,32,235,128,128') { throw 'I420 dump differs from known answer' }
    $minimumCoefficients = [IO.File]::ReadAllBytes((Join-Path $OutputDirectory 'minimum.coefficients.i32le'))
    if ($minimumCoefficients.Length -ne 64 -or @($minimumCoefficients | Where-Object { $_ -ne 0 }).Count -ne 0) {
        throw 'Transform dump differs from known zero block'
    }
    # 黑盒错误用例须非零退出并返回失败JSON，不能误当成可工作的CPU回退。
    $negativeCases = @(
        @{ name='invalid-sink'; args=@('--encode-sink','bad') },
        @{ name='file-without-path'; args=@('--encode-sink','file') },
        @{ name='memory-with-path'; args=@('--encode-sink','memory','--h264-output','unwanted.h264') },
        @{ name='memory-with-dump'; args=@('--encode-sink','memory','--dump-prefix','unwanted') },
        @{ name='invalid-cpu-benchmark'; args=@('--cpu-benchmark','on') },
        @{ name='invalid-qp'; args=@('--qp','52') },
        @{ name='invalid-video-mode'; args=@('--video-mode','unknown') },
        @{ name='odd-width'; args=@('--width','3') },
        @{ name='zero-height'; args=@('--height','0') },
        @{ name='too-large'; args=@('--width','4096','--height','4096') },
        @{ name='invalid-input'; args=@('--input','cpu-fallback') },
        @{ name='invalid-sequence'; args=@('--sequence','bad') },
        @{ name='invalid-video-path'; args=@('--width','2','--height','2','--h264-output',(Join-Path $OutputDirectory 'absent-directory/output.h264')) },
        @{ name='invalid-adapter'; args=@('--width','2','--height','2','--adapter','128') },
        @{ name='missing-shader'; args=@('--width','2','--height','2','--shader-dir',(Join-Path $OutputDirectory 'absent-shaders')) }
    )
    foreach ($case in $negativeCases) {
        $arguments = $case.args
        $raw = & $executable @arguments
        $exit = $LASTEXITCODE
        $report = ($raw -join "`n") | ConvertFrom-Json
        $raw | Set-Content -LiteralPath (Join-Path $OutputDirectory "$($case.name).json") -Encoding UTF8
        if ($exit -eq 0 -or $report.success) { throw "Negative case unexpectedly passed: $($case.name)" }
    }
    $os = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber
    $gpu = @(Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion, PNPDeviceID)
    $decoder = $null
    if ($FfmpegPath) { $decoder = (& $FfmpegPath -version)[0] }
    $summary = @{ success=$true; scope='compute-shared-texture-intra-and-ipcm'; timestamp=(Get-Date).ToString('o');
        operatingSystem=$os; videoControllers=$gpu; manifest=$manifest; cases=$results.ToArray(); negativeCases=$negativeCases.Count;
        decoder=$decoder; decodedCases=$decodedCases; memoryCases=$memoryResults.ToArray() }
    $summary | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    Write-Host "Passed $($results.Count) GPU cases, $($negativeCases.Count) negative cases, $decodedCases strict H264 decode cases; $($memoryResults.Count) memory/full CPU cases."
} catch {
    if ($reportPath) {
        @{ success=$false; stage='suite'; error=$_.Exception.Message } | ConvertTo-Json |
            Set-Content -LiteralPath $reportPath -Encoding UTF8
    }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
