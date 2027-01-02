# Android 轻量本机 ADB 公网 UDP 转发（方案 B）

## 1. 背景与定位

Android 被控端不再运行重型 VD 原协议宿主与插件协议宿主（已彻底移除 `MediaProjection` 录屏编码、无障碍服务注入及 `VirtualDesktop.Protocol.Core` 宿主依赖），仅保留两条精简线路：

1. **局域网 ADB 直连（`NativeRoute.Adb`）**：WPF / Android 控制端直接输入手机局域网 ADB 地址（默认 `5555`），被控手机无需打开 VD，继续沿用自动息屏点亮、默认控制模式、内屏/DeX 多屏与 `scrcpy 4.1` 画面控制。
2. **公网 UDP 转发（`NativeRoute.AdbRelay`）**：被控手机仅运行一个零视频编码、零权限弹窗的轻量前台服务（`PhoneAdbRelayService`），将本机回环 ADB 端口（`127.0.0.1:5555`）通过现有公网 Relay 的 **WebRTC ICE / UDP / DTLS `ForwardTcp` 隧道**安全暴露给已授权的同一账号控制端；控制端在本地回环建立临时端口映射后，直接复用完整 `AdbScreenStream` / `scrcpy 4.1` 链路（画质、多屏 DeX、触控/键鼠与 0°/90°/180°/270° 画面旋转全部无缝复用）。

旧收藏中若包含历史线路（如 `手机自带网关`、`公网反向网关`），保留只读兼容不删除、不强制迁移；新建 Android 手机连接只展示「TCP 直连（ADB）」与「公网 UDP 转发」。

## 2. 架构与零中继改动设计

- **身份隔离与一键自注册**：Relay `/rendezvous/host` 与 `/rendezvous/data` 要求证书 `role = host`，而手机主客户端证书为 `role = controller`。`PhoneAdbRelayActivity` 在应用私有目录维护独立的 `phone-host-identity`（`role = host`）。当手机已绑定过公网账号时，用户点击「一键开启公网 UDP 转发」，本机自动使用已有 controller 证书走标准 `CreateJoinRequest` → `ApproveJoin` → `PollJoinStatus` → `BindWithUri` 签发并保存 `phone-host-identity` 与 `grant-pub.pem`，**无需修改 Relay 服务端、无需人工审批**。
- **控制与数据通道**：
  - 手机侧 `AdbRelayHost` 以 mTLS 连接 Relay `/rendezvous/host`（上报 `route.host.meta`，`gateway.name = "phone-adb"`）并待命 `/rendezvous/data`。
  - 当两端均具备 `OfficeTransport`（`libaasc_office.so` / `OfficeTransport.exe`）时，`gateway.ready` 声明 `quicTunnel: true`，优先使用 **`OfficeTransport`（Go `pion/ice/v4` IPv4+IPv6 全网卡双栈 + QUIC TLS 1.3）** 通用隧道模式（4G/5G 与宽带公网 IPv6 直接 UDP 穿透，受限网络自动回退 TURN UDP/TCP），旧端自动回退 `SIPSorcery` WebRTC 路径。
- **严格回环白名单**：
  - `AdbRelayGrantVerifier` 使用 `grant-pub.pem` 校验每条连接的短期 RSA-SHA256 授权票据（兼容 `aasc-original-grant-v1` 与 `aasc-plugin-grant-v1`，要求具备 `port.forward` scope）。
  - `AdbRelayTcpBridge` 强制校验所有 `ForwardTcp` `OPEN` 请求的目标主机必须是 `127.0.0.1` / `localhost` 且端口严格等于当前配置的本机 ADB 端口（默认 `5555`），任何非回环或非授权端口请求一律直接返回错误帧拒绝，防止被滥用为任意内网跳板。
- **控制端无缝桥接**：
  - `AdbRelayClientBridge` 通过 `ForwardOnlyConnection` 建立公网 UDP 隧道并申请本地临时回环转发规则，调用 `WaitRuleRunningAsync` 等待本地 `TcpListener` 真正进入 `running` 状态后再启动 `AdbScreenStream.Start(..., allowLoopback: true)`，彻底避免启动竞态。
  - 状态栏展示真实公网连接路径（如 `公网 UDP 直连` / `公网 TURN 中转`）与 RTT，并随会话生命周期同步释放隧道与本地监听端口。

## 3. 安全与资源边界

- 前台服务声明为 `foregroundServiceType="specialUse"`（无需录屏权限、无障碍权限或麦克风权限），通知栏常驻并可一键停止。
- 手机端默认只桥接本机 `127.0.0.1:<adbPort>`，本机无线调试仍受 Android 系统 RSA 密钥授权弹窗保护。
- 保留 `VideoRotation`（`0° / 90° / 180° / 270°`）跨端旋转能力，WPF 与 Android 控制端对 ADB 直连、公网 UDP 转发、VNC/RDP 与 PC 会话均继续可用。

参见[伪代码实现](../spec/adb-relay.md)与[传统 ADB 直连设计](adb-direct.md)。
