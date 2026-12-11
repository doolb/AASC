# 自测

## 2026-12-07 三端图片双向复制（WPF / Web / Android）

- 在 `192.168.1.39` 执行：`Client.Core`、`Client.Wpf`、`Client.Android`（含无依赖 `ClipboardImageProvider`）均 0 错误；`InputBridgeSmoke`、`UnifiedSmoke`、`PluginSessionSmoke`、`KeyMappingSmoke` 与 4 视口 Chromium `test-ui.cjs`（新增 `clipboardImage` 能力位、`#clipboardImagePull` 接收 Binary 帧 `4` 展示 `#clipboardImagePreview` 与启用 `#clipboardImageCopyLocal` 校验，`errors: []`）全部通过。

## 2026-12-06 WPF 连接快照、聚合 TCP 单向异常退出与网页快捷键多触点修复

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `DOTNET_ROLL_FORWARD=Major npm run test:ui`（`PluginSessionSmoke` 与 4 视口 Chromium 回归全部通过，`errors: []`，新增同键双触点 `pointerId: 11/12` 仅抬起一指不发 `KeyUp` 且不中断连发校验）。

## 2026-12-06 网页快捷键释放调查

临时浏览器探针在四个视口按住 W 后触发 `blur`，记录均为 `KeyDown → input.release → 多次 KeyDown`，证明释放命令后长按定时器仍工作。原测试在 `pointerup` 后立即检查异步 WebSocket 接收数组，存在竞态；单独重跑通过不代表已修复。探针使用本地假服务与合成失焦事件，未验证真实远端系统输入。

修复后 `npm run test:ui` 通过：四视口覆盖正常长按及松键、连发前和连发中失焦、切换工具及断线重连；验证释放后没有旧定时器重新发按下。松键断言先等待假宿主实际收到 KeyUp。回归仍使用假宿主和合成触点，真实远端输入待验收。

## 2026-12-06 WPF 反向 Relay 入口

以 `VD_LAN_ASSEMBLIES=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies npm run build` 编译 WPF Release 成功；Android Debug 使用本机 VendorAssembliesDir 和 AndroidSdkDirectory 构建成功。Relay 的 `npm run test:udp:original-gateway` 在隔离网络中以不可解析的网关证书 DNS 名称验证反向信令、发现及四路 TCP、释放和授权撤销，拒绝错误 TLS 证书名称、指纹及非法 Host/端口；宿主 BrowserMedia Release 构建成功。WPF 实际窗口及真实 Streamer、跨 NAT 和媒体回退未验证；该测试不代表公网部署可用。

`npm run test:ui` 与其他构建并行运行时曾出现一次网页快捷键释放断言失败，随后单独运行通过四视口和插件会话回归；原因尚未确认，不能据此宣称已修复该失败。

## 2026-12-06 Android 屏幕按键映射

`npm run test:key-mapping` 验证单键/组合引用计数、物理与映射同时持键、实体键盘重复、摇杆死区/斜向和方向切换、取消释放、非法方案和保存恢复。`npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies -p:AndroidSdkDirectory=/opt/android-sdk` Debug 构建成功（七项现有 Android API 弃用警告）。本机 Waydroid 会话启动失败：DNS 53 端口已有服务占用；未停止该服务，独立测试用 headless Weston 已退出。未安装 APK 到手机，映射画布、多指/旋转和真实远端按键效果尚未验证。

## 2026-12-06 原协议 UDP 聚合客户端

Relay 的 `npm run test:udp:original-gateway` 使用真实 Relay、TLS 网关、插件工作进程和假原协议服务，验证共享客户端的局域网证书模式与 Relay 短期授权模式、错误网关指纹、发现和 hello 报文边界、四路 TCP 往返与 FIN、主动及异常断线的资源回收。`npm run test:udp:original-worker` 额外在 hello 后才开启假 TCP 监听，并校验 READY 先于服务端首批数据。WPF Release 和 Android Debug 构建成功；`npm run test:ui` 四视口与插件会话回归通过。Android 包没有安装，未验证系统证书选择、实际原厂会话、音画输入、不同 NAT 或独立安全审计。

从 `192.168.1.39` 执行 `npm run test:discovery -- artifacts/direct-protocol 192.168.1.61 <账户>` 时未收到有效原协议发现响应；同机 ping 通，`38890/TCP` 和 `38960/TCP` 可连接、`38960` HTTP 返回 200，`38961/TCP` 未监听。未部署、重启或更改该主机；不能据此确定原厂发现、账户或防火墙的具体故障。

## 2026-12-06 浏览器 ICE 配置

`npm run test:ui` 四视口回归通过，模拟 PeerConnection 构造验证初始 STUN 权威配置、运行中广播对新会话生效及断线后旧宿主默认空列表；未使用上述模拟结果声称真实媒体和跨 NAT 已通过。

## 2026-12-06 设备目录和内网 STUN

WPF Release 构建通过（两个既有编译警告）；`npm run test:ui` 的插件会话与四视口网页 UI 回归通过。relay 的 `npm run test:directory:interop` 使用 WPF 同一目录客户端验证双向 TLS、授权设备查询及服务端指纹错误拒绝。尚未部署 Windows 端进行播放器联调，目录可见性不提供宿主操作授权。

## 2026-12-05 UU 远程 APK 功能与交互调研

对 `/mnt/uuyc_4.48.2.apk` 只读提取，SHA-256 与已有参考记录一致；清单显示 2,155 项、3 个 DEX 和 19 个 arm64 原生库。Android 工具解析 Manifest、资源表与 DEX，归集 1,993 个字符串；自动抽查功能文档涉及的 17 个资源和 14 个组件全部存在。虚拟键位方案与能力表由 JSON 直接读取，平台代码含义未推断。

