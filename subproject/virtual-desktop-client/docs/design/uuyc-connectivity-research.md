# UU 远程连接、UDP 打洞与中转：采集记录

2026-12-05；对象为用户提供的 `uuyc_4.48.2.apk` 和经许可的 Android 手机到 SteamDeck 会话。本篇供后续评估 `virtual-desktop-client` 使用，**只整理证据，不实现网络功能，不测试或使用第三方服务端点**。完整功能清单见 [UU 功能采集清单](uuyc-function-collection.md)。

## 已确认的证据

| 来源 | 观察 | 能说明什么 |
| --- | --- | --- |
| 会话网络状态页面 | 实机显示加密通道为“UDP 局域网直连”，另显示网络延迟、帧延迟、丢包、带宽、编解码等 | 这次手机与 SteamDeck 的会话实际建立了应用所标注的 UDP 局域网直连；**不能证明跨公网 NAT 打洞成功** |
| 界面资源 | `connect_status_p2p_offer`、`connect_status_exchange_candidate`、`relay_connection`、`toolbar_switch_connection_title` 等 | 有连接信息交换、候选路径优化、中转及切换相关文案；界面中“安全中转”仅本次会话生效的说明可见，但没有开启验证 |
| DEX 类型与状态 | `com.remote.streamer.controller.PeerConnectionState` 中有 `kPeerOffer`、`kPeerAnswer`、`kExchangeCandidate`、`kPeerConnecting` 等；`IceNetworkConfig` 含 `ICE_NETWORK_ALL` 和 `ICE_NETWORK_RELAY` | 应用包含候选交换及全候选/中转相关类型；仅凭类型无法证明调度路径或配置生效 |
| `lib/arm64-v8a/libstreamer.so` 字符串 | 包含 `P2P punch`、`create punch thread`、`receive punch request`、`ice_full_punch`、`BothLinearSymmericPunch`、`BothRandomSymmericPunch`、STUN/TURN 分配和候选对变化等文字 | 原生库包含与 P2P 穿透、不同 NAT 类型组合、候选对和中转相关的实现线索；字符串存在不等于这些分支在该版本会话中已执行、有效或全网适用 |
| `assets/default_net_decision_config.txt` | 存在区域/IP/IPv6 分类、`udpconfig` 和按区域排列的 UDP 地址配置 | 能确认包中含网络决策配置；**不能只凭字段名把这些地址认定为 STUN/TURN 或打洞服务器，也不应将它们当作项目可使用的基础设施** |

原生库中还能找到候选类型 `srflx` / `prflx`、ICE 重启、可写 P2P 连接后停止打洞、防火墙阻止、打洞线程及端口预测等相关字符串。它们可作为后续定位代码或受控试验的索引；实际 NAT 识别方法、预测规则、服务协议、传输加密参数、优先级和超时策略，本次都没有确认。

## 网络架构分层

结合 APK 4.48.2 和一次局域网会话，可以将其理解为**服务协商、WebRTC 相关实时通信栈、直连或中转路径的组合**；以下是根据线索归纳的结构，不代表已还原它的服务端部署或每个连接步骤。

| 层次 | 证据与判断 | 尚未确认 |
| --- | --- | --- |
| 信令和设备会话 | 界面存在建立服务器连接、同步连接信息和优化连接路径状态；`PeerConnectionState` 含 offer、answer、candidate 状态，原生库有发送 offer 和 candidates 的记录 | 信令的具体传输协议、服务拓扑、鉴权和完整交换格式 |
| 实时通信栈 | `libstreamer.so` 含 `webrtc/modules/rtp_rtcp`、`webrtc/common_video/h264`、`webrtc/third_party/opus` 等源码路径，以及 SCTP 相关线索，强烈指向引入 WebRTC 相关原生组件 | 是否使用未修改的标准实现、具体版本、各组件是否均在当前会话启用 |
| ICE、STUN 和打洞 | 候选交换状态、STUN、`P2P punch`、NAT 组合及端口预测字符串，提示 ICE 候选和额外的打洞逻辑；一次实机显示 UDP 局域网直连 | 跨 NAT 成功率、预测和打洞的实现与调度；局域网结果不能证明公网打洞 |
| 中转 | UI 有“安全中转”选项，`ICE_NETWORK_RELAY` 和 TURN 分配等字符串存在 | 商用中转是否就是标准 TURN、是否自动回退、路径优先级与可靠性 |
| 音视频与数据 | 该次页面显示 H.264；库含 RTP/RTCP、Opus 及视频相关代码路径，且有 binary/file data channel 和文本发送等日志线索 | 实际音频编码、数据与媒体是否复用同一连接、通道可靠性和传输参数 |
| 安全 | 应用页面标注“加密通道”；库包含 DTLS-SRTP 相关字符串 | 当前会话实际协商的协议、密钥、密码套件和端到端安全性质 |
| 网络质量 | 页面展示延迟、丢包和带宽；原生库含 RTCP、重传、FEC、拥塞控制等关联符号 | 哪些机制实际启用、阈值、恢复和动态码率策略 |

