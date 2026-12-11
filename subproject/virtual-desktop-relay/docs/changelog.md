# 变更记录

### 反向 Relay 网关名称自测

- ✅ [2026-12-06] 扩展隔离网关联调，覆盖不可解析的网关证书 DNS 名称及错误 TLS 名称、Host、端口。
  - 更新 `scripts/test-original-gateway.cjs` 与 `tests/OriginalPluginInterop/OriginalGatewayInterop.cs`；五通道、认证和释放测试通过，实际 Windows 客户端和跨 NAT 尚未验收。

### 反向安全信令

- ✅ [2026-12-06] 增加默认关闭的设备认证反向路由，配对目标宿主后仅转发端到端 TLS 密文，并在权限撤销或宿主连接替换时关闭路由。
  - 新增 `src/reverse-rendezvous.cjs` 及路由测试；Relay 7 项测试和单命名空间真实插件/客户端五通道联调通过。客户端入口、不同 NAT、TURN、公网和真实 Streamer 验证仍待完成。

### 原协议客户端与延迟监听

- ✅ [2026-12-06] 原协议聚合测试改为按需 OPEN；增加假宿主在发现/hello 后才监听、READY 顺序、共享客户端证书及异常回收验证。
  - 更新 `tests/StunInterop/OriginalWorkerInterop.cs`、`tests/OriginalPluginInterop/OriginalGatewayInterop.cs` 及相关测试客户端；不改变原厂局域网直连协议，真实设备和跨 NAT 仍待验收。

### 设备发现与连接授权

- ✅ [2026-12-06] 为已授权设备增加可选的短期原协议连接凭证，绑定控制端证书、目标宿主、一次性网关挑战及期限；宿主同时校验本地设备名单。
  - 新增 `src/connection-grants.cjs`，更新 `src/server.cjs`、目录测试和隔离网关联调；`npm test` 与真实 Relay 签发到五通道网关的隔离测试通过。公网开放、即时撤销和客户端适配仍待完成。

### 局域网设备目录与 STUN

- ✅ [2026-12-06] 增加由插件可选托管的原协议双向 TLS 局域网信令网关，使用本机证书白名单、限定消息和显式宿主令牌。
  - `test:udp:original-gateway` 在隔离网络验证证书、错误指纹、Origin、非法握手与命令、38960/UDP 五通道及进程停止；公网、relay 授权联动和客户端适配仍待完成。

- ✅ [2026-12-06] 将原协议 UDP 聚合接至插件仅本机令牌试验入口，并采用宿主创建可靠有序通道规避 SIPSorcery 远端通道参数缺失。
  - `test:udp:original-worker` 验证双向数据与非法通道拒绝，`test:udp:original-plugin` 在独立网络命名空间验证真实插件信令、38960/UDP、五通道及租约；跨机器认证、客户端与真实 Streamer 尚未完成。

- ✅ [2026-12-06] 在同机真实 WebRTC 会话中验证原协议桥接原语的四路 TCP 与发现 UDP 并行往返。
  - 新增 `tests/StunInterop/OriginalBridgeInterop.cs` 和 `test:udp:original`；测试接线不提供生产入口，也不等同跨 NAT 或 Android 客户端实现。

- ✅ [2026-12-06] 验证单个 WebRTC 连接同时传输双向 DataChannel 与音频 RTP，并定位 SIPSorcery 固定 UDP 端口必须为偶数的约束。
  - 新增 `tests/StunInterop/BundleInterop.cs` 和 `test:udp:bundle`，使用本机实际 UDP；该实验没有实现原协议隧道、APK 聚合或跨 NAT 打洞。

- ✅ [2026-12-06] 实现内网证书设备目录、可见性授权、独立宿主上线代理与基础 STUN Binding 服务。
  - 新增 `src/`、`scripts/`、`tests/`、`package.json`、`docs/usage/local-directory.md`；默认仅回环监听，WPF 可查询经管理员授权可见的宿主。自动化测试及 .NET、Android STUN 互通结果见 `docs/self-test.md`。
  - 目录授权不等于宿主远控授权；宿主可信配对、UDP 控制、跨 NAT 信令和中转仍在待办中，尚未部署或进行 Windows 端到端远控验收。

### 内网 UDP 穿透验证

- ✅ [2026-12-06] 完成内网 STUN/ICE 方案梳理，明确现有插件信令、受影响文件、受限监听、隔离测试和跨 NAT 验证边界。
  - 新增 `docs/design/lan-ice-stun.md`、`docs/spec/lan-ice-stun.md`、任务与待办；只检查现有代码和环境，尚未改代码或运行网络测试。
- ✅ [2026-12-06] 核对当前原协议直连：UDP 38850 用于发现及 hello，消息、数据/输入、视频和音频为四路 TCP；补充 WebRTC UDP 方案不能直接穿透原协议 TCP 的边界。
  - 更新 `docs/design/lan-ice-stun.md`、`docs/spec/lan-ice-stun.md` 和 `docs/todo.md`；静态核对客户端代码，未新增网络实测。
- ✅ [2026-12-06] 完成虚拟桌面局域网直连、UDP 聚合、跨 NAT、信令、中转与 TCP 回退的总体设计，明确 LAN 无需 relay。
  - 新增 `docs/design/transport-aggregation.md`、`docs/spec/transport-aggregation.md` 和任务文档，更新早期方案及待办；对照插件和客户端源码、协议标准完成设计，未改运行代码或执行网络测试。
- ✅ [2026-12-06] 完成 relay 统一设备管理、设备密钥配对、分级授权、离线直连与撤销一致性设计，并记录现有账号名匹配和回环免认证的接入限制。
  - 新增 `docs/design/device-identity-and-authorization.md`、`docs/spec/device-identity-and-authorization.md` 和任务文档，更新传输设计及待办；只读检查现有认证代码，未修改或测试实际认证。
