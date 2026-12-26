# SSH 会话管理子项目设计

## 1. 目标与边界

本子项目位于 `subproject/ssh-session/`，提供一个基于 **.NET Framework 4.0（`net40`）** 的纯控制台 SSH 会话管理程序，拆分为应用端和服务端两个独立控制台进程：

- `sshl`（`Sshl.App`）：纯控制台应用端/控制端，**只通过本机 Windows 命名管道连接 `sshld`**，负责控制台交互、目标/会话查询、交互式终端收发、结构化命令执行、终端尺寸同步与会话关闭；**严禁**直接发起任何远程 SSH 网络连接或调用本机 `ssh` 命令。
- `sshld`（`Sshld.Server`）：纯控制台服务端守护程序，负责本机命名管道监听（内核同用户 SID ACL 隔离，不监听任何 TCP/UDP 网络端口，无需应用层认证）、目标 ACL、凭据解析、SSH 会话生命周期管理、审计脱敏与背压流控，是**唯一允许发起远程 SSH 网络连接**的组件。
- 远程 SSH 主机：由 `sshld` 经 `SshAdapter` 调用受控系统 `ssh` 命令（如 Windows 自带 `C:\Windows\System32\OpenSSH\ssh.exe`）按服务端登记的目标白名单与出站策略连接；**不使用 `SSH.NET` 等第三方 SSH 库**；应用端不接触远程主机地址解析、SSH 端口、SSH 凭据或外部 `ssh` 进程。

“sshl / sshld”在本项目中定义为 SSH Local（控制台控制端）与 SSH Local Daemon（控制台本地/受控代理服务端），避免与远程主机 `sshd` 混淆。

> **明确不做项（首版边界）**：
> - 不使用 WinForms、WPF 或 Web UI，应用端与服务端均为纯控制台程序。
> - 不使用 `SSH.NET`，远程 SSH 传输通过 `SshAdapter` 封装受控系统 `ssh` 命令实现（零第三方运行时 NuGet 依赖）。
> - 首版不实现 SFTP 文件浏览/传输。
> - 不修改、不重启当前主工程服务，不让 `sshl` 复用主工程网络能力。

## 2. 总体架构

```text
┌────────────────────────────┐   Windows 命名管道 (本机)   ┌────────────────────────────────┐
│ sshl (纯控制台应用端)        │ ──── 4B长度 + UTF-8 JSON ─▶ │ sshld (纯控制台服务端)           │
│ Raw+VT100终端 / 类ssh参数   │ ◀─── 请求/响应/流式事件 ──── │ 同用户ACL/目标策略/凭据/审计/会话 │
└────────────────────────────┘                             └───────────────┬────────────────┘
                                                                           │ 仅 sshld 引用
                                                                           ▼
                                                           ┌────────────────────────────────┐
                                                           │ SshAdapter (ISshAdapter)       │
                                                           │ CliSshAdapter -> 系统 ssh 命令  │
                                                           │ 指纹校验 / ConPTY或管道 / Exec  │
                                                           └───────────────┬────────────────┘
                                                                           │ OpenSSH (SSH-2)
                                                                           ▼
                                                           ┌────────────────────────────────┐
                                                           │ 远程 SSH 主机 (已登记 targetId)  │
                                                           └────────────────────────────────┘
```

### 2.1 编译期依赖方向（强制隔离）

```text
Shared.Contracts  ←  Sshl.App        (禁止引用 SshAdapter，禁止调用 ssh 命令或连接远程 SSH)
Shared.Contracts  ←  Sshld.Server
SshAdapter        ←  Sshld.Server    (唯一允许引用 SshAdapter 并调用 ssh 命令的可执行程序)
```

- `Shared.Contracts`：仅定义协议常量、消息信封、DTO、帧编解码器、错误码与日志脱敏辅助，**不包含**任何远程 SSH 网络连接或 `ssh` 进程启动代码。
- `SshAdapter`：封装系统 `ssh` 命令（`CliSshAdapter`，本机已检测 `C:\Windows\System32\OpenSSH\ssh.exe` / OpenSSH 9.5p2），暴露可替换的 `ISshAdapter` / `ISshSessionHandle` 接口，便于无真实 SSH 主机时注入 `FakeSshAdapter` 进行自动化测试。
- `Sshl.App`：严禁引用 `SshAdapter`，不包含远程 SSH 主机地址解析、SSH 端口连接、系统 `ssh` 进程调用或远程 SSH 凭据处理逻辑；自动化测试将对其程序集引用与隔离边界执行静态检查。

