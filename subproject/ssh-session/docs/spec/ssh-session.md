# SSH 会话管理实现规格（伪代码）

> 说明：本文件使用伪代码描述 `subproject/ssh-session/` 中 `Shared.Contracts`、`SshAdapter`（基于系统 `ssh` 命令，不使用 `SSH.NET`）、`Sshld.Server (sshld)`、`Sshl.App (sshl)` 与自动化测试的实现契约，与实际 C#（.NET Framework 4.0）代码保持同步。

## 1. 启动与依赖边界

```text
常量 TLS_12_PROTOCOL = (SslProtocols)0x00000C00
常量 PROTOCOL_VERSION = "1.0"

程序启动 sshld(args)
    如果环境变量同时包含 SSHLD_ASKPASS_PIPE 与 SSHLD_ASKPASS_NONCE
        // 内部一次性 SSH_ASKPASS 子进程模式：校验 nonce 后从受保护命名管道读取一次凭据输出到 stdout 并立即退出，不写日志
        RunAskPassClientAndExit()
    如果 args 包含 "--dpapi-save"
        使用 ProtectedData.Protect (CurrentUser) 加密保存凭据至指定目录并退出
    如果 args 首个参数为合法本机端口号（快速启动模式：sshld <本机端口> [-P|-p <SSH端口>] <帐号>@<地址>）
        quickOpts = QuickStartOptions.Parse(args)
        1. 校验目标 host/port/username、防 SSRF 出站策略（快速模式由服务端本人显式指定目标，默认允许环回地址，仍拦截 169.254.0.0/16 等云元数据网段；可用 --deny-loopback 关闭）与 known_hosts（默认 ~/.ssh/known_hosts，禁止未知 HostKey）
        2. 准备远程 SSH 凭据：优先 -i 或 ~/.ssh/id_ed25519 / id_rsa；若指定 --password 或未找到私钥则在 sshld 控制台隐藏输入密码（仅存内存 inmem:，退出清零）
        3. 【前置登录门禁】使用 CliSshAdapter 执行一次远程 SSH 登录验证（执行 'true'，受超时保护）
           如果登录验证失败或退出码 != 0
               立即清零内存凭据、打印脱敏失败原因并退出（严禁开启本机监听端口）
        4. 登录成功后：
           自动复用或创建 CurrentUser\My 本机 TLS 1.2 证书（sshld-quickstart）
           生成本次随机控制令牌并构建内存 ServerConfig（唯一目标 targetId="default"，仅监听 127.0.0.1:<本机端口>）
           启动 TLS 1.2 ControlServer
           将 (host="127.0.0.1", port, certSha256, clientId="default", token) 用 Windows DPAPI 加密写入当前用户专属 ACL 文件 %LOCALAPPDATA%\sshld\port-<本机端口>.session（支持 SSHLD_STATE_DIR 覆盖）
           等待 Ctrl+C；退出时在 finally 中停止服务、清零内存凭据并安全擦除删除 port-<本机端口>.session
        退出
    config = ServerConfigLoader.LoadFromFile(args["--config"])
    加载并验证服务端 TLS 证书（支持 InMemoryCertificate / CertificateThumbprint 从 CurrentUser|LocalMachine\My 只读加载 / CertificatePath PFX，必须含私钥）
    验证 config.SshExecutablePath 指向已存在的可执行 ssh 程序（默认 C:\Windows\System32\OpenSSH\ssh.exe）
    如果 config.AllowDevPlaintextCredentials == true
        打印醒目警告 "[DEV-MODE WARNING] 已启用明文开发凭据，禁止用于生产环境"
    创建 AuditLogger(LogRedactor)
    创建 CredentialStoreRegistry（Dictionary<string, ICredentialProvider>）
        注册 "dpapi"   -> DpapiCredentialProvider
        注册 "credman" -> WindowsCredentialManagerProvider
        如果 config.AllowDevPlaintextCredentials == true
            注册 "dev" -> DevConfigCredentialProvider
    创建 OutboundTargetPolicy(config.Targets, config.BlockedCidrs)
    创建 AclAuthorizer(config.Principals)
    创建 SshAdapter = CliSshAdapter(config.SshExecutablePath, JobObjectManager) // 仅 sshld 持有，调用系统 ssh 命令
    创建 SessionManager(SshAdapter, CredentialStoreRegistry, OutboundTargetPolicy, AuditLogger, config.Limits)
    创建 MessageDispatcher（Dictionary<string, IControlMessageHandler>）
        注册 "hello"        -> HelloHandler
        注册 "auth"         -> AuthHandler
        注册 "session.list" -> SessionListHandler
        注册 "session.open" -> SessionOpenHandler
        注册 "shell.write"  -> ShellWriteHandler
        注册 "shell.resize" -> ShellResizeHandler
        注册 "exec.request" -> ExecRequestHandler
        注册 "session.close"-> SessionCloseHandler
        注册 "heartbeat"    -> HeartbeatHandler
    创建 ControlServer(config, MessageDispatcher, SessionManager, AuditLogger)
    启动 TLS 1.2 监听循环，监听 Ctrl+C 取消信号
    退出前在 finally 中关闭监听、清理全部 SSH 子进程与会话、关闭 JobObject 并刷盘审计日志

程序启动 sshl(args)
    // 严格隔离：sshl 不引用 SshAdapter，不启动 ssh 进程，不包含任何远程 SSH 地址/端口/凭据代码
    options = SshlCliOptions.Parse(args)
        // 支持与 ssh 一致的命令行风格：
        //   sshl <本机端口>                          -> 零手工登录直进 default 交互式 Shell
        //   sshl -p <本机端口>                       -> 同上
        //   sshl <本机端口> <program> [args...]      -> 零手工登录执行单次结构化 exec 并以远端 exitCode 退出
        //   sshl -p <本机端口> -T <program> [args..] -> 同上；遇到 <program> 或 "--" 后停止解析 sshl 选项
        //   sshl <本机端口> --cmd                    -> 进入 sshl> 交互管理命令模式
        //   sshl --host ... --port ... --client-id ... -> 保留完整手动参数模式
    如果未显式传入 clientId/token/certSha256 且连接 127.0.0.1
        尝试从本机同用户 DPAPI 加密文件 LocalSessionFile.Load(port) 自动读取 certSha256、clientId、token
    创建 ControlClient(options.ServerHost, options.ServerPort, options.PinnedServerSha256)
    使用 TLS 1.2 连接 sshld 并校验服务端证书指纹或受信任链（禁止明文降级）
    静默执行 hello(request) 与 auth(request)（本机模式下用户无需任何手工登录输入）
    根据运行模式分发：
        - 单次命令模式（有 RemoteProgram）：
            打开 exec 会话(targetId) -> 发送 exec.request(program, arguments, cwd, timeoutMs)
            流式输出 stdout/stderr -> 关闭会话 -> 返回远端 exitCode 退出
        - 直进交互式 Shell 模式（快速模式且未指定 --cmd）：
            提前切入 Raw + VT100 控制台模式（失败则恢复原模式） -> 打开 shell 会话(targetId, cols, rows) -> 直接附着进入交互式 Shell 终端循环
        - 交互管理命令模式（--cmd 或传统完整参数模式）：
            进入 sshl> 命令循环（ConsoleCommandDispatcher 映射分发）
    退出时在 finally 中关闭活动会话并释放 TLS 连接
```

