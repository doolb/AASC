# 统一客户端

网页入口为 `http://192.168.1.101:38960/`，管理入口为 `http://192.168.1.101:38890/`。保持局域网 HTTP 和原管理令牌。公共网页源码只有 `virtual-desktop-client/web/index.html` 一份，由插件嵌入供浏览器使用；WPF XAML与.NET Android原生View分别实现同一布局/工具分组，原生入口不再加载网页。令牌只在会话内存中，认证后清空输入框；本地仅保存地址、原厂账号和 MAC。

无视频模式的音频、键鼠、虚拟手柄和震动由 SDK 主域代理提供。新增相对鼠标、侧键和虚拟桌面坐标。连续视频保持原四通道，由宿主采集和编码；Windows/Android 原生入口保留原解码。普通网页使用 WebRTC 接收 H.264/Opus；Windows 插件仍通过原协议/Core 接收宿主码流，既有 FFmpeg/fMP4 出口交给 BrowserMedia 增量拆封并发送 SRTP，视频不重编码。WPF 现有 fMP4 接收与 Android 原生流程保留。媒体会话临时请求宿主 H.264，退出恢复原编码选择；浏览器需提供匹配的 H.264 编码族，不兼容时明确报错。截图从宿主原码流解码为内存 JPEG，没有独立 GDI/DXGI/WGC 采集器。已有原生连接时拒绝抢占。

监控订阅每秒返回 CPU/内存/GPU/显存/前台 FPS/功耗；最后订阅断开结束工作进程。缺失项返回 null 和提供者原因。自动睡眠默认关闭，经 config.set 持久化、广播和重连补发；最后插件连接断开六十秒后尝试睡眠，重连/关闭/卸载取消，原生视频活跃时跳过。手动睡眠的接受回执不保证操作系统已成功睡眠。Windows/Android 原生桥发送 WOL；普通网页不能在目标睡眠后要求目标唤醒自己。真实睡眠、网卡 WOL 和物理手柄效果需要相应硬件环境。

## 构建

Streamer 执行 `npm run build`、`npm test`；客户端执行 `npm run build`、`npm test`。Android 用 `npm run build:android -- -p:VendorAssembliesDir=<原厂程序集目录> -p:AndroidSdkDirectory=<SDK目录>`，可用 VD_ANDROID_DOTNET 指定已安装 Android workload 的 dotnet。

当前 Windows 原生客户端使用 .NET 10，执行客户端 `npm run publish:native` 即可，已不需要客户端 Core/厂商 DLL/FFmpeg。下面的完整服务组件打包仅适用于服务器；服务器保留已验证的 Core 10。旧 Core 源码目标 .NET 6，厂商加密兼容尚未完成；Features 独立使用自包含 .NET 10。Streamer 执行 publish:features，客户端执行 publish:core、publish:windows，再执行 Streamer 的 `npm run package:unified -- <原厂程序集目录>`。运行文件、厂商程序集和 PresentMon 二进制仅保留在本机构建包，不提交 Git。生成补丁使用 `npm run patch:media -- <指定原件> src/Plugin.Host/bin/Release/net471 <全新输出目录>`。

Windows install:unified:windows 需要 MediaDirectory、WorkersDirectory、Account、ReportPath，运行组件和备份默认写入 D 盘，逐项校验摘要并保留原件、令牌与配置，启动失败自动恢复。data/remote-gamepad/remote-gamepad.json 中的 port/corePath/featuresPath/assembliesDirectory/ffmpegPath/account 只由本地部署设置，网络不能指定可执行文件或命令行。

## 协议与验证

不传 protocol 的 v1 会话保留原 PCM 二进制。v2 认证携带 protocol=2，二进制首字节 1=PCM、2=fMP4、3=JPEG，帧长度由 WebSocket 提供；操作编号 id 经文本 pending/ready/operation.error 回传。配置只经 config.set 修改，config.current 仅广播新版会话；监控只发给订阅端。媒体启动异步执行，不占用心跳/停止接收循环。断线、失焦和停止释放输入与震动。