Android 设备 `192.168.1.6` 上检查到同包名安装，前台为其他应用；本轮未打开、安装、替换或操控该应用。故文档中的流程为静态证据归纳，实际跳转、手势和服务可用性未验收。解包、资源清单与反汇编保留在 `tmp/uuyc-4.48.2-review/`。

后续获用户允许升级后：两版 APK 的签名证书 SHA-256 一致，`adb install -r` 成功，包版本由 4.16.1 升至 4.48.2；启动后设备列表仍显示。实际浏览了设备列表、远程协助、云设备、在线设备主页和更多工具页面，未创建远控会话或执行设备操作。截图保存在 `tmp/uuyc-adb-upgrade-20261205/`，不提交；会话内交互及手势仍未验收。

再次获用户允许后连接 SteamDeck：首次三步引导、会话工具栏、控制中心的显示/安全/外设/更多、网络状态、自动隐藏设置和键盘三标签均可打开；未修改设置或向远端发送输入。通过“退出远控”结束本次连接并返回设备主页。未执行手势、快捷键、传输或性能验证；账号 VIP 标识和显示数值只说明当前会话界面。

按键映射补充：再次连接后临时开启映射，查看方案库、预览、编辑器、单键三分类、2–4 键组合、鼠标/轮盘属性和其他设置；退出编辑时选择取消，未保存方案，并恢复映射开关关闭后退出连接。设备主页文件传输页面显示三类入口和三个空列表；点击下载时出现系统文件权限请求，选择拒绝并取消跳转，未授予权限或传输文件。该拒绝可能影响下次权限提示；实际输入、保存生效和文件传输仍待测。

UDP 补充：原生 `libstreamer.so` 静态字符串包含 ICE、STUN、TURN、P2P punch 和多种 NAT 组合；DEX 有候选交换及全候选/中转配置类型。先前手机会话状态标注“UDP 局域网直连”，没有在不同 NAT 间验证打洞或中转。网页代码在创建 RTC 时传入空 `iceServers`，WPF 构造位置没有显式 STUN/TURN 列表；不能据此排除库默认或其他路径。本次未访问提取出的公网地址。

网络分层补充：只读抽查 `libstreamer.so` 字符串，找到 WebRTC RTP/RTCP、H.264、Opus 源码路径，以及 binary/file data channel 和 DTLS-SRTP 相关文字；其存在不证明当前连接启用对应编解码、通道或加密协议。实机会话页面曾显示 H.264 和应用标注的加密通道；未抓包审计，也未新增跨网测试。

功能细项补充：只读检查资源表、能力版本配置、终端两页键盘 JSON、解码兼容配置和 DEX 控制/文件/音视频接口；81 个文档资源键/前缀抽查均存在，平台能力记录数 47/11/40 及终端两页键数 59/21 核对通过。文档按静态线索和先前实机观察分别标注。未发送输入、开机、执行终端命令、传输文件、改设置或操作模拟器；未做新增端到端验证。

界面复盘：重新查看此前授权采集的设备、会话、控制中心、键盘、映射及文件页面截图，核对脱敏线框与页面状态；31 个截图名称或通配引用均可在本地找到，文档链接和网络地址脱敏检查通过。截图仅存本地临时目录，未复制设备地址、桌面内容或用户文件。本轮没有再次控制设备、修改设置或测试功能。

## 2026-12-06 WPF 视频区相对鼠标复用控制区增量方式

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `npm run package:native`（`version: 098b77273bb0`，578 文件，`Client.Wpf.dll` SHA-256 `06ab92549d14...`）。
- 已同步分发目录 `withplugin/AASC/Tools/NativeWpf/client` 并部署至本机 `61`（`install-native-windows.ps1` `passed: true`，578 文件校验通过，`D:\AASC\Tools\NativeWpf\client\Client.Wpf.dll` SHA-256 `06ab92549d14d5d869b26bd6708b2328b8940e2e60cbce77d7a7d7448d883e67` 一致）。

## 2026-12-06 WPF 视频区相对鼠标 ClipCursor 锁定与隐藏本地光标

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `npm run package:native`（`version: 0dd738e8b096`，578 文件，`Client.Wpf.dll` SHA-256 `c767df9e4fb8...`）。
- 已同步分发目录 `withplugin/AASC/Tools/NativeWpf/client` 并部署至本机 `61`（`install-native-windows.ps1` `passed: true`，578 文件校验通过，`D:\AASC\Tools\NativeWpf\client\Client.Wpf.dll` SHA-256 `c767df9e4fb8d12fc714472ec06ff1fd850d70a008e6934ddc19977d6e01bbaa` 一致）。

## 2026-12-06 WPF 视频区相对鼠标顶层窗口 Raw Input 修复

- 在 `192.168.1.39` 执行 `npm run build`（`Client.Core` 与 `Client.Wpf` 0 错误，消除 `relativePoint` 未使用字段警告）、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 与 `UnifiedSmoke` 通过）及 `npm run package:native`（`version: 4e3913cebeec`，578 文件，`Client.Wpf.dll` SHA-256 `117d1fb2fbde...`）。
- 已同步分发目录 `withplugin/AASC/Tools/NativeWpf/client` 并部署至本机 `61`（`install-native-windows.ps1` `passed: true`，578 文件校验通过，`D:\AASC\Tools\NativeWpf\client\Client.Wpf.dll` SHA-256 `117d1fb2fbde85dcd38521d372d8faa5328e172a6c7a1069a0dc9db496a956ee` 与分发目录一致）。

## 2026-12-06 三端滚轮速度提升与增量累加