### 2.2 AASC 消息分发结构

遵循项目 AASC 规范，服务端与客户端均**禁止**使用大段 `if / else if` 分支处理消息或命令行指令，统一采用注册表映射分发：

- 控制协议分发：`Dictionary<string, IControlMessageHandler>` 按 `envelope.Type` 路由。
- 客户端控制台指令分发：`Dictionary<string, IConsoleCommandHandler>` 按命令名路由。
- 凭据提供程序分发：`Dictionary<string, ICredentialProvider>` 按凭据引用前缀（`dpapi:` / `credman:` / `dev:`）路由。

## 3. 子项目目录结构

```text
subproject/ssh-session/
├─ SshSession.sln
├─ src/
│  ├─ Shared.Contracts/        # net40 类库：协议版本、消息信封/DTO、帧编解码、错误码、能力定义、脱敏工具
│  ├─ SshAdapter/              # net40 类库：仅 Sshld.Server 引用，封装系统 ssh 命令、指纹校验、ConPTY/管道与结构化 exec
│  ├─ Sshld.Server/            # net40 纯控制台服务端（程序集名 sshld）
│  └─ Sshl.App/                # net40 纯控制台应用端（程序集名 sshl）
├─ tests/
│  └─ SshSession.Tests/        # net40 自动化测试控制台运行器（覆盖全部 11 类必测项）
└─ docs/
   ├─ design/ssh-session.md
   ├─ spec/ssh-session.md
   ├─ task/20261225_ssh会话管理程序设计.md
   ├─ todo.md
   └─ changelog.md
```

## 4. 控制端协议

### 4.1 传输与帧格式

- **传输层**：`sshl` ↔ `sshld` 使用 **Windows 本机命名管道**（`\\.\pipe\sshld-<管道名>`，`PipeTransmissionMode.Byte` + `PipeOptions.Asynchronous` 全双工）。
  - **零网络端口**：不监听任何 TCP/UDP 端口，外网不可访问，不触发防火墙拦截；DACL 显式拒绝 `NETWORK`（`S-1-5-2`），禁止任何 SMB/远程命名管道连接。
  - **本机内核隔离与沙盒兼容（无需应用层认证）**：服务端默认启用本机沙盒兼容 ACL（`allowSandboxClients = true`），允许当前用户、本机受限令牌（`WD`）及 AppContainer/LPAC（`S-1-15-2-1`、`S-1-15-2-2`）读写，并通过 `SetSecurityInfo(LABEL_SECURITY_INFORMATION)` 为管道设置 Low Mandatory Label（`S:(ML;;NW;;;LW)`），使低完整性/AppContainer 沙盒中的 `sshl` 可直接连接；如需收紧为仅当前用户中完整性进程，可传入 `--strict-acl` 或配置 `"allowSandboxClients": false`。无需 TLS 证书、控制端 Token、`auth` 握手或本机 `.session` 文件。
- **消息帧**：`[4 字节无符号大端序/网络字节序长度前缀] + [UTF-8 JSON 正文]`。
  - 严格校验 `0 < length <= MaxFrameBytes`（默认 64 KiB，可配置上限），超过上限立即拒收、返回/记录协议错误并关闭违规连接，防止内存耗尽。
- **消息信封（Envelope）**：每条消息至少包含以下顶层字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | `string` | 消息类型，必须属于首版协议白名单 |
| `version` | `string` | 协议版本，首版固定 `"1.0"` |
| `kind` | `string` | 消息角色：`"request"` / `"response"` / `"event"` |
| `requestId` | `string` | 请求唯一标识（事件可使用服务端生成 ID），用于请求响应关联与写请求幂等去重 |
| `timestamp` | `string` | UTC ISO-8601 时间戳（如 `"2026-12-25T02:30:00.000Z"`），用于重放窗口校验 |
| `payload` | `object` | 结构化 JSON 对象负载，不得为 `null` |

