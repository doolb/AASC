# 自测

`npm run test:native` 覆盖跨块 box、SPS/PPS、关键帧、时间基、截断与非法大小；附加真实宿主 fMP4 路径验证不同网络块得到相同 Annex-B。2026-11-27 共 14 项通过。`npm test` 覆盖输入、释放、震动字段、WOL 与短读；仅 .NET 10 的 Linux 用 DOTNET_ROLL_FORWARD=Major，不作为 Core 6 真实厂商兼容结论。

Windows 自包含包可用 `Client.Wpf.exe --native-test <IP> <端口> <私有Token文件> <报告路径>` 回归，令牌不放命令行。验收需实际呈现至少 30 帧、显示尺寸匹配、正常退出码 0，并核查无 FFmpeg/Core/厂商 DLL 依赖及媒体子进程。101 已通过 1920×1080、30 帧、DXGI 输出和声音输出启动；不能把播放状态当作扬声器听感验证。同步/异步关闭均须正常释放，避免 Closing 重入。

统一界面还需认证、点击 Windows 原生播放器、等待实际 FPS、关闭播放器、确认父插件连接保留并可断开；101 UIAutomation 已通过。物理键鼠/手柄、硬件震动、不同 GPU、分辨率切换及长时延迟/负载另需实机测试。Android 原生解码流程未在本轮改动。