- 在 `192.168.1.39` 执行 `npm run build`、`DOTNET_ROLL_FORWARD=Major npm test`（`InputBridgeSmoke` 新增 `ScrollY == 15` 校验）、`DOTNET_ROLL_FORWARD=Major npm run test:ui`（4 视口 Chromium `errors: []`）、`npm run package:native`（`version: 2ded42690085`，578 文件）及 Android Release APK 构建签名（`apksigner verify` 通过）。
- 已同步分发目录 `withplugin` 并部署本机 `61`（`install-native-windows.ps1` `passed: true`，`Client.Wpf.dll` SHA-256 `efa5f8921fd6...` 一致）。

## 2026-12-06 绝对指针触屏切换与视频区相对鼠标修复

- 在 `192.168.1.39` 执行：
  - `VD_LAN_ASSEMBLIES=/mnt/AASC/subproject/virtual-desktop-client/artifacts/direct-protocol npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）均 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke`（修正 `Mouse` 帧触发以验证按住态 `Down` 与长按重武装 `Pressed|Down`）及 `UnifiedSmoke` 全部通过。
  - `DOTNET_ROLL_FORWARD=Major npm run test:ui`：`PluginSessionSmoke` 与 `scripts/test-ui.cjs` 4 视口 Chromium 回归全部通过（`errors: []`，新增 `#absolutePointerMode` 切换 `"touch"`/`"mouse"` 与权威回填校验）。
  - `ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies`：`Client.Android` Debug 构建 `0` 错误。
- 范围说明：WPF `WM_INPUT(RAWMOUSE)` 相对鼠标手感与 Windows 触屏模式实机效果待打包部署后验收。

## 2026-12-05 画面帧延迟显示与方向键扩展扫描码修复

- 在 `192.168.1.39` 执行：
  - `VD_LAN_ASSEMBLIES=/mnt/AASC/subproject/virtual-desktop-client/artifacts/direct-protocol npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）均 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke` 与 `UnifiedSmoke` 全部通过。
  - `DOTNET_ROLL_FORWARD=Major npm run test:ui`：`PluginSessionSmoke` 与 `scripts/test-ui.cjs` 4 视口 Chromium 回归全部通过（`errors: []`）。
  - `ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies`：`Client.Android` Debug 构建 `0` 错误。
- 范围说明：WPF 真实视频帧延迟数值与方向键在 NumLock 开启下的宿主响应待打包部署实机验收。

## 2026-12-05 三端输入法转发修复与键盘长按支持

- 在 `192.168.1.39` 执行：
  - `VD_LAN_ASSEMBLIES=/mnt/AASC/subproject/virtual-desktop-client/artifacts/direct-protocol npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）均 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke`（新增首次按下 `Pressed|Down`、按住保持 `Down`、长按重复重新置位 `Pressed|Down` 与释放校验）及 `UnifiedSmoke` 通过。
  - `DOTNET_ROLL_FORWARD=Major npm run test:ui`：`PluginSessionSmoke` 与 `scripts/test-ui.cjs` 4 视口 Chromium 测试通过（`errors: []`，新增离屏 `#imeSink` `compositionend` 转发 `"画面中文上屏"` 及 `#shortcutKeys` 长按 `W` 触发多次 `KeyDown` 与松开 `KeyUp` 校验）。
  - `ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies`：`Client.Android` Debug 构建 `0` 警告、`0` 错误。
- 范围说明：Linux 构建机无法实操 Windows 微软拼音/搜狗/微信 TSF 候选框与实机按键长按，真实 Windows/Android 端到端输入法与长按体验待部署后实机验收。

## 2026-12-05 三端文本复制与中文输入转发

- 在 `192.168.1.39` 使用 `VD_LAN_ASSEMBLIES=/mnt/AASC/tmp/virtual-desktop-client-build-inputs/android-vendor` 执行：
  - `npm run build`：`Client.Core`（`net6.0` Release）与 `Client.Wpf`（`net10.0-windows` `win-x64` Release）构建 `0` 错误。
  - `DOTNET_ROLL_FORWARD=Major npm test`：`InputBridgeSmoke` 与 `UnifiedSmoke` 通过。
  - `npm run test:ui`：`PluginSessionSmoke`（扩展 `clipboard`/`textInput` 能力解析、`TextInput`、剪贴板收发）与 `scripts/test-ui.cjs` 4 视口（`1440×900`、`1024×768`、`390×844`、`844×390`）真实 Chromium 自动化测试通过（0 错误、无横/纵向页面溢出，覆盖 `keyCode=229`/`isComposing` 过滤、`compositionend` 中文 `TextInput`、默认开启 `#clipboardSync` 自动订阅、页面 `paste` 自动推向宿主及 `#clipboardPull`/`#clipboardPush`/`#clipboardPreview`）。
  - `npm run build:android -- -p:VendorAssembliesDir=/mnt/AASC/tmp/virtual-desktop-client-build-inputs/android-vendor -p:AndroidSdkDirectory=/opt/android-sdk`：`Client.Android` Debug 构建 `0` 错误。
  - Windows `61` 部署验收：执行更新后的 `scripts/install-native-windows.ps1`（`-Root D:\AASC\Tools\NativeWpf -UpdateShortcuts`），PowerShell 语法检查无误，逐项校验 578 个文件后轮转 `previous-client` 并部署至固定目录 `D:\AASC\Tools\NativeWpf\client`，更新 `latest.txt`（`client/Client.Wpf.exe`）与桌面快捷方式（`passed: true`）。
- 范围说明：Linux 环境下无法实操 Windows 真机微软拼音/第三方输入法候选框、`ImmGetCompositionStringW`、`AddClipboardFormatListener`（`WM_CLIPBOARDUPDATE`）、WPF/Android 真实剪贴板双向自动同步及真机直连 `38960` 辅助通道联调，以上真实硬件端到端交互仍待实机验收。