## 2. 控制协议帧与信封校验

```text
EncodeFrame(envelope, maxFrameBytes)
    校验 envelope 必填字段: type, version, kind, requestId, timestamp, payload
    jsonText = StrictJsonCodec.SerializeEnvelope(envelope)
    bodyBytes = UTF8.GetBytes(jsonText)
    如果 bodyBytes.Length <= 0 或 bodyBytes.Length > maxFrameBytes
        抛出 ProtocolError(FRAME_TOO_LARGE)
    headerBytes = BigEndianUInt32(bodyBytes.Length)
    返回 headerBytes + bodyBytes

ReadFrame(stream, maxFrameBytes, cancellationToken)
    headerBytes = ReadExactly(stream, 4, cancellationToken)
    如果到达流末尾
        返回 null
    length = FromBigEndianInt32(headerBytes)
    如果 length <= 0 或 length > maxFrameBytes
        抛出 ProtocolError(FRAME_TOO_LARGE)
    bodyBytes = ReadExactly(stream, length, cancellationToken)
    jsonText = UTF8.GetString(bodyBytes)
    envelope = StrictJsonCodec.DeserializeAndValidate(jsonText, maxFrameBytes, maxDepth = 16)
    校验 envelope.Type 属于首版 12 种消息白名单
    校验 envelope.Version == PROTOCOL_VERSION（hello 阶段按协商规则处理）
    校验 envelope.Kind 属于 {"request", "response", "event"}
    校验 envelope.RequestId 非空且长度 <= 128
    校验 envelope.Timestamp 为合法 UTC ISO-8601 且在允许偏移窗口（±300s）内
    校验 envelope.Payload != null
    返回 envelope
```

