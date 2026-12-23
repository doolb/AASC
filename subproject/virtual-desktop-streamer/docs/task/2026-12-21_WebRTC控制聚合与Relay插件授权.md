# 2026-12-21 Streamer WebRTC 控制聚合、RTCP PLI 转发与 Relay 细粒度插件授权

## 任务描述

1. 在 `BrowserPeer`、`WebRtcBridge` 与 `RemoteGamepadPlugin` 接入插件 WebRTC 可靠有序 `control` DataChannel 控制聚合，严格复用会话 `RemoteAccess` 细粒度权限与单调指针序号门控，关闭或失败时立即 `ReleaseInput()`。
2. 在 `BrowserPeer` 监听视频 `OnReceiveReport` 中的 RTCP PLI/FIR 反馈并做 500 ms 节流，转发 `rtc.encoding(forceKeyFrame=true)` 请求宿主输出 IDR 关键帧，兼容非低带宽档位（`bitrate=0`）。
3. 新增 `RelayPluginGrant`（兼容 `net471` 与 `net10.0`），支持 `session.challenge` + `session.authenticate(kind="relay.grant")` 验签 `aasc-plugin-grant-v1` 短期凭证、双公钥轮换与 `token.scopes ∩ 本地 controller.allow` 交集，失败绝不回退回环免认证、原厂账号或旧令牌。

## 关联设计与伪代码

- 设计：[rtc-lan-stun.md](../design/rtc-lan-stun.md)
- 伪代码：[rtc-lan-stun.md](../spec/rtc-lan-stun.md)

## 受影响文件

- `tools/BrowserMedia/BrowserPeer.cs`
- `plugins/RemoteGamepad/WebRtcBridge.cs`、`NativeVideoBridge.cs`、`RemoteMessages.cs`、`RemoteAccessPolicy.cs`、`RelayPluginGrant.cs`、`RemoteGamepadPlugin.cs`
- `tests/HostTests/RelayGrantAndControlChecks.cs`、`tests/HostTests/Program.cs`、`tests/BrowserMediaSmoke/Program.cs`

## 验证结果

- `npm run build`：7 个项目（含 `RemoteGamepad` `net471` + `net10.0`、`BrowserMedia` 等）全部编译成功，0 Error。
- `npm test`（`HostTests`）：**790/790 通过**（新增 29 项覆盖 `RelayPluginGrant` 交集/双公钥轮换/严禁回退回环/本地撤权及 `IsControlChannelAllowed` / `PointerSequenceGate`）。
- `npm run test:browser-media`（`BrowserMediaSmoke`）：**38/38 通过**（含 RTCP PLI 500 ms 节流校验）。
- `npm run test:web`：**通过**（真实 Host + Chromium Dashboard）。

## 风险与未验证范围

- 真实 Windows 交互桌面下的编码器 IDR 响应耗时、弱网多 GPU/浏览器音画同步、原协议有声会话及 101/61 实机部署仍待获准 Windows 环境验收。
