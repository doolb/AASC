# Linux X11 与 Windows 共用原协议宿主

## 目标和边界

里程碑 2 和 3 让同一套原协议会话驱动两个平台。桌面客户端继续使用现有发现、设置、媒体和输入契约。Linux 运行于用户明确选择且具备访问权限的 X11 会话。Windows 提供账号、设置和托盘界面，运行目录、插件、账号及日志与生产安装隔离。保留已恢复的 net471 宿主、原有桥接、核心抽取流程和独立服务端。

## 互操作依据

核对恢复源码 ConnectionManager、DesktopStreamer、StreamerManager，以及 Android DirectSession 和 WPF DirectRemoteSession 后，确定两端使用下表。里程碑 1 的随机端口测试验证了传输封装，未覆盖以下固定端口与启动过程。

| 端口 | 角色 | 启动与传输 |
|---|---|---|
| UDP 38850 | 原协议发现 | 授权平台账号、Computer、17 字节 ConnectionID 唤醒，断线后重新发布 |
| TCP 38810 | 控制 | 始终启用原版加密流，消息类型后跟大端 int32 数据长度 |
| TCP 38820 | 输入 | 先发送原版测速帧，再接收带帧号和追踪字段的 FrameData，读取其中的 ObfT_3DA1 |
| TCP 38830 | 视频 | 先发格式、实际视频尺寸和原屏幕坐标，再发含参数集的 H.264 关键帧及后续帧 |
| TCP 38840 | 音频 | 48 kHz 双声道有符号 16 位 PCM，采集播放端点，设备不可用时定时发静音 |

客户端请求 UseAnnexB 时按其约定发送起始码。另一路按 NAL 单元写大端长度。编码分辨率与原始桌面坐标分别传递。强制关键帧、切屏和质量更新须让解码器可从新参数集恢复，保持原有 TCP 会话。每次断线释放本会话持有的按键、鼠标和手柄，关闭采集并轮换发现凭据。

## 平台与插件

- 核心模板只依赖纯托管协议类型。两端共用 OriginalControlSessionHandler、设置同步和会话生命周期。Linux 与 Windows 共享 virtual-desktop-server 的 DesktopScreen、DesktopCapture、DesktopAudio、DesktopInput、GamepadDevice 及 DesktopClipboard。按系统选择 X11、XTEST、uinput、PulseAudio monitor 或 GDI、WASAPI、SendInput、ViGEm。
- FFmpeg 只使用本地可执行程序。自动选择以第一帧实际产生为准。优先复用既有编码参数、MP4 分片解析与硬件失败回退逻辑。音频验证区分端点采集、非零信号和降级静音。输入与剪贴板仅由已建立的授权会话驱动。
- Windows 壳引用 net10.0 的 Plugin.Host、PluginDashboard、RemoteGamepad、GpuEncoder。管理、媒体和原协议信令网关应由同一个宿主生命周期管理。验收需结合插件运行状态、进程和 HTTP 注册、真实客户端结果，不能仅凭端口打开判定成功。
- 插件不读取生产插件目录、配置、账号或密钥。复用既有配置校验和认证。Windows 运行路径使用独立目录，遇到活动会话或其他进程占用时拒绝接管。只在得到授权后正常退出空闲生产进程并在 finally 中恢复，核对运行路径、配置哈希和监听。

## 验收顺序

1. 保留原安装 Android 和 WPF，先验 Linux。用动态 X11 窗口、客户端截图、真实输入事件、播放端点采样、四通道对端和断线重连交叉核对。
2. Windows 交叉编译和单测后，在登录用户的交互桌面隔离运行，验证原协议与插件双路径和三插件。没有实际运行证据的项目保留待验。
3. 达到双方门槛后才清理客户端，清理后重复构建、安装和真实直连。保留 Relay、Plugin、端口转发与旧服务端的测试能力。

### Windows 硬件编码的采集降级

Windows 实机已有 gpu-encoder 原生库。其 DXGI 采集在屏幕仍可通过 GDI 读取时，可能长期没有首帧。显式请求 compute 时优先走插件桌面接口，若 1.5 秒无首帧，则由 GDI 读取实际桌面、通过带互斥键的 D3D11 BGRA 共享纹理交给同一 GPU 编码器。避免把软件编码标成 GPU。超时、显示器被移除或硬件拒绝时报告实际失败，不生成替代视频。

