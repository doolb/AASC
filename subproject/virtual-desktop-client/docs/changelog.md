# 变更记录

### 原协议/端口转发/手机 ADB 双栈 QUIC 隧道（方案 A）与双向 TCP/UDP 反向端口转发

- ✅ [2027-01-02] 为原协议、仅端口转发与手机 ADB 公网转发接入 `OfficeTransport`（Go `pion/ice/v4` IPv4+IPv6 双栈全网卡 + QUIC TLS 1.3）通用隧道模式，彻底解决运营商 IPv4 对称 NAT 下纯 UDP 无法直达而公网办公可直达的问题；同步新增 TCP + UDP 反向端口转发（本地 → 远端监听），支持 Windows 与 Linux 宿主。
  - 统一通道与双栈 QUIC 隧道：新增 `src/Shared/ITunnelChannel.cs`（`SipsorceryTunnelChannel` + `QuicTunnelChannel` + `QuicTunnelMux`），扩展 `OfficePeer.cs`（通道 `30..37`、`StartTunnelGatherAsync`、`CompleteTunnelAsync`）、`OriginalTunnelClient.cs`（`gateway.ready.quicTunnel` 协商，自动兼容回退 `SIPSorcery`）与 `AdbRelayForwarder.cs`（手机端亦支持双栈 QUIC）；`NativeGatewaySession.cs` 的 `/native` 保持现有路径不变。
  - 双向 TCP/UDP 端口转发：`PortForwardStore.cs` 为 `PortForwardRule` 新增 `Direction = "forward" | "reverse"`（兼容旧配置）；`PortForwardManager.cs` 新增反向 TCP（`10..19`）与反向 UDP（`10..12`）监听申请、本地回连、60s 空闲清理与旧宿主超时提示；WPF（`NativeVideoWindow.xaml`、`NativeVideoWindow.PortForward.cs`）与 Android（`PortForwardPage.cs`）规则编辑器新增转发方向选择与联动校验。
  - 验证与发布：Go `OfficeTransport`（含 `TestRealTunnelPeer`）、`NativeDesktopSmoke` **21/21 零警告**、`BrowserMediaSmoke` **64/64**（含实机 IPv6 QUIC 正/反向 TCP & UDP 往返、端口冲突与释放）及 `HostTests` **1256/1256** 全通过；Windows x64 `00cd6b67ed3f`（序号 `1798882372209`，593 文件，ZIP `95,847,932 B`，SHA-256 `83951f6d2f4277c81eebed56af101dc1693b2dac66e300d40955192040cc2923`）与 Android arm64 `0.13.7 (21)`（含新版 `libaasc_office.so`，APK `39,161,825 B`，SHA-256 `245b9f167367ec820a9fb6c3f8cebe5c4b65375cd01f4de9b84b60a7a359a4ee`）已同步 `/mnt/data/`、局域网、备份目录（快照 `native-20270102-00cd6b67ed3f-v21`）与外网，HTTP/HTTPS 双端验签与摘要全通过；Note 8 保留数据覆盖升级至 `0.13.7 (21)` 且机内 `base.apk` 摘要一致。[伪代码](spec/original-tunnel-client.md) · [自测](self-test.md#quic-tunnel-reverse-pf-20270102) · [任务记录](task/20270102_1740_双栈QUIC通用隧道与TCP_UDP反向端口转发.md)

### Android 轻量 ADB 公网 UDP 转发（方案 B）与移除 Android 宿主

- ✅ [2027-01-02] 移除 Android 端重型 VD 插件宿主与原协议宿主，落地轻量「本机 ADB (`127.0.0.1:5555`) ↔ 公网中继 WebRTC UDP 隧道」转发器（方案 B），并将 Android 手机新建线路精简为「TCP 直连（ADB）」与「公网 UDP 转发」。
  - 移除重型宿主：删除 `android/Host/`（6 个文件）、`android/Resources/xml/vd_host_accessibility.xml` 与 `tests/NativeDesktopSmoke/AndroidHostChecks.cs`；移除 `android/Client.Android.csproj` 对 `VirtualDesktop.Protocol.Core` 的引用并递增至 `0.13.6 (20)`；`src/Shared/AndroidHostProtocol.cs` 精简为仅保留跨端 `VideoRotation`（0°/90°/180°/270° 旋转与逆变换）；清理 `NativeVideoWindow.{xaml,xaml.cs,Ui.cs,Input.cs}`、`RemoteSession.cs`、`UnifiedActivity.cs`、`MobileLanService.cs` 中的旧宿主导航栏与二进制帧钩子。
  - 轻量公网 UDP 转发器：新增 `src/Shared/Native/AdbRelayForwarder.cs`（`AdbRelayGrantVerifier` RSA-SHA256 票据校验、`AdbRelayTcpBridge` 严格 `127.0.0.1:<allowedAdbPort>` 白名单 5B 协议桥接、`AdbRelayHost` mTLS Relay `/rendezvous/host` + `/rendezvous/data` + `SIPSorcery` WebRTC ICE/UDP/DTLS + TURN 回退 + `Discovery [2]`、`AdbRelayClientBridge` 复用 `ForwardOnlyConnection` 与 `WaitRuleRunningAsync` 消除端口竞态）；`AdbScreenStream.cs` 新增 `allowLoopback` 参数，`AdbScreenSession.cs` 与 `NativeGatewaySession.cs` 接管隧道生命周期与路径/RTT 展示。
  - 线路与 Android 服务：`NativeProfile.cs` 新增 `NativeRoute.AdbRelay = 7`、新建手机连接仅保留 `[Adb, AdbRelay]`（旧收藏兼容保留）并为 `AdbRelay` 默认启用控制模式；新增 `android/PhoneAdbRelayService.cs`（`specialUse` 前台服务）与 `android/PhoneAdbRelayActivity.cs`（利用已绑 controller 证书一键自动签发并持久化独立 `phone-host-identity` `role=host`，零 Relay 服务端改动）；更新 `MobileShareActivity.cs`、`NativeVideoWindow.Native.cs`、`NativeDesktopActivity.cs` 与 `NativeDesktopActivity.Profiles.cs`。
  - 验证与发布：新增 `tests/NativeDesktopSmoke/AdbRelayChecks.cs`（真实 `SIPSorcery` WebRTC ICE/UDP/DTLS 端到端回环与越权端口拦截），`npm run test:native-desktop -- --unit` **21/21 通过**；Windows x64 `658915848156`（序号 `1798880219140`，593 文件、592 增量对象，ZIP `95,946,515 B`，SHA-256 `8c0934e4bfd743ff56769b6b10e211f9d7c1661d7f98227428a21fad0eed0356`）与 Android arm64 `0.13.6 (20)`（APK `39,141,345 B`，较 v19 瘦身约 1.2 MB，SHA-256 `3833041253150af1a9a4ca2acef59134569db6165b6e68722f35702946052ce4`）已同步 `/mnt/data/`、局域网、备份目录（快照 `native-20270102-658915848156-v20`）与外网，HTTP/HTTPS 双端验签与摘要全通过，Note 8 保留数据覆盖升级至 `0.13.6 (20)` 且机内 `base.apk` 摘要一致。[设计](design/adb-relay.md) · [伪代码](spec/adb-relay.md) · [自测](self-test.md#adb-relay-20270102) · [任务记录](task/20270102_1635_Android轻量ADB公网UDP转发与Streamer8412安装器修复.md)

### 传统 ADB 直连自动点亮、默认控制模式与拓扑容错

- ✅ [2027-01-02] 传统 ADB 直连新增息屏自动点亮、默认选中控制模式，并修复无关屏幕状态变化导致工作台秒退的问题。
  - 自动点亮与保持亮屏：`tools/PhoneGateway/com/aasc/vd/local/{Agent.java,MediaLane.java}` 在传统 ADB 直连模式（`Agent.direct`）下，枚举屏幕前若检测到手机内屏处于 `state OFF`（如 DeX 息屏省电），自动执行 `input keyevent 224`（`KEYCODE_WAKEUP`）并短暂等待就绪；启用控制时 `scrcpy-server` 改用 `power_on=true`，重编内置 `vd-adb-screen.jar`。
  - 默认控制模式：`src/Shared/Native/NativeProfile.cs` 新增 `NativeChoices.DefaultMode` / `DefaultModeIndex`，ADB 直连按优先级自动选中控制模式（`sdk` → `dex-keys` → `dex` → `uhid-dex` → `uhid-keyboard` → `uhid`，不可用回退 `view`），WPF（`NativeVideoWindow.Native.cs`）与 Android（`NativeDesktopActivity.Profiles.cs`）共用生效；手机自带网关维持默认仅观看。
  - 拓扑容错与缓存清理：`src/Shared/Native/NativeSession.cs` 在二次 `InspectAsync` 遇到 `Revision` 变化时，若用户选中的屏幕与模式在最新快照中仍可用则沿用新 `Revision` 继续连接；`NativeVideoWindow.NativeViewer.cs` 因屏幕不可用退回时自动清理过期缓存并同步 `nativePrimary.RotationDegrees`。
  - 验证与发布：`npm run test:native-desktop -- --unit` **21/21 通过**（含 `NativeChoices.DefaultMode` 校验）；Windows x64 `b633b2b6f13b`（序号 `1798875189496`，593 文件、6 增量对象，ZIP `95,819,922 B`，SHA-256 `5db93bd853048414b5f1396fbedad7356a5f94e3ba7175c9c207b68ebd5a0301`）与 Android arm64 `0.13.5 (19)`（APK `40,337,456 B`，SHA-256 `4497cc5014e5b2078fad3261fb0ba8b4add096cd0620218956a138c1bac07416`）已同步 `/mnt/data/`、局域网、备份目录（快照 `native-20270102-b633b2b6f13b-v19`）与外网，HTTP/HTTPS 双端验签与摘要全通过，Note 8 保留数据升级至 `0.13.5 (19)` 且机内 `base.apk` 摘要一致。[伪代码](spec/adb-direct.md) · [自测](self-test.md#adb-wakeup-control-20270102)

### Android 双协议宿主（插件 + 原协议）与跨端画面旋转

- ✅ [2027-01-02] 新增 WPF / Android 控制端 `0° / 90° / 180° / 270°` 画面旋转与点击坐标逆变换、Android 原协议宿主（UDP `38850` 发现 + `38810–38840` 四通道），并修复 Android 插件宿主连接后无画面及点击偏移问题。
  - 画面旋转与坐标逆变换：`src/Shared/AndroidHostProtocol.cs` 新增 `VideoRotation` 公共工具；WPF（`VideoViewport.cs`、`NativePlayback.cs`、`D3D11VideoHost.cs`、`NativeVideoWindow.xaml/.Ui.cs/.Input.cs/.xaml.cs/.NativeViewer.cs`）通过硬件 `ID3D11VideoContext.VideoProcessorSetStreamRotation` 旋转插件/原协议/scrcpy 画面、通过 `LayoutTransform` 旋转 VNC/RDP 画面，并同步适配小窗比例与鼠标逆变换；Android 控制端（`AspectSurfaceView.cs`、`PluginVideoPlayback.cs`、`VideoPointerController.cs`、`UnifiedActivity.Video.cs`）通过 `MediaCodec` `KeyRotation` + 视口比例交换 + 触控逆变换支持四向旋转。
  - 无画面与点击偏移修复：`NativeVideoWindow.Ui.cs` / `NativeVideoWindow.xaml.cs` 在连到 `hostPlatform == "android"` 且无 WebRTC 时自动回退 WebSocket 视频流并自动起流（不改写 PC WebRTC 偏好）；`ProjectionHostBackend.cs` 增加 `KeyRepeatPreviousFrameAfter = 100ms` 确保静止屏幕立即出首帧；`AndroidHostActivity.cs` 启动宿主后自动清除 `FLAG_SECURE` 避免本页被录屏涂黑；`AndroidHostService.cs` 周期调用 `Display.GetRealSize` 自动跟随横竖屏旋转；`AndroidHostProtocol.cs` 修复 `DispatchPluginInput` 将 `0..1` 归一化坐标重复除以屏幕宽高导致的点击偏移。
  - Android 原协议宿主：`android/Client.Android.csproj` 引用纯托管 `VirtualDesktop.Protocol.Core`（不与客户端 `VendorLoader` 冲突），新增 `android/Host/AndroidOriginalHost.cs`（复用 `UnifiedProtocolHost` + `OriginalControlSessionHandler` 及 `ProjectionHostBackend` 多订阅者采集与 `RequestKeyFrame` 即时 IDR，空音频后端不抢占 Android 9 麦克风）；`AndroidHostService.cs` 与 `AndroidHostActivity.cs` 支持同时开启插件协议（`38960`）与原协议宿主（`38850` / `38810–38840` + 授权账号配置）。
  - 验证与发布：`npm run test:native-desktop -- --unit` **21/21 通过**（含 `VideoRotation` 四向逆变换与归一化坐标验证）；`Client.Wpf` Release（0W/0E）、`DesktopWindowSmoke` Release（0W/0E）、`Client.Android` Release `0.13.4 (18)`（0E）均编译通过。Windows x64 `a95f575e6072`（序号 `1798867891083`，593 文件、6 个增量对象，ZIP `95,819,318 B`，SHA-256 `cd177fb8857b2633b8d3fd0a47ff6da863078abb3968db0d3c4be3f44c98c262`）与 Android arm64 `0.13.4 (18)`（APK `40,333,360 B`，SHA-256 `1fce03427311817f4731ffecffabaa4c69671a2dcb037e2e83e2d1e11214e865`）已同步 `/mnt/data/`、局域网、备份目录（快照 `native-20270102-a95f575e6072-v18`）与外网，HTTP/HTTPS 双端验签与摘要全通过，Note 8 保留数据升级至 `0.13.4 (18)` 且机内 `base.apk` 摘要一致。[设计](design/android-host.md) · [伪代码](spec/android-host.md) · [自测](self-test.md#android-host-rotation-original-20270102)

### Android VD 插件宿主（Phase 1）

- ✅ [2027-01-02] 新增 Android 作为标准 VD 插件宿主（`AndroidHostService`），直接提供标准 VD 插件协议 v2（`ws://<ip>:38960/session`）与低延迟 Annex-B 二进制帧（`kind = 7`），WPF 与 Android 控制端可直接通过既有「插件连接」接入手机画面与操控，无需独立手机网关协议。
  - 共享协议：`src/Shared/AndroidHostProtocol.cs` 新增 `PluginSampleWire`（`kind = 7` + 13B 帧头 + Annex-B H.264）、`IAndroidHostBackend` 与 `AndroidHostServer`（RFC 6455 WebSocket、固定令牌 SHA-256 `FixedTimeEquals` 认证、独占会话、顶层 `session.ready` 能力与 `hostPlatform: "android"`、`session.ping/pong`、`video.start/stop`、`config.set desktop.monitor`、`input.send` / `input.androidNav` / `input.release` 与 `clipboard.text`）；`src/Shared/ClientUi.cs` 将 `input.androidNav` 纳入输入门控。
  - 控制端适配：`src/Client.Wpf/Sessions/RemoteSession.cs` 与 `android/UnifiedActivity.cs` 接入 `PluginSampleWire.Kind` 直接喂给 `NativePlayback.FeedSample` / `PluginVideoPlayback.FeedSample`（零 fMP4 封装延迟）；WPF（`NativeVideoWindow.xaml`、`NativeVideoWindow.Ui.cs`、`NativeVideoWindow.Input.cs`、`NativeVideoWindow.xaml.cs`）与 Android（`UnifiedActivity.cs`）在识别 `hostPlatform == "android"` 时自动展示「Android 导航键（返回 / 主页 / 最近任务）」快捷栏。
  - Android 宿主实现：新增 `android/Host/{AndroidHostAccessibilityService.cs,ProjectionHostBackend.cs,AndroidHostService.cs,AndroidHostActivity.cs}`、`android/Resources/xml/vd_host_accessibility.xml` 与 `android/Resources/values/strings.xml`；`android/PhoneGateway/MobileTokenStore.cs` 新增 `LoadDigest` 复用 Android Keystore 摘要存储；`android/MobileShareActivity.cs` 顶部新增「作为 VD 宿主（插件协议 · 推荐）」入口，`android/MobileLanService.cs` 增加互斥检查（保留旧手机网关过渡）。
  - 验证结果：新增 `tests/NativeDesktopSmoke/AndroidHostChecks.cs`，实测真实 `PluginSessionClient` ↔ `AndroidHostServer` 全链路（错误令牌拒绝、正确令牌握手、并发独占拒绝、Annex-B 视频帧 `kind = 7` 收发、键鼠/文本/导航键/剪贴板、多屏切换、`StopMediaAsync` 屏障），`npm run test:native-desktop -- --unit` **21/21 通过**；`Client.Wpf` Release（0W/0E）、`DesktopWindowSmoke` Release（0W/0E）、`Client.Android` Release（0E，已核验合并 Manifest 包含三项 Host 组件与 `@xml/vd_host_accessibility`）全部编译通过。
  - 打包发布与 Note 8 升级：Windows x64 `1532ea4926a1`（序号 `1798865681299`，593 文件，ZIP `95,818,820 B`，SHA-256 `fc392e1f39940f824f6f3ac739d01ccd9dfd657117a560c372e5ae7151f4ce57`）与 Android arm64 `0.13.3 (17)`（APK `39,141,424 B`，SHA-256 `0c208a07f2ba3deea421d42d4ee5c0e1a094370285043fbdd21799f6bdbafba3`）已同步至 `/mnt/data/`、局域网 `/mnt/AASC/build/virtual-desktop/`、备份目录（快照 `StreamerBackups/native-20270102-1532ea4926a1-v17`）及外网 `as@120.79.245.103:~/a/virtual-desktop/`；两套 WPF 解压运行时、`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端签名清单及文件校验全通过；Note 8 正式版原地覆盖由 `0.13.2 (16)` 升级至 `0.13.3 (17)`，`firstInstallTime=2026-11-25 22:59:29` 与机内 `base.apk` SHA-256 核验一致。[设计文档](design/android-host.md) · [伪代码](spec/android-host.md) · [任务记录](task/20270102_1235_Android作为VD插件宿主.md)

### VNC 轻量版（.NET 4.7 独立 EXE）

- ✅ [2027-01-02] 修复 `VncLite` 连接远程桌面时画面闪烁问题，发布 `0.1.1`（`serial=2027010202`）签名热更新。
  - 根因与修复：`src/VncLite/VncCanvas.cs` 开启 `ControlStyles.OptimizedDoubleBuffer`、拦截 `OnPaintBackground` 禁止全画布清底、改为仅绘制 `dst` 外侧四条黑边、1:1 使用 `SetDIBitsToDevice` / 缩放使用 `HALFTONE` + `SetBrushOrgEx` 并通过 `Interlocked` 合并高频重绘请求；`src/VncLite/Program.cs` 递增至 `0.1.1 / 2027010202`。
  - 验证与发布：Windows `.NET Framework 4.7` 实机 `--self-check` 通过；单 EXE `2,632,192 B`（SHA-256 `140053ab414a136bc59dc91982685d589f958ad22553437bafd5f7e2e5ead320`）已签发并同步至 `/mnt/data/VDVncLite-win-net47-0.1.1-140053ab41.exe`、局域网 `/mnt/AASC/build/virtual-desktop/virtual-desktop-vnc-lite-win.exe`、备份目录及外网 `http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/`（双端 RSA-3072 验签与 SHA-256 全通过），支持从 `0.1.0` 直接在线更新。

### 原生设备连接

- ✅ [2027-01-02] WPF 主客户端整合 VNC / RDP / Android 手机入口与工作台单窗口，补齐 VNC 跨窗口复制自动同步与敏感文本一次性确认，并新增 `.NET Framework 4.7.1` 独立单 EXE 轻量版 VNC（含签名自更新）。
  - 共用层与性能优化：`RfbClipboard.cs`、`NativeSession.cs` 新增 `SensitiveClipboardRequest` 状态机与 `ApproveSensitive` 一次性确认（取消后同内容不重复问、失焦/内容变化旧确认失效）；`RfbPixels.cs` Tight JPEG 改用行块拷贝；`RdpClient.cs` 读缓冲改用 `ArrayPool<byte>`；删除遗留 `Client.Wpf_d5ypusvs_wpftmp.csproj`。
  - WPF 工作台整合：`NativeVideoWindow.xaml`、`NativeVideoWindow.Devices.cs`、`NativeVideoWindow.Navigation.cs`、`NativeVideoWindow.Ui.cs`、`NativeVideoWindow.Input.cs`、`NativeVideoWindow.xaml.cs`、新增 `NativeVideoWindow.Native.cs`、`NativeVideoWindow.NativeViewer.cs`、`NativeSensitiveWindow.xaml(.cs)`，移除独立 `NativeConnectWindow` 与 `NativeViewerWindow`。设备卡片新增 `VNC / RDP ▾` 下拉并将原生收藏合入「我的设备」列表；右侧「手动连接 → 连接方式」扩展 VNC / RDP / Android 手机；所有原生画面统一接入工作台单活动会话并修复切回窗口自动同步剪贴板。Android `NativeDesktopActivity.Controls.cs` 与 `Viewer.cs` 同步接入跨窗口剪贴板同步与敏感文本确认弹窗。
  - `.NET 4.7` 独立 VNC 轻量版：新增 `src/VncLite/`（`VncLite.csproj`、`Program.cs`、`LiteZlib.cs`、`LiteRfb.cs`、`LiteProfiles.cs`、`LiteUpdater.cs`、`VncCanvas.cs`、`MainForm.cs`、`SelfCheck.cs`）、`scripts/build-vnc-lite.cjs`，扩展 `scripts/sign-update.cjs` 支持 `vnc-lite` 平台。单文件内嵌 GZip 压缩 `BouncyCastle.Cryptography.dll`（总大小 `2,631,168 B`），支持 `X509Vnc`/`TLSVnc`/`VncAuth`、GDI 32-bit DIB、中文 IME、UTF-8 跨窗口剪贴板与敏感文本确认、凭据管理器记住密码及 RSA-3072 单文件原地更新。
  - 验证结果：共用层 20 组单测通过（含 5 项敏感文本确认场景）；`Client.Wpf`、`DesktopWindowSmoke`、`VncLite` 均 0 Warning / 0 Error 编译通过；WPF 隔离 Wine 工作台 `vnc` / `rdp` / `phone` 全部通过；`virtual-desktop-vnc-lite-win.exe`（SHA-256 `c47dc54b90174fb016681fb2e320a2d2aa4f2a91f08e8923be2c5fb9b78ed9f8`）在 Windows `.NET 4.7` 实机通过 `--self-check` 与真实 `vnc-lite-update.json` RSA-3072 验签。
  - 三通道发布与升级：Windows x64 `bce58d1db774`（序号 `1798863376042`，593 文件、6 个增量对象，ZIP `95,804,407 B`，SHA-256 `44a40ce3bf18ae2cb5605b82e46f78b45b2b1347d5beba155caee9cf13740cd7`）、Android arm64 `0.13.2 (16)`（APK `39,112,673 B`，SHA-256 `585c9c6276bc0f32d965b348c31e41f072d8a4b27e5f97b4889b0d663b5b8f45`）、VNC 轻量版 `0.1.0`（序号 `2027010201`，单 EXE `2,631,168 B`，SHA-256 `c47dc54b90174fb016681fb2e320a2d2aa4f2a91f08e8923be2c5fb9b78ed9f8`）已同步至 `/mnt/data/`、局域网 `/mnt/AASC/build/virtual-desktop/`、备份目录（快照 `StreamerBackups/native-20270102-bce58d1db774-v16` 与 `VncLite/updates/`）及外网 `as@120.79.245.103:~/a/virtual-desktop/`，外网 18 路径 SHA-256 与 HTTP/HTTPS 验签及下载校验全通过，Note 8 正式版原地覆盖至 `0.13.2 (16)` 且保留全部用户数据。[任务记录](task/20270102_1150_工作台整合与VNC轻量版.md) · [轻量版设计](design/vnc-lite.md) · [自测记录](self-test.md#native-workbench-vnclite-20270102)

- ✅ [2027-01-02] 精简 WPF 与 Android 的连接线路。VNC、RDP 保留 TCP 直连和公网反向网关，手机另有手机自带网关。手机 TCP 直连支持直接输入 ADB 地址（默认 5555，被控手机无需打开 VD），连接令牌只用于手机共享（默认 38443）。旧记录保留原线路，不自动迁移。
  - `NativeProfile.cs` 维护可选线路、名称及对应编号。`NativeConnectWindow.xaml` 和代码后置、`NativeDesktopActivity.cs` 调整选择和回读。`MobileLanActivity.cs` 及其网关分部更新引导。`Client.Android.csproj` 版本为 0.13.1（15）。
  - `DesktopSecurityChecks.cs`、`DesktopWindowSmoke/Native.cs` 和 `NativeDesktopActivity.Validation.cs` 增加线路与表单测试。共用层 20 组测试、隔离反向网关往返、WPF 隔离窗口 VNC/RDP/手机自带网关验收、`test:native-runtime`（7 项）与 `test:update` 均通过；Note 8 专用页完成 `mobile`（含线路表单与密钥库）验证并卸载测试包（同机 `vnc`/`rdp` 因并发 `games-daily` 占用主屏焦点未复测，查看器代码较 v14 无变更）。
  - 发布 Windows x64 `c1f87a5427fd`（序号 `1798859550950`，593 项文件、5 个增量对象，ZIP 95,802,258 B，SHA-256 `c35b90ac8944bb8511800f482da3e35dbab9e72bf726c0f1e5cecc4bdc3c79ec`）与 Android arm64 `0.13.1 (15)`（APK 39,108,577 B，SHA-256 `75983665cd8b18e06d3cdbfc9a39745d2344233f035a9775ab25b2452f7456d2`，v3 证书 `c83a55a6...`）至局域网 `/mnt/AASC/build/virtual-desktop/`、备份目录（快照 `StreamerBackups/native-20270102-c1f87a5427fd-v15`）及外网 `as@120.79.245.103:~/a/virtual-desktop/`，HTTP/HTTPS 签名与摘要校验通过，Note 8 正式版由 v14 原地覆盖至 v15 且保留全部用户数据。[任务与验收](task/20270102_1106_精简原生连接线路.md) · [自测记录](self-test.md#native-routes-20270102)

### 2027-01-02 · VNC 敏感文本提示需求

记录双向复制遇到敏感文本时由用户确认的方案，覆盖自动同步和手动操作。当前发布版仍执行原有过滤。

### 2027-01-02 · VNC 跨窗口复制排查

确认 Windows 版本 `565709c9cc66` 的查看窗口激活时会跳过失焦期间的新复制。Android 的前台回调也未覆盖此场景。已记录[复现条件与测试缺口](task/20270102_1057_VNC跨窗口复制.md)，此次排查未改变已发布程序。

### 2027-01-02 · VNC 和 RDP 记住密码、手机共享与 ADB 直连

- ✅ [2027-01-02] Windows 和 Android 的原生连接页新增默认关闭的「记住密码」。`DesktopPasswordStore` 在 Windows 使用当前用户的凭据管理器，在 Android 使用 Keystore 和应用私有密文。只在首帧后按设备、地址、账号和安全设置保存。只收藏不保存新密码。切换目标不借用原密码，取消勾选、删除或淘汰记录时清除对应凭据。手机共享令牌继续每次输入。[使用说明](usage.md#连接-vncrdp-和-android-手机)
- ✅ [2027-01-02] VNC 新连接优先协商 X509Vnc，保留明示的旧配置。自动识别仅在可信私网或回环选择 TLSVnc，传统 VncAuth 仅限已确认回环。证书错误终止连接。前台默认双向同步新文本，手动命令并入剪贴板菜单。修正两端中文输入法提交、组合状态和补充平面字符处理。
- ✅ [2027-01-02] RDP 名称不符或信任链无法确认时，连接页展示目标、签发者、有效期和 SHA-256。两端支持仅本次、记住此指纹或取消。未生效、过期和已保存指纹冲突的证书继续拒绝。[桌面协议设计](design/native-vnc-rdp.md)
- ✅ [2027-01-02] 手机主动共享和手机自带网关取消等待、观看总时限。断开后回到令牌登录，锁屏、撤权或机主停止仍结束共享。手机查屏及切屏短时保留同一查看端。随包提供支持重复观看的 USB 启动器 `virtual-desktop-phone-shell-4.1.zip`。[手机共享](design/mobile-lan.md)
- ✅ [2027-01-02] 两端增加[传统 ADB 直连](design/adb-direct.md)，手填可信私网 IPv4 和调试端口，默认 5555。被控方无需运行 VD。接收端使用单独调试身份和临时组件，保持屏幕选择、DeX 键鼠及只读预览。直接连接默认观看，控制前先读取屏幕和可用模式。
- ✅ [2027-01-02] Windows x64 `565709c9cc66`（序号 `1798818712639`，593 项文件、592 个独立更新对象）与 Android arm64 `0.13 (14)` 发布至外网和备份更新目录。保留旧版回滚副本。发布批次沿用构建日命名 `StreamerBackups/native-20270101-565709c9cc66-v14`，含两端安装包、USB 启动器、更新清单、连接说明、两页图示及校验表。Android Release 沿用现有本地 Android Debug 证书，Note 8 由 v13 保留数据原地升级。
- [验证记录及已知限制](self-test.md#native-release-20270102)。两端功能、真机专用页、WPF 隔离窗口及更新器回归通过。原生 Windows GPU、机主本人首次确认接收端 ADB 调试密钥待实机验证。旧统一入口检查仍命中办公切换显示消息。

### 2027-01-01 · 手机局域网固定令牌

- `MobileLanActivity`、`MobileTokenStore` 和 `MobileLanService` 使用机主自设的固定令牌。手机只保存经 Android Keystore 保护的摘要，明文不会写入应用配置、通知或验收日志。可更换和清除。未设置令牌时禁止发起共享。
- `MobileLogin`、`MobilePeerCheck` 和 `MobileLanTransport` 将手工指纹改成每轮自动认证。沿用插件的 UTF-8 令牌语义和协议 2 登录消息。认证和媒体在双向 TLS 内完成，首次使用现有 Bouncy Castle 库校验本轮双方身份，拒绝未认证、旧线路或不同设备接管。用户授权的屏幕、输入、音频及系统调试仍各自生效。
- `NativeConnectWindow` 和 `NativeDesktopActivity` 默认选择手机自带网关。连接时自动读取唯一目标和屏幕，默认仅观看，可先读取屏幕选择 DeX、控制或双路预览。可先收藏手机地址，重新连接要求输入令牌。旧手机指纹版须两端一起更新，独立 Linux 网关与原有桌面插件沿用原有认证。
- `DesktopMobileTls` 为 WPF 手机连接页提供临时身份和双向 TLS，不向手机出示长期设备证书。修复停止输入可能截断回执的问题，连续五轮双屏切换通过。WPF 在 Wine 中使用旧令牌和正确令牌连接 Note 8 专用页，按预期拒绝和放行。收到的测试帧经 FFmpeg 校验颜色与尺寸通过，详见[自测](self-test.md)及[执行记录](task/20270101_2114_手机令牌连接.md)。
- 发布目录 `73be0023bd2a`（Windows x64）通过 592 项文件校验。Android arm64 Release 0.12.1（13）通过 v3 签名和包内容核对。按机主要求将 Note 8 同签名保留数据覆盖升级，回读版本与安装包摘要一致，未代设令牌或启动共享。
- 独立 `NativeRenderSmoke` 已跟进 WPF 当前接口和依赖，新增 384×216 测试。Wine 的 Direct3D 11 视频处理枚举接口在发布组件和独立检查中均返回 `E_NOTIMPL`，未将外部解码成功记作 WPF 显卡呈现成功。

### 2027-01-01 · 手机自己运行 scrcpy 网关

- ✅ [2027-01-01] `android/MobileLanActivity.Gateway.cs`、`MobileLanService.cs`、`PhoneGateway/` 与 `tools/PhoneGateway` 让发送手机用已开启的本机 TCP ADB 启动原版 scrcpy 4.1。每次由机主选择允许的屏幕和查看者，默认仅看内屏。显示应用独立的调试公钥指纹，提醒检查 DeX 上的授权弹窗。保留系统录屏和单次 Shell 两条只读线路。
- ✅ [2027-01-01] `src/Shared/Native`、WPF 和 Android 的设备页区分只读共享与手机网关，复用经授权的双屏传输和键鼠控制。切屏后仅同一证书可在短时限内重新选择。`scripts/build-phone-gateway.py` 固定并校验原版组件、ADB 库和许可证，构建不需要手机在线。
- ✅ [2027-01-01] `GatewayChecks.cs`、`test-native-phone-lan.sh`、`test-native-android.py` 和真机专用页验证私网档案、身份隔离、切屏释放及 Note 8 本机 ADB。真机解析出 DeX，解码 1024×576，收到一次点击和 A 键回执，测试资源回收。详见[启动方法](usage.md)、[设计](design/phone-gateway.md)、[伪代码](spec/phone-gateway.md)及[自测](self-test.md#native-desktop-20270101)。

### 2027-01-01 · VD 原生设备、Android 共享和本机性能测量

- Windows 与 Android 增加原生 VNC、RDP 和 Android 设备入口。`src/Shared/Native` 负责协议、档案、输入、证书和只读共享，`src/Client.Wpf/Native*` 与 `android/NativeDesktopActivity*` 负责窗口与会话操作。新增 `tools/NativeRdp` 下的 FreeRDP 适配和打包脚本。RDP 支持 NLA、服务器证书核验及会话内输入。VNC 协商扩展剪贴板，支持手动、单向及双向纯文本、中文与补充字符。对仅支持 Latin-1 的服务端明确提示限制。
- 原版 scrcpy 4.1 原流可经机主登记的目标网关直达 VD。主屏、只读预览和可选音频分路，支持逻辑显示器、HDMI 镜像识别、焦点与首帧确认、切屏释放、SDK 触控、UHID 和有条件的三星 DeX 键鼠。SM-N9500 Android 9 的实机测试确认了双路画面及专用测试页输入。该机普通 UHID 键盘未能向 DeX 应用递交按键，已禁用此组合。
- `android/MobileLan*`、`android/MobileSourceProvider.cs`、`tools/PhoneShell` 与 `scripts/vd-phone-shell.py` 增加手机主动只读共享。系统录屏由机主确认，原版 Shell 只读采集可用已授权主机按次启动。双方核对完整证书，前台通知可立即停止。独立验收包与正式包分离。
- `tests/NativeDesktopSmoke`、`tests/DesktopWindowSmoke`、`tests/OfficeLocalSmoke` 和 `scripts/test-native-*` 覆盖协议、隔离网络、窗口、手机及性能。RDP 验收夹具等待实际监听，客户端分别等待连接、画面、焦点和尺寸。Wine 窗口与 Android 9 实机合成测试通过。按机主要求，手机端仅保留专用真机验收。
- [使用步骤](usage.md)和[自测报告](self-test.md#native-desktop-20270101)包含真实 `:1` 轻负载样本、45 轮隔离样本和测试边界。[VNC 与 RDP](design/native-vnc-rdp.md)、[多屏原流](design/scrcpy-forward.md)、[主动共享](design/mobile-lan.md)及对应伪代码、任务说明同步更新。测试包未发布到更新源。

### 2027-01-01 · VNC 中文剪贴板设计与隔离测试

- 更新[原生 VNC 设计](design/native-vnc-rdp.md)、[协议伪代码](spec/native-vnc-rdp.md)及[验收任务](task/20270101_1316_原生VNC和RDP客户端设计.md)。[Linux TigerVNC 隔离基线](self-test.md#vnc-unicode-20270101)双向 8/8 通过，复现失焦和 PRIMARY 覆盖。该轮基线采集独立于用户桌面。后续会话设置和 VD 代码改动见上方执行记录。

### 2027-01-01 · Client.Wpf 纯 Wintab 远程数位板采集

- ✅ [2027-01-01] `Client.Wpf` 新增纯 Wintab 1.4 远程数位板采集与保序高频转发，支持插件视频、办公模式及单窗口融合画面。
  - 改动文件：
    - `src/Shared/PenWire.cs`（新增）：24B 定长二进制笔帧编解码（前缀 `6`）与 Wintab 球坐标 ↔ 笛卡尔倾角双向换算；
    - `src/Client.Wpf/{WintabInterop.cs,WintabCapture.cs,NativeVideoWindow.Pen.cs}`（新增）：动态加载本地 `wintab32.dll`（不回退 Windows Ink）、读取真实压感/倾角/橡皮擦量程、复用 `SingleWindowGeometry` 与 `VideoViewport` 画布映射、边沿事件 FIFO + 移动最新帧合并发送泵；
    - `src/Client.Wpf/{Media/D3D11VideoHost.cs,NativeVideoWindow.Input.cs,NativeVideoWindow.Ui.cs,NativeVideoWindow.xaml.cs,Client.Wpf.csproj}`：`WndProc` 直通 `0x7FF0..0x7FFF` Wintab 消息，笔在画布悬停时抑制 `0x200..0x20D` 重复鼠标转发并完整保留键盘快捷键，Esc/失焦/切窗/断线自动离屏取消；
    - 同步更新 `docs/design/wintab-pen.md`、`docs/spec/wintab-pen.md` 与 `docs/todo.md`。
  - 验证与发布：`Client.Wpf` Release 0 Error 编译通过；`PenWire` 与角度换算通过 `HostTests` 全部校验；`npm run package:native` 与 `npm run package:update -- windows` 签名增量打包通过（版本 `4738590d3683`，`serial=1798787593981`，589 文件 + 69 个 LSFG 着色器，本次增量 4 个对象，整包 `91,282,158 B`，SHA-256 `594d2da7e36845bfdb91f812cc957a7a0de963d6da1f0f5647cd7fe59b44ef52`），已同步至 `/mnt/AASC/build/virtual-desktop/` 及外网 `as@120.79.245.103:~/a/virtual-desktop/`，`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端校验通过，并已精确清理旧版兜底包（`7e16cd36…zip`）与 4 个孤立对象（维持 588 个活动对象）；Windows 实体板实机联调待验。

### 2027-01-01 · scrcpy 多屏与 DeX HDMI 输入设计

- 补充[选屏与输入设计](design/scrcpy-forward.md)、[通道和输入约束](spec/scrcpy-forward.md)及[真机验收计划](task/20270101_1309_scrcpy原流转发设计.md)。只读核对 Note 8 的内屏、Desktop、HDMI 与输入视口。未运行投屏或测试输入，功能尚未实现。

### 2027-01-01 · Android 0.11 与 WPF 远程 Display / 多屏及原协议切屏发布

- ✅ [2027-01-01] Android 客户端新增远程 Display（Linux X11 会话与多显示器）切换支持，WPF 与 Android 原协议模式统一补齐原生 `MessageType.SwitchMonitor` 切屏（兼容 Windows 多屏官方 Streamer 与 Linux 统一宿主）。
  - 改动文件：
    - `android/{UnifiedActivity.Display.cs,UnifiedActivity.cs}`：办公/插件工作区「画面 / 声音」页新增「切换远程显示」面板，解析 `session.ready` / `desktop.displays` 的 `x11Displays` 与 `screens`，停流发送 `config.set (scope: "desktop.x11Display" | "desktop.monitor")` 并自动重开画面；
    - `android/{DirectSession.cs,MainActivity.cs}`：原协议直连/公网聚合暴露 `CanSwitchMonitor` 与 `SwitchMonitor()`（发送 `MessageType.SwitchMonitor` + `ForceKeyFrame`），新增「切换下一块屏幕（原协议）」按钮并联动 `auxPlugin` 支持 Linux 热切 X11 DISPLAY；
    - `android/Client.Android.csproj`：版本递增至 `0.11`（`ApplicationVersion=11`）；
    - `src/Client.Wpf/{Sessions/DirectRemoteSession.cs,NativeVideoWindow.Display.cs}`：原协议模式新增 `CanSwitchMonitor`、`SwitchMonitor()` 与「切换下一块屏幕（原协议）」按钮；
    - 同步更新 `docs/spec/session-display.md`。
  - 验证与发布：
    - `Client.Wpf` Release 0 Warning / 0 Error 编译通过；Android 0.11 Release APK 0 Error 构建并通过 `apksigner`（签名指纹 `c83a55a6…` 一致）与 `aapt2`（`versionCode=11`、`versionName=0.11`）校验；
    - WPF `690ea30d3921`（`serial=1798780366975`，589 文件 + 69 DXBC，`91,272,209 B`，SHA-256 `7e16cd368884d81f604033fa659e6ff001299e7453c33c9b7229fd6525df1a1b`）与 Android `0.11`（`serial=11`，`33,975,735 B`，SHA-256 `201ca2bb2904fba01e83220e6465f2a96cb70179f6788dcc6586717f5edcb81d`）已生成签名自动更新并同步至备份快照、`/mnt/AASC/build/virtual-desktop/` 与外网（HTTP/HTTPS 双端全量校验通过，旧整包与孤立对象已精确清理）。

### 2027-01-01 · 原生 VNC 与 RDP 客户端设计

- 新增[双协议设计](design/native-vnc-rdp.md)、[会话伪代码](spec/native-vnc-rdp.md)和[实施与验收计划](task/20270101_1316_原生VNC和RDP客户端设计.md)。区分直连与经 VD 网关两种线路，明确凭据、身份、画面和输入边界。仅文档，尚未实现。

### 2027-01-01 · Android scrcpy 原流转发设计

- 新增[方案](design/scrcpy-forward.md)、[协议伪代码](spec/scrcpy-forward.md)和[实施与验收计划](task/20270101_1309_scrcpy原流转发设计.md)，明确 VD 内播放、按设备授权及原版 4.1 兼容边界。仅文档，尚未实现或真机联验。

### Linux 远程 X11 Display（`:0` / `:1`）与多屏幕客户端动态切换

- ✅ [2026-12-31] 原协议直连模式接入「远程显示会话 / 显示器切换」面板：原协议连接 Linux 宿主且辅助插件 `auxPlugin` 就绪时，直接在「画面 / 声音」面板展示 `:0` / `:1` 切换入口，经 `auxPlugin` 发送 `config.set (scope: "desktop.x11Display")` 触发宿主热重启 FFmpeg 与 XTEST 输入（不断开原协议视频流）。
  - 改动文件：`src/Client.Wpf/NativeVideoWindow.Display.cs`；同步更新 `docs/spec/display-resolution-match.md`。
  - 验证结果：`Client.Wpf` Release 0 Warning / 0 Error 编译通过。
- ✅ [2026-12-31] 在 WPF 控制中心「画面 / 声音」工具面板新增「远程显示会话 / 显示器切换」面板，支持连接 Linux `vd-server`（含公网办公 QUIC）时自动读取宿主当前用户可用的全部 X11 会话（如 `:0`、`:1`）及多屏列表，一键切换并自动重开画面、同步分辨率状态；Windows 单屏宿主自动隐藏。
  - 改动文件：`src/Client.Wpf/NativeVideoWindow.Display.cs`（新增 `InitializeRemoteDisplaySwitcherPanel`、`BindRemoteDisplaySwitcher`、`SwitchRemoteDisplayAsync`、`RestartVideoAfterDisplaySwitchAsync`，在 `TryRouteDisplayResolutionMessage` 消费 `desktop.displays` 与 `vd-disp-*` 回执）。
  - 验证结果：`Client.Wpf` Release 0 Warning / 0 Error 编译通过；配合 Linux `LinuxUnifiedHost` 通过隔离双 X11 会话动态切换端到端测试（`:105 800×600` ↔ `:9369 1024×768` + ClearCodec+RemoteFX 办公流）。
  - 发布同步与清理：WPF `5586941d5fcb`（序列号 `1798698451825`，589 文件，整包 `91,269,617 B`，SHA-256 `98fa95316bcf69b0bec9bc1bbdf078de557c9343875fd2945c2c5d431cfe160c`）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261231-5586941d5fcb`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:/home/as/a/virtual-desktop/`；`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 的 `windows-update.json`、`manifest.json` 与整包校验全通过，旧版整包（`07a8ef51...zip`）、4 个孤立对象与旧备份快照已精确清理（外网维持 828 MB / 588 对象）。

### RemoteApp 单窗口体验优化（一键切前台小窗、主机首字前缀、任务栏顺序锚定与关闭自动隐藏）

- ✅ [2026-12-31] 完成 4 项 RemoteApp 单窗口交互优化：① 勾选 RemoteApp 开关立即定位远端当前前台窗口（优先 `active: true`）并自动切入等大小窗（清单未首达时首包自动切入）；② 任务栏远程窗口前缀由 `[远程]` 改为 `[<计算机名首字>]`（优先设备列表名称 → 宿主 `hostName` → 兜底 `[远程]`，如 `SteamDeck` → `[S] `、`办公机` → `[办] `）；③ 切换目标窗口前先恢复旧目标 `TaskbarEntry` 占位再切组，锚定任务栏槽位顺序与远端一致且切换不乱跳；④ 单窗口模式下关闭当前远程应用后，清理裁剪与分组并自动最小化隐藏本机小窗（绝不展开回整屏桌面），点击任务栏其他远程应用时直接弹出对应小窗。
  - 改动文件：`src/Client.Wpf/Fusion/TaskbarEntry.cs`、`Fusion/TaskbarFusion.cs`、`NativeVideoWindow.Fusion.cs`；同步更新 `docs/spec/window-single.md`。
  - 验证结果：`Client.Wpf`、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Warning / 0 Error 编译通过；`HostTests` 1,233 项全通过。
  - 发布同步与清理：WPF `6b4bd95274ea`（序列号 `1798689100445`，589 文件，整包 `91,266,301 B`，SHA-256 `07a8ef517b1a3113fd7e5dbafc61b30f3793acedc8764ca25309c50eb8752c0b`，本次增量 6 个对象 / 4.22 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-6b4bd95274ea`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`，29 项 LAN/WAN 校验全通过，旧版整包与孤立对象已精确清理（外网维持 828 MB / 588 对象，本地 `/dev/sdb1` 可用 20 GB）。

### 公网办公旧网关防断线兼容与 EOF 提示规范

- ✅ [2026-12-31] 修复公网办公连接未升级旧版 `BrowserMedia` 宿主时因自动发送 `display.resolution.status` 触发白名单断线并暴露 `Unable to read beyond the end of the stream` 的问题。
  - 改动文件：`src/Shared/OfficePeer.cs`（捕获管道 `EndOfStreamException` 转为明确中文提示「公网办公连接已断开」）、`src/Shared/OfficeClientSocket.cs`、`src/Shared/PublicOfficeConnection.cs`、`src/Client.Wpf/Sessions/RemoteSession.cs`（透传网关 `officeExtended` 能力标记）、`src/Client.Wpf/NativeVideoWindow.Display.cs` 与 `NativeVideoWindow.Fusion.cs`（面对未宣告 `officeExtended` 的旧版公网办公网关时，不自动发送 `display.resolution.*` 与 `window.crop / window.resize` 并提示升级宿主机）；同步更新 `docs/spec/display-resolution-match.md`。
  - 验证结果：`Client.Wpf`、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Warning / 0 Error 编译通过；`BrowserMediaSmoke` 49/49 通过。
  - 发布同步与清理：WPF `ad0378983235`（序列号 `1798686977765`，589 文件，整包 `91,265,632 B`，SHA-256 `b098bdd45890e85fe19218244a7e28460c3d7cb448dd82e81484c1ad7ee3f232`，本次增量 4 个对象 / 4.15 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-ad0378983235`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`，29 项 LAN/WAN 校验全通过，并已精确清理被替代的旧版整包与孤立增量对象。

### 远程虚拟分辨率匹配本机当前屏幕（WPF 客户端）

- ✅ [2026-12-31] 新增本机当前所在屏幕真实物理分辨率探测与「远程分辨率 · 匹配本机屏幕」控制面板，支持办公模式、插件视频与原协议（经辅助插件）一键将远程桌面匹配为本机当前显示器真实物理分辨率，并支持「恢复远程原分辨率」及持久化偏好「连接后自动匹配本机当前屏幕」。
  - 改动文件：`src/Client.Wpf/NativeVideoWindow.Display.cs`（Win32 `MonitorFromWindow` + `GetMonitorInfoW` + `EnumDisplaySettingsExW` 精准读取当前窗口所在显示器物理分辨率与刷新率，不受 DPI 缩放或主副屏差异影响；窗口跨屏拖动时随 `LocationChanged` 实时刷新；封装 `display.resolution.status / match / restore` 收发与状态展示）、`NativeVideoWindow.Tools.cs`（`WindowsPreferences.AutoMatchDisplay` 持久化与原协议 `auxPlugin` 路由）、`NativeVideoWindow.Ui.cs`、`NativeVideoWindow.xaml.cs`；新增 `docs/design/display-resolution-match.md`、`docs/spec/display-resolution-match.md`、`docs/task/20261231_0940_远程虚拟分辨率匹配本机屏幕.md`。
  - 验证结果：`Client.Wpf`、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Warning / 0 Error 构建通过；宿主 `HostTests` 1,232 项及 61 实机 5 阶段端到端（含 `1920×1080` / `2560×1440` / `3840×2160` 切换与断线自动还原）全通过。
  - 发布同步：WPF `acf8e884834a`（序列号 `1798681702474`，589 文件，整包 `91,265,257 B`，SHA-256 `cb13330d6afb8e5b74018e885a37825e9dd941c4b11ed309873c62e193e65464`，本次增量 4 个对象 / 4.15 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-acf8e884834a`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`；LAN、公网 IP 及 `https://c.aasc.us/mnt/virtual-desktop/` 29 项清单与大包校验全通过。

### 单窗口独立显示（RemoteApp 模式）WPF 客户端

- ✅ [2026-12-31] 修复单窗口模式下当前显示的远程窗口从任务栏消失的问题，并将任务栏图标改为按宿主匿名进程 `group` 分组（依然保持单窗口显示单个远程窗口；同进程多窗合并在同一个任务栏图标下不分离，新进程分离到另一个独立任务栏图标）。
  - 改动文件：`src/Client.Wpf/Fusion/TaskbarEntry.cs`（`AppUserModelID` 改按进程 `G<group>` 分组，新增 `TaskbarIdentity.Refresh` 调用 Shell `ITaskbarList.DeleteTab / AddTab / ActivateTab` 强制刷新按钮与图标）、`Fusion/TaskbarFusion.cs`、`NativeVideoWindow.Small.cs`（主窗口进入单窗口时绑定目标进程 `AppUserModelID` 并刷新任务栏，退出时清除还原；顺带消除 `SmallWindowClick` 冗余空判断告警）、`NativeVideoWindow.Fusion.cs`（仅在任务栏刷新确认成功后才隐藏重复 `[远程]` 占位入口，绝不再丢图标）；同步更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 验证结果：`HostTests` 1,220 项全通过，`Client.Wpf`、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Warning / 0 Error 构建通过。
  - 发布同步：WPF `8f050119d748`（序列号 `1798646910398`，589 文件，整包 `91,260,857 B`，SHA-256 `ab31c0641f81c94bd6bf09fe8b3a7bebcb7112c23fdadc178fe8bfd9d1d0aa27`，本次增量 4 个对象 / 4.15 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-8f050119d748`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`；LAN、公网 IP 及 `https://c.aasc.us/mnt/virtual-desktop/` 29 项清单与大包校验全通过。
- ✅ [2026-12-30] 原协议与插件 H.264/HEVC 视频全面接入 RemoteApp 单窗口显示（D3D11 GPU `VideoProcessorSetStreamSourceRect` 零拷贝硬件裁切 + 编码分辨率自动映射），并同步落齐 5 项类本地窗口体验优化：
  - 改动文件：`src/Shared/SingleWindowGeometry.cs`、`src/Client.Wpf/Media/OfficePlayback.cs`、`NativePlayback.cs`、`D3D11VideoHost.cs`、`Fusion/TaskbarEntry.cs`、`TaskbarFusion.cs`、`NativeVideoWindow.xaml`、`NativeVideoWindow.Small.cs`、`NativeVideoWindow.Fusion.cs`、`NativeVideoWindow.Input.cs`；同步更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 5 项体验优化：① 消费宿主实时 `window.updated`（< 40 ms 同步最小化/最大化/菜单/标题）；② 消费 `window.cursor` 在 `WM_SETCURSOR` 实时切换本机原生系统光标；③ 右键菜单/下拉框向边缘外扩时通过 `AnchorExpandedWindow` 反向补偿 `Left/Top` 保持主应用画面零跳动；④ 任务栏去重（单窗口激活期间隐藏重复 `[远程]` 占位图标）+ 本机还原自动同步还原远端窗口；⑤ 新增「1:1 物理像素锐利显示」选项，以及单窗口系统菜单（`Alt+Space`/任务栏右键）快捷项与 `Ctrl+Shift+T` 置顶快捷键。
  - 验证结果：`HostTests` 1,218 项全通过，`Client.Wpf`、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Error 构建通过。
  - 发布同步：WPF `889b7541596b`（序列号 `1798645356902`，589 文件，整包 `91,259,948 B`，SHA-256 `d3e986a4e7c703a60694e1cca9f3d545bf3df37ecdf31b4948f2f71208e0ce5a`，本次增量 4 个对象 / 4.14 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-889b7541596b`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`；LAN、公网 IP 及 `https://c.aasc.us/mnt/virtual-desktop/` 29 项清单与大包校验全通过。
- ✅ [2026-12-30] 接入宿主真实标题栏拖动监听（`windowMove` / `window.moveStart`）并全面贴近本机原生窗口体验：宿主支持 `windowMove` 时关闭客户端顶栏硬编码热区拦截（远程标题栏上的自定义按钮、标签页、搜索框及标签拖拽 100% 透传远端，仅当远端真正进入系统移动时才在左键仍按住状态下接管移动本机窗口），上沿全宽作为原生缩放边；同步远端应用标题与图标到本机窗口、启用 Windows 11 原生圆角阴影（`DWMWA_WINDOW_CORNER_PREFERENCE`）、放行单窗口小窗下的双向文本/图片/文件剪贴板同步，并在远端最小化时自动最小化本机窗口。
  - 改动文件：`src/Client.Wpf/SmallWindowGeometry.cs`、`Fusion/TaskbarFusion.cs`、`NativeVideoWindow.Small.cs`、`NativeVideoWindow.Fusion.cs`、`NativeVideoWindow.Input.cs`、`NativeVideoWindow.Tools.cs`、`NativeVideoWindow.ClipboardFiles.cs`；同步更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 验证结果：`HostTests` 1,214 项全通过，`Client.Wpf`、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Warning / 0 Error 构建通过。
  - 发布同步：WPF `7271e6926d6d`（序列号 `1798643194970`，589 文件，整包 `91,256,662 B`，SHA-256 `36d65444795e548cb43747439cd11cc13b1e1f5974b4ae06a79901db65c7d13c`，本次增量 4 个对象 / 4.14 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-7271e6926d6d`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`；LAN、公网 IP 及 `https://c.aasc.us/mnt/virtual-desktop/` 29 项清单与大包校验全通过。
- ✅ [2026-12-30] 单窗口模式自动切换无边框小窗（非置顶），按本机 DPI 换算并限幅到工作区使本机窗口与远程窗口保持等大；支持自由缩放（拖边松手后经 `window.resize` 同步远端尺寸），并支持在远程窗口顶部标题栏热区按下拖动 `≥ 6px` 时直接移动本机窗口（不误拖远端窗口，位移 `< 6px` 单击自动透传远端，保留标签页、菜单与右上角控制按钮可点）。
  - 改动文件：`src/Shared/SingleWindowGeometry.cs`、`src/Client.Wpf/Media/D3D11VideoHost.cs`、`NativeVideoWindow.Small.cs`、`NativeVideoWindow.Fusion.cs`、`NativeVideoWindow.Input.cs`、`NativeVideoWindow.xaml.cs`、`../virtual-desktop-streamer/tests/HostTests/WindowCatalogChecks.cs`；同步更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 验证结果：`HostTests` 1,212 项全通过（含新增 7 项等大 DIP 换算、工作区限幅、标题栏热区与 6px 拖拽阈值单测）；`Client.Wpf`、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Warning / 0 Error 构建通过。
  - 发布同步：WPF `d9ea6961a6f6`（序列号 `1798642134864`，589 文件，整包 `91,255,490 B`，SHA-256 `7a5ba15d274e7fcd30410923e7ea65fe51f380dbd90a1a82c84f9b52a7512781`，本次增量 4 个对象 / 4.14 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-d9ea6961a6f6`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`；LAN、公网 IP 及 `https://c.aasc.us/mnt/virtual-desktop/` 29 项清单与大包校验全通过。
- ✅ [2026-12-30] 单窗口模式改为复用当前 WPF 主客户端窗口（`NativeVideoWindow`），点击本机任务栏不同 `[远程]` 图标时直接在主窗口内切换聚焦裁剪目标而不再新建多个 `RemoteAppWindow`；同步修复裁剪视图将远程底部任务栏露进画面的问题。
  - 改动文件：删除 `src/Client.Wpf/Fusion/RemoteAppWindow.cs`；修改 `Media/OfficePlayback.cs`（主画布直接按 `OfficeCrop` 复制子矩形并以 `xSrc=0, ySrc=0` 顶向下绘制，修复 `StretchDIBits` 源 Y 坐标倒置偏移）、`NativeVideoWindow.Input.cs`（单窗口裁剪下的鼠标与滚轮坐标映射）、`Fusion/TaskbarFusion.cs`、`NativeVideoWindow.Fusion.cs`（主窗口尺寸变化 180 ms 防抖同步 `window.resize`）、`NativeVideoWindow.xaml`（开关文案调整为「单窗口显示（当前窗口）」）；更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 验证结果：`Client.Wpf`（`net10.0-windows`）、`WindowFusionSmoke`、`DesktopWindowSmoke` 均 0 Warning / 0 Error 构建通过，`HostTests` 1,205 项全通过。
  - 发布同步：WPF `af66f1032069`（序列号 `1798640586226`，589 文件，整包 `91,253,716 B`，SHA-256 `e2fc3380cfeda4360d6411593f4411545f2689c1caf860e6bd2fd287d9043e82`，本次增量仅 4 个对象 / 4.1 MB）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-af66f1032069`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`；Android `0.10 (v10)` 保持不变；LAN、公网 IP 及 `https://c.aasc.us/mnt/virtual-desktop/` 29 项清单与大包校验全部通过。
- ✅ [2026-12-30] WPF 融合面板新增「单窗口独立显示（RemoteApp 模式）」开关，办公模式下点击本机任务栏 `[远程]` 入口可弹出独立原生 `RemoteAppWindow`，仅绘制目标窗口及所属弹窗区域，支持自由拖动、缩放同步远端尺寸（`window.resize`）、精准键鼠/滚轮/中文 IME 转发以及多远程单窗口自动切换焦点；关闭本地窗口仅隐藏本机视图，绝不关闭远端真实应用。
  - 改动文件：新增 `src/Shared/SingleWindowGeometry.cs`、`src/Client.Wpf/Fusion/RemoteAppWindow.cs`；修改 `src/Client.Wpf/Client.Wpf.csproj`、`Media/OfficePlayback.cs`、`Fusion/TaskbarFusion.cs`、`NativeVideoWindow.Fusion.cs`、`NativeVideoWindow.xaml`。
  - 验证结果：`Client.Wpf`（`net10.0-windows`）、`WindowFusionSmoke` 与 `DesktopWindowSmoke` 均 0 Warning / 0 Error 构建通过，`HostTests` 共 1,205 项回归全通过。另通过 `VD_ANDROID_DOTNET=~/.local/share/vd-client-dotnet/dotnet npm run build:android:gradle:release` 构建并签名发布 Android `0.10 (v10)`。
  - 发布同步：WPF `e2ebf9b17ede`（序列号 `1798632532958`，589 文件含 69 LS1/LSFG 着色器，整包 `91,256,836 B`，SHA-256 `eeb0bf7f2f5da9674416ffe38fba5bb84b566d994d647fa5823e2f36f4b93ccc`，增量新增 7 个对象）与 Android `0.10 (v10)`（`33,967,543 B`，SHA-256 `e0f8cad1f16697c897ba1606b46f349bd66aecc54e4f8ac2b0fcbf5fefc5049a`，证书 `c83a55a6...` 验签通过）已同步至备份目录 `withplugin/AASC/Tools/`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`；局域网、公网 IP 及 `https://c.aasc.us/mnt/virtual-desktop/` 29 项清单与大包校验全部通过。

### WPF 融合模式的远程任务栏

- ✅ [2026-12-30] 在「控制中心 → 融合模式 · 本机任务栏」下新增「自动隐藏远程任务栏」。每次默认关闭。仅有权限的 Windows 连接显示，远程桌面上的应用提醒仍可能让任务栏保持可见。
  - 更新 `NativeVideoWindow.xaml`、`NativeVideoWindow.Fusion.cs`、`Fusion/TaskbarFusion.cs`，在窗口清单中合并开关请求和状态回执。更新 `DesktopWindowSmoke/Fusion.cs` 与 `WindowFusionSmoke` 的 `Taskbar.cs`、`PublicCard.cs`、`Burst.cs`。
  - arch0 交叉编译 0 错误。61 生产插件的视频与办公面板各通过 12 项。完整授权及缺少设置权限的公网办公界面分别通过 31、25 项。两次从旧版 `a1a0be02e51f` 升级至 `a55a6275e7a2`，公网手动、局域网自动下载及重启后 602 个文件校验通过。[自测记录](self-test.md#remote-taskbar)
  - 发布签名更新清单及 `virtual-desktop-client-wpf-win-x64.zip`，SHA-256 为 `7fbd3735575942102757c6ac87ffdc7e33c213ec0dc73d365eb62a3704cfd726`。备份文件 `VDClient-WPF-win-x64-20261230-Taskbar-a55a6275e7a2.zip`。

### 办公传输 ClearCodec + RemoteFX 客户端解码与协商

- ✅ [2026-12-30] WPF 与 Android 客户端新增 `officeRfx`（`vdf1.clear-rfx.4`）优先协商与纯 C# `ClearCodec + RemoteFX` 解码，未声明时无缝回退 `vdf1.copy-yuv.3` 与旧版 `VDF1`；界面实收格式显示 `Clear+RFX` / `Clear+RFX 无损`，`Reset` 时同步清空 ClearCodec 状态缓存并严格校验协议边界。
  - 改动文件：`src/Shared/OfficeWire.cs`、新增 `OfficeClearCodec.cs` / `OfficeRemoteFx.cs`；`src/Client.Wpf/Client.Wpf.csproj`、`Media/OfficeCanvas.cs`、`Media/OfficePlayback.cs`、`Sessions/RemoteSession.cs`、`NativeVideoWindow.Ui.cs`、`NativeVideoWindow.VideoOptions.cs`；`android/Client.Android.csproj`、`android/OfficePlayback.cs`、`android/UnifiedActivity.Office.cs`；`tests/WindowFusionSmoke/Office.cs`、`PublicCard.cs`。
  - 验证结果：`Client.Wpf`（`net10.0-windows`）与 `WindowFusionSmoke` 均 0 Warning / 0 Error 构建通过，`HostTests` 共享画布测试 1,184 项全通过；Android 端待在带 Android workload 的构建机出包并真机联验。

### Windows 前台切换与设备状态

- ✅ [2026-12-30] 修复断开公网设备后同一条状态显示两行的问题。独立的扫码、账号和更新提示继续显示。
  - `NativeVideoWindow.xaml`、`NativeVideoWindow.xaml.cs`、`NativeVideoWindow.Navigation.cs` 和 `NativeVideoWindow.PublicRelay.cs` 统一会话进度并折叠重复行。DesktopWindowSmoke 验证真实布局，WindowFusionSmoke 验证公网卡片断开。
- ✅ [2026-12-30] `Fusion/TaskbarFusion.cs` 识别后台宿主被拒、中断、还原超时及未确认前台四种情况，兼容无详情的旧回执。局域网和同机 QUIC 办公共 24 次跨进程前台与画面核对通过。
  - WPF `a1a0be02e51f` 已发布到备份目录、局域网和公网。旧版 `3ef645253844` 的公网手动和局域网自动升级均实测成功，重启后各验证 602 个文件。[自测与升级记录](self-test.md#focus-and-notices)

### 统一设备页与三档办公画质

- ✅ [2026-12-30] WPF、Android 共用「设备」页，按已确认的私网地址优先使用原协议或插件直连。公网办公、仅转发和账号更新保留，拒绝和取消后不自动换身份重试。
  - `UnifiedDevices.cs`、`DeviceLibrary.cs`、`NativeVideoWindow.DeviceConnections.cs`、`UnifiedActivity.DeviceConnections.cs` 及两端导航和设备卡支持跨账号隔离、待确认地址、显式关联和断开返回。
- ✅ [2026-12-30] 办公默认极致省流 4:2:0，另有均衡办公 4:2:2、无损高清可逆 4:4:4。升级保留明确保存的档位，旧宿主继续使用兼容传输。
  - `OfficeWire.cs`、`OfficeYuv.cs`、`OfficeCanvas.cs` 和双端 `OfficePlayback.cs` 统一解码与实收格式显示。窗口、扫码、输入、原生视频、升级及真机检查见[验收记录](self-test.md#devices-yuv)。
  - WPF `3ef645253844` 与 Android `0.9` 已同步至备份目录、局域网和公网。61 上旧 WPF 实际增量更新、重启后核对 602 个文件。手机从 v8 覆盖安装 v9 并验证重连。新版本均显示已是最新。

### WPF 办公融合连续切换

- ✅ [2026-12-30] 修复连续点任务栏入口时最后一个选择被上一条请求或迟到的激活消息覆盖的问题。
  - `Fusion/TaskbarEntry.cs` 按最后的还原或激活排序。`TaskbarFusion.cs` 合并待发选择，`NativeVideoWindow.Fusion.cs` 核实本机前台。用户切走时取消待发动作。
  - `WindowFusionSmoke` 连点 27 项、Shell 12 项通过。61 上 8 轮真实 Explorer 三连点和四连点均显示最后目标。局域网办公、公网入口 QUIC 和原协议复测通过。
  - 发布 `d6967f9bf37c` 至局域网、备份目录和公网。从 `e19020be2552` 实测点击更新、自动重启、602 个文件校验及三档办公。冷启动时限与验证范围见[自测记录](self-test.md#fusion-focus)。

### WPF 办公和 Linux X11 任务栏融合

- ✅ [2026-12-29] `NativeVideoWindow` 的控制中心显示「融合模式 · 本机任务栏」及禁用原因。支持 Windows、Linux X11、原协议辅助连接、局域网办公和公网办公三档。等待真实首帧，权限不足、失去输入、停播和断开时回收入口。关闭入口只隐藏本机映射。
  - `TaskbarFusion`、`RemoteSession`、`VideoTransport` 与 `PluginSessionClient` 复用当前会话，区分窗口回执和办公画面确认，回环及私网 IP 的插件连接避开系统代理。授权范围不变。
  - arch0 交叉构建、UI、授权、原生播放和更新检查通过。61 原生 Explorer 检查 12 项，跨机 X11 原协议 21 项、办公 59 项、实际点击 59 项、界面记录 62 项、公网入口 60 项、缺少应用授权 6 项通过。见[自测记录](self-test.md#office-x11-fusion)。
  - 发布 WPF `e19020be2552`，ZIP 92,053,369 B，SHA-256 `6082a1515ae76f61aace497bb3f7477912c2c003eec6522d0438327362b4f12a`。旧版 `671741c330e1` 通过「检查并下载更新」下载并重启，校验 602 个文件，复查显示已是最新版本。

### Android 公网办公和 WPF 滚动省流

- ✅ [2026-12-29] Android 0.8（v8）在就绪电脑卡片加入「办公连接」。UnifiedActivity.Office、OfficePlayback、OfficePeer 接入 UDP 优先的 QUIC、三档画质、声音、输入和重连，默认均衡办公。OfficeCanvas、OfficeWire 与 RemoteSession 共用扩展画布和原有授权。
  - SM_N9500 正式应用实测绑定、设备证书、画面、切档、输入、音轨、重连和撤权。手机同网，另用外网测试机完成 IPv4 打洞。见[实机记录](self-test.md#mobile-office)。
- ✅ [2026-12-29] 发布 WPF 671741c330e1 和 Android v8 到备份目录、局域网和公网。61 旧版手动更新 7 个文件后自动重启，核对 602 个运行文件，再查已是最新。两源增量均为 23,919,884 字节，APK 两源完整下载验签通过。

### WPF 公网办公连接与增量更新

- ✅ [2026-12-29] 在公网页就绪电脑的卡片加入「办公连接」。NativeVideoWindow、RemoteSession 和 Shared 下的 OfficePeer、OfficeClientSocket、PublicOfficeConnection 接入 UDP 打洞、QUIC、独立授权及三档画质。默认均衡办公，选择直连时不会申请 TURN。保留原协议与仅转发入口。
  - 61 上公网入口 11 项、交互 29 项通过。外网实测和 UI 测试分开记录，见[自测](self-test.md#public-office)。
- ✅ [2026-12-29] 修复普通 build 的依赖图污染自包含发行包。package-native.cjs 使用独立中间目录，verify-native-runtime.cjs 在打包和签名前检查两个应用的运行时和办公组件。d2f866e6e0ff 已撤回，失败自动回滚已验证。
  - 发布 b39c2b4f559b 至局域网备份与公网。两源从 c98224773ee8 均增量下载 8 个文件、23,935,263 字节。验证旧版按钮、自动重启、602 个文件和再次检查，Android 保持原样。

### Windows 插件办公模式与 WPF 更新

- ✅ [2026-12-29] 工作台新增「办公模式（增量画面）」，提供极致省流、均衡办公和无损高清，默认均衡办公。保留自动选路与原协议入口。
  - `Shared/OfficeWire.cs`、`PluginSessionClient.cs`、`VideoTransport.cs` 与 `Client.Wpf` 会话、画布、播放窗口和选项实现完整重建、分片确认、按块解压及状态显示。
  - WPF 交叉编译 0 错误。NativeVideoSmoke 105 项、DesktopWindowSmoke 含指针 99 项、Windows 实机三档与指针 25 项通过。稳定静止均为 0 图像字节。[实测口径与数据](self-test.md#office)
  - `c98224773ee8` 已发布到 withplugin 备份和公网。两源由 `bd030b8f9f75` 各下载 14,314,764 字节升级，另在隔离 Wine 完成旧版按钮下载、重启和再次检查，600 个文件逐一校验通过。

### WPF Windows 任务栏融合模式

- ✅ [2026-12-28] 在远控工作台加入可选的「融合模式 · 本机任务栏」。点击带 [远程] 标记的应用时还原播放器，在同一条桌面视频中切换应用。关闭入口仅隐藏本机映射。
  - 修改 NativeVideoWindow、Fusion/TaskbarEntry、Fusion/TaskbarFusion、DesktopWindowSmoke 和 WindowFusionSmoke。复用主插件或原协议辅助插件，处理授权、输入暂停、超时、前台确认、图标回退和断连清理。
  - 本地测试包 `e9fd7d526e03`，ZIP SHA-256 为 `775f7f7304fd8e71c982b63789f5a046ac57bbccaf2fab90c8e7bca08ef026fd`。WPF 编译 0 错误，控件回归通过 98 项，隔离双桌面通过 59 + 9 项，解压后启动及退出正常。Windows Explorer 及两机视频联调未验收。详见[自测](self-test.md#window-fusion)。

### WPF 公网扫码修复版发布与升级验收

- ✅ [2026-12-28] 将 win-x64 修复版 `bd030b8f9f75`（序号 `1798462422285`）发布到 arch0 的 `NativeWpf/client`、`NativeWpf/updates`、`build/virtual-desktop` 和[公网下载目录](https://c.aasc.us/mnt/virtual-desktop/manifest.json)
  - 通过 `npm run package:update` 生成更新对象，核对两个 ZIP 的 601 个条目逐字节一致后，沿用签名脚本将本次交付的原 ZIP 大小与摘要写入签名清单。完整包 88,143,906 字节，SHA-256 为 `aa4bc3461e7334312722c58483b41da59a4ca315c21671550969e0f7d5a87264`。先校验 599 个独立对象和完整包，再原子切换固定下载文件、旧版 `manifest.json` 和同一份 `windows-update.json`。局域网 HTTP、公网 HTTP 与 HTTPS 回读和 Range 校验通过。保留旧摘要包及对象，Android、宿主、Relay 与网页发布内容不变。
  - `npm run test:update` 的验签、取消、断点续传、整包兜底和回滚等测试通过。`84420d73801b` 从局域网和公网独立升级、`db127838a507` 从局域网跳版升级均通过。三轮各下载 6 个文件共 14,268,684 字节，应用后 600 个文件校验通过，再检查无重复提示。
  - arch0 隔离 Wine/X11 实际运行旧版 WPF，复现扫码 EOF。局域网点击「检查并下载更新」后立即安装，公网空缓存下载后选择稍后安装，再点击「更新并重启」。两轮均由 VDUpdater 启动新进程，扫码恢复到等待手机确认，复查均显示「已是最新版本」。更早版本按默认设置自动发现、下载和升级，旧程序、更新器和新程序在 Windows 进程接口下退出码均为 0。三轮保留额外文件，无失败记录或残留回滚目录。未操作 Windows 测试机或批准设备绑定。
  - 保留 `84420d73801b` 回退副本。arch0 位于 `/mnt/AASC/tmp/vd-wpf-join-20261228-bd030b8f9f75/{lan-backup,download-backup}`，公网发布机位于 `~/vd-wpf-join-20261228-bd030b8f9f75/backup`，分别回读校验 1,813 和 611 个文件。

### WPF 公网扫码加入

- ✅ [2026-12-28] 修复默认 Relay 在 TLS 1.2 握手中断时无法生成二维码的问题
  - 新增 PublicRelayJoin.cs。默认域名与系统 CA 模式下，握手提前关闭时只尝试一次固定指纹的 IPv4 入口。NativeVideoWindow.PublicRelay.cs 使用同一申请轮询，核对绑定地址、指纹和角色，隔离旧任务与用户取消。
  - 新增 PublicRelayJoinSmoke 与 DesktopWindowSmoke/PublicJoin.cs。arch0 上 54 项扫码检查、默认域名与 TLS 1.2 公网实测、两次 56 项独立窗口检查通过。交付 WPF win-x64 本地包 bd030b8f9f75。详见[验收记录](self-test.md#wpf-join-20261228)。

### 统一原协议客户端

- ✅ [2026-12-28] WPF 与 Android 统一原协议入口，保留插件、聚合视频、Relay 与仅转发
  - 删除旧桌面的界面、会话、Desktop DataChannel、RTP 接收、配置和专用测试。旧服务端所需代码及兼容性用例归回 virtual-desktop-server。新增 `test:unified-entry`，核对 264 份文件和保留入口。
  - DiscoverySmoke 支持同机发现，DirectRemoteSession 保持加密对象到连接释放。WPF 交叉编译、独立窗口输入和 Windows 对 Linux 四次 30 秒直连均通过。详细收帧、显示数和延迟见[实测记录](self-test.md#unified-20261228)。
  - Android 0.7 新增 Gradle 调度、签名包资源校验和长连探针。DirectSession 隔离音频锁与解码回调，复用缓冲，按真实写入量预填音轨。采用常规 Mono 非并发回收，保留显式 CoreCLR 对照构建。
  - 同签名 Release 安装到 SM_N9500，首连与重连各采样 330 秒，收到 16732 和 17860 帧，键鼠和手柄注入成功，音频每轮 801 个非静音块、零欠载和零跳写。新版 WPF 在 Windows 隔离插件路径复验通过。

### 原协议实时画质双端发布

- ✅ [2026-12-28] WPF 84420d73801b 和 Android 0.6（versionCode 6）已发布到公网、arch0 备份和 build/virtual-desktop 下载目录。同步 NativeWpf/client、AndroidClient/virtual-desktop-client-v6.apk、package.json、完整 ZIP/APK、增量对象、windows-update.json、android-update.json 和旧客户端 manifest.json。Android 本次通过构建参数指定版本，后续发布请使用大于 6 的 versionCode。
  - Windows ZIP 88,164,425 字节，SHA-256 为 a537dbe631e9748d5811f4f1bb6c9c4fceb5ae663d9e2b00cf43d2864f02b35a。Android APK 30,329,962 字节，SHA-256 为 7a5e6968546e0d9b0fe4e6a789b2bf399d69beff015e569a8ca1f6a2b65e6595。证书指纹与原包一致，16 KB 对齐通过。
  - 两端签名清单一致，599 个独立对象与完整包回读通过。外网 HTTP/HTTPS 清单、大小及 Range 校验通过。局域网和公网 UpdateSmoke 均从 db127838a507 副本增量下载 6 个文件共 14,299,404 字节，应用后核对 600 个文件。两条线路均成功下载并验证 Android v6。未进行实机安装或会话切换。公网备份位于 ~/vd-quality-1798438042389/backup，局域网备份位于 tmp/vd-quality-1798438042389/lan-backup。

### 双端原协议实时画质

- ✅ [2026-12-28] WPF NativeVideoWindow、DirectRemoteSession 与 Android MainActivity、DirectSession 接入 DirectQuality.cs。在当前连接独立调整 1 至 100 Mbps 和 30/60 FPS，按局域网、直达、中转分别保存。分开展示目标与实际视频码率，按视频帧和切片统计最近三个采样间隔，低流量显示 kbps 或 bps。
  - WPF win-x64 Release 和 Android Debug 构建通过。Android 保留 6 条平台兼容性警告。VideoOptionsSmoke 253 项、ProtocolDependenciesSmoke、test:ui 通过。未进行实机切换和发布。

### 双端客户端公网发布

- ✅ [2026-12-28] [公网下载目录](https://c.aasc.us/mnt/virtual-desktop/manifest.json) 已切换 Windows db127838a507 和 Android 0.5（v5）。同步 windows-update.json、android-update.json、按摘要命名的 ZIP 与 APK、599 个增量对象、旧版固定下载文件和 WPF EXE/DLL。旧版备份位于发布机 ~/vd-client-1798436215704/backup。未修改 Relay、Streamer 和网页。
  - Windows ZIP 88,162,751 字节，SHA-256 为 86760ff9a9ef38600fa8016dca6ae45d07199ce1c0bb4562609b515402d7affb。Android APK 30,325,866 字节，SHA-256 为 2fdbd82d14f27c67e489d883bbc198945267e883ad97380fea5137dacf8eee33。APK 签名与 v4 相同，16 KB 对齐通过。
  - 发布机通过 HTTP/HTTPS 回读整包并按 HTTP 逐项核对增量对象。外网验证清单、文件大小及 Range，UpdateSmoke 使用公网源将 da0dc0702b01 副本升级到新版，下载 8 个文件共 14,326,461 字节，校验 600 个文件。Android 模拟 v4 发现并下载 v5，验签和哈希通过。未做设备安装。

### 客户端内更新

- ✅ [2026-12-28] Windows 与 Android 公网页加入更新设置、启动检查、自动下载、取消与确认安装。SignedUpdates、DesktopUpdates、UpdateKey 和 sign-update.cjs 实现签名清单、局域网优先与跨源续传。WindowsPackage 与 VDUpdater 支持文件增量、完整 ZIP 回退和启动失败恢复。UnifiedActivity.Updates 与 UpdateProvider 调用 Android 系统安装器。
  - 通过 test:update、test:ui、Windows win-x64 和 Android arm64 构建。本机备份 NativeWpf/updates 已生成 db127838a507，按 da0dc0702b01 副本实测只下载 8 个文件，共 14,326,461 字节。AndroidClient/updates 已生成 v5，APK 30,325,866 字节，证书与 v4 一致。双端 HTTP 回读校验通过。未切换公网，未进行实机安装。

### 远程唤醒与控制中心入口

- ✅ [2026-12-28] Windows 公网离线卡片可自动或手选同网段电脑转发唤醒。NativeVideoWindow.Wake.cs、PublicRelay、RelayDirectoryClient、WakeOnLan 和 ClientNavigation 处理授权入口、发送与等待上线。Navigation 和 SessionTools 默认只显示浮动按钮，横屏收起空列，隐藏时恢复固定入口。
  - WPF win-x64 Release 编译通过。npm run test:ui 覆盖离线权限、浮动与固定入口互斥和浏览器四种视口。npm run test 通过，旧 net6.0 自测使用 DOTNET_ROLL_FORWARD=Major 在 .NET 10 执行。未进行 Windows 实机窗口测试。

### Windows 公网直达与客户端发布

- ✅ [2026-12-28] Windows 公网设备卡的仅直达连接从两轮调整到六轮，进度显示当前轮次，普通账号不再看到开启中转的建议。更新 OriginalTunnelClient.cs、NativeVideoWindow.PublicRelay.cs、NativeVideoWindow.PortForward.cs、DesktopConnection.cs 和 ForwardOnlyConnection.cs。Android 保持两轮。
  - 发布 [WPF win-x64 da0dc0702b01](https://c.aasc.us/mnt/virtual-desktop/virtual-desktop-client-wpf-win-x64.zip)，包含管理员中转限制。通过 npm run test:ui、npm run package:native、33 个程序集、69 个着色器及 596 个清单文件校验。双 NAT 前五轮受限，第六轮恢复直达，取消只配对一次。
  - ZIP 为 87,857,531 字节，SHA-256 为 `2cebcf6d2b8e8b36c92884cfe2c81456f88fcee3d37c800f82c0e2a279df9b96`。备份旧版，更新 arch0 的 NativeWpf/client、本地 build/virtual-desktop 及公网 ZIP、EXE、DLL 和 manifest.json。保留原有 latest.txt 路径。公网 HTTPS 和客户端内置 HTTP 下载均返回 200，四项大小及 SHA-256 与本地一致。旧版识别更新，新版无重复提示。未改 Android、Streamer 和网页下载文件。

### Relay 中转权限

- ✅ [2026-12-28] 仅管理员控制端可使用 TURN 中转。
  - NativeVideoWindow、DirectRemoteSession、RelayDirectoryClient 和 OriginalTunnelClient 按控制端权限显示中转选项，忽略普通用户的旧偏好。更新 PluginSessionSmoke 和 Android 隔离测试身份。npm run test:ui 通过，WPF win-x64 单独编译零警告零错误。npm run build 预检因协议目录已有清单外 VirtualDesktop.Android.dll 停止。

### WPF 与 Android 独立桌面

- ✅ [2026-12-27] 在「转发 → 局域网直连」和「公网」的设备卡片中接入 [Linux X11 与 Windows 独立宿主](../../virtual-desktop-server/docs/usage/standalone-desktop.md)。沿用工作台、权限提示和返回来源页，保留原版、插件及仅转发入口。
  - `src/Shared/Desktop*.cs`、`OriginalTunnelClient.cs` 和 `PluginSessionClient.cs` 增加同一连接的 H.264、Opus、fMP4、屏幕选择、状态回执及附带转发。旧项目单独链接隧道源文件时不需要视频接收器。WPF 和 Android 在授权后可重连至同一设备并切换直达或中转。
  - [联验记录](self-test.md)包括 Note8 两轮局域网只读播放、横竖屏和断开返回，另有 WPF 隔离窗口 46 项及 83 条输入消息。生成本地 WPF `407b323c9d5d`、Android 常规 Debug 包，未改变公网或备份目录的分发版本。
- ✅ [2026-12-27] 修复 `D3D11VideoHost.cs` 在 Ctrl 组合点击时重复切换焦点引起的提前释放。继续处理实际失焦，新增 `tests/DesktopWindowSmoke` 和 `check-native-input.cjs` 联合检查。工作台网页回归分别等待进入和退出画中画的释放消息。

### WPF 与 Android 客户端分发

- ✅ [2026-12-27] 将支持小窗输入及等比缩放的 WPF 和支持公网直达重试的 Android APK 同步到 `arch0` 的 `withplugin/AASC/Tools`、本地 `build/virtual-desktop` 和公网下载目录。更新[分发清单](https://c.aasc.us/mnt/virtual-desktop/manifest.json)，保留旧版备份，未更改 Streamer、Relay 和网页文件。
  - WPF `458fcc322bf5` 更新 `NativeWpf/client` 和 `latest.txt`，逐项校验 `native-manifest.json` 的 596 个文件。公网同步 `Client.Wpf.exe`、`Client.Wpf.dll` 和 `virtual-desktop-client-wpf-win-x64.zip`（87,840,288 字节，SHA-256 `8bd0d06c1b3bfe1677171394e93727d0cc01b5eb5ac4a71593eed0b8df3cfcdf`）。
  - Android arm64 Release 更新 `AndroidClient/virtual-desktop-client-v4.apk`、`package.json` 和公网 `virtual-desktop-client-android-arm64.apk`（30,920,843 字节，SHA-256 `845440c6fd47cce13efd6279a7ee557976f2734284b5b0a86ddc6a95c838cf3d`）。下载包通过签名及 16 KB 对齐检查，证书指纹与前版一致。版本仍为 `0.4`（`versionCode 4`），已安装 v4 的用户需手动下载覆盖安装。
  - 从 `https://c.aasc.us/mnt/virtual-desktop/` 和客户端内置的 HTTP 地址分别下载 ZIP、APK、EXE、DLL 与清单，大小及 SHA-256 全部一致。HTTPS 压缩包内的 596 个文件及清单与备份逐字节一致。使用带更新检查的前一构建和新构建读取两份公网清单，前者识别 WPF 更新，后者未重复提示。

### WPF 可操作小窗

- ✅ [2026-12-27] 修复无边框小窗无法操作远端的问题。画面内的双击、拖动、滚轮、键盘、普通 Esc、中文和手柄沿用工作台输入规则。拖上沿中央移动，双击该处或按 F11 还原。其余边角随视频宽高比缩放，远端画幅变化时跟随适配。Android 系统画中画保持原样。
  - `NativeVideoWindow.Small.cs`、`SmallWindowGeometry.cs`、`Media/D3D11VideoHost.cs`、`NativeVideoWindow.Navigation.cs` 和 `NativeVideoWindow.xaml.cs` 统一鼠标区域、窗口尺寸和还原。输入、外设、会话工具与 XAML 同步更新，保留只读、失焦释放和剪贴板保护，拦截还原后的 F11 重复消息。
  - [自测](self-test.md)覆盖 77,280 次尺寸计算、隔离桌面的真实鼠标路径、回环插件收到的 39 条输入和 5 次会话结束。`npm test`、`test:input`、`test:key-mapping`、`test:ui`、`package:native` 通过。Windows 实机混合 DPI、硬件解码、输入法与实体手柄仍需联验。

### Android 与 WPF 公网连接

- ✅ [2026-12-27] 修复 Android 已绑定电脑从「公网」连接时没有启用直达重试的问题。用户未允许中转时，收到有效应答后若 ICE 一直未通，最多再连同一台电脑一次。第二次失败显示轮次和中转设置入口。
  - `android/MainActivity.cs` 固定本次中转选择。`src/Shared/OriginalTunnelClient.cs` 统一处理超时、本地失败和宿主先报错。已启用中转时按授权尝试 TURN/UDP 和目录允许的 TURN/TCP。取消、认证失败或 ICE 已连通都不会触发这类重试。增加轮次、地址族、原因和耗时诊断。参见[设计](design/original-tunnel-client.md#移动网络下的直达重试)、[伪代码](spec/original-tunnel-client.md)、[排查步骤](usage.md#手机用-4g-能看到电脑但直达超时)和[执行记录](task/2026-12-26_移动网络直达重试.md)。
  - [自测](self-test.md)覆盖双 NAT 直达恢复、耗尽、取消、宿主先报失败、授权中转、IPv6 ULA 及 Linux 仅转发。客户端 `npm test` 与 `npm run test:ui` 通过。Android arm64 Release 核对原签名、包名、版本、运行时注册和内置程序集。WPF win-x64 自包含包核对 596 项发布清单、入口逻辑和压缩包。未发布，故障手机的实际 4G 路径仍需实测。
- ✅ [2026-12-26] 在用户授权且 Note8 空闲时补测前一版界面。通过横竖屏工作台、断开返回、连接表单、直接与反向信令及受限 UDP 下的 TCP 中转。手机走有线网，安装的是修复前的独立验证包。已移除验证包，正式版未变。

### 原生客户端 · 导航、横屏与小窗

- ✅ [2026-12-26] WPF 和 Android 统一为“设备、公网、转发”。进入工作台后保留来源，主动断开、连接失败或远端关闭时恢复对应页面。手动切页后保留当前选择。
  - 新增 `src/Shared/ClientNavigation.cs`、`NativeVideoWindow.Navigation.cs` 和 `UnifiedActivity.Navigation.cs`。调整 `NativeVideoWindow.xaml`、`NativeUi.cs` 及两端的设备、公网、账户与转发界面。公网卡片支持按名称、ID 或网关查找、仅看就绪、连接与仅转发，移除操作二次确认。设备快捷键只在对应页面发起本地操作。
  - Android 用内嵌 `PortForwardPage.cs` 替代 `PortForwardActivity.cs`。独立转发在切页时保持，断开后按来源返回。转发和远控共存时避免同组规则重复监听。规则统计刷新只更新文本。
- ✅ [2026-12-26] 横屏将状态、控制中心和工具移到视频右侧，竖屏恢复下方入口。WPF 的 `NativeVideoWindow.Small.cs`、`D3D11VideoHost.cs` 支持无边框观看和本地拖动、缩放及还原。Android 的 `SessionPane.cs`、`MainActivity.cs`、`UnifiedActivity.Video.cs` 和 `SessionWindow.cs` 复用视频表面，画中画只保留画面。
  - 更新 `NavigationChecks.cs`、Android 独立验收探针与 `scripts/test-android-*.cjs`，同步[设计](design/unified-ui.md)、[伪代码](spec/unified-ui.md)、[使用说明](usage.md)及 Linux 宿主接入说明。
  - `npm test` 和 `npm run test:ui` 通过。WPF 在隔离 Wine 中验证横竖布局、小窗命中及五次本机插件连接。验证 596 项 WPF 发布清单和压缩包。Android arm64 Release 与独立验证包均构建通过。Release 保留原包名、版本和签名证书，校验启动注册与 APK 对齐。未部署，Note8 未满足空闲条件，没有安装。实机检查与环境界限见[本轮自测](self-test.md)。

### 仅端口转发

- ✅ [2026-12-26] WPF 与 Android 新增独立局域网入口，可使用离线证书或已绑定目录账号访问 Linux 宿主。
  - 新增 `src/Shared/ForwardOnlyConnection.cs`，更新 `OriginalTunnelClient.cs`、`RelayDirectoryClient.cs`、`NativeVideoWindow.xaml` 及其转发与公网逻辑、`PortForwardActivity.cs`、`UnifiedActivity` 及两个项目引用。复用现有规则与公网路由。
  - WPF Release、Android Debug 编译及 APK 签名验证通过。共享连接通过无公网私网回归，界面实机测试另列[待办](todo.md)。

### 公网目标、视频与剪贴板

- ✅ [2026-12-26] 刷新按 ID 恢复选中行，独立子窗口隔离旧画面。连接中的标题、工作台状态和徽章来自会话快照。日志只附设备名掩码、ID 前八位和随机短会话号。未允许中转时仅对已认证的 ICE 超时重试一次，超时不会自动启用 TURN。无视频但有截图权限时可手动查看静态截图，静态模式释放输入。
  - NativeVideoWindow.PublicRelay.cs、NativeVideoWindow.xaml(.cs)、Ui、Tools、Peripherals、DirectRemoteSession.cs、VideoDiagnostic.cs、OriginalTunnelClient.cs、VideoStartup.cs、ClipboardImageTransfer.cs、DesktopUpdates.cs、RelayDirectoryClient.cs、Android Relay 页面、package-native.cjs 及相关测试项目。
  - 公网第二行刷新后仍选中，待连接、路由、TLS 和发现名称一致。实测先超时再直达，同账号另一路旧客户端的帧数不能归到本次会话。2K 和 4K 合成 PNG 经真实宿主写入再取回，最大 3,032,892 字节，RGB 零差异。40 秒视频为零时仍可取回 1920×1080 单帧。WPF 发布 9dd9fac52d29，583 文件、20 程序集、69 DXBC 校验通过。
  - 工作台底栏徽章在导航隐藏后仍可见。补测拨号锁定、断开恢复、原厂编码器类别及回退标记脱敏。Android arm64 Debug 和 Release 编译通过，未发布。

### Android 构建与启动稳定性

- ✅ [2026-12-26] 修复 `.NET 10 Android Release` 构建打开 APK 即闪退（`java.lang.UnsatisfiedLinkError: No implementation found for boolean ...n_onCreate()`）：在 `android/Client.Android.csproj` 中显式设置 `<AndroidEnableMarshalMethods>false</AndroidEnableMarshalMethods>`，解决 `Release` 默认开启 Marshal Methods 与 `<AndroidLinkMode>None</AndroidLinkMode>` 组合导致 JCW 丢失 `mono.android.Runtime.register(...)` 的问题。
  - 改动：`android/Client.Android.csproj`、`docs/{design/unified-client.md,spec/unified-client.md,task/2026-12-26_修复Android_Release启动闪退.md,todo.md}`。
  - 验证：在 `arch0` 清理 `android/obj/Release` 后重编生产签名 APK（`30,272,618 B`，SHA-256 `ca78eaf3e0a7a2d03e6f02ff83c421d237e68038e3a472c344a0c1ac06aa0475`，`apksigner` 签名指纹 `c83a55a60cb3a85d763c558a41c453bcf1e3d7a997b56f1cfb970daddc198cf6` 不变），核对生成 `ClipboardImageProvider.java` 含 `mono.android.Runtime.register`；同配置隔离测试包（`com.aasc.virtualdesktopclient.validation`）在真机 `192.168.1.6:5555` 安装启动存活（`PID=5227`，`UnifiedActivity` 前台就绪，`logcat -b crash` 为空）后已卸载清理；已同步至 `arch0` `/mnt/AASC/build/virtual-desktop/virtual-desktop-client-android-arm64.apk`、`/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/AndroidClient/virtual-desktop-client-v4.apk`、`E:\native-windows-android-order\virtual-desktop-client-android-arm64.apk` 及公网 `http://120.79.245.103/mnt/virtual-desktop/virtual-desktop-client-android-arm64.apk`（`manifest.json`、HTTP 200、大小与 SHA-256 全部一致）。

### 纯 APK 管理员控制台、普通用户扫码注册与本机 2FA 验证器

- ✅ [2026-12-25] 新增纯 APK（零网页暴露面）Relay 管理员控制台、未绑定 APK 扫管理员注册邀请二维码一步建号与绑定，以及内置本机 RFC 6238 TOTP（6 位 30 秒动态码）验证器卡片；并完成安全与工程加固（复制 2FA 密钥/动态码/恢复码附加 Android 13+ `IS_SENSITIVE` 标记、`OnPause`/`OnDestroy` 自动暂停计时器、已绑定手机拦截注册邀请码、修复 `ClipboardManager` 命名空间歧义）。
  - 改动：`src/Shared/{TotpUtility.cs,RelayAccountStore.cs,RelayDirectoryClient.cs}`、`src/Client.Wpf/Client.Wpf.csproj`、`tests/PluginSessionSmoke/PluginSessionSmoke.csproj`、`android/{Client.Android.csproj,QrScanActivity.cs,UnifiedActivity.cs,UnifiedActivity.Relay.cs,UnifiedActivity.RelayAdmin.cs}`、`docs/{design/original-tunnel-client.md,spec/original-tunnel-client.md}`。
  - 验证：`Client.Wpf` 编译 0 警告 0 错误；`arch0` 编译非 AOT `arm64` 签名 Android APK 0 错误（SHA-256 `c741c6898f010afda3ed5ee105b44a09a51ac8ef77b1f85d9dc47a60ee437e6a`，`apksigner` 签名 `c83a55a6...` 一致），已上传 `c.aasc.us` 公网下载目录并同步至 `arch0` `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/AndroidClient/virtual-desktop-client-v4.apk`。

### Phase 4B：双向 `< 32 MiB` 剪贴板传文件、Android 公网文件 UI 与受控 TCP/UDP 端口转发（含仅转发模式）

- ✅ [2026-12-25] 修复 WPF 远端复制文件回本地时的切窗竞态与回声问题：保持远端窗口前台内默认不自动后台预下载（零闲置流量浪费），在切出窗口（`Deactivated`）且尚无待拉取元数据时发一次轻量 `clipboard.files.get` 探测消除 300 ms 轮询竞态，记录本机刚上传的远端序号 `lastUploadedRemoteClipFileSeq` 避免回拉，并以 `DataObject` 同时写入 `FileDrop` 与 `Preferred DropEffect (COPY)` 到本机剪贴板。
  - 改动：`src/Client.Wpf/NativeVideoWindow.ClipboardFiles.cs`、`docs/spec/original-tunnel-client.md`。
  - 验证：`Client.Wpf` Release 完整包构建通过（版本 `fe3d75d021c7`，`Client.Wpf.dll` SHA-256 `f744014ecd00ad4b...`，`virtual-desktop-client-wpf-win-x64.zip` `87,088,353 B`，SHA-256 `b4587401a53b4133...`），已输出工作区外 `E:\native-windows-android-order-phase4a\Client.Wpf.exe` 并同步至公网下载目录与 `arch0` `withplugin` 离线备份。
- ✅ [2026-12-25] 完成 WPF 双向 `< 32 MiB` `Ctrl+C`/`Ctrl+V` 剪贴板文件复制粘贴、Android 公网原协议界面 SAF 文件收发，以及 WPF / Android 双端受控 TCP + UDP 端口转发（支持宿主机本机及宿主机局域网私网 IP，并新增不占画面与媒体租约的「仅端口转发（无画面）」独立轻量模式）。
  - 改动：`src/Shared/{PortForwardStore.cs,PortForwardManager.cs,OriginalTunnelClient.cs}`（新增本地规则持久化与 TCP/UDP 多路复用管理器，默认仅监听 `127.0.0.1:<localPort>` 并提供可选 `0.0.0.0` 开关；`OriginalTunnelClient` 支持 `EnableForward`/`ForwardOnly`、`forwardChallenge`/`forwardToken` 鉴权、故障隔离挂载 `ForwardTcp`/`ForwardUdp`，`ForwardOnly` 模式不打开原厂 4 路端口与画面、保留 RTT 探针）、`src/Client.Wpf/{Client.Wpf.csproj,Sessions/DirectRemoteSession.cs,NativeVideoWindow.ClipboardFiles.cs,NativeVideoWindow.PortForward.cs,NativeVideoWindow.xaml,NativeVideoWindow.xaml.cs,NativeVideoWindow.PublicRelay.cs,NativeVideoWindow.Tools.cs,NativeVideoWindow.Ui.cs}`（窗口激活按需上传本机 `< 32 MiB` 普通文件、失焦/手动按需拉取远端元数据对应文件并写入 `CF_HDROP`，零闲置流量浪费；「连接公网」页新增「仅端口转发（无画面）」按钮与规则管理面板，控制中心「设备」页同步展示与启停）、`android/{Client.Android.csproj,DirectSession.cs,MainActivity.cs,MainActivity.Files.cs,PortForwardActivity.cs,UnifiedActivity.Relay.cs}`（公网 `MainActivity` 接入 SAF 文件浏览/上传/下载；新增无画面轻量 `PortForwardActivity` 与公网电脑列表「仅转发」入口；正常远控连接亦自动应用已启用转发规则）、`docs/{design/original-tunnel-client.md,spec/original-tunnel-client.md,task/2026-12-25_剪贴板传文件与Phase4B端口转发.md,todo.md}`。
  - 验证：`Client.Wpf` Release 与 `Client.Android`（非 AOT `arm64`）编译均 0 错误；`OriginalPluginInterop --plugin-tunnel-test` **17/17** 与 `--port-forward-test` **13/13** 实链路端到端断言通过；完整 WPF LSFG+69 着色器+20 厂商 DLL 包构建完成（版本 `91e847aca37d`，583 文件，`virtual-desktop-client-wpf-win-x64.zip` `87,087,993` B，SHA-256 `852e21fba6ba0edeb8692ac7cc487656c40bbda6e3227caa0082167b1c2104c2`）；签名 Android APK 构建完成（`30,366,826` B，SHA-256 `2fc22deb500d46134468d1994606c7d31c9acd4e6d610f1baa5b412bca79a56a`，`apksigner` 签名 `c83a55a6...` 一致）；均已上传 `c.aasc.us` 公网下载目录（HTTP 200 与 `manifest.json` 校验一致）并同步至 `arch0` `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。

### Phase 4A：公网模式受控插件通道（中文输入、图文剪贴板、绝对指针与文件收发）

- ✅ [2026-12-25] 为 WPF 与 Android 原协议公网聚合模式接入受控 `Plugin` DataChannel 与 `Relay 短期签发` 辅助插件会话，使公网连接同步支持中文输入法上屏、双向文字与图片剪贴板、绝对指针模式切换、桌面截图、性能监控与文件传输（且辅助通道故障严格隔离，不影响主音视频隧道；向后兼容旧宿主与旧客户端）。
  - 改动：`src/Shared/OriginalTunnelClient.cs`（解析 `gateway.ready.pluginChannel` 并在 `rtc.original.offer` 显式携带 `enablePlugin` 协商第 6 路 `Plugin` DataChannel，本地绑定独立回环代理端口，`WaitForTcpAsync` 仍仅等待四路核心通道，`Plugin` 侧消息/关闭/背压均独立隔离不触发主隧道 `Fail()`）、`src/Client.Wpf/{Sessions/DirectRemoteSession.cs,NativeVideoWindow.xaml.cs,NativeVideoWindow.Tools.cs,NativeVideoWindow.Files.cs,NativeVideoWindow.Ui.cs}`（公网连上后自动通过 `PluginSessionClient.ConnectWithRelayGrantAsync` 接入辅助插件；文件收发折叠面板移出 `PluginDeviceTools` 顶层并在原协议辅助会话模式下免停视频直接收发；按能力解锁截图与性能监控）、`android/{DirectSession.cs,MainActivity.cs}`（隧道建连回调 `TunnelReady` 后自动经 `Plugin` DataChannel 以 Relay 短期签发建立辅助插件会话，恢复手机公网中文软键盘、双向图文剪贴板与绝对指针模式切换）、`docs/{design/original-tunnel-client.md,spec/original-tunnel-client.md,task/2026-12-25_公网隧道插件通道Phase4A.md,todo.md}`。
  - 验证：`Client.Wpf` Release 编译 0 警告 0 错误；`OriginalPluginInterop --plugin-tunnel-test` **17/17** 全链路实网断言通过（中文输入、图文剪贴板、绝对指针模式、128 KiB 文件上传 SHA-256 核验与辅助断连主隧道存活）；完整 WPF LSFG+20 厂商程序集包构建完成（版本 `3c4aab6e8cb0`，583 文件，69 个 DXBC 复检通过，`virtual-desktop-client-wpf-win-x64.zip` `87,061,759` B，SHA-256 `1e65fc456e0d11a898d199eb38ae84fe62eb5429aef1d7a2c375b1e17a503027`，可运行目录 `E:\native-windows-android-order-phase4a\Client.Wpf.exe`）；`arch0` 编译非 AOT `arm64` Android APK 0 警告 0 错误（`31,336,228` B，SHA-256 `5863003092cf9170a789a3281f12437cc0fcd8854b31eb7bed0b03fa20d16028`，`apksigner` 签名 `c83a55a6...` 一致），均已同步至工作区外与 `c.aasc.us` 公网下载目录。

### 构建资源

- ✅ [2026-12-25] 合并远端 69 个 LS1/LSFG 着色器资源（`resources/lsfg/`，`9ba0ba6a`）并在 `arch0` 交叉编译 `aasc-lsfg-native.dll`（`12,761,868` B，SHA-256 `6df51e9610dec2afb2c749dd69dc7bccfc6479ae13cee3429ab86e809257a8a6`），完成含完整 20 个厂商协议程序集、原生帧生成 DLL 与 69 个校验着色器的 WPF 完整打包发布。
  - 产物与校验：包版本 `a0a764913032`（583 文件，`211,840,958` B，0 `.pdb`/0 `WebView2`）；`Client.Wpf.exe` SHA-256 `94652cdf7dd93fe6...`、`Client.Wpf.dll` SHA-256 `be0f4b4d6102a01c...`、`shaders/lsfg/` 69 个 `.dxbc` 复检通过；已输出可运行目录 `E:\native-windows-android-order\` 并通过 UI Automation 冒烟，同步打包上传 `virtual-desktop-client-wpf-win-x64.zip`（`87,057,108` B，SHA-256 `898cadef12d8ffcc0a192fd8260f2d30bfb15ec6eefd42d8c0d8801ad89a4713`）至 `arch0` `/mnt/AASC/build/virtual-desktop/` 与 `c.aasc.us` 公网下载目录。

- ✅ [2026-12-25] WPF 未绑定进入「连接公网」自动展示扫码入网二维码并轮询绑定；WPF 与 Android 双端新增「删除公网电脑」入口（二次确认后经 mTLS 调用 `device.remove` 移除并刷新列表）。
  - 改动：`src/Shared/RelayDirectoryClient.cs`（新增 `RemoveDeviceAsync`、`RelayJoinCreated.ApproveQrSvg` 与 `RelayJoinStatus.GrantPubPem`）、`src/Client.Wpf/{NativeVideoWindow.xaml,NativeVideoWindow.PublicRelay.cs}`、`android/UnifiedActivity.Relay.cs`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`Client.Wpf` Release 0 警告 0 错误并发布至 `E:\native-windows-android-order\Client.Wpf.exe`，UI Automation 确认「删除所选电脑」按钮就绪且默认不回退中转；`arch0` 编译非 AOT `arm64` Android APK 0 错误（`31,328,036` B，SHA-256 `ebf4518f04ed07cdbba417e185d675331c80c24710e0bebb48f69cedb14fc54f`，`apksigner` 证书 `c83a55a6...` 一致），已同步至 `/mnt/AASC/build/virtual-desktop/`、`E:\native-windows-android-order\virtual-desktop-client-android-arm64.apk` 及 `c.aasc.us` 公网下载目录（`manifest.json` 已同步）。
- ✅ [2026-12-24] 修复 Android 扫码批准新设备未弹出 4 位确认码输入框及相机预览拉伸压缩问题。
  - 改动：`src/Shared/RelayAccountStore.cs`（`RelayApproveUri.Code` 改为可选，兼容不含确认码的新版防钓鱼审批码）、`android/UnifiedActivity.Relay.cs`（扫码回调按 `aasc-approve://v1?` / `aasc-bind://v1?` 前缀自动分发；不再因同服域名 `c.aasc.us` 与绑定 IP `120.79.245.103` 不一致阻断弹窗；扫码审批弹窗内置 4 位数字输入框并自动唤起数字键盘）、`android/QrScanActivity.cs`（读取 `SensorOrientation` 与屏幕旋转方向，按等比居中 fit-center 计算 `SurfaceView` 尺寸并在方向变化时重算，消除相机预览压缩变形）、`src/Client.Wpf/NativeVideoWindow.PublicRelay.cs`、`tests/PluginSessionSmoke/TunnelSettingsChecks.cs`、`docs/spec/original-tunnel-client.md`。
  - 验证：WPF 已重新发布至 `E:\native-windows-android-order\Client.Wpf.exe`；`arch0` 编译非 AOT `arm64` Android APK 0 错误（`31,328,036` B，SHA-256 `81c399fa1ce3b8de4ce0abed68ecef89783b655a9a19c0011cea2c79126d213d`，`apksigner` 签名 `c83a55a6...` 一致），已同步至 `/mnt/AASC/build/virtual-desktop/`、`E:\native-windows-android-order\virtual-desktop-client-android-arm64.apk` 及 `c.aasc.us` 公网下载目录。
- ✅ [2026-12-24] 客户端「连接公网」页新增「允许回退 Relay 中转」开关（默认 `false`）与手机扫码审批快速加入 Relay 能力。
  - 改动：`src/Shared/RelayAccountStore.cs`（新增 `RelayApproveUri` 解析与同源 Relay 校验，`RelayAccountProfile.AllowTurnFallback` 默认 `false` 兼容旧版 `profile.json`，新增 `SetAllowTurnFallback`）、`src/Shared/RelayDirectoryClient.cs`（新增 `ApproveJoinAsync`、`CreateJoinRequestAsync`、`PollJoinStatusAsync`、`DeriveHttpEndpoint` 及脱敏错误码中文映射）、`src/Client.Wpf/{NativeVideoWindow.xaml,NativeVideoWindow.PublicRelay.cs,NativeVideoWindow.Ui.cs,NativeVideoWindow.xaml.cs}`（已绑定页新增默认关闭的「允许回退 Relay 中转」复选框并透传 `AllowTurn`；未绑定页新增「生成扫码加入二维码」本地像素渲染、4 位确认码展示、2 秒轮询自动绑定及切页/关闭取消清理）、`android/{QrScanActivity.cs,UnifiedActivity.Relay.cs,MainActivity.cs}`（`QrScanActivity` 支持 `bind`/`approve` 双模式；已绑定页新增默认关闭的「允许回退 Relay 中转」开关与「扫码批准新设备加入」按钮，弹窗核对角色/设备名/4 位确认码后经 mTLS 批准；`MainActivity` 默认 `allowTurn` 改为 `false`）、`tests/PluginSessionSmoke/TunnelSettingsChecks.cs`、`docs/{design,spec}/original-tunnel-client.md`、`docs/task/2026-12-24_回退中转默认关与手机扫码加入Relay.md`、`docs/todo.md`。
  - 验证：`TunnelSettingsChecks`（含旧版 `profile.json` 默认 `false`、`AllowTurnFallback` 持久化、`RelayApproveUri` 与 `/join` 端点派生）通过；`Client.Wpf` Release 编译 0 警告 0 错误并发布至工作区外 `E:\native-windows-android-order\Client.Wpf.exe`；UI Automation 实测「连接公网」页 `PublicAllowTurnCheck` 默认 `Off`（`false`），点击「一键连接所选电脑」在 `AllowTurn=false` 下通过 `udp-direct` 成功直达出画（`H.264 800×1280`、`29–30 FPS`、`RTT 47 ms`、`整帧 347`、`IDR 4`、`呈现 327`、`DXGI 纹理输出`、五通道 `drop=0`）；已在构建机 `arch0` 编译非 AOT `arm64` Android APK（`com.aasc.virtualdesktopclient` v0.4，`31,323,940` B，SHA-256 `53cc44dd456c82fe22a8905b435e33ca4217a89c04a5f6b282cef8b18ada7d87`，`apksigner` 签名证书 `c83a55a6...` 一致，0 错误），已同步至 `/mnt/AASC/build/virtual-desktop/`、`E:\native-windows-android-order\virtual-desktop-client-android-arm64.apk` 与 `c.aasc.us` 公网下载目录（HTTP 200 与 SHA-256 核对一致）。

- ✅ [2026-12-24] 补齐 WPF 原协议打包依赖。
  - 将 `K4os.Compression.LZ4.dll`、`Microsoft.Experimental.Collections.dll`、`Newtonsoft.Json.dll`、`SmartAssembly.Attributes.dll`、`Xenko.Core.IO.dll`、`Xenko.Core.MicroThreading.dll` 和 `Xenko.Core.Shaders.dll` 加入 `artifacts/android-vendor/`，SHA-256 均与本机构建输入一致；在独立目录运行协议准备脚本并通过 `npm run test:protocol`。

- ✅ [2026-12-24] 补齐 Xenko 和 OpenTK 构建程序集。
  - 将 `Xenko.Core.Mathematics.dll`、`Xenko.Graphics.dll`、`Xenko.Rendering.dll`、`Xenko.dll`、`Xenko.Core.dll`、`Xenko.Shaders.dll`、`Xenko.OpenXR.dll`、`Xenko.Core.Serialization.dll`、`Xenko.Games.dll` 和 `OpenTK-1.1.dll` 加入 `artifacts/android-vendor/`；十个文件的 SHA-256 均与本机构建输入一致。

- ✅ [2026-12-24] 补齐原协议构建程序集。
  - 将本机构建输入中的 `VirtualDesktop.Core.dll`、`VirtualDesktop.Interfaces.dll` 和 `VirtualDesktop.Mobile.Shared.dll` 复制至 `artifacts/android-vendor/`，并核对文件与来源的 SHA-256 一致。

- ✅ [2026-12-23] 准备外网 WPF 构建所需的两个协议程序集。
  - 将 `VirtualDesktop.Net.dll` 和 `Xenko.VR.dll` 复制到本机 `artifacts/android-vendor`，SHA-256 均与 `prepare-direct-protocol.cjs` 的版本校验值一致；外网 Windows 机器尚待复制。
- ✅ [2026-12-23] 在 Windows 外网机补齐协议程序集并完成包含程序集的 Windows x64 自包含发布。
  - `prepare:protocol` 通过；完整脚本仅因可选 LSFG 构建缺少 `g++` 停止，直接 Core/WPF 构建与 `artifacts/native-windows-with-protocol` 发布通过。`--direct-test` 返回 0，但尚未执行带真实宿主的工作台公网连接验收。
- ✅ [2026-12-23] 支持 Windows 无 MinGW 的完整客户端构建。
  - `build-lsfg-native.cjs` 增加 MSVC `cl.exe` 路径；没有 C++ 编译器时跳过可选 LSFG DLL，不阻断 WPF 原协议和软件解码发布。`npm run build`、`npm run publish:native` 已通过，最终 `artifacts/native-windows` 包含协议程序集。
- ✅ [2026-12-23] 修复 Relay 绑定身份文件的并发写入拒绝访问。
  - `RelayAccountStore` 使用本机命名互斥、临时文件重试和明确错误分类，兼容旧绑定身份，不删除证书、账号或用户配置。
- ✅ [2026-12-23] 复测确认旧 `Client.Wpf.exe` 仍在后台运行并锁定发布目录；新增“不自动重生成现有有效证书”修复包 `artifacts/native-windows-fixed`，避免进程文件覆盖冲突。
- ✅ [2026-12-23] 增加 Windows PFX `UserKeySet` 失败时的 `EphemeralKeySet` 回退，复用现有 `device.pfx/device.pwd`，发布 `artifacts/native-windows-fixed2`。
- ✅ [2026-12-23] 修复 Windows Schannel mTLS 客户端凭证未识别：Windows 证书加载改用 `UserKeySet | PersistKeySet`，保留现有设备证书和密码文件，发布 `artifacts/native-windows-fixed3`。
- ✅ [2026-12-23] 修复 Relay IP 地址与证书域名 SAN 不一致时的指纹校验错误。
  - 显式叶证书 SHA-256 指纹作为信任锚点时允许 `RemoteCertificateNameMismatch`；同一 Windows PFX WebSocket 独立探针已连通并收到设备列表，发布 `artifacts/native-windows-fixed4`。
- ✅ [2026-12-23] 增加 Relay 刷新阶段脱敏日志，捕获 UI 与独立 Relay 查询差异；诊断包发布到 `artifacts/native-windows-diagnostic`。
- ⚠️ [2026-12-23] 自动 UI Automation 实测确认 WPF 与独立控制台探针的差异：独立探针可列出 2 台设备，但 WPF 的 Schannel 客户端证书路径仍失败；记录 `WebSocketException/Win32Exception` 和 `CryptographicException` 阶段，公网端到端保持进行中。
- ⚠️ [2026-12-23] 参考 Android 生命周期新增 `OpenCertificateSession`（PFX 字节一次加载、会话结束释放并清零），WPF 自动实测仍报 Schannel 客户端凭证未识别；证书生命周期差异已排除，公网验收继续进行中。
- ⚠️ [2026-12-23] 实验独立 Relay Broker：终端直接运行可连接，但从 WPF 子进程启动仍被 Windows 密钥容器拒绝；实验代码已撤回，未改变默认公网路径。
- ✅ [2026-12-23] 按实机对比还原 Relay 证书实验改动，恢复 Windows `UserKeySet` 和原始证书加载路径；后续 Windows x64 测试包改发布到工作区外目录，隔离 artifacts 权限影响。
- ⚠️ [2026-12-23] 工作区外包连接阶段确认原协议依赖包不完整：缺少 `VirtualDesktop.Core.dll`、`VirtualDesktop.Interfaces.dll`、`VirtualDesktop.Mobile.Shared.dll`；恢复完整依赖前置校验，避免进入网络后产生更隐蔽的程序集加载错误。
- ✅ [2026-12-24] 同步完整原协议程序集 `VirtualDesktop.Core.dll`、`VirtualDesktop.Interfaces.dll`、`VirtualDesktop.Mobile.Shared.dll`，并加入固定 SHA-256 版本审计；Windows 发布包包含完整五 DLL 协议集合。
- ✅ [2026-12-24] 补齐厂商协议运行时引用 `SmartAssembly.Attributes, Version=7.3.0.3296`：增加无行为兼容程序集并随 WPF 发布；自动实测返回 2 台同账号电脑、公网就绪 1 台。
- ✅ [2026-12-24] 接入完整 `android-vendor` 目录并改用真实 `SmartAssembly.Attributes.dll`，协议准备和发布包包含 20 个经 SHA-256 审计的厂商程序集；自动实测已进入原协议通道阶段，程序集缺失错误消失。
- ✅ [2026-12-24] 原协议媒体出站水位超时改为仅丢弃 Video/Audio 媒体包，不再因 `媒体通道发送积压超时` 关闭整个会话；Discovery/Control/Input 仍保持严格失败。
- ✅ [2026-12-24] 增加 Input 通道脱敏诊断并完成实机验证：日志显示 Input DataChannel 注册、TCP accept、READY 均正常，未记录输入载荷，也未复现 Input 队列溢出；当前剩余故障为 ICE 关闭且视频负载为 0。
- ⚠️ [2026-12-24] 按 Android 偶发积压场景先在 WPF 尝试媒体容错修复：Video/Audio 入站和出站积压只丢弃媒体包，Video 等待后续关键帧恢复；Input/Control/Discovery 仍不丢包。该包用于公网实机复测，不能据此标记视频端到端完成。
- ✅ [2026-12-24] 接入 Input 1 MiB 带宽测速限流协商并同步修复 Android `DirectSession`（后台消费 `TryMeasureBitrate` + 接入五通道 `Diagnostic` 日志）。
  - 改动：`src/Shared/OriginalTunnelClient.cs`（解析 `gateway.ready.inputBitrateCap`，新增 `EnableInputBitrateCap` 在 `Input` 通道发送 `OPEN(8)` 并在旧宿主/加密流量下自动回退 `OPEN(3)`）、`src/Client.Wpf/Sessions/DirectRemoteSession.cs` 与 `android/DirectSession.cs`（启用 1 MiB 限流协商、后台消费 `TryMeasureBitrate` 完成后再创建 `InputBridge` 并补齐 `Bounds`、立即在 `Messaging` 下发公网码率并启动接收；Android 接入 `Diagnostic` 回调至 `Android.Util.Log` `VDClient`）、`docs/{design,spec}/original-tunnel-client.md`、`docs/task/2026-12-24_WPF五通道诊断与公网黑屏定位.md`、`docs/todo.md`。
  - 验证：`Client.Wpf` Release 编译 0 警告 0 错误并发布至工作区外 `E:\native-windows-android-order\Client.Wpf.exe`；配合旧宿主实测 `turn-udp` 自动回退 `cap=host` 且 `Input` 零溢出（并确认旧宿主发送 6 MB 在 TURN 下触发 10 秒 `original_channel_backpressure`，待宿主部署新版 `BrowserMedia` 后复测 1 MiB 生效）；Android 源码改动待在含 Android workload 的环境出包真机复测。
- ✅ [2026-12-24] 修复 WPF 公网 Relay `udp-direct` 黑屏与 `Input` 队列溢出（接入原厂 `NetDataClient.TryMeasureBitrate` 握手消费 38820 测速流）。
  - 改动：`src/Client.Wpf/Sessions/DirectRemoteSession.cs`（四路本地 TCP READY 后调用 `NetDataClient.TryMeasureBitrate` 完整消费宿主 38820 下发的 6 MB 原厂带宽测速流并绑定取消断开，再初始化 `InputBridge`、执行单次 `StartReceiving`、设置公网码率/帧率并发送 `ForceKeyFrame`；`video.start` 在尚未呈现首帧时补发一次关键帧）、`docs/{design,spec}/original-tunnel-client.md`、`docs/task/2026-12-24_WPF五通道诊断与公网黑屏定位.md`、`docs/todo.md`。
  - 验证：`Client.Wpf` Release 编译 0 警告 0 错误并发布至工作区外 `E:\native-windows-android-order\Client.Wpf.exe`；自动 UI 点击「连接公网」→「一键连接所选电脑」实机通过 `udp-direct` 端到端验收：`Input` 零溢出读完 6,000,000 B（`ok=True`，`bps=2073331`），`video.log` 实测 `FormatChanged · H264 800x1280`、`Video 首包 60843 B`、`Presented`，正常断开时累计 `VideoPayloadBytes = 2,684,899 B`、`整帧 751`、`IDR 2`、`解码输出 751`、`呈现 737`（`29–30 FPS`，`DXGI 纹理输出`，五通道 `drop=0`）；另记录慢速 `turn-udp` 下 6 MB 测速耗时 22.6s 触发宿主 `FIN`，纳入待处理继续验证。
- ✅ [2026-12-24] WPF 新增统一五通道脱敏摘要诊断并锁定公网黑屏根因（暂未宣称视频端到端修复）。
  - 改动：`src/Shared/OriginalTunnelClient.cs`（新增 `IcePathCode` 输出 `udp-direct`/`turn-udp`/`turn-tcp`，记录五通道 `dcId`、本地端口、READY/TCP 相对时间、收发包数与字节、首包/首数据包/最大包长度及最近收包时间，每 2 秒及断开前输出短行摘要）、`src/Client.Wpf/Sessions/DirectRemoteSession.cs`（修复 `StartReceiving` 重复调用，增加端口映射、`ForceKeyFrame` 发送原因及 `Audio` 首包日志）、`docs/{design,spec}/original-tunnel-client.md`、`docs/task/2026-12-24_WPF五通道诊断与公网黑屏定位.md`、`docs/todo.md`。
  - 验证：`npm run prepare:protocol`（20 个程序集）、`Client.Wpf` Release 编译（0 警告 0 错误）并发布至工作区外 `E:\native-windows-android-order\Client.Wpf.exe`；自动 UI 点击「连接公网」→「一键连接所选电脑」实机采集 `video.log`，确认 `udp-direct` 下五通道映射正确、`Input`（38820）收到 `5 B + 5,390,671 B` 原厂 `TryMeasureBitrate` 带宽测速流并因未读取在 `count=331` 溢出断连。

### WPF 公网播放

- ✅ [2026-12-23] 修复断开后旧指标残留、失败原因不可见及首帧补请求过早停止。
  - NativeVideoWindow、DirectRemoteSession、NativePlayback、OriginalTunnelClient 和 VideoDiagnostic 增加分阶段计数与本机轮换日志。NativeVideoSmoke 99 项及协议依赖测试通过，独立编译 0 错误。Windows 公网实机待验。

### 独立「连接公网」页签与手机扫码自动绑定（Phase 3）

- ✅ [2026-12-23] 修复移动网「原协议被宿主拒绝」、修复 WPF 外网无画面并接入音频 64 kbps Opus 实时解压与真实网络码率统计：
  - 改动：`src/Shared/OriginalTunnelClient.cs`（协商期直达收到宿主 `original_ice_disconnected` 时自动转 `IceTimeout` 回退 TURN、回退等待延至 `800 ms`、细化全部宿主拒绝错误码；解析 `audioOpus` 并在 `Audio` 通道 `OPEN_OPUS(6)` 下使用 `Concentus 2.2.3` 解码 10 ms Opus 帧与 `[7, count]` 静音帧还原原厂 `[Int32 1920][PCM]`）、`android/{Client.Android.csproj,DirectSession.cs}`、`src/Client.Wpf/{Sessions/DirectRemoteSession.cs,NativeVideoWindow.Ui.cs,NativeVideoWindow.xaml.cs}`（`StartVideoAsync` 对窗口 `UpdateLayout()` 并确认 `video.VideoHandle != 0` 后再初始化 `NativePlayback`；回环 `hello` 绑定 `127.0.0.1:0`；`OnFormat` 与首帧未到达前每 2 秒自动补发 `RequestKeyframe()`；`Metrics` 显示公网 RTT 且公网页签同步显示失败原因；聚合模式按压缩后真实音频字节统计码率不再虚高 +1.54 Mbps）、`../virtual-desktop-relay/tests/OriginalPluginInterop/OriginalPluginInterop.csproj`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`DiscoverySmoke`（`--local` 与 `192.168.1.61`）、`PluginSessionSmoke`、`OriginalPluginInterop` 构建全项通过；重编非 AOT `arm64` Android APK（`31,939,397` B，SHA-256 `c2b7973a5679313c...`，`apksigner` 证书 `c83a55a6...` 一致，0 错误）与 `Client.Wpf`（`Client.Wpf.dll` `785,920` B，SHA-256 `38ba02756c773735...`，ZIP `93,441,046` B，SHA-256 `4b9ce2c391535429...`）；已全量同步至 `/mnt/AASC/build/virtual-desktop/`（`manifest.json` `f33ee668...`）、公网下载目录（HTTP 200 及 SHA-256 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-23] 方案 1 公网低延迟码率/帧率控流与实时切档：Android `DirectSession` 与 WPF `DirectRemoteSession` 将公网 `UDP 直达` 默认码率收敛至 **`6 Mbps · 30 fps`**、公网 `TURN 中转` 默认收敛至 **`2 Mbps · 30 fps`**（最低支持 **`1 Mbps · 30 fps`**，局域网仍维持 `100 Mbps · 60 fps / Limit 0.17f`），并取消公网可靠有序 SCTP 模式下每 10 秒强刷 `ForceKeyFrame()` 的周期性突发；Android「控制中心 → 画面 / 声音」在聚合模式下新增 `1M / 2M / 4M / 6M / 10M (30fps)` 与 `12M (60fps)` 六档实时切档按钮，无需重连即时生效。
  - 改动：`android/{DirectSession.cs,MainActivity.cs}`、`src/Client.Wpf/Sessions/DirectRemoteSession.cs`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`DiscoverySmoke`（`--local`）与 `PluginSessionSmoke` 全项通过；重编非 AOT `arm64` Android APK（`31,939,397` B，SHA-256 `5acc22d3ff90a4ff...`，`apksigner` 证书 `c83a55a6...` 一致，0 错误）与 `Client.Wpf`（`Client.Wpf.dll` `781,312` B，SHA-256 `a87cd8230d89488e...`，ZIP `86,379,595` B，SHA-256 `40179e9d69fda0ef...`）；已同步更新 `/mnt/AASC/build/virtual-desktop/`（`manifest.json` `c287557b...`）、公网下载目录（HTTP 200 及 SHA-256 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] 针对公网画面变化突发高网络/解码延迟进行端到端优化：`OriginalTunnelClient` 首次建连或通道注册时一次性安全调优客户端 SIPSorcery `SctpDataSender`（`_burstPeriodMilliseconds=2 ms`、`_rtoMinimumMilliseconds=200 ms`、`_rtoInitialMilliseconds=400 ms`、初始 `_congestionWindow=64 KiB`）；Android `DirectSession` 配置 `MediaCodec` 时始终开启 `KeyPriority=0` 并在 Android 11+ 支持机型开启 `KeyLowLatency=1`（配置异常自动 `Reset()` 回退），将解码单调计时点移至 `Stream.ReadExactly` 完整收完帧体之后（不再把网络收帧耗时混算入解码），且 `RenderAsync` 在帧入队后 25 ms 活跃窗口采用 `1 ms` 短等待。
  - 改动：`src/Shared/OriginalTunnelClient.cs`、`android/DirectSession.cs`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`DiscoverySmoke`（`--local` 与 `192.168.1.61`）与 `PluginSessionSmoke` 全项通过；重编非 AOT `arm64` Android APK（`31,935,301` B，SHA-256 `4ed1fb4608572e32...`，`apksigner` 证书 `c83a55a6...` 一致，0 错误，并已安装至 ADB 设备）与 `Client.Wpf`（`Client.Wpf.dll` `780,800` B，SHA-256 `4da1315e9e45fc2f...`，ZIP `86,379,395` B，SHA-256 `275ee69cd4056fe3...`）；已同步更新 `/mnt/AASC/build/virtual-desktop/`（`manifest.json` `543e31f4...`）、公网下载目录（HTTP 200 及 SHA-256 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] APK 新增实时帧延迟、编码、网络 RTT 与解码耗时展示：`OriginalTunnelClient` 根据 `gateway.ready.rttProbe` 在 `Discovery` 通道每秒发送 9 字节 Ping 并用单调时钟计算真实隧道 `TunnelRttMs`；`DirectSession.OnVideo` 读取原协议 `FrameMetadata.EncodeTime` 上报宿主编码耗时；`PerformanceMonitor` 聚合编码/解码/网络指标；`MainActivity` 底部状态栏清晰显示 `帧延迟 ~XX.X ms（编码 X.X · 网络 X.X · 解码 X.X ms）` 与 `网络 RTT XX ms · 码率 X.X Mbps`。
  - 改动：`src/Shared/{OriginalTunnelClient.cs,PerformanceMonitor.cs}`、`android/{DirectSession.cs,MainActivity.cs}`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`DiscoverySmoke` 与 `PluginSessionSmoke` 全项通过；重编非 AOT `arm64` Android APK（`31,935,301` B，SHA-256 `5ea9c6d47a4bc05e...`，`apksigner` 证书 `c83a55a6...` 一致，0 错误）与 `Client.Wpf`（`Client.Wpf.dll` SHA-256 `b6e3c7c23f8bd122...`，ZIP `86,579,541` B，SHA-256 `2e83f19cb3bb7bd5...`）；在 ADB 真机公网 Relay 推流实测底部状态栏实时显示完整分项（如 `帧延迟 ~349.7 ms（编码 8.2 · 网络 326.5 · 解码 15.0 ms）`、`反向信令 · UDP 直达 · 网络 RTT 653 ms`），测试后已清理临时测试设备；全量同步至 `/mnt/AASC/build/virtual-desktop/`（`manifest.json` `271aa9a1...`）、公网下载目录（HTTP 200 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] 公网 NAT 打洞（UDP 直达）低延迟优化：`LocalPeer.ConnectAsync` 建连后显式开启 `NoDelay = true`；`DirectSession` 与 `DirectRemoteSession` 区分局域网（`100 Mbps`）与公网聚合码率（UDP 直达 `16 Mbps`、TURN 中转 `8 Mbps`）防止公网 SCTP 缓冲膨胀；`OriginalTunnelClient` 出站背压水位收紧至 `256 KiB`（保留 `10s` 超时与 `1 ms` 轮询）；Android `DirectSession.RenderAsync` 改为帧提交后由信号量即时唤醒并连续排空就绪输出帧，消除固定 `5 ms` 轮询延迟。
  - 改动：`src/Client.Core/LocalPeer.cs`、`src/Shared/OriginalTunnelClient.cs`、`android/DirectSession.cs`、`src/Client.Wpf/Sessions/DirectRemoteSession.cs`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`DiscoverySmoke` 与 `PluginSessionSmoke` 全项通过；重编非 AOT `arm64` Android APK（`31,935,301` B，SHA-256 `ccf7fb8fd91b9f5f...`，`apksigner` 证书 `c83a55a6...` 一致，0 错误）与 `Client.Wpf`（`Client.Wpf.dll` SHA-256 `db9753812f13cd12...`，ZIP `86,578,816` B，SHA-256 `17cbdffd8e693c97...`），并在 ADB 真机覆盖安装复测出流通过；已同步至 `/mnt/AASC/build/virtual-desktop/`（`manifest.json` `9b72b5f1...`）、公网下载目录（HTTP 200 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] 修复公网 Relay / TURN 推流数秒后因入站队列溢出被强杀（`原协议通道数据过早或积压`）及真实报错被 `A task was canceled.` 掩盖的问题：
  - 改动：`src/Shared/OriginalTunnelClient.cs`（按通道提高有界队列容量：`Video=2048`、`Audio=512`、其余通道 `256`；回环 TCP 启用 `NoDelay` 与 `1 MiB` 发送缓冲；出站背压放宽至 `1 MiB / 10s`；协商阶段直达 ICE 快速 `failed` 且允许中转时自动按 `IceTimeout` 回退 TURN）、`android/DirectSession.cs`（保留聚合断连与接收回调首个真实 `failureReason` 并在 `RunAsync` 优先透出）、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`DiscoverySmoke`（`--local` 全项 + `192.168.1.61`）与 `PluginSessionSmoke` 全项通过；重编非 AOT `arm64` Android APK（`31,931,205` B，SHA-256 `ced69e975903ff0c...`，`apksigner` 证书 `c83a55a6...` 一致，0 错误）与 `Client.Wpf`（`Client.Wpf.dll` SHA-256 `20ac499bc5fd2e6e...`，ZIP `86,578,811` B，SHA-256 `bb317af18d9ac64d...`）；在 ADB 真机（`192.168.1.6:5555`）实测通过公网 Relay（`wss://120.79.245.103/vd-relay/devices`，原厂账号留空自动下发 `dwgx`）连接 `SteamDeck`（`192.168.1.61`），**反向信令 · UDP 直达连续稳定出流 148 秒（791 帧）**，并在线无缝切换至 **纯公网 TURN 中转（UDP 443）持续出流 52+ 帧无断连**；已同步更新 `/mnt/AASC/build/virtual-desktop/`（`manifest.json` SHA-256 `b60c1505...`）、公网下载目录及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/`，全部位置哈希与 HTTP 200 核对一致。
- ✅ [2026-12-22] 修复 Android 客户端在 4G/5G 外网走公网 Relay 聚合模式时报「未找到 Streamer」的问题：将 Android `DirectSession` 聚合分支由原厂 `ComputerDiscoveryClient.FindComputersAsync()`（会强绑 38850、启用广播和枚举 IPv6 多播并在外网网络触发 `SocketException` 静默返回空列表）统一改为 `LocalDiscovery.FindAsync` + 并行 `LocalPeer.ConnectAsync`（与 WPF 保持一致）；`LocalDiscovery.FindAsync` 显式绑定临时源端口（回环目标绑定 `127.0.0.1:0`），并在 8 秒窗口内先同步发送首次请求再最多追加 2 次重发（1.5s / 3s）以适配公网 TURN 延迟；聚合 `hello` UDP 亦显式绑定 `127.0.0.1:0`。
  - 改动：`src/Client.Core/LocalDiscovery.cs`、`android/DirectSession.cs`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`DiscoverySmoke`（`--local` 全部项 + `192.168.1.61` 实测发现）通过、`PluginSessionSmoke` 全项通过；重编非 AOT `arm64` Android APK（`31,931,205` B，SHA-256 `d89804a33e3db880...`，`apksigner` 证书 `c83a55a6...` 一致，0 错误）并在 ADB 真机（`192.168.1.6:5555`）实测出流通过；重新发布 `Client.Wpf`（`Client.Wpf.dll` SHA-256 `b6994edcb0e417fa...`，ZIP `86,578,598` B，SHA-256 `d9b9b9b0e500bd7b...`）；已同步至 `/mnt/AASC/build/virtual-desktop/`（`manifest.json` SHA-256 `2789d834...`）、公网 `c.aasc.us:~/a/virtual-desktop/`（`http://120.79.245.103/mnt/virtual-desktop/`）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/`，全部位置哈希核对一致。
- ✅ [2026-12-21] 实现通过公网 Relay 连接时免填原协议账号：`OriginalTunnelClient` 解析端到端 mTLS `gateway.ready.account` 暴露 `ResolvedAccount`，Android（`DirectSession`、`MainActivity`、`UnifiedActivity.Relay`）与 WPF（`DirectRemoteSession`、`NativeVideoWindow`）公网页签将原厂 Streamer 账户改为可选留空，留空时自动采用宿主下发的原厂账户握手。
  - 改动：`src/Shared/OriginalTunnelClient.cs`、`android/{DirectSession.cs,MainActivity.cs,UnifiedActivity.Relay.cs}`、`src/Client.Wpf/{Sessions/DirectRemoteSession.cs,NativeVideoWindow.xaml,NativeVideoWindow.xaml.cs,NativeVideoWindow.PublicRelay.cs}`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`PluginSessionSmoke` 全通过；重新发布 `Client.Wpf`（`Client.Wpf.dll` SHA-256 `342a05d5...`）部署至 `192.168.1.61`，重编非 AOT `arm64` Android APK（`31,935,301` B，SHA-256 `0d690f8fe31b814d...`，`apksigner` 签名 `c83a55a6...` 一致，0 错误），同步更新 `/mnt/AASC/build/virtual-desktop/` 与公网下载目录。
- ✅ [2026-12-21] 修复 Windows Schannel 拒绝 `X509KeyStorageFlags.EphemeralKeySet` 导致 mTLS 握手报 `0x8009030E` 的问题：`RelayDirectoryClient` 新增跨平台 `TlsKeyStorageFlags`（Windows 走非持久化 `UserKeySet`，Linux/Android 维持 `EphemeralKeySet`），并同步更新 `RelayAccountStore` 与 `NativeVideoWindow.Ui`。
  - 改动：`src/Shared/{RelayDirectoryClient.cs,RelayAccountStore.cs}`、`src/Client.Wpf/NativeVideoWindow.Ui.cs`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`PluginSessionSmoke` 全通过；重新发布 `Client.Wpf`（`Client.Wpf.dll` SHA-256 `960748519bae59b3...`）并部署至 `192.168.1.61` 的 `D:\AASC\Tools\NativeWpf\client`，同步更新 `virtual-desktop-client-wpf-win-x64.zip`（`86,653,269` B，SHA-256 `1982eb0750c75ec0...`）及 `manifest.json` 至公网下载目录。
- ✅ [2026-12-21] 已将最新 `Client.Wpf`（含独立「连接公网」页签）部署至 `192.168.1.61` 的 `D:\AASC\Tools\NativeWpf\client`（原版已备份至 `previous-client`，`Client.Wpf.dll` SHA-256 `e130d9470805a1ec...` 校验一致）。
- ✅ [2026-12-21] 修复 Android 扫码页 [QrScanActivity.cs](../../android/QrScanActivity.cs) 打开摄像头闪退及自动关闭问题：新增 `cameraOpening` 防重入守卫、强引用持有 Camera2 回调、`AcquireLatestImage()` 全程 `try/catch` 与 4 帧缓冲、动态查询 `ScalerStreamConfigurationMap` 支持的 `Yuv420888` 分辨率、改用 API 28+ `SessionConfiguration` + `OutputConfiguration`，并增加 `TRY_HARDER` 与反色解码（兼容黑底终端二维码）。
  - 产物与校验：`virtual-desktop-client-android-arm64.apk`（`31,931,205` B，SHA-256 `62db52e47951977676b891fd3bdc643997b2994039cb98561900f44b26402be5`，`apksigner` 证书 `c83a55a6...` 一致，0 错误），已更新至 `/mnt/AASC/build/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/`（HTTP 200 及 SHA-256 核对一致）。
- ✅ [2026-12-21] 新增共享 `RelayAccountStore`（自动生成私有 ECDSA P-256 本机设备证书、`aasc-bind://v1` 解析与宿主网关指纹 TOFU）；Android APK 新增底部三页签 `设备 | 连接公网 | 远控`、内建 Camera2 + `ZXing.Net` 扫码页 `QrScanActivity`（点击时才申请相机权限）与一键反向聚合自动连接；Windows WPF 新增左侧独立「连接公网」页签，切入时自动刷新同账号公网电脑列表并支持一键连接。
  - 改动：`src/Shared/{RelayAccountStore.cs,RelayDirectoryClient.cs}`、`android/{Client.Android.csproj,Properties/AndroidManifest.xml,QrScanActivity.cs,UnifiedActivity.cs,UnifiedActivity.Relay.cs,MainActivity.cs}`、`src/Client.Wpf/{Client.Wpf.csproj,NativeVideoWindow.xaml,NativeVideoWindow.PublicRelay.cs,NativeVideoWindow.Ui.cs}`、`tests/PluginSessionSmoke/{PluginSessionSmoke.csproj,TunnelSettingsChecks.cs}`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`PluginSessionSmoke`、`publish:native`（win-x64）与 `npm run build:android`（非 AOT `arm64`，0 错误，`apksigner` 证书 `c83a55a6...` 一致）全部通过；同步更新 `/mnt/AASC/build/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 并核对 HTTP 200 及 SHA-256。

### 同域名 443 反代前缀兼容与 Android APK 分发

- ✅ [2026-12-21] 安装独立用户空间 `.NET 10.0.405` + `android` workload（`~/.local/share/vd-client-dotnet`，不修改 `pacman` 管理的系统 SDK），按项目标准 `npm run build:android`（非 AOT JIT，避免 Release Profiled AOT / `libassembly-store.so` 启动闪退）重编含最新 `/vd-relay` 反代前缀与公网 `ca` 校验改动的 `arm64` APK 并覆盖上传至 `https://c.aasc.us/mnt/virtual-desktop/virtual-desktop-client-android-arm64.apk`。
  - 产物与校验：`com.aasc.virtualdesktopclient` v0.4（`versionCode=4`、`31,673,081` B、SHA-256 `6e28b338e6315cf87821fc0454d407c65d64e9a23ad2dd17716d3feedf1c3ea9`、`apksigner` 证书 `c83a55a6...` 一致、0 错误）；已同步本地 `/mnt/AASC/build/virtual-desktop/`、`manifest.json` 与公网下载目录（HTTP 200 及 SHA-256 核对一致）。
- ✅ [2026-12-21] `RelayDirectoryClient`、`TunnelSettings`、`RelayTurnClient`、`RelayWebSocketStream` 统一支持可选单段反代路径前缀（如 `wss://c.aasc.us/vd-relay/devices` 自动派生 `/vd-relay/enroll`、`/vd-relay/rendezvous/controller`、`/vd-relay/rendezvous/ice` 并拒绝非法前缀），重新发布 `Client.Wpf`（win-x64）并同步至 `https://c.aasc.us/mnt/virtual-desktop/`。
  - 改动：`src/Shared/{RelayDirectoryClient.cs,TunnelSettings.cs,RelayTurnClient.cs,RelayWebSocketStream.cs}`、`tests/PluginSessionSmoke/{PluginSessionSmoke.csproj,TunnelSettingsChecks.cs}`、`docs/{design,spec}/original-tunnel-client.md`。
  - 验证：`PluginSessionSmoke` 与 `publish:native` 全部通过；公网 ZIP、单页 HTML 与 APK 的 HTTP 200、字节数和 SHA-256 核对一致。

### 公网域名 CA 证书校验与 2FA 绑定客户端支持

- ✅ [2026-12-21] `RelayDirectoryClient` 与 `TunnelSettings` 按决策 3B 支持公网域名标准 CA 证书校验（`ca` 或留空，纯 IP 仍强制 SHA-256 指纹），并新增 `RelayDirectoryClient.EnrollAsync` 首次 2FA 绑定入口；更新 `Client.Wpf`（win-x64）打包并发布至 `https://c.aasc.us/mnt/virtual-desktop/`。
  - 改动：`src/Shared/RelayDirectoryClient.cs`、`src/Shared/TunnelSettings.cs`、`tests/PluginSessionSmoke/TunnelSettingsChecks.cs`；`PluginSessionSmoke` 与 `publish:native` 通过。

### WebRTC 控制聚合与目录细粒度凭证

- ✅ [2026-12-21] WPF（`RtcVideoReceiver`、`PluginRemoteSession`）与网页（`web/index.html`）接入插件 WebRTC 可靠有序 `control` DataChannel 单一权威控制路径及状态展示，不支持或断开自动回退 WebSocket 并释放输入；`RelayDirectoryClient` 与 `PluginSessionClient` 接入目录 `scopes` 展示与 `plugin.session` 短期凭证挑战认证。
  - 改动：`src/Client.Wpf/Media/RtcVideoReceiver.cs`、`src/Client.Wpf/Sessions/RemoteSession.cs`、`src/Shared/{RelayDirectoryClient.cs,PluginSessionClient.cs}`、`web/index.html` 及相关设计/伪代码/任务文档。
  - 验证：`build:web`、`Client.Core` + `Client.Wpf` 编译、`npm test`、`test:key-mapping`、`test:input`（49 项）、`test:video-options`（34 项）、`test:ui`（`PluginSessionSmoke` + Chromium 4 视口 14 项）及 9 组全量功能回归全部通过。详见[任务记录](task/2026-12-21_WebRTC控制聚合与目录细粒度凭证.md)。
- ✅ [2026-12-21] 发布 `Client.Wpf`（win-x64 自包含）并连同单页网页 `artifacts/web/index.html` 复制到 `/mnt/AASC/build/virtual-desktop/client/`（513 文件，209,411,564 B，SHA-256 见 `/mnt/AASC/build/virtual-desktop/manifest.json`）。

### ADB 真机映射和连续回归

- ✅ [2026-12-15] 在 SM-N9500 验证按键菜单、错误提示、交叠组合、滚轮倍率和宏中断。
  - `UnifiedActivity.MappingDocuments.cs`、`UnifiedActivity.MappingTest.cs`、`UnifiedActivity.cs` 和 `test-android-idle.cjs` 使用独立验收包，修正测试列表的滚动和焦点等待。连续两轮各 73 条键鼠、8 帧触点。详见[真机用例](task/2026-12-15_ADB真机组合键与宏计时.md)。
  - 原协议本机音轨均为有线输出，四组各实写 268800 B，未开启麦克风。历史 Windows 直连失败和收包未知保留原结论。
- ✅ [2026-12-15] 完成当前工作区可执行的本地回归复核。
  - 客户端 11 组中 10 组首轮通过，隔离 Chromium 临时路径过长，缩短后保持原断言通过。文件单项早先超时，后续分别 28、33、21 秒通过。统一短路径后 11/11 连续通过。补充 10/10 通过。16:58 复查原应用、端口、桌面和自然熄屏状态均符合预期。普通包仅检查未安装。未发布。
  - [逐项表](../../../goal/virtual-desktop-uuyc.md)只计 ADB 真机的 Android 结果。系统权限、原厂音画与实际输入、WPF 实窗、异网和相同条件的版本对照仍待验。详见[连续回归](task/2026-12-15_VirtualDesktop连续回归与性能复核.md)。

### Android 剪贴板

- ✅ [2026-12-15] 修复图片重编码后自动回送、切换连接时重复发送远端内容以及意图被当成文字的问题。
  - `android/ClipboardImageProvider.cs`、`UnifiedActivity.cs`、`MainActivity.cs` 共用单次快照、来源标记、逐图地址和错误处理。用户仍可主动发送。读取源图片和输出 PNG 均检查 8 MiB 和尺寸上限。
  - `UnifiedActivity.ClipboardTest.cs`、`UnifiedActivity.IdleTest.cs`、`scripts/test-clipboard.cjs` 和 `scripts/test-android-clipboard.cjs` 使用独立包和 ADB 真机。四轮连接，预期两次文字和一次主动图片，换端零次，测试后核对缓存及端口。详见[真机记录](task/2026-12-15_Android图片剪贴板回送与换端隔离.md)。

### 原协议音频输出

- ✅ [2026-12-15] 独立验收版 `MainActivity.Validation.cs`、`UnifiedActivity.DirectAudioTest.cs`、`test-android-{idle,lan}.cjs` 在音频取样和早退时核对输出类别，兼容旧记录。
  - [SM-N9500 本机明文和加密回环](task/2026-12-15_真机原协议播放输出类型核对.md)各写入 268800 B，播放头均 32640 帧。取样和关闭均报告有线输出。只验证静音回环，不对历史路由和实际出声作推断。

### Android 系统文档

- ✅ [2026-12-15] 扩展 `scripts/test-android-files.cjs` 从当前设备页进入 Android 系统文档选择器，验证取消重选，PNG、MP4 和普通文件实际收发。
  - [专用 Android 9 环境](task/2026-12-15_Android系统文档选取与媒体回读.md) 108385 ms，三项上传和三项下载均已比对摘要和全部字节，回收完成。手机上的独立包另验分类、暂停、取消、失败与恢复。

### Android 文件与原生插件会话

- ✅ [2026-12-15] `UnifiedActivity.cs`、`UnifiedActivity.Files.cs` 按选择请求隔离文档回执，按传输状态筛选并汇总通知。新建目标按截断模式写入。
  - 独立包 `TransferDocumentProvider.Validation.cs`、`UnifiedActivity.DocumentTest.cs`、`UnifiedActivity.DeviceTest.cs` 与自测脚本在真机验证四项文件双向 1139501 B、双任务暂停、取消与续传、旧回执、失败和断线后重选 1 MiB。[测试边界](task/2026-12-15_Android文件选择隔离与多任务回读.md)
- ✅ [2026-12-15] `PluginSessionClient.cs` 和 `PluginSessionSmoke` 修复远端关闭后仍可能发送旧输入释放。真实回环 WebSocket、主动退出和 Android 中断重连通过。[回归记录](task/2026-12-15_插件远端关闭后停止原生业务发送.md)

### 原协议直连

- ✅ [2026-12-15] 修复端口拒绝和取消同时发生时可能错误报告连接失败。
  - `LocalPeer.cs`、`DiscoverySmoke/LocalChecks.cs`。回环测试修改前复现，修改后连续 13 轮共 832 次取消通过。未更改直连目标、握手、密钥或重试时限。

### 真机直连退出

- ✅ [2026-12-15] `DirectSession.cs`、`MainActivity.Validation.cs`、`UnifiedActivity.DirectAudioTest.cs`、`scripts/test-android-{idle,lan}.cjs` 为无首帧退出补充本轮音频统计，只接收可选单轮终止。离线兼容用例和两种本机音频回环退出核对通过。
  - 15:24 与 15:25 两次实际连接提前断开，均未取得完整统计。保留失败记录，真实出声待验。

### 原协议音频

- ✅ [2026-12-15] 独立验收版单列音频连接 TCP 接收、回调总数、拒收、有效样本、实写与播放头，旧回执保留未知。普通包防止空指针进入播放器。
  - `DirectSession.cs`、`MainActivity.Validation.cs`、`UnifiedActivity.DirectAudioTest.cs`、`DiscoverySmoke` 和 Android 验收脚本。真机原协议明文、AES 回环各 140 包，实写各 268800 B。普通包和独立包构建通过。[分段结果](task/2026-12-15_原协议音频通道与播放器分段计数.md)

### Android 方案管理

- ✅ [2026-12-15] 在独立验收包中验证真实管理弹窗、临时文档导出和再导入、编辑保存与撤销。
  - `KeyMappingController.cs`、`UnifiedActivity.{LibraryTest,MappingDocuments,CardTest,IdleTest}.cs`、`MappingDocumentProvider.Validation.cs`、`test-android-idle.cjs`。SM-N9500 通过来源、筛选、损坏保护和删除停用，普通 APK 无测试提供器。选择器回执使用测试文件，详见[实测记录](task/2026-12-15_ADB真机方案弹窗和文档往返.md)。

### Android 协助

- ✅ [2026-12-15] 修复等待授权时取消或失焦可能提前发送释放消息，统一在插件握手完成后初始化界面。
  - `UnifiedActivity.cs`、`UnifiedActivity.IdleTest.cs`、`UnifiedActivity.AssistanceTest.cs`、`scripts/test-android-assistance.cjs` 和 `package.json`。真机 7 轮只批准 1 轮，确认前无业务消息。常规授权、设备页、输入、文件和合成音频复测通过。

### WebRTC 切回直达

- ✅ [2026-12-15] `scripts/media-route-lab.cjs` 在阻断 UDP、自动回退到授权 TCP 后解除限制，沿用控制认证切回直达。分别呈现 26 帧和 46 帧，音视频均有净荷，旧连接和停止后的连接全部关闭。

### 网页视频与设备重试

- ✅ [2026-12-15] 修复生成 WebRTC 请求时无法停止、应答过慢挤占建联时间及旧回执覆盖重试进度。
  - `web/index.html`、`web/modules/media-route.js` 及三个启动和设备脚本。真实 Chromium 的八个超时阶段、授权拒绝、同连接恢复和隔离网络四组通过。

### 原协议真机直连

- ✅ [2026-12-15] 使用 `scripts/test-android-lan.cjs` 和独立版分轮计数复验 Android 9 只收音画的直连与重连。
  - 系统图层实测 66 / 63 帧，确认无位移，两轮有效 PCM 接收及实写均 0 B，声音与同步保持待验。

### 网页协助

- ✅ [2026-12-15] `scripts/test-assistance.cjs` 增加无人确认超时、接待者掉线及重新登录的回环验收。
  - 两轮均由宿主在约 30 秒结束未批准请求，重登未自动开始接待。权限、拒绝、重试、交接和断开通过。真实 Windows 输入回收另验。

### 授权文件与隔离剪贴板

- ✅ [2026-12-15] 在三端设备页增加当前已授权连接的文件入口，网页可按传输状态筛选。
  - `UnifiedActivity.Files.cs`、`NativeVideoWindow.Files.cs`、`web/index.html`、`web/modules/files.*` 和配套自测。真机授权与无授权切换、双向 1 MiB、Chromium 多文件真实落盘、失败回收和重试通过。Windows 窗口仍待实测。
- ✅ [2026-12-15] `test-clipboard.cjs`、`test-browser-clipboard.cjs` 增加 Linux 无桌面 Chromium 的真实接口复测。中文、拒绝恢复、PNG 8 MiB、像素及超限一字节检查通过。

### 原生映射输入

- ✅ [2026-12-15] 修复 Android 和 WPF 删除活动方案后可能自动启用未核对的导入项。
  - `MappingLibrary.cs`、`KeyMappingController.cs`、`MappingPanel.cs`、`UnifiedActivity.LibraryTest.cs` 及 `KeyMappingSmoke`。真机写入失败、删其他项、仅剩外部项和拒绝删除最后一项通过，WPF 构建与共享逻辑通过。

### Android 设备与会话工具

- ✅ [2026-12-15] 增补独立包设备库、快捷列表和引导完成的实际控件验收。
  - `UnifiedActivity.CardTest.cs`、设备及快捷操作入口、`HandleTest`、`test-android-devices.cjs`、`test-android-idle.cjs` 与 `package.json`。真机重复离线恢复、旧版、真实插件重排和占用、引导跳过与完成、三种偏好、旋转通过。保留既有设备库。

### 方案库与设备页

- ✅ [2026-12-15] 修复网页删除当前方案写库失败时意外停用映射。
  - `web/modules/mapping.js`、`scripts/test-web-library.cjs`、`scripts/test-web-mapping.cjs`。实际选择文件、下载、旧方案迁移、编辑、取消、持久化与写入失败恢复通过。
- ✅ [2026-12-15] `test-web-devices.cjs` 和回环测试覆盖设备分组恢复、旧插件、快捷编辑与三种浮钮偏好重开。SM-N9500 复测旋转、双向各 1 MiB、中文输入与暂停续传通过。

### 原协议音频自测

- ✅ [2026-12-15] 增加可区分收包、写入和播放头进度的回环验证。
  - `AudioLoopback.cs`、`ProtocolDependenciesSmoke`、`UnifiedActivity.DirectAudioTest.cs`、`UnifiedActivity.IdleTest.cs` 和 `test-android-idle.cjs`。校验原厂事件，测试版复用私有程序集初始化和正常播放路径，测试轨道静音。
  - 真机原协议明文和 AES 各 140 包，接收及写入均为 268800 B。播放头前进且关闭完成。未连接 Windows，原厂直连零写入仍待有明确音源时复核。

### 跨端方向输入

- ✅ [2026-12-15] 修复自由摇杆图标抢占右半屏和覆盖按键的情况，支持在 Android 控件属性中切换固定与自由摇杆。
  - `MappingRuntime.cs`、`MappingPanel.cs`、`mapping-runtime.js`、`KeyMappingController.Editor.cs` 及对应自测。旧版失败用例在共享运行时和浏览器通过，真机验证 41 条键鼠事件、8 帧触点以及摇杆方向与抢占。
  - `test-android-idle.cjs` 增加自然熄屏临界点等待和复核，`test-android-lan.cjs --check` 覆盖正反例。

### 原生映射和插件平板多点

- ✅ [2026-12-15] 修复新建或编辑其他方案时提前覆盖当前选择的问题。
  - `KeyMappingController.cs`、`MappingPanel.cs`、`MappingPanel.Editor.cs` 分离候选库和当前库。真机回环检查取消不写库、编辑无输入、写失败重试、保存重开、导入隔离及损坏保护，WPF 构建通过。
- ✅ [2026-12-15] 接入授权插件视频的平板多点模式。
  - `TabletInput.cs`、`UnifiedActivity.Tablet.cs`、`NativeVideoWindow.Tablet.cs`、`pointer-modes.js` 绑定本次视频，进入收起工具，退出释放触点。Android 真机回环 8 帧，Chromium 和共享原生端通过插件及记录替身验证。实际 Windows 手势待验。

### WPF 视频接收与会话工具

- ✅ [2026-12-15] 显示视频净荷速率、到达抖动和 RTCP 接收报告，过期及换源清空
  - `RtcVideoHealth.cs`、`RtcVideoReceiver.cs`、`RemoteSession.cs`、`NativeVideoWindow.*`、`MediaRouteSmoke` 和隔离脚本，丢包 0 → 5.47% → 0，双栈收包及 WPF 构建通过。
- ✅ [2026-12-15] `SessionSecurityChecks.cs` 以实际回调核对超时，`test:ui` 与 `test:security` 复验通过。

### ADB 真机聚合联验

- ✅ [2026-12-15] 在含到期授权与暂失处理的版本复验直接、反向、切换及 UDP 受限回退
  - `test:android:original` 和 `docs/self-test.md`。三组错误指纹被拒，六次实际建链和四路半关闭通过，真实异网待验。

### 原协议聚合的短时断连

- ✅ [2026-12-15] 保留已建立的通道直至恢复、底层最终失败或会话授权结束
  - `OriginalTunnelClient.cs` 聚合客户端。仅媒体中断 10.5 秒恢复，持续中断后端口释放，TCP 中转 3900.4 秒四路回声和半关闭通过。

### Android 按键映射验收

- ✅ [2026-12-15] 补齐真机键鼠组合、右键、视角、显隐和功能夹回环
  - `UnifiedActivity.MappingTest.cs`、`UnifiedActivity.DeviceTest.cs`、`test-android-idle.cjs`、`test-android-validation.cjs` 等。Android 9 独立版逐项核对 33 条事件通过，退出保留原映射库状态。

### 会话流量与弱网统计

- ✅ [2026-12-15] 网页同时保留宿主目标与接收统计，Android 根据网络能力提示按量计费
  - `media-health.js`、`web/index.html`、`MeteredNetworkNotice.cs`、两处 Activity 与测试脚本。隔离实测近期丢包 5.2% 后清零，约 50 秒恢复原目标，手机默认网络监听注册及合成状态检查通过。

### 原协议限时配对

- ✅ [2026-12-15] 补齐配对截止和到期释放
  - `RelayDirectoryClient.cs` 和目录互操作测试。目录 14 项、两种地址族互操作与五通道到期释放通过，监听和签名续验截止偏差 3 / 2 ms。

### Android 画面与会话交互

- ✅ [2026-12-15] 修复短时间入组后批注可能晚近三秒消失
  - `UnifiedActivity.Annotations.cs` 改为按最近到期重新排队。`UnifiedActivity.InkTest.cs`、`test-android-ink.cjs` 等经真机和 Chromium 连续两轮实测，五秒截止后 10 ms 内确认消失，原双浏览器脚本通过。
- ✅ [2026-12-15] 区分已提交画面和渲染时刻
  - `RenderFeedback.cs`、`CodecRenderFeedback.cs`、`DirectSession.cs`、`PluginVideoPlayback.cs` 与状态栏兼容延迟及无时间戳通知。Android 9 真机每轮 224 次通知全为零时刻，图层末两秒分别呈现 49、50 帧。此机严格渲染时间校验未通过。
- ✅ [2026-12-15] 浮钮在失焦时放弃未完成拖动
  - `SessionHandle.cs`、两处 Activity 和独立包验收入口在真机验证引导、三种显隐、吸边、取消与旋转复原。

### Android 键盘和原协议聚合

- ✅ [2026-12-15] 修复中文组合结束漏发、候选编辑误退格及旧连接迟到提交
  - `ImeEditText.cs`、`UnifiedActivity.cs`、`MainActivity.cs` 按输入连接代次处理。独立脚本复现三项问题后在同一真机得到全部 6 个预期提交，退格、回车和长按释放通过。
- ✅ [2026-12-15] 聚合口令在校验之前及离开时清空
  - `Activity.FormTest.cs`、`test-android-form.cjs` 与 `MainActivity.cs` 在真机验证空地址、反向开关、无效指纹、未选证书、断开和转后台。

### Android 原协议聚合

- ✅ [2026-12-15] 用 ADB 真机联验双向信令与中转选择
  - `UnifiedActivity.TunnelTest.cs`、`UnifiedActivity.IdleTest.cs` 与 `test-android-tunnel.cjs` 仅在独立测试包使用临时身份。直接、反向、手动中转与恢复、UDP 受限后 TCP 回退通过。

### 授权协助

- ✅ [2026-12-15] 接入本次锁屏选择与临时静音状态
  - `SessionSecurityClient.cs`、`NativeVideoWindow.Security.cs`、`UnifiedActivity.Security.cs`、`web/modules/session-security.*` 和协助面板按委派能力显示，发送失败与迟到响应分开处理。共享原生端、双浏览器和回归脚本通过，真实 Windows 操作待验。

### Android 真机回归

- ✅ [2026-12-15] 补测视频超时恢复、摇杆与宏中断
  - `UnifiedActivity.IdleTest.cs`、`UnifiedActivity.DeviceTest.cs`、`test-android-idle.cjs`、`test-android-validation.cjs` 验证 40130 / 15100 ms 两种超时，原连接 1070 ms 内恢复提交。双向各 1 MiB、摇杆和宏释放通过。
  - `test-android-lan.cjs` 离线核对每轮呈现计数及新旧音频计数格式，`DiscoverySmoke` 通过取消、身份还原和延迟监听。

### ADB 真机映射与传输

- ✅ [2026-12-15] 真机双触点组合键、编辑取消、旋转恢复、临时副屏及文件暂停续传通过。
  - UnifiedActivity.IdleTest、UnifiedActivity.DeviceTest、test-android-idle.cjs、test-android-workflow.cjs 及 package.json。见[真机记录](task/2026-12-15_ADB真机映射旋转与文件联验.md)。

### Android 原协议直连

- ✅ [2026-12-15] 真机通过两次实际发现、四通道、H.264 呈现、释放与重新连接。
  - DirectSession、LocalDiscovery、LocalPeer、MainActivity、Android 工程、DiscoverySmoke 和 ADB 自测。单目标临时 UDP 端口与桌面端相同的建连顺序可出画，音频与宿主实际输入待验。见[详细记录](task/2026-12-15_ADB真机与原协议宿主直连.md)。

### 临时虚拟显示器与文件传输

- ✅ [2026-12-15] 接入会话副屏创建、改尺寸、结束及断开回收。修复创建失败时待恢复标记残留，保护临时屏占用与文件互斥。
  - SessionDisplayClient、UnifiedActivity.Display、NativeVideoWindow.Display、web/modules/session-display、文件面板、PluginSessionSmoke 和 scripts/test-display.cjs。宿主 711 项、授权回环、双浏览器及共享原生端通过，见[验收记录](task/2026-12-15_会话虚拟副屏与文件互斥.md)。

### 临时批注

- ✅ [2026-12-15] 新增显式 `media` 与 `annotate` 委派下的短时批注。可新建、加入、清本人的笔迹及退出，五秒自动过期。回环插件、两个 Chromium 和原生共享会话互传通过。
  - AnnotationSession.cs、UnifiedActivity.Annotations.cs、NativeVideoWindow.Annotations.cs 和 annotations 网页模块。WPF 和 Android 编译通过。

### 聚合进度与播放小窗

- ✅ [2026-12-15] RelayDirectoryClient、OriginalTunnelClient 和两端直连会话报告目录与网关所处阶段。无响应、取消、错证书、双栈、撤权验证通过。
- ✅ [2026-12-15] session-window、clipboard-session、NativeVideoWindow、Android 两活动使小窗暂停双向剪贴板。Chromium 真实画中画连续性、四视口和剪贴板延迟回归通过。

### ADB 真机小窗

- ✅ [2026-12-15] `scripts/test-android-idle.cjs` 按内屏焦点和系统小窗任务还原。Android 9 小窗持续提交 60 帧，屏蔽输入、原连接恢复、退出和回桌面通过。

### 手机主动共享

- ✅ [2026-12-15] 验证 Android 系统录屏授权与主动停止
  - MobileShareActivity、MobileShareService、MobileShareCapture、MobileShareLink、MobileSharing、mobile-sharing 与 test-mobile-sharing。回环单次邀请、密文篡改、Android 9 系统拒绝和真实设备单次确认通过。仅真机授权的合成色块通过浏览器校验，麦克风关闭。

### 接管确认

- ✅ [2026-12-14] 校验旧控制者列表并等待释放后移交
  - Assistance、RemoteGamepadPlugin、assistance.js、PluginSessionClient、AssistanceChecks 和 test-assistance 覆盖取消、列表变化、部分退出与失败。宿主 667 项及回环接管通过。

### 剪贴板与摇杆

- ✅ [2026-12-14] 关联图片请求与当前设备，禁用过期响应
  - ClipboardImageTransfer、两套 Android 活动、NativeVideoWindow、clipboard-session 和 test-clipboard。WPF 防止手动读回触发实时输入。回环权限与并发、浏览器切换和两端构建通过。
- ✅ [2026-12-14] 固定及自由摇杆增加触点反馈
  - MappingRuntime、KeyMappingView、MappingPanel 和 mapping-runtime 修正自由摇杆中心和争抢。共享及网页输入回归通过。手机退出后已按原有计时自然熄屏。

### 手势与真机验收

- ✅ [2026-12-14] 增加显式沉浸、相对与仿真鼠标、灵敏度和手势释放
  - PointerMotion、VideoPointerController、AspectSurfaceView、NativeVideoWindow.Pointer、D3D11VideoHost、pointer-modes 与配套 UI 和回归。共享手势、Chromium 实际锁定与拒绝回退、Windows 构建及 49 项几何检查通过。
- ✅ [2026-12-14] 独立 Android 9 真机验收
  - UnifiedActivity.IdleTest、PluginVideoPlayback 和 test-android-idle 限定测试私有标记和本机回环。实际合成 127 帧跨 5216 ms，音频播放头推进，三种指针、仅观看与退出通过。保留原应用。

### 双栈地址与多网卡

- ✅ [2026-12-14] 支持内网 IPv6 选路并核对实际媒体
  - MediaSourceAddress、TunnelSettings、RelayDirectoryClient、RtcVideoReceiver 和表单按可达路由选择地址，测试覆盖无路由候选、双栈目录、五通道和实际 WebRTC 媒体。Android/WPF 原协议反向会话的切换确认、限频与凭据释放已接入，手动切换隔离回声通过。

### 播放启动阶段

- ✅ [2026-12-14] 区分视频首包与首帧超时并保留插件重试
  - VideoStartup、NativePlayback、NativeVideoWindow、DirectSession、PluginVideoPlayback、UnifiedActivity.Video、video-startup.js 和媒体测试脚本接入。Chromium 在 40003 ms 与 15262 ms 各提示一次后同连接恢复，Android 9 模拟器恢复播放后提交至少 2550 帧。

### 会话媒体选路

- ✅ [2026-12-14] 插件 WebRTC 按连接授权中转并核对实际候选
  - MediaTurnAuthority、MediaRelayInfo、BrowserPeer、RemoteGamepadPlugin、media-route、RtcVideoReceiver 和 MediaRouteSmoke 等接入。修正授权判定早于 v2 初始化导致中转能力缺失的问题。隔离环境通过 Chromium 和 WPF 接收器直达及 UDP/TCP 路径，浏览器主动取消与自动回退通过。

### 快捷应用与辅助唤醒

- ✅ [2026-12-14] 新增独立授权目录、快捷列表顺序、编辑冲突与辅助唤醒
  - `ShortcutCatalog.cs`、`RemoteGamepadPlugin.Shortcuts.cs`、`ShortcutEditor.cs`、三端快捷面板和 `test-shortcuts.cjs`。临时宿主与双页测试通过，未调用真实应用或广播。

### 现场协助

- ✅ [2026-12-14] 增加需现场同意的委派、查看插件控制者与停止共享。真实插件联测验证取消、拒绝、同意、切后台和断开。

### Android 文件专项

- ✅ [2026-12-14] 新增 `scripts/test-android-files.cjs` 与独立模拟器验收。真实插件往返与系统文档写盘通过。

### 授权文件

- ✅ [2026-12-14] 三端增加文件收发、队列、暂停、恢复、摘要和断线清理
  - `FileTransferClient.cs`、`PluginSessionClient.cs`、`UnifiedActivity.Files.cs`、`NativeVideoWindow.Files.cs`、`web/modules/files.*`、`file-digest.js`、`test-files.cjs`。原生共享客户端与 Chromium 对真实插件的回环测试通过。

### Android 会话自测

- ✅ [2026-12-14] 完善 `test-android-validation.cjs` 的按钮定位、开关回读与设备记录还原。独立模拟器连续旋转、音画、映射、仅观看、组合键回归通过。

### 设备与连接

- ✅ [2026-12-14] 三端新增本机多设备、伙伴备注、收藏、最近、单目标状态刷新与取消连接
  - `DeviceLibrary.cs`、`UnifiedActivity.Devices.cs`、`NativeVideoWindow.Devices.cs`、`devices.js` 及会话和自测。WPF、Android 测试版构建、共享存储和 Chromium 双目标回归通过。

### 会话控制

- ✅ [2026-12-14] 增加按边缘吸附的控制入口、三种显隐策略和本地引导
  - 修改 `SessionTools.cs`、Android 的 `SessionHandle.cs`、WPF 和网页会话模块。网页四视口、共享位置模型、WPF 视频缩放与指针换算测试通过。

### 客户端外设

- ✅ [2026-12-14] 增加三端仅观看、电脑键盘、自定义组合、手柄选择、虚拟布局镜像、振动开关和手柄操作桌面
  - `PeripheralInput.cs`、`ComputerKeyboard.cs`、`GamepadPanel.cs`、`NativeVideoWindow.Peripherals.cs`、`web/modules` 及相应播放器和测试。原生构建、输入模型、Chromium 四视口与模拟双手柄事件通过。

### 聚合会话持续授权

- ✅ [2026-12-14] OriginalTunnelClient 接入宿主持续授权与限时续验。显式要求目录时拒绝无挑战网关，监听中断不降级。独立环境验证降级释放、重连拒绝和五通道回收。

### 网页按键映射

- ✅ [2026-12-14] web/index.html、web/modules 与 scripts/build-web.cjs 支持单页面板、共享方案 JSON、编辑与拖动、组合键、鼠标、方向轮盘、宏、功能夹、临时放大及多指控制。输入按来源合并，页面隐藏或重连清除延迟输入。
  - scripts/test-web-mapping.cjs 和 KeyMappingSmoke 在 Chromium 与 .NET 之间往返验证，既有四视口 test:ui 通过。

### 多方案与 Android 播放稳定性

- ✅ [2026-12-14] Android 与 WPF 共用 KeyMapping、MappingLibrary 和 MappingRuntime。两端可本地管理、导入导出及编辑方案，增加鼠标、滚动、宏、视角、功能夹、辅助键与输入来源管理。WPF 在 D3D11 画面中央放大并换算指针。
  - 更新 Android KeyMappingController、KeyMappingView、WPF MappingPanel、NativeVideoWindow、共享输入和测试。构建、方案、输入、原生媒体与布局测试通过。真实两端交互待验。
- ✅ [2026-12-14] Android PluginVideoPlayback 以有界视频帧队列隔离慢解码，保留可连续解码的帧前缀，等待关键帧恢复。UnifiedActivity 区分不同操作错误、修复断开状态和视频期间重复音频请求。
  - 真实宿主与 Android 模拟器复测不再因积压断开，呈现帧率仍低，具体口径见 self-test。

### 原协议跨 NAT 与授权中转

- ✅ [2026-12-14] OriginalTunnelClient、RelayTurnClient 与 Android/WPF 反向连接选项支持先直达、按授权回退和显示选中路径。
  - 隔离双 NAT 直达、TURN/UDP、TURN/TCP、配额拒绝和切网重连回归通过。原厂音画及真实异网待验。

### Android 反向 Relay 与局域网发现

- ✅ [2026-12-14] Android 设备页可留空宿主 IP 进入聚合表单，反向选择使用网关证书名称与已授权设备身份，原直连和直接聚合仍校验 IPv4。两端共用 TunnelSettings，反向不显示回环 RTT。
  - 改动 UnifiedActivity、MainActivity、NativeVideoWindow.Ui、PerformanceMonitor、共享设置和工程引用，补 PluginSessionSmoke 参数测试。WPF 及 Android Debug 构建、四视口自测、隔离网关及 61 单独发现测试通过。未完成实机播放验收。

### Virtual Desktop 连续执行计划

- ✅ [2026-12-14] 整理 [P0–P7 总计划](../../../goal/virtual-desktop.md) 和 [UU 逐项验收表](../../../goal/virtual-desktop-uuyc.md)，按原清单 75 个编号分别跟踪 Android、WPF、Web，补充断点恢复、阻塞处理与实机验收条件。
  - 同步 design/spec 下的 `uuyc-function-reconstruction.md`、[任务文档](task/2026-12-14_VirtualDesktop连续执行计划.md)、`todo.md` 和 `self-test.md`。客户端冒烟及映射测试、Relay 7 项和 Streamer 446 项检查通过。仅更新计划和记录，Android 反向入口及异网实机验证仍待完成。

### 三端图片双向复制

- ✅ [2026-12-07] 为 WPF、Web 与 Android 三端（含插件模式及原协议辅助通道）新增剪贴板图片双向复制能力（PNG、8 MiB 上限、Binary 帧 `4`、SHA-256 去重）。
  - 共享层：`src/Shared/PluginSessionClient.cs` 新增 `ClipboardImage` 回调（Binary 帧 `4`）与 `SendBinaryAsync`；`src/Client.Wpf/Sessions/RemoteSession.cs` 透传图片回调与二进制发送。
  - WPF：`NativeVideoWindow.xaml`/`xaml.cs`/`Ui.cs`/`Tools.cs` 新增“读取宿主图片 / 发送本机图片”按钮，复用 `WM_CLIPBOARDUPDATE` 与自动双向同步开关，使用 `PngBitmapEncoder`/`PngBitmapDecoder` 与 `Clipboard.SetImage` 双向同步。
  - Web：`web/index.html` 与 `scripts/test-ui.cjs` 新增图片读写/预览/复制按钮，支持 `paste` 事件直接拦截图片转 PNG 发送与 Binary 帧 `4` 预览展示。
  - Android：新增 `android/ClipboardImageProvider.cs`（无第三方依赖 `ContentProvider`），在 `MainActivity.cs` 与 `UnifiedActivity.cs` 接入 `ClipData.NewUri` 写入、剪贴板图片 URI 读取上传及预览。
  - `Client.Core`/`Client.Wpf`/`Client.Android` 全量 0 错误，`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke`、`KeyMappingSmoke` 及 4 视口 UI 回归全部通过；同步 `docs/design/`、`docs/spec/`、`docs/task/` 与 `docs/self-test.md`。
  - 已打包并同步分发目录 `withplugin` 与本机 `61`：WPF `version: d701f7d165ac`（582 文件，`Client.Wpf.dll` SHA-256 `8b8e8d61dd15...`，`install-native-windows.ps1` `passed: true`）、`client-web.html`（`df51d0001cb1...`）、Android Release APK（`35445342` 字节，SHA-256 `8cb11d913cd0...`，`apksigner verify` 证书 `c83a55...` 一致并更新 `package.json`）。

### 连接隔离、聚合隧道与网页快捷键多触点修复

- ✅ [2026-12-06] 修复 WPF 连接握手期间切换模式误发辅助连接、聚合 TCP 单向异常挂死及网页同键双触点互相释放问题。
  - 修改 `src/Client.Wpf/NativeVideoWindow.xaml.cs`（发起连接前快照模式/地址/端口/凭据并立即锁定表单，握手后辅助连接复用同一快照）、`src/Shared/OriginalTunnelClient.cs`（`RunTcp` 使用局部 linked `CancellationTokenSource`，任一方向抛错立即取消另一方向，保留正常 FIN 半关闭继续传输）、`web/index.html`（快捷按键改为 `activePointers` `Set<pointerId>` 追踪，仅最后一个触点抬起才停连发并发 `KeyUp`）与 `scripts/test-ui.cjs`（补充同键双触点回归用例）；同步 `docs/spec/` 与 `docs/self-test.md`。
  - `Client.Core`/`Client.Wpf` Release 0 错误，`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke` 及 4 视口 UI 回归全部通过。

### 网页快捷键释放调查

- ✅ [2026-12-06] 修复网页快捷键失焦、切换工具和断线后连发定时器仍可能重新按下的问题，并消除松键测试等待 WebSocket 的竞态。
  - 更新 `web/index.html` 与 `scripts/test-ui.cjs`；四视口验证普通长按、松键、释放后停止连发及重连，真实远端输入仍待验收。
- ✅ [2026-12-06] 排查网页快捷键测试偶发失败：确认测试未等待 WebSocket 消息，另以本机浏览器四视口复现失焦后释放命令仍被长按 `KeyDown` 覆盖。
  - 该条记录调查时的状态；后续修复见上一条。

### WPF 反向 Relay 入口

- ✅ [2026-12-06] 原协议 UDP 聚合增加显式反向 Relay 选择，宿主无需可直连 IPv4，继续以证书名称及指纹验证网关。
  - 更新 `NativeVideoWindow.xaml`、`NativeVideoWindow.Ui.cs`、`NativeVideoWindow.xaml.cs`，为 `OriginalTunnelClient.cs` 补充 HTTP 引用；WPF Release 与 Android Debug 构建成功。隔离测试以不可解析的证书 DNS 名称验证真实 Relay、宿主网关、假原协议五通道，错误名称、指纹与端口被拒绝；Windows 界面、真实 Streamer 和跨 NAT 尚未实测。

### 原协议反向信令内核

- ✅ [2026-12-06] 增加 Relay 认证字节流及其中独立双向 TLS 的客户端适配，保留原有局域网直接连接。
  - 新增 `RelayWebSocketStream.cs`、扩展 `OriginalTunnelClient.cs`；单命名空间真实 Relay/插件及假原协议服务的五通道、错误网关指纹和撤销联调通过。WPF/Android 用户入口和跨 NAT 实测仍待完成，需重新构建客户端。

### Android 屏幕按键映射

- ✅ [2026-12-06] 在 Android 原协议与插件视频增加本地映射编辑、保存及使用，支持键盘单键、最多四键组合与 WASD 方向摇杆。
  - 新增 `KeyMapping.cs`、`KeyMappingView.cs`、`KeyMappingController.cs` 和 `test:key-mapping`；多触点重叠、实体键盘与映射按键合并、组合释放、摇杆斜向、保存恢复及非法方案测试通过，Android Debug 构建成功。Waydroid 因既有 DNS 端口占用未启动，真实触摸和远端输入尚未验收。

### 原协议 UDP 聚合客户端

- ✅ [2026-12-06] WPF 与 Android 增加独立的原协议 UDP 聚合试验入口，复用原窗口播放；保留原有无需 Relay/STUN 的局域网直接连接。
  - 新增 `OriginalTunnelClient.cs`，更新目录授权、WPF 原协议会话与设备页、Android 原生播放器及证书选择；真实 Relay/插件网关与假原协议服务的认证、发现、四路 TCP、FIN 和释放经隔离网络测试。WPF 构建成功，Android Debug 构建成功；真机与跨 NAT 待验收。
- ✅ [2026-12-06] 调查 `192.168.1.61` 原协议局域网发现：该机可达且插件 HTTP 返回 200，但测试未收到有效发现响应；未重启或修改远端，原因继续排查。

### UU 远程功能还原目标

- ✅ [2026-12-06] 根据用户补充，将 UU 远程功能与交互从调研清单转为持续还原目标，包含键位映射、网络、设备、音视频和文件等已采集功能。
  - 新增 `goal/virtual-desktop-uuyc.md`、客户端 design/spec/task，并更新待办；本次为目标记录，未宣称功能已实现。

### 浏览器 WebRTC ICE 配置

- ✅ [2026-12-06] WPF 固定媒体 UDP 端口表单同步限制为偶数，避免保存 SIPSorcery 无法绑定的奇数端口；WPF Release 构建通过。

- ✅ [2026-12-06] 网页接收宿主的 `network.ice` 权威 STUN 设置并应用于新 WebRTC 会话；断线后清空，旧宿主缺字段时保持空列表。
  - 修改 `web/index.html`、`scripts/test-ui.cjs`，新增相应任务记录并更新 design/spec；`npm run test:ui` 通过四视口、配置广播及重连测试。该测试模拟 PeerConnection，不代表真实外网打洞或原协议适配完成。

### 局域网设备目录与 STUN

- ✅ [2026-12-06] WPF 新增可选证书目录查询与宿主内网 STUN 配置；目录仅提供可见设备及候选地址，连接仍需宿主现有认证。
  - 更新 `NativeVideoWindow`、`PluginSessionClient`、`RtcVideoReceiver`、`RemoteSession`，新增 `RelayDirectoryClient.cs` 与 design/spec。WPF 可设置宿主单会话媒体 UDP 端口；Release 构建、插件会话及 UI 回归和 .NET 证书目录互通通过；Windows 视频及宿主身份绑定仍待验证/实现。

### UU 远程 APK 功能与交互调研

- ✅ [2026-12-05] 解包用户提供的 `uuyc_4.48.2.apk`，整理设备、远控连接、画面、输入、文件、安全、网络及云设备功能，并记录主要交互状态、冲突条件和实机验证边界。
  - 新增 `docs/design/uuyc-apk-functional-interactions.md`、`docs/spec/uuyc-apk-analysis.md` 和任务文档，关联原有 APK 界面参考；资源 17 项与组件 14 项抽查通过，APK 与解包结果不提交 Git。
  - 静态调研后经用户允许将手机从 4.16.1 覆盖升级至 4.48.2，保留应用数据；再连接 SteamDeck 浏览会话引导、控制中心、显示/安全/外设/网络设置和键盘面板，结束本次连接。实际手势、传输及异常分支仍待实机验证。
- ✅ [2026-12-05] 按后续接入 virtual-desktop-client 的目标补充功能采集清单；实机浏览映射方案库、预览、编辑器与控件设置，取消编辑并恢复原开关，浏览文件传输入口时拒绝存储权限。
  - 新增 `docs/design/uuyc-function-collection.md`，按设备、会话、输入、文件、安全及云服务列出功能、证据和待验证事项，并记录客户端代码线索；仅搜集，未改产品功能。
- ✅ [2026-12-05] 补充 UDP 打洞和中转功能采集，核对 APK 原生库、连接状态及项目现有 RTC 候选交换；记录局域网直连不代表公网 NAT 穿透成功，未修改网络实现或访问第三方服务。
  - 新增 `docs/design/uuyc-connectivity-research.md`，扩展功能清单、调研伪代码与待验收范围。
- ✅ [2026-12-05] 补充 UU 网络架构分层，记录信令、WebRTC 相关组件、ICE 打洞、中转、媒体与数据、安全和质量控制证据及未验证边界。
  - 更新 `docs/design/uuyc-connectivity-research.md`、功能清单、调研伪代码、自测记录和任务文档；抽查原生库源码路径与通道字符串，未改网络代码。
- ✅ [2026-12-05] 深入整理 UU 的辅助开机、画面兼容、流量提醒、音频、映射、手柄、文件、终端、手机被控、MuMu 及云设备细项。
  - 新增 `docs/design/uuyc-detailed-feature-research.md`，核对资源键、配置和原生接口并注明条件与待验证边界；更新功能索引、伪代码、任务、待办和自测，不修改客户端功能。
- ✅ [2026-12-05] 复盘 UU 设备页、横屏会话、控制中心、底部键盘、映射方案库和编辑器、文件传输的布局及交互状态。
  - 新增 `docs/design/uuyc-ui-layout-interaction-research.md`，以脱敏线框记录页面层次、实机操作与静态线索，补充待验证场景；不修改客户端或复制私人截图入库。

### 三端文本复制与中文输入转发

- ✅ [2026-12-06] WPF 视频区相对鼠标改为直接复用控制区（`TouchPad`）的增量坐标差值方式，移除 `WM_INPUT`、`ClipCursor` 与 `SetCursorPos` 回中逻辑，完成打包、分发同步与本机 `61` 部署。
  - 修改 `src/Client.Wpf/Media/D3D11VideoHost.cs`（移除 `HideCursor`/`WM_SETCURSOR`，增加 `TrackMouseEvent(TME_LEAVE)` 与 `WM_MOUSELEAVE(0x02A3)` 转发）、`NativeVideoWindow.Input.cs`（移除 `WM_INPUT` 与 `ClipCursor`，按 `relativePoint` 增量发送 `MouseRelative` 并在离开视口/`WM_MOUSELEAVE`/`ReleaseInput` 时重置）、`NativeVideoWindow.xaml.cs`、`NativeVideoWindow.Tools.cs` 及 `docs/spec/text-clipboard-and-ime.md`、`docs/self-test.md`。
  - `Client.Core`/`Client.Wpf` Release 构建（0 错误）、`InputBridgeSmoke`、`UnifiedSmoke` 与 `npm run package:native`（`version: 098b77273bb0`，578 文件）全部通过；同步 `withplugin` 并部署本机 `61`（`install-native-windows.ps1` `passed: true`，`Client.Wpf.dll` SHA-256 `06ab92549d14d5d869b26bd6708b2328b8940e2e60cbce77d7a7d7448d883e67` 一致）。
- ✅ [2026-12-06] 修复 WPF 相对鼠标模式在视频区反复回中跳闪问题，改为 `ClipCursor` 中心 `1×1` 锁定与 `WM_SETCURSOR` 隐藏本地光标，完成打包、分发同步与本机 `61` 部署。
  - 修改 `src/Client.Wpf/Media/D3D11VideoHost.cs`（新增 `HideCursor` 与 `WM_SETCURSOR` 隐藏本地光标）、`NativeVideoWindow.Input.cs`（移除 `SetCursorPos` 回中，改用 `UpdateRelativeCursorLock` 执行 `ClipCursor` 锁定与释放）、`NativeVideoWindow.xaml.cs`（`ReleaseInput`、`LocationChanged`、`SizeChanged` 及时解锁）及 `docs/spec/text-clipboard-and-ime.md`、`docs/self-test.md`。
  - `Client.Core`/`Client.Wpf` Release 构建（0 错误）、`InputBridgeSmoke`、`UnifiedSmoke` 与 `npm run package:native`（`version: 0dd738e8b096`，578 文件）全部通过；同步 `withplugin` 并部署本机 `61`（`install-native-windows.ps1` `passed: true`，`Client.Wpf.dll` SHA-256 `c767df9e4fb8d12fc714472ec06ff1fd850d70a008e6934ddc19977d6e01bbaa` 一致）。
- ✅ [2026-12-06] 修复 WPF 相对鼠标模式在视频区域移动无效的问题，将 `RegisterRawInputDevices`（`WM_INPUT` / `RAWMOUSE`）从子窗口 `D3D11VideoHost` 迁移至顶层窗口 `NativeVideoWindow` `HwndSource`，完成打包、分发同步与本机 `61` 部署。
  - 修改 `src/Client.Wpf/Media/D3D11VideoHost.cs`、`NativeVideoWindow.xaml.cs`、`NativeVideoWindow.Input.cs`、`NativeVideoWindow.Tools.cs` 及 `docs/spec/text-clipboard-and-ime.md`、`docs/self-test.md`；移除未使用的 `relativePoint` 字段与 `D3D11VideoHost` 子窗口 Raw Input 注册，由顶层窗口钩子接收 `WM_INPUT(0x00FF)` 并在视频子窗口持焦点且开启相对模式时转发 `MouseRelative`。
  - `Client.Core`/`Client.Wpf` Release 构建（0 错误）、`InputBridgeSmoke`、`UnifiedSmoke` 与 `npm run package:native`（`version: 4e3913cebeec`，578 文件）全部通过；同步 `withplugin` 并部署本机 `61`（`install-native-windows.ps1` `passed: true`，`Client.Wpf.dll` SHA-256 `117d1fb2fbde85dcd38521d372d8faa5328e172a6c7a1069a0dc9db496a956ee` 一致）。
- ✅ [2026-12-06] 提升三端转发滚轮速度并改为单帧累加防丢步进，完成打包、分发同步与本机 `61` 部署。
  - 修改 `src/Shared/InputBridge.cs`（`scrollY` 累加并限幅 `[-127, 127]`）、`src/Client.Wpf/NativeVideoWindow.Input.cs`、`NativeVideoWindow.Ui.cs`（视频区与控制区每格 `120` 统一映射为 `±15` 并在相对模式下直接转发）、`web/index.html`（`#video` 滚轮改为 `×15` 并在相对模式下跳过绝对坐标）、`android/MainActivity.cs`（鼠标滚轮与 `滚↑`/`滚↓` 按钮统一发送 `±15`）及 `tests/InputBridgeSmoke/Program.cs`；同步 `docs/design/`、`docs/spec/`、`docs/task/` 与 `docs/self-test.md`。
  - 全量构建、冒烟、4 视口 UI 回归与 Android Release 签名通过；同步 `withplugin` 与本机 `61`：WPF `version: 2ded42690085`（578 文件，`Client.Wpf.dll` `efa5f8921fd6...`）、`client-web.html`（`4c65b808f268...`）、Android APK（`28202342` 字节，`402559602b4a...`）及 `remote-gamepad.dll`（`224483fdd2a4...`）。
- ✅ [2026-12-06] 三端新增绝对指针“普通鼠标 / Windows 触屏”切换并修复视频区域相对鼠标模式。
  - 绝对指针切换：WPF（`NativeVideoWindow.xaml`/`Input.cs`/`Tools.cs`/`Ui.cs`）、Web（`web/index.html` `#absolutePointerMode`）与 Android（`MainActivity.cs`/`UnifiedActivity.cs`）在“键盘与鼠标”面板新增“普通鼠标 / Windows 触屏”切换（仅绝对模式启用），接入 `config.set(scope: "input.pointerMode")` 与 `config.current` 权威同步（直连模式经 `auxPlugin` 同步）。
  - 视频区相对鼠标修复：WPF `Media/D3D11VideoHost.cs` 注册前台窗口鼠标原始输入 `WM_INPUT`（`RAWMOUSE`），经 `RawMouseMove` 直接转发硬件相对位移，消除 `WM_MOUSEMOVE` 与 `SetCursorPos` 回中竞态；Web `#video` 响应 `#relative` 复选框，启用 Pointer Lock 并发送 `MouseRelative`。
  - `Client.Core`/`Client.Wpf`（0 错误）、`Client.Android`（0 错误）、`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke` 及 4 视口 Chromium UI 回归（新增 `#absolutePointerMode` 校验）全部通过；同步 `docs/design/`、`docs/spec/`、`docs/task/` 与 `docs/self-test.md`。
  - 已打包并同步分发目录 `withplugin` 与本机 `61`：WPF `version: 8b0aeb12febf`（578 文件，`Client.Wpf.dll` SHA-256 `8133c606b69b...`，`install-native-windows.ps1` `passed: true`）、`client-web.html`（`ff0a140a1708...`）、Android Release APK（`28202342` 字节，`5ffb454736ef...`，`apksigner verify` 通过并更新 `package.json`）。
- ✅ [2026-12-05] 新增三端画面帧延迟显示并修复方向键与扩展导航键转发。
  - 帧延迟显示：WPF（`Media/FrameTiming.cs`、`Media/FragmentedMp4Reader.cs`、`Media/NativePlayback.cs`、`NativeVideoWindow.xaml.cs`）使用单调时钟记录 `接收→呈现` 帧处理延迟、解码耗时与源帧间隔并显示于底部 `Metrics.Text` 与探针报告；Web（`web/index.html`）在 `#rtcMetrics` 展示 WebRTC 增量抖动缓冲/解码/RTT 及 fMP4 缓冲延迟；Android（`android/MainActivity.cs`）在顶部状态栏明确标注单调帧延迟。
  - 方向键/扩展键修复：`Sessions/DirectRemoteSession.cs` 与 `src/Client.Core/Program.cs` 对方向键及 `PgUp/PgDn/End/Home/Ins/Del/Win/Apps/RCtrl/RAlt` 补齐 `0xE000` 扩展扫描码前缀；`Media/D3D11VideoHost.cs` 在 `TranslateAcceleratorCore` 直接派发方向键、导航键与 `Tab` 防止被 WPF 焦点导航截走。
  - `Client.Core`/`Client.Wpf`（0 错误）、`Client.Android`（0 错误）、`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke` 与 4 视口 Chromium UI 回归全部通过；同步 `docs/design/`、`docs/spec/`、`docs/task/` 与 `docs/self-test.md`。
  - 已打包并同步分发目录 `withplugin` 与本机 `61`：WPF `version: 72742c291eab`（578 文件，`Client.Wpf.dll` SHA-256 `94c4d75456a1...`，`install-native-windows.ps1` `passed: true`）、`client-web.html`（`693e0e05609f...`）、Android Release APK（`28198246` 字节，`46d15ce0755b...`，`apksigner verify` 通过并更新 `package.json`）。
- ✅ [2026-12-05] 打包最新 WPF 原生包与 Android Release APK，同步分发目录 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin` 并部署 WPF 到本机 `192.168.1.61`。
  - WPF：`npm run package:native` 产出 `version: 672e584eb184`（578 文件，含 69 个着色器与 15 个直连程序集，`Client.Wpf.dll` SHA-256 `46de65c5977c...`），同步至 `withplugin/AASC/Tools/NativeWpf/client`（原版移至 `previous-client`）、`latest.txt` 与 `client-web.html`（SHA-256 `86f3fa0c96f9...`），并清理临时包目录。
  - Android：`Client.Android` Release APK（`28251494` 字节，SHA-256 `7a575231592f...`，`apksigner verify` 通过且签名证书 `c83a55...` 一致）同步至 `withplugin/AASC/Tools/AndroidClient/virtual-desktop-client-v4.apk` 并更新 `package.json`。
  - 本机 `61`：通过 `install-native-windows.ps1` 部署到 `D:\AASC\Tools\NativeWpf\client`（`passed: true`，578 文件逐项校验通过，旧版轮转至 `previous-client` 并更新桌面快捷方式），`Client.Wpf.dll` SHA-256 与分发目录一致。
- ✅ [2026-12-05] 修复三端中文输入法转发并全面支持键盘与屏幕快捷键长按连发。
  - 共享层：`src/Shared/InputBridge.cs` 在重复 `Key(code, true)` 时重新置位 `KeyStateFlags.Pressed | Down (3)`，并在 `tests/InputBridgeSmoke/Program.cs` 增加长按重武装校验。
  - WPF：`src/Client.Wpf/Media/D3D11VideoHost.cs` 注册独立原生子窗口类（`AascNativeVideoHost`）替代 `"static"`，响应 `WM_GETDLGCODE`、定位 IME 候选框、同步 WPF 键盘焦点、覆写 `TranslateAcceleratorCore`/`TranslateCharCore`/`TabIntoCore`，统一采集 `GCS_RESULTSTR`/`WM_IME_CHAR`/`WM_CHAR`/`WM_UNICHAR` 并做短窗口去重；`NativeVideoWindow.xaml`/`xaml.cs`/`Input.cs`/`Tools.cs`/`Ui.cs` 启用 `TouchPad` IME、增加窗口 `PreviewTextInput` 兜底与 `ImeLiveToggle`（中文上屏即转发），放行非修饰键长按重复并为屏幕快捷键增加 400ms/45ms 连发定时器。
  - Web：`web/index.html` 在 `#workspacePanel` 新增离屏 `<textarea id="imeSink">` 支持画面/触控板聚焦下直接输入法上屏，并为 `#shortcutKeys` 非修饰按键增加 400ms/45ms 长按连发定时器；`scripts/test-ui.cjs` 补充 `#imeSink` 与长按校验。
  - Android：`android/ImeEditText.cs` 补齐 `ClassText`/`NoFullscreen`/`NoExtractUi` 与 `AfterTextChanged`/`DispatchKeyEvent(Multiple)` 捕获；`MainActivity.cs`、`UnifiedActivity.cs`、`NativeUi.cs` 调整 `ime` 为 `2dp×2dp`、放行非修饰实体键长按重复并为屏幕快捷键启用 400ms/45ms 连发。
  - `Client.Core`/`Client.Wpf`（0 错误）、`Client.Android`（0 警告 0 错误）、`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke` 及 4 视口 Chromium UI 测试全部通过；已同步 `docs/design/`、`docs/spec/`、`docs/task/`、`docs/self-test.md` 与 `docs/todo.md`。
- ✅ [2026-12-05] 打包新版 WPF 原生包与 Android APK，同步分发目录 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin` 并部署 WPF 客户端到本机 `192.168.1.61`。
  - `npm run package:native` 生成并验证（578 文件、含 69 个着色器与 15 个直连程序集），已同步固定目录 `withplugin/AASC/Tools/NativeWpf/client`（原版本移至 `previous-client`）、`client-web.html` 与 `latest.txt`；Android `com.aasc.virtualdesktopclient-Signed.apk`（`24593493` 字节，SHA-256 `bd21cb9e7d0a2a0ebf6b4bc1b39fecac39b42333515e52dfc3e8922a7dcf9ef9`，`apksigner verify` 通过且签名证书 `c83a55...` 与旧包一致）已更新到 `withplugin/AASC/Tools/AndroidClient/virtual-desktop-client-v4.apk` 与 `package.json`；清理客户端 `artifacts` 临时包。
  - 已将 WPF 部署到本机固定目录 `D:\AASC\Tools\NativeWpf\client`（逐文件 SHA-256 校验 578 项通过），更新 `D:\AASC\Tools\NativeWpf\latest.txt`（`client/Client.Wpf.exe`）与桌面 `Virtual Desktop Native.lnk` / `Virtual Desktop Unified.lnk` 快捷方式；按历史规则不安装或切换连接手机的 APK。
- ✅ [2026-12-05] 将 [install-native-windows.ps1](../scripts/install-native-windows.ps1) 安装目标从 `$manifest.version`（12 位哈希目录）改为固定目录 `client`（可选 `-Root` 参数），先写入临时 `client.new-*` 校验 578 文件及禁用依赖，再轮转 `previous-client` 并更新 `latest.txt` 与快捷方式；在本机 `61` 通过 PowerShell 解析器检查与实际脚本执行校验（`passed: true`、`destination: D:\AASC\Tools\NativeWpf\client`、`previous: D:\AASC\Tools\NativeWpf\previous-client`）。
- ✅ [2026-12-05] 为 Windows WPF、Web 与 Android 三端（含插件模式及原协议直连模式）接入中文/Unicode 输入转发（`TextInput`）与宿主文本剪贴板双向复制/自动同步能力。
  - 修改 WPF（`Media/D3D11VideoHost.cs`、`NativeVideoWindow.xaml`、`NativeVideoWindow.xaml.cs`、`NativeVideoWindow.Ui.cs`、`NativeVideoWindow.Input.cs`、`NativeVideoWindow.Tools.cs`，接入 `AddClipboardFormatListener` 实时监听本机变化）、Web（`web/index.html`，默认自动订阅并在 `paste`/`focus` 同步宿主）与 Android（`ImeEditText.cs`、`UnifiedActivity.cs`、`MainActivity.cs`，默认开启双向同步并在回到前台时推送变化剪贴板），并扩展 `tests/PluginSessionSmoke/Program.cs` 与 `scripts/test-ui.cjs`。
  - 修复 WPF 与 Web 中文输入法触发 `VK_PROCESSKEY (229)` 报错，支持输入框与视频焦点上屏转发，并在原协议直连模式下使用原协议用户名自动建立后台控制辅助会话；Web 在非 HTTPS 局域网提供 `execCommand('copy')` 回退。
  - `Client.Core`/`Client.Wpf`（0 错误）、`Client.Android`（0 错误）、`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke` 及 4 视口 Chromium UI 自动化测试（`ime-text-input`、`clipboard-sync`）通过；Windows 与 Android 真机输入法上屏、双向剪贴板同步及直连辅助联调待实机验收。

### WPF 低源帧率补足目标帧率

- ✅ [2026-12-05] 支持按相邻源帧时间间隔生成多个不同时间位置的画面，默认尽量补足 60 FPS；保留固定 ×2 且不自动降档。输入恢复时可跳过过时插值，目标调整和停止可中断长区间。
  - `tools/LsfgNative/lsfg-mit.cpp`、`Media/FrameInterpolationScheduler.cs`、`Media/NativeFrameGeneration.cs`、`Media/NativePlayback.cs`、`Media/D3D11VideoHost.cs` 和 `NativeVideoWindow.Enhancement.cs`；原窗口显示、自动读取同目录着色器，不加载 Lossless.dll。
  - 83 项原生视频测试通过；61 GPU 验证 1/4、1/2、3/4 时刻不同，1–30 FPS 回放、固定 ×2、目标切换和 1→30 FPS 恢复通过。插件复测生成 281 帧、压缩丢帧及溢出均为 0，替换待呈现画面 110。显示器实际 FPS、硬件解码及真实游戏仍待验收。
  - 固定分发目录 `NativeWpf/client` 已发行，578 文件及 69 个着色器经校验；原版本保留在 `previous-client`，客户端 artifacts 已清空。


### WPF 目标帧率与固定 ×2 插帧

- ✅ [2026-12-05] 修复 30 FPS 视频误触发自动降载；增加目标输出帧率选择（默认 60 FPS、自动及 30–360 FPS 常见档位），×2 算法不再自动关闭。
  - `Media/NativePlayback.cs`、`Media/LatestFrameQueue.cs`、`Media/VideoSampleQueue.cs`、`Media/FrameGenerationPacer.cs`、`Media/D3D11VideoHost.cs`、`NativeVideoWindow.Enhancement.cs`；解码和呈现分线程，最多三个待呈现采样，压缩队列最多 64 帧/64 MiB，目标按显示刷新周期节奏提交。状态栏区分源呈现、生成提交和解码帧替换。
  - 61 的 30 FPS 普通及三帧突发回放均压缩丢帧和解码帧替换为 0，分别生成 352 帧；60 FPS 输入的 60/30 目标及运行中切换通过。插件回环压缩队列高水位 28、溢出 0、压缩帧丢弃 0、生成 507 帧，输入高于处理预算时替换 432 帧。70 项原生视频测试通过；真实屏幕 FPS、硬件解码与游戏长期表现待验收。
  - 已更新固定分发目录 `NativeWpf/client`，578 文件逐项校验；着色器随包自动加载，客户端 artifacts 已清空。


### WPF 分发目录名称

- ✅ [2026-12-05] 当前分发包使用固定目录 `withplugin/AASC/Tools/NativeWpf/client`，`latest.txt` 指向 `client/Client.Wpf.exe`；578 个文件大小与 SHA-256 验证通过，历史版本保留。


### WPF 插帧卡顿修复

- ✅ [2026-12-05] 修复插帧同步等待导致解码积压及关键帧等待；依输入间隔、显示刷新率和队列自动降载，恢复时清除旧历史，并异步初始化原生 GPU 资源。
  - `Media/FrameGenerationPacer.cs`、`Media/D3D11VideoHost.cs`、`Media/NativePlayback.cs`、`Media/NativeFrameGeneration.cs`；扩展原窗口回放及插件探针和 43 项原生视频自测。
  - 61 的 60 FPS 12 秒回放由 665 丢帧、最长卡顿 1733 ms 改善至 0 丢帧、最长间隔 33.84 ms；30 FPS 720p 插帧与组合均 0 队列丢帧。插件回环 686 源帧、638 生成帧、4 丢帧，真实游戏与物理显示 FPS 待验收。
  - 禁止自动探针覆盖设备偏好；前次 61 探针覆盖的设备记录未找到可恢复副本。发行 `eed6e18ba515` 并校验 578 文件，客户端 artifacts 再次清空。


### WPF 着色器自动加载与分发

- ✅ [2026-12-05] 将用户提取的 LS1/LSFG 着色器放入程序目录 `shaders/lsfg`，界面自动加载，无需手选，也不加载原 Lossless.dll。
  - `NativeVideoWindow.Enhancement.cs`、`NativeVideoWindow.InWindowProbe.cs`、`scripts/package-native.cjs`、`scripts/test-frame-enhancement-windows.cjs`；打包验证并复制 69 个资源及清单。
  - 发行版本 `38ec07d5558d` 已同步 withplugin，578 文件逐一核验大小/SHA-256，并更新 latest；61 三模式自动加载与缺失资源回退测试通过。清空客户端 artifacts，重建所需协议程序集保留在工作区 tmp。


### WPF 原窗口画质增强

- ✅ [2026-12-05] 接入 LSFG 3.1 ×2 和 LS1 原窗口处理，支持单独或组合使用；运行时使用预先提取的着色器，不加载用户 DLL。
  - `tools/LsfgNative/lsfg-mit.cpp`、`Media/NativeFrameGeneration.cs`、`Media/NativeLs1Scaling.cs`、`Media/D3D11VideoHost.cs`、`NativeVideoWindow.Enhancement.cs`；同设备计算与失败回退，尺寸改变重建历史，常规界面不创建独立窗口。
  - 61 原生纹理测试覆盖 LSFG 与 LS1 的 RGBA/BGRA、标准/性能；播放器 LS1、LSFG、组合回放均通过原 HWND/父窗口和停止恢复检查，组合提交 356 个生成帧。显示 FPS、远端游戏与画质仍待独立验收。
  - 新增资源提取/校验及原窗口 Windows 自测命令；Release 打包、资源校验、增强选项、原生视频和 UI 测试及原生 GPU 自测程序交叉编译通过。

### WPF 帧生成与上采样实验接入

- ✅ [2026-12-04] 核对用户Lossless.dll的原生导出、托管调用声明、模式枚举和状态回调，形成独立进程接入方案。
  - 新增frame-enhancement设计/伪代码/任务，更新视频文档入口；未将用户DLL或完整反编译源码加入Git。
- ✅ [2026-12-04] 接入独立LosslessBridge进程、LS1/FSR和固定LSFG ×2开关、精确DLL摘要校验、本机偏好、原生状态及错误回退。
  - 新增tools/LosslessBridge、WPF增强部分、独立/生产界面离线回放、LocalVideoReplay和EnhancementSmoke、Node实机测试脚本及npm命令；修改App、项目引用、播放/输入生命周期。
  - 独立顶层视频窗口临时复用原子HWND，避免主界面提前放大；停止、断线、尺寸/DPI变化恢复，加入视频焦点和系统Ctrl+Alt+F9停止入口。默认关闭，未改变服务端帧序号或APK/网页增强能力。
  - Release与接口自测、49项输入检查通过；桥接子进程强制退出实测自动恢复并继续播放。61基准/各模式原生状态及DXGI/WGC生产窗口恢复通过。实际图像/FPS和鼠标透传未验收：远程截图黑，ETW丢失且无CSV；不宣称30→60已验证。
  - 实验包fb1002fb665b（506文件/195328056字节）同步61及withplugin并逐文件SHA-256校验；用户Lossless.dll不随包分发。

### APK 与网页可变帧率适配

- ✅ [2026-12-04] APK保证单调微秒严格递增并分开统计整帧/切片，网页中转和RTC适配可变帧时间。
  - `MonotonicVideoTimestamp.cs`、`DirectSession.cs`、Android版本4、`Client.Core/Program.cs`、BrowserMedia时钟及对应自测；新增 `test:timestamps:browser`。原生视频35项、BrowserMedia35项、真实100帧H264变速/两秒空档与严格解码通过。
  - 提交前独立暂存快照构建和70项检查通过；封装回归区分启动批处理误差与稳态漂移，正常及人为延迟350ms启动均通过，未改变产品代码。
  - APK0.4与网页配套 `b4ee4f5961f5` 已同步withplugin/61并核对402文件及APK摘要；WPF保持66104fde99ef。APK签名与旧证书一致，未安装手机；61无备份、101未唤醒。
  - 61原协议fMP4/RTC两档与Compute两路共五组15秒短测通过，RTC零呈现丢弃，fMP4仍有丢弃；静态桌面不代表游戏帧率，现场音频和手机未验收。同步设计、伪代码、任务、使用说明、自测与待办。

### 原协议可变帧时钟与诊断

- ✅ [2026-12-03] 原协议按本机单调到达时间生成可变PTS，分别记录完整帧和切片。
  - `VideoArrivalClock.cs`、`DirectRemoteSession.cs`、`NativeVideoWindow.xaml.cs`、`NativeVideoSmoke`；覆盖30FPS、相同/倒退时间和静态长间隔，30项原生视频检查通过。
  - Release客户端 `66104fde99ef` 已同步61及分发目录；配合服务端采集帧序号，原厂/Compute30FPS接收和呈现P50均约34ms，音频正常。到达时间不代表服务端产生时刻或端到端时延；Lossless Scaling集成仍属后续可选工作。

### 三端 Compute 视频与编码设置

- ✅ [2026-12-02] WPF、网页、Android 接入来源、七档分辨率/自定义边界、带宽预算、实际编码统计与显式重开。
  - 新增 Shared/VideoOptions.cs、NativeVideoWindow.VideoOptions.cs、VideoOptionsPanel.cs、UnifiedActivity.Video.cs、PluginVideoPlayback.cs；修改三端界面和项目引用。复用 config.set/config.current 持久化及广播，分组回执、超时/拒绝和旧宿主能力均明确处理，保存不会打断当前视频。
  - Android 插件视频使用共享 fMP4 解析器与 MediaCodec/Surface，8MB 队列、串行停止/重开、销毁释放及可见尺寸裁剪；保留原厂视频入口。APK 0.3/versionCode 3 构建与 v3 签名验证通过，用户要求只构建，未安装或切换 192.168.1.6 当前应用。
  - WPF 6fa1d1c69313、APK 和网页/插件/GPU 包 1.0.0-1e86158c65f3 分发到 withplugin、101 和 61，核对文件摘要；101 WPF 720p 播放、保存保持画面、重开 540p、非法参数与停止断开通过。61 只验证部署，不做性能测试。
  - 共享设置 27 项、原生解析 10 项、网页四视口/七档交互及服务端 315 项通过；新增 test:video-options、test:video-options:windows、test:encoding:browser。实机报告与限制见 self-test.md 和 task/2026-12-02_三端Compute视频与编码设置.md。

### Tools 归入 AASC 数据目录

- ✅ [2026-11-27] 将 `D:\AASC-Tools` 整体迁至 `D:\AASC-Data\Tools`，按要求删除旧目录且不建立联接。
  - 2962 文件、1280933258 字节，复制前后 SHA-256 与目录集合一致；清理源文件前再次核对源/目标摘要。更新插件 JSON、两个桌面快捷方式和四条防火墙程序过滤器。
  - 修改 Client 的 install-native-windows.ps1，以及 Streamer 的 install-browser-media-windows.ps1、install-client-web-windows.ps1、install-unified-windows.ps1、package.json 默认部署/备份路径。
  - 四个 PowerShell 脚本语法与 package.json 校验通过；原生 1920×1080/30 帧/DXGI/音频、WebRTC 1920×1080/音频/控制/截图通过。npm notice 曾使外层任务误报，已独立复核最终状态通过；原 Streamer EXE 摘要保持，配置/快捷方式/防火墙正确，旧目录不存在。
  - 同步 design/spec/task/usage/self-test/todo；完整插件包 API 和辅助组件进一步归入插件版本目录仍在后续待办。


### WPF 压缩单文件发布

- ✅ [2026-11-27] 在不修改运行代码的前提下发布 .NET 10 自包含压缩单文件，EXE 从 174911613 降为 76080172 字节（减少 56.5%）。
  - 使用 PublishSingleFile、IncludeNativeLibrariesForSelfExtract、IncludeAllContentForSelfExtract、EnableCompressionInSingleFile 与无调试符号发布；运行时完整解包，减少的是发布体积，并非展开后的运行时磁盘占用。WPF 当前不支持裁剪，不能按受支持的 NativeAOT 路径发布，参考 https://learn.microsoft.com/en-us/dotnet/core/deploying/trimming/incompatibilities 。
  - 仅压缩且托管程序集内存加载的候选出现媒体启动超时，未提升为当前版本；改为完整解包后，101 原生探针 30 帧、1920×1080、DXGI、音频及退出 0，通过 UIAutomation 认证/监控/截图/视频/控制会话保留回归。
  - 865593238845 安装到 D:\AASC-Tools\NativeWpf 并更新桌面入口、打开主页；清理上一 b1e3cc80d238 与失败的 4e958a324c7b 候选。下载产物 artifacts/releases/virtual-desktop-client-single-compressed-net10-20261127.exe，SHA-256 b3885b2eb42a79e1d31c03caae43ebefd3c9a9a544c4ed10dc8b5f351302d750。仅更新发布日志，产物/运行报告不提交 Git。

### 三端统一布局与原生控件

- ✅ [2026-11-27] 实现设备卡片首页、画面优先工作台和四组可收起控制中心；WPF用XAML，Android用.NET Android View，网页用HTML/CSS，原生入口移除WebView依赖。
  - 改动UnifiedWindow、NativeVideoWindow.xaml/.cs/.Ui.cs、UnifiedActivity、MainActivity、NativeUi、VirtualPadView、两端csproj与web/index.html；共享ClientUi/PluginSessionClient，保留现有播放器和协议，修复截图后过早启动视频及原生切换的媒体释放时序。
  - 新增PluginSessionSmoke、test-ui、package-native、install-native-windows与网页更新脚本，更新原生UIAutomation/WebRTC回归。共享/输入测试、四视口浏览器检查、Host169通过；101原生UI认证/监控/截图后视频/工具切换/停止保留控制/退出0，独立入口30帧1920×1080/DXGI；网页真实H264/Opus/截图/输入/重连，结束工作进程0，原EXE和配置/Token不变。
  - WPF8af2f0111422已安装D:\AASC-Tools\NativeWpf并更新桌面入口，主页已打开；ZIP74339855字节。Android0.2/versionCode2 APK24556629字节，构建与v3签名通过，手机实机测试待空闲。具体SHA、资源命名与验证边界见task/20261127_三端统一界面与远控工作台.md。同步design/spec/usage/self-test/todo和README，产物/凭据不入Git。

### 原生控件界面方案

- ✅ [2026-11-27] 按用户要求将三端共用HTML草案修订为WPF XAML、.NET Android原生View与网页HTML/CSS分别实现统一布局和交互。
  - 更新design/unified-ui.md、design/uuyc-apk-reference.md、spec/unified-ui.md、task/20261127_三端统一界面与远控工作台.md和todo.md；核对当前两端WebView入口、原生播放器与项目依赖。代码范围待确认，未改运行代码或部署，未执行构建/运行测试。

### UU远程APK界面调研

- ✅ [2026-11-27] 完成用户提供的uuyc_4.48.2.apk只读静态分析，确认控制中心/工具自动隐藏、分离输入面板、键盘分区与能力声明结构。
  - 新增design/uuyc-apk-reference.md，同步unified-ui设计/伪代码、任务与待办；仅分析资源与可见代码结构，未运行APK远控会话，未修改本项目运行代码或部署。

### 三端统一界面方案

- ✅ [2026-11-27] 完成长条布局问题核对和UU远程交互调研，形成设备首页、远控工作台、响应式工具与原生画面适配方案。
  - 新增design/unified-ui.md、spec/unified-ui.md及task/20261127_三端统一界面与远控工作台.md，列出共享网页、WPF、Android与自测文件范围；当前待用户确认，尚未修改代码或部署。

### 网页 WebRTC 与现有原生客户端分流

- ✅ [2026-11-27] 按用户最终选择，只将普通网页视频切为 WebRTC H264/Opus；WPF 保留当前播放器，Android 保持现有流程。
  - RemoteGamepad 新增 rtc.offer/answer/ice/state/stop 与能力协商、新 WebRtcBridge；BrowserMedia/BrowserPeer/OpusAudio 使用 SIPSorcery10.0.17/Concentus2.2.3、版本锁与实际许可。复用宿主原协议 fMP4/PCM 出口和现有解析器，视频不重编码；认证/控制/配置/截图/监控/电源仍用原WS，无视频音频保留PCM。服务端Core/DLL/FFmpeg仍保留，未修改SDK、宿主EXE或原生客户端代码。
  - 共享 web/index.html 按普通浏览器/Windows/Android分流；新增组件独立打包/安装与真实媒体测试、npm入口，既有整体打包支持组件目录。211文件91834717字节的3e25971a50e5包已逐项校验并部署到101的D盘，只更新媒体插件与本地browserMediaPath，保留Token、原配置/DLL备份与现有WPF包。
  - 163项宿主检查与19项媒体检查通过；默认Windows Chromium实际1920×1080/77帧、61632音频字节和非零Opus能量、截图/停止/重连/退出通过。39→101真实UDP/DTLS/SRTP收到20帧353655字节，收到的H264另解码验证。网页断开组件为0，原WPF64129e6ed362仍30帧/DXGI/退出0，EXE0441d46b…c4e23a不变。
  - 禁用GPU的测试配置缺少宿主High编码族，未伪装profile或转码；默认环境协商/解码成功。更多浏览器/profile、RTCP PLI/IDR与弱网长时/端到端延迟另列todo。同步design/spec/task/usage/self-test/ref与README，完成项从todo删除；凭据、媒体样本、报告、运行时与厂商二进制不提交Git。


### 端协议分流方案

- ✅ [2026-11-27] 记录用户最新要求：网页使用 WebRTC，WPF 保持原协议方向，Android 现有流程保留；旧的 Windows 一并迁移 WebRTC 草案由最新章节替代。
  - 核对当前 WPF 实际通过插件 WS/fMP4 接宿主码流；已澄清其是否要求原厂四通道直连。更新 design/spec/todo 与分流 task；仅方案核对，未改生产代码、Token、协议或部署，不把 WebRTC 库候选及媒体链路记为已通过。


### Windows 原生播放器与统一令牌

- ✅ [2026-11-27] 实现并部署 .NET 10 WPF 原生 H.264 播放，客户端不再依赖 FFmpeg、厂商 DLL 或 Core。
  - 新增 NativeVideoWindow、PluginSessionClient、Media/FragmentedMp4Reader、MediaFoundationVideoDecoder、D3D11VideoHost、NativePlayback；Client.Wpf.csproj 排除旧 JPEG MainWindow/Core，App 支持 --native 与私有文件测试入口，UnifiedWindow/web 页面通过本地桥交接并保留父插件会话，Android 保持现有原生流程。
  - 修复 Closing 同步重入崩溃、宏块对齐高度 1088 被当作可见高度，以及控制按钮重复状态。14 项拆封检查含真实 1920×1080 宿主流、不同分块 Annex-B 一致；输入/共享字段自测通过（Linux .NET 6 测试用 Major roll-forward，不等于 Core 6 媒体兼容通过）。
  - 101 实际 .NET 10.0.11 连续呈现 30 帧、1920×1080、DXGI 输出、声音输出启动、退出码 0，无外部媒体/WER 子进程。UIAutomation 验证统一页认证→原生出画→正常关闭→父连接保留。482 文件包 64129e6ed362 部署到 D:\AASC-Tools\NativeWpf；桌面 Native/Unified 更新。短测不能代表端到端延迟或长时性能，实体手柄与其他 GPU/编码仍待验证。
  - 发布 ZIP `artifacts/releases/virtual-desktop-native-wpf-net10-win-x64-20261127.zip`，74,896,176 字节，SHA-256 `a6ef0a09d674700dcba804f33b0c6feec6f06b00e27e00060c1b330248e001b7`；二进制与单独摘要文件保留在忽略目录。
  - Token 服务端可自行设置且重启保持，客户端仍只在会话内存使用；服务端取消业务 min/max、保留回环免 Token。服务器当前仍使用原 Streamer、Core 10/厂商协议 DLL 与 FFmpeg 封装，未声称全链路已去依赖。同步 design/spec/task/todo/usage 与自测说明，运行包、ZIP、凭据和报告不入 Git。


### Windows 原生播放方案

- ✅ [2026-11-27] 完成 Windows/Android 现有播放入口核对与 Windows 系统原生播放方案整理。
  - Android 原生入口已使用 MediaCodec/AudioTrack；当前 Windows 旧 MainWindow 仍通过 FFmpeg 转 JPEG。拟新增 .NET 10 插件原生播放器，以现有 H.264/fMP4、Media Foundation 和 D3D11 播放，客户端解码无需厂商 DLL/FFmpeg；服务器现有封装依赖未改变。同步 design/spec/todo/task，代码和部署待范围确认。

### Windows .NET 10 独立发布

- ✅ [2026-11-26] 按用户要求发布 Windows x64 自包含 WPF，WPF 与配套 Core 均包含 .NET 10.0.11；使用 SDK 10.0.111 和临时构建副本，保留仓库 .NET 6 项目配置与既有改动。
  - 产物：`artifacts/releases/virtual-desktop-client-wpf-net10-win-x64-20261126.zip`，122,856,241 字节，SHA-256 `edc19dfd0b8f07e203b3d79ffe2e0ad2b148524ae9eb420d11792abeeb3556bf`；清单 844 项、289,709,648 字节，包版本 `cef3783795b4`。包括完整 Core 10 自包含目录、用户已有协议 DLL、共享网页和现有启动脚本；WebView2 Runtime 仍为窗口运行条件，原生视频入口仍需现有 FFmpeg。
  - 101 上逐项校验大小与摘要，通过 WPF 实际加载 .NET 10、窗口认证/断开，以及包内 Core 10 连续视频、视频中截图和停止测试（347 块、8,309,697 字节）。Windows 副本为 `D:\AASC-Tools\WpfNet10\cef3783795b4\windows\Client.Wpf.exe`；测试结束关闭该测试实例、恢复服务器原配置，Android 和既有桌面入口未变更。
  - 本轮为纯发布与验证，仅更新 changelog；产物、临时构建输入和诊断报告位于忽略的 artifacts，不提交二进制。另核对旧 Sender.Wpf 的 TCP VGM2/VGM3/VGK3 与插件 WebSocket `/session` 不直接兼容，未新增旧客户端适配。

### 独立客户端

- ✅ [2026-11-26] 统一 Windows/Android/网页到共享插件界面，保留原生连续视频入口。
  - 新增 web/index.html、UnifiedWindow、UnifiedActivity、FrameFeedback、WakeOnLan 和实际自测；Core 增加原 Net 程序集限定的本机回环通道、私有标准输入描述、原 H.264/fMP4 封装与宿主流截图；视频期间不重复申请 SDK 音频。令牌只放内存，原生桥限制本地来源和消息，失焦/后台/断线清空控制和震动。
  - Core/WPF 发布、输入/元数据/WOL 检查及 Android 9 构建安装通过。Android 真机共享页认证/桥接、独立截图→视频→再次截图通过；实际协商 1920/2400×1080。Windows 服务端实际键鼠/XInput/震动/音频及 Framework 域验证通过，D 盘已补齐微软签名固定版 WebView2 与统一桌面入口。
  - Linux 原视频可解码出 1920×1080，Chromium 单独 MSE 播放通过；完整组合测试受测试机高 I/O 和浏览器进程退出影响未记通过。物理振动、实际睡眠/网卡 WOL、原厂完整直连兼容矩阵仍待硬件验证；同步 design/spec/task/usage/todo，保留既有直连源码与用户改动。
  - Windows 统一窗口加载共享页面、UIAutomation 填写令牌/认证/断开实测通过；桌面 `Virtual Desktop Unified` 已可使用，新增 `test:unified:client:windows` 可重复回归。

- ✅ [2026-11-26] 比较 Streamer `src.exe` 与当前文件：`src.exe` 为二进制备份，定位 4 处 IL 方法差异和 BAML 汉化脚本；验证跳过视频先连音频或数据通道均超时，详细证据及插件/网页中转待确认方案见 `docs/design/streamer-extension.md`。
- ✅ [2026-11-26] 增加 Android 键盘、常用虚拟按键、双摇杆虚拟手柄、实体键鼠手柄、指针/相对鼠标模式、双指缩放平移；WPF 接入聚焦后的物理键鼠和首个 XInput 手柄。两端显示音视频载荷速率并在断开或失焦时释放输入。真实厂商程序集的帧压缩、键鼠、手柄和释放状态本地集成测试通过，Android 真机连接并显示约 5–7 Mbps；Windows 实际注入效果、中文输入和原生多点触控仍待验证或实现。
- ✅ [2026-11-25] Android 和 WPF 请求 60 FPS，移除 WPF FFmpeg 的 30 FPS 强制滤镜；Android 浮层增加协商编码与本机解码队列平均耗时，WPF 将无法可靠测得的解码耗时标为不可用。Android 9 真机连接实际显示 H.264、约 60.9 FPS、解码队列约 20.9 ms；两端普通构建通过。
- ✅ [2026-11-25] Android 连接后自动隐藏连接栏、等比例显示视频，点击画面切换连接栏，并恢复浅色连接界面；Android 和 WPF 增加提交帧率及 ICMP 网络往返时间。Android 真机实测视频视图为 1920×1080、约 30 FPS、往返 1 ms，连接栏可点击切换；WPF 普通构建通过，Windows 实机待验证。
- ✅ [2026-11-25] 建立直连客户端设计、伪代码和任务文档。
- ✅ [2026-11-25] 增加 Windows 直连实验原型：`src/Client.Core/` 接收视频和音频，`src/Client.Wpf/` 显示画面及播放 PCM；Windows 普通构建通过。核心在 Linux 实际连接 `192.168.1.33`，四个通道建立，协商 H.264 并在约 20 秒内解码出 385 帧；测试期间未收到音频包，Windows 窗口和声音播放仍需实机验证。
- ✅ [2026-11-25] 增加 Android 直连实验原型，调试 APK 普通构建并安装到 Android 9 真机；修复厂商程序集后台保存路径为空引起的闪退。复测成功协商 H.264 1920×1080，用户确认画面和声音正常。构建存在 AudioTrack 旧构造方法弃用警告。


### 本机网页

- ✅ [2026-11-26] 共享网页允许 Streamer 本机 127.0.0.1 留空令牌，增加本机管理页的令牌查看链接；其他地址及嵌入式客户端保留认证。
  - web/index.html 同步插件、WPF 与 Android 资源；服务端仍作最终授权。本机/LAN 的 15 项 Windows 检查和真实浏览器回归通过，Android 构建安装通过。

### Windows 运行时

- ✅ [2026-11-26] WPF 迁移至 .NET 6.0.36 自包含发布并在 101 打开，实际窗口认证/断开和加载模块主版本检查通过。
  - Client.Wpf.csproj、MainWindow.xaml.cs 新增兼容流读取，StreamRead 的短读/截断/取消在真实 .NET 6 通过。Core 的 net6.0 编译通过，但厂商较新系统类型归属导致完整视频失败，仍是进行中任务；暂时保留服务端已验证的视频工作进程，不能将本项记为 Core 完整迁移完成。
  - 用户追加 WPF/网页去 FFmpeg 和去 Virtual Desktop 依赖，范围澄清中；尚未实施新的解码链路。同步 design/spec/task/todo/usage，构建产物与诊断探针精确忽略，不入 Git。

### 客户端依赖核对

- ✅ [2026-11-26] 在 101 完成同一套 Android 协议 DLL 的 Windows 运行时对照实测：原工作进程视频/截图通过，Core 6 加密通道失败；真实 6.0.36 探针定位 Aes 类型归属不同，完整 Core 6 兼容仍待处理。
  - 四库摘要与来源一致；原始字节恢复配置后，视频/截图/停止再次通过（1058 块、29,602,731 字节）。同步 design/spec/todo/task/usage；仅测试、诊断与文档更新，厂商文件、宿主 EXE 与 Android 未变更，临时凭据已删除。
- ✅ [2026-11-26] 核对四个 VirtualDesktop 协议相关 DLL 的实际文件类型为 Mono/.NET 托管程序集，说明其协议部分已在 Windows .NET 10 复用；Android 平台 API/原生库与 .NET 6 运行时兼容需分别判断。同步 design/spec/todo，本轮未修改实现或重新部署。
- [2026-11-26] 核对 Android 项目资源与 DirectSession：原生直连也使用厂商 DLL 处理发现/握手/原协议，解码由系统 MediaCodec 承担，不使用 FFmpeg；默认插件页面无直接 DLL 加载，但服务端桥接仍有厂商依赖。本轮仅核对并同步文档，未实施去依赖代码。

### Windows 下载入口核对

- [2026-11-26] 根据“下载当前版本 Windows 客户端并放入工程”核对官方入口：vrdesktop.net 的免费 Windows EXE 为 VirtualDesktop.Streamer.Setup.exe；Windows Virtual Desktop Classic 客户端由官方链接指向 Steam app/382110。已向用户区分官方 Streamer、Steam Classic 与当前自研 WPF 发布包，等待明确目标后再下载，尚未新增下载文件或修改代码。纯资源获取操作仅更新本变更日志。

- [2026-11-26] 核对用户提到的 VirtualDesktop.Setup.exe：现有文件位于旧 Streamer 目录，大小 4,775,448 字节，PE 描述 Virtual Desktop Setup，内部版本 1.18.58.0；不能据此文件名判定为完整 Windows 客户端。官网公开 Windows 安装下载仍为 VirtualDesktop.Streamer.Setup.exe，PC/Classic 官方入口指向 Steam。本轮仅核对文件身份，未下载或运行安装程序。

### Windows Classic 本地资源入工程

- ✅ [2026-11-26] 用户提供路径后定位实际目录 `/mnt/Virtual Desktop`，完整复制到 `artifacts/vendor/virtual-desktop-classic-1.18.42.0/`，保留来源。
  - 592 个文件、743,432,511 字节；全部逐文件 SHA-256 与源目录相同。主程序 `Virtual Desktop.exe` 的文件版本 1.18.42.0，Steam app ID 382110；这是用户提供的本地版本，不声称为官方当前最新版。
  - 主程序 SHA-256 `d786822598590ed21e6b9a0485eebc2e20afda484401bc6fc745d68d6b542238`；同级 `virtual-desktop-classic-1.18.42.0.manifest.json` 记录来源、目标、大小及全部摘要。二进制与清单位于既有 artifacts 忽略范围；未运行或安装，没有修改代码。本项为纯资源同步，仅更新 changelog。

### 浏览器协议转发评估

- [2026-11-26] 记录插件转 WebRTC 的待确认方案：宿主 H.264 在协商兼容时只封 RTP、PCM 转 Opus，DataChannel 控制/震动，复用 WS 认证和远端配置；客户端去厂商 DLL/FFmpeg，无 Linux 中转。真实 Chromium HTTP LAN 的接收端 createOffer 已包含 H.264/Opus/DataChannel；尚未实现宿主端 WebRTC。

### Classic 运行核对

- [2026-11-26] 将已校验的 592 个 Classic 文件复制到 101 的 D 盘独立目录试运行；主程序曾存活并自动启动 Setup 子程序，未出现可见窗口。后续复核原程序和子程序均已退出，未验收到可用界面，不能记为正常运行。未操作安装确认；检查时既有 VirtualDesktop.Service.exe 仍运行。

### Android 范围修订与协议延迟比较

- [2026-11-26] 按用户最新要求保留 Android 现有原协议、MediaCodec/AudioTrack 和输入反馈，不纳入 WebRTC 替换或厂商 DLL 移除。同步待确认 design/spec/todo/task，未修改实现或部署新协议。
  - 查阅 Moonlight 官方 FAQ、GameStream 核心库及 WebRTC 缓冲接口说明：原生链路通常更容易优化最低端到端延迟属于机制推断，不承诺固定协议差值；浏览器仍需 WebRTC 等协议适配，当前无两方案同条件实测。

### 网页300KB/s低带宽

- ✅ [2026-11-27] 共享网页加入持久化带宽档位和接收反馈，Core为网页设置独立码率/帧率；新增Client.BrowserCore/.NET10独立项目和publish:browser-core，原Core默认.NET6与WPF包保持原状。
  - 300KB/s限速60秒实际解码2013帧1920×1080，音视频载荷平均144200字节/秒，声音、控制、截图、重连与播放时钟通过；既有WPF64129e6ed362原包回归通过，Android原生代码未改。客户端npm run build与DOTNET_ROLL_FORWARD=Major npm test通过，更多平台/弱网长时验证另列待办。

### UU远程交互复核与单文件发布准备

- ✅ [2026-11-27] 复核APK浮动工具入口，并记录用户要求的单入口会话、视频区域鼠标操作修订。
  - 更新design/unified-ui.md、design/uuyc-apk-reference.md、spec/unified-ui.md、todo.md及对应task；定位网页/WPF已有指针映射与捕获缺口。尚未修改运行代码，新增范围等待确认。
  - 已读取101客户端/服务端版本与活动依赖目录；尚未替换或删除旧版本。单文件发布仍在进行，不将候选构建记为部署成功。

### 单入口会话、画面鼠标与单文件发布

- ✅ [2026-11-27] 完成三端单入口交互修订，保留各端原生播放器；网页和WPF部署101并实机回归。
  - 修改web/index.html、NativeVideoWindow.xaml/.cs/.Ui.cs、D3D11VideoHost.cs、Android UnifiedActivity/MainActivity以及test-ui、Windows UIAutomation/WebRTC测试；详见design/spec和task/20261127_UU远程单入口交互与画面输入.md。网页四视口与中心坐标/黑边/拖动回归通过，Host169；101截图/监控/音视频/重连/输入确认通过。
- ✅ [2026-11-27] WPF.NET10自包含单文件b1e3cc80d238已部署并更新两条桌面快捷方式；服务端BrowserMedia/Core/PluginFeatures分别发布单文件并切换至2221150f012f-c98cada9。
  - WPF EXE174911613字节；服务端仍保留Framework宿主、插件DLL、厂商DLL、FFmpeg、PresentMon及许可证，不能把整个Streamer描述为一个无依赖EXE。只使用发布参数，无裁剪；原生运行时启动时会解包缓存。
  - 清理19个无活动引用旧版本目录，共17844文件/6588958456字节；保留活动程序集目录、未确认归属的WpfNet10旧目录及原始EXE/配置/Token。清理后30帧1920×1080/DXGI/音频通过；Streamer摘要0441d46b…c4e23a保持，新首页已打开。
  - Android APK已重新签名并通过v3校验；初次Java签名失败生成无效包，删除该构建产物后重签，未交付无效包。手机实测待执行。产物和远端运维报告留在忽略的artifacts目录，不提交Git。

### Windows 原生功能完整性需求核对

- ✅ [2026-11-27] 核对旧 Sender.Wpf、原生窗口与 UU APK 参考，记录功能缺口及视频鼠标验收范围到 design/spec/todo。
  - 当前仅只读核查与方案文档，未修改代码或部署；旧版功能基线与具体文件范围待用户确认，视频坐标真实点击尚未验证。

### Windows 原生功能补齐与画面输入

- ✅ [2026-11-27] 补齐确认范围内 Windows 原生控制入口，保留插件与现有原生视频协议。
  - 新增 NativeVideoWindow.Input.cs/Tools.cs、VideoViewport；更新 XAML/Ui/GamepadInput/D3D11VideoHost。增加键鼠开关/绝对相对/释放快捷键、无视频控制区、主题/缩放/MAC 保存/分项遥测/日志、XInput 槽位与虚拟扳机；修复双击漏按与正常抬起错误释放键盘，呈现和点击共用物理像素矩形。
  - 新增 NativeInputSmoke、输入消息校验、Windows HWND 探针与临时测试代理；49 项几何检查、共享/输入自测、101 原生 UI 与 30 帧/DXGI/音频通过。实际接收窗口点击误差 1 像素；工具展开、缩放、全屏/恢复坐标通过。验证边界和重启恢复记录见 task/20261127_Windows原生功能补齐与画面输入.md。
  - 压缩单文件 0b3af9e7651a（76087745 字节）已部署 101 并更新桌面入口；下载名 virtual-desktop-client-native-controls-net10-20261127.exe，SHA-256 328ecb2e445f85d28f5e90fed73922e54a0dcec248cf2321a4a4f6afa739d6f8。同步 design/spec/task/usage/self-test/todo，产物及凭据不入 Git。
  - 服务端原厂会话清理超时在旧版也复现；重启现有 Streamer 后最终回归通过，未将其记录为已修复。物理手柄、跨 DPI 与长时游戏输入待补测。

### 原生视频真实鼠标命中

- ✅ [2026-11-27] D3D11VideoHost 创建 STATIC 子窗口时补充 SS_NOTIFY，修复鼠标穿过视频导致无法按画面位置转发。
  - native-input-probe.cs 和 Windows UI 脚本新增 WM_NCHITTEST、WindowFromPoint、SetCursorPos/SendInput 路由验证；check-native-input.cjs 核对系统按钮与四种布局的不同目标点。旧版实测 HTTRANSPARENT=-1，新版实际输入验证通过；49项几何与原有协议测试通过。
  - 发布候选 bc3fd4b4c486，压缩自包含 EXE 76087806 字节，SHA-256 a11352bd42d36fa3f4719fc964cb123b51db30252b14c7ab5742f157fa2bec05。一次完整UI通过，后续停止媒体超时为已有独立问题。Wine11.17字体回退崩溃，尚未完成Wine运行验证。

2026-11-27 最终验证：bc3fd4b4c486 已部署101并更新桌面入口；直接UI认证/截图/视频/停止保留控制通过，独立原生30帧1920×1080 DXGI与音频通过，旧0b3af9e7651a精确清理。输入代理及Wine测试进程已关闭。

### WPF 原协议直连候选与联调准备

- ✅ [2026-11-30] 构建原协议双模式候选 `7566a7c14d5a`，增加会话适配、原生 Annex-B 输入及协议程序集校验，配套打包脚本；共享与原生播放自测通过。
  - 实机目标改为 61 客户端连接 101 服务端；尚未完成该拓扑的出画验收。Linux 发现失败保留为待排查，未标记功能完成。
  - 只读确认 101 的 MSYS2 `msys2_sshd` 自动服务、LocalSystem 和安装目录；61 正在复制 MSYS2，尚未安装或启动 SSH 服务。

### WPF 61 跨机实测修复

- ✅ [2026-11-30] 修复认证前手柄输入抢发导致 unauthorized；NativeVideoWindow.xaml.cs 在连接就绪前禁止输入发送和轮询。
- ✅ [2026-11-30] 修复 61 上系统 D3D11 解码初始化失败与软件 NV12 输入纹理标志错误。
  - MediaFoundationVideoDecoder 重建软件解码器；D3D11VideoHost/NativePlayback 使用实际编码对齐尺寸上传、可见尺寸裁剪。微软 CreateVideoProcessorInputView 文档允许 BindFlags=0，不允许单独 ShaderResource。
  - 候选 bd5fb00924df 部署 D:\AASC\Tools\NativeWpf，61 → 101 插件模式实际 30 帧、1920×1080；test:native/test:input/test:ui 通过。音频尚无非零数据，纯原协议发现失败保持待办。
  - 101 Streamer 重启一次，EXE SHA-256 0441d46b021abe730291d3e603e88c075a6635017a5be7e3c6f5ccfb58c4e23a 未变，插件 HTTP 恢复；未修改 MSYS2。

### 原协议发现端口诊断

- ✅ [2026-11-30] 定位 61 → 101 原协议失败发生在服务端发现阶段。
  - 101 主域确认 dwgx、未连接、发现 UdpClient 全空；IPv4 独占绑定成功，原厂采用的 IPv6 双栈绑定报端口占用。旧 [::]:38850 记录 PID 8496 已无活动进程，具体遗留持有者未确定。
  - 只读诊断，无产品代码或配置变更；临时诊断插件已清理。用户选择先不重启，保留证据，未标记原协议恢复。

### 客户端测试机运维

- ✅ [2026-12-01] 61 已安装并启动 MSYS2 SSH 自动服务，39 登录和 SFTP 实测通过，移除等待复制与安装待办；纯原协议验收仍待 101 发现端口恢复。

### WPF停顿与61入站原协议诊断

- ✅ [2026-12-02] 完成只读核查和修改方案；用户确认卡顿在WPF、原协议失败为其他设备连接61。
  - 61进程运行、插件监听正常、UDP38850无监听但临时双栈绑定可用；账号已配置，日志有pause-discovery，复查无原厂TCP连接。优先排查退出后发现恢复，尚未修改运行代码或重启。WPF传输选择/阶段耗时方案见客户端design/spec/video-transport-and-pacing.md。

- ✅ [2026-12-02] 按授权重启61服务及Streamer后，复用npm run test:discovery验证其他设备到61的原协议发现，RSA/AES解密及Computer反序列化通过；尚未做四通道播放验收，客户端代码未变更。

### WPF原协议依赖与失败提示修复

- ✅ [2026-12-02] 修复发行包遗漏Xenko.VR导致原协议Settings空引用，以及失败原因被“已断开连接”覆盖。
  - prepare-direct-protocol.cjs纳入锁定依赖，package-native.cjs新增真实类型加载门槛；DirectRemoteSession.cs显式校验依赖，NativeVideoWindow.xaml.cs在清理后保留错误。新增ProtocolDependenciesSmoke、test-direct-error-windows.ps1及npm入口。
  - 101→61首次及两次重连均1280×800、30帧、DXGI纹理输出且音频非零；错误账户UI真实验证提示保留/可重试；插件回归1280×720、30帧。依赖完整/缺失负例通过；构建成功，仅既有CS4014警告。
  - 新包417492bef51d共489文件，withplugin、101、61校验通过，更新两机快捷方式与changlog.txt，保留旧版本。未改服务端EXE、未操作手机APK；Linux旧探针及原厂借用退出恢复仍为独立边界。

### WPF 与网页传输及 Compute 周期卡顿

- ✅ [2026-12-02] 修复虚拟屏检查与 Compute 读帧争用宿主锁造成的周期约500ms停顿。
  - HostMediaHub.cs 采用锁外显示调用、在途操作计数和停用等待；相关宿主设计/spec/并发检查同步更新。封装连续时间轴、降低负载复制、独立采集线程及播放器关键帧队列为辅助改进，单独部署时仍存在周期停顿。
  - 101 / RTX2080Ti，Compute 1280×720、各120秒同配置只替换宿主：fMP4 的 >500ms 接收间隔48→0次、最长541.08→51.47ms；WebRTC 46→0次、最长542.08→50.17ms。修复后两路实际呈现 >100ms 均为0，音频接收非零。native参考基线1920×1080，不作为同尺寸速度比较。
- ✅ [2026-12-02] WPF与网页加入自动/WebRTC/WebSocket＋fMP4选择，显示实际路径，偏好保存于客户端，显式重开生效。
  - 新增 VideoTransport、RtcVideoReceiver、H264Dimensions、VideoSampleQueue、FrameTiming；更新 NativeVideoWindow、RemoteSession、NativePlayback、web/index.html、依赖及测试。WPF真实接收H264/Opus，旧会话回调隔离；编码配置继续复用 config.set/config.current。
  - 网页fMP4/RTC各120秒及切回通过，实际呈现3436/3594帧，最长约83.6ms，>100ms均0；WebRTC音视频统计非零。宿主321项、本地播放器17项、插件控制会话与四种网页视口检查通过。Linux浏览器首次启动超时，扩大测试启动时限后原断言通过。
- ✅ [2026-12-02] 客户端57572b991b35（505文件）及宿主/网页插件同步分发目录、101、61，逐文件大小/SHA-256验证，更新快捷方式与changlog.txt，保留原厂EXE和旧版。
  - Host SHA-256 68764c06fe36becd270946b32ca17926c14a41442aee94b98a56467fdca176ff；RemoteGamepad f95c4d6e7a841aa94c9313516ec11159bcefa9e75e74bec27829bbfe3e603e1f。两机三个插件健康，61网页200且存在传输选择。Android未安装或切换。
  - WPF回环关闭键鼠转发后三轮完整界面切换/分辨率重开通过；初轮错误由原厂输入管道不可用触发，另列todo，不算媒体实现失败或输入修复。宿主配置恢复auto/720p/low300。

测试收尾：已清理本轮10个101计划任务、回环WPF和专用浏览器，配置已恢复；通过既有 PowerControl.SleepAsync 执行睡眠，2026-12-02 15:36 UTC 检查101的22/38960均不可达。网络检查不用于判定具体S3/S0电源模式。


### 原协议帧率与 WebRTC 画面诊断

- ✅ [2026-12-02] 完成 61 原协议约 30 FPS 的首轮只读核查并登记 WebRTC 底部拉伸反馈；未宣称问题修复。
  - DirectRemoteSession 请求 60 FPS，61 系统报告 60 Hz；plugin-encoder.log 证实近期原协议使用 1280×800 自研 Compute。NativeEncoderBridge 在提供者可用时接管主桌面；实际帧率瓶颈尚待分阶段测量。
  - 更新 design/spec/video-transport-and-pacing.md 与 todo.md；拉伸客户端待确认，尺寸/裁剪/行跨度仍是排查项。未修改代码、远端配置或服务，101 保持睡眠。

- ✅ [2026-12-02] 确认下部拉伸发生在 WPF，完成原协议 Compute 开关的文件范围与配置方案，已提交用户确认。
  - 拟默认关闭接管、沿用已认证 config.set/config.current，重连生效；同步记录 WPF 解码布局修复及 61 帧率对照验收。仅更新方案文档，尚未修改运行代码或发布。

### 原协议编码器开关与 WPF 画面布局

- ✅ [2026-12-03] 按用户修订新增默认开启的原协议Compute开关，旧配置缺字段开启、显式关闭保留；沿用认证config.set广播和重连生效，WPF显示最近实际编码器/回退原因。
  - NativeEncoderBridge、HostMediaHub、新SDK接口、RemoteFeatures/RemoteGamepadPlugin、VideoOptions及WPF设置；335项宿主、33项配置检查通过，61实际开关切换和WPF八项UI验证通过。
- ✅ [2026-12-03] WPF显示布局分离存储尺寸/有效裁剪/NV12行跨度，按真实纹理建立处理器并验证缓冲边界；补充布局诊断。
  - MediaFoundationVideoDecoder、D3D11VideoHost、NativePlayback、VideoFrameLayout；24项视频检查、真实540/544与1080/1088灰阶内存/GPU纹理呈现通过；原故障客户端机器待确认，不将合成测试当作原画面复现。
- ✅ [2026-12-03] 定位61本轮原协议约30FPS来自Compute链路：1280×800接收P50为35ms，编码调用含同步平均21.7ms；同尺寸原厂接收17ms。两轮软件解码、无队列丢弃、均有音频；测试后恢复开关开启。
  - WPF发行5cbd2ec93795（505文件）及Host/SDK/RemoteGamepad更新61与withplugin；101保持睡眠，未分发新版本。报告artifacts/native-switch-20261203。更新changlog.txt；原厂EXE不变。


### 原协议 Compute 帧率说明

- ✅ [2026-12-03] 核对用户更正的30 FPS观测，区分同步编码调用耗时与纯GPU内核耗时。
  - 复核 comparison-normalized.json 和 NativeEncoderBridge.cs：61同尺寸Compute接收35ms、原厂17ms，Compute调用含同步平均21.7345ms；未重新运行性能测试。补充design/spec及待分段测量事项，无运行代码或配置变更。

- ✅ [2026-12-03] SSH只读核查61原厂编码证据：进程已加载mfh264enc.dll，AMD驱动仍31.0.14033.2008；结合历史AMF失败，倾向软件编码，尚缺会话级实际实现确认。未更改远端配置或启动测试会话。

- ✅ [2026-12-03] 完成61宿主同步优化后的WPF回归：原协议60秒仍约29FPS，原厂开关及Compute RTC/fMP4通过，全部无>100ms呈现停顿；WPF代码与版本5cbd2ec93795不变，宿主已更新61及分发，101保持睡眠。

### 原协议默认原厂编码

- ✅ [2026-12-03] 原协议默认关闭 Compute，使用原厂编码；保留手动开启及显式保存的选择，保存后重连生效。
  - 修改 NativeEncoderBridge.cs、IHostNativeEncoderSettings.cs、RemoteFeatures.cs、Shared/VideoOptions.cs 和 NativeVideoWindow.xaml；更新既有默认值/兼容自测。
  - Host335项、VideoOptions34项、构建通过；61原协议15秒767帧、接收/呈现P50 17ms/P95 19ms，>100ms为0，实际选择native且开关false。
  - Host b91a7318f1d4、SDK a147ea3c0630、RemoteGamepad 30b11d68a3aa、WPF 0cb22e9adb01 已更新61与分发目录并校验；分发changlog.txt同步，101保持睡眠。

### 原协议工作进程输入

- ✅ [2026-12-03] 为插件原协议视频输入加入鼠标实际投递时序保护。
  - `Client.Core/Program.cs` 与 `Shared/InputTiming.cs` 处理积压的指针状态并在关闭时释放；Core 与 BrowserCore 构建成功，输入回归和共享时序模拟测试通过。61 工作进程部署和真实视频输入测试待完成。

### 原协议帧率与客户端画质评估

- ✅ [2026-12-03] 梳理方案与现状：WPF 原协议固定请求 60 FPS 并使用固定 60 FPS 合成时间戳；规划真实时序校验、有效帧控制与独立程序或自有 GPU 画质处理。设计、伪代码及待办已记录；范围待用户确认，本轮尚无实现或实机验收。

### Lossless Scaling Wine 可行性验证

- ✅ [2026-12-03] 使用独立 Wine 11.17 前缀和 Xvnc 测试 Lossless Scaling 3.2；Intel HD 610 图形硬件加速及动态测试窗口正常，Lossless Scaling 在 Core.Init 抛出 SEHException，DXGI DuplicateOutput1 为 Wine 未实现接口。改 WGC 设置后仍异常且仍有 DXGI 探测；未完成插帧或超采样验证，未修改产品代码。原始日志和截图在 /mnt/AASC/tmp/lossless-wine-test-20261203/。

- ✅ [2026-12-03] 在隔离 Wine 前缀尝试 Windows 11 兼容设置和 build 26100，WGC 模式仍在 Core.Init 异常并记录未实现的 DXGI 接口；该结果不证明 WGC 本身不可用。

### Lossless Scaling 61 原生试验

- ✅ [2026-12-03] 在61独立目录启动 Lossless Scaling 3.2，尝试DXGI、LSFG 3.1 ×2与LS1；程序报告将终末地800×600缩放到1067×800。现有截图和ETW结果不足以确认真实输出或原协议可见性；测试进程已退出，游戏设置已恢复，客户端集成仍待完成。
### WPF 原窗口帧生成调查

- ✅ [2026-12-05] 核对 LSFG 参考处理链并修正待办中已验证资源数量；七层 alpha、beta、gamma、delta、生成输出及 WPF 集成仍待实现。

- ✅ [2026-12-05] 扩展 `tools/lsfg-mipmap-probe.cpp` 以独立回读全部 7 层纹理；61 黑白纯色测试各层均与输入一致，完整插帧链仍待实现。

- ✅ [2026-12-05] 补齐标准与性能模式 LSFG 和 LS1 共 69 个候选 DXBC 资源，新增 `scripts/extract-lsfg-resources.cjs` 及 npm 提取、校验命令，61 上 69 个管线创建成功。新增 `tools/ls1-dx12-probe.cpp`，61 上 LS1 标准和性能模式均通过黑白及棋盘 2 倍输出测试，播放器接入仍待完成。

- ✅ [2026-12-04] 新增 `tools/lsfg-mipmap-probe.cpp`，在 61 运行资源 255 的 DX12 计算并回读亮度金字塔首层，64×64 黑白输入分别得到全 0 和全 255。完整插帧链仍在开发。

- ✅ [2026-12-04] 扩展 `tools/lsfg-dx12-probe.cpp` 的 D3DReflect 信息输出，并在 61 获取 25 个候选着色器的线程组及资源寄存器。实际插帧仍在开发。

- ✅ [2026-12-04] 通过 RemoteGamepad 插件在 192.168.1.61 交互会话运行 DX12 管线探针，25 个候选 LSFG 着色器均成功创建计算管线。实际计算和播放器接入仍待完成。

- ✅ [2026-12-04] 新增 `tools/lsfg-dx12-probe.cpp` 以检查候选着色器的 DX12 管线创建，MinGW 交叉编译通过。Wine 无图形会话导致设备创建失败，尚未验证着色器运行。

- ✅ [2026-12-04] 新增 `scripts/check-lsfg-resources.cjs`，校验候选着色器清单、SHA-256 和 DXBC 分块边界；25 个本地资源检查通过，GPU 执行与插帧尚未完成。

- ✅ [2026-12-04] 将用户本机 Lossless.dll 的 25 个候选 LSFG DXBC 资源提取到临时目录并生成摘要清单；确认资源头，DX12 调度与画面验证仍待完成。

- ✅ [2026-12-04] 核对用户提供的 Lossless.dll 导出表与 PE 资源，确认其包含 DXBC 着色器、LSFG 标识和资源 ID 255、256；参考 LSFG 多阶段处理链，记录原窗口接入设计与待验证事项。未实现插帧或改变播放器行为。

### WPF 本机兼容性测试

- ✅ [2026-12-23] Wine 11.17 验证诊断版启动和失败日志，离线视频回放两次受 D3D11 未实现接口阻塞。见 docs/self-test.md，Windows 公网原因待验证。

### WPF 着色器资源

- ✅ [2026-12-25] 将已提取的 LS1/LSFG 着色器和清单保存至 `resources/lsfg/`，供 `AASC_LSFG_RESOURCES` 指向该目录进行完整打包；69 个资源的大小、SHA-256 和 DXBC 容器边界校验通过。

