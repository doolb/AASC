# 原协议 UDP 聚合宿主桥接伪代码

```text
反向信令 = 显式配置受信 Relay + 宿主证书 + 固定本机网关 → 宿主保持认证控制连接 → 收到有效单次路由 → 若旧路由仍在收尾则短暂等待(500ms)；仍活跃则忽略重复邀请，保留当前会话与控制连接 → 本机连接固定网关 → 双向转发有界 TLS 密文 → 任一断开停止本路由
```

```text
发现通道 = DataChannel 打开 → 立即 READY → 保留报文边界并转发本机发现与 hello
TCP 通道 = DataChannel 打开 → 等待客户端 OPEN → 限时重试固定回环端点直到接入 → 先发送 READY 再向客户端转发 DATA/FIN；OPEN 前业务数据、重复 OPEN 和超时均关闭会话
```

```text
Relay 授权模式 = 本地同时配置受信公钥与宿主身份 → 双向 TLS 校验客户端本地名单 → 发送新随机挑战 → 接收唯一凭证 → 验证 Relay 签名、证书指纹、宿主、用途、挑战和短期有效性 → 才允许访问插件；不完整配置或验证失败关闭连接
```

```text
会话 = 上层已经独立完成宿主身份认证和授权 → 创建受限桥接 → 初始无 socket；当前原语未接入外部入口
TCP 打开 = 通道名映射固定本机原协议端口 → 每个会话同名通道只允许打开一次（重试须重建会话）→ 有界等待连接 → 注册独立读取循环，避免旧 EOF 事件与新连接混淆
TCP 下行 = 原协议 TCP 读取至多 16 KiB → 异步交给所属通道的发送回调 → 回调完成前停止读取以应用背压 → EOF 通知上层但保留另一方向，错误关闭通道
TCP 上行 = 已打开通道 + 大小不超过 16 KiB 的非空数据 → 串行写入 TCP → 上层 FIN 仅关闭发送方向 → 两方向均结束后释放连接；写入失败关闭该通道，不得指定目标 IP 和端口
发现 UDP = 创建独立回环 socket → 仅向本机 38850 发送受限报文 → 收到的回环报文原样按报文边界交给回调 → 无网络监听入口
数据通道适配 = 为四路 TCP 与发现 UDP 分配独立可靠有序通道 → 每条消息以操作字节标记 DATA 或 FIN → 校验消息长度、通道和 FIN 边界 → DATA 转交桥接，TCP FIN 半关闭对应写方向 → 回环数据或读取 EOF 反向封装 → 同路接收必须串行，发送回调须提供背压
WebRTC 工作组件 = 上层授权后通过私有标准输入提供 SDP 和 ICE → 绑定指定本地 UDP 端口 → 宿主主动创建五个固定标签的可靠有序 DataChannel → 客户端只可发起无业务数据的 Bootstrap 通道用于协商 SCTP，其余客户端创建通道一律拒绝 → 每个宿主通道打开后连接本机桥接 → 数据以有界队列逐通道顺序消费 → 发送等待缓冲低于上限，超限或出错关闭整个会话 → 私有输出返回 answer 和候选；没有自行提供公共信令入口
进程入口 = 显式 `--original-tunnel` + 本机回环/内网 IPv4 + 0 或合法偶数端口 + STUN 地址 → 禁止通配或公网监听 → 只接受长度受限的私有信令包 → 任意无效包报错并退出
插件本机试验入口 = 原插件连接同时满足真正回环来源/目标与来源策略 + 显式有效 Bearer 令牌 + 协议 v2 → 接受 rtc.original.offer/ice/stop → 排他获取媒体租约 → 绑定本机已分配的回环或私有 IPv4，缺省回环 → 私有管道交换 offer/answer/ICE → 按 ID 隔离旧会话 → 失败、停止或断线时关闭进程并释放租约；账号名和回环免令牌不能进入，非回环信令一律拒绝
局域网信令网关 = 用户显式指定本机私有 IPv4 + 服务端证书与客户端证书指纹白名单 + 本机宿主令牌文件 → TLS 双向证明并校验指纹及有效期 → 限定允许的浏览器 Origin、路径、连接数和消息大小 → 向本机插件以显式令牌认证 → 仅转发原协议 offer/ICE/stop，绑定服务端配置的本机 UDP 地址 → 客户端负责验证网关证书 → 中止时关闭插件会话；不提供任意代理或公网监听
网关 WebSocket = 有界 HTTPS 升级校验 GET /original、Host、版本、key、Origin 和无请求体 → 系统 WebSocket 处理帧 → 只允许一条会话的单次 offer、匹配 ID 的 ICE/stop → 仅向对应客户端回传该会话 answer/ICE/状态 → 插件心跳独立维护；密码、令牌与地址不写入日志
网关 Host = 原监听 IPv4 与端口 或 网关证书 SAN 明确匹配的 DNS 名称与同一端口 → 拒绝通配名称、CN 回退、错误端口和非法 authority → 再执行既有升级校验
网关托管 = 插件本地私有配置缺失或 disabled → 不启动；显式 enabled + 验证绝对证书/密码/令牌路径、指纹和内网绑定 → 启动包内 BrowserMedia 网关 → 等待就绪 → 插件停止时终止并回收；失败时保留原插件能力并报告网关未运行，凭据文件只由本机管理员管理
就绪消息 = 桥接通道成功打开后发送单字节 READY(2)；此前客户端不得发送业务数据 → 接收队列只接受 DATA(0) 和 FIN(1) → 重复或非法标签、非法帧、溢出或不可靠通道终止会话
断线 = ICE 失败、断开或关闭，或业务通道异常关闭 → 停止接收和转发 → 取消各通道队列并关闭本机原协议连接 → 上层按会话代次释放远程输入
终止 = 取消会话 → 关闭四路 TCP 和 UDP → 不再接受写入 → 等待读取任务退出
验证 = 使用独立回环假服务替换测试端口 → 验证四个通道双向数据、边界/未知通道拒绝、UDP 报文和会话释放 → 不推断原厂会话、双 NAT 或客户端已支持
```