## 2026-12-05 WPF 多时刻目标补帧

`npm run test:native` 共 83 项通过，覆盖 1、2、5、10、15、20、24、30、45、60 FPS 源时序、非整数余量、固定 ×2、十秒长间隔和异常时间戳。61 的 D3D11 原生计算在 RGBA/BGRA、标准/性能四组回读中，运动图案在 1/4、1/2、3/4 时刻位置依次为 79、82、85 像素，验证计算出的时间位置不同。

61 原窗口回放分别使用 1、2、5、10、15、20、24、30 FPS 输入，目标均为 60 FPS；无压缩帧丢弃或解码帧替换。示例：20 秒 1 FPS 测试呈现源画面 19 次、生成提交 971 次；12 秒 10 FPS 测试呈现源画面 119 次、生成提交 579 次。1 FPS 的启动需等待源帧预热，生成后的典型间隔约 17 ms，不能把包含预热的平均值当作稳定输出。10 FPS 固定 ×2 的 12 秒测试呈现 120、生成 116；运行中目标 60 切到 30 的前后输出约为 56/30 次每秒。所有数值为客户端提交，非物理显示器 FPS。

最终构建复测 1 FPS 和从 1 FPS 转至 30 FPS 均通过；恢复过程中跳过 52 个过时插值，无压缩丢帧或解码替换，恢复后的四秒约 60 次输出提交/秒。测试对前三个 1 FPS 源帧的预热单独计入，不将其误判为稳定阶段的掉速。报告为 `multirate-release-result.json`。

最终构建通过 61 的 RemoteGamepad 插件 fMP4 连接：呈现源画面 821、生成提交 281，压缩队列高水位 19、溢出和压缩丢帧均为 0；替换待呈现解码画面 110、跳过过时插值 2。呈现输出间隔中位数 17 ms、95 分位 18 ms，设备偏好测试前后摘要一致。报告为 `plugin-multirate-release.json`。

原生和回放报告保存在 `/mnt/AASC/tmp/lsfg-dx12-probe-20261204/`。回放使用软件 NV12 解码，实际显示 FPS、硬件 DXGI 解码、真实游戏的视觉质量、延迟与长期表现仍待独立验收。


## 2026-12-05 WPF 目标帧率与固定 ×2

`npm run package:native`、`npm run test:native` 70 项和发行资源校验通过。61 的 30 FPS、720p 原窗口回放：普通到帧 12 秒接收 361、呈现 360、生成提交 352，压缩帧丢弃 0、解码帧替换 0；每 100 ms 三帧突发接收 360、呈现 357、生成 352，压缩帧丢弃和解码帧替换均为 0；LS1 与 ×2 组合也通过。

60 FPS 输入、60 Hz 屏幕：目标 60 的 12 秒测试呈现 367、生成 353、压缩丢帧 0、替换解码帧 350；目标 30 呈现 188、生成 175、压缩丢帧 0。运行中切换目标从 60 到 30，前后约 59.6/29.6 次提交每秒，切换后生成 89 帧。提交不等于显示器实际 FPS；输入超过目标时有界队列替换解码画面，不改变 ×2 算法。

RemoteGamepad 61 插件回环：1280×800、目标 60，呈现 549、生成 507，压缩队列高水位 28、溢出及压缩丢帧均为 0；替换解码画面 432，源画面最长间隔 55.9 ms。播放经软件 NV12，DXGI 硬件解码和实际远端游戏视觉/长期表现仍待测试。测试前后设备偏好摘要一致。报告位于 `tmp/lsfg-dx12-probe-20261204/player-target-source30-result.json`、`player-target-settings-result.json`、`player-targetswitch-result.json`、`plugin-target-queuefinal.json`。


## 2026-12-05 插帧卡顿修复

61 的 60 FPS 回放复现旧实现：12 秒收到 722 帧，呈现 58 帧，队列丢弃 665 帧，最长呈现间隔 1733 ms。自适应调度与异步初始化后，12 秒收到 722 帧、呈现 721 帧、队列丢弃 0，最长间隔 33.84 ms；此时 60 Hz 显示预算不足，插帧自动暂停。

30 FPS、720p 回放的单独帧生成及 LS1 组合分别收到 361 帧、呈现 359 帧、队列丢弃 0，分别提交 352、353 个生成帧，最长间隔均小于 58 ms。RemoteGamepad 插件回环最终 25 秒测试呈现 686 源帧、提交 638 生成帧、队列丢弃 4 帧，最长呈现间隔 101.35 ms；存在少量丢帧，不代表真实游戏或物理显示 FPS 已验收。43 项原生视频及调度测试通过。

初次插件诊断发现测试连接会覆盖 61 的 WPF 设备偏好；已禁止自动探针保存设备记录，最终测试前后文件摘要一致。61 上旧偏好被前次探针覆盖，未找到卷影副本或原记录，可能需要重新填写设备地址、MAC 等。报告保存在 `tmp/lsfg-dx12-probe-20261204`。


## 2026-12-05 原窗口自动加载着色器及分发

使用 `AASC_LSFG_RESOURCES` 构建发行包 `38ec07d5558d`；源与发行目录各自通过 69 个 DXBC 资源清单校验，578 个文件逐项核验大小和 SHA-256。无资源目录的打包负例按预期失败。61 交互桌面测试在未手选路径的情况下分别运行 LS1、LSFG 和组合，均通过原 HWND 与停止恢复检查；组合生成提交 355 帧。临时移除 255.dxbc 时显示缺失提示，生成帧为零且源帧从 224 增至 285。原生视频 35 项和脚本语法检查通过；屏幕实际 FPS 与远端游戏尚待验收。测试报告保存在工作区 tmp，客户端 artifacts 已清空。


