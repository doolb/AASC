# Linux 宿主一期设计 · 仅端口转发

2026-12-26 · 一期已实现。约定以仓库 Phase 4B 和共享控制端的实际消息为准。

**C# / .NET 10 单进程服务**同时支持离线局域网直连和公网反向连接。两条路径共用 Phase 4B 的 `forwardOnly` 信令与 TCP、UDP 数据帧。公网沿用现有 Relay 和客户端入口，WPF、Android 提供单独的局域网入口。两条路径都不需要修改 Relay 协议。

一期只代理控制端发起的连接。监听规则保存在控制端，本地应用连接控制端端口，Linux 按授权访问目标。Linux 不创建供公网访问的业务监听，不接收远程改策略指令。二期桌面先做 X11。一期可以在没有图形会话和显卡的 Linux 服务器或 NAS 上运行，无需音视频进程或 Windows 插件宿主。

[协议伪代码](../spec/linux-server-forward.md) · [部署与配对](../usage/linux-server.md) · [验收矩阵](../self-test.md) · [实施任务](../task/2026-12-26_Linux宿主一期端口转发.md)

## 1. 用户从哪里连接

| 入口 | 控制端如何选择宿主 | 宿主如何授权 | 网络依赖 |
|---|---|---|---|
| 离线 LAN | 输入私网 IP、端口和网关证书指纹，选择本机控制证书 | mTLS 校验控制端叶证书指纹白名单 | 双方只用局域网，无目录、外部 STUN 或 TURN 请求 |
| LAN + 目录授权（可选） | 同样直连 IP，另选同源目录、宿主 ID 与已入网控制证书 | mTLS、两张短期凭证、持续撤权监听 | 信令和数据直连，授权依赖在线 Relay |
| 公网 | 在“公网”页选择已上报网关的宿主，点击“仅转发” | 反向路由经 Relay 配对，内层验证与 LAN 动态授权相同 | Relay 负责信令配对，数据优先 ICE 直连，按许可回退 TURN |

[WPF](../../../virtual-desktop-client/src/Client.Wpf/NativeVideoWindow.PortForward.cs) 和 [Android](../../../virtual-desktop-client/android/PortForwardPage.cs) 的公网入口保留 `ReverseRelay=true`。两端可从“转发”页直接连接局域网宿主，或从“公网”卡片进入同一转发页。切换页签保留已建立的独立转发，断开时释放监听。局域网直连单独调用 [ForwardOnlyRequest.Lan](../../../virtual-desktop-client/src/Shared/ForwardOnlyConnection.cs)，校验私网地址与网关指纹，传入 `ReverseRelay=false`。静态模式在 `lan-forward-identity` 中创建独立证书，目录模式使用已绑定设备。局域网直连不经过系统代理。

网关元数据只含 `name / port / fingerprint`。`gateway.ready.forwardOnly=true` 表示支持轻量会话。旧客户端仍可能显示桌面连接按钮，Linux 收到桌面 offer 时明确拒绝。无需伪造原厂账号，也不在设备名中编码权限。

## 2. 单进程双入口

```mermaid
flowchart TB
    C["WPF / Android 控制端"]
    R["Node Relay<br/>目录、授权、反向路由"]
    subgraph S["Linux · vd-server · .NET 10"]
        L["LAN 监听<br/>指定私网 IP"]
        A["RelayBridgeHost<br/>主动外连并桥接至回环"]
        G["ForwardGatewayHost<br/>mTLS + WSS /original"]
        P["ForwardOnlySession<br/>每会话一个 Peer"]
        F["ForwardTunnelHost<br/>目标策略与流配额"]
        L --> G
        A -->|"127.0.0.1 专用监听"| G
        G -->|"授权后创建"| P
        P <--> F
    end
    C -->|"LAN 直连"| L
    C -->|"目录和 route.open"| R
    R <-->|"host / data"| A
    C <-->|"WebRTC 数据直连或 TURN"| P
    F <-->|"TCP / UDP"| D["本机回环或允许的私网目标"]
```