### 4.2 首版消息类型

首版支持以下 12 种规范消息类型，涵盖请求、响应与服务端事件：

| `type` | 方向与 `kind` | 作用与核心字段 |
|---|---|---|
| `hello` | C→S (`request`) / S→C (`response`) | 协议版本、客户端/服务端实例标识、能力协商（`shell`, `exec`, `maxFrameBytes`, `maxChunkBytes`） |
| `auth` | C→S (`request`) / S→C (`response`) | 控制端鉴权（`clientId`, `token`；响应返回 `authenticated`, `principalId`, `allowedCapabilities`） |
| `session.list` | C→S (`request`) / S→C (`response`) | 查询当前用户被授权的目标清单（仅含 `targetId`/显示名/允许模式，不暴露凭据）及当前活动会话 |
| `session.open` | C→S (`request`) / S→C (`response`) | 按服务端已登记的 `targetId` 打开 `shell` 或 `exec` 会话（支持 `cols`/`rows`）；响应返回 `sessionId`, `streamId`, `targetId`, `mode`, `hostFingerprint`, `capabilities` |
| `shell.write` | C→S (`request`) / S→C (`response`) | 向交互式 shell 写入 UTF-8 文本数据（`sessionId`, `data`）；响应返回 `acceptedBytes` |
| `shell.data` | S→C (`event`) | 服务端推送 shell 输出分块，包含 `sessionId`, `streamId`, `sequence`, `isFinal`, `channel`, `data` |
| `shell.resize` | C→S (`request`) / S→C (`response`) | 更新伪终端窗口尺寸（`sessionId`, `columns`, `rows`），范围校验后转发给 ConPTY / 远程 PTY |
| `exec.request` | C→S (`request`) | 结构化命令执行请求（`sessionId` 或 `targetId`, `program`, `arguments[]`, `workingDirectory`, `timeoutMs`） |
| `exec.result` | S→C (`response` / `event`) | 返回命令执行输出分块与终态（`sessionId`, `streamId`, `sequence`, `isFinal`, `channel`, `data`, `exitCode`, `timedOut`, `cancelled`, `durationMs`） |
| `session.close` | 双向 (`request`/`response`/`event`) | 客户端主动关闭会话，或服务端因远端断开/超时/背压通知会话关闭并确认资源释放 |
| `heartbeat` | 双向 (`request`/`response`) | 链路保活与超时检测（`seq`, `serverTime`） |
| `error` | 双向 (`response`/`event`) | 统一错误响应/告警（`code`, `message`, `retryable`, `sessionId`），所有错误消息必须经过脱敏 |

### 4.3 幂等、分块与流控

- **`requestId` 去重与防重放**：
  - 校验 `timestamp` 处于允许时钟偏移窗口内（默认 ±300 秒）。
  - 服务端按连接/主体维护带容量与 TTL 上限的 `RequestDeduplicator`；同一 `requestId` 重复到达时，对幂等/写操作（如 `session.open`、`shell.write`、`exec.request`、`session.close`）直接返回首次缓存的结果，不重复拉起 `ssh` 进程或重复执行命令；若仍在处理中则返回 `DUPLICATE_REQUEST_IN_PROGRESS` 错误。
- **输出分块与顺序**：
  - 交互式 `shell.data` 与 `exec.result` 分块均携带 `streamId`、`sequence`（从 `1` 开始严格单调递增）和 `isFinal`。
  - 客户端按 `streamId` 检查 `sequence` 连续性；发现乱序或缺口时输出协议告警并按策略关闭异常会话。
