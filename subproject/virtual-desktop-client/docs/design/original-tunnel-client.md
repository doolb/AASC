# 原协议 UDP 聚合客户端设计

跨网信令支持 Relay 反向路径：客户端先按 Relay 设备授权申请路由，在字节流内部仍通过双向 TLS 验证宿主固定证书和本机证书，再按既有网关协议协商 UDP。WPF 与 Android 已提供试验入口，实机、公网部署与 TURN 尚待验收；局域网原厂直接发现和直连不经过该路径。

WPF 聚合入口增加显式反向 Relay 选项：控制端填写 Relay 目录、目录指纹、宿主设备指纹、网关证书指纹和网关证书名称，加载本机设备证书；网关证书名称用于内层 TLS 名称校验，不要求宿主有可直连的 IPv4。原协议发现仍通过聚合会话的本机回环端点完成，视频继续使用原播放器。选项默认关闭，关闭时保留原有直连网关的地址校验与行为。此路径仅转发认证信令，UDP 连通及媒体回退需另行验证。

## 目标与兼容性

在现有 WPF 原协议播放器旁增加独立的 UDP 聚合连接方式：使用客户端证书连接宿主网关并验证固定服务证书；如网关要求 Relay 授权，则向目录申请绑定当前挑战和设备身份的短期凭证。认证后由 WebRTC 单 UDP 会话承载原协议发现与四条 TCP，继续使用现有原窗口、原厂协议处理、视频解码和输入链路。

原有插件连接与原协议局域网直连入口继续保留；局域网直接发现与直连不经过 Relay、STUN 或新隧道。新连接按用户显式选择启用，缺少证书、目标身份、授权、信令或网络时报告失败，不回退到未认证通道。

## 本机适配与安全边界

聚合客户端仅绑定回环动态端口，分别为发现 UDP 和四条 TCP 提供会话私有端点；原协议发现报文和 hello 经发现 DataChannel 保持报文边界，TCP 字节流分别经可靠有序通道保持流控与 FIN。每条 TCP 在本地客户端实际接入后发送 OPEN，等待宿主 READY 才传输；宿主可能在 hello 后才开始监听。本机动态端口避免与原厂 38850/38810 等固定端口冲突，不允许来自其他主机的连接。

证书私钥与密码由用户提供，密码仅用于当前会话，宿主与 Relay 的服务证书按各自指纹、名称和有效期核验；授权凭证不保存或输出日志。失去信令/ICE、原始连接、会话退出时关闭本地监听、UDP、DataChannel 和证书并释放输入，等待有界任务退出。当前网关和 STUN 仍只限内网，客户端实现不代表公网打洞、安全审计或真实 Streamer 已验收。

Android 在既有原生原协议播放器旁增加独立聚合入口，复用相同传输契约；通过系统文件选择器读取用户指定的 PFX，密码仅留在当前页面内存，不通过 Intent 或普通设备配置传递。首次连接需用户手动选择证书并填写网关指纹和可选 Relay 授权；MediaCodec/AudioTrack、视频窗口和输入释放继续复用原路径。退出和异常释放通道及证书，不自动连接明文辅助插件。Android 原有局域网直连入口不变。浏览器不能直接为原厂 TCP 协议建立任意套接字，需要独立实现或使用现有 WebRTC 媒体。

## Android 反向选择与连接快照（P1.1）

设备页允许仅填写原厂账号进入聚合设置，空地址不覆盖已有直连记录。默认关闭反向选择，启用后只使用目录路由与网关证书名称，隐藏无关的地址输入提示。两端共用地址、端口、指纹、目录和目标校验。认证前固定本次输入，取消、后台或证书读取失败不启动会话，不自动回落。反向连接没有可测的宿主 IP，面板显示 ICMP 不可用，保留帧率、解码和载荷数据。实际媒体路径单独验收。

## 独立验收版