插件内同机模式固定厂商版本，主域提供四个仅回环的临时端口和私有 AES 描述，复用原消息/视频/音频/输入流与状态事件。原生直连入口另保留临时 UDP 源端口发现兼容路径。原厂固定端口环境的 10013 不通过修改全局端口策略处理。

视频启动后，可点击“播放系统音频”启用同一原协议连接的声音；音频初始化不会阻塞视频。侧键/虚拟桌面增强属于无视频控制，原视频输入仍以原厂协议支持范围为准。

test:unified:protocol 检查连续 H.264/fMP4 与播放中截图；test:media:web 检查真实 PCM/网页输入，test:unified:web 检查真实宿主截图和 MSE；test:media:windows 检查实际键鼠/手柄/音频，test:unified:windows 检查真实 XInput 震动往返和监控。睡眠状态机使用假执行器测试，不能因此声称真实机器已睡眠或唤醒。

新 WPF 默认入口与视频工作台均为原生控件，无需 WebView2 Runtime；`npm run start:unified:windows -- -ClientPath <EXE>` 直接启动。旧启动参数 BrowserExecutableFolder仅保留签名兼容，不再作为新客户端依赖。

`npm run test:unified:client:windows -- -ClientPath <新包EXE> -TokenPath <私有文件> -ReportPath <结果>` 主动启动明确指定的新包，以原生UIAutomation回归认证、控制中心/监控/截图、原生出画、停止后控制连接保留及退出，不输出凭据。仅页面资源升级可用 `npm run install:client-web:windows -- -ReportPath <结果>`，备份旧插件并保持媒体配置/Token，出错恢复备份；客户端的原生包按独立版本目录安装。

本机浏览器打开 `http://127.0.0.1:38890/` 自动查看插件，或打开 `http://127.0.0.1:38960/` 留空令牌连接音视频/控制。管理页“查看令牌”可显示、复制并隐藏现有局域网令牌；媒体页提供管理页链接。只有实际本机连接可读取令牌，局域网即使认证也不可读取。127.0.0.1 指浏览器所在机器；其他设备继续打开 192.168.1.101 并输入令牌，嵌入式 Windows/Android 客户端继续使用令牌认证。

Windows 当前原生播放器为自包含 .NET 10，不要求系统安装 .NET 10；默认共享页面仍需 WebView2，--native 可直接进入 WPF/MF/D3D11。101 桌面 Native 与 Unified 已指向新包，关闭原生窗口保留统一页插件连接。Android 流程不变。

Token 可在管理页“设置连接令牌”自行修改，服务端持久保存并在重启后继续使用；客户端只存会话内存。新连接使用新值，现有已认证会话不强制踢出。HTTP 页面对 Unicode 使用 AascToken Base64，旧 Bearer 兼容；WS 为 JSON 原文。没有专用最短/最长字符限制，空值暂视为未设置，通用消息/HTTP 容量限制保留。


## 普通网页 WebRTC

访问 `http://192.168.1.101:38960/`，认证后点“WebRTC 视频”，再点“播放系统音频”启用声音。页面通过 RTCPeerConnection/MediaStream 播放；Token、SDP/ICE、控制、截图、监控、电源和配置继续经现有 WS。已有视频租约仍互斥，只播放无视频系统音频时保留 PCM 路径。101 实际浏览器出画/声音、截图、停止重连已通过；WPF 桌面入口无需更新，Android 原生保持现有行为。

构建/部署可用：`npm run build`、`npm test`、`npm run test:browser-media`；先在 virtual-desktop-client 运行 `npm run publish:browser-core`，再回 Streamer 执行 `npm run publish:browser-media`、`npm run package:browser-media`。在 Windows 用 `npm run install:browser-media:windows -- -WorkersDirectory <browser-media目录> -ReportPath <报告.json>`，组件与精确备份默认放 D 盘，同时更新媒体插件、browserMediaPath 与成套 corePath，保留厂商路径、Token、EXE和WPF桌面包。Windows 防火墙仅对对应程序、本机绑定地址和 LocalSubnet 开放 UDP，媒体端口由 ICE 协商。整体安装检测到browser-media时也要求成套core，避免旧工作进程忽略带宽设置。