## 3. 消息分发、连接门禁与 requestId 去重

```text
ControlConnection.ReceiveLoop()
    try
        while 未取消且流打开
            frame = ReadFrame(tlsStream, limits.MaxFrameBytes, token)
            如果 frame == null
                跳出循环
            更新 lastActivityUtc
            如果 frame.Kind == "response" 且 frame.Type == "heartbeat"
                清除待确认 heartbeat 计数并继续
            handler = MessageDispatcher.Resolve(frame.Type)
            如果 handler == null
                发送 error(UNSUPPORTED_MESSAGE_TYPE)
                继续
            如果 !connection.HelloCompleted 且 frame.Type != "hello"
                发送 error(HANDSHAKE_REQUIRED)
                继续
            如果 !connection.Authenticated 且 frame.Type 不在 {"hello", "auth", "heartbeat"}
                发送 error(UNAUTHORIZED)
                继续
            如果 handler.RequiresIdempotency
                dedupResult = connection.Deduplicator.TryBeginOrReplay(frame.RequestId)
                如果 dedupResult.State == Completed
                    直接回发 dedupResult.CachedResponse
                    继续
                如果 dedupResult.State == InProgress
                    发送 error(DUPLICATE_REQUEST_IN_PROGRESS, retryable = true)
                    继续
            response = handler.Handle(connection, frame)
            如果 handler.RequiresIdempotency
                connection.Deduplicator.Complete(frame.RequestId, response)
            如果 response != null
                connection.SendEnvelope(response)
    catch 协议错误 / IO 异常
        记录脱敏审计日志
    finally
        SessionManager.CloseAllByConnection(connection.ConnectionId, "control_disconnected")
        安全释放 tlsStream 与 tcpClient
```

## 4. 鉴权、目标查询与打开 SSH 会话

```text
AuthHandler.Handle(connection, frame)
    读取 clientId 与 token（严禁写入日志）
    校验 principal = PrincipalStore.Verify(clientId, token)
    如果失败
        AuditLogger.Log("auth.failed", clientId, code = AUTH_FAILED)
        返回 error(AUTH_FAILED, retryable = false)
    标记 connection.Authenticated = true, connection.PrincipalId = principal.Id
    AuditLogger.Log("auth.succeeded", principal.Id)
    返回 auth(response: authenticated = true, principalId, allowedCapabilities)

SessionListHandler.Handle(connection, frame)
    allowedTargets = OutboundTargetPolicy.GetTargetsForPrincipal(connection.PrincipalId, AclAuthorizer)
    activeSessions = SessionManager.ListByPrincipal(connection.PrincipalId)
    // 仅返回 targetId、displayName、allowedModes，绝不返回主机凭据或私钥信息
    返回 session.list(response: targets = allowedTargets, sessions = activeSessions)

SessionOpenHandler.Handle(connection, frame)
    校验 payload 仅含 targetId, mode ("shell" | "exec"), columns, rows
    如果 payload 试图包含未定义的主机/地址/端口字段
        返回 error(INVALID_ARGUMENT, "禁止客户端指定远程主机地址")
    target = OutboundTargetPolicy.ResolveRegisteredTarget(payload.TargetId)
    如果 target == null
        返回 error(TARGET_NOT_FOUND)
    如果 !AclAuthorizer.CanAccess(connection.PrincipalId, target.TargetId, payload.Mode)
        AuditLogger.Log("acl.denied", connection.PrincipalId, target.TargetId, payload.Mode)
        返回 error(FORBIDDEN)
    校验连接会话数 < MaxSessionsPerConnection 且总会话数 < MaxTotalSessions
    校验 OutboundTargetPolicy.ValidateResolvedEndpoints(target)   // DNS/IP 出站防 SSRF
    credential = CredentialStoreRegistry.Resolve(target.CredentialRef)
    try
        connectRequest = SshConnectRequest(
            Host = target.Host,
            Port = target.Port,
            Username = target.Username,
            Credential = credential,
            ExpectedHostKeySha256 = target.ExpectedHostKeySha256,
            KnownHostsPath = target.KnownHostsPath ?? config.KnownHostsPath,
            ConnectTimeoutMs = limits.SshConnectTimeoutMs)
        // CliSshAdapter 内部先经 HostKeyVerifier 严格比对指纹并生成隔离 known_hosts
        sshHandle = SshAdapter.Connect(connectRequest)
        如果 payload.Mode == "shell"
            sshHandle.StartShell(columns, rows)
        session = SessionManager.RegisterSession(connection, target, payload.Mode, sshHandle)
        如果 payload.Mode == "shell"
            启动后台输出读取与有界发送队列线程(session)
        AuditLogger.Log("session.opened", connection.PrincipalId, target.TargetId, session.SessionId)
        返回 session.open(response: sessionId, streamId, targetId, mode, hostFingerprint, capabilities)
    catch HostKeyMismatchException
        AuditLogger.Log("hostkey.rejected", connection.PrincipalId, target.TargetId)
        返回 error(HOST_KEY_MISMATCH, retryable = false)
    finally
        credential.ZeroizeAndDispose()
```

