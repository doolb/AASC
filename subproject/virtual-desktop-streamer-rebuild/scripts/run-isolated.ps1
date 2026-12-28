#Requires -Version 5.1
param(
    [string]$RebuiltOutDir = "",
    [string]$OriginalInstallDir = "C:\Program Files\Virtual Desktop Streamer",
    [string]$PatchedBundleDir = "",
    [string]$IsolatedRunDir = "D:\Temp\vd-streamer-rebuild-run",
    [switch]$SignWithDevCert,
    [switch]$Launch
)

$ErrorActionPreference = "Stop"
$rootDir = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($RebuiltOutDir)) {
    $RebuiltOutDir = Join-Path $rootDir "src\VirtualDesktop.Streamer\bin\Release\net471"
}
if ([string]::IsNullOrWhiteSpace($PatchedBundleDir)) {
    $PatchedBundleDir = Join-Path $rootDir "artifacts\original\patched-latest"
}

$rebuiltExe = Join-Path $RebuiltOutDir "VirtualDesktop.Streamer.exe"
if (-not (Test-Path $rebuiltExe)) { throw "找不到重编译产物: $rebuiltExe" }
if (-not (Test-Path $OriginalInstallDir)) { throw "找不到原版运行依赖目录: $OriginalInstallDir" }

# 严禁覆盖生产目录
if ($IsolatedRunDir -like "C:\Program Files\Virtual Desktop Streamer*") {
    throw "安全保护：严禁操作生产安装目录!"
}

Write-Host "[run-isolated.ps1] 准备隔离运行目录: $IsolatedRunDir"
if (Test-Path $IsolatedRunDir) { Remove-Item -Recurse -Force $IsolatedRunDir }
New-Item -ItemType Directory -Force -Path $IsolatedRunDir | Out-Null

# 复制原生组件与运行依赖（排除生产 EXE 与 Updater，防止混淆或触发线上自动更新覆盖生产目录）
Get-ChildItem $OriginalInstallDir | Where-Object {
    $_.Name -notlike "VirtualDesktop.Streamer*.exe" -and $_.Name -notin @("Updater.exe", "Updater.ini")
} | ForEach-Object {
    Copy-Item $_.FullName -Destination $IsolatedRunDir -Recurse -Force
}

# 叠加最新构建的 Plugin.Host 与 Plugin.Sdk（如存在）
if (Test-Path $PatchedBundleDir) {
    foreach ($dll in @("Aasc.Streamer.Plugin.Host.dll", "Aasc.Streamer.Plugin.Sdk.dll")) {
        $src = Join-Path $PatchedBundleDir $dll
        if (Test-Path $src) {
            Copy-Item $src -Destination $IsolatedRunDir -Force
            Write-Host "[run-isolated.ps1] 已同步最新插件宿主组件: $dll"
        }
    }
}

# 复制本次重编译的 EXE 及所有配套托管依赖 DLL
Get-ChildItem $RebuiltOutDir -File | Where-Object { $_.Extension -in ".exe", ".dll", ".config", ".pdb" } | ForEach-Object {
    Copy-Item $_.FullName -Destination $IsolatedRunDir -Force
}

$targetExe = Join-Path $IsolatedRunDir "VirtualDesktop.Streamer.exe"

if ($SignWithDevCert) {
    $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object { $_.Subject -eq 'CN=AASC Local Dev Rebuild' } | Select-Object -First 1
    if (-not $cert) { throw "未找到本机开发代码签名证书: CN=AASC Local Dev Rebuild" }
    $sig = Set-AuthenticodeSignature -FilePath $targetExe -Certificate $cert -HashAlgorithm SHA256
    if ($sig.Status -ne 'Valid') { throw "Authenticode 签名校验失败: $($sig.Status) $($sig.StatusMessage)" }
    Write-Host "[run-isolated.ps1] 本地开发签名通过: $($cert.Thumbprint)"
}

$hash = (Get-FileHash $targetExe -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "[run-isolated.ps1] 隔离目录就绪: $targetExe (SHA256=$hash)"

if ($Launch) {
    Write-Host "[run-isolated.ps1] 启动隔离实例..."
    Start-Process -FilePath $targetExe -WorkingDirectory $IsolatedRunDir
}