- **限流与背压**：
  - `MaxFrameBytes`（默认 64 KiB）：收发双向硬限制。
  - `MaxChunkBytes`（默认 8 KiB）：输出读取线程按字节安全切分 UTF-8 文本分块。
  - `MaxSessionBufferBytes` / `MaxSessionQueueChunks`（默认 256 KiB / 64 块）：单会话有界发送队列；队列满时暂停读取远程输出并等待消费，超过背压等待上限（如 3000ms）后终止该会话、发送 `BACKPRESSURE_EXCEEDED` 错误事件并终止子 `ssh` 进程，防止输出 DoS。
  - `MaxConnections`、`MaxSessionsPerConnection`、`MaxTotalSessions`：限制连接与并发会话数。
  - `DefaultExecTimeoutMs`（默认 30s）、`MaxExecTimeoutMs`（默认 300s）、`IdleTimeoutSeconds`（默认 600s）、`HeartbeatIntervalSeconds` / `HeartbeatMissThreshold`。

## 5. `SshAdapter` 命令行封装设计（无 `SSH.NET`）

`SshAdapter` 直接调用受控系统 `ssh` 可执行文件（默认检测并锁定 `C:\Windows\System32\OpenSSH\ssh.exe` 或配置指定绝对路径），禁止经由 `cmd.exe` / `powershell.exe` 间接执行。

### 5.1 进程参数构造与安全隔离

- 强制 `UseShellExecute = false`，严格使用 Win32 `argv` 引号转义规则（`Win32ArgvFormatter`）拼接进程参数，禁止字符串拼接绕过。
- 校验 `Host`、`Username`、`IdentityFile`、`KnownHostsPath` 不得包含控制字符、空白换行，且 `Host`/`Username` 不得以 `-` 开头；统一在目标参数前加入 `--` 终止选项解析，杜绝 OpenSSH 参数注入。
- 每次调用均强制传入以下安全选项：
  - `-o StrictHostKeyChecking=yes`（严禁 `no` 或 `accept-new`）
  - `-o GlobalKnownHostsFile=none`
  - `-o UserKnownHostsFile=<经校验的固定 known_hosts 文件>`
  - `-o ConnectTimeout=<秒>`
  - `-o ServerAliveInterval=<秒>` / `-o ServerAliveCountMax=<次>`
  - `-p <端口>`
- 公钥认证时强制传入 `-o BatchMode=yes`、`-o IdentitiesOnly=yes`、`-o PreferredAuthentications=publickey`、`-i <私钥路径>`。
- 若使用受控口令/私钥密码短语认证，**严禁**将密码写入命令行参数或普通临时文件；采用 OpenSSH `SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force` 配合 `sshld` 进程内一次性本机命名管道（`NamedPipeServerStream`，仅允许当前用户 SID 访问，读取一次即销毁并清零内存）安全交付。

### 5.2 主机指纹强校验（防未知 HostKey）

- 连接前由 `HostKeyVerifier` 在服务端先校验目标配置中的 `expectedHostKeySha256`（格式 `SHA256:<base64>`）及管理员审批的 `known_hosts`：
  1. 解析 `known_hosts` 中匹配目标 `[host]:port`（或 22 端口的 `host`）的公钥条目；
  2. 对条目中的 Base64 公钥主体执行 `SHA-256` 摘要计算并比对 `expectedHostKeySha256`；
  3. 仅当匹配成功时，生成仅包含该目标已验公钥条目的隔离临时 `known_hosts` 文件（ACL 仅当前用户可读）传给 `ssh.exe -o StrictHostKeyChecking=yes -o UserKnownHostsFile=<隔离文件>`；
  4. 缺失 `known_hosts` 条目、缺失预期指纹或指纹不匹配时，直接抛出 `HostKeyMismatchException`，**不启动 `ssh.exe`** 并记录脱敏审计事件。

### 5.3 交互式 Shell、ConPTY 与 `shell.resize`

- **交互式 Shell 启动**：
  - 在 Windows 10 1809+ / Windows 11 上（运行时通过 `GetProcAddress(kernel32, "CreatePseudoConsole")` 检测），使用 Win32 **ConPTY**（`CreatePseudoConsole` / `ResizePseudoConsole` / `ClosePseudoConsole` + `CreateProcessW` 绑定伪控制台）启动 `ssh.exe -t ...`；`shell.resize` 直接调用 `ResizePseudoConsole(hPC, cols, rows)`，由 `ssh.exe` 向远端发送标准 SSH-2 `window-change` 通知。
  - 在无 ConPTY 的旧版 Windows 环境下自动回退为标准重定向管道模式（`ssh.exe -tt ...`），并在 `session.open` 响应能力中明确标明 `ptyResize: false`，不向远端 shell 静默注入命令。