### Windows 二次实机的性能与生命周期

首轮直连和默认插件媒体正常。附加的 Compute 验收接收间隔中位数 264 ms，插件报告首帧编码约 16 ms。按采集、纹理上传、编码分别计时。在 DXGI 没有交付首帧时，复用顶向下的 DIB 缓冲，直接从屏幕复制一次，在本地内存等比例缩放。修复托盘恢复可能重复应用设置的问题，保留管理员已经停用的插件，首次初始化仍开启三插件。以备用端口实测后再判定效果，禁止旧报告覆盖新数据。

### 实机显示状态与真实帧率

Windows 测试机显示器省电时，BitBlt 单次采集稳定耗时约 250ms，复用 DC 和更改分层窗标志没有改善。默认 FFmpeg 输出节奏会用重复帧补齐不足的采集率。统一宿主使用采集时间戳透传模式。隔离验收只在本次交互桌面进程中唤醒显示，呈现不含账号的动态时钟，退出即释放本进程显示请求。正式使用的保活设置默认关闭。只唤醒显示器，不处理系统锁屏或改变系统设置。保留旧版服务端默认行为。

### Windows 显示保活与验收下限

测试机长期无物理输入时，一次唤醒仅短时加速 GDI。启用“保持显示”或隔离验收时，在持有显示器执行请求的 WPF 线程上每 700 ms 刷新一次显示空闲计时，停止时释放。沿用仅指向本窗口的一次唤醒，不广播、不模拟输入、不写电源配置。对照 480 帧实测以图像内容变化和采集用时共同判断。脚本额外报告按测试总秒数计算的收帧速率，低于每秒 10 帧作为本轮回归失败，保留等待启动和取样的时间，不把 3 fps 的退化误报为正常。

### 输入目录与交付边界

统一宿主在恢复工程与抽取模板之上构建。已有目录名包含本机账号，脚本改用显式依赖路径或自动选择唯一同版本目录，历史文档中的账号用占位符。保留既有补丁优先级和命令行入口。测试、抽取、隔离启动都不把个人路径、APK、日志、原厂文件写入版本库。

### 隔离的 X11 兼容性测试

除真实 HDMI1 串流外，使用只接受私有 Unix 套接字的 Xvnc 建立两块 RandR 显示区域。只在此进程的显示中允许剪贴板控制，独立的 Pulse 地址不接入真实音源，检查静音仍有固定采样长度。真实厂商客户端发起两次发现、测速、四通道握手，在同一组连接中检查切屏、重新协商格式、关键帧及剪贴板往返。原有 --live 模式不打开剪贴板。

### 双核 Linux 音频节拍

实机用 ss -tin 对照四元组和字节计数，60 / 30 帧切换时观察到音频已确认且未积压，但约 300 ms 没有新数据发送。原版控制连接有同步读写，FFmpeg 退出和重新拉起会与管道读、音频定时和网络回调竞争线程池。Linux 可执行入口在较小的线程池上为这些独立任务预留调度空间，已有更大值时不降级，不改终端的 JIT 或系统配置。以切换前后的发送间隔、音频播放头、真实欠载与四条连接是否保持不变为依据。

## 交付结果

- LinuxUnifiedHost 与 WindowsUnifiedHost 共用 UnifiedDesktopService、OriginalControlSessionHandler、OriginalWire 以及核心库的发现与四通道。账号从本次会话输入或本机单独配置，发现凭据在重新监听前轮换。
- Linux 已用未修改的 Android 和修复加密对象寿命的 WPF 完成真实直连。Windows 已在交互桌面验证标准端口和三插件，保留 net471 恢复路径。详细范围和数据见[实机验收](../self-test.md)。
- [客户端统一入口](../../../virtual-desktop-client/docs/design/unified-protocol.md) 已移除旧桌面通道。平台复用保留 vd-server 的服务端实现和独立回归测试。

## Linux X11 统一宿主接入融合和办公

WPF 能从自己的任务栏选择 Linux X11 上已经打开的窗口。原协议沿用原来的整屏视频，插件办公沿用桌面差分，支持三种画质。用户选择监听地址后才开启插件，未开启时保持原来的原协议监听。绑定当前 DISPLAY，排除 Wayland 原生窗口、面板、桌面、其他工作区和不在当前采集范围的窗口。X11 窗口管理器需支持 EWMH。窗口不可最大化时如实报告前台结果。

