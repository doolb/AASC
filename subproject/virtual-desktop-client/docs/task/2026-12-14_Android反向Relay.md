# Android 反向 Relay

P1.1 按 [设计](../design/original-tunnel-client.md) 和 [伪代码](../spec/original-tunnel-client.md) 实现 Android 无宿主 IP 的反向选择，统一 WPF 和 Android 的聚合参数校验。涉及 UnifiedActivity、MainActivity、NativeVideoWindow.Ui、共享设置、PerformanceMonitor 和测试工程。

- 自测覆盖无地址、非法目录或指纹、错误证书名称、端口边界、直接与反向隔离、取消和构建，既有隔离网关联调验证五通道及释放。
- 兼容旧直连、账号、原窗口、既有 PFX 和局域网聚合。实机另验表单、后台和播放。
- 性能检查反向不探测回环，证书最多 1 MiB，保持现有媒体链路。
- 风险为误用旧地址、凭据泄露、取消后仍连接、内层 TLS Android 兼容。预计 0.5 个工作日，实机窗口待定。

实机验收另调整 Client.Android.csproj、AndroidManifest.xml、UnifiedActivity 和 ClipboardImageProvider，独立配置 VdTestProfile。检查两个包及 provider 不冲突、各自数据隔离，禁止在设备忙碌时打断播放。

P3.1 补充 OriginalTunnelClient、DirectSession 和 DirectRemoteSession 的 ICE 选路标签。用 Relay 双 NAT 用例核对实际地址与显示类型，界面不展示地址。

P3.2 涉及两端反向表单、OriginalTunnelClient 和 RelayTurnClient，按显式勾选申请短期 TURN 候选。联调使用隔离环境的授权端点并分别阻断直达和 UDP，保留旧模式与直接候选。预计增加一个工作日。

验收构建同时测试独立 Android 9 x64 模拟器。空闲实机仅安装独立 arm64 测试版本。媒体探针关闭剪贴板自动同步并记录提交计数，不读取桌面内容。检查原应用包名及 provider 独立，确认断开和重连。
