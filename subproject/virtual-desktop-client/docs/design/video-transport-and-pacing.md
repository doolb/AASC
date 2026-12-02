# WPF 与网页视频传输及 Compute 周期卡顿

状态：已完成实现、101 实机媒体验收及 withplugin / 101 / 61 分发。

## 范围与需求

修复 WPF 自研 Compute 视频每隔数秒停顿；WPF 和网页提供自动、WebRTC、WebSocket＋fMP4 选择，并显示实际传输。性能只在 192.168.1.101 / RTX 2080 Ti 测试，完成后按用户要求让 101 睡眠。Android 和原厂发现生命周期不在本轮范围；61 原协议依赖/错误提示修复 b05a9fd4 已独立完成。

## 根因与设计

虚拟屏自动检查每 2000ms 调用 EnsureVirtualMonitor，内部为确认显示拓扑稳定等待 500ms。原 HostPluginMediaServices 在整个检查期间持有 gate，而 Compute DesktopLease.ReadFrame 也需要这把锁，因此周期阻塞。MonitorOperation 只在锁内校验服务状态和登记操作，在锁外调用显示服务，finally 归还计数。Dispose 拒绝新操作并释放锁等待已登记操作完成，随后清理租约；并发 Dispose 等待同一次关闭完成。

辅助改进：同步采集和音频等待使用专用线程；fMP4 仅复制一次最终负载，持续递增解码时间；WPF 有界队列不阻塞网络，积压时仅在可恢复 IDR 边界清理。线程和封装改进单独部署后仍有周期停顿，因此不将其描述为根因修复。

传输偏好是客户端本地设置，不改变宿主权威编码设置。选择后显式重开生效；auto 优先可用 RTC，显式不支持路径报错，不静默换路。原协议直连不使用插件传输设置。

WPF 的 RtcVideoReceiver 使用 SIPSorcery 接收 H264 与 Concentus 解码 Opus；SPS 提供可见尺寸，视频交给既有 Media Foundation / D3D11 播放器。认证 WebSocket 传递 offer/answer/ICE，停止屏障和实例检查阻止旧会话回调进入新播放器。网页使用现有 RTC 与 MSE 播放路径。

## 文件与验证

客户端：NativeVideoWindow.*、Sessions/RemoteSession.cs、Media/NativePlayback.cs；新增 VideoTransport、FrameTiming、VideoSampleQueue、H264Dimensions、RtcVideoReceiver；Client.Wpf.csproj、web/index.html 及相应测试脚本。

宿主：HostMediaHub.cs、DirectVideoBridge.cs、Fmp4Muxer.cs；VirtualMonitorChecks、DirectVideoChecks。未修改 native-session.cpp；已有 DXGI 缓存命中时使用零等待。

每路独立运行 120 秒，记录接收/实际呈现间隔、解码/队列耗时、GC、>100/250/500ms 次数。主对照保持 Compute 1280×720、同一客户端与插件，仅更换宿主锁。原 native 基线为 1920×1080，不能作为同尺寸编码性能比较。测试不录制视频；不同设备的时钟不得直接相减推算端到端延迟。

## 需求分析与边界

沿用 analyze-requirement-level 的 enterprise 分析：主 L6 能力接口、次 L5 生命周期，87/100；已拆为 L4 的传输选择、接收、诊断和宿主并发管理。用户已确认代码范围，新增宿主文件另获明确确认。

尚需扩展的边界：弱网/丢包下 RTCP PLI、更多 H264 profile 和浏览器/GPU、长时音画同步、外网 NAT；本轮 LAN/回环结果不代表所有场景。

实机结果：WPF 两路各120秒 >100ms实际呈现间隔均0；网页两路各120秒及切回通过，最长约84ms。界面回环关闭键鼠转发后三轮完整切换/重开通过；初轮 host_unavailable 来自原厂输入管道缺失，另列待查。报告 artifacts/pacing-20261202。
