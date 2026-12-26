# 原协议 UDP 聚合宿主桥接

跨网信令正增加独立宿主反向代理：代理仅向 Relay 证明宿主证书身份并连接本机固定网关，转发端到端 TLS 密文；不接收任意目标或旧插件令牌。设备授权、短期挑战和现有网关共同校验，原有局域网直接路径保持。详见 Relay `design/reverse-rendezvous.md`。

反向连接允许客户端以网关证书 SAN 中的 DNS 名称作为 TLS 目标，网关升级请求的 Host 除既有监听地址外也只接受同一证书 SAN 明确列出的名称及实际监听端口，不接受通配符或 Common Name 回退；双向 TLS、证书指纹、Origin 和授权检查不变。

## 原厂发现与按需开通时序

原协议客户端先做 UDP 发现，取得密钥后才发送 hello 并建立四路 TCP；宿主的 TCP 监听可能在 hello 后才出现。此前隧道在 DataChannel 打开时立即连接四路 TCP，只能证明假服务预先监听的场景，无法保证真实原厂时序。新版隧道中发现通道在打开后立即可用，四条 TCP DataChannel 仅在客户端发送独立 OPEN 后建立固定本机 TCP 连接；宿主在有限期限内重试本机拒绝连接，连接成功才发送 READY，客户端再发送业务数据。连接释放、限流和身份验证保持不变。此协议当前仍为局域网试验，不声称完成真实原厂验证。

用户明确要求保留现有原协议局域网直接发现与直连入口；同网段直连不要求 Relay、STUN 或本隧道。新增聚合只作为独立连接路径，不改变原有直连报文、地址或端口。

## Relay 连接授权

宿主可选固定 Relay 签名公钥与本机宿主证书指纹，要求连接端在双向 TLS 之后先取得绑定当前随机挑战、客户端证书、宿主身份、用途及短期限的 Relay 签名凭证。网关验证成功后才连接本地插件；原有局域网证书名单始终有效，未配置此模式保留现有行为。此阶段不开放公网，授权撤销不会立即终止已建立会话。

目标是在授权的 UDP 聚合会话中承载原协议发现/hello 和四路 TCP，让 WPF 和 Android APK 后续能够复用原协议。插件内部信令入口仅限本机回环且需显式有效令牌，跨机器局域网客户端通过下述可选双向 TLS 网关接入。原协议桥仅连接本机固定端口 38810/38820/38830/38840，发现数据只发送到本机 UDP 38850；每个会话独占其流和发现 socket，不提供任意地址或端口代理。

每个 TCP 流独立可靠有序，读取分块上限 16 KiB、发送回调必须完成后再读取，写入并发受限；EOF 和发送方向关闭分开处理，两方向均结束才释放连接。发现 UDP 保留报文边界并限制大小。取消、异常和退出关闭 socket。真实原厂时序尚待验证。插件回环试验入口已连接 WebRTC 工作组件；尚未完成设备级宿主授权、APK 适配或外网打洞，原有弱认证不可作为跨机器隧道的授权。

内部适配层按五条可靠有序 DataChannel 分离四路流与发现报文，每条消息使用一个操作字节：`0` 为数据、`1` 为 TCP FIN、`2` 为 READY、`3` 为 TCP OPEN。数据最大 16 KiB，FIN/READY/OPEN 不携带数据，发现通道不能接收 FIN 或 OPEN。适配层要求同路消息按顺序等待处理，网络发送回调必须提供背压；网络入口使用双向 TLS 和可选 Relay 授权。

独立 WebRTC 工作组件由上层授权后通过私有管道协商 SDP/ICE；SIPSorcery 10.0.17 不会将远端创建的通道可靠性参数传给公开对象，因此五条业务通道由宿主主动以可靠有序模式创建。客户端仅可创建一个不传业务数据的 `Bootstrap` 通道来生成 SCTP 协商节；其他客户端创建通道及 Bootstrap 中的业务数据一律拒绝。发现通道可用后发送 `READY(2)`；TCP 通道在收到 `OPEN(3)` 并成功绑定本机桥接后发送 READY。队列按通道有界，溢出或非法消息立即中止会话，发送侧等待缓冲降至阈值。工作组件本身不提供公共 WebSocket 或设备认证。