## 5. `CliSshAdapter` 命令行参数、指纹校验与 ConPTY/管道

```text
HostKeyVerifier.VerifyAndCreatePinnedKnownHosts(host, port, knownHostsPath, expectedSha256)
    校验 host、port 合法，禁止空白/控制字符与前导 '-'
    如果 knownHostsPath 为空或文件不存在
        抛出 HostKeyMismatchException("缺少已审批 known_hosts")
    entries = 解析 knownHostsPath 中匹配 host / [host]:port 的公钥记录
    如果 entries 为空
        抛出 HostKeyMismatchException("未知主机，拒绝连接")
    如果 expectedSha256 非空
        对每条 entry 解码 base64 公钥并计算 "SHA256:" + Base64NoPad(SHA256(keyBlob))
        仅保留与 expectedSha256 精确一致的条目
        如果无匹配条目
            抛出 HostKeyMismatchException("主机指纹不匹配，拒绝连接")
    写入受控临时目录（优先 tempDirectory 或 SSHLD_TEMP_DIR）的隔离 known_hosts 文件（仅当前用户可读 ACL）
    返回 PinnedKnownHosts(tempFilePath, matchedFingerprint)

CliSshCommandBuilder.BuildBaseArgs(request, pinnedKnownHostsPath, identityFilePath, forShell)
    校验 request.Username 与 request.Host 无非法字符且不以 '-' 开头
    args = [
        "-o", "StrictHostKeyChecking=yes",
        "-o", "GlobalKnownHostsFile=none",
        "-o", "UserKnownHostsFile=" + pinnedKnownHostsPath,
        "-o", "ConnectTimeout=" + CeilSeconds(request.ConnectTimeoutMs),
        "-o", "ServerAliveInterval=30",
        "-o", "ServerAliveCountMax=3",
        "-p", request.Port.ToString()
    ]
    如果 forShell
        args.Add(ConPtySupported ? "-t" : "-tt")
    否则
        args.AddRange(["-T", "-n"])
    如果 使用私钥认证
        args.AddRange(["-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "PreferredAuthentications=publickey", "-i", identityFilePath])
    否则如果 使用受控口令/私钥口令（通过一次性命名管道 SSH_ASKPASS）
        args.AddRange(["-o", "NumberOfPasswordPrompts=1"])
        // 环境变量注入 SSH_ASKPASS=<sshld.exe>, SSH_ASKPASS_REQUIRE=force, DISPLAY=none，绝不将密码写入 args
    args.Add("--")
    args.Add(request.Username + "@" + request.Host)
    返回 Win32ArgvFormatter.Join(args)

CliSshSessionHandle.StartShell(columns, rows)
    如果 ConPtyNative.IsSupported()
        创建 ConPTY (CreatePseudoConsole(columns, rows))
        // 注意：ConPTY 模式下 CreateProcessW 仅传 EXTENDED_STARTUPINFO_PRESENT（及按需 CREATE_UNICODE_ENVIRONMENT），
        // 严禁传入 CREATE_NO_WINDOW，否则子进程无法附着到伪控制台导致 0 字节输出
        使用 CreateProcessW + PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE 启动 ssh.exe（UseShellExecute = false）
        将子进程加入 Windows JobObject（KILL_ON_JOB_CLOSE）
    否则
        使用 ProcessStartInfo(UseShellExecute=false, RedirectStdIn/Out/Err=true) 启动 ssh.exe -tt
        将子进程加入 Windows JobObject

CliSshSessionHandle.ResizeShell(columns, rows)
    如果当前使用 ConPTY
        调用 ResizePseudoConsole(hPC, columns, rows)
    否则
        记录尺寸并返回 resizeSupported = false（不向远端 stdin 注入命令）
```

