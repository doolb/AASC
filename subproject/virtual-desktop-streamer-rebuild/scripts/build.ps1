#Requires -Version 5.1
param(
    [string]$Csproj = "",
    [string]$Round = "win-build",
    [string]$DotnetExe = "C:\Program Files\dotnet\dotnet.exe"
)

$ErrorActionPreference = "Stop"
$rootDir = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Csproj)) {
    $Csproj = Join-Path $rootDir "src\VirtualDesktop.Streamer\VirtualDesktop.Streamer.csproj"
}
if (-not (Test-Path $DotnetExe)) {
    $cmd = Get-Command dotnet -ErrorAction SilentlyContinue
    if ($cmd) { $DotnetExe = $cmd.Source } else { throw "找不到 dotnet.exe: $DotnetExe" }
}

$logsDir = Join-Path $rootDir "artifacts\logs"
New-Item -ItemType Directory -Force -Path $logsDir | Out-Null
$logFile = Join-Path $logsDir "build-$Round.log"

Write-Host "[build.ps1] Windows 本机构建 ($Round): $Csproj"
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$prevPref = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& $DotnetExe build $Csproj -c Release -v:minimal --no-incremental 2>&1 | Tee-Object -FilePath $logFile
$exitCode = $LASTEXITCODE
$ErrorActionPreference = $prevPref
$sw.Stop()
Write-Host "[build.ps1] 完成: exit=$exitCode, 耗时=$([Math]::Round($sw.Elapsed.TotalSeconds, 1))s, 日志=$logFile"
exit $exitCode
