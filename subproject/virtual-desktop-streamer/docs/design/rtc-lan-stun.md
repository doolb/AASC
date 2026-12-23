# 插件 WebRTC 内网 STUN 配置

单媒体会话可指定 `mediaUdpPort` 为 0（自动分配）或 1024–65534 的偶数；可设为插件 TCP 同号 38960。SIPSorcery 的绑定要求偶数端口。旧配置默认 0，旧客户端未传端口时保留已有值；旧文件中的奇数仍可读取，但不能启动媒体，需改成偶数或 0。端口占用时媒体启动报错，不静默选其他端口。本项不实现多会话共享端口或 UDP 控制。

通过已认证 RemoteGamepad `config.set`/`config.current` 增加可选 `network.ice` 服务端权威配置；默认空值，不依赖 relay。首轮仅接受私有 IPv4/回环地址的 STUN URI，宿主 BrowserMedia 和 WPF 接收统一配置；修改配置对后续媒体会话生效。内网自测仅验证协议与既有媒体路径，不将地址探测视为双 NAT 成功。设备证书目录与宿主控制授权仍是独立任务，不能混用旧插件 Token。

## 2026-12-21：插件 WebRTC UDP 控制聚合、RTCP PLI 与 Relay 细粒度插件授权

- **DataChannel 控制聚合**：`BrowserPeer` 在插件 WebRTC 会话中仅接受首个标签为 `control` 的可靠有序 DataChannel（单包上限 4096 B，拒绝未知或重复通道），经私有标准输出管道以 `rtc.control` 上报插件；插件复用当前已认证会话的 `RemoteAccess` 细粒度权限与会话代次，仅允许 `input.send` / `input.release`（排除超长文本和非输入管理命令），对带单调 `sequence` 的连续鼠标移动丢弃乱序旧包；通道关闭或媒体停止上报 `rtc.control.closed` 并立即调用 `ReleaseInput()`。
- **RTCP PLI → 宿主 IDR**：`BrowserPeer` 监听 `OnReceiveReport` 中的视频 PLI/FIR 反馈（500 ms 节流），通过 `rtc.encoding` 请求宿主立即输出 IDR 关键帧；当 `bitrate <= 0` 时仅请求关键帧，不修改现有码率预算。
- **Relay 细粒度插件授权（`relay.grant`）**：支持基于本机管理员文件 `relay-plugin-grant.json` 与固定 Relay 公钥 PEM（1–2 枚支持轮换，拒绝符号链接）校验 `aasc-plugin-grant-v1` 短期凭证。通过单连接一次性的 `session.challenge` 防重放，授权范围为 `token.scopes ∩ 本地 controller.allow` 交集；该路径验证失败直接返回 `unauthorized`，绝不回退本机回环免认证、原厂账号名或旧插件令牌。
