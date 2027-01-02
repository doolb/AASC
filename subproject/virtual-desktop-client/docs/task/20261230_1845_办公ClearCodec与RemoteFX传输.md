# 办公 ClearCodec + RemoteFX 传输 · WPF 与 Android 客户端

- **任务描述**：WPF 与 Android 客户端接入 `vdf1.clear-rfx.4` 能力协商与纯 C# `ClearCodec + RemoteFX` 解码，共享 `OfficeClearCodec.cs`、`OfficeRemoteFx.cs` 与 `OfficeCanvas.cs`，沿用既有带宽确认窗口与界面交互。
- **Design 需求**：见 [设计](../design/office-clear-rfx.md)。
- **Spec 设计**：见 [伪代码](../spec/office-clear-rfx.md)。
- **受影响模块与文件**：
  - 共享与画布：`src/Shared/OfficeWire.cs`、`OfficeClearCodec.cs`、`OfficeRemoteFx.cs`、`src/Client.Wpf/Media/OfficeCanvas.cs`
  - WPF：`src/Client.Wpf/Client.Wpf.csproj`、`Sessions/RemoteSession.cs`、`NativeVideoWindow.Ui.cs`、`NativeVideoWindow.VideoOptions.cs`、`Media/OfficePlayback.cs`
  - Android：`android/Client.Android.csproj`、`android/OfficePlayback.cs`、`android/UnifiedActivity.Office.cs`
  - 冒烟测试：`tests/WindowFusionSmoke/Office.cs`、`tests/WindowFusionSmoke/PublicCard.cs`
- **自测与兼容性**：通过共享 `OfficeCanvas` 单元测试、WPF 与 Android 工程构建检查，确认协商回退 `officeYuv` / 旧版 `VDF1` 行为不变。
- **风险与工时**：同宿主任务单；预计 2 至 3 小时。

## 2026-12-30 执行结果

已完成 WPF（`OfficeCanvas.cs`、`OfficePlayback.cs`、`RemoteSession.cs`、`NativeVideoWindow.*`）、Android（`Client.Android.csproj`、`android/OfficePlayback.cs`、`android/UnifiedActivity.Office.cs`）及 `WindowFusionSmoke` 的协商、解码与界面格式显示接入。`Client.Wpf` 与 `WindowFusionSmoke` 均 0 Warning / 0 Error 构建通过，`HostTests` 共享画布测试 1,184 项全通过。待在具备 Android workload 的构建机出包并做双端真机联验。
