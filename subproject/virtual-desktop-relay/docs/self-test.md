# 自测记录

2026-12-06 WPF 反向入口配套：`npm run test:udp:original-gateway` 使用不可解析的证书 SAN 名称验证反向连接及发现与四路 TCP，错误证书名称、指纹、Host 和端口被拒绝；实机、跨 NAT 与 TURN 未验证。

2026-12-06 反向信令阶段：`npm test` 7 项通过，新增 Relay 证书身份、无权目标拒绝、一次性路由、256 KiB 字节流、授权撤销和宿主连接替换测试；`npm run test:udp:original-gateway` 在单个隔离网络命名空间中验证真实 Relay、插件托管反向代理、客户端内层双向 TLS、五通道与授权撤销。客户端界面、不同 NAT、真实原厂及公网部署仍未验证，不能据此宣称公网打洞或媒体中转可用。

2026-12-06 按需 OPEN 与客户端适配：`npm run test:udp:original-worker` 验证假 TCP 只在发现/hello 后启动、OPEN 前数据拒绝、READY 前不发业务数据；`npm run test:udp:original-gateway` 验证真实 Relay 到共享客户端回环端口的双向 TLS、短期凭证、发现及四路 TCP、FIN 和断线释放。真实原厂、Android 和跨 NAT 未验收。

2026-12-06 发现与连接授权：`npm test` 覆盖证书设备发现过滤、授权签发、撤销后拒绝及签名声明；`npm run test:udp:original-gateway` 在独立网络命名空间由真实 Relay 签发凭证，验证网关验签、错误签名/身份/目标/挑战/过期、跨连接重放、五通道及异常断线回收。测试不代表公网、真实 Streamer、APK 或安全审计已完成。

2026-12-06 局域网网关：`npm run test:udp:original-gateway` 在独立网络命名空间启动真实插件、受插件托管的双向 TLS 网关、工作进程和假原协议服务，覆盖未登记/缺失客户端证书、错误服务端指纹、非法 Origin、异常握手与命令、五通道与 FIN、突然断线释放 TCP、UDP 端口及租约、插件停止回收。没有真实 Streamer、Android APK 或不同 NAT 的测试。

2026-12-06 插件入口：`npm run test:udp:original-plugin` 在独立网络命名空间运行真实插件和工作进程，验证四路 TCP、发现 UDP、38960/UDP、半关闭、有效令牌与来源限制、并发租约和释放；`npm run test:udp:original-worker` 额外拒绝客户端创建业务通道、Bootstrap 业务数据和非法帧。本机假服务不能证明原厂 Streamer、APK 或跨 NAT 可用。

2026-12-06 原协议聚合原型：`npm run test:udp:original` 在本机两端建立同一 WebRTC UDP 会话，以五个可靠有序 DataChannel 对接四个回环假 TCP 服务与一个 UDP 假发现服务；各通道双向内容及报文边界通过。SIPSorcery 的远端通道回调可能发生在通道已经打开后，测试接线同时处理已打开与稍后打开。原厂 Streamer、正式插件入口、APK 和跨 NAT 尚未验证。

2026-12-06 聚合原型：`npm run test:udp:bundle` 在同机创建两个 SIPSorcery PeerConnection，经 SDP/ICE 连接后完成双向 DataChannel 消息及音频 RTP 接收；宿主使用固定偶数 UDP 端口。首次使用随机奇数端口时库拒绝绑定，因此宿主与 WPF 的新配置校验增加偶数约束。此测试不证明音频解码、原协议隧道、跨 NAT 或多会话共享 socket。

2026-12-06 第一阶段：`npm test` 六项通过，覆盖设备证书登记、目录隔离/撤销、在线状态、重启持久化及 UDP Binding 和非法报文；`npm run test:directory:interop` 以真实 .NET 客户端验证双向 TLS 目录查询和错误服务证书指纹拒绝，`npm run test:stun:interop` 验证 SIPSorcery 与 STUN 服务互通；`npm run test:udp:port` 验证 TCP 同号、PeerConnection 端口争用被拒绝与关闭释放。Android 通过 ADB 启动临时独立探针从 `192.168.1.6` 向 `192.168.1.39` 发起 STUN Binding，验证返回后删除临时探针，未切换前台应用。上述结果不代表跨 NAT 打洞、Windows 播放或安全审计通过。

2026-12-06 设计复核：只读检查 WPF 原协议发现与四路 TCP、插件 WebSocket 认证/配置、WPF 与宿主 WebRTC、网页 ICE 配置及 SIPSorcery 本地 API 文档；设计明确区分同号 TCP/UDP、单会话复用和多会话共享 socket。核对 LAN 直连无需 relay、跨 NAT、TURN/TCP 回退及输入释放的场景矩阵。用户要求先设计，没有运行新网络测试、修改配置或控制设备。

2026-12-06 认证设计复核：只读检查 `RemoteGamepadPlugin.cs` 的认证分支、`NativeMediaBackend.AuthenticateAccount` 的账号名匹配、`LoopbackAccessPolicy` 的回环条件、`PluginSessionClient` 的 `ws://` 与客户端本地设备字段；设计文档明确隔离现有弱认证路径和回环代理，并列出 relay 离线时撤销无法即时送达的边界。本次没有进行渗透测试、上线或更改认证配置。
