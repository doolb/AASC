# SSH 会话管理子项目（`sshl` / `sshld`）

基于 **.NET Framework 4.0（`net40`）** 的纯控制台 SSH 会话管理程序，分为应用端 `sshl` 与服务端 `sshld`。

## 核心边界

- **纯控制台程序**：`sshl` 与 `sshld` 均不使用 WinForms、WPF 或 Web UI。
- **零网络端口、零应用层认证**：`sshl` 与 `sshld` 仅通过本机 Windows 命名管道（`\\.\pipe\sshld-<管道名>`）通信，由 Windows 内核按当前登录用户 SID 的 `PipeSecurity` 完成隔离；不监听任何 TCP/UDP 端口，无需 TLS 证书、控制端 Token 或 `.session` 文件。
- **严格组件隔离**：`sshl` 只能连接本机 `sshld` 命名管道，禁止直接连接远程 SSH 主机；只有 `sshld` 可经由 `SshAdapter` 调用受控系统 `ssh` 命令发起远程 SSH 连接。
- **零第三方运行时依赖**：不使用 `SSH.NET` 或第三方 JSON 库，依赖 `.NET Framework 4.0` BCL 与系统 OpenSSH 客户端（如 `C:\Windows\System32\OpenSSH\ssh.exe`）。
- **首版范围**：支持 Raw + VT100 交互式 Shell 与结构化 `exec`，不包含 SFTP。

## 最简用法（本机命名管道，无网络端口、无需认证）

### 终端 1：启动服务端 `sshld`（先登录远程 SSH，登录成功后才创建本机命名管道）

```powershell
# 管道名可为任意字母或数字（如 dev 或 2233），默认远程 SSH 端口 22
# 支持 localhost / 环回端口转发目标（如 sshld.exe dev -p 212 as@localhost）
sshld.exe dev -p 22 root@192.168.1.10

# 可选参数：-i <私钥路径>  --password  --known-hosts <路径>  --host-key <SHA256:...>  --deny-loopback
```

### 终端 2：运行应用端 `sshl`（参数习惯与 `ssh` 一致，无需认证）

```powershell
sshl.exe dev                           # 直接进入 Raw + VT100 交互式 Shell（支持 Tab/方向键/Ctrl+C/vim/自动缩放；回车后 ~. 断开，~m 切回命令模式）
sshl.exe -p dev                        # 同上（兼容 ssh -p 习惯，也支持数字管道名如 sshl.exe -p 2233）
sshl.exe dev uname -a                  # 直接执行单次远程命令并透传远端退出码
sshl.exe -p dev -T ls -la /tmp         # 命令后的参数（如 -la）原样作为结构化参数透传
sshl.exe dev --cmd                     # 进入 sshl> 多会话管理命令模式（list/open/exec/resize/close/ping/quit）
```

## 完整配置文件模式（多目标/ACL/DPAPI）

```powershell
# 1. 使用 Windows DPAPI 加密保存目标 SSH 凭据
sshld.exe --dpapi-save .\dpapi-store app-key publickey_file C:\keys\app_ed25519

# 2. 参考 docs/server-config.example.json 准备配置（配置 pipeName）后启动服务端
sshld.exe --config .\server-config.json

# 3. 连接指定命名管道与目标
sshl.exe dev --target app-01
```

## 编译与测试

```powershell
dotnet build subproject/ssh-session/SshSession.sln -c Release

# 直接运行全部 13 类自动化测试（无需任何网络端口或临时证书）
& subproject\ssh-session\tests\SshSession.Tests\bin\Release\net40\SshSession.Tests.exe
```
