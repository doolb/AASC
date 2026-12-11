# 插件 WebRTC 内网 STUN 接入

- 目标：插件通过现有 WebSocket 权威配置提供内网 STUN 服务，传至 BrowserMedia 与 WPF 客户端。
- 设计：`../design/rtc-lan-stun.md`；伪代码：`../spec/rtc-lan-stun.md` 及客户端对应文档。
- 影响：RemoteGamepad 配置和媒体桥、BrowserMedia 启动、WPF 插件会话、单元与宿主验证。
- 自测：参数规范化、旧配置兼容、已认证设置/广播、无配置兼容、SIPSorcery STUN 互通、可用设备的局域网视频。
- 兼容：不调整原协议和已有媒体链；新参数只影响新会话。
- 性能：STUN 是少量连接建立探测；连接延迟和资源占用需实测。
- 风险：局域网可能选中 host 候选；测试不能代表跨 NAT；独立设备授权及公网安全待后续实施。
- 预计工时：约 2–4 小时，依赖编译及 Windows 实测环境。
- 当前结果：配置、持久化广播、单会话固定 UDP 端口、媒体传参和 WPF 接收已实现；HostTests 408 项、媒体构建、SIPSorcery STUN 互通及同机端口独占释放通过。Windows 两端媒体、端口冲突显示、性能和跨 NAT 尚未验收。