## 6. 交互式 Shell 与背压输出泵

```text
ShellWriteHandler.Handle(connection, frame)
    session = SessionManager.GetOwnedSession(connection, frame.Payload.SessionId)
    校验 session.Mode == "shell" 且状态为 Active
    bytes = UTF8.GetBytes(frame.Payload.Data)
    校验 bytes.Length <= limits.MaxShellWriteBytes
    session.SshHandle.WriteShell(bytes)
    返回 shell.write(response: sessionId, acceptedBytes = bytes.Length)

ShellResizeHandler.Handle(connection, frame)
    session = SessionManager.GetOwnedSession(connection, frame.Payload.SessionId)
    校验 columns 在 [20, 500]、rows 在 [5, 200] 范围内
    resized = session.SshHandle.ResizeShell(columns, rows)
    返回 shell.resize(response: sessionId, columns, rows, applied = resized)

ShellOutputPump(session)
    // 读线程：从 SshHandle 读取输出并按 MaxChunkBytes 切分（不截断多字节 UTF-8 字符）
    // 发送队列：BoundedByteQueue(maxBytes = limits.MaxSessionBufferBytes, maxChunks = limits.MaxSessionQueueChunks)
    try
        while !session.CancelToken.IsCancellationRequested
            chunkBytes = session.SshHandle.ReadShellChunk(limits.MaxChunkBytes, session.CancelToken)
            如果 chunkBytes == null（远程 EOF 或 ssh 子进程退出）
                推入结束块(streamId, nextSequence, isFinal = true, data = "")
                跳出循环
            text = Utf8ChunkDecoder.DecodeSafe(chunkBytes)
            enqueued = session.OutputQueue.TryEnqueue(
                ShellDataChunk(streamId, nextSequence, isFinal = false, channel = "shell", data = text),
                waitTimeoutMs = limits.BackpressureTimeoutMs)
            如果 !enqueued
                AuditLogger.Log("session.backpressure_closed", session.PrincipalId, session.SessionId)
                connection.TrySendError(BACKPRESSURE_EXCEEDED, session.SessionId)
                SessionManager.CloseSession(session.SessionId, "backpressure_exceeded")
                跳出循环
    finally
        标记输出队列完成并通知发送线程排空或中止

ShellSenderWorker(session)
    while session.OutputQueue.TryDequeue(out chunk, session.CancelToken)
        connection.SendEnvelope(shell.data event:
            sessionId = session.SessionId,
            streamId = chunk.StreamId,
            sequence = chunk.Sequence,
            isFinal = chunk.IsFinal,
            channel = chunk.Channel,
            data = chunk.Data)
```

## 7. 结构化命令执行（exec）