```text
接收聚合 offer = 网关已认证 + 明确允许中转 → 从内层 TLS 取控制端证书指纹 → 传递给已认证插件
插件 = 检查本机反向配置允许 → 传本机配置路径及对端指纹给工作组件 → 校验目录证书与配对 → 临时凭证仅进 ICE 内存
选路 = 直达时固定 UDP 端口 + 本地 STUN → 授权中转时仅用 TURN 和系统动态端口，避免与插件 TCP 监听冲突 → 协商候选 → 断开释放工作组件
```

```text
请求根路径 = 读取内嵌 HTML 模板 → 只替换固定标记对应的本地程序集资源 → 缓存组装后的单页 → 维持既有 ContentType
```

```text
网关授权 = mTLS 名单 + 凭证验签 + 当前挑战 + 控制端与宿主 + 有效期
若设 relayWatchFile = 核对配置路径、证书和宿主指纹 → mTLS /grants/watch → 只发控制端指纹 → 收到授权后才连本机插件
目录监听 = 限定宿主角色、配额和首包时限 → 检查当前配对 → 每 4 秒重新验证并发送存活 → 换证、移除、降级立即关闭匹配监听
宿主监听 = 等待存活最长 12 秒 → 任意异常、取消或超时终止媒体与信令 → 释放端口
若只设签名 = 旧凭证剩余时间内发随机挑战 → 客户端核对会话后向原目录请求新的凭证 → 网关只消耗当前待答挑战 → 重新计时，逾期断开
纯本机名单 = 不使用目录凭证或监听 → 仍校验证书当前有效且只允许原协议通道
客户端已设目录但没有网关挑战 = 拒绝降级；仅本地名单且未选目录 = 保留原流程
```

```text
已经连接 + ICE disconnected → 标记暂时检查中 → 保持底层保活、原信令和授权续验，队列仍有界
同一连接恢复 connected → 清除暂失标记，返回真实路径 → 既有通道继续传输，不重复创建会话
ICE failed / closed 或信令、数据通道错误 / 撤权 / 主动取消 → 立即执行已有一次性失败和回收逻辑，不等待保活
隔离双 NAT → 发现和 hello 后仅阻断两端 UDP，超过暂失阈值后恢复 → 两侧重回 connected → 原会话四路逐字节与半关闭
同样阻断直至失败 → 确认主动结束且本机适配端口回收
```

```text
未设宿主监听的原协议网关 → 续验检查签名、一次性挑战、双方身份与旧有效期
新截止更早或已到期 → 终止；更晚 → 原流程更新；相同 → 本张无法再延长，到原截止终止
剩余时间已短至可能触发客户端防频繁挑战限制 → 不再发起挑战，严格等到原截止或上层取消
宿主监听模式 → 由配对到期事件关闭监听并沿用现有回收逻辑
```

## 同域名路径前缀与公网 CA 校验（Relay 443 反代兼容）