## 2026-12-05 WPF 原窗口 LS1 / LSFG

`npm run package:native`、`npm run test:enhancement`、`npm run test:native`（35 项）、`npm run test:ui`、`npm run test:lsfg-native -- --build-only` 和 69 个提取资源的 `npm run test:lsfg-resources` 通过。Windows 61 由 RemoteGamepad 插件触发交互会话测试：LSFG 原生运动方块的标准/性能、RGBA/BGRA 输出中间位置；LS1 标准/性能、RGBA/BGRA 黑白棋盘 GPU 回读通过。

WPF 使用 30 FPS 本地片段分别测试 LS1、LSFG、组合，三项报告均 `passed=true` 且原视频 HWND 和父窗口不变；停止后源帧增长，生成计数停止。组合停止前源帧 431、生成提交 356，停止后分别 490、357（允许一个在途帧）；源输入约 30.03 FPS。原始报告位于忽略的 `tmp/lsfg-dx12-probe-20261204/player-result.json`。这些数据不证明显示器实际输出 FPS 或真实远程游戏表现；尚需视觉、延迟、长时间和跨 GPU 验证。

## 2026-12-04 WPF 实验增强

构建：`npm run package:native`完成Release、自包含运行时和协议依赖清单/三类设置加载/缺失Xenko负例检查。`npm run test:enhancement -- <本机Lossless.dll>`通过默认关闭、未知DLL与非法选项拒绝、33参数Cdecl/1字节bool ABI及回调代次/尺寸检查；`npm run test:input`49项通过。Node实机编排脚本语法检查通过；61没有Node，本轮由Linux Node经SSH交互计划任务执行相同探针，未直接运行Windows Node全矩阵命令。

61离线640×400/30FPS、DPI按物理像素修正，沿用MF+D3D11；不启动游戏、不消耗云游戏时长，不唤醒101，不创建备份。基准541帧/30.01FPS；LS1 621帧、FSR 560帧、FG 619帧、组合1220帧，各组0丢弃，源FPS约30。这里只验证解码持续性与原生状态：LS1/FSR报告640×400→1280×800，FG-only报告640×400→640×400。

实际NativeVideoWindow探针验证同一视频HWND临时进入独立顶层窗口、原生状态活动、停止恢复原父窗口并继续出帧。DXGI组合1056帧、0丢弃、约30.02FPS，停止前993→恢复后1055帧；WGC组合906帧且同样恢复。最终库默认光标限制/延迟3组合70秒2352帧、约30.01FPS、0丢弃；检测到失焦暂停及重新活动。显式子窗口焦点后收到F8的119按下/抬起；Ctrl+Alt+F9系统热键可在原生覆盖层期间恢复正常播放器，截图已确认。鼠标双击消息没有到达视频探针，仍未验收。另在原生活动后精确结束该探针创建的桥接子进程：收到failed回调、自动恢复原窗口，继续播放，0丢弃；验证原生异常只影响增强。补充CAPTUREBLT采集仍为黑，原因未定。

输出未验收：GDI/DXGI截图均黑；PresentMon按PID/全进程、关闭GPU/显示追踪及增加缓冲等变体无CSV，ETW分别丢失6675/34578/52136事件。不能确定本地实际画面，也不能解释成捕获排除；活动回调/尺寸/标称×2不能证明60FPS。回放报告始终保留outputFps=null和outputFpsVerified=false。尚待实际输出画面与运动中间帧、显示FPS、鼠标透传、不同DPI/多显示器、远端游戏和长时测试。

实验Release版本`fb1002fb665b`，506个清单文件，195328056字节；61目录`D:\AASC\Tools\NativeWpf\fb1002fb665b`及withplugin同路径的包均逐文件SHA-256验证。用户Lossless.dll只从本机指定目录读取，不加入包或Git；原始证据在忽略的tmp/frame-enhancement-20261204。

## 2026-12-04 APK 与网页时序

`npm run test:native`：35项通过，新增Android绝对微秒、30FPS间隔、同刻/倒退严格递增、两秒空档和格式重建复位。Streamer的 `npm run test:browser-media`：35项通过，包含Opus正弦编解码和RTP时序边界。`TMPDIR=/mnt/AASC/tmp/secure-capture-build npm run test:timestamps:browser`：真实H264100帧全部严格解码；约30/5/60FPS间隔33.377/200.627/17.250ms，静态空档2001.9ms，输出跨度7.576秒/输入7.653秒。起始探测可批处理起始帧，时钟仅为中转到达估计。

61静态桌面，Linux Chromium152经LAN连接实际部署网页，各组约15秒：

| 来源/传输/档位 | 尺寸 | 播放推进秒 | 实际呈现回调 | 呈现丢弃 |
|---|---|---:|---:|---:|
| 原协议/fMP4/标准 | 1280×800 | 14.995 | 44 | 13 |
| 原协议/RTC/标准 | 1280×800 | 15.101 | 78 | 0 |
| 原协议/RTC/low300 | 1280×800 | 14.898 | 69 | 0 |
| Compute/fMP4/标准 | 1152×720 | 14.561 | 575 | 30 |
| Compute/RTC/标准 | 1152×720 | 15.062 | 614 | 0 |

五组均无应用级operation/RTC错误；原协议静态桌面采集更新较少，不能用低帧数或长间隔断言网络卡顿。Compute独立来源不套用原协议采集序号挂钩；本表不是游戏帧率或端到端延迟验收。fMP4仍有呈现丢弃，性能待办保留。现场无活动音源，没有实际音频承载结论。首次RTC的Linux浏览器异常退出，使用独立TMPDIR后完成重测，没有据此修改产品逻辑。