- **结构化 `exec` 启动**：
  - 使用标准重定向管道启动 `ssh.exe -T -n ... -- <user>@<host> <escapedRemoteCommand>`，不分配 PTY，严格分离 `stdout` / `stderr` 并行读取（防止管道缓冲区死锁），按 `MaxChunkBytes` 流式上报，超时或取消时立即终止 `ssh.exe` 子进程并返回实际退出码与 `timedOut`/`cancelled` 状态。
- **子进程生命周期托管**：
  - 将所有拉起的 `ssh.exe` 子进程加入 Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），确保控制连接断开、会话关闭或 `sshld` 异常退出时操作系统自动清理全部残留 `ssh` 子进程，并在 `finally` 块中擦除删除临时 `known_hosts`/临时密钥文件。

## 6. 纯控制台 `sshl` 与本机极简快速启动设计

### 6.1 本机快速启动与“先登录再开服”（无端口、无认证、内核 ACL 隔离）

- **服务端极简启动**：`sshld <管道名> [-P|-p <SSH端口>] <帐号>@<地址>`（管道名可为任意标识或数字，如 `dev` 或 `2233`；可选 `-i <私钥>`、`--known-hosts <路径>`、`--host-key <SHA256:...>`、`--password`、`--deny-loopback`）。
  - **前置登录门禁**：启动命名管道前，先校验目标出站策略（快速模式由服务端命令行显式指定目标，默认允许 `localhost`/环回地址，仍拦截 `169.254.0.0/16` 等云元数据网段；`--config` 多目标模式仍默认禁止环回）与 `known_hosts`（禁止接受未知 HostKey），并在 `sshld` 控制台完成私钥或隐藏输入密码的远程 SSH 登录预检（`true` 探活）；**只有远程 SSH 登录验证成功后，才创建本机命名管道 `\\.\pipe\sshld-<管道名>`**，登录失败直接退出。
  - **零证书与零会话文件**：命名管道由 Windows 内核按当前用户 SID 隔离，不生成 TLS 证书、不生成控制令牌、不写入 `%LOCALAPPDATA%\sshld\*.session` 文件。
  - **内存凭据**：快速模式下已验证的远程 SSH 凭据仅通过 `inmem:` 提供程序驻留内存，不落盘、不入日志，退出时清零。

### 6.2 `sshl` 类 `ssh` 命令行用法与交互模式

`sshl` 参数风格与 OpenSSH 保持一致，直接按管道名连接本机 `sshld`（无需任何手工认证或配置文件）：

- **直接进入交互式 Shell**：`sshl <管道名>` 或 `sshl -p <管道名>`（等同 `ssh host`，支持名字如 `dev` 或数字如 `2233`），连接后自动打开 `default` 进入 Raw + VT100 交互式终端。
- **直接执行单次远程命令**：`sshl <管道名> <program> [args...]` 或 `sshl -p <管道名> -T <program> [args...]`（等同 `ssh host cmd args...`）。遇到 `<program>` 或 `--` 后立即停止解析 `sshl` 选项，后续参数原样作为结构化 `exec.request.arguments` 传递，实时输出 `stdout`/`stderr` 并以远端 `exitCode` 退出。
- **管理命令模式（`sshl <管道名> --cmd`，提示符 `sshl>`）**：
  - `help`：显示全部命令用法。
  - `list`：发送 `session.list`，以表格输出已授权目标列表与当前活动会话。
  - `open <targetId> [shell|exec] [cols] [rows]`：打开会话；若为 `shell` 模式自动切入交互式终端模式。
  - `attach <sessionId>`：切换到已打开的交互式 shell 会话。
  - `exec <sessionId> <program> [args...] [--timeout <ms>] [--cwd <dir>]`：以结构化参数发送 `exec.request` 并显示分块输出、退出码与耗时。
  - `resize <sessionId> <cols> <rows>`：向服务端发送 `shell.resize`。
  - `close <sessionId>`：关闭指定会话。
  - `ping`：发送一次 `heartbeat` 并显示 RTT。
  - `quit` / `exit`：清理本地活动会话并优雅断开控制连接。
