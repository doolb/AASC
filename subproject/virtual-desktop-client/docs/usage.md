# 使用统一入口

浏览器的 WebRTC 媒体会读取宿主 `network.ice` 权威 STUN 配置，更新在下一次视频会话生效；未配置或旧宿主使用空列表。当前插件只接受内网 STUN，不能据此进行公网打洞；外网还需要双方可达的安全信令和可用 STUN。WPF 和 Android 已增加原协议 UDP 聚合试验入口，尚未完成真实设备验收。

WPF 设备页仍保留“原协议直连”，局域网直连不需要 Relay、STUN 或聚合网关。选择“原协议 UDP 聚合”可试用新入口：填写宿主 IPv4、原厂账户、网关 TCP 端口、网关证书 SHA-256 指纹和已登记的本机设备 PFX；证书密码只用于本次连接。宿主要求 Relay 授权时，再填写目录 WSS 地址、目录服务证书指纹和宿主设备证书指纹；内网可不填 STUN。视频仍在原窗口播放。服务端配置见[原协议网关说明](../../virtual-desktop-streamer/docs/usage/original-tunnel-lan.md)。目前仅完成隔离网络假原协议服务测试，真实 Windows Streamer、音画输入、Android 和跨 NAT 尚待验证。

WPF 的 UDP 聚合另可勾选“通过反向 Relay 连接”：不必填写宿主 IPv4，须填写原厂账户、网关端口、本机 PFX、网关证书指纹及其证书中的 DNS 名称或 IP，并在 Relay 授权区域填写目录 WSS 地址、目录证书指纹和宿主设备证书指纹。网关证书名称仅用于内层 TLS 校验，不能随意填写；此路径当前只中转信令，不代表 UDP 穿透或视频中转已验收。

Android 设备页保留“开始原生视频”的局域网直连；另有“开始 UDP 聚合视频”入口。后者进入播放器后，在设备面板通过系统文件选择器选择本机已授权 PFX，填写网关指纹和端口，并在宿主要求时填写 Relay 授权信息；证书密码仅保留在当前页面内存。该代码尚未在 Android 设备上验收，调试包没有安装或发布。

Android 原生原协议和插件视频的“键盘 / 鼠标”面板提供本地按键映射：开启后点“编辑按键映射”，添加单键、`CTRL+A` 一类 2–4 键组合或 WASD 方向摇杆，在画面上拖动控件，选中后可缩放或删除；选择保存后写入应用私有目录，取消不保存。关闭映射、切换工具、退后台和断开时释放映射输入。当前尚不支持鼠标键、宏、3D 视角或多方案库；界面和实际远端输入仍待 Android 真机验收。

原协议探针报告的 `videoPackets.framePackets` 与 `slicePackets` 分开统计；`elapsedSeconds` 是本机单调到达观察跨度。WPF按实际到达间隔生成可变时间戳，适配服务端帧序号控制，不再按固定60FPS累加。`timings.presented` 只有窗口实际可见时才可用于播放评估；统计不能直接当作游戏进程FPS或网络端到端延迟。此时序行为保留；增强实验版另见下方说明。

普通网页可选择“300 KB/s（低带宽）”档位，保存后下次启动视频生效；配置会在重连时恢复。视频上限1.5Mbps、声音48kbps、帧率30fps，丢包时降低宿主编码码率；实际分辨率沿用宿主。WPF与Android默认参数不变。网页专用服务端工作组件通过 `npm run publish:browser-core` 构建.NET10自包含版本，与BrowserMedia成套部署。

网页打开 `http://192.168.1.101:38960/`，输入管理页设置的 Token；无需打开视频即可使用宿主音频和控制，截图、监控、电源按实际能力启用。普通浏览器进入工作台点击“开始视频”，通过 MediaStream 播放 H.264/Opus；“播放声音”启用声音。停止、截图和重新连接均可使用。管理页为 `http://192.168.1.101:38890/`。