APK0.4/versionCode4构建0错误、5项既有弃用警告；v3签名通过，证书SHA-256与旧v3同为 `c83a55a60cb3a85d763c558a41c453bcf1e3d7a997b56f1cfb970daddc198cf6`。未安装手机，MediaCodec实机等边界留在todo。网页包 `b4ee4f5961f5` 402文件/172264196字节及APK逐项校验，61其他配置保持一致、带宽恢复low300、测试媒体进程退出；WPF/Host/Server未变，101未唤醒。原始报告在 `artifacts/client-pacing-20261204/`。

提交前从暂存区导出独立源码验证：原生视频35项、BrowserMedia35项及BrowserCore构建通过，未依赖其他未提交代码。封装测试正常启动和人为延迟350ms启动均通过；初始跨度误差分别约57/433ms，输出就绪后的媒体/输入跨度分别7.296310/7.296307秒、6.877793/6.877781秒。测试将启动探测批处理误差单独记录，并验证稳态误差小于200ms，不修改产品逻辑。

2026-12-03可变帧验证：原生视频30项通过，新增首帧零基准、30FPS间隔、同刻/倒退严格递增、两秒静态间隔及观察跨度。61新版客户端 `66104fde99ef` 原厂30FPS会话26.82秒收808完整帧/0切片、呈现804/丢弃0；Compute22.24秒收667完整帧/0切片，呈现663/丢弃2。两路P50约34ms、音频正常。低变化桌面约22.59秒收133完整帧，未用其长间隔判定网络卡顿。接收整帧数与样本间隔直方图快照可能因并发采样略有差异。接收或呈现计数不直接证明游戏进程Present速率；窗口遮挡会使呈现统计失效，报告需同时保留窗口状态。

60FPS设置恢复后的可见窗口复测：17.41秒收到855完整帧，呈现842帧、丢弃0，P50 19ms、最长约49ms，音频正常。此前同设置的一轮窗口被游戏遮挡，虽收970帧却只呈现1帧，不将其判为播放通过。运行文件506项摘要与分发版本一致。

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

## Windows 功能完整性与视频鼠标回归（2026-11-27）

- `npm run test:input`：真实呈现器共用 VideoViewport 的 49 项几何检查，含宽高比、边界、钳制和未知尺寸。
- `npm run test:input:messages -- <JSON记录路径>`：校验 Windows NativeVideo HWND 发送的插件消息，覆盖双击、三键/侧键、双向滚轮、Ctrl+点击保持、拖出释放与相对移动；不将消息记录当作宿主实际点击。
- 运行 `VD_TEST_PROXY_LISTEN=192.168.1.39 npm run test:input:proxy -- <记录路径>` 启动临时代理（默认仅监听回环，不记录认证凭据）。
- Streamer 的 `scripts/test-unified-client-windows.ps1 -InputProbe -Address 192.168.1.39 -Port 38961` 仅允许隔离测试代理，先拦截 input.send/input.release、转发现有媒体与认证，再执行按钮/主题/鼠标模式及全屏布局探针；测试结束关闭代理。该开关不可直接用于生产插件端口，避免客户端与宿主同桌面产生输入自反馈。
- 实际宿主单独打开专用接收窗口后重放已核对的鼠标消息，核对按下/抬起与屏幕位置；禁止对业务窗口盲点。记录能力、布局和实际事件分别验收，短测不代表完整游戏兼容或长时性能。
- 同机直连媒体测试会先关闭键鼠转发，防止宿主将鼠标重新注入本机客户端形成自反馈；输入单独在隔离代理与接收窗口验证。
- 最终再直连 38960 运行完整 UI 和 `--native-test` 30 帧原生媒体验证，才更新桌面快捷方式。

### 2026-11-27 真实视频鼠标路由回归

先运行 `test:input:proxy`（101 实机可设置 VD_TEST_PROXY_LISTEN=192.168.1.39），再用 Streamer 的 `test:unified:client:windows` 指定 -Address 192.168.1.39 -Port 38961 -InputProbe。测试必须在空闲桌面执行，且只在代理截获输入的会话使用系统鼠标。旧版实际 WM_NCHITTEST=-1，新版为1，WindowFromPoint命中视频；SetCursorPos、SendInput 真实路由验证移动、双击、左右中键。其余直接消息只用于键盘、拖出边界和侧键等补充覆盖。

`npm run test:input:messages -- <消息.json> <UI报告.json>` 要求报告 systemPointerRouting=true，按消息顺序检查真实按钮段、四种布局各自的目标坐标；不跨机器比较时间戳，不把布局变化产生的额外移动当成探针目标。49项几何测试和原有 InputBridge/UnifiedSmoke 通过（net6测试在本机.NET10 roll-forward）。真实输入部分通过；一轮完整UI已通过，后续一轮停止视频触发已有原厂媒体释放超时，需单独报告，不能把输入通过等同整个UI通过。
Wine11.17启动因字体回退FailFast退出，补中文字体后仍未通过，不属于Windows运行验证。

### 2026-11-27 Tools 无联接迁移

- 实机复制校验 2962 文件、1280933258 字节，核对源/目标 SHA-256 后精确删除旧文件。
- 两个桌面快捷方式、插件 JSON 的四个路径、四条防火墙程序过滤器已切换；部署脚本无 AASC-Tools 默认引用，四个 PowerShell 脚本语法通过，package.json 解析通过。
- 原生视频 1920×1080、30 帧、DXGI 与音频通过；WebRTC 1920×1080、36 解码帧、音视频包丢失 0、控制与截图通过。
- WebRTC npm 调用完成后，PowerShell 将 npm notice 误判为错误；保留原失败包装报告和通过的媒体报告，另行只读复核最终状态，不重复媒体测试。报告位于 Streamer artifacts/tools-*.json，不提交运行数据。