进程原型以 `--original-tunnel <本机回环或私有IPv4> <UDP偶数端口或0> <STUN地址或空值>` 启动，只接受私有管道信令并限制绑定范围；这是内部接口，不是可直接交给浏览器或 APK 的服务。

插件通过现有工作进程桥启动原协议模式，沿同一个进程私有管道发送 SDP/ICE、读取状态。插件内部入口只允许**真实本机回环连接且显式提供有效宿主 Bearer 令牌**的协议 v2 会话，通过独立命令协商并占用现有媒体租约；不接受仅账号名或回环免令牌。跨机器局域网信令须经过下述双向 TLS 网关，公网入口继续关闭；细粒度逐项授权仍未实现。

局域网阶段增加独立的原协议信令网关：在显式选择的私有 IPv4 上提供 TLS 客户端证书认证的 WSS，服务端证书由客户端验证；网关本机维护允许的客户端证书 SHA-256 指纹和目标宿主令牌，只转发原协议 offer/ICE/stop，拒绝其它命令、非允许 Origin 和未经登记证书。网关向本机插件显式提供令牌与管理员指定的本机 UDP 地址，不依靠回环免认证；原协议业务数据通过客户端和宿主间的 DTLS/SCTP 直连，不经过信令网关。网关默认不启动，也不接受公网/通配监听；本机设备授权、证书管理和安全审查仍需完善。

插件启动时可读取本机 `original-gateway.json`：只有管理员显式启用才托管启动包内网关，缺失或关闭时保持既有行为。证书、密码及宿主令牌使用本机权限受限文件，配置只记录绝对路径、地址和客户端证书指纹；网关启动失败不阻断普通插件，状态向已认证会话报告。配置只用于本机管理员部署，不新增远程 HTTP 配置入口。

## 受控 TURN 选择

只有管理员在 original-relay.json 允许 TURN，同时当前已认证反向客户端请求中转，才允许本机工作组件凭登记的宿主证书向当前配对的 Relay 申请临时凭证。网关从控制端 TLS 证书计算控制者身份，忽略远端指定的地址、凭证或指纹。安全配置来自固定本地文件，命令行只传配置文件路径和公开指纹。不开启时沿用普通 ICE。

## 配套控制页

RemoteGamepad 继续在根路径提供独立单页，随插件嵌入客户端按功能管理的网页脚本。资源名由构建固定，禁止通过请求指定脚本、外部地址或文件路径。

## 2026-12-14 P2 活动会话授权

短期凭证只允许网关开始一次原协议控制会话。启用目录签名时，网关不得在凭证过期后无限延用旧授权。管理员可通过 relayWatchFile 明确选择宿主证书与可信 Relay，网关在建立插件会话之前独立查询，并持续监听该授权。宿主身份来自当前 mTLS，控制端身份来自内层 TLS。任何降级、移除、换证、监听中断、授权心跳超时或证书过期都结束会话。该监听不替换目录上线连接，不转发插件通用操作。

没有设置监听的旧签名模式使用限时续验，网关每次发送新随机挑战，拒绝错会话、错身份、旧挑战及过期凭证。不支持续验的旧端到期退出。客户端已要求目录时，网关跳过挑战应失败。仅配置离线本地证书名单的私网模式及原厂局域网直连仍独立运行。原协议五通道为整体控制权限，不能虚构可从不透明通道剔除输入的只读权限。目录只读拒绝整个隧道，配置和文件等独立操作通过各自授权入口。

