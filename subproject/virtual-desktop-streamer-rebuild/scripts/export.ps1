#Requires -Version 5.1
param(
    [string]$InputExe = "",
    [string]$OutputDir = "",
    [string]$DnSpyConsole = "D:\AASC\Tools\dnSpyEx-6.6.0\dnSpy.Console.exe",
    [string]$DependencyDir = $env:VD_STREAMER_DEPENDENCIES,
    [switch]$Clean
)

$ErrorActionPreference = "Stop"
# 优先使用调用方指定的依赖目录，自动匹配只接受唯一的同版本副本。
if ([string]::IsNullOrWhiteSpace($DependencyDir)) {
    $choices = @(Get-ChildItem -LiteralPath 'Z:\' -Directory -Filter 'VirtualDesktop_1.34.19.0_*' |
        ForEach-Object { Join-Path $_.FullName 'Virtual Desktop Streamer' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Container })
    if ($choices.Count -ne 1) { throw '请用 -DependencyDir 或 VD_STREAMER_DEPENDENCIES 指定唯一依赖目录' }
    $DependencyDir = $choices[0]
}
$rootDir = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($InputExe)) {
    $InputExe = Join-Path $rootDir "artifacts\normalized\VirtualDesktop.Streamer.preprocessed.exe"
}
if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $OutputDir = Join-Path $rootDir "artifacts\decompiled\dnspy-sdk"
}

if (-not (Test-Path $DnSpyConsole)) { throw "找不到 dnSpy.Console.exe: $DnSpyConsole" }
if (-not (Test-Path $InputExe)) { throw "找不到输入程序集: $InputExe" }

if (Test-Path $OutputDir) {
    if ($Clean) {
        $resolvedRoot = (Resolve-Path (Join-Path $rootDir "artifacts\decompiled") -ErrorAction SilentlyContinue)
        if ($resolvedRoot -and $OutputDir.StartsWith($resolvedRoot.Path, [System.StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -Recurse -Force $OutputDir
        } else {
            throw "安全保护：仅允许清理 artifacts\decompiled 下的目录: $OutputDir"
        }
    } else {
        throw "输出目录已存在（请加 -Clean 或指定新目录）: $OutputDir"
    }
}

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

$asmPaths = @($DependencyDir)
$fwDir = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
if (Test-Path $fwDir) { $asmPaths += $fwDir }
$wpfDir = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"
if (Test-Path $wpfDir) { $asmPaths += $wpfDir }
$asmPathArg = ($asmPaths -join ";")

Write-Host "[export.ps1] 使用 dnSpy.Console.exe 导出工程..."
Write-Host "  Input : $InputExe"
Write-Host "  Output: $OutputDir"
Write-Host "  Paths : $asmPathArg"

$sw = [System.Diagnostics.Stopwatch]::StartNew()
& $DnSpyConsole --sdk-project --no-sln --asm-path $asmPathArg -o $OutputDir $InputExe
$exitCode = $LASTEXITCODE
$sw.Stop()

if ($exitCode -ne 0) {
    throw "dnSpy.Console.exe 退出码: $exitCode"
}

$csCount = (Get-ChildItem $OutputDir -Recurse -Filter "*.cs" -File).Count
$xamlCount = (Get-ChildItem $OutputDir -Recurse -Filter "*.xaml" -File).Count
$resxCount = (Get-ChildItem $OutputDir -Recurse -Filter "*.resx" -File).Count
Write-Host "[export.ps1] 导出完成! 耗时: $([Math]::Round($sw.Elapsed.TotalSeconds, 1))s | .cs=$csCount, .xaml=$xamlCount, .resx=$resxCount"
