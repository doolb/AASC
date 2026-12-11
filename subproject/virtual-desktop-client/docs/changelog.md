# 变更记录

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
- ✅ [2026-12-05] 将 [install-native-windows.ps1](scripts/install-native-windows.ps1) 安装目标从 `$manifest.version`（12 位哈希目录）改为固定目录 `client`（可选 `-Root` 参数），先写入临时 `client.new-*` 校验 578 文件及禁用依赖，再轮转 `previous-client` 并更新 `latest.txt` 与快捷方式；在本机 `61` 通过 PowerShell 解析器检查与实际脚本执行校验（`passed: true`、`destination: D:\AASC\Tools\NativeWpf\client`、`previous: D:\AASC\Tools\NativeWpf\previous-client`）。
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