Windows 使用桌面的 `Virtual Desktop Unified` 或 `Virtual Desktop Native`，两者现在打开同一套 .NET 10 WPF 原生控件界面。设备页填写地址、端口和 Token，点击“连接音频与控制”，随后在工作台“开始视频”。声音、宿主截图、键鼠快捷键、手柄、性能和电源集中在可收起控制中心。默认入口和 `--native` 均无需 WebView2、客户端 FFmpeg、厂商 DLL 或 Core；`--native-test` 私有文件回归入口继续保留。

WPF 经现有插件 WS v2 接收 H.264/fMP4 与 PCM，继续使用 Media Foundation、D3D11 和 NAudio。停止视频保留控制连接；失焦、切换工具、断开和关闭释放输入。独立截图显示后，界面等待服务端 `desktop.ready` 归还临时媒体租约，再允许启动视频。真实设备睡眠有确认框。

Android 0.2（versionCode 2）入口使用 .NET Android 原生控件，设备页可连接插件控制中心，独立播放声音使用 AudioTrack。原生视频单独填写原厂账号，进入原生工作台后继续 DirectSession、MediaCodec/AudioTrack 及既有协议程序集。开始原生视频前，通过插件停止媒体并等待心跳同步回执，再关闭插件会话；不跨 Activity 传递 Token。视频工作台按画面/声音、键鼠、手柄、设备分组，工具可收起，返回或后台释放输入。三端现已接入文本复制与中文输入转发（Windows/Android 真机物理 IME 与双向剪切板体验待实机验收），原生多点触控及更多设备兼容仍待后续。

Token 只存在客户端会话内存，重新打开需再次输入；服务端把用户设置保存到私有目录，重启仍使用同一个。设置入口在管理页“设置连接令牌”，支持短值、长值和中文，首尾空格属于令牌内容；没有业务层 min/max，仍受通用消息和 HTTP 容量约束。空字符串暂按未设置处理，LAN 仍需非空 Token。本机 `127.0.0.1:38890` 自动显示插件，可主动查看/复制/隐藏当前 Token；`127.0.0.1:38960` 可留空连接。本机指访问者所在机器，远程即使认证也不能读取 Token。

构建：`npm run package:native` 在全新 `artifacts/native-ui-*` 目录发布并生成逐项 SHA-256 清单，避免旧 WebView2 文件混入；`npm run publish:native` 保留原发布入口。UI自测：`npm run test:ui`；拆封自测：`npm run test:native -- <宿主fMP4>`；共享输入等：`npm test`（仅装 .NET 10 的 Linux 可加 `DOTNET_ROLL_FORWARD=Major`）。Android 构建继续用 `npm run build:android` 与已有 VendorAssembliesDir/AndroidSdkDirectory。运行时、厂商 DLL、APK、ZIP 和凭据不提交 Git。

Windows 安装可用 `npm run install:native:windows -- -Source <全新包目录> -ReportPath <报告>`（可选 `-Root` 指定工具目录、`-UpdateShortcuts` 更新桌面入口）；脚本先校验并暂存，再将现行版本轮转至 `previous-client`，新版本放入固定目录 `client` 并写入 `latest.txt`（`client/Client.Wpf.exe`）。仅更新网页资源时，Streamer 提供 `npm run install:client-web:windows -- -ReportPath <报告>`，备份旧插件并在失败时恢复，不改变媒体配置。

服务端构建、部署和真实回归见 [Streamer 使用说明](../../virtual-desktop-streamer/docs/usage/unified-client.md)。

网页需要可协商宿主 H.264 profile 的浏览器；101 默认图形环境已实际通过，禁用 GPU 的测试配置曾缺少 High 编码族而拒绝连接。不要把不兼容的 profile 伪装为 Baseline。新网页视频会话采用 WebRTC，认证、控制和附加功能仍使用 WS；只播放无视频系统音频时仍为既有 PCM/WebAudio。WPF 与 Android 保留现有路径，三端UI更新需要各自新客户端包，媒体分流方式延续既有实现。服务端 Core/厂商协议 DLL/FFmpeg 仍为宿主码流桥接组件。

## 单入口版本（2026-11-27）