保留已经建立的原协议聚合会话，直至底层 ICE 确认失败、已关闭，或授权、信令、数据通道、用户取消任一终止条件成立。短时失联不换身份，不自动重新申请授权，不重放输入，不关闭既有通道。向用户区分链路检查与已确认中断。依据 [WebRTC ICE 状态定义](https://www.w3.org/TR/webrtc/#dom-rtcicetransportstate-disconnected)，并核对 SIPSorcery 10.0.17 的 RtpIceChannel 与 RTCPeerConnection。当前版本以 8 秒无保活收发为暂失、16 秒为失败，恢复后继续检查，业务层不提高这两个时限。

### P2.1 限时配对

管理员能通过已有设备目录消息限定某对证书的可见或原协议控制截止。到期后设备地址不可再查询，在线反向路由和宿主监听主动结束，短期控制凭证与新签发的 TURN 凭证不得超过配对截止。无截止的旧配对保留原语义。若对接 Relay 内置 STUN/TURN 服务，撤权与账号停用可即时销毁对应中转分配。配对权不包含文件、配置或系统操作。原厂局域网与明确配置的离线名单仍独立运行。

为兼容同域名 443 反向代理（如 `wss://c.aasc.us/vd-relay/rendezvous/host`），`OriginalReverseService`、`OriginalReverseAgent` 与 `OriginalAuthorization` 统一支持可选单段路径前缀（`^/[a-z0-9][a-z0-9_-]{0,31}$`）并在派生 `/rendezvous/data`、`/grants/watch`、`/rendezvous/ice` 时保留前缀；公网域名支持 `relayFingerprint: "ca"` 使用系统根 CA 链校验，内网或 IP 地址仍强制 64 位 SHA-256 指纹。

为免除新增手机/客户端后反复手改宿主白名单与手抄网关指纹，网关与反向代理补充三项受控能力：
1. **动态 Relay 授权控制端（`controllerFingerprints: "relay"`）**：仅当 `original-gateway.json` 同时配置有效的 `relayGrantPublicKeyFile`（RSA 验签）和 `relayWatchFile`（实时撤权监听）时才允许启用，客户端仍必须通过 mTLS 证明持有本机私钥、通过单次挑战 RSA 验签并通过 Relay 实时撤权监听；未同时启用两者时拒绝 `"relay"`。
2. **宿主上报只读网关元数据**：`OriginalReverseAgent` 连接 `/rendezvous/host` 后可通过可选参数将本机网关证书 SAN 名称、监听端口与 SHA-256 指纹上报给 Relay，由 Relay 仅下发给同账号已获控制授权的控制端。
3. **一键公网绑定向导（`BrowserMedia --setup-relay`）**：自动在宿主私有目录生成 `host.pfx` 与 `gateway.pfx`（随机密码写入 `0600` 文件），支持通过一次性绑定码 `aasc-bind://v1?...` 或账号口令+2FA 完成 `/enroll`，并自动生成 `original-gateway.json` 与 `original-relay.json`；`BrowserMedia` 所有 PKCS#12 证书加载均通过 `RelayDirectoryClient.TlsKeyStorageFlags` 兼容 Windows Schannel（非持久化 `UserKeySet`）与 Linux（`EphemeralKeySet`）。
4. **Relay 认证后免原协议账号下发**：当客户端通过 Relay 反向信令完成端到端 mTLS + 短期 `grant` 验签后，宿主本机插件仅对已通过本机 Bearer 认证的 `OriginalTlsGateway` 在 `session.ready` 附带可选 `originalAccount`（即 `remote-gamepad.json` 的 `account`），网关在 `gateway.ready` 的 `account` 字段安全下发给已认证客户端（不暴露给 Relay 服务器），客户端留空原厂账号时自动使用该值握手。
5. **Windows 子进程句柄白名单隔离（防止 38850 套接字泄漏）**：`LocalWorker.Start` 在 Windows 上使用 `CreateProcessW` 搭配 `EXTENDED_STARTUPINFO_PRESENT` 与 `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`，显式限定子进程（`BrowserMedia.exe`、`Client.Core.exe`、`PluginFeatures.exe`）仅继承自身重定向的 stdin/stdout/stderr 三个管道句柄，杜绝继承宿主 `VirtualDesktop.Streamer.exe` 的 `[::]:38850` 等 Winsock 套接字句柄导致原厂发现重绑 `AddressAlreadyInUse` 失效。
6. **公网高突发入站队列、SCTP 低延迟调优与按通道出站背压**：`OriginalTunnelPeer` 入站有界队列 `QueueDepth` 为 `256`；在首个 DataChannel 打开时对 SIPSorcery `SctpDataSender` 执行一次性安全调优（`_burstPeriodMilliseconds` 从 `50 ms` 降至 `2 ms`、`_rtoMinimumMilliseconds` 从 `1000 ms` 降至 `200 ms`、`_rtoInitialMilliseconds` 从 `3000 ms` 降至 `400 ms`、初始 `_congestionWindow` 抬升至 `64 KiB`），消除每 4 包休眠 50 ms 的阶梯限速与 1 秒重传卡顿。出站 DataChannel 背压按通道区分水位：`Video` 收紧至 **`64 KiB`** 压低界面变化突发时的队列膨胀，`Discovery` / `Input` / `Messaging` / `Audio` 保持 `256 KiB` 避免控制与 RTT 探针被视频反压阻塞（保留 `10s` 超时与 `1 ms` 轮询）；`OriginalProtocolBridge` 连接本机原厂 4 端口的 `TcpClient` 全部开启 `NoDelay = true` 消除 Nagle + Delayed ACK 延迟。
7. **反向 Relay 公网 NAT 打洞（宿主 STUN 反射候选）**：管理员本机配置 `original-relay.json` 支持可选 `stunServer` 字段；留空时由 `OriginalReverseService` 自动从 `relayUrl` 派生同主机同端口的 `stun:<host>:<port>`（如 `stun:120.79.245.103:443`）。仅在反向 Relay 已连接且本轮为直达协商（未指定 TURN）且 `remote-options.json` 未配置内网 STUN 时，`RemoteGamepadPlugin` 将该管理员信任的 STUN 传给 `BrowserMedia.exe --original-tunnel` 以收集公网 `srflx` 候选，实现跨公网优先 P2P UDP 打洞直连、对称 NAT 打不通时再自动回退 TURN；局域网远端可写的 `OptionStore.NormalizeStun` 仍严格仅允许私网 IPv4。
8. **隧道媒体链路 RTT 轻探针**：`OriginalTlsGateway` 在 `gateway.ready` 声明 `rttProbe: true`；`OriginalTunnelPeer` 在已就绪的 `Discovery` DataChannel 上响应 9 字节 Ping 探针帧（`type=4` + 8 字节载荷），立即原样回传 9 字节 Pong 帧（`type=5` + 原载荷），供客户端精确测量真实媒体 UDP/SCTP 往返延迟并兼容旧版宿主。
9. **原协议音频 Opus 64 kbps 实时压缩（向后兼容）**：`OriginalTlsGateway` 在 `gateway.ready` 声明 `audioOpus: true`；当本机回环流量未启用原厂局部加密（`EncryptLocalTraffic=false`，公网链路全程已有 WebRTC DTLS 加密）时，客户端在 `Audio` 通道发送 `OPEN_OPUS(6)` 启用压缩。宿主 `OriginalTunnelPeer` 解析原厂 `[Int32 len][PCM]` 48 kHz 双声道 16-bit PCM 流，使用纯托管 `Concentus 2.2.3`（10 ms / 480 samples / 64 kbps / `RESTRICTED_LOWDELAY`）实时编码为 `[6, ...opus]`（静音帧发 `[7, count]` 合并标记），将音频带宽由 `1.54 Mbps` 降至 `~0.064 Mbps`（静音接近 `0 kbps`）；客户端发送常规 `OPEN(3)` 时保持原始透传。
10. **移动网切换与回退 TURN 租约容错**：`OriginalTunnelSession.Start` 获取 `MediaLease.Gate` 与 `RemoteGamepadPlugin` 处理 `rtc.original.offer` 遇到 `native_session_active` 时均提供最多 `2 秒` 有界短暂等待，避免移动网直达失败回退 TURN 或 WiFi 切移动网快速重连时因前序 `BrowserMedia.exe` 尚未完成退出而被零等待误拒。
11. **Input 通道原厂带宽测速 1 MiB 限流（向后兼容）**：原厂 `VirtualDesktop.Streamer` 在 `38820` 建连后默认下发 `6,000,000 B` 测速流，导致公网起播慢、TURN 耗流量且易超时。`OriginalTlsGateway` 在 `gateway.ready` 声明 `inputBitrateCap: true`；当 `!EncryptLocalTraffic` 时客户端在 `Input` 通道发 `OPEN_BITRATE_CAP(8)`，宿主 `OriginalTunnelPeer` 通过 `InputBitrateCapFilter` 解析首 4 字节 `Int32 totalBytes`（`0 < totalBytes <= 64 MiB`），将转发给公网的测速长度截顶为 `1 MiB`（`1,048,576 B`，偶数对齐以匹配原厂两半读逻辑），先转发前 `1 MiB` 供客户端完成真实公网测速，其余 `totalBytes - 1 MiB` 在宿主本机回环就地丢弃（约 2 ms）不发公网，完成后恢复全透明透传。旧客户端发 `OPEN(3)` 或开启本地加密时保持原始透传。
12. **宿主独立托盘右键一键绑定公网 Relay（2026-12-25，2026-12-26 补充 DNS IP 自动回退）**：Windows 交互式桌面下，`RemoteGamepadPlugin` 在 `net471` 运行时启动独立 AASC 托盘图标（`NotifyIcon`），右键提供「绑定公网 Relay（手机扫码）…」「查看公网状态」「打开插件管理页」。点击绑定后，插件拉起一次性工作进程 `BrowserMedia.exe --bind-relay-web` 仅监听 `127.0.0.1:<随机端口>`（强制携带 32 字节随机 `state` 令牌，5 分钟空闲自动退出）并打开本机默认浏览器。本机网页向 Relay `/join/create`（role=`host`）申请审批二维码与 4 位确认码；当默认公网域名 `c.aasc.us`（`pin=ca`）在 Windows 10 等不支持 TLS 1.3 的环境下触发 TLS/传输层握手失败时，向导自动通过 DNS 解析 `c.aasc.us` 获取 IPv4 地址并搭配内置默认公网 IP 自签证书指纹（`DefaultPublicRelayIpPin`）重试（严禁跳过证书校验，非默认域名或手动指纹不触发），成功后将本次活跃会话更新为解析后的 IP 与指纹以保证后续 `/join/status`、手机审批 `bindUri`、`/enroll` 及公网反向通道全链路一致。手机扫码输码批准后，本机服务自动通过 `/join/status` 取回一次性 `bindUri` 与只读 `grantPubPem`，自动保存 `grant.pub.pem`、调用 `RelayHostSetup` 生成宿主/网关证书、执行 `/enroll` 并写出 `original-gateway.json` 与 `original-relay.json`，完成后自动关闭本机临时端口；`RemoteGamepadPlugin` 监听到 `bind.completed` 事件后自动热重启 `OriginalGatewayService` 与 `OriginalReverseService`，无需重启 Streamer 即可公网上线。
13. **公网隧道受控 `Plugin` DataChannel（2026-12-25 Phase 4A）**：为让公网聚合连接同样支持中文输入法上屏、双向文字/图片剪贴板、绝对指针切换、宿主截图与文件传输，且绝不放宽本地 `38960` 回环免认证边界：`RemoteGamepadPlugin` 开启独立的回环专用端口 `127.0.0.1:<tunnelPluginPort>`（仅传给 `BrowserMedia --original-tunnel --plugin-port <port>`），该端口硬编码 `localAllowed = false`，强制要求 `session.challenge` + `kind="relay.grant"` 短期凭证验签；`RelayPluginGrant` 在未手写 `relay-plugin-grant.json` 且 `original-gateway.json` 开启 `controllerFingerprints: "relay"` 时自动按 `relayGrantPublicKeyFile` 验签同账号 `plugin.session` 凭证（30 秒防重放约束仅用于握手，握手成功后随外层隧道持续撤权监听共存）。`OriginalTlsGateway` 在 `gateway.ready` 声明 `pluginChannel: true`，`OriginalTunnelPeer` 创建可靠有序 `Plugin` DataChannel 桥接至 `127.0.0.1:<tunnelPluginPort>`，且其单连接异常/关闭与主视频通道严格隔离。
14. **双向 `< 32 MiB` 剪贴板文件复制粘贴（2026-12-25）**：在 `RemoteGamepad` 插件内新增 `ClipboardFileBridge`（不改动 `Plugin.Sdk.dll`/`Plugin.Host.dll`，支持无重启热部署），在具备 `clipboard` 与 `files.read`/`files.write` 双权限时读写 Windows `CF_HDROP` 文件剪贴板。严格限定单文件 `< 32 MiB`（`33,554,432 B` 以下）、单批最多 8 个普通文件且总大小 `< 32 MiB`，拒绝目录、重解析点/符号链接与非法文件名。远端 `Ctrl+C` 仅向订阅客户端推送轻量元数据与一次性受控令牌（零带宽浪费），客户端按需拉取；本地上传完成后校验 SHA-256 并写入远端 `CF_HDROP`，支持直接在远端文件夹按 `Ctrl+V` 粘贴。
15. **公网受控 TCP + UDP 局域网端口转发与无画面轻量模式（2026-12-25 Phase 4B）**：`OriginalConnectionGrant` 保持 `aasc-original-grant-v1` 7 字段完全向后兼容，新增独立 `VerifyPluginScope` 在 `gateway.challenge` 附带可选 `forwardChallenge`、`gateway.authenticate` 附带可选 `forwardToken` 时核验 `port.forward` 权限（纯本机静态指纹名单模式默认放行）。`OriginalTlsGateway` 支持媒体隧道与轻量无画面转发隧道双槽位共存（`forwardOnly=true` 不占用 `MediaLease.Gate`、不受 `native_session_active` 阻断、不打开原厂 `38810-38850` 端口）。`BrowserMedia` 新增 `ForwardTargetPolicy`（放行宿主机回环与 RFC1918/ULA/Link-Local 私网地址，严格拒绝公网 IP、云元数据 `169.254.0.0/16`、广播与组播）及 `ForwardTunnelHost`（`ForwardTcp` 可靠有序多路复用，上限 64 流；`ForwardUdp` `ordered=false, maxRetransmits=0` 原生无序单播转发，上限 128 流、60 秒空闲自动回收、单包上限 `16 KiB`），单流故障绝不影响主音视频隧道，撤权即时全量回收。

## 与 Linux 宿主共享仅转发能力

[Linux 宿主](../../../virtual-desktop-server/docs/design/linux-server-forward.md)在单个 .NET 10 进程内使用与 BrowserMedia 相同的网关升级、宿主证书、授权、反向连接、Peer 和转发源码。Windows 保留 CLI 及管道，Linux 从自身配置加载证书并传入取消令牌和本地目标策略。共享层只允许进一步限制经 `ForwardTargetPolicy` 校验的端点。

转发通道按会话分配资源。TCP 最多 64 个流，连接中也计数，发送失败、非法数据长度或积压时终止对应流。UDP 最多 128 个流，按初次校验的目标固定收发来源并限定每流队列，空闲自动回收。结束会话时先关闭转发并等待在途操作，再释放 Peer。非转发的音视频、发现、剪贴板及插件行为延续原协议。

[跨子工程实施任务](../../../virtual-desktop-server/docs/task/2026-12-26_Linux宿主一期端口转发.md) · [自测与现场验证范围](../../../virtual-desktop-server/docs/self-test.md)