- **两个入口**的默认端口均为 `38961/TCP`。公网专用网关只绑定 `127.0.0.1`，强制动态授权。LAN 默认关闭，启用后明确绑定本机已配置的 RFC 1918 或 IPv6 ULA 地址，检查对端也在允许范围内。回环可用于本机测试。地址和端口组合不得重复，拒绝通配、公网监听和自动改绑。两入口可用不同 IP 上的相同端口。
- **LAN 鉴权**在 `pins` 与 `relayGrant` 中选一种。按接受连接的监听器确定模式，禁止根据 Host、来源是回环、客户端字段或验签失败改走白名单。静态授权独立于 Relay 的账号撤权，离线信任需在本机单独删除。需要统一撤权时选择动态模式。
- **反向控制连接**空闲 20 秒时主动发送 PING，等候 PONG 最多 10 秒。检测到断开时结束对应路由并以 1–30 秒指数退避重连，重新上报元数据。LAN 静态会话继续运行。动态会话各自监听授权，监听失效即断开。失效的配置不能打开更宽的入口。
- **全进程会话数** `maxSessions` 默认 2，可配 1–4，全进程原子计数。现有 [Relay](../../../virtual-desktop-relay/src/reverse-rendezvous.cjs) 通过 `busy.has(host)` 限制同一宿主一条反向路由，[反向代理](../../../virtual-desktop-streamer/tools/BrowserMedia/OriginalReverseAgent.cs) 也只处理一条活动路由。默认可同时运行 2 条 LAN，或 1 条 LAN 加 1 条公网。第二条公网请求按 Relay 原行为拒绝，不替换健康会话。

## 3. 认证和撤权

Linux 用 **`host.pfx`** 对外连接 Relay。该叶证书 DER 的 SHA-256 是目录 ID 和授权受众 `aud`。`gateway.pfx` 的指纹由控制端固定，反向访问的 Host 必须匹配上报的 SAN 名称和端口。控制端身份 `sub` 只取自内层 TLS 的客户端叶证书。`grant.pub.pem` 独立用于验签，不能用前述任何 TLS 指纹代替。外层 Relay TLS 按配置校验公网 CA 和名称或固定证书指纹。

| 模式 | `GET /original` 升级后的首帧 | 何时授予转发 | 会话如何持续 |
|---|---|---|---|
| `pins` | `gateway.ready`，版本 2 | 客户端证书有效、指纹在本机名单 | 证书有效、信任仍在、连接存活 |
| `relayGrant` 或公网 | `gateway.challenge`，版本 1，含两个独立随机挑战 | 两张凭证均通过且 watch 已确认 `grant.active`，再回版本 2 的 ready | 监听有效、证书有效、连接存活 |

1. 客户端通过 `/devices` 申请两张独立凭证。`token` 是 `aasc-original-grant-v1`，七字段、`scope=original.control`。`forwardToken` 是 `aasc-plugin-grant-v1`，`scope=plugin.session`，`scopes` 必须包含 `port.forward`。分别核验签名、身份、挑战、签发和过期时间，最长 30 秒。持有第二张凭证不会启用 Plugin 通道。
2. [原网关](../../../virtual-desktop-streamer/tools/BrowserMedia/OriginalTlsGateway.cs) 在验证凭证后启动 watch。[Relay 的监听](../../../virtual-desktop-relay/src/directory.cjs) 记录订阅时的权限快照，后续范围变化会关闭连接。Linux 在取得控制证书身份后、发出挑战前先订阅并持续读取，覆盖签发到建链之间的权限变化。订阅本身不能证明 `port.forward`。每个监听器最多保持 8 条连接，TLS、升级与首轮授权合计限时 10 秒。
3. [grant-watch.cjs](../../../virtual-desktop-relay/src/grant-watch.cjs) 首次确认后每 4 秒发送 `grant.active`，撤权通过断开体现。沿用 [OriginalAuthorization](../../../virtual-desktop-streamer/tools/BrowserMedia/OriginalAuthorization.cs) 的 12 秒读取超时。watch 模式下短期凭证用于准入，长会话由监听维持，**不并行发送 `gateway.renew`**。旧版无监听的续验只更新 `original.control`，Linux 不采用该路径。
4. 发现撤权、证书过期、watch 中断或超时后，立即阻止新流并清理会话。账号文件外部修改还受 [Relay 的 2 秒刷新周期](../../../virtual-desktop-relay/src/server.cjs) 影响，验收分别记录 Relay 感知时间、网络传递时间和宿主回收时间，不承诺所有场景毫秒级断流。

