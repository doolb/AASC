# SSH 会话管理变更日志

### 核心实现与测试

- ✅ [2026-12-25] 为 `sshld` 命名管道增加本机沙盒兼容 ACL 与 Low Mandatory Label（支持 Low Integrity / AppContainer / Restricted Token 沙盒内的 `sshl` 直接连接，同时显式拒绝 `NETWORK` 远程访问）。
  - 修改 `src/Sshld.Server/Transport/ControlServer.cs`、`Config/ServerConfig.cs`、`Config/QuickStartOptions.cs`：新增 `BuildPipeDaclSddl`（显式拒绝 `NETWORK` `S-1-5-2`，默认放行当前用户 + 本机 `WD` / `S-1-15-2-1` / `S-1-15-2-2` 读写）并通过 `advapi32.dll` `SetSecurityInfo(..., LABEL_SECURITY_INFORMATION, ...)` 设置 `S:(ML;;NW;;;LW)`；支持 `--strict-acl` / `allowSandboxClients=false` 收紧为仅当前用户。
  - 在 `tests/SshSession.Tests/Program.cs` 补充沙盒/严格管道 ACL SDDL 校验，全量编译 0 警告 0 错误，`SshSession.Tests.exe` 13/13 PASS；同步更新 `docs/design/ssh-session.md`、`docs/spec/ssh-session.md`。
- ✅ [2026-12-25] 将 `sshld` ↔ `sshl` 通信完全迁移为 Windows 本机命名管道（`\\.\pipe\sshld-<管道名>`），彻底移除 TCP 网络端口、TLS 证书、控制端 Token 认证与 `%LOCALAPPDATA%\sshld\*.session` 文件，保持 `sshl` 参数与 `ssh` 一致。
  - 删除 `src/Shared.Contracts/Security/LocalSessionFile.cs`、`tests/SshSession.Tests/TestHelpers/SelfSignedCertFactory.cs`；在 `src/Shared.Contracts/Protocol/ProtocolConstants.cs` 新增 `NormalizePipeName` 校验与规范化。
  - 修改 `src/Sshld.Server/Transport/ControlServer.cs`、`ControlConnection.cs`、`Config/ServerConfig.cs`、`Config/QuickStartOptions.cs`、`Program.cs`：使用 `NamedPipeServerStream`（`PipeOptions.Asynchronous` + 仅当前用户 SID `PipeSecurity` ACL），零网络端口、无需应用层 `auth`，保留前置远程 SSH 登录验证门禁与 HostKey/防 SSRF 校验。
  - 修改 `src/Sshl.App/Transport/ControlClient.cs`、`Program.cs`：使用 `NamedPipeClientStream` 直连本机管道，保留类 `ssh` 命令行用法（`sshl <管道名>`、`sshl -p <管道名>`、`sshl <管道名> <命令> [参数...]`、`sshl -p <管道名> -T <命令>`、`sshl <管道名> --cmd`）。
  - 更新 `tests/SshSession.Tests/Program.cs` 全部 13 类测试为命名管道模式，使用本机 `csc.exe` 全量 Release 编译 0 警告 0 错误，`SshSession.Tests.exe` 13/13 PASS（零网络端口、零临时证书）；同步更新 `docs/design/ssh-session.md`、`docs/spec/ssh-session.md`、`docs/server-config.example.json` 与 `README.md`。
- ✅ [2026-12-25] 修复 ConPTY 交互式 Shell 无输出（黑屏无提示符）问题，并提前激活客户端 Raw + VT100 模式。
  - 修改 `src/SshAdapter/NativeProcessSupport.cs`：新增 `BuildConPtyCreationFlags`，在 `ConPtyProcess.Start` 的 `CreateProcessW` 标志中移除 `CREATE_NO_WINDOW`（仅保留 `EXTENDED_STARTUPINFO_PRESENT` 及按需 `CREATE_UNICODE_ENVIRONMENT`），修复子进程无法连接伪控制台导致 0 字节输出的问题。
  - 修改 `src/Sshl.App/ConsoleUi/ConsoleShellHost.cs`：直连交互式 Shell 时在 `session.open` 前提前进入 Raw + VT100 模式（失败时自动恢复），确保远端首批提示符与 ANSI 序列到达时终端已就绪。
  - 在 `tests/SshSession.Tests/Program.cs` 补充 ConPTY 创建标志校验，使用本机 `csc.exe` 全量 Release 编译 0 警告 0 错误，`SshSession.Tests.exe` 13/13 PASS；同步更新 `docs/spec/ssh-session.md`。
