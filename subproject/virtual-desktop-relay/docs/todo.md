# 待处理

- 待在 SteamDeck 实际网络复测 Windows 六轮直达的成功轮次和耗时。

- 待实机复测管理员降级后的中转拒绝和普通账号直达，核对客户端刷新后的选项。

- 待对照：按[连续验收](../../../goal/virtual-desktop.md)在获准的同一真实 Windows 宿主、版本匹配的客户端与同条件异网上复测，记录端到端音画、输入、负载及退出资源。

- 待实机联验。用已获准的真实原厂会话与 4G 异网链路核对 Android 聚合界面、选证、两轮直达、手动切换、授权中转回退及真实音画输入。见[移动网络任务](../../virtual-desktop-client/docs/task/2026-12-26_移动网络直达重试.md)。

- 待联验：在获准双栈设备上验证 ULA 目录、真实 ICE 和跨网络切换。
- 待独立安全评审：验证设备身份、Relay 签发与 TURN 密钥分离、热轮换、部署 ACL、流量限额和日志脱敏。

- 进行中：反向信令 Relay 路由、宿主代理、客户端内层 TLS 和在线撤销已通过单命名空间假服务联调；WPF、Android 试验入口已接入，仍需双端实机、真实原厂、获准异网 STUN 和 TURN 长时音画验证，见 `design/reverse-rendezvous.md`；不得将试验服务直接开放公网。

- 进行中：单会话固定 UDP 端口及受限偶数端口池并发验证（`test:udp:port-pool`）已完成，插件 WebRTC 可靠有序 `control` DataChannel 控制聚合已接入代码；待验证 Windows 两端实机音视频、端口占用报错与无需 relay 的实际会话，见 `design/transport-aggregation.md`。
- 进行中：插件信令网关支持可选 Relay 短期连接授权和本地证书名单，目录 v4 细粒度 `scopes` 与 `plugin.session` 短期凭证已实现并通过隔离测试；WPF/Android 试验接入待实机验证，复核真实宿主授权监听与续验、原厂时序、拥塞和跨 NAT。网页沿用已授权的 WebRTC 媒体路径。
- 待实机验证：内网 STUN 探测服务及宿主/WPF 可选 ICE 配置已接入，SIPSorcery 本机互通通过；两台设备媒体会话待验。STUN 不作为局域网直连的必需服务，见 `design/lan-ice-stun.md`。
- 待评估：原协议四路 TCP 现可在局域网封装于 WebRTC UDP 会话；待验证真实原厂时序、真实异网 UDP/TCP 长时续期、流量预算与撤权后的中转分配回收。若真实链路再次中断，按脱敏阶段及两端状态复核，早期 2802.3 秒中断原因仍未确定。
- 进行中：证书设备目录（含 v4 细粒度 `scopes`）、宿主上线代理、WPF 目录查询及可选短期原协议/插件连接授权已实现；继续核对真实部署下的设备配对确认、监听中断与离线安全直连，并完善系统密钥库保存。目录可见、整条原协议隧道和独立业务操作按各自的授权范围判定。
- 进行中：多账号 2FA 隔离（Phase 1/3/3.5/4A 及 Phase 4B `port.forward` 授权与 TCP/UDP 端口转发 + `ForwardOnly` 轻量模式全链路端到端验收 13/13 通过）均已部署至 `c.aasc.us` 并通过本地及远端 24/24 全量测试；待实机公网复测 WPF/Android 端口转发（含远端局域网目标）、`ForwardOnly` 与剪贴板 `< 32 MiB` 传文件，见 `design/public-relay-2fa-isolation.md`。
- 待安全评估：新远程入口必须隔离现有本机回环免认证、原厂账号名匹配和明文 WebSocket 兼容路径；威胁建模、内置 TURN 防 SSRF 配置与公网实测审查通过后再全面开放公网生产使用。

- 待实机验证：Android、WPF 反向原协议会话内确认切换时，Windows 宿主释放旧输入、重连、拒绝与音画恢复。

- 待下次计划重启：在 as 首次登录前从外部核对 Relay HTTPS 健康响应和 STUN Binding，登录后核对用户服务启动时间、定时器和宿主重连。
