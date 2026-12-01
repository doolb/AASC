param(
    [string]$ProbeDirectory,
    [string]$OutputDirectory,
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
    $results = New-Object 'System.Collections.Generic.List[object]'
    foreach ($case in $cases) {
        Write-Host "Testing $($case.name) $($case.width)x$($case.height)"
        $arguments = @('--width', "$($case.width)", '--height', "$($case.height)", '--pattern', $case.pattern,
            '--iterations', "$Iterations", '--shader-dir', (Join-Path $ProbeDirectory 'shaders'))
        if ($Adapter -ge 0) { $arguments += @('--adapter', "$Adapter") }
        if ($case.name -eq 'minimum') { $arguments += @('--dump-prefix', (Join-Path $OutputDirectory 'minimum')) }
        $raw = & $executable @arguments
        $exit = $LASTEXITCODE
        $raw | Set-Content -LiteralPath (Join-Path $OutputDirectory "$($case.name).json") -Encoding UTF8
        $report = ($raw -join "`n") | ConvertFrom-Json
        if ($exit -ne 0 -or -not $report.success) { throw "GPU case failed: $($case.name); $raw" }
        if ($report.adapter.software -or $report.scope -ne 'compute-kernels-only-no-video-bitstream') { throw 'Invalid GPU provenance' }
        if ($report.colorMismatches -ne 0 -or $report.transformMismatches -ne 0 -or
            $report.verifiedIterations -ne ($Iterations + 5) -or $report.uploadSubmitReadbackMs.samples.Count -ne $Iterations) {
            throw "Invalid verification report: $($case.name)"
        }
        $results.Add(@{ name = $case.name; report = $report })
    }
    $minimumPixels = [IO.File]::ReadAllBytes((Join-Path $OutputDirectory 'minimum.i420'))
    if (($minimumPixels -join ',') -ne '63,173,32,235,128,128') { throw 'I420 dump differs from known answer' }
    $minimumCoefficients = [IO.File]::ReadAllBytes((Join-Path $OutputDirectory 'minimum.coefficients.i32le'))
    if ($minimumCoefficients.Length -ne 64 -or @($minimumCoefficients | Where-Object { $_ -ne 0 }).Count -ne 0) {
        throw 'Transform dump differs from known zero block'
    }
    # 黑盒错误用例须非零退出并返回失败JSON，不能误当成可工作的CPU回退。
    $negativeCases = @(
        @{ name='odd-width'; args=@('--width','3') },
        @{ name='zero-height'; args=@('--height','0') },
        @{ name='too-large'; args=@('--width','4096','--height','4096') },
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
    $summary = @{ success=$true; scope='compute-kernels-only-no-video-bitstream'; timestamp=(Get-Date).ToString('o');
        operatingSystem=$os; videoControllers=$gpu; manifest=$manifest; cases=$results.ToArray(); negativeCases=$negativeCases.Count }
    $summary | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    Write-Host "Passed $($results.Count) GPU cases and $($negativeCases.Count) negative cases. No video bitstream generated."
} catch {
    if ($reportPath) {
        @{ success=$false; stage='suite'; error=$_.Exception.Message } | ConvertTo-Json |
            Set-Content -LiteralPath $reportPath -Encoding UTF8
    }
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