设备页进入会话后，通过画面边缘的“控制中心”按钮打开播放、声音、输入和设备工具。视频区域可直接点击、拖动、滚轮；收起工具恢复画面空间。WPF和Android使用原生控件，网页使用WebRTC。

WPF已安装101的`D:\AASC-Tools\NativeWpf\b1e3cc80d238\Client.Wpf.exe`，桌面Native/Unified均已更新。单文件包含.NET运行时，首次启动仍会在临时目录解包原生库。服务端各辅助EXE可单文件发布，但动态插件和厂商运行依赖继续独立保留。

复现发布：在对应子工程执行`dotnet publish <csproj> -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -o <全新产物目录>`。不启用裁剪；WPF为src/Client.Wpf，服务端为tools/BrowserMedia、tools/PluginFeatures，以及客户端src/Client.BrowserCore。发布到新版本目录并实测后才清理旧目录。

## Windows 原生控制中心

视频画面可直接操作鼠标，默认绝对定位；控制中心的“键盘 / 鼠标”可关闭转发或切换相对模式。相对模式在聚焦视频后回位鼠标，适合持续移动；Ctrl+Esc 释放并切换转发。无视频时可在键鼠控制区聚焦后输入键盘、拖动相对鼠标，按钮提供左右点击。

F1 查看帮助；本地界面 F11 全屏、Alt+I 转发、Alt+1/2 模式、Alt+T 主题、Ctrl+加/减/0 缩放、Alt+C 连接/断开、Alt+W 唤醒、Alt+V 保存 MAC。视频聚焦时普通按键交给远端，Ctrl+Esc 始终为本地释放组合键。

手柄面板选择本机 XInput 槽位 0–3 映射到插件的单手柄通道，支持原有震动与虚拟扳机；设备面板显示分项遥测、主题、缩放和限长日志。不能读取的功耗等字段显示“--”。主机地址/MAC 保存到 device.json，Windows 本地主题/缩放/鼠标模式/槽位保存到 windows.json；认证令牌不写入这两个文件。睡眠设置继续由插件返回权威配置。

`npm run publish:native:single` 输出 artifacts/native-single/Client.Wpf.exe；使用压缩并完整解包的 .NET 10 自包含发布，首次启动会展开运行时，不是 NativeAOT。

### Tools 实际路径（2026-11-27 更新）

`D:\AASC-Tools` 已迁入 `D:\AASC-Data\Tools`，旧位置不保留联接。BrowserMedia、StreamerPlugins、NativeWpf、StreamerBackups、dnSpyEx 和 Temp 都位于 Tools 下。插件配置、桌面 Native/Unified 快捷方式与防火墙程序路径直接指向新位置；部署脚本默认根目录与备份路径也已同步。`%LOCALAPPDATA%\AASC` 到 `D:\AASC-Data` 的联接仍保留，因此可经原 LocalAppData 目录访问 Tools。

## 三端编码设置（2026-12-02）

连接插件后，在“控制中心 → 画面 / 声音”设置视频来源（auto 自动、compute 自研 GPU、native 原厂）、编码分辨率和带宽预算。原尺寸、1080p、900p、720p、540p、360p，以及自定义最大宽高均可选择；默认 720p。自定义边界为 16–4096 偶数，宽高乘积不超过 4194304，保持原画面比例、不放大、不改变宿主显示模式。缩放仅用于 Compute。

点击“保存编码设置”后，以宿主回执为准；设置由宿主保存并同步其他客户端。已开始的视频继续使用原参数，点击“按已保存设置重新开始视频”应用新值。分组保存失败时会回填已收到的宿主值，之前成功保存的组不会回滚。未连接、未收到配置或旧宿主缺少字段时不可编辑。原厂直连模式没有这组插件设置。

low300 为低带宽目标，standard 为标准档位；Compute 的 WPF、Android/fMP4 和网页 WebRTC 共用预算。它不是硬性流量上限。当前编码统计与已保存设置分别显示，产码率不等同于网卡流量。