## 61 客户端跨机回归（2026-11-30）

候选 bd5fb00924df，61 → 101:38960 直接插件连接成功，原生呈现 30 帧、1920×1080，dxgiOutput=false（Windows 软件解码、D3D11 显示）。audioPlaying=true、audioBytes=0，不能标记声音通过。对照 WebSocket 诊断确认认证前手柄抢发已修复；临时代理仅用于定位，最终出画不经过代理。test:native、test:input（49）、test:ui（会话与 4 视口）通过。

原协议 --direct-test 61 → 101 dwgx 仍在发现阶段失败，Streamer 重启后复测相同；不可将插件模式结果用作纯原协议验收。测试报告在 artifacts/test61，含失败原因及各候选验证边界。当前发行包包含 assemblies；旧版“不含厂商 DLL”的断言仅适用于旧插件专用发行包。

## 2026-11-30 原协议发现故障定位

实机 61 → 101，账户 dwgx。读取 101 Streamer 主 AppDomain：当前进程 17396、Accounts.OculusQuest=dwgx、DynamicSettings.IsConnected=false，原厂发现服务对象存在，但三个 UdpClient 字段均为 null。因此未进入原协议四通道或解码阶段。

系统 MSFT_NetUDPEndpoint 报告 IPv6 [::]:38850 所属 PID 8496，创建于 2026-11-27 22:41:40；Get-Process、Win32_Process、服务枚举均未找到对应活动进程。临时 IPv4 独占绑定成功，按原厂实现创建 IPv6 双栈并绑定同端口则报 AddressAlreadyInUse。不能将 IPv4 成功当作整个端口空闲，也不能将旧 PID 直接视作可结束的活动进程。

原厂发现方法采用 IPv6 双栈绑定；端口冲突和内部空套接字构成当前直接失败原因。旧端点为何未释放尚不确定，疑似遗留端点/句柄状态，尚不能断言具体持有者。使用微软签名有效的 Sysinternals Handle 只读枚举 AFD 句柄，没有强行关闭任何句柄。当前 Streamer 存在较多 AFD 句柄，未证明其与旧端点一一对应。

用户明确选择先不重启，保留诊断结果。没有修改产品代码、账户、防火墙或网络栈；临时诊断插件已停用并删除，101 的插件管理与 remote-gamepad 保持可用。

后续：获得整机重启授权后复查旧端点消失 → 启动 Streamer → 确认其 PID 持有双栈 38850 → 运行 discovery 自测 → 61 WPF --direct-test → 独立核验帧数、音频字节、输入和重连。重启前不承诺纯原协议已可用。

证据：Streamer artifacts/discovery-default-state.txt、discovery-server-state.txt、discovery-afd-handles.txt；微软 Handle 留在 101 D:\AASC-Data\Tools\Diagnostics，仅诊断用途。文档不包含会话密钥或令牌。

## 三端 Compute 设置与播放（2026-12-02）

- 客户端 `npm run test:video-options`：27 项；`test:native`：10 项；`test:ui`：会话与4视口、七档配置和非法宽高通过。服务端 `npm test`：315 项，包含 Compute WS 带宽传递及 MIME 在初始化段之前。
- 101/RTX 2080 Ti：WPF UIAutomation 验证非法自定义拒绝、权威保存、720p 播放、保存不停止当前画面、重开540p、停止与断开；测试结束恢复宿主配置和本地设备记录。
- 网页 `test:encoding:browser` 使用101实际部署页面，逐档保存/重开并核验实际解码宽高；`VD_HOLD_SECONDS=60` 验证720p持续播放，记录总帧与丢帧，不能只用媒体时间当呈现结果。报告位于客户端 artifacts/client-controls-20261202。
- WPF 包6fa1d1c69313、Android APK0.3/versionCode3、GPU包1.0.0-1e86158c65f3及网页插件已分发到withplugin与101/61。61仅部署/摘要及运行状态检查，不测GPU性能。宿主EXE未修改。
- Android构建0错误、5项已有API弃用警告，v3签名验证通过，APK SHA-256：b90613c20e858e7fb2d5c45ed637f1592027eff994d726acff580664b218a333。用户明确只构建，不安装、不切换手机ASR应用，因此MediaCodec、旋转、后台返回及实际音频/输入仍待实机验收。

101/RTX 2080 Ti 实际部署页面七档播放/重开通过：WebRTC 720p 连续 60.028 秒、1458 帧、0 丢帧；fMP4 连续 60.725 秒、1463 总帧、79 丢帧、1384 实际呈现帧。fMP4 使用 D3D11VideoDecoder，起播/低缓存保护保留约250ms余量；该缓冲目标不是测得的端到端延迟。

最终网页低缓存保护更新后，再次在已部署页面完成 WebRTC 七档短回归，全部通过并恢复原配置；60秒统计来自上述独立持续播放轮次。

## WPF原协议依赖与错误提示（2026-12-02）

- npm run prepare:protocol、npm run test:protocol：完整15程序集的清单SHA256、三类设置/属性类型解析、独立缺失Xenko.VR负例通过；package:native内置同一门槛。
- npm run test:direct-error:windows -- -ClientPath <新版exe> -ReportPath <json>：在交互Windows桌面执行。101错误账户实际验证具体失败保留2秒并可重试，通过。
- 101运行417492bef51d --direct-test 192.168.1.61 dwgx <报告>，首次及两次重连均30帧1280×800，音频字节非零；同机插件--native-test回归30帧1280×720。报告artifacts/direct-fix-20261202，媒体写盘0。
- 最终回归：npm run test:native 10项、npm run test:video-options 27项通过；两机插件健康、UDP38850及changlog.txt哈希一致，服务端EXE哈希保持不变。