- **交互式 Shell 模式（Raw + VT100 终端直通，对齐 OpenSSH 体验）**：
  - 进入交互式 Shell 时通过 Win32 Console API（`NativeConsoleTerminal`）自动切换为 **Raw + VT100 模式**：关闭本地行缓冲、本地回显与 `Ctrl+C` 信号拦截，开启 `ENABLE_VIRTUAL_TERMINAL_INPUT` 与 `ENABLE_VIRTUAL_TERMINAL_PROCESSING`（支持 UTF-8、`Tab` 补全、上下左右方向键、`Ctrl+C`/`Ctrl+D`/`Ctrl+Z`、`vim`/`top`/`less`/`tmux` 等全屏 TUI 程序）；退出或切回命令模式时自动恢复原控制台模式。
  - 若标准输入为管道/重定向（非真实控制台）或旧版 Windows 不支持 VT 输入，自动平滑回退，不破坏脚本与自动化测试兼容性。
  - 后台监听控制台窗口尺寸变化（`Console.WindowWidth` / `Console.WindowHeight`），自动触发 `shell.resize` 同步至远端 PTY。
  - 支持与 OpenSSH 一致的回车后转义序列（映射表分发）：
    - `~.`：关闭当前会话（直连模式下直接退出 `sshl`，`--cmd` 模式下返回 `sshl>` 命令模式）。
    - `~m`：切回 `sshl>` 管理命令模式，当前远程会话继续在后台运行。
    - `~c`：发送 `session.close` 关闭当前远程会话。
    - `~~`：发送字面量 `~`。
  - 直连 Shell 模式（`sshl <端口>`，非 `--cmd`）下不输出多余横幅提示，远端 Shell 结束（`exit` / `Ctrl+D`）或控制连接断开时通过 `CancelIoEx` 立即唤醒输入读取并干净退出 `sshl`。

## 7. 安全设计汇总

- **防 SSRF 与任意目标连接**：客户端只能传入服务端白名单 `targetId`；服务端校验端口范围与 DNS 解析结果，拦截未显式放行的环回/链路本地/云元数据（`169.254.0.0/16`）等危险网段。
- **鉴权与 ACL**：先 `hello` 再 `auth`，未鉴权禁止一切业务消息；服务端校验 `principalId` 对 `targetId`、模式（`shell`/`exec`）及可选 `program` 白名单的权限，会话严格归属创建连接。
- **结构化 `exec` 与防命令注入**：`exec.request` 仅接收 `program`、`arguments[]`、`workingDirectory`、`timeoutMs`；严禁裸拼接未校验命令字符串；通过 `PosixCommandFormatter` 逐项单引号安全转义（`'` → `'\''`）并禁止控制字符与 NUL 字节，再经 `Win32ArgvFormatter` 直接传给 `ssh.exe`（不经 `cmd.exe`）。
- **凭据安全存储**：全部凭据只保存在 `sshld` 服务端，支持 `dpapi:`（Windows DPAPI `ProtectedData`）、`credman:`（Windows Credential Manager `CredReadW`）以及显式开关控制的 `dev:`（仅限开发模式，默认关闭并输出醒目警告）。
- **审计与脱敏**：`LogRedactor` 屏蔽所有 `password`/`passphrase`/`privateKey`/`token`/`secret`/`authorization` 字段、PEM 私钥块与敏感 `key=value` 片段，不记录完整敏感输出。

## 8. .NET Framework 4.0 约束与零第三方运行时依赖