Android0.4/versionCode4提供“开始插件视频”，使用插件令牌连接，无需原厂账号；H.264/fMP4由MediaCodec原生解码。原厂视频入口使用原厂账号，并按本机单调微秒生成严格递增提交时间；`VDClient video-arrival`日志区分整帧与切片，不能相加当FPS。当前APK位于分发目录 `AASC/Tools/AndroidClient/virtual-desktop-client-v4.apk`，已构建/签名校验，尚未安装手机或验收实际播放。

网页配套工作进程版本 `b4ee4f5961f5` 已同步分发目录和61，界面不变，原协议fMP4不再固定合成60FPS，RTC两档按有效采样时间推进。中转到达时间不是采集时间，fMP4仍有现有缓存和呈现丢弃边界；WPF保持 `66104fde99ef`。

WPF原协议发行包需使用包含完整assemblies目录的版本；2026-12-02修正版为417492bef51d。101/61桌面快捷方式已更新，关闭旧窗口后重新打开生效。连接失败会保留具体原因；若提示缺少Xenko.VR.dll，请使用完整新版目录，不只替换EXE。

## 插件视频连接方式

WPF 和网页在“画面与声音”中选择自动、WebRTC 或 WebSocket＋fMP4。自动优先可用 WebRTC；界面显示本次实际使用的传输。修改选择会保存到当前客户端，正在播放的视频不变，点击重新开始后生效。编码来源、分辨率和带宽预算仍是宿主共享设置；原协议直连不使用此插件传输选择。


## 原协议自研编码器开关

先以插件方式连接宿主，打开“画面/声音→宿主编码设置”，修改“原协议使用自研 Compute”并保存，然后断开并重连原协议。默认关闭，使用原厂编码器；旧配置缺字段同样关闭，明确保存的开启或关闭值继续保留。配置为宿主共享值，需插件认证权限，正在运行的原协议不会热切换。刷新状态可查看最近实际选择和回退原因；“最近”不代表此刻仍在运行。该开关也控制插件借用原厂编码链路的native来源，独立DXGI/Compute来源不变。

61本轮1280×800回环中，自研约30FPS、原厂约60FPS；帧率受实际内容与硬件影响，不保证所有环境相同。WPF5cbd2ec93795已更新61与分发目录，101等待唤醒后更新。

## WPF 实验画质增强

客户端发行目录已包含由用户提供的着色器，在控制中心“画面/声音 → 本机画质增强”选择 LS1、勾选 LSFG 帧生成或组合，然后点击启动。需要先开始播放。资源从程序目录 `shaders/lsfg` 自动读取，无需选择文件，也无需原 Lossless.dll。结果显示在原视频区域；停止按钮恢复普通播放。客户端默认不启用，选项保存在 `%LOCALAPPDATA%/AASC/VDClient/inwindow-enhancement.json`；FSR 尚未接入。

重新构建发行包时需要 C++20 的 MinGW-w64 编译器，以及用户提前从自备 DLL 提取的资源。Linux 默认为 `x86_64-w64-mingw32-g++`，Windows 默认为 `g++`，可通过 `AASC_LSFG_CXX` 指定编译器。以下示例中的输出目录须为新目录：

```sh
npm run extract:lsfg -- "<Lossless.dll路径>" "<新资源目录>" --include-ls1
npm run test:lsfg-resources -- "<新资源目录>"
AASC_LSFG_RESOURCES="<资源目录>" npm run package:native
```

打包前校验 69 个资源及摘要，复制到客户端程序目录并列入发行清单；不复制原 DLL。已清理构建目录时，还需把 `VD_LAN_ASSEMBLIES` 指向用户已有的原协议程序集目录；本机保留副本位于 `/mnt/AASC/tmp/virtual-desktop-client-build-inputs/android-vendor`。资源不提交 Git。

选择帧生成模式“补足目标帧率”和目标输出帧率（默认 60 FPS），客户端按相邻源帧时间间隔生成多张不同时间位置的中间画面；例如 10 FPS 到 60 FPS 在每对源帧间生成 5 张。也可选择“固定 ×2”，每对源帧生成一张；该模式不会自动切换或停用。目标支持自动及 30–360 FPS 常见档位，运行中可以调整，更换算法或上采样需先停止增强。