网页连接后可选择“300 KB/s（低带宽）”或“标准”，下次启动视频生效。服务端通过config.set/current保存并广播，旧配置缺字段时网页默认低带宽；WPF/Android不使用网页档位。低带宽目标为视频1.5Mbps上限、音频48kbps与30fps；根据接收反馈降低至不低于350kbps并缓慢恢复。保留宿主实际分辨率，不修改显示器模式，不承诺固定720p画质；网页显示编码目标而非实测线速。此处总预算为300,000字节/秒，关键帧可能短时突发，需要真实网络约束验收。

组件包括自包含 .NET 10 和锁定的 SIPSorcery/Concentus，无独立 HTTP 服务。现有服务端 Core/厂商 DLL/FFmpeg 仍保留。包版本 3e25971a50e5 已在 101 的 `D:\AASC-Tools\BrowserMedia\3e25971a50e5-81b80976` 安装，211 文件逐项校验。默认图形环境已通过；禁用 GPU 的当前浏览器不提供宿主 High 编码族，不应以修改 SDP 冒充兼容。更多浏览器、弱网与端到端延迟仍待测试。

Windows 实测：`npm run test:webrtc:windows -- <报告.json>`，可用 VD_BROWSER_PATH 指定现有 Chromium。测试会播放十秒低幅度音调，核对实际音频能量，不记录凭据。跨机器传输检查：`npm run test:browser-media -- <ws://宿主:38960/session> <私有Token文件>`，验证真实 UDP/DTLS/SRTP 和完整 H264 帧，不依赖测试机图形能力；浏览器实际解码仍须上述 Windows 测试。

## 中文输入与文本剪贴板同步（2026-12-05）

- 媒体/控制端口（默认 `38960`）除本机回环和管理员令牌外，现已支持以 Streamer 中配置的原协议用户名（`StreamerSettings.Default.Accounts`，忽略大小写）作为认证令牌；管理端口（默认 `38890`）仍严格限制为本机回环或 `admin-token.txt`。
- 通过 `input.send`（`kind: "TextInput"`，`data` 最长 65536 字符）可将中文及各类 Unicode 字符以 Win32 `SendInput(KEYEVENTF_UNICODE)` 注入宿主前台窗口（含原协议直连活跃期），受单会话输入租约与 Windows UIPI 权限约束（不能注入高于 Streamer 权限的 UAC/管理员窗口）。
- 通过 `clipboard.get`、`clipboard.set`（最大 262144 字符）与 `clipboard.subscribe` 支持文本剪贴板双向读取、写入及 300ms 按需变化推送；客户端通过 `clipboard.set` 更新宿主剪贴板后会同步推送给其他已订阅客户端，同时通过序列号跳过发送方自身回声。

## 局域网分项委派

在插件数据目录放置受管理员保护的 `remote-access.json`。使用版本 1，`profiles` 最多 64 份，`allowLegacy` 默认关闭旧免令牌和账号入口。已配置的管理令牌保持独立。没有策略文件时沿用原有连接规则。委派令牌使用 `vda1.` 加 32 个随机字节的无填充 Base64URL 编码，客户端填完整令牌。宿主只保存完整令牌 UTF-8 的小写 SHA-256 到 `tokenSha256`。每项另有唯一 `id`、Unix 秒 `expiresAt` 和明确的 `allow` 数组。失效后断开，撤销时从数组移除对应项并原子替换文件。保留空数组可继续禁止旧入口。请先在独立测试目录验证，不要通过网页发布权限文件或凭证。

