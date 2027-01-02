# 办公 ClearCodec + RemoteFX 传输 · WPF 与 Android 客户端

## 使用场景

WPF 与 Android 客户端在本地插件与公网办公两条线路上，优先协商 `vdf1.clear-rfx.4`（参考 FreeRDP 的 `ClearCodec + RemoteFX` 纯 C# 混合解码），兼顾文字/表格锐利无损与图片/大面积滚动的高效压缩。未协商成功时自动回退至 `vdf1.copy-yuv.3` 或旧版 `VDF1`。

## 兼容与约束

- 客户端检查服务端 `session.ready` 的 `officeRfx` 能力；仅在声明支持时于 `office.start` 携带 `vdf1.clear-rfx.4`。
- WPF 与 Android 继续共享 `OfficeWire.cs`、`OfficeClearCodec.cs`、`OfficeRemoteFx.cs` 与 `OfficeCanvas.cs`。
- `OfficeCanvas` 在 `ClearRfx` 流中维护每流独立的 `ClearCodecState` 缓存（1024 槽、≤ 4 MiB），并在 `Reset`（首帧、尺寸变更、`office.sync` 后重建）时同步清空，避免状态错乱。
- 严格校验块格式与协商模式一致：`ClearRfx` 流只接受 `Solid`、`Copy`、`ClearCodec`、`RemoteFx` 及无损档回退的 `Yuv444`；无损档收到任何预览或有损量化块立即报错断开。
- 界面实际接收格式标签在成功解码 `ClearCodec`/`RemoteFx` 流后显示 `Clear+RFX`（无损档显示 `Clear+RFX 无损`），兼容旧流继续显示 `4:2:0` / `4:2:2` / `4:4:4` 或兼容格式。
- 带宽节流、确认窗口（`office.ack`）、丢片重同步（`office.sync`）、任务栏融合、输入映射和音频路径保持不变。

## 交付验证

共享 `OfficeCanvas`、`Client.Wpf`（`net10.0-windows`）、`WindowFusionSmoke` 及 `Client.Android`（`build:android:gradle` 签名 APK）均已 0 错误构建通过；经 `HostTests` 1,184 项回归验证三档解码、缓存同步、旧协议回退与畸形包拒绝。待真机联调复核后发布。

[实现](../spec/office-clear-rfx.md) · [任务](../task/20261230_1845_办公ClearCodec与RemoteFX传输.md)