插值必须等待下一张源帧，因此低源帧率会增加约一个源帧间隔的延迟；没有新源帧时不会凭空预测运动。实际输出受屏幕刷新率、GPU 性能及源画面质量限制。解码与呈现分别运行，处理跟不上时可能替换未处理的解码画面；补足目标模式遇到过期区间时会跳过剩余插值以追赶。状态栏分别显示源画面呈现、生成帧提交、解码画面替换和过期插值计数，提交速率不等于屏幕实际显示 FPS。

61 已完成多档低帧率回放、原生中间位置回读及目标切换测试；物理显示 FPS、硬件解码、真实远程游戏视觉效果及长期性能仍需验收。

Windows GPU 纹理回读：`npm run test:lsfg-native -- <资源目录>`；其他系统可用 `npm run test:lsfg-native -- --build-only` 交叉编译测试程序。

Windows 交互桌面回归：`npm run test:enhancement:windows -- --exe <Client.Wpf.exe> --clip <30FPS-fMP4片段> --output <结果目录>`；可选 `--mode off|ls1|fg|combined|fg60|target30|fgburst|targetswitch|lowswitch|fixedx2|gapchange|low1|low2|low5|low10|low15|low20|low24|all`；`fgburst` 使用 30 FPS 片段模拟三帧成批到达，`targetswitch` 使用 60 FPS 片段检查运行中切换目标，`low10` 和 `lowswitch` 使用 10 FPS 片段，`gapchange` 使用先 1 FPS 后 30 FPS 的片段。自测从程序目录读取资源，不将生成提交计数当作显示 FPS。

## 中文输入转发与文本剪贴板同步（2026-12-05）

- **Windows WPF**：
  - 视频窗口与控制触控区（`TouchPad`）不再误发中文输入法 `VK_PROCESSKEY (229)` 键码；本地中文输入法选词上屏结果自动经 `TextInput` 转发到宿主前台焦点，不影响英文游戏扫描码按键。
  - “键盘 / 鼠标”面板提供多行中文/文本输入框与“发送文本”按钮，以及“读取宿主剪贴板”“发送本机剪贴板”“自动同步剪贴板”（默认开启并保存到 `windows.json` 的 `SyncClipboard`）。开启自动同步时，宿主剪贴板变更自动写入本机剪贴板，且窗口通过 Win32 `AddClipboardFormatListener`（`WM_CLIPBOARDUPDATE`）及 `Activated` 实时捕获本机剪贴板变更并自动推回宿主。
  - 切换到“原协议直连”模式时，客户端使用已输入的 `Account`（Streamer 原协议用户名）自动在后台连接同地址 `38960` 插件控制端口，同样支持中文输入与双向文本剪贴板同步；插件服务未开启或网络不可达时不影响原有直连音视频。
- **Web 网页端**：
  - “键盘与鼠标”面板新增中文/文本输入区与“中文上屏即转发”开关（默认开启）：支持浏览器中文输入法选词上屏即时发送、整段粘贴发送，全局键盘模式过滤 `isComposing`/`229`。
  - 新增“发送到宿主剪贴板”“读取宿主剪贴板”“自动双向同步剪贴板”开关（默认勾选并在支持 `clipboard` 时自动订阅）、只读预览区及“复制宿主文本”按钮（非 HTTPS 局域网自动回退 `execCommand('copy')`）；支持非编辑态页面 `paste` 事件与窗口 `focus` 权限允许时自动将本机剪贴板同步到宿主。
- **Android 端**：
  - 插件工作台（`UnifiedActivity`）与原协议直连工作台（`MainActivity`）的“键盘 / 鼠标”面板均提供中文输入转发、“读取宿主剪贴板并复制”“发送本机剪贴板到宿主”及“自动双向同步剪贴板”开关（默认开启）：连接后自动接收宿主剪贴板写入系统 `ClipboardManager`，并在应用切回前台获焦（`OnWindowFocusChanged`）时自动把手机端新复制文本推给宿主。原协议直连 `MainActivity` 自动用原厂 `account` 后台建立 `38960` 控制辅助连接，不可用时回退旧有字符映射。
