# Android 轻量 ADB 公网 UDP 转发（方案 B）实现规范

## 1. 定位与边界

- Android 被控端不再运行原协议宿主（UDP 38850 + 四通道）与插件协议宿主（TCP 38960），不依赖系统录屏弹窗与无障碍服务。
- Android 被控端仅提供极轻量的「本机 ADB (`127.0.0.1:<adbPort>`) ↔ 公网中继 UDP 隧道」字节流转发器，由客户端（WPF / Android）直接通过公网 UDP 隧道跑标准 `AdbScreenStream` → `PhoneAgentWire` → `ScrcpySession`（天然支持手机内屏 + DeX 双屏切屏、自动点亮内屏、默认控制模式、画面旋转与双屏预览）。
- 手机作为被控端在客户端侧只保留两条主候选线路：
  - **ADB 直连**（`NativeRoute.Adb`）：局域网 TCP 直连手机 ADB，默认端口 `5555`，被控手机无需打开 VD。
  - **公网 UDP 转发**（`NativeRoute.AdbRelay`）：免内网电脑中转，直连手机在公网 Relay 登记的轻量转发器（WebRTC ICE/UDP/DTLS + TURN 兜底）。
  - 旧收藏中的 `Reverse` / `MobileGateway` / `Mobile` / `Lan` / `Directory` 保持回显兼容，不删除、不强制迁移。

## 2. 身份与一键自动入网（零 Relay 服务端改动）

```text
PhoneAdbRelayActivity（手机端配置与启停页）
  ├── 读取主控制端绑定信息：RelayAccountStore("relay-identity").LoadProfile()
  │     └── 未绑定 → 提示先在「连接公网」完成本机绑定
  ├── 独立宿主身份目录：RelayAccountStore("phone-host-identity")
  │     ├── 若尚未绑定为 role="host" 或 Relay 地址已变：
  │     │     1. CreateJoinRequestAsync(relayUrl, relayPin, role="host", name=Build.Model + " · 手机ADB")
  │     │     2. 使用本机已绑定的 controller 证书自动调用 ApproveJoinAsync(requestId, code)
  │     │     3. PollJoinStatusAsync 获取一次性 enrollToken 与 grantPubPem
  │     │     4. 用 phone-host-identity 证书调用 EnrollWithTokenAsync(..., role="host")
  │     │     5. 持久化 phone-host-identity 的 profile.json 与 grant-pub.pem
  │     └── 已绑定 → 直接复用 hostCert（SHA-256 即手机公网设备 ID）与 grant-pub.pem
  └── 启动前台服务 PhoneAdbRelayService（foregroundServiceType="specialUse"，免录屏权限）
        └── 常驻通知展示「公网 UDP 转发本机 ADB · 仅限 127.0.0.1:<adbPort> · 点按停止」
```

## 3. 公网 UDP 隧道与严格白名单转发

```text
AdbRelayHost.RunAsync(relayUrl, relayPin, stunUrl, hostCert, grantPubPem, adbPort):
  while !cancel:
    1. mTLS WSS 连接 Relay /rendezvous/host
    2. 校验 route.host.ready → 上报 route.host.meta:
         gateway = { name: "phone-adb", port: 38443, fingerprint: hostCertSha256 }
    3. 等待 route.offer(routeId)（单活跃会话，旧会话最多等 500ms 收尾）
    4. ServeRouteAsync(routeId):
         - 连接 /rendezvous/data → 发送 route.attach → 校验 route.ready
         - 在 WebSocket 二进制流上建立 SslStream.AuthenticateAsServerAsync(hostCert, ClientCertificateRequired=true)
         - 解析客户端 HTTP/1.1 WebSocket 升级请求 GET /original → 回复 101 Switching Protocols
         - 若配置了 grantPubPem：
             发送 gateway.challenge(protocol=1, challenge, forwardChallenge)
             读取 gateway.authenticate(token, forwardToken)
             RSA-SHA256 校验 aasc-original-grant-v1（aud==hostId, sub==controllerId）
             与 aasc-plugin-grant-v1（scopes 含 "port.forward"）
         - 发送 gateway.ready(protocol=2, portForward=true, forwardOnly=true, rttProbe=false)
         - 读取 rtc.original.offer(id, data, allowTurn)
         - 若 allowTurn==true → RelayTurnClient.RequestAsync 获取 TURN 凭证
         - 建立 SIPSorcery RTCPeerConnection（STUN 或 TURN relay）
         - 创建 DataChannel:
             - "Discovery"(ordered=true) → onopen 发送单字节 [2]
             - "ForwardTcp"(ordered=true) → 绑定 AdbRelayTcpBridge(adbPort)
             - "ForwardUdp"(ordered=false, maxRetransmits=0) → 忽略所有包（不开放 UDP 代理）
         - 返回 rtc.answer 并双向转发 rtc.ice，直至对端断开或取消

AdbRelayTcpBridge（ForwardTcp 协议，兼容 PortForwardManager 5 字节头）:
  IsAllowedTarget(host, port, allowedPort):
    return host == "127.0.0.1" && port == allowedPort
  收到 TcpOpenReq(1, streamId, json{host, port}):
    若 !IsAllowedTarget → 回复 TcpOpenErr(3, streamId, "target_rejected")
    若通过 → TcpClient 连接 127.0.0.1:<allowedPort>（NoDelay=true）
           → 回复 TcpOpenOk(2, streamId)
           → 双向转发 TcpData(4) / TcpFin(5) / TcpRst(6)，单流异常隔离
```

## 4. 客户端对接（WPF 与 Android 共用）

```text
AdbRelayClientBridge.OpenAsync(profile, directoryStore, report, ct):
  1. 校验 profile.Route == NativeRoute.AdbRelay 与 HostId(64-hex)
  2. 加载本机公网绑定 directoryStore.LoadProfile()
  3. 构造 TunnelSettings(reverse=true, gateway="phone-adb", port=38443,
       gatewayPin=HostId, relay=bound.RelayUrl, relayPin=bound.RelayPin,
       hostId=HostId, stun=bound.StunUrl)
  4. ForwardOnlyConnection.ConnectAsync（WebRTC ICE/UDP/DTLS + 自动 TURN 兜底）
  5. 分配本地临时回环端口 localPort（127.0.0.1）
  6. tunnel.PortForward.ApplyRules([tcp 127.0.0.1:localPort -> 127.0.0.1:<profile.GatewayPort>])
  7. AdbScreenStream.Start(127.0.0.1:localPort, identity, report, ct, allowLoopback=true)
     → PhoneAgentWire → AdbScreenSession（关闭时联动释放 ForwardOnlyConnection）
```


## 5. 双栈 OfficeTransport（IPv6 + IPv4 `pion/ice` + QUIC）升级

```text
AdbRelayHost.ServeRouteAsync:
  gateway.ready 新增 quicTunnel = OfficePeer.Installed
  收到 rtc.original.offer 时：
    若 transport == "quic" 且 OfficePeer.Installed：
      启动 OfficePeer(mode="tunnel", server=true, relay=allowTurn, url=turn?.urls ?? stun)
      收集 IPv4+IPv6 候选回复 rtc.answer，喂入对端候选，完成双栈 ICE + QUIC 握手
      通过 QuicTunnelChannel（34=Discovery 发 [2]，36=ForwardTcp 挂载 AdbRelayTcpBridge(adbPort)）桥接 127.0.0.1:<adbPort>
      仍严格执行白名单，仅允许 127.0.0.1:<adbPort>，忽略 ForwardUdp
    否则：沿用既有 SIPSorcery WebRTC 路径（兼容旧客户端）
```