```text
反向服务配置 OriginalReverseService =
  relayUrl 支持 {basePath}/rendezvous/host（basePath 为空或单段 ^/[a-z0-9][a-z0-9_-]{0,31}$）
  relayFingerprint 支持 64 位 SHA-256 指纹，或当 relayUrl 为公网 DNS 域名时支持显式 "ca"
反向代理 OriginalReverseAgent =
  校验 relayUrl 为 {basePath}/rendezvous/host → 派生 {basePath}/rendezvous/data
  证书校验支持 64 位 SHA-256 指纹或（仅公网域名）显式 "ca" 系统根 CA 链校验
宿主授权监听 OriginalAuthorization =
  relayUrl 支持 {basePath}/rendezvous/host 或 {basePath}/grants/watch → 派生 {basePath}/grants/watch
  复用 RelayDirectoryClient.CreateSocket（同时支持前缀与公网 CA 校验）
```

## 动态 Relay 控制端信任、网关元数据上报与一键绑定

```text
网关动态信任 OriginalGatewayService / OriginalTlsGateway =
  若 controllerFingerprints == "relay"：
    强制同时提供 relayGrantPublicKeyFile 与 relayWatchFile（缺一直接拒绝）
    mTLS 阶段要求客户端提供当前在有效期内的证书（验证私钥持有，不做静态指纹白名单拦截）
    随后必须通过 32 字节挑战 RSA-SHA256 验签与 /grants/watch 实时存活监听，才可接入本机插件
  否则沿用原 1–64 枚 64 位 SHA-256 静态白名单校验

宿主网关元数据上报 OriginalReverseService / OriginalReverseAgent =
  OriginalReverseConfig 可选读取 gatewayName / gatewayFingerprint（或从同目录 original-gateway.json 读取网关证书 SAN 与 SHA-256）
  OriginalReverseAgent 收到 route.host.ready 后，若提供合法网关三元组，发送 { type: "route.host.meta", gateway: { name, port, fingerprint } }

一键绑定向导 BrowserMedia --setup-relay =
  在目标数据目录创建独立 host.pfx、gateway.pfx（SAN=DNS:gateway.local）与随机密码文件
  支持 --bind-uri "aasc-bind://v1?..."（一次性令牌）或 --relay / --account / --password / --totp 完成 /enroll(role=host)
  写出 original-gateway.json（controllerFingerprints="relay" + grant.pub.pem + relayWatchFile）与 original-relay.json
  BrowserMedia 所有 PKCS#12 证书加载统一使用 RelayDirectoryClient.TlsKeyStorageFlags（Windows 走非持久化 UserKeySet 兼容 Schannel，非 Windows 走 EphemeralKeySet）

Relay 认证后原协议账号下发 =
  RemoteGamepadPlugin(session.ready) → 仅当 originalAllowed == true 且 config.Account 非空时附带 originalAccount
  OriginalTlsGateway(gateway.ready) → 仅在 mTLS + 短期 grant 验签与插件认证全部通过后，在 gateway.ready 中附带可选 account（长度 1–128 且无控制字符），绝不向 Relay 服务器上报

反向 Relay 媒体出站网卡解析 =
  OriginalTlsGateway → 若网关监听在回环地址且启用反向 Relay（OriginalAuthorization.RelayUrl 非空），通过 MediaSourceAddress.ChooseAsync 按 Relay 目标主机解析真实出站本地私网 IP 作为 originalBind（若 Relay 本身为回环测试则保持回环地址）
  OriginalTunnelProgram → 若传入 bind 为回环地址但启用了非回环 TURN 或 STUN，自动通过 MediaSourceAddress.ChooseAsync 解析真实出站网卡 IP 绑定 RTCPeerConnection，避免 Windows 回环 Socket 无法发出公网 STUN/TURN 包

Windows 子进程句柄白名单隔离 LocalWorker / WorkerProcess =
  Windows 平台 → CreatePipe 创建 stdin/stdout/stderr 三对匿名管道，仅子端保留 HANDLE_FLAG_INHERIT、父端 SetHandleInformation 清除继承标志
  → InitializeProcThreadAttributeList + UpdateProcThreadAttribute(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, [childIn, childOut, childErr])
  → CreateProcessW(EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT, bInheritHandles=true)
  → 立即关闭父进程持有的子端句柄，将子进程挂入 KILL_ON_JOB_CLOSE JobObject，返回封装的 WorkerProcess（禁止向子进程泄漏宿主 38850 等 Socket 句柄）
  非 Windows 平台 → 沿用 System.Diagnostics.Process 包装为 WorkerProcess

OriginalTunnelPeer 与 OriginalProtocolBridge 低延迟参数 =
  OriginalProtocolBridge: 所有本机 127.0.0.1 4 路 TcpClient 创建即设置 NoDelay = true（含重连新实例）
  OriginalTunnelPeer:
    QueueDepth = 256（每路入站有界 Channel 容量）
    TuneSctpLowLatency（首个通道打开时一次性执行，反射查找字段存在时生效、异常静默跳过）：
      路径：peer.sctp.RTCSctpAssociation → SctpAssociation._dataSender (SctpDataSender)
      _burstPeriodMilliseconds = 2（原默认 50 ms）
      _rtoMinimumMilliseconds = 200（原默认 1000 ms）
      _rtoInitialMilliseconds = 400（原默认 3000 ms）
      若 _congestionWindow < 65536 → 抬升至 65536（64 KiB，消除原 4380 B 首帧慢启动）
    SendAsync 按通道出站背压水位：
      Video 通道：bufferedAmount > 64 KiB（65536）时按 1 ms 轮询等待，最多 10 秒超时，压低突发帧队列膨胀
      非 Video 通道（Discovery / Input / Messaging / Audio）：bufferedAmount > 256 KiB（262144）时等待，避免控制与测速被视频反压阻塞
    Discovery 通道轻探针：收到 state.Name == null 且 state.Ready 且 data.Length == 9 且 data[0] == 4（Ping）时，不转发到本机 38850，直接将首字节改为 5（Pong）原样回发 9 字节给对端测 RTT
    Audio 通道可选 Opus 压缩（仅当客户端以单字节 OPEN_OPUS(6) 开通时启用，旧客户端发 OPEN(3) 保持原始透传）：
      OriginalTlsGateway 在 gateway.ready 中声明 audioOpus: true
      OriginalTunnelPeer 收到 Audio 通道 OPEN_OPUS(6) → 打开 127.0.0.1:38840 → 发送 READY(2)
      下行读取 38840 字节流 → 增量按原协议 [Int32LittleEndian len][len B PCM] 拆帧（校验 0 < len <= 65536 且 len % 4 == 0）→ 按 10 ms（1920 B / 480 samples）切块：
        全零静音块 → 累计计数，发 [7, count]（最多合并 255 帧或在首个非静音块前刷新），静音带宽近似 0 kbps
        非静音块 → Concentus IOpusEncoder（48000 Hz / 2 ch / RESTRICTED_LOWDELAY / 64000 bps）编码 → 发送 [6, ...opusBytes]
      上行仍按原 DATA(0) 透传写回 38840
    Input 通道可选 1 MiB 带宽测速限流（仅当客户端以单字节 OPEN_BITRATE_CAP(8) 开通时启用，旧客户端发 OPEN(3) 保持原始透传）：
      OriginalTlsGateway 在 gateway.ready 中声明 inputBitrateCap: true
      OriginalTunnelPeer 收到 Input 通道 OPEN_BITRATE_CAP(8) → 打开 127.0.0.1:38820 → 创建 InputBitrateCapFilter(1_048_576) → 发送 READY(2)
      下行读取 38820 字节流（DATA(0)）：
        Stage 0（读首 4 字节 Int32LittleEndian totalBytes）：
          若 totalBytes <= 0 或 totalBytes > 64 MiB → 原样透传并切 Stage 2
          否则 target = Math.Min(totalBytes, 1_048_576) & ~1；remainingForward = target；remainingDiscard = totalBytes - target；发送 [0, LittleEndian(target)] 并切 Stage 1
        Stage 1：先按 DATA(0) 转发 remainingForward 字节给客户端；再在宿主本机静默丢弃 remainingDiscard 字节；两者归零后切 Stage 2
        Stage 2：后续字节全部按 DATA(0) 透明透传
      上行及 FIN 均保持原有语义不变

移动网快速回退与切网租约容错 =
  RemoteGamepadPlugin(rtc.original.offer)：若 host.GetCapabilities().UnavailableReason == "native_session_active"，最多循环等待 20 × 100 ms（2 秒）；超时仍活跃才返回 native_session_active
  OriginalTunnelSession.Start：MediaLease.Gate.Wait(2000, token) 替代 Wait(0)，避免直达回退 TURN 或切网重连时被旧工作进程退出尾巴误拒 media_busy

反向 Relay 公网 STUN 派生与 NAT 打洞 =
  OriginalReverseConfig 增加可选 stunServer 字段
  OriginalReverseService.ResolveStunServer(configured, relayUri):
    若 configured 非空 → 校验严格格式 stun:<host>:<port>（禁止空白/控制字符，合法 IPv4/IPv6 字面量或 DNS 域名，端口 1..65535）
    否则 → 由 relayUri 派生 "stun:" + relayUri.Host + ":" + relayUri.Port（如 wss://120.79.245.103/vd-relay/rendezvous/host → stun:120.79.245.103:443）
  RemoteGamepadPlugin 处理 rtc.original.offer 时：
    若 turnConfig == null 且 ice.StunServer 为空 且 originalRelay.Connected 且 originalRelay.StunServer 非空：
      使用 originalRelay.StunServer 并将 allowRelayStun = true 传给 OriginalTunnelSession.Start → WebRtcBridge.CreateOriginal
    WebRtcBridge 仅在 original && allowRelayStun 时使用 OriginalReverseService.NormalizeRelayStun 校验，其他路径（含 remote-options.json / config.set）保持 OptionStore.NormalizeStun 私网 IPv4 限制不变

宿主托盘右键扫码绑定公网 Relay（2026-12-25） =
  BrowserMedia --bind-relay-web --dir <pluginDataDir> --plugin-token <admin-token.txt> [--relay wss://c.aasc.us/vd-relay/devices] [--pin ca] [--name <hostname>] [--no-browser]:
    仅绑定 TcpListener/HttpListener 到 127.0.0.1:<OS随机空闲端口>（拒绝非回环与跨源请求）
    生成 32 字节随机 state，输出 {"type":"bind.listening","url":"http://127.0.0.1:<port>/?s=<state>"}；未传 --no-browser 时用默认浏览器打开该 URL
    GET /?s=<state> → 校验固定时间 state → 返回零外链本地绑定 HTML 页（展示宿主名、Relay 地址/指纹、自动拉取审批二维码 SVG 与 4 位确认码并每 2 秒轮询）
    POST /api/create?s=<state> → 校验 state → 调用 RelayDirectoryClient.CreateJoinRequestAsync(relay, pin, "host", hostName)
      若捕获 HttpRequestException / AuthenticationException / IOException 且 relay.Host=="c.aasc.us" 且 pin=="ca"：
        调用 RelayAccountStore.TryResolveDefaultPublicRelayIpEndpointAsync(relay, pin) → DNS 解析 IPv4 构造 wss://<ipv4>/vd-relay/devices + DefaultPublicRelayIpPin → 重试 CreateJoinRequestAsync
        成功后将 active 更新为 (effectiveUri, effectivePin) 并返回 approveQrSvg、code、ttlSeconds、requestId、relayUrl、relayPin、fallbackResolved（pollSecret 仅保留在本地内存不暴露给页面）
      否则直接返回 approveQrSvg、code、ttlSeconds、requestId、relayUrl、relayPin（pollSecret 仅保留在本地内存不暴露给页面）
    POST /api/poll?s=<state> → 校验 state → 调用 RelayDirectoryClient.PollJoinStatusAsync →
      pending/expired 原样返回
      approved → 若含 grantPubPem 则写入 <dir>/grant.pub.pem（校验 PEM 头尾与 RSA 公钥合法性）→ 调用 RelayHostSetup.SetupWithBindUriAsync 自动生成 host.pfx/gateway.pfx/relay-cert.pwd、完成 /enroll 并写出 original-gateway.json 与 original-relay.json → 输出 {"type":"bind.completed","account":owner,"hostName":hostName} → 返回 {status:"bound", account, hostName} 并在 1.5s 后关闭本机端口退出
    空闲或总超时 5 分钟自动关闭端口退出

  RemoteGamepadPlugin + RelayTrayIcon（仅 NET471 且 Environment.UserInteractive 且非无头测试）:
    Start() 启动独立 STA 线程承载 NotifyIcon("AASC 公网助手") 与 ContextMenuStrip：
      - 「绑定公网 Relay（手机扫码）…」→ 终止旧绑定子进程（如有）→ 启动 BrowserMedia.exe --bind-relay-web（自动解析 pluginTokenFile 与已有 relayUrl）→ 后台读取 stdout 收到 bind.completed 后自动 ReloadOriginalRelayServices()（安全停旧 originalRelay/originalGateway 并按新配置重新启动）并弹出托盘气泡提示成功
      - 「查看当前公网状态」→ 显示气泡（已上线 / 重连中 / 未绑定 / 错误码）
      - 「打开插件管理网页」→ 打开 http://127.0.0.1:38890/
    Stop() → 释放绑定子进程并退出 STA 消息循环、销毁 NotifyIcon，不残留幽灵托盘图标

公网隧道受控 Plugin 通道（2026-12-25 Phase 4A） =
  RemoteGamepadPlugin:
    Start() 额外绑定回环专用监听器 tunnelPluginListener（http://127.0.0.1:<tunnelPluginPort>/）
    AcceptTunnelPluginAsync() → HandleAsync(ctx, tunnelOnly: true):
      仅允许 WebSocket /session（拒绝 GET / 与查询串）
      强制首帧为 session.challenge(protocol=2)，下发 32B 随机挑战后强制校验 kind=="relay.grant"
      强制 localAllowed = false、bearerAuthenticated = false，绝不回退回环免认证/旧令牌/账号名
    Start(OriginalTunnelSession) 将 --plugin-port <tunnelPluginPort> 透传给 BrowserMedia --original-tunnel

  RelayPluginGrant:
    若存在 relay-plugin-grant.json → 严格按既有静态 controllers[] 白名单与 claims.Exp 校验（100% 兼容旧行为）
    否则若 original-gateway.json 启用且 controllerFingerprints=="relay" 且配置 relayGrantPublicKeyFile/relayWatchFile/hostDeviceId →
      按 relayGrantPublicKeyFile 验签 aasc-plugin-grant-v1（aud==hostDeviceId、challenge 匹配、30s 握手防重放）
      返回动态 RemoteAccess（scopes 取 claims.Scopes ∩ RemoteAccessPolicy.Scopes，会话有效期与外层隧道撤权监听绑定）
      StillAllowed 持续核对 original-gateway.json 仍启用且未切换策略

  OriginalTlsGateway / OriginalTunnelPeer:
    RemoteGamepadPlugin(session.ready) 返回 originalTunnelPlugin = originalAllowed && File.Exists(BrowserMediaPath) && tunnelPluginPort > 0
    gateway.ready 声明 pluginChannel = originalTunnelPlugin
    客户端按需在 rtc.original.offer 中携带 enablePlugin = true（旧客户端不带此字段，保持 5 通道零回归）
    OriginalTlsGateway 仅在 pluginChannel && offer.enablePlugin == true 时透传 enablePlugin = true
    RemoteGamepadPlugin 仅在 request.EnablePlugin == true 时将 --plugin-port <tunnelPluginPort> 透传给 BrowserMedia --original-tunnel
    OriginalTunnelProgram 解析可选 --plugin-port <1024..65535> 传入 OriginalTunnelPeer
    OriginalTunnelPeer 仅当 pluginPort > 0 时创建可靠有序 DataChannel "Plugin"：
      客户端发 OPEN(3) → 连接 127.0.0.1:pluginPort（NoDelay=true）并回 READY(2)
      DATA(0) 双向透传、FIN(1) 半关闭；Plugin 通道 TCP 异常仅关闭自身 socket，不触发整条视频隧道 Fail()

双向 < 32 MiB 剪贴板文件传输 ClipboardFileBridge（2026-12-25） =
  常量：MaxFileBytes = 32 * 1024 * 1024 - 1（严格 < 32 MiB）、MaxBatchBytes = 32 * 1024 * 1024 - 1、MaxFiles = 8、ChunkBytes = 65536
  剪贴板读写实现：
    Windows（net471）：使用纯 Win32 P/Invoke（OpenClipboard(0) + IsClipboardFormatAvailable(CF_HDROP=15) + GetClipboardData(CF_HDROP) + shell32 DragQueryFileW 读取；GlobalAlloc(GMEM_MOVEABLE) 写入 DROPFILES UTF-16 双零终结路径 + Preferred DropEffect=DROPEFFECT_COPY(1)），不再为轮询新建 WinForms STA 线程
    文件边界校验：仅拒绝目标文件本身为目录/设备/符号链接（重解析点）以及 UNC 路径与非法文件名，不再因 OneDrive 等父目录带重解析点误拒正常文件
  权限：
    clipboard.files.get / clipboard.file.read → 须同时具备 Has("clipboard") && Has("files.read")（且授权模式有效）
    clipboard.file.put / clipboard.file.write / clipboard.file.finish / clipboard.files.commit → 须同时具备 Has("clipboard") && Has("files.write")
  远端 → 本地：
    WatchClipboardAsync 在共享 fileClipboardGate 保护下检查 Win32 GetClipboardSequenceNumber()；无论是否为文件剪贴板，序列号变化即推进 lastFileClipboardSequence 避免重复读取；若包含合法 CF_HDROP 文件清单（1..8 项普通文件、单文件与总计 < 32 MiB）：
      生成会话作用域一次性令牌映射（token -> validatedFullPath, name, size），仅向订阅且具备 files.read 的客户端推送轻量元数据 { type: "clipboard.files", sequence, clipboardFileItems: [{ token, name, size }] }
    客户端拉取：clipboard.file.read(token, fileOffset) → 核对 token 有效与 Regular 边界 → 每次返回 <= 64 KiB Base64 块与 offset/eof/fileHash
  本地 → 远端：
    客户端对每文件依次发 clipboard.file.put(batchId, name, size) → clipboard.file.write(transfer, offset, base64) → clipboard.file.finish(transfer, offset, sha256) 写入隔离临时目录 <dataDir>/transfer/clip-<sessionId>/<batchId>/
    全部完成后发 clipboard.files.commit(batchId) → 在 fileClipboardGate 锁内调用 WriteDropList(paths) 并同步更新 lastFileClipboardSequence 防回声 → 回复 clipboard.files.accepted(sequence)
    会话结束自动清理 <dataDir>/transfer/clip-<sessionId>/ 临时目录

公网受控 TCP + UDP 局域网端口转发与无画面轻量模式（2026-12-25 Phase 4B） =
  RemoteAccessPolicy.Scopes 新增 "port.forward"
  OriginalConnectionGrant.VerifyPluginScope(token, controller, challenge, requiredScope):
    复用同一组 RSA 公钥 PEM 验签 aasc-plugin-grant-v1（scope=="plugin.session", aud==host, sub==controller, challenge==expected, 30s 窗口, scopes 含 requiredScope）
  OriginalTlsGateway:
    并发信号量提升至 2（由后端按槽位隔离：至多 1 路原协议媒体会话 + 1 路独立 forwardOnly 会话）
    gateway.challenge 附带可选 forwardChallenge（32B Base64Url）；gateway.authenticate 可选携带 forwardToken → 验签 port.forward 后标记 forwardAuthorized = true（纯静态指纹模式 grants==null 时默认 forwardAuthorized = true）
    gateway.ready 声明 portForward = forwardAuthorized && originalTunnelForward, forwardOnly = forwardAuthorized && originalTunnelForward
    rtc.original.offer 仅在 forwardAuthorized 时允许透传 enableForward / forwardOnly
  RemoteGamepadPlugin:
    session.ready 附带 originalTunnelForward = originalAllowed && File.Exists(BrowserMediaPath)
    处理 rtc.original.offer：
      若 request.ForwardOnly == true：走独立 forwardOnlyOriginal 槽位（跳过 native_session_active 检查，不占用 MediaLease.Gate），向 BrowserMedia 传递 --enable-forward --forward-only
      否则：沿用 original 槽位与 MediaLease.Gate，若 request.EnableForward == true 追加 --enable-forward
  ForwardTargetPolicy.IsAllowed(string host, int port, bool isUdp):
    校验 port in 1..65535 且 IPAddress.TryParse(host, out ip)（拒绝域名解析避免 DNS Rebinding SSRF）
    映射 IPv4-mapped IPv6 到 IPv4 后检查：
      允许：Loopback (127.0.0.0/8, ::1)、RFC1918 (10/8, 172.16/12, 192.168/16)、IPv6 ULA (fc00::/7)、IPv6 Link-Local (fe80::/10)
      拒绝：0.0.0.0 / ::、169.254.0.0/16（APIPA/云元数据）、224.0.0.0/4 / ff00::/8（组播）、255.255.255.255（广播）、全部公网 IP
  ForwardTunnelHost（挂载于 OriginalTunnelPeer）:
    ForwardTcp（ordered=true，单会话上限 64 并发流）：
      帧头 [1B op][4B UInt32LE streamId][payload<=16379B]
      op=1 OPEN_REQ(JSON {host,port}) → ForwardTargetPolicy 放行后 TcpClient.ConnectAsync(NoDelay=true) → 回 op=2 OPEN_OK（失败回 op=3 OPEN_ERR）
      op=4 DATA 双向透传、op=5 FIN 半关闭、op=6 RST 立即关闭并移除
    ForwardUdp（ordered=false, maxRetransmits=0，单会话上限 128 流，60s 空闲自动清理）：
      C2H 帧 [op=1][4B flowId][1B addrLen][addrUtf8][2B portLE][payload<=16000B] → ForwardTargetPolicy 校验 → 分配/复用每 flowId UdpClient 发送并异步收包回发 [op=2][4B flowId][payload]
      op=3 CLOSE 主动回收 flowId
    异常隔离：ForwardTcp / ForwardUdp 内部异常绝不调用主隧道 Fail()
```

