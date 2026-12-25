# SSH 会话管理子项目（`sshl` / `sshld`）

基于 **.NET Framework 4.0（`net40`）** 的纯控制台 SSH 会话管理程序，分为应用端 `sshl` 与服务端 `sshld`。

## 核心边界

- **纯控制台程序**：`sshl` 与 `sshld` 均不使用 WinForms、WPF 或 Web UI。
- **严格网络隔离**：`sshl` 只能通过 TLS 1.2 连接 `sshld`，禁止直接连接远程 SSH 主机；只有 `sshld` 可经由 `SshAdapter` 调用受控系统 `ssh` 命令发起远程 SSH 连接。
- **零第三方运行时依赖**：不使用 `SSH.NET` 或第三方 JSON 库，依赖 `.NET Framework 4.0` BCL 与系统 OpenSSH 客户端（如 `C:\Windows\System32\OpenSSH\ssh.exe`）。
- **首版范围**：支持交互式 Shell 与结构化 `exec`，不包含 SFTP。

## 最简用法（本机推荐）

### 终端 1：启动服务端 `sshld`（先登录远程 SSH，登录成功后才开启本机服务）

```powershell
# 默认远程 SSH 端口 22；自动查找 ~/.ssh/id_ed25519 或 id_rsa；如用密码可加 --password 隐藏输入
# 支持 localhost / 环回端口转发目标（如 sshld.exe 22443 -p 212 as@localhost）
sshld.exe 22443 -P 22 root@192.168.1.10

# 可选参数：-i <私钥路径>  --password  --known-hosts <路径>  --host-key <SHA256:...>  --deny-loopback
```

### 终端 2：运行应用端 `sshl`（无需手工登录，参数与 `ssh` 一致）

```powershell
sshl.exe 22443                         # 直接进入 Raw + VT100 交互式 Shell（支持 Tab/方向键/Ctrl+C/vim/自动缩放；回车后 ~. 断开，~m 切回命令模式）
sshl.exe -p 22443                      # 同上
sshl.exe 22443 uname -a                # 直接执行单次远程命令并透传远端退出码
sshl.exe -p 22443 -T ls -la /tmp       # 命令后的参数（如 -la）原样作为结构化参数透传
sshl.exe 22443 --cmd                   # 进入 sshl> 管理命令模式（list/open/exec/resize/close/ping/quit）
```

> 说明：本机快速模式仍强制使用 **TLS 1.2** 与 **证书 SHA-256 指纹固定**，连接描述文件经当前用户 Windows DPAPI 加密写入 `%LOCALAPPDATA%\sshld\port-<端口>.session`，`sshld` 退出时自动覆写删除。

## 完整配置文件模式（多目标/ACL/DPAPI）

```powershell
# 1. 使用 Windows DPAPI 加密保存目标 SSH 凭据
sshld.exe --dpapi-save .\dpapi-store app-key publickey_file C:\keys\app_ed25519

# 2. 参考 docs/server-config.example.json 准备配置后启动服务端
sshld.exe --config .\server-config.json

# 3. 显式指定证书指纹与客户端身份连接
sshl.exe --host 127.0.0.1 --port 22443 --cert-sha256 <服务端证书SHA256> --client-id ops-cli
```

## 编译与测试

```powershell
dotnet build subproject/ssh-session/SshSession.sln -c Release

# 运行全部 12 类自动化测试（临时创建本地自签 TLS 1.2 测试证书并在结束后自动删除）
$c = New-SelfSignedCertificate -DnsName '127.0.0.1' -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddDays(1)
try {
    $env:SSHLD_TEST_CERT_THUMBPRINT = $c.Thumbprint
    & subproject\ssh-session\tests\SshSession.Tests\bin\Release\net40\SshSession.Tests.exe
} finally {
    Remove-Item -Path ("Cert:\CurrentUser\My\" + $c.Thumbprint) -Force -ErrorAction SilentlyContinue
    Remove-Item Env:\SSHLD_TEST_CERT_THUMBPRINT -ErrorAction SilentlyContinue
}
```