作为协议背景，[ICE 标准 RFC 8445](https://www.rfc-editor.org/rfc/rfc8445.html) 描述使用 STUN 和 TURN 的连接建立过程；[WebRTC 安全架构 RFC 8827](https://www.rfc-editor.org/rfc/rfc8827.html) 描述 WebRTC 的安全机制。标准不证明 UU 的实际协商结果。

## 按采集目标拆分的功能

1. **信令和身份**：认证并关联双方设备与会话，交换连接描述、候选及授权状态；资源与类型提供线索，实际信令协议、鉴权和重放防护待查。
2. **地址及网络探测**：收集本地/公网候选，处理 IPv4、IPv6、多网卡和 NAT 类型；库中有 ICE/STUN 与 NAT 相关符号，未确认使用方式或服务配置。
3. **UDP 候选连通性检查/打洞**：交换候选、检查候选对，必要时按 NAT 特性尝试穿透；库内有对应字符串，但未在跨 NAT 环境抓包或验证。
4. **直连和中转**：检测可用路径、必要时使用中转；界面存在中转选项和 `ICE_NETWORK_RELAY` 类型，自动回退策略和权限/费用未验证。
5. **连接维护**：状态变化、心跳或保活、超时、切网、ICE 重启和重连；库有 ICE restart 等线索，实际触发与用户可见恢复时间待测。
6. **可观测性**：连接类型、候选/路径类别、延迟、帧率、丢包、带宽及失败阶段；本次实际看到网络状态页面，但数据是当时会话的瞬时值。
7. **安全和资源约束**：连接权限、鉴权、加密、凭据时效、限流和中转带宽/成本；UI 标注“加密通道”，本次未完成协议或密码学审计。

上面是为功能收集而拆解的能力，不代表已经掌握 UU 的内部实现，也不代表每个场景都能直连。对称 NAT、运营商级 NAT、防火墙和 UDP 受限环境是否成功，以及失败后是否自动回退，需要实际不同网络组合验证。

## 与现有项目的代码线索

- `src/Client.Wpf/Media/RtcVideoReceiver.cs` 使用 SIPSorcery 创建 `RTCPeerConnection`，通过已认证消息传递 `rtc.offer` / `rtc.answer` / `rtc.ice`，并处理候选缓存和 ICE/DTLS 失败；该构造位置没有显式列出 STUN/TURN 服务器。没有进一步核实库默认配置或其他路径，因此不能据此断言所有 WPF 路径都不支持公网穿透。
- `web/index.html` 创建 `RTCPeerConnection({iceServers:[]})`，通过 WebSocket 信令交换候选。该代码位置没有配置 STUN/TURN；这不是跨公网打洞及中转已通过的证据。
- `subproject/virtual-desktop-streamer/tools/BrowserMedia/BrowserPeer.cs` 创建对应 `RTCPeerConnection` 并绑定地址。客户端、宿主、信令可达性、认证与部署条件需要联合检查；旧原协议直连、插件 WebSocket 和 WebRTC 不能互相等同。
- 之前的 WebRTC 局域网出画不等于跨公网、双 NAT、运营商网络或 TURN 中转通过。需要另行逐端确认已有候选类型、默认服务器、NAT 行为和公网验收，才能判断哪些能力需要新增。

## 后续待采集、非本轮实施

| 场景 | 需要确认的现象 |
| --- | --- |
| 同一局域网 IPv4 / IPv6 | 连接类型、所用地址族、候选对和加密状态；区分程序标签与实际抓包 |
| 不同网络、各类 NAT | 认证信令是否可达、候选交换、UDP 会话建立与失败原因；分别记录网络拓扑，不能只看界面上的“直连” |
| 阻断 UDP / 直连失败 | 是否转中继、切换原因、耗时、音视频和输入连续性；确认服务与带宽成本 |
| Wi-Fi 与移动网络切换 | 重连、候选重协商、会话存续与用户可见状态；征得网络/流量使用授权后执行 |
| 丢包、超时、网络重叠及异常候选 | 失败回退、恢复、诊断指标、凭据和会话资源释放 |

不得将应用内的公网服务器地址、访问凭据或用户实际网络地址写入仓库文档。截图位于本地临时目录，含设备及网络信息，不纳入 Git。