## 2026-12-26 · Linux 宿主进程内复用

```text
网关 → 将严格 HTTP 升级校验提取为共享方法，现有 CLI 继续验证 Host、Origin 及请求头
反向代理 → 导出可传取消令牌、证书与就绪回调的运行方法，原 CLI 参数不变
若调用方启用控制心跳 → /rendezvous/host 空闲 20 秒发 PING，10 秒无 PONG 结束路由并重连。旧 CLI 保留原行为
授权 → 调用方传入宿主身份并显式等待 watch，未连接直接失败。原 CLI 仍按配置选择 watch 或续验
轻量 Peer → 可选注入本机目标限制，必须先通过 ForwardTargetPolicy
TCP OPEN → 原子预留含建连中的名额，连接成功先发 OPEN_OK，背压超时终止对应流
TCP 非法帧 → 头不足时丢弃，超长 OPEN 拒绝，已有流超长 DATA 只重置该流，避免可靠载荷截断
UDP 数据报 → 逐包校验，按 flowId 固定目标和回包来源，限制并发与队列
停止 → 取消在途工作、关闭转发 socket、等待回收，保留原厂会话隔离
```


## 双栈 OfficeTransport（pion/ice/v4 + QUIC）通用隧道与反向端口转发

```text
OfficeTransport 通用隧道模式（tools/OfficeTransport/tunnel.go）=
  settings 新增可选 Mode（空或 "office" 保持既有办公模式不变；"tunnel" 进入通用多路隧道模式）
  复用完全相同的 identity()、newICE()（UDP4 + UDP6 全网卡全局单播 + STUN srflx / TURN relay）、gather()、addCandidates()、credentials()、dialICE()、selected()、establish()
  tunnel 模式 QUIC 配置：MaxIncomingUniStreams = 16，单流接收窗口 1–16 MiB，连接窗口 2–32 MiB
  支持 8 条独立单向有序流（通道号 30..37，最大单帧 32 KiB）：
    30=Messaging, 31=Input, 32=Video, 33=Audio, 34=Discovery, 35=Plugin, 36=ForwardTcp, 37=ForwardUdp
  每条流独立发送队列（ForwardUdp 满时丢弃新包防阻塞），彼此零队头阻塞

宿主能力协商与进程拉起 =
  RemoteGamepadPlugin(session.ready) 新增 originalTunnelQuic = originalAllowed && BrowserMedia 与 OfficeTransport 均存在
  OriginalTlsGateway(gateway.ready) 新增 quicTunnel = pluginQuic && OfficePeer.Installed
  rtc.original.offer 新增可选 transport("quic"|"webrtc") 与 turnTcp(bool)
  当 transport == "quic" 时：
    RemoteGamepadPlugin 沿用 MediaLease.Gate 与 native_session_active 独占保护，以 --quic（及 --turn-tcp）参数启动 BrowserMedia --original-tunnel
    OriginalTunnelProgram 启动 OriginalQuicTunnelPeer：
      启动本机 OfficePeer(mode="tunnel", server=true, stun/turn)
      → 收集 IPv4+IPv6 候选并回复 rtc.answer（候选 JSON）
      → 喂入对端候选，完成双栈 ICE + QUIC 握手后报告 rtc.state="connected"
      → 按 forwardOnly / enablePlugin / enableForward 挂载与 SIPSorcery 版完全一致的 OriginalProtocolTunnel、Opus、InputBitrateCap、Plugin 辅助通道及 ForwardTunnelHost

宿主双向端口转发引擎（ForwardTunnelHost）=
  基于 ITunnelChannel（同时支持 SIPSorcery RTCDataChannel 与 QuicTunnelChannel）
  保留既有正向操作码（ForwardTcp 1..6，ForwardUdp 1..3）
  新增反向监听与转发：
    ForwardTcp:
      10 RevListenReq(listenId, { protocol, port, bindAll }) → 校验 port ∈ [1024, 65535]、监听总数 ≤ 16；默认绑 127.0.0.1（bindAll=true 绑 0.0.0.0）
      → 成功回 11 RevListenOk，失败回 12 RevListenErr（invalid_port / limit_reached / port_in_use）
      13 RevUnlisten(listenId) → 关闭监听及所属反向流
      TCP 入站连接 → 分配 streamId（总反向 TCP 流 ≤ 64），发 14 RevTcpAccept(streamId, 4B listenId) → 等待 15 RevTcpAcceptOk（10s 超时或 16 RevTcpAcceptErr 关闭）→ 双向传输 17 RevTcpData / 18 RevTcpFin / 19 RevTcpRst
    ForwardUdp:
      UDP 入站数据报（≤ 16000 B）→ 按源端点映射 flowId（总反向 UDP 流 ≤ 128），发 10 RevUdpH2C(flowId, 4B listenId + payload)
      收到 11 RevUdpC2H(flowId, payload) → 原路发回对应远端源端点并刷新活跃时间
      收到 12 RevUdpClose(flowId) 或 60s 空闲 → 释放 flow
    通道关闭或 StopAsync → 立即关闭全部反向监听、TCP 连接与 UDP 流
```
