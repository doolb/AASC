param(
    [Parameter(Mandatory=$true)][string]$AllowedUser,
    [string]$Source = (Join-Path $PSScriptRoot '..\tools\SecureCapture\bin\Release\net471\Aasc.SecureCapture.exe')
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '必须以管理员身份运行安装脚本' }
$sid = ([Security.Principal.NTAccount]$AllowedUser).Translate([Security.Principal.SecurityIdentifier]).Value
if ($sid -eq 'S-1-5-18') { throw '允许账户必须是交互用户' }
$sourceFile = (Resolve-Path -LiteralPath $Source).ProviderPath
$directory = Join-Path $env:ProgramFiles 'AASCSecureCapture'
$target = Join-Path $directory 'Aasc.SecureCapture.exe'
$serviceName = 'AascSecureCapture'
$existing = Get-CimInstance Win32_Service -Filter "Name='$serviceName'"
if ($existing -and $existing.PathName.Trim('"') -ne $target) { throw "现有同名服务的程序路径不匹配，拒绝覆盖: $($existing.PathName)" }

# 检查目标及全部祖先，拒绝联接和重解析点，避免 SYSTEM 加载可替换目录。
$part = $directory
while ($part) {
    if (Test-Path -LiteralPath $part) {
        if (((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "目标路径含重解析点: $part" }
    }
    $parent = Split-Path -Parent $part
    if (-not $parent -or $parent -eq $part) { break }
    $part = $parent
}
if (Test-Path -LiteralPath $target) {
    if (((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw '服务程序不能是重解析点' }
}
if (Test-Path -LiteralPath $directory) {
    $unexpected = @(Get-ChildItem -LiteralPath $directory -Force | Where-Object { $_.Name -ne 'Aasc.SecureCapture.exe' })
    if ($unexpected.Count -gt 0) { throw '服务目录存在非预期文件，拒绝加载可能被替换的依赖' }
}
New-Item -ItemType Directory -Force -Path $directory | Out-Null
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($grant in @(@('S-1-5-18','FullControl'), @('S-1-5-32-544','FullControl'), @('S-1-5-32-545','ReadAndExecute'))) {
    $rule = New-Object Security.AccessControl.FileSystemAccessRule ([Security.Principal.SecurityIdentifier]$grant[0], $grant[1], 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $directory -AclObject $acl
if ($existing -and $existing.State -ne 'Stopped') { Stop-Service -Name $serviceName -ErrorAction Stop }
Copy-Item -LiteralPath $sourceFile -Destination $target -Force
& icacls.exe $target /reset | Out-Null
if ($LASTEXITCODE -ne 0) { throw '无法设置服务程序文件 ACL' }
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $sourceFile).Hash -ne (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash) { throw '服务程序复制校验失败' }
$key = 'HKLM:\SOFTWARE\AASC\SecureCapture'
New-Item -Path $key -Force | Out-Null
$registryAcl = New-Object Security.AccessControl.RegistrySecurity
$registryAcl.SetAccessRuleProtection($true, $false)
foreach ($grantSid in @('S-1-5-18','S-1-5-32-544')) {
    $rule = New-Object Security.AccessControl.RegistryAccessRule ([Security.Principal.SecurityIdentifier]$grantSid, 'FullControl', 'ContainerInherit', 'None', 'Allow')
    $registryAcl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $key -AclObject $registryAcl
New-ItemProperty -Path $key -Name AllowedSid -Value $sid -PropertyType String -Force | Out-Null
if (-not $existing) {
    New-Service -Name $serviceName -BinaryPathName ('"' + $target + '"') -DisplayName 'AASC Secure Capture' -StartupType Automatic | Out-Null
} else {
    & sc.exe config $serviceName obj= LocalSystem start= auto | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '无法设置 SYSTEM 服务账户' }
}
Start-Service -Name $serviceName
(Get-Service -Name $serviceName).WaitForStatus('Running', [TimeSpan]::FromSeconds(10))
Write-Output "已启动 $serviceName，允许 SID $sid"