## 2026-12-02 真实传输及帧间隔

- `npm run test:native` 17 项通过：有界接收队列、关键帧恢复、传输选择/能力拒绝、SPS 非法输入及既有解析检查。
- `npm run test:ui` 插件控制会话及四种网页视口通过。Linux Chromium 在30秒启动限时下两次超时；临时启动器扩大到90秒后原测试全部通过，未降低断言。
- `npm run package:native` 版本57572b991b35、505文件；协议依赖真实加载与缺失负例通过，仅既有 CS4014 构建警告。
- 101 WPF 720p 每路120秒：fMP4 3592帧、RTC 3561帧，接收/实际呈现 >100ms 均0；音频字节均非零。与锁修复前同配置对照，>500ms 接收间隔48/46次降为0。
- `npm run test:transports:browser -- <CDP> <URL> <报告>` 验证真实fMP4→RTC→fMP4及requestVideoFrameCallback间隔；`test:video-options:windows` 验证本地选择不打断当前视频、显式重开换路和720p→540p。实机结果见本轮任务验收。

界面回环测试边界：初轮偶发断开经连接日志与宿主 last-host-error.log 定位为原厂 IInputInjection 的 EndpointNotFoundException（VirtualDesktop.Service.exe 虽在运行）；不是RTC协商结论。媒体自测明确关闭当前测试窗口的键鼠转发，防止镜像反馈。脚本同时等待下拉条目展开及换路后的真实尺寸，等待期限覆盖55秒RTC建联上限。输入服务端点仍需独立诊断，不计入本轮媒体验收。

最终界面回归：pacing-ui-repeat-6/7/8 三轮均通过全部七项；含真实RTC/fMP4换路、换路后尺寸、保存不打断、显式540p重开、停止/断开，宿主配置恢复auto/720p/low300。


## 2026-12-03 原协议开关与画面布局

`npm run test:native`24项、`npm run test:video-options`33项、`npm run test:ui`控制会话与4种网页视口通过；Streamer `npm test`335项通过。`npm run publish:test:render`生成Windows实机工具，运行`NativeRenderSmoke.exe <报告路径>`：内存/GPU两路，540/544与1080/1088、行尾32字节填充，六灰阶采样验证有效画面和UV平面正确；工具须在已登录桌面运行。测试图不保存视频。

Windows `test:video-options:windows`新增原协议开关往返并恢复，支持Expected720/Expected540参数适应61的16:10画面，八项通过。报告中的瞬时FPS包含建联过渡，不能代替长测。原协议对照每路30秒，分别记录接收/呈现/解码与宿主编码调用耗时，101未唤醒。

## 2026-12-03 原协议默认原厂回归

完成验证：Host 335 项、客户端设置 34 项、Host/SDK/RemoteGamepad 与 WPF 构建通过。61 新版 WPF 0cb22e9adb01 原协议15秒播放767帧，1280×800，接收/呈现 P50=17ms、P95=19ms，>100ms=0；状态 nativeComputeEnabled=false、lastEncoder=native。Host/SDK/RemoteGamepad 及 WPF 已更新61和分发目录并逐文件校验，原厂EXE不变，101保持睡眠。报告 artifacts/vendor-default-20261203。

覆盖新配置、缺字段旧配置、显式true/false跨实例保留、初始化广播、客户端权威值及断线重置。原协议实机报告采用15秒短测，不替代长时性能基准。

## Lossless Scaling Wine 启动探测

2026-12-03：Wine 11.17、独立 Xvnc 1280×720 和 Intel HD 610/Mesa 硬件加速；隔离副本初始化后，25 FPS 测试窗口可绘制，Lossless Scaling 3.2 在 Core.Init 异常退出。DXGI DuplicateOutput1 记录 stub，设置 WGC 后仍有同样异常及 DXGI 探测，未得到可用主界面，故插帧、超采样、性能及客户端窗口集成均未通过实测。首次禁用 mscoree 导致自包含 .NET 依赖错误，正式观察重试已恢复 mscoree。原始文件未修改，测试图形进程退出；日志和截图位于 /mnt/AASC/tmp/lossless-wine-test-20261203/。

WGC 补充：Wine 初始版本配置为 Windows 10 build 19045；仅在隔离前缀中将 winecfg 设为 Windows 11、注册表 build 设为 26100 后再次启动，仍记录 DXGI DuplicateOutput1 stub 和 Core.Init SEHException。此兼容版本设置不等同真实 Windows 11 24H2。日志为 application-wgc-win11.log。

## Lossless Scaling 61 原生启动及目标探测

2026-12-03：Windows 10 build 19044、AMD Custom GPU 0405；Lossless Scaling 3.2 独立副本启动成功，EXE 和 DLL 摘要与用户目录一致。Endfield 临时设为窗口800×600、30 FPS，选择 DXGI、LSFG 3.1 ×2、LS1 后应用界面报告目标800×600 → 1067×800。插件 GDI/DXGI 快照显示黑色背景与未放大的源窗口；PresentMon 观察到大量 ETW 丢失，无有效呈现数据。故实际显示是否放大、生成帧是否可见、原协议是否捕获结果、性能及延迟均未验证。游戏恢复全屏1280×800、60 FPS，测试进程停止。测试目录为 D:\AASC-Data\Tools\LosslessScaling-test-20261203，截图保存在 /mnt/AASC/tmp/secure-capture-build/。