## 4. WebRTC 与线缆兼容

- `gateway.ready` 声明 `protocol=2, portForward=true, forwardOnly=true, pluginChannel=false, rttProbe=true`，省略 `account` 和音画能力。仅接受 `rtc.original.offer` 中布尔值 `forwardOnly=true`，其他合法桌面请求立即返回带原 `id` 的 `operation.error / forward_only_host`。会话内信令必须绑定同一 ID。
- 客户端创建唯一空的 `Bootstrap`。宿主创建可靠有序 `Discovery`，打开即发单字节 `0x02`，响应 9 字节 RTT 探针。客户端在 ICE 连通后最多等 6 秒取得此帧，再等两个转发通道打开。缺少此帧会导致现有客户端超时。全程不打开原厂 38810–38850 端口或发送发现 UDP 包。
- `ForwardTcp` 可靠有序，`ForwardUdp` 无序且 `maxRetransmits=0`。业务数据经 SCTP / DTLS / ICE 传输，一期不建 SRTP 媒体轨。参见 [RFC 8831 第 5 节](https://www.rfc-editor.org/rfc/rfc8831.html#section-5)。
- 两种 LAN 模式都只用本机网卡 host 候选，双方清空外部 STUN 和 TURN 配置。检查初始 SDP 和增量 ICE 中的地址和类型，拒绝引导 LAN 会话访问外部候选。共用公网服务时，LAN 的 ICE 配置仍独立。
- 公网不开放固定公网 TCP 监听端口。每个 Peer 仍需独立的动态 ICE 端口。按 [MediaSourceAddress](../../../virtual-desktop-client/src/Shared/MediaSourceAddress.cs) 选择真实出站网卡，不能沿用反向桥接的回环绑定。出站选路与信令监听地址分开校验。候选收集依据 [RFC 8445](https://www.rfc-editor.org/rfc/rfc8445.html#section-5.1.1)。
- TURN 由控制端发起。直连尝试失败且允许回退时，新建反向路由和会话，控制端先领票，宿主收到 `allowTurn=true` 并核对本机许可后，再用控制端证书指纹领票。每端每路由一次。保留 `original_ice_disconnected` 供现有客户端识别失败。认证或策略拒绝不能触发中转。[部署指引](../../../virtual-desktop-relay/docs/usage/public-relay-2fa.md) 使用 443/UDP。只有 Relay 宣告 `tcpFallback` 且提供可用 TCP 中转服务时才验收 TURN/TCP 回退。转发 TCP 业务本身不要求 TURN/TCP。

## 5. 转发边界与资源

**本机策略只能收窄 Phase 4B 的允许范围**。每次 TCP OPEN 和每个 UDP 数据报都要先通过下表各层检查，才能连接或发送。仅在本机修改，配置非法时拒绝启用受影响的入口。客户端保存的规则不具有授权效力。

| 层次 | 判定 |
|---|---|
| Phase 4B 基线 | 调用 [ForwardTargetPolicy](../../../virtual-desktop-streamer/plugins/RemoteGamepad/ForwardTargetPolicy.cs) 解析 IP 字面量，IPv4 映射地址归一化，端口 1–65535。只允许回环、RFC 1918、IPv6 ULA 与链路本地地址。拒绝域名、公网、未指定地址、组播、`169.254.0.0/16`、有限广播以及非回环 UDP 的 `.255` 尾址 |
| Linux 固定限制 | 拒绝本服务自身监听端点、已知元数据端点和可按本机子网前缀识别的定向广播。UDP 禁发广播。IPv6 链路本地目标须由本机指定接口，拒绝控制端选择任意接口。无法确定接口时拒绝 |
| 本机可选限制 | `loopbackOnly` 限 `127.0.0.0/8`、`::1`。`allowedCidrs` 与 `allowedPorts` 分别取名单内的任一匹配项，两项同时设置时必须都满足。省略表示沿用上层范围，显式空列表表示全部拒绝 |

原策略仅用尾字节辅助判断 UDP 广播，无法识别任意前缀下的所有定向广播。私网地址也可能是云服务，例如 [AWS 的 IPv6 元数据地址](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html) `fd00:ec2::254` 落在 ULA 内，需要单独拒绝。其他环境的特殊路由需由管理员限制目标网段和端口。现有 [同账号自动授权](../../../virtual-desktop-relay/src/directory.cjs) 包含 `port.forward`，首次启用时应展示实际允许范围。

当 TCP 数据帧为空或超过 16,379 字节时，宿主只复位该流，避免已接收的数据出现缺口。其他 TCP 流与 UDP 通道可继续工作。

**每会话限 64 条 TCP（含连接中）和 128 条 UDP**，空闲超过 60 秒的 UDP 流由 10 秒周期清理。沿用 16,379 字节 TCP 分片与 16,000 字节 UDP 载荷上限。[ForwardTunnelHost](../../../virtual-desktop-streamer/tools/BrowserMedia/ForwardTunnelHost.cs) 在异步建连前原子预留名额。TCP 写队列每流 128 块，发送阻塞超过 15 秒时关闭该流并尽力回 RST。UDP 每流保留 8 个待发包，连接式套接字固定回包来源。单流失败仅终止该流。会话中止必须同时取消待连接任务、关闭 Peer 和全部目标 socket，再归还名额。

## 6. 工程复用与后续扩展

| 模块 | 一期取舍 |
|---|---|
| `src/Server/Config`、`Program.cs` | 独立配置、身份初始化和 CLI。复用目录请求、绑定码解析、公钥校验。现有 [RelayHostSetup](../../../virtual-desktop-streamer/tools/BrowserMedia/RelayHostSetup.cs) 要求插件 token、写 Windows 插件配置，不能照搬初始化流程 |
| `Gateway/` | 由 [ForwardGatewayHost](../../src/Server/Gateway/ForwardGatewayHost.cs) 分派，封装 [OriginalReverseAgent](../../../virtual-desktop-streamer/tools/BrowserMedia/OriginalReverseAgent.cs) 的可取消运行入口，复用 [OriginalWebSocket](../../../virtual-desktop-streamer/tools/BrowserMedia/OriginalWebSocket.cs) 严格升级校验和 [OriginalConnectionGrant](../../../virtual-desktop-streamer/tools/BrowserMedia/OriginalConnectionGrant.cs)。去除 `/session` 插件依赖，保留 BrowserMedia CLI 行为 |
| `Tunnel/` | 以 `forwardOnly=true` 在进程内调用 [OriginalTunnelPeer](../../../virtual-desktop-streamer/tools/BrowserMedia/OriginalTunnelPeer.cs)，通过 `.csproj` 链接相同源文件，注入本机收窄策略。禁止复制一份帧解析器 |
| 编译依赖 | 按 [BrowserMedia.csproj](../../../virtual-desktop-streamer/tools/BrowserMedia/BrowserMedia.csproj) 对齐 SIPSorcery 10.0.17。直接链接 Peer 还需 Concentus 2.2.3、`OriginalProtocolTunnel.cs` 和 `OriginalProtocolBridge.cs`。仅转发时不会执行音频编码或创建原厂桥。`RelayBindUri` 在 `RelayAccountStore.cs` 中，整文件链接还需 `TotpUtility.cs` |
| `tests/ServerTests/`、`scripts/` | 本机隔离 Relay、共享客户端、TCP/UDP Echo 和策略测试。提供 linux-x64、linux-arm64 自包含包与 systemd 模板 |

二期在 `Platform/X11/` 接入桌面采集、输入和音频。届时另定 X11 会话授权、显示器选择、编码器和桌面权限。保留本期独立转发会话和限制，桌面功能不得由 `port.forward` 隐式启用。一期无需生成空接口或探测 `DISPLAY`。
