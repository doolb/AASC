param([Parameter(Mandatory=$true)][string]$ProbeDirectory,[Parameter(Mandatory=$true)][string]$FfmpegPath,[Parameter(Mandatory=$true)][string]$OutputDirectory,[switch]$BoundsOnly)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
New-Item -ItemType Directory -Force $OutputDirectory | Out-Null
$reportPath=Join-Path $OutputDirectory 'sync-report.json'
if($BoundsOnly){$reportPath=Join-Path $OutputDirectory 'sync-bounds-report.json'}
$results=New-Object 'System.Collections.Generic.List[object]'
function Start-Redirected([string]$exe,[string[]]$arguments,[bool]$inputPipe) {
    $info=New-Object Diagnostics.ProcessStartInfo
    $info.FileName=$exe
    $info.Arguments=($arguments | ForEach-Object {'"'+$_+'"'}) -join ' '
    $info.UseShellExecute=$false;$info.CreateNoWindow=$true
    $info.RedirectStandardInput=$inputPipe;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
    $process=New-Object Diagnostics.Process;$process.StartInfo=$info
    if(-not $process.Start()){throw 'Process failed to start'}
    return $process
}
function Invoke-Probe([string]$name,[string[]]$arguments,[bool]$decode) {
    $probe=$null;$decoder=$null
    try {
        $probe=Start-Redirected (Join-Path $ProbeDirectory 'Dx12ComputeProbe.exe') $arguments $false
        $errors=$probe.StandardError.ReadToEndAsync()
        if($decode) {
            # 二进制码流直接进入解码器；只有JSON报告写盘，H264及参考像素均不落盘。
            $decoder=Start-Redirected $FfmpegPath @('-v','error','-xerror','-err_detect','explode','-f','h264','-i','pipe:0','-an','-pix_fmt','yuv420p','-f','hash','-hash','sha256','pipe:1') $true
            $decoderErrors=$decoder.StandardError.ReadToEndAsync();$decoded=$decoder.StandardOutput.ReadToEndAsync()
            $copy=$probe.StandardOutput.BaseStream.CopyToAsync($decoder.StandardInput.BaseStream)
            if(-not $copy.Wait(180000)){throw "Pipe timeout: $name"}
            $decoder.StandardInput.Close()
            if(-not $decoder.WaitForExit(60000)){throw "Decoder timeout: $name"}
        } else {$output=$probe.StandardOutput.ReadToEndAsync()}
        if(-not $probe.WaitForExit(180000)){throw "Probe timeout: $name"}
        $errorText=$errors.GetAwaiter().GetResult()
        $raw=if($decode){$errorText}else{$output.GetAwaiter().GetResult()}
        if($probe.ExitCode -ne 0){throw "Probe failed $name : $raw $errorText"}
        $data=$raw | ConvertFrom-Json
        if(-not $data.success -or $data.packetComparedFrames -ne 105 -or $data.fileFrames -ne 0){throw "Probe verification failed: $name"}
        $hash=$null
        if($decode) {
            $decoderError=$decoderErrors.GetAwaiter().GetResult();$hash=($decoded.GetAwaiter().GetResult()).Trim()
            if($decoder.ExitCode -ne 0 -or $decoderError -or $hash -ne ('SHA256='+$data.decodedReferenceSha256)){throw "Decoded pixels mismatch $name : $hash $decoderError"}
        }
        $results.Add(@{name=$name;decodedHash=$hash;processCpuMs=$probe.TotalProcessorTime.TotalMilliseconds;probe=$data})
        Write-Host "$name : wall=$($data.gpuPathToPacketMs.p50)ms submissions=$($data.commandSubmissions.p50) supplemental=$($data.supplementalCopies)"
        return $data
    } finally {
        foreach($process in @($probe,$decoder)) {if($null -ne $process){if(-not $process.HasExited){$process.Kill()};$process.Dispose()}}
    }
}
try {
    if(-not $BoundsOnly) {
    foreach($shape in @(@(18,34,'noise',0),@(1280,800,'gradient',26),@(1280,800,'noise',26),@(1280,800,'black',26,'burst'))) {
        $sequence=if($shape.Count -gt 4){$shape[4]}else{'alternating'}
        $common=@('--width',"$($shape[0])",'--height',"$($shape[1])",'--pattern',"$($shape[2])",'--qp',"$($shape[3])",'--input','shared-texture','--sequence','alternating','--video-mode','intra','--entropy','gpu','--verification','packet','--encode-sink','memory','--iterations','100','--shader-dir',(Join-Path $ProbeDirectory 'shaders'))
        $common[11]=$sequence
        $label="$($shape[0])x$($shape[1])-$($shape[2])"
        $staged=Invoke-Probe "$label-staged" ($common+@('--packet-readback','staged')) $false
        $combined=Invoke-Probe "$label-combined" ($common+@('--packet-readback','combined')) $false
        $forced=Invoke-Probe "$label-forced" ($common+@('--packet-prefetch-bytes','4','--packet-stdout','on')) $true
        if($staged.firstSixSha256 -ne $combined.firstSixSha256 -or $staged.firstSixSha256 -ne $forced.firstSixSha256){throw "Readback paths changed bitstream: $label"}
        if($staged.commandSubmissions.p50 -ne 2 -or $combined.commandSubmissions.p50 -ne 1 -or $forced.supplementalCopies -ne 100){throw "Unexpected synchronization counts: $label"}
        if($sequence -eq 'burst' -and $combined.supplementalCopies -lt 1){throw 'Noise burst did not exercise adaptive supplemental copy'}
    }
    # 交替执行顺序，区分减少同步等待的效果和APU频率/温度波动。
    foreach($pattern in @('gradient','noise')) {
        for($round=0;$round -lt 3;$round++) {
            $modes=if(($round%2) -eq 0){@('combined','staged')}else{@('staged','combined')}
            foreach($mode in $modes) {
                $arguments=@('--width','1280','--height','800','--pattern',$pattern,'--qp','26','--input','shared-texture','--sequence','alternating','--video-mode','intra','--entropy','gpu','--verification','packet','--encode-sink','memory','--iterations','100','--shader-dir',(Join-Path $ProbeDirectory 'shaders'),'--packet-readback',$mode)
                $null=Invoke-Probe "repeat-$pattern-$round-$mode" $arguments $false
            }
        }
    }
    }
    # 破坏临时shader的容量，验证提前复制不能绕过GPU状态和长度校验。
    foreach($fault in @(@{name='fragment';needle='w.limit=4096'},@{name='slice';needle='w.limit=Capacity'})) {
        $directory=Join-Path $OutputDirectory ('sync-overflow-'+$fault.name)
        New-Item -ItemType Directory -Force $directory|Out-Null
        Copy-Item (Join-Path $ProbeDirectory 'shaders/*.hlsl') $directory -Force
        Copy-Item (Join-Path $ProbeDirectory 'shaders/*.h') $directory -Force
        $source=Join-Path $directory 'packet.hlsl';$text=[IO.File]::ReadAllText($source)
        if(-not $text.Contains($fault.needle)){throw 'Overflow injection marker missing'}
        [IO.File]::WriteAllText($source,$text.Replace($fault.needle,'w.limit=FrameIndex+8'))
        $raw=& (Join-Path $ProbeDirectory 'Dx12ComputeProbe.exe') --width 18 --height 34 --pattern noise --qp 0 --video-mode intra --entropy gpu --verification packet --shader-dir $directory
        $exit=$LASTEXITCODE;$failure=($raw -join "`n")|ConvertFrom-Json
        if($exit -eq 0 -or $failure.success -or $failure.stage -ne 'GPU packet bounds'){throw "Overflow accepted: $($fault.name)"}
    }
    @{success=$true;cases=$results.ToArray();overflowRejected=2;mediaFilesWritten=0} | ConvertTo-Json -Depth 12 | Set-Content $reportPath -Encoding UTF8
} catch {
    @{success=$false;error=$_.Exception.Message;cases=$results.ToArray()} | ConvertTo-Json -Depth 12 | Set-Content $reportPath -Encoding UTF8
    throw
}
