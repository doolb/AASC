# 内网 UDP 穿透验证方案（早期原型）

2026-12-06 补充：用户要求局域网不经 relay。以下为早期 STUN 原型方案；后续选路、聚合、直连、中转和内网优先设计以 [传输与聚合总体设计](transport-aggregation.md) 为准。

实施进度：已有内网基础 STUN Binding 与宿主/WPF 可选权威配置，并完成本机 SIPSorcery 请求互通；Android 9 真机向本机请求 Binding 及隔离双 NAT 五通道已通过，真实异网原厂会话的候选对和视频仍需验证。局域网直连仍不要求运行 STUN。

2026-12-06。`subproject/virtual-desktop-relay/` 当前为空，本方案拟在该目录建立独立服务。当前项目的 WPF `RtcVideoReceiver` 和宿主 `BrowserPeer` 已有 ICE 候选与 SDP 交换，依赖现有 RemoteGamepad 已认证 WebSocket；代码所在构造位置未显式配置 STUN。其 `test:webrtc:relay` 为测试限速转发器，不是打洞服务。

## 拟定方案

1. 提供仅显式绑定内网地址的 UDP STUN Binding 服务，以标准报文返回观察到的来源地址/端口；它只做地址探测，不能代替 ICE、信令或 TURN。限制报文、来源及资源，启动和退出均明确，默认不暴露公网。
2. WPF 与宿主 WebRTC 使用同一可选 ICE 服务器配置，并沿用既有认证和 `rtc.offer` / `rtc.answer` / `rtc.ice`。受控参数走现有 `config.set` / `config.current` 权威广播与持久化，缺省为空；不能把同网段可达误称跨 NAT 已完成。路径：客户端 `src/Client.Wpf/Media/RtcVideoReceiver.cs`；宿主 `tools/BrowserMedia/BrowserPeer.cs`、`Program.cs`、`plugins/RemoteGamepad/WebRtcBridge.cs`、`RemoteFeatures.cs`、`RemoteGamepadPlugin.cs`，按实际配置消费点补充必要的客户端调用处。
3. 单元与协议互通验证：有效 Binding、事务 ID、地址/端口还原、异常/截断/非 Binding 报文；对接本地 SIPSorcery，记录候选与选中类型。内网实机使用现有 BrowserMedia smoke 与 RemoteGamepad 的已认证会话，验证视频帧、连接及断开；凭据不写入报告。
4. 在具备权限且不改变主机网络配置时，优先用用户网络命名空间构造隔离的双 NAT 测试；记录反射候选、选中候选对、双向流量并阻断内部地址直连。无法构造或未通过时单列为待验，不从同网段测试推断打洞成功。

## 约束和边界

- 此阶段只在内网，未部署公网服务，不接第三方 UU 服务；不假设 STUN 服务会转发媒体，也不声称支持所有 NAT。
- 当前信令要求控制端到 RemoteGamepad 入口可达；若未来两端均在不可达网络，还需要独立安全注册和会话信令通道，不能由 STUN 单独解决。
- 当前实现的原协议局域网路径使用 UDP 38850 发现及 hello，随后使用 TCP 38810 消息、38820 数据/输入、38830 视频、38840 音频；见客户端 `src/Client.Wpf/Sessions/DirectRemoteSession.cs` 及 `src/Client.Core/LocalPeer.cs`。本方案的 WebRTC UDP 打洞不会让这四条原协议 TCP 连接自动穿透；原协议若需跨 NAT，须另评估 TCP 路径/中转或基于 UDP 的双端适配，且不承诺兼容未修改的厂商客户端。原厂其他远程连接分支未确认。
- 选择 WPF + 现有宿主媒体链作为首轮集成。浏览器/Android、跨公网、TURN、中继、设备注册发现、发布打包均需另行确认或后续实施。
- 测试只使用隔离进程和临时命名空间，保留用户正在运行的服务、连接和其他工作区修改；真实视频访问与现有测试配置需要匹配可用设备。

## 判级与落地

需求包含 L7 通信拓扑、L6 协议契约、L5 测试流程；应下放为本子项目 [L4 调研伪代码](../spec/lan-ice-stun.md) 和实现任务。风险在于内网 host 候选天然可达，必须通过选中候选和隔离网络区分实际穿透；另须验证现有 SIPSorcery 的候选与插件配置传递。本段为早期设计，当前证据见[内网探测与聚合回归](../task/2026-12-15_VirtualDesktop连续回归与性能复核.md)。
