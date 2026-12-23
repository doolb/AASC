# WPF 插件 WebRTC 内网 STUN

WPF 将宿主媒体 UDP 端口作为同一网络配置中的可选项显示，0 表示自动分配；固定端口须为 1024–65534 的偶数，可填写插件 TCP 同号 38960。仅新媒体会话生效，不表示控制流已迁移到 UDP。

WPF 从已认证插件的权威配置读取可选 STUN 地址，为新 WebRTC 会话配置 ICE server；没有配置时保留局域网直接候选。此项只补充地址探测，不实现原协议四路 TCP 穿透、远程信令、TURN、统一设备认证或数据通道。

普通浏览器也读取插件 `network.ice` 权威 STUN 地址，在下次 WebRTC 会话交给浏览器 ICE；断线重置，旧宿主默认空列表。此阶段 STUN 地址仍由插件限制为内网 IPv4，外网需另行完善安全信令、STUN 部署和地址策略；不能据此认定打洞完成。

## 2026-12-21：插件 WebRTC UDP 控制聚合与目录细粒度凭证接入

- **UDP 控制通道与单一路径仲裁**：WPF `RtcVideoReceiver` 与网页 `web/index.html` 在发起插件 `rtc.offer` 前主动创建可靠有序 DataChannel `control`。当通道处于打开状态时，实时键鼠与手柄输入仅通过该 DataChannel 发送（不与 WebSocket 双发）；当宿主不支持或通道关闭时自动沿用既有已认证 WebSocket，并在状态栏清晰标明当前控制路径（`UDP DataChannel` 或 `WebSocket`）。
- **目录细粒度权限展示与插件凭证认证**：`RelayDirectoryClient` 支持解析并展示目录返回的细粒度 `scopes`，提供 `GrantPluginAsync` 申请 `purpose="plugin.session"` 的短期签名凭证；`PluginSessionClient.ConnectWithRelayGrantAsync` 按 `session.challenge` → 申请凭证 → `session.authenticate(kind="relay.grant")` 建立受限插件会话，凭据仅驻留内存不落盘。