仅显式设置 VdTestProfile=true 时构建独立调试应用，名称带“验收”，包名和图片剪贴板 provider 变为独立标识，系统隔离其文件与偏好。不替换正式应用，不从生产应用复制数据。仅在授权的手机空闲时运行。

## 聚合路径诊断

客户端以 ICE 实际选中的候选对标识媒体直达或 TURN，反向信令单列。界面仅显示路径类型，不包含凭据或候选地址。隔离测试在进程内另核对选中对端确为另一侧转换后的地址。

2026-12-23 Windows 外网复测显示 UDP 直达和 TURN 中转均能取得 RTT，但 Video 负载、格式、整帧、切片、IDR、解码和呈现全部为零。因此诊断重点从 D3D11/Wine 兼容性前移到 `StartReceiving`、四路本地 TCP 回环及宿主视频发送阶段；客户端增加不含敏感信息的通道阶段日志，避免把“ICE 已连通”误判为“视频已建立”。

2026-12-24 进一步复测显示 WPF 已可在公网建立 `UDP 直达`，但 `Input` 通道出现大量 `16385 B` 数据包并在 `count=331` 时队列溢出、同期 `Video` 为 `0 B`。为定位五通道映射或协议消费差异，在 `OriginalTunnelClient` 中新增统一五通道脱敏摘要（含 `udp-direct`/`turn-udp`/`turn-tcp`、每通道 `dcId`/label/本地端口、READY 与本地 TCP accept/READY 相对时间、收发包数、累计字节、首包/首数据包长度、最大包长度与最近收包时间），并消除 WPF `DirectRemoteSession` 中 `StartReceiving` 的重复触发；本轮先在 WPF 落地实测，不丢弃 Input 包，也不记录任何载荷或凭据。

2026-12-24 五通道实测与 `VirtualDesktop.Net.NetDataClient.TryMeasureBitrate` IL 核证确认：`Input`（宿主 38820）在 READY 同毫秒收到的 `5 B`（帧头 + 4 B `Int32` 长度）及后续 `16385 B` 满块是原厂协议的带宽测速流；宿主 `ConnectionManager` 在测速发送与带宽握手完成前不会进入 `IsConnected=true` 或启动视频/音频推流。WPF `DirectRemoteSession` 与 Android `DirectSession` 在四路 TCP READY 后均在后台调用原厂 `NetDataClient.TryMeasureBitrate` 完整消费 `38820` 测速流（完成后才创建 `InputBridge` 写入 `38820`，避免并发读写），同时立即在独立的 `Messaging`（`38810`）通道下发公网目标码率/帧率与 `MeasuredBandwidth`、启动 `video/audio.StartReceiving()` 并发送 `ForceKeyFrame`，防止慢速 TURN 下 6 MB 测速超过宿主等待时限。若宿主 `gateway.ready` 声明 `inputBitrateCap: true` 且 `!EncryptLocalTraffic`，客户端在 `Input` 通道发送 `OPEN(8)`，由宿主将测速流量压至 `1 MiB`（`1,048,576 B`）以兼顾真实公网测速与快速起播；旧宿主或加密流量自动回退 `OPEN(3)`。Android `DirectSession` 同步接入 `OriginalTunnelClient` `Diagnostic` 回调写入 Android Log（`VDClient`）。

## 允许 TURN 回退

Android、WPF 仅在反向 Relay 显式选择后允许直达失败再申请 TURN 候选，默认关闭。认证成功后向固定信任的 Relay 申请仅用于当前会话的临时凭证，优先尝试直达，完成信令但 ICE 无法连通时才重建经过双向认证的路由。可按目录开关再尝试同址 TCP，最多直达、TURN/UDP、TURN/TCP 各一次。拒绝、配额耗尽或凭证异常时提示具体阶段，不能绕过双向 TLS。既有局域网路径不申请凭据。

### 空闲窗口验证与数据隔离

