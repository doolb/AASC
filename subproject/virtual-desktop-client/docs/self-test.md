# 自测

`npm run test:native` 覆盖跨块 box、SPS/PPS、关键帧、时间基、截断与非法大小；附加真实宿主 fMP4 路径验证不同网络块得到相同 Annex-B。2026-11-27 共 14 项通过。`npm test` 覆盖输入、释放、震动字段、WOL 与短读；仅 .NET 10 的 Linux 用 DOTNET_ROLL_FORWARD=Major，不作为 Core 6 真实厂商兼容结论。

Windows 自包含包可用 `Client.Wpf.exe --native-test <IP> <端口> <私有Token文件> <报告路径>` 回归，令牌不放命令行。验收需实际呈现至少 30 帧、显示尺寸匹配、正常退出码 0，并核查无 FFmpeg/Core/厂商 DLL 依赖及媒体子进程。101 已通过 1920×1080、30 帧、DXGI 输出和声音输出启动；不能把播放状态当作扬声器听感验证。同步/异步关闭均须正常释放，避免 Closing 重入。

统一界面还需认证、点击 Windows 原生播放器、等待实际 FPS、关闭播放器、确认父插件连接保留并可断开；101 UIAutomation 已通过。物理键鼠/手柄、硬件震动、不同 GPU、分辨率切换及长时延迟/负载另需实机测试。Android 原生解码流程未在本轮改动。


网页 WebRTC 迁移后，101 默认 Chromium 实际77帧1920×1080、非零Opus音频能量、截图、停止/重连通过；39→101跨机SRTP收到20帧，收到H264可实际解码。网页退出组件为0，原WPF64129e6ed362继续30帧/DXGI/退出0。本轮仅更新共享网页的普通浏览器分支，未重发Windows/Android原生包。测试命令和编码能力边界见 [Streamer自测](../../virtual-desktop-streamer/docs/self-test.md#webrtc-分流)。

网页低带宽回归（2026-11-27）：npm run build通过；本机仅装.NET10时用DOTNET_ROLL_FORWARD=Major npm test通过现有输入与统一协议测试。Streamer HostTests169、媒体30项；Windows真实300KB/s网络约束60秒出画/声音/零位移输入/截图/重连/时钟推进通过，WPF原包64129e6ed362仍30帧/DXGI/退出码0。Android原生未改，本轮不宣称新增APK实机覆盖。

## 原生控件与统一布局（2026-11-27）

`npm run test:ui` 首先用真实本地 WebSocket 验证共享 PluginSessionClient：认证不自动开启视频、短令牌、配置消息独立快照、截图分流、操作失败保留会话、监控 null、设备记录不含 Token、停止/心跳同步顺序及重复释放。随后真实 Chromium 检查 1440×900、1024×768、390×844、844×390：设备页、工具分类、横向/整页纵向溢出、令牌清空与不落 storage、快捷键/手柄、权威配置和输入释放；新增单帧先到、desktop.ready后到的时序检查。截图与报告仅在忽略的 artifacts/ui-review。

Linux /tmp 对当前用户有容量配额时，可将 TMPDIR 指向本地短路径；Chromium 的 Unix socket 要求路径长度受限，勿使用很深的临时目录。WPF/Android构建和实机回归结果见本次task与changelog；构建成功不能替代Android实机出画。

Windows `test:unified:client:windows` 现在主动启动指定包并通过 UIAutomation 操作原生密码框、认证、控制中心、性能、截图后启动视频、切换工具和停止；明确等待截图临时租约与停止回执，不以先收到图片当作媒体已空闲。`--native-test` 继续独立验证30帧/DXGI/声音启动与退出。原统一网页→独立窗口交接只属于旧发布包的历史验收路径。

## 2026-11-27 单入口与单文件回归

网页`npm run test:ui`：四视口无页面溢出、单入口会话、认证、截图租约、工具切换、中心坐标点击、黑边不按下、越界拖动释放通过。Windows test-unified-client-windows.ps1：单文件真实认证、监控、截图、视频/停止保留控制通过；--native-test：30帧1920×1080、DXGI、音频、退出0。test-webrtc-windows.cjs：真实H264/Opus非零能量、输入确认、截图和重连通过。Host169项通过。清理后再次原生播放通过。Android构建、v3签名校验通过，实体手机操作尚未验证。报告位于Streamer artifacts/singlefile-*.json与客户端artifacts/ui-review/，不纳入Git。
