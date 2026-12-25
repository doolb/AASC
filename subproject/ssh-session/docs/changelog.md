# SSH 会话管理变更日志

### 核心实现与测试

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