独立验收包初始关闭双向剪贴板同步，直连媒体探针可显式跳过辅助插件。只记录解码提交数量与音频写入字节，不保存画面、PCM、设备内容和账户。正式包保留原有连接和界面设置。

## 2026-12-14 P2 活动会话授权

短期凭证只允许网关开始一次原协议控制会话。启用目录签名时，网关不得在凭证过期后无限延用旧授权。管理员可通过 relayWatchFile 明确选择宿主证书与可信 Relay，网关在建立插件会话之前独立查询，并持续监听该授权。宿主身份来自当前 mTLS，控制端身份来自内层 TLS。任何降级、移除、换证、监听中断、授权心跳超时或证书过期都结束会话。该监听不替换目录上线连接，不转发插件通用操作。

没有设置监听的旧签名模式使用限时续验，网关每次发送新随机挑战，拒绝错会话、错身份、旧挑战及过期凭证。不支持续验的旧端到期退出。客户端已要求目录时，网关跳过挑战应失败。仅配置离线本地证书名单的私网模式及原厂局域网直连仍独立运行。原协议五通道为整体控制权限，不能虚构可从不透明通道剔除输入的只读权限。目录只读拒绝整个隧道，配置和文件等独立操作通过各自授权入口。

## 分项操作授权

现有本地令牌、回环和原厂帐号作为兼容连接入口。新建的 remote-access.json 仅由宿主管理员维护，采用散列的独立随机令牌、有时限的命名配置和明确权限。无策略文件时保留原有入口。启用策略后默认关闭旧回环与账号入口，只有明确配置 allowLegacy 才保留。管理令牌可单独使用，目录可见权不能变成插件授权。新令牌前缀禁止回退到回环或账号。端点沿用原会话，远程客户端不可写权限表，也不能使用被委派的令牌更换管理员令牌或启动原协议隧道。

按媒体、输入、剪贴板、监控、显示、配置、电源区分。原协议的五条通道作为一项，要求回环和独立管理员令牌，且网关只允许白名单信令。插件连接按本次会话的有效范围下发能力，越权消息只返回统一拒绝。范围变更、撤销、过期、策略损坏或不能读取时终止受影响的活动授权并释放输入。宿主操作失败日志只含错误类型，不写请求、异常正文、用户数据和令牌。普通插件的现有局域网 WS 不提供传输加密，只用于受控网络。

## N07 聚合超时与取消

用户发起取消、链路协商超时、存活期内认证超时分别反馈。目录连接、请求发送与等响应共享原有 10 秒预算。网关初始化标明当前阶段，续验失败立即收回，无自动重试或延期。

### 移动网络下的直达重试

Android 手机通过 4G 能看到在线电脑，但 UDP 直达超时。目录查询成功只能说明信令可达。公网设备卡使用已绑定身份进行反向连接时，中转关闭时 Android 最多尝试两次直达，Windows 最多六次。每次最多等待 7 秒 ICE 检查，先释放旧连接，等待 800 毫秒再用同一目标和证书重新认证并收集候选。保持中转默认关闭。手选 PFX 与局域网不新增重试。

必须收到经过认证的有效应答，且 ICE 从未连通。等待超时、本地协商失败和宿主返回 `original_ice_disconnected` 使用相同边界。已允许中转时按直达、授权 TURN UDP、目录允许的 TURN TCP 顺序尝试。强制中转跳过直达。用户取消、身份或授权错误、信令失败、ICE 连通后的安全握手或通道故障都终止本次连接。日志只记录尝试阶段、候选类型、时间与固定原因，不能据此给运营商网络定性。

## P1.2 真机旧协议对照

真实手机与空闲 Windows 测试宿主直接连接。不经过目录、辅助插件、共享、剪贴板及中转。使用独立包中原有 MainActivity、DirectSession 和 MediaCodec，观察真实发现、hello、原连接的四路、视频提交与系统呈现、实际 PCM 数量、非零样本与播放头。显式授权时允许成对的极小相对位移。无账号内容、音画文件或输入内容落盘。系统音量不变，独立测试的音轨低音量播放。设备转忙、失去焦点、用户操作、授权截止或测试端消失时退出。