- ✅ [2026-12-25] 将 `sshl` 交互式 Shell 升级为 Raw + VT100 原始终端模式，交互体验对齐普通 OpenSSH 客户端。
  - 新增 `src/Sshl.App/ConsoleUi/NativeConsoleTerminal.cs`（Win32 Raw + VT100 控制台模式封装、`CancelIoEx` 退出唤醒与 `EscapeSequenceFilter` 回车后转义过滤器，零第三方依赖，退出自动恢复原控制台模式与代码页）。
  - 修改 `src/Sshl.App/ConsoleUi/ConsoleShellHost.cs`、`src/Sshl.App/Program.cs`：由行缓冲 `Console.ReadLine()` 改为实时逐键/VT100 字节透传（支持 `Tab` 补全、方向键、`Ctrl+C`/`Ctrl+D`、`vim`/`top`/`less` 等全屏 TUI、无双重回显）；后台自动监听窗口尺寸变化并同步 `shell.resize`；直连 Shell 模式（`sshl <端口>`）去掉多余开场提示并在远端 Shell 结束或断连时自动退出 `sshl`；支持 OpenSSH 风格回车后 `~.`（断开）、`~m`（切回 `sshl>` 命令模式）、`~c`（关闭会话）、`~~`（字面 `~`）。
  - 新增 `tests/SshSession.Tests/Program.cs` 第 13 类测试，使用本机 `csc.exe` 全量 Release 编译 0 警告 0 错误，`SshSession.Tests.exe` 13/13 PASS；同步更新 `docs/design/ssh-session.md`、`docs/spec/ssh-session.md` 与 `README.md`。
- ✅ [2026-12-25] 使用本机 `.NET Framework 4.0` 编译器（`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` 4.8.9221.0）完成全量 Release 编译与自动化测试验证（纯构建，无代码变更）。
  - 编译产物：`src/Shared.Contracts/bin/Release/net40/Shared.Contracts.dll`、`src/SshAdapter/bin/Release/net40/SshAdapter.dll`、`src/Sshld.Server/bin/Release/net40/sshld.exe`、`src/Sshl.App/bin/Release/net40/sshl.exe`、`tests/SshSession.Tests/bin/Release/net40/SshSession.Tests.exe`（在各项目 `obj/Release/net40/Net40AssemblyAttributes.cs` 注入标准 `TargetFrameworkAttribute(".NETFramework,Version=v4.0")`）。
  - 验证结果：5 个工程全部 0 警告 0 错误编译通过，`SshSession.Tests.exe` 12/12 PASS（临时测试证书已自动清理）。
- ✅ [2026-12-25] 本机极简快速启动模式默认放开服务端显式指定的环回目标（如 `as@localhost`）。
  - 修改 `src/Sshld.Server/Config/QuickStartOptions.cs`、`src/Sshld.Server/Program.cs`：`QuickStartOptions.AllowLoopback` 默认改为 `true`（新增可选 `--deny-loopback`，仍拦截 `169.254.0.0/16` 等云元数据网段；`--config` 多目标模式默认保持禁止环回）。
  - 修改 `tests/SshSession.Tests/Program.cs` 并验证 `dotnet build -c Release` 0 警告 0 错误、`SshSession.Tests.exe` 12/12 PASS；同步更新 `docs/design/ssh-session.md`、`docs/spec/ssh-session.md`、`docs/task/20261225_ssh会话管理程序设计.md` 与 `README.md`。
- ✅ [2026-12-25] 新增本机极简快速启动模式（`sshld` 前置远程 SSH 登录成功后再开服，`sshl` 免手工登录并支持类 `ssh` 参数）。
  - `src/Shared.Contracts/Shared.Contracts.csproj`、`src/Shared.Contracts/Security/LocalSessionFile.cs`：新增当前用户 ACL + Windows DPAPI 加密本机连接描述文件（`%LOCALAPPDATA%\sshld\port-<端口>.session`，支持 `SSHLD_STATE_DIR` 覆盖，退出自动覆写删除）。
  - `src/Sshld.Server/Config/QuickStartOptions.cs`、`src/Sshld.Server/Config/ServerConfig.cs`、`src/Sshld.Server/Security/CredentialStore.cs`、`src/Sshld.Server/Program.cs`：支持 `sshld <本机端口> [-P|-p <SSH端口>] <帐号>@<地址>`，先完成主机指纹与远程 SSH 登录预检（失败即清零凭据退出、不开启端口），登录成功后自动准备本机 TLS 1.2 证书与 `inmem:` 内存凭据并开启 `127.0.0.1:<端口>`。
  - `src/Sshl.App/Program.cs`、`src/Sshl.App/ConsoleUi/ConsoleShellHost.cs`：支持 `sshl <端口>`、`sshl -p <端口>`、`sshl <端口> <命令> [参数...]`、`sshl -p <端口> -T <命令> [参数...]`、`sshl <端口> --cmd`，自动解密本机 DPAPI session 文件免手工登录，单次命令流式输出 `stdout`/`stderr` 并透传远端 `exitCode`。
  - `tests/SshSession.Tests/Program.cs`：新增第 12 类测试并全量验证通过（`dotnet build -c Release` 0 警告 0 错误，`SshSession.Tests.exe` 12/12 PASS，`sshld.exe --help` / `sshl.exe --help` 正常）。
  - 同步更新 `docs/design/ssh-session.md`、`docs/spec/ssh-session.md`、`docs/task/20261225_ssh会话管理程序设计.md`、`docs/todo.md` 与 `README.md`。