```text
ExecRequestHandler.Handle(connection, frame)
    校验 payload.Program 非空、无 NUL/换行/控制字符
    校验 payload.Arguments 数量 <= MaxExecArgs，每个参数无 NUL 字符，总长度 <= MaxExecCommandLength
    校验 payload.TimeoutMs 落在 [1000, limits.MaxExecTimeoutMs]（缺省使用 DefaultExecTimeoutMs）
    获取已鉴权并归属当前连接的 session
    校验 AclAuthorizer.CanExecProgram(connection.PrincipalId, session.TargetId, payload.Program)
    remoteCommand = PosixCommandFormatter.FormatStructured(payload.Program, payload.Arguments, payload.WorkingDirectory)
    // 严格按 POSIX 单引号转义每个参数，禁止裸拼 shell 命令
    // 异步工作线程执行，避免阻塞接收循环导致无法接收 heartbeat 或 session.close 取消信号
    在后台线程执行 ExecuteAndReplyAsync:
        using timeoutCts + linkedCts(session.CancelToken, timeoutCts.Token) + System.Threading.Timer(timeoutMs)
        // CliSshAdapter 拉起 ssh.exe -T -n ... -- user@host <remoteCommand>
        // 并行读取 stdout 与 stderr 防止管道死锁；超时或取消立即 Kill 子进程
        result = session.SshHandle.ExecuteStructured(...)
        记录脱敏审计日志 "exec.completed"（不含密码与原始输出）
        回写 RequestDeduplicator 并发送终态 exec.result(isFinal = true, exitCode, timedOut, cancelled, truncated, durationMs)
    返回 null（由后台线程完成响应发送与去重表回填）
```

## 8. 关闭、保活、断线清理与日志脱敏

```text
SessionCloseHandler.Handle(connection, frame)
    session = SessionManager.GetOwnedSession(connection, frame.Payload.SessionId)
    SessionManager.CloseSession(session.SessionId, "client_requested")
    返回 session.close(response: sessionId, closed = true)

SessionManager.CloseSession(sessionId, reason)
    原子移除 sessionId，确保只清理一次（幂等）
    session.CancelTokenSource.Cancel()
    停止输出读取线程与发送队列
    try
        session.SshHandle.Dispose()   // 关闭 ConPTY/管道、终止 ssh.exe 子进程、擦除并删除临时 known_hosts/临时密钥
    finally
        AuditLogger.Log("session.closed", session.PrincipalId, session.TargetId, sessionId, reason)

HeartbeatMonitorLoop(connection)
    while connection.IsOpen
        等待 HeartbeatIntervalSeconds
        如果距离上次活动超过 IdleTimeoutSeconds
            关闭控制连接（触发 finally 全量清理全部 SSH 子进程与会话）
            返回
        如果未收到上一次 heartbeat 响应
            missedCount += 1
            如果 missedCount >= HeartbeatMissThreshold
                关闭控制连接（触发 finally 全量清理全部 SSH 子进程与会话）
                返回
        发送 heartbeat(request)

LogRedactor.Redact(fields)
    对每个 (key, value):
        如果 key 命中敏感关键字集合（password/passphrase/privatekey/token/secret/authorization）
            替换值为 "[REDACTED]"
        否则对字符串执行 PEM 私钥块与 key=value 敏感模式脱敏并截断最大长度
```

## 9. 纯控制台 `sshl` 交互流程