2026-12-15｜P1.1、P2、P6｜用获准的 Android 独立验收版直连隔离的 RemoteGamepad 网关，再按反向信令留空宿主地址重连。两次均经临时设备目录授权、TLS 指纹、ICE 与 WebRTC。发现与 hello 使用 UDP 回声，四个 TCP 服务只在收到 hello 后监听。校验随机内容与半关闭，拒绝错误证书指纹，没有原厂账号、屏幕、音频或真实输入。禁止向公网开放，现场应用、ADB 其他转发和真实 Windows 宿主维持原状。

保留已经建立的原协议聚合会话，直至底层 ICE 确认失败、已关闭，或授权、信令、数据通道、用户取消任一终止条件成立。短时失联不换身份，不自动重新申请授权，不重放输入，不关闭既有通道。向用户区分链路检查与已确认中断。依据 [WebRTC ICE 状态定义](https://www.w3.org/TR/webrtc/#dom-rtcicetransportstate-disconnected)，并核对 SIPSorcery 10.0.17 的 RtpIceChannel 与 RTCPeerConnection。当前版本以 8 秒无保活收发为暂失、16 秒为失败，恢复后继续检查，业务层不提高这两个时限。

ADB 真机聚合继续验证授权中转。反向直达后手动选 UDP 中转再切回直达。另一轮只在隔离转交层丢弃直达与 TURN 的 UDP，验证回退 TCP 中转。每次重建独立连接和五通道，分别记录传输总量和路径，不改变设备网络设置。

Android 设备页在宿主地址为空、账号已填时可以进入 UDP 聚合表单，普通直连入口保持阻止。进入后默认不反向、不请求 TURN。开关反复切换后强制中转不得残留。表单校验失败、没有选择设备证书、回后台或断开时清空密码，不保存凭证，不自动连接或降级。

### P2.1 限时配对

管理员能通过已有设备目录消息限定某对证书的可见或原协议控制截止。到期后设备地址不可再查询，在线反向路由和宿主监听主动结束，短期控制凭证与新签发的 TURN 凭证不得超过配对截止。无截止的旧配对保留原语义。若使用外置 TURN，已发出的 TURN 凭证和既有分配受中转服务器自身时限约束；若对接 Relay 内置 STUN/TURN 服务，则撤权、换证与停用账号会即时销毁对应中转分配。配对权不包含文件、配置或系统操作。原厂局域网与明确配置的离线名单仍独立运行。

为支持公网同域名 443 反向代理（如 `wss://c.aasc.us/vd-relay/devices`），`RelayDirectoryClient`、`TunnelSettings`、`RelayWebSocketStream` 与 `RelayTurnClient` 统一支持可选单段路径前缀（严格匹配 `^/[a-z0-9][a-z0-9_-]{0,31}$`，拒绝多段路径与路径穿越），并在派生 `/enroll`、`/rendezvous/controller`、`/rendezvous/ice` 时自动保留前缀及端口语义；针对公网域名支持显式 `ca` 系统根 CA 链校验（纯 IP 仍强制 64 位 SHA-256 指纹）。

为避免手机与桌面客户端手工导出 `.pfx` 证书与逐一粘贴 64 位指纹，Android APK 与 Windows WPF 统一新增独立的 **「公网」** 页签：
1. **懒加载自动处理**：App 启动与局域网使用期间不产生任何公网请求；仅当用户切入「公网」页签时，自动读取私有目录下的 `RelayAccountStore` 状态。
2. **扫码 / 粘贴一次性绑定与手动 2FA 绑定**：未绑定时自动在应用私有目录生成 ECDSA P-256 设备证书与随机加密口令（私钥永不离开本机），支持 Android 内建相机扫码（点击时才申请 `CAMERA` 权限，使用 `ZXing.Net` 解码 `aasc-bind://v1?...` 一次性令牌）、粘贴绑定码或手工输入账号口令+2FA 完成 `/enroll`（口令与验证码内存即时清空不落盘）。
3. 已绑定设备支持**自动发现并一键连接**。进入「公网」页签时自动通过 mTLS 查询同账号设备列表，展示每台电脑在线、反向就绪状态与授权范围。点击就绪电脑卡片上的「连接」时自动带入 Relay 下发的宿主指纹、网关名称、端口、指纹、STUN、本机证书与 `Reverse=true`，并对宿主网关指纹执行本地 TOFU 变更告警。「允许回退 Relay 中转」开关默认关闭，保存在 `RelayAccountProfile.AllowTurnFallback`。关闭时只尝试点对点 UDP 直达。开启后，直达 ICE 协商失败或超时才可按授权使用中转。
   - **简化后续设备加入（浏览器申请 + 手机 APK 扫码批准 + WPF 内置二维码申请）**：
     - Android APK「公网」已绑定页新增「扫码批准新设备加入」入口（复用 `QrScanActivity` 支持 `aasc-approve://v1?...`），扫描浏览器申请页（`https://<relay>/<basePath>/join`）或新 WPF 窗口展示的审批二维码后，核对同 Relay 地址、角色、设备名与 4 位确认码，经既有 mTLS `/devices` 发送 `device.join.approve` 批准加入同账号；
     - WPF「公网」未绑定页新增「生成二维码（用已绑定手机扫码加入）」入口，直接向 Relay `/join/create` 申请并在窗口内以原生 `WriteableBitmap` 渲染二维码与 4 位确认码，轮询 `/join/status` 拿到一次性 `aasc-bind://v1?...` 后自动完成本机证书生成与绑定。
4. **跨平台 TLS 证书加载**：Windows Schannel 不支持 `EphemeralKeySet`，`RelayDirectoryClient.TlsKeyStorageFlags` 在 Windows 上统一使用非持久化 `UserKeySet`（释放证书自动清理临时密钥容器），Linux / Android 保持 `EphemeralKeySet`。
5. **公网 Relay 免令牌与免原协议账号**：通过 Relay 反向连接时，客户端使用本机绑定证书 + Relay 短期授权认证，全程免插件令牌；公网页签的「原厂 Streamer 账户」改为可选留空，留空时由 `OriginalTunnelClient` 从端到端 mTLS `gateway.ready.account` 自动获取宿主下发的原厂账户完成握手。
6. **Android 与 WPF 统一回环发现与四通道握手**：聚合隧道建立后，Android `DirectSession` 与 WPF `DirectRemoteSession` 均统一使用 `LocalDiscovery.FindAsync(net, IPAddress.Loopback, token, tunnel.DiscoveryPort, cancel)` 与 `LocalPeer.ConnectAsync`，不再在 Android 聚合分支调用会强绑 38850、启用广播和枚举 IPv6 多播的原厂 `ComputerDiscoveryClient.FindComputersAsync()`（在 4G/5G 移动网络下会因 `SocketException` 静默返回空列表导致“未找到 Streamer”）。`LocalDiscovery.FindAsync` 在目标为回环地址时显式绑定 `127.0.0.1:0` 并在总超时窗口内有限次重发（0s / 1.5s / 3s），聚合 `hello` UDP 同样显式绑定 `127.0.0.1:0`，确保跨外网 TURN 延迟和 Android 多网卡环境下源地址与可达性可靠。
7. **公网高突发缓冲、SCTP 低延迟调优、Android 低延迟硬解、ICE 快速失败回退与真实错误透出**：
   - `OriginalTunnelClient` 按通道类别配置有界入站缓冲（`Video=2048`、`Audio=512`、其余控制通道 `256`）并为本机回环 TCP（含 `LocalPeer`）全部开启 `NoDelay = true`；在首个 DataChannel 注册/打开时对 SIPSorcery `SctpDataSender` 执行一次性低延迟参数调优（`_burstPeriodMilliseconds=2 ms`、`_rtoMinimumMilliseconds=200 ms`、`_rtoInitialMilliseconds=400 ms`、初始 `_congestionWindow=64 KiB`）；出站背压水位收敛至 `256 KiB`、保留 `10s` 超时与 `1 ms` 轮询，兼顾抗突发断流与低排队延迟。
   - `DirectSession` / `DirectRemoteSession` 区分局域网直连（`MeasuredBandwidth = 100 Mbps`、`DesktopBitrateLimit = 0.17f`、`DesktopFramerate = 60`）与公网聚合（UDP 直达默认 `6 Mbps / 30 fps`、TURN 中转默认 `2 Mbps / 30 fps`，最低支持 `1 Mbps / 30 fps`），从源头压低画面剧烈变化时的关键帧与突发帧体积；公网聚合模式下取消每 10 秒周期性 `ForceKeyFrame()`（仅保留首帧请求，避免可靠有序 SCTP 周期性百 KB 突发）。Android「控制中心 → 画面 / 声音」在聚合模式下提供 `1M / 2M / 4M / 6M / 10M (30fps)` 与 `12M (60fps)` 实时切档，无需重连即时生效。
   - Android `DirectSession` 配置 `MediaCodec` 时设置 `MediaFormat.KeyPriority = 0`（实时优先级），在 Android 11+ 且解码器声明支持 `FeatureLowLatency` 时开启 `MediaFormat.KeyLowLatency = 1`（配置失败自动 `Reset()` 回退标准配置），减少硬件多帧重排缓冲；`OnVideo` 在完整读完当前帧载荷（`Stream.ReadExactly`）之后、紧邻 `QueueInputBuffer` 时采集单调时间戳，确保“解码”耗时纯粹反映硬件解码时间而非混入帧体网络接收等待；`RenderAsync` 收到帧入队信号后在 25 ms 活跃窗口内使用 `1 ms` 短等待并排空所有就绪输出帧，空闲时再回到 `5 ms`。
   - [直达重试与中转](#移动网络下的直达重试)只处理收到合法应答后、ICE 初次连通前的失败。本地超时或失败、宿主先报 `original_ice_disconnected` 时，按本次连接授权选择下一轮直达、TURN/UDP 或 TURN/TCP。释放旧连接后再等待 `800 ms`，用户可随时取消。提示区分超时、协商失败及宿主拒绝。
   - Android `DirectSession` 记录聚合断连或接收回调产生的真实异常，在 `RunAsync` 结束时优先透出，不再被 `stop.Cancel()` 触发的 `A task was canceled.` 掩盖。
8. **APK 实时帧延迟、网络 RTT、编码与解码指标展示**：
   - `OriginalTunnelClient` 在已就绪的 `Discovery` 通道每秒发送 9 字节 Ping（`type=4` + 8 字节单调时间戳），收到宿主 9 字节 Pong（`type=5`）后以本机单调时钟计算真实媒体隧道往返延迟 `TunnelRttMs`。
   - Android `DirectSession` 读取原协议 `FrameMetadata.EncodeTime` 上报宿主编码耗时，并通过 `PerformanceMonitor` 聚合 1 秒窗口均值；`MainActivity` 底部状态栏直观展示估算 **帧延迟（编码 + 单向网络 RTT/2 + 解码）**、**编码/网络/解码分项**、**网络 RTT**、**帧率** 与 **码率**（不跨机相减时间戳）。
9. **原协议音频 Opus 64 kbps 解码与真实网络码率统计**：
   - `OriginalTunnelClient` 解析 `gateway.ready.audioOpus`；`DirectSession` 与 `DirectRemoteSession` 在 `!EncryptLocalTraffic && tunnel.AudioOpusSupported` 时自动调用 `tunnel.EnableAudioOpus(true)`，以 `OPEN_OPUS(6)` 开通音频压缩通道并用纯托管 `Concentus 2.2.3` 将 10 ms Opus 包与 `[7, count]` 静音帧还原为原厂 `[Int32 1920][PCM]` 写给本机 `NetAudioClient`；加密流量或旧宿主自动回退透传。
   - 公网聚合模式下底部码率统计音频的真实网络压缩字节数，不再将解压后的 `1.54 Mbps` PCM 重复计入网络码率。
10. **WPF 公网播放首帧与窗口句柄可靠初始化**：
    - `NativeVideoWindow.StartVideoAsync` 切入原本折叠的 `WorkspacePanel` 后对窗口执行 `UpdateLayout()`，并确保 `D3D11VideoHost.VideoHandle != 0`（必要时等待一次 `DispatcherPriority.Render` 渲染调度）再创建 `NativePlayback`；连接失败原因同步刷新到 `PublicRelayStatus`。
    - `DirectRemoteSession` 回环 `hello` 显式绑定 `127.0.0.1:0`；收到 `OnFormat` 后自动补发一次 `RequestKeyframe()`，且 `MonitorAsync` 在开始接收后每 2 秒补发关键帧请求，直到实际呈现首帧，以缓解公网延迟或切换码率后丢失首帧的问题；WPF `Metrics` 同步展示公网隧道 RTT。

### WPF 公网首帧诊断
断开后工作台保留失败原因，清空历史速率。公网隧道视频负载、协议整帧与切片、IDR、解码输出、呈现分别计数。首帧恢复以实际呈现为准。仅在本机保存有界的阶段记录，排除凭据、地址、原始载荷和异常原文。

Wine 本地回放用于区分客户端环境兼容性与传输问题。D3D11 视频处理接口不完整时仍需 Windows 对照实测。

## 2026-12-25：WPF 未绑定自动出码与双端删除公网电脑

- **WPF 未绑定自动展示扫码入网二维码**：进入「公网」页若本机未绑定，自动请求一次 `/join/create` 并在窗口内直接绘制审批二维码与 4 位确认码（同时开启 2 秒自动轮询），免除多点一次按钮；手机扫码输入 4 位码批准后自动完成本机证书绑定并刷新列表，切页/关闭自动取消轮询。
- **WPF 与 Android 删除同账号公网电脑**：已绑定页公网电脑列表支持直接删除指定电脑（弹窗二次确认），通过 mTLS `/devices` 调用 `device.remove` 从同账号目录移除（服务端即时断连并回收权限），成功后自动刷新列表，方便清理历史离线或换机残留的宿主机条目。
- **公网模式辅助插件通道（Phase 4A）**：`OriginalTunnelClient` 支持宿主声明的 `pluginChannel: true` 与可靠有序 `Plugin` DataChannel，在客户端本机暴露仅回环的 `PluginPort`（不阻塞核心四通道、旧宿主自动降级且插件连接异常不中断音视频）。WPF 与 Android 在公网隧道就绪后自动通过 `PluginSessionClient.ConnectWithRelayGrantAsync` 经 `RelayDirectoryClient.GrantPluginAsync` 申请短期 `plugin.session` 凭证接入宿主插件，直接恢复中文输入法上屏、双向文字/图片剪贴板、绝对指针切换与文件传输能力。
- **WPF 双向 `< 32 MiB` 剪贴板文件复制粘贴 & Android 公网文件收发**：
  - WPF 在具备 `clipboard` 与 `files.read`/`files.write` 权限时，切入窗口（`Activated`）自动检测本机 `CF_HDROP`（单文件与总大小均严格 `< 32 MiB`、最多 8 个普通文件）分块上传并写入远端 `CF_HDROP`；收到远端 `clipboard.files` 元数据后仅在切出窗口（`Deactivated`）或点击拉取按钮时下载至本机临时目录并写入本机 `CF_HDROP`，实现零流量浪费的跨端 `Ctrl+C` / `Ctrl+V` 文件体验。
  - Android 公网 `MainActivity` 拆分挂载 `MainActivity.Files.cs`，通过系统 SAF 文档选择器在公网原协议会话下直接上传/下载文件，无需停止当前音视频。
- **公网受控 TCP + UDP 局域网端口转发与无画面轻量模式（Phase 4B）**：
  - `OriginalTunnelClient` 支持 `EnableForward`（在正常远控隧道内并行挂载 `ForwardTcp` + `ForwardUdp`）与 `ForwardOnly`（无画面轻量模式，仅建立 `Discovery` RTT 探针 + `ForwardTcp` + `ForwardUdp`，不启动原厂 `38810-38850` 与音视频解码）。
  - 共享组件 `PortForwardStore` + `PortForwardManager` 负责本地持久化规则（默认绑定 `127.0.0.1`，可选勾选 `0.0.0.0` 允许局域网访问）及动态启停 TCP/UDP 监听与流复用。
  - WPF 与 Android 共用「设备」「公网」「转发」导航。「公网」的就绪电脑卡片可点「仅转发」，进入「转发」页管理 TCP / UDP 规则，查看活跃流与 RTT。手动切页保留独立隧道，停止时仅在仍停留于本次转发页时返回公网目录。
- **纯 APK 管理员控制台、普通用户扫码注册与本机 2FA 验证器**：
  - 共享模块新增 RFC 4648/6238 `TotpUtility`（密钥缓冲即时清零）与 `RelayRegisterInviteUri`（`aasc-register-invite://v1?...`），`RelayAccountProfile` 可选在本机私密目录保存 `TotpSecret`。
  - Android「公网」页未绑定时支持扫描管理员一次性注册邀请二维码一步完成建号、本机 2FA 保存、展示一次性恢复码与设备绑定（已绑定设备误扫邀请码直接拦截提示）；已绑定后内置 30 秒倒计时本机 2FA 动态码卡片（后台自动暂停计时，复制敏感密钥/恢复码设置 Android 13+ `IS_SENSITIVE` 标记）；当 `account.profile` 返回 `isAdmin == true` 时动态展示管理员控制台，支持签发/撤销注册邀请二维码及启停普通用户账号。

## 仅端口转发直连 Linux 宿主

WPF 左侧和 Android 底部“转发”页中的局域网直连允许没有公网账号的用户与[Linux 宿主](../../../virtual-desktop-server/docs/design/linux-server-forward.md)配对。两端共用 `ForwardOnlyRequest` 构造连接参数，选择私网或回环 IP、端口及固定网关指纹。授权方式由宿主设置，控制端需要选择相同的方式。

- 默认使用独立离线控制证书。页面可复制其 SHA-256 指纹，供管理员在宿主本机添加或删除授权。打开此页面不自动扫码或请求目录。
- 目录授权使用已绑定的控制证书并指定宿主 ID。向同源目录申请双凭证，认证失败或目录不可用时终止，不切换身份。
- 局域网仅转发关闭信令代理和外部 STUN、TURN。公网入口沿用设备选择、指纹核对和经授权的 TURN 回退。两者复用原有本地规则，连接前应核对目标属于本次选择的主机。
- 连接按钮保存操作快照。取消或退出时，旧操作即使延迟完成也会释放自己的连接。独立轻量会话只等待 Discovery 就绪帧及两个转发通道，不创建桌面、音频或插件会话。

[实施任务与兼容性要求](../../../virtual-desktop-server/docs/task/2026-12-26_Linux宿主一期端口转发.md) · [共享自测](../../../virtual-desktop-server/docs/self-test.md)

## 2026-12-28 Windows 公网六轮直达

Windows 公网设备卡仅直达时最多自动尝试六轮，覆盖原来连续点击三次的机会。每轮 ICE 等待 7 秒，两轮间隔 800 毫秒。普通用户不提示开启中转。Android、局域网和手动证书保持原策略。