- **目标框架**：4 个核心工程与测试工程严格以 `net40` 编译（`<TargetFramework>net40</TargetFramework>`，C# 4/5 兼容语法）。
- **零第三方运行时依赖**：
  - 不引用 `SSH.NET`、不引用 `Newtonsoft.Json` 或任何第三方运行时 NuGet 包；
  - `Shared.Contracts` 使用 `.NET 4.0` 内置 `System.Web.Extensions`（`JavaScriptSerializer` 限制 `MaxJsonLength` 与 `RecursionLimit`）+ 强校验字典编解码器；
  - `SshAdapter` 仅依赖 `.NET 4.0` BCL + Win32 P/Invoke（ConPTY / Job Object / 文件 ACL）+ 系统 `ssh` 命令；
  - `Sshld.Server` 使用 `.NET 4.0` 内置 `SslStream`、`System.Security`（`ProtectedData` DPAPI）、`NamedPipeServerStream`。
  - 仅编译期可选使用 `Microsoft.NETFramework.ReferenceAssemblies.net40`（`PrivateAssets="all"`）做严格 `net40` 参考程序集编译检查（若离线也可兼容系统 `MSBuild 4.0`）。
- **禁用 API**：严禁使用 `Span<T>`、`Memory<T>`、`ValueTask`、`System.Threading.Channels`、`IAsyncEnumerable`、`netstandard`-only API、新版 `HttpClient` 与 C# 5+ `async/await`。
- **资源释放**：所有流、Socket、TLS 流、`Process`、ConPTY 句柄、Job Object、管道、临时文件与凭据对象必须使用 `using` 或 `try/finally` 释放与清理。
- **TLS 1.2 兼容**：通过 `(SslProtocols)0x00000C00` 显式请求 TLS 1.2，并在启动时校验 Schannel 支持，禁止降级。

## 9. 首版已完成模块与验证状态

### 首版已完成实现

1. **`Shared.Contracts`（`net40` 类库，零第三方运行时依赖）**：已完成协议常量、12 类消息信封与强类型载荷辅助、4 字节网络字节序长度前缀帧编解码、基于 BCL `JavaScriptSerializer` 的严格 JSON/时间窗校验、`LogRedactor` 脱敏与 `CryptoHelper` 指纹/哈希工具。
2. **`SshAdapter`（`net40` 类库，零第三方运行时依赖，仅 `Sshld.Server` 引用）**：已完成 `ISshAdapter`/`ISshSessionHandle` 抽象、`CliSshAdapter`（受控调用系统 `ssh.exe` 命令，不使用 `SSH.NET`）、`HostKeyVerifier`（SHA-256 指纹与 `known_hosts` 校验 + 隔离临时文件，支持受控目录 `SSHLD_TEMP_DIR`）、`PosixCommandFormatter`、`Win32ArgvFormatter`、`NativeProcessSupport`（Windows ConPTY + Job Object + 文件 ACL）与 `AskPassPipeServer`（一次性当前用户 SID 命名管道）。
3. **`Sshld.Server`（`net40` 纯控制台 `sshld.exe`）**：已完成强制 TLS 1.2 监听（支持 PFX `certificatePath` 与 Windows 证书存储 `certificateThumbprint`，禁止明文降级）、鉴权、ACL、防 SSRF 出站网段拦截、DPAPI / Windows Credential Manager + 显式开发开关 `dev:` 凭据存储、`RequestDeduplicator` 去重、`BoundedOutputQueue` 背压保护、心跳/空闲超时与断线全清理、结构化脱敏审计日志。
4. **`Sshl.App`（`net40` 纯控制台 `sshl.exe`）**：已完成 TLS 1.2 客户端与服务端证书指纹固定校验、纯控制台命令模式（`list`/`open`/`attach`/`exec`/`resize`/`close`/`ping`/`quit`）与交互式 Shell 模式（`~.`/`~c`/`~r`/`~~`）、流输出序号连续性检查，完全隔离远程 SSH 代码与 `SshAdapter`。
5. **`tests/SshSession.Tests`（`net40`）**：已完成全部 12 类必测自动化用例（含本机极简模式前置登录门禁、DPAPI 免登连接文件与类 `ssh` 参数/单次 `exec` 退出码透传测试），基于 `FakeSshAdapter` 与真实 TLS 1.2 环回通信全部 12/12 通过，并验证 `net40` 零警告零错误编译与程序集隔离约束。

### 后续演进范围（非首版）

- 真实受控远程 OpenSSH 主机联调验收（ConPTY 窗口缩放与 `SSH_ASKPASS` 命名管道实测）。
- SFTP 文件浏览与受控传输。
- Windows Service 宿主包装、双向 mTLS 客户端证书与命令审批流。