XCB 监听窗口销毁事件并在激活前重核身份，失效 XID 和过期标识不可重用。X11 办公采集与插件输入检查当前显示、关联的登录会话和屏保状态。无法确认桌面可用时拒绝新操作，并释放旧输入。显示范围变化时重建办公差分基线。详见[私有桌面实测](../self-test.md#fusion-20261229)与[启动说明](../usage/linux-fusion.md)。

[实现伪代码](../spec/unified-host.md) · [执行任务](../task/20261229_1650_办公与X11窗口融合.md)

Linux x64 发布包独立于原版 Windows 安装和 WPF 更新。包内提供基于 .NET 10 运行时的 LinuxUnifiedHost、配套 BrowserMedia 和 OfficeTransport，使用单独的私有插件目录。首次启动不会配置公网身份或主动开放插件。由使用者选择回环或受信的本机局域网地址。

## Linux 统一宿主全量对齐（2026-12-31）

将底层平台实现（原位于 `virtual-desktop-server` 的 15 个 `Platform/` 源文件）迁入 `tools/UnifiedHost.Platform/Platform/`，由 `LinuxUnifiedHost` 作为 Linux 唯一主力宿主，同时承载原协议（UDP 38850 / TCP 38810–38840）、内嵌 `RemoteGamepadPlugin`（TCP 38960）及配套 `BrowserMedia` 公网网关：

1. **RemoteApp 单窗口融合**：`LinuxUnifiedHost` 的 `XcbDesktop` 接入 `ISingleAppWindows` 与 `IMoveAwareAppWindows`，支持 `windowSingle`、`windowMove`、`hostName`、稳定任务栏顺序（`/proc/<pid>/stat`）、`active` 前台标记、匿名进程分组 `group`、`noMaximize` 激活、远程 `window.resize`、办公聚焦裁剪及实时几何/标题/拖动/光标事件推送。
2. **X11 虚拟分辨率匹配（`display.resolution.*`）**：`RemoteGamepadPlugin` 支持注入平台 `IDisplayResolutionBackend`，Linux 下注入 `X11DisplayResolutionBackend`（策略 A：原生精确模式 → XRandR 动态 CVT 临时模式 → 最接近模式，断线自动恢复）。
3. **自动发现 `:0`/`:1` 与客户端动态切换 `DISPLAY`**：启动时经 `X11Connection.EnsureActiveDisplay` 自动发现当前用户有权访问的全部本机 X11 会话（支持 SDDM `/tmp/xauth_*` 与 `~/.Xauthority`，隔离测试下严格限定在隔离 Xvnc）；`session.ready` 与 `desktop.displays` 下发 `x11Display`/`x11Displays`，客户端可通过 `config.set`（`scope: "desktop.x11Display"`）动态切换会话，同步更新原协议与插件采集/窗口/分辨率后端。
4. **一键公网入网（`--join`）**：支持 `npm run start:linux -- --join [--relay ...] [--pin ca] [--name ...]`，在私有插件目录自动准备 `plugin-token.txt`、自动定位同目录 `BrowserMedia` 并通过 `BrowserMedia --join` 完成公网扫码入网。
5. **归并清理**：确认全局无其他引用后，移除已完全被替代的 `subproject/virtual-desktop-server`。

## 远程 Wintab 数位板支持（已实现）

- **Linux 统一宿主（`LinuxUnifiedHost`）**：经 `UnifiedHost.Platform/Platform/LinuxPenDevice.cs` 按需在 `/dev/uinput` 创建虚拟数位板 `AASC Virtual Wintab Pen`（`INPUT_PROP_DIRECT` + `UI_ABS_SETUP`），按当前采集显示器与 X11 根屏幕尺寸精确映射绝对坐标，支持 8192 级压感、双轴倾角、悬停距离、双侧键与笔尖/橡皮擦严格互斥切换，供 Linux 原生绘图软件与 Wine `wintab32.dll` 使用。
- **Windows 统一宿主（`WindowsUnifiedHost`）**：通过 `IHostPenBackend` 接入共享 `WindowsPenOutput`，与原版插件宿主共用会话级共享内存 ABI 与原生虚拟 `wintab32.dll`（x64/x86）。详见 [wintab-pen.md](../../../virtual-desktop-streamer/docs/design/wintab-pen.md)。