```text
EscapeSequenceFilter（OpenSSH 风格回车后转义，Dictionary<char, EscapeAction> 分发）
    状态: atLineStart = true, pendingTilde = false
    Process(chunk):
        对每个字符 ch:
            如果 pendingTilde:
                pendingTilde = false
                如果 EscapeActions.TryGetValue(ch, out action):
                    触发对应控制动作（'.' -> Disconnect, 'm' -> DetachToCommandMode, 'c' -> CloseSession）
                否则如果 ch == '~':
                    追加字面 '~'
                否则:
                    追加 '~' 与 ch
                更新 atLineStart = (ch == '\r' || ch == '\n')
                继续
            如果 atLineStart && ch == '~':
                pendingTilde = true
                atLineStart = false
                继续
            追加 ch 到待发送缓冲
            atLineStart = (ch == '\r' || ch == '\n')

NativeConsoleTerminal（Win32 Raw + VT100 控制台封装，仅限 Sshl.App）
    EnterRawMode():
        若 stdin/stdout 为真实控制台:
            保存原 inMode / outMode
            输出端启用 ENABLE_VIRTUAL_TERMINAL_PROCESSING
            输入端清除 ENABLE_ECHO_INPUT | ENABLE_LINE_INPUT | ENABLE_PROCESSED_INPUT | ENABLE_QUICK_EDIT_MODE，启用 ENABLE_VIRTUAL_TERMINAL_INPUT
    ExitRawMode():
        在 finally 中恢复原 inMode / outMode
    ReadInputUtf8(buffer):
        VT 控制台模式使用 ReadFile(hStdin) 直接读取 UTF-8/VT100 原始字节序列；不支持 VT 输入时回退 Console.ReadKey(true) 映射 ANSI 序列；重定向输入时读取 stdin 流
    CancelPendingRead():
        调用 CancelIoEx(hStdin, IntPtr.Zero) 立即唤醒阻塞中的控制台读取，保证远端退出时毫秒级退出 sshl

SshlConsoleLoop(client, directShellExitOnClose)
    while !exitRequested && client.IsConnected
        如果 activeSessionId == null:
            读取一行命令 -> 解析命令名与参数 -> 从 ConsoleCommandDispatcher 查找处理器执行
            - "list" / "open" / "attach" / "exec" / "resize" / "close" / "ping" / "quit"
        否则（ShellMode）:
            terminal.EnterRawMode()
            启动窗口尺寸监听线程（检测 WindowWidth/WindowHeight 变化自动调用 client.ResizeShell）
            try
                while activeSessionId != null && !exitRequested && client.IsConnected
                    text = terminal.ReadInputUtf8()
                    如果 text == null（EOF 或被远端退出唤醒）: 跳出
                    result = escapeFilter.Process(text)
                    如果 result.DataToSend 非空:
                        client.WriteShell(activeSessionId, result.DataToSend)
                    根据 result.Action 执行 Disconnect / DetachToCommandMode / CloseSession
            finally
                停止窗口尺寸监听线程
                terminal.ExitRawMode()
    后台事件接收回调:
        收到 shell.data -> 校验 streamId 对应的 expectedSequence == sequence -> 写入终端输出；若 isFinal == true:
            清除 activeSessionId；若 directShellExitOnClose == true 则置 exitRequested = true 并调用 terminal.CancelPendingRead()
        收到 exec.result(event) -> 校验 sequence -> 输出到 stdout/stderr
        收到 session.close(event) / Disconnected -> 若为直连模式置 exitRequested = true 并唤醒输入退出
```

## 10. .NET Framework 4.0 实现约束与测试伪代码

```text
.NET 4.0 约束
    - 零第三方运行时包：不使用 SSH.NET，仅依赖 BCL 4.0 + 系统 OpenSSH 命令
    - 不使用 Span<T>、ValueTask、System.Threading.Channels、IAsyncEnumerable、netstandard-only API、新版 HttpClient
    - 所有网络流、TLS 流、Process、ConPTY、JobObject、命名管道、临时文件与凭据对象均使用 using 或 try/finally 显式释放
    - 代码注释统一使用中文，重点说明安全边界与资源释放逻辑

自动化测试清单（tests/SshSession.Tests，net40）
    1. Test_FrameCodec_Valid_Partial_Sticky_And_MaxSize()
    2. Test_EnvelopeValidation_MissingFields_BadJson_BadVersion_TimestampSkew()
    3. Test_RequestIdDeduplication_OpenAndExec_Idempotent()
    4. Test_Acl_UnauthorizedTarget_UnknownTarget_And_ForbiddenHostField()
    5. Test_HostKeyVerification_RejectsUnknownOrMismatchedFingerprint_And_BuildsStrictCliArgs()
    6. Test_OutputChunking_StreamId_Sequence_IsFinal_And_Utf8Boundary()
    7. Test_Backpressure_And_MaxFrameBytes_Enforcement()
    8. Test_Exec_Timeout_Cancellation_NonZeroExit_And_StructuredArgEscaping()
    9. Test_ClientDisconnect_And_HeartbeatTimeout_CleanupAllSshSessions()
    10. Test_LogRedaction_NeverLeaksPasswordPrivateKeyTokenOrRawSensitiveOutput()
    11. Test_Net40Build_And_AssemblyIsolation_SshlMustNotReferenceSshAdapterOrInvokeSsh()
    12. Test_QuickStart_PreLoginGate_DpapiLocalSession_And_SshLikeCliExec()
```