- ✅ [2026-12-25] 完成 `.NET Framework 4.0` 纯控制台 SSH 会话管理子项目首版实现与全量自动化测试。
  - 新增解决方案与 4 个 `net40`（`LangVersion=4`、零第三方运行时依赖）核心工程：
    - `SshSession.sln`、`.gitignore`、`README.md`、`docs/server-config.example.json`
    - `src/Shared.Contracts/`：`ProtocolConstants.cs`、`ControlEnvelope.cs`、`StrictJsonCodec.cs`、`FrameCodec.cs`、`LogRedactor.cs`、`CryptoHelper.cs`（纯 BCL 4.0 实现 4 字节网络字节序长度前缀帧 + UTF-8 JSON 严格校验与日志脱敏）
    - `src/SshAdapter/`：`ISshAdapter.cs`、`HostKeyVerifier.cs`、`PosixCommandFormatter.cs`、`Win32ArgvFormatter.cs`、`NativeProcessSupport.cs`、`AskPassPipeServer.cs`、`CliSshAdapter.cs`（仅由 `Sshld.Server` 引用；基于系统 `ssh.exe` 命令，不使用 `SSH.NET`；含前置 SHA-256 指纹与隔离 `known_hosts`、ConPTY 原生缩放 + 管道回退、Windows Job Object 子进程回收及一次性本机命名管道 `SSH_ASKPASS`）
    - `src/Sshld.Server/`（`sshld.exe`）：`Program.cs`、`Config/ServerConfig.cs`、`Security/AuditLogger.cs`、`Security/AclAuthorizer.cs`、`Security/OutboundTargetPolicy.cs`、`Security/CredentialStore.cs`、`Runtime/RequestDeduplicator.cs`、`Runtime/BoundedOutputQueue.cs`、`Runtime/SessionManager.cs`、`Handlers/MessageDispatcher.cs`、`Transport/ControlConnection.cs`、`Transport/ControlServer.cs`（强制 TLS 1.2 无明文降级、支持 PFX 与系统证书存储指纹、映射表消息分发无大段 `if/else-if`、DPAPI/Credential Manager + 显式开关 `dev:` 凭据、防 SSRF、背压保护、心跳与断线全量清理）
    - `src/Sshl.App/`（`sshl.exe`）：`Program.cs`、`Transport/ControlClient.cs`、`Transport/ServerEventDispatcher.cs`、`ConsoleUi/ConsoleShellHost.cs`（纯控制台命令模式与交互式 Shell 模式，严格隔离远程 SSH 代码与 `SshAdapter`）
  - 新增 `tests/SshSession.Tests/`（`Program.cs`、`TestHelpers/FakeSshAdapter.cs`、`TestHelpers/SelfSignedCertFactory.cs`）。
  - 验证结果：
    - `dotnet build subproject/ssh-session/SshSession.sln -c Release` 编译通过（0 警告、0 错误，`TargetFramework=net40`）；
    - `SshSession.Tests.exe` 全部 11/11 类测试通过（帧编解码、JSON/重放窗、`requestId` 去重、ACL/防 SSRF/防明文降级、主机指纹与 `ssh` CLI 参数安全、UTF-8 分块与 `sequence`、背压与最大帧拦截、exec 超时/取消/非零退出码/防注入、断连与心跳超时会话清理、日志脱敏与 DPAPI/`dev:` 策略、`net40` 与 `Sshl.App` 依赖隔离检查）；
    - `sshl.exe --help` 与 `sshld.exe --help` 命令行运行验证通过，输出目录确认零第三方运行时 DLL；
    - 全程未修改主工程服务、未覆盖工作区已有改动、未连接外部未知 SSH 主机。

### 设计阶段

- ✅ [2026-12-25] 完成 SSH 会话管理程序首版设计。
  - 新增 `docs/design/ssh-session.md`：应用端 `sshl`、服务端 `sshld`、控制协议、安全边界、目录结构与首版范围。
  - 新增 `docs/spec/ssh-session.md`：连接、鉴权、打开会话、shell/exec、清理和测试伪代码。
  - 新增 `docs/task/20261225_ssh会话管理程序设计.md` 与 `docs/todo.md`。
  - 本阶段未创建代码、未安装依赖、未建立远程 SSH 连接。
- ✅ [2026-12-25] 完成第一阶段“纯控制台 + net40 + 无 SFTP”需求调整与方案细化。
  - 更新 `docs/design/ssh-session.md`、`docs/spec/ssh-session.md`、`docs/task/20261225_ssh会话管理程序设计.md` 与 `docs/todo.md`。
- ✅ [2026-12-25] 按用户要求移除 `SSH.NET` 依赖，改为由 `SshAdapter` 封装受控系统 `ssh` 命令。
  - 离线验证本机 `C:\Windows\System32\OpenSSH\ssh.exe`（OpenSSH 9.5p2）支持 `StrictHostKeyChecking=yes`、`BatchMode=yes`、`GlobalKnownHostsFile=none`、`IdentitiesOnly=yes`。
  - 更新 `docs/design/ssh-session.md`、`docs/spec/ssh-session.md`、`docs/task/20261225_ssh会话管理程序设计.md` 与 `docs/todo.md`。