- `media` 授予远程音画与截图，`input` 授予键鼠、文字与手柄。只观看可仅授予 media。
- `clipboard` 单独控制双向文本及 PNG。另有 `telemetry`、`power`、`display` 和 `settings`。更换管理令牌和原协议完整隧道不向委派令牌开放。
- 现有插件 WS 使用局域网明文传输，仅限受控测试网络，不作公网入口。原协议 WSS 的证书和目录权限另行管理。

## 受控文件收发

仅在受控网络使用此功能。给 v2 委派的 `allow` 增加 `files.read` 允许下载，增加 `files.write` 允许上传。默认关闭。用对应委派令牌连接，普通账号、回环空凭证、管理令牌及原协议均不享有文件权限。改动或移除委派会关闭旧会话，换令牌后目录变更。

由宿主管理员独占插件数据目录的写权限。文件区位于 `transfer/user-<id>-<tokenSha256前16位>/`。管理员把愿意发送的普通文件放到 `outbox`，收到的文件在 `inbox`。不要把这些目录接入自动执行、同步启动项或其他用户可写的路径。仅在本地磁盘使用，不支持链接与子目录下载。首批最多列 128 个文件。每项上限 256 MiB，接收与暂存共 1 GiB，至少保留 16 MiB 空间。不覆盖同名目标，文件名最多 128 个字符、UTF-8 不超过 220 字节。保持连接才能继续已暂停的任务，断开后须重新选择文件。

## 需要现场同意的协助

在对应的 `remote-access.json` 委派对象中设置 `"requireConsent": true`，只授予所需的 `allow` 权限。Windows 宿主操作员在本机通过浏览器访问回环地址 127.0.0.1 的插件端口，以管理令牌主动连接本机地址。控制中心的「设备」页可打开本机接待。受邀者用委派令牌正常连接，30 秒内确认或拒绝。批准前核对显示的委派 id 和权限，若其他控制者正占用，可明确断开指定控制者后重新确认。请勿把管理令牌交给申请人。

接待时需保持本机页面可见，点「结束共享」、隐藏或关闭页面、接待失去连接会停止本次经同意的协助。失去接待心跳时最长约 6 秒后启动回收。未勾选现场同意的普通委派与原协议连接仍按各自规则运行。人数只包括当前插件中有输入权限的连接，不含正在接待的管理页。

## 快捷应用与辅助唤醒

连接被授权的插件后，在设备页进入「当前设备的快捷操作」或在控制中心的设备页展开「快捷应用与辅助唤醒」。选择「编辑快捷列表」，搜索、添加和排序后保存。目录变更时需要确认放弃旧草稿再刷新。最多 16 项。已有其他控制者或正在播放视频时先停止占用。点击启动或经已连接的辅助设备唤醒前，核对目标并确认。同一目标两次操作至少间隔 10 秒。辅助设备离线时无法转发，发包成功仍需检查目标是否开机。

插件管理员给对应委派设置 `apps` 或 `wake`，并在受保护的插件数据目录手工维护 `remote-shortcuts.json`。以版本 1 的 `version` 和最多 64 项的 `items` 数组保存。每项包括唯一 `id`、`title`、`profiles`（允许的委派 id 数组）和 `kind`。类型 `app` 另需 `executable` 字段指定固定本地 exe 的完整路径及 `sha256`。只登记安全的普通应用，不能使用启动器、解释器、可写下载目录或符号链接。仅普通 Windows 交互用户可执行，服务会话或提升权限的进程不支持。类型 `wake` 只需增加 `mac`，使用目标有线网卡的单播地址，网卡、固件、供电、辅助机在线和同一局域网广播均须可用。客户端不直接编辑此文件。

## 代发网络唤醒

反向宿主连接支持唤醒的 Relay 时自动登记活动私网 IPv4 有线及无线网卡的 MAC、网段与默认网关的匹配摘要。换网或换卡后重新连接以更新登记。两台电脑须使用同一账号并授权控制端，转发机须在线。代发时复核本地接口，只向匹配网段的广播地址发送三次 UDP 9 魔术包，无需新增公网监听端口。目标电脑需要网卡、固件和电源状态支持 WOL。发送成功不保证目标上线。
