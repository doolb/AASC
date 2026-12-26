# 统一客户端

用户已确认 Windows、Android 和网页统一到本工程；remote-gamepad 其余服务功能由 Streamer 插件提供。画面来源统一为宿主，连续视频保留原协议。完整服务设计见 [Streamer 接入方案](../../../virtual-desktop-streamer/docs/design/remote-gamepad-unification.md)。

共享网页作为插件功能界面，Windows/Android 嵌入并提供受限的原生手柄、震动和 WOL 桥接；已有原生视频/解码入口保留。Windows/Android 连续视频继续直连原四通道，读取帧元数据震动；网页通过 Windows 插件内适配原协议宿主编码流。无视频时使用插件 SDK 音频/输入；原生视频模式使用原生音频/输入，附加监控与电源仍由插件会话提供，避免双重注入。

统一目标、模式、插件端口、MAC 与状态展示；账号用于原协议发现，管理令牌用于插件会话，不混用。令牌只留会话内存，不写 URL、日志或普通配置文件。功能按服务端与本机实际能力开启，不把不可用数据显示为零。

原生视频帧的 LeftVibration/RightVibration 交给目标手柄输出器，断线、失焦和反馈过期归零。浏览器能力受实际 API 支持影响；WOL 在 Windows/Android 原生侧发送，不依赖睡眠中的目标。没有 Linux 中转，也不迁入独立采集器。

## 实施结果与边界

共享网页已同时嵌入 Windows WebView2、Android WebView 和 Streamer 插件。SDK 无视频路径提供原宿主 PCM/键鼠/虚拟手柄及反馈；视频模式由宿主原协议负责采集编码和音频输入，网页通过 Windows 插件内 H.264 容器封装播放。视频不等待本机音频初始化，声音按钮启用原连接 PCM。截图包括独立单帧和视频中截图，均从宿主流解码。

原生桥只对打包的本地页面开放，限制导航、消息类型、大小和振幅。Android 后台关闭会话，Windows 失焦停止输出与震动，原生直连两端也设置反馈过期清零。浏览器仅保存地址/MAC/原厂账号，令牌认证后清空。无视频侧键和虚拟桌面坐标已实现，原视频模式保留原厂三个鼠标按钮的能力边界。

Android 9 的设备振动器合并左右幅度；硬件振动效果、实际睡眠及网卡唤醒仍需硬件验收。原厂完整直连入口保留，但不能将插件回环会话的成功等同于完整头显兼容矩阵已通过。


## 本机免令牌（2026-11-26 已部署）

共享网页拟允许目标为本机 127.0.0.1 时留空令牌，由 Streamer 以真实回环连接及网页来源作最终授权；局域网访问保持原令牌流程。适配唯一共享 web/index.html，使插件、Windows 与 Android 资源来源一致。已实现并部署，共享网页和本机/LAN 实测通过。

用户确认两个本机入口免令牌，并增加网页查看令牌：ManagementServer 仅对真实本机、同源/无来源工具的 POST /local-token 返回现有 admin-token.txt，先验证文件大小、非链接和摘要匹配；远程即使携带正确令牌也禁止读取。页面默认隐藏，主动显示/隐藏、可复制，退出/离开清空，不存储或日志输出。媒体页链接到本机管理页；嵌入式客户端仍保留原令牌路径。

## Windows 使用 .NET 6（WPF 已部署，Core 兼容未完成）

用户要求 WPF 客户端使用 .NET 6，明确确认 Core 一并迁移。WPF 改为 net6.0-windows，Core 改为 net6.0，保持自包含 Windows 发布及原协议能力。较新 Stream.ReadExactly/ReadExactlyAsync 以循环读取并在 EOF 抛错的共享实现替代，取消读取使用 .NET 6 支持的 WaitAsync。自测应覆盖短读、截断和取消；Android 仍使用既有目标，不受影响。

兼容发现：原厂提取的 Net 依赖引用 System.Net.Primitives/Sockets 9，默认解析失败后原逻辑会加载提取目录中的 .NET 9 文件，导致 .NET 6 启动失败。改用本次进程 TRUSTED_PLATFORM_ASSEMBLIES 映射优先解析回运行时自带系统库，厂商 DLL 原件与协议均不改写；已在真实 .NET 6.0.36 验证令牌类型及原 NetMessagingClient 构造。

## 无 FFmpeg 与独立客户端（新增需求，范围确认中）

用户选择 WPF 与网页均移除 FFmpeg，并要求像 Android 一样直接播放宿主视频，随后补充“Virtual Desktop 的依赖也去掉”。已提出澄清：客户端不再需要厂商 DLL/原程序，服务端继续现有 Streamer，还是服务端也需脱离；尚未确认。去除 FFmpeg 不能直接把 Annex-B H.264 放入普通 video 标签：网页仍需代码内 fMP4 封装（不解码、不重编码），由浏览器解码；WPF 原生入口用系统解码，截图来自已解码画面。等待确认后整合最终文件范围；尚未实施这次播放链路变更。

.NET 6 当前实测：WPF 自包含 6.0.36 成功启动、实际 UI 认证和断开通过；Core 编译/短读自测通过，但厂商提取程序集含较新系统库引用与类型归属，实际视频不通过。优先当前运行时的绑定仅解决构造阶段，尚不足以兼容全部类型；不能记作 Core 视频验收通过。为保留可用功能，服务端视频工作进程临时恢复已验证的旧版，WPF 仍为 .NET 6。

### 厂商 DLL 实际用途核对

文件格式核对：当前提取的 VirtualDesktop.Net.dll、VirtualDesktop.Interfaces.dll、VirtualDesktop.Core.dll、VirtualDesktop.Mobile.Shared.dll 均含 Mono/.NET 托管程序集，不是 Android ARM 原生共享库。当前用到的协议部分已在 Windows .NET 10 工作进程复用；这不代表所有 Android 平台依赖都可迁移，也不代表现有程序集可直接完整运行于 .NET 6。涉及 Mono.Android、Java/JNI 或 Android 原生 .so 的功能仍需对应平台实现。Android 原有程序集与流程按用户要求保留。

2026-11-26 在 101 再次对照测试：四个 DLL 的 SHA-256 与 Android 提取来源一致，模块均为 ILOnly；目标框架标签分别包含 netstandard2.0、net8.0、net9.0，但实际系统引用均涉及 .NET 9，不能只按标签判断兼容。Mobile.Shared 还引用 Mono.Android 与 Xamarin，因此仅确认当前使用的协议/设置路径可复用。原 .NET 10 工作进程连续视频及视频中截图通过；临时切换 .NET 6 后三个通道连接，LocalPeer 加密通道初始化失败。独立真实 .NET 6.0.36 探针确认厂商 Aes 构造参数归属 System.Security.Cryptography 9，而运行时 Aes 归属 System.Security.Cryptography.Algorithms 6，精确构造匹配为空。已按原始配置字节恢复原工作进程，恢复后再次通过 1058 个视频块、29,602,731 字节及截图/停止测试；未修改厂商 DLL、宿主 EXE 或 Android。

Android 原生直连 DirectSession 也会加载 VirtualDesktop.Net、Interfaces、Mobile.Shared；APK 项目把它们及相关依赖作为 vdassemblies 资源打包。它们承担发现、握手、设置同步和原协议音视频/控制通道，不是 Android 视频解码器；解码使用 MediaCodec，音频使用 AudioTrack，不使用 FFmpeg。默认统一插件网页不直接加载厂商 DLL，但当前服务端视频桥接仍使用它们。Windows Core 同样以厂商 DLL 处理原协议。移除是协议实现替换或宿主接口调整，不是简单删除文件。

## 宿主插件转浏览器协议（2026-11-26 方案待确认）

用户进一步提出通过插件转发为浏览器直接使用的协议。按现有上下文建议保持 Windows VirtualDesktop.Streamer 宿主，客户端独立于厂商 DLL；音视频转 WebRTC，控制和震动走 DataChannel，认证、协商和配置复用现有带 type 的 WebSocket 流程。视频继续由宿主采集和编码，在协商支持的 H.264 profile 下只做 RTP 封装；系统音频 PCM 转 Opus，不声称所有媒体都不编码。无需 Linux 中转。浏览器到插件这一段明确是标准 WebRTC，不能称为浏览器直接理解厂商原协议。

需要补齐宿主编码帧/时间戳/格式/关键帧请求接口，版本受限挂钩按实际原方法审计；浏览器视频源绑定远端 MediaStream，由浏览器解码。截图从宿主画面的解码结果获取。WebRTC 仅拟覆盖网页与 Windows .NET 6 WebView2；这些入口目标不再需要客户端 VirtualDesktop.* DLL、厂商客户端安装或 FFmpeg。Android 按最新要求保留现有原协议、MediaCodec/AudioTrack 与原生输入/震动流程，不作为 WebRTC 替换目标，现用依赖暂保留。仍使用现有 Streamer 宿主及必要 WebRTC/Opus 库，不宣称整个服务端没有依赖。原厂直连入口是否同时移除须在此次范围确认中明确，不能保留会重新引入厂商 DLL 的隐藏必选路径。

已做可行性验证：在真实 Chromium 的 http://192.168.1.101:38960/ 页面，isSecureContext=false，创建 recvonly 视频/音频 transceiver 和 DataChannel，createOffer 包含 H264/90000、opus/48000 与 webrtc-datachannel。仅证明当前浏览器的协商 API 可用，不代表宿主 WebRTC 媒体传输已打通。当前页面接收功能不调用 getUserMedia；未测试摄像头或麦克风。参考 W3C WebRTC、RFC 7742、RFC 7874。

### Android 保留现状与延迟选型（2026-11-26 最新修订）

用户明确 Android 继续现有流程。因此 WebRTC 待确认方案不再包括 Android 媒体迁移、原生入口移除或厂商程序集删除；不修改 Android DirectSession、MediaCodec/AudioTrack 与现有输入反馈链路，共享网页变更也必须保留 Android 原生入口。Windows/网页去依赖仍是待确认方案，不把前一版“全部端统一 WebRTC”作为已授权范围。

Sunshine 是兼容 GameStream 的 Moonlight 服务端实现，不是浏览器原生媒体协议。比较成熟原生 Moonlight 与浏览器 WebRTC，从可控制解码/渲染/排队的程度推断前者通常更容易压低端到端延迟；这不是协议必然差距，也不是本机实测结论。Moonlight 官方 FAQ 的最低延迟模式解码后立即渲染；WebRTC 的 jitterBufferTarget 只是偏好，浏览器会按网络与资源调整实际缓冲。纯浏览器不能直接使用 GameStream 所需的原始 TCP/UDP 接口，仍需适配。

比较应固定同一宿主编码流、分辨率、帧率、码率、网络、显示刷新率和硬解条件，测输入到显示的完整延迟并分列网络、解码、排队和渲染；不拿 ping 或单独解码耗时作总延迟，不承诺固定毫秒数。当前没有部署 Sunshine 或实现 GameStream 插件，仅做官方资料比较。

参考：https://github.com/moonlight-stream/moonlight-docs/wiki/Frequently-Asked-Questions 、https://github.com/moonlight-stream/moonlight-common-c 、https://developer.mozilla.org/en-US/docs/Web/API/RTCRtpReceiver/jitterBufferTarget 。

## Windows 原生播放（2026-11-27，已实现并部署）

用户在 .NET 10 WPF 发布后要求使用原生视频播放。改造前 UnifiedWindow 使用 WebView2/MSE，旧 MainWindow 是 Core 调用 FFmpeg 转 JPEG 再显示；本次已新增系统视频解码入口。Android 的 DirectSession 已使用 MediaCodec 和 AudioTrack；默认统一首页仍是 WebView，两种入口须区分，Android 本次不改变。

已为 virtual-desktop-client 的 .NET 10 Windows 版本新增插件原生播放器：原生 ClientWebSocket 使用现有认证与 v2 协议，接收插件现有 H.264/fMP4；增量解析初始化段和视频样本，恢复带 SPS/PPS 的 Annex-B 与采样时间，交给 Media Foundation 解码、D3D11 呈现。画面仍来自 Streamer，Windows 播放器不再通过 JPEG 连续帧或 FFmpeg 解码；协议接收留在插件侧，此新入口不需要客户端 VirtualDesktop DLL。WebView2 可继续承载管理界面，视频数据不经 JS/Base64 来回复制。

首期限定当前插件已支持的 H.264；HEVC/AV1 不默认承诺。硬件解码须在实际设备核对，支持的系统软件解码仍属于原生解码；不把 API 存在或编译成功记为硬解成功。有界队列、时间戳、参数集与关键帧恢复必须完整处理，不能随意丢弃压缩 P 帧；窗口关闭、断线和设备丢失释放图形资源、音频、输入及震动。

拟修改 Client.Wpf.csproj、UnifiedWindow.cs 和共享 web/index.html 的 Windows 平台入口；新增 NativeVideoWindow、PluginSessionClient、Media/FragmentedMp4Reader、MediaFoundationVideoDecoder 与 D3D11VideoHost/互操作模块，补充 tests/NativeVideoSmoke、发布脚本与使用说明。Core 既有协议实现、服务器现有 fMP4 接口和 Android 原生入口可复用，不把原生播放等同于已经移除服务器侧 FFmpeg 封装或截图依赖；旧 Sender.Wpf 的 TCP 适配也不在本次实现范围内。

认证令牌由用户自设的需求与本播放器一并跟踪，复用宿主统一校验，不在 Windows 中建立第二套令牌。保存的地址与令牌分离；令牌只留会话内存，不进入 URL、日志或普通客户端配置。用户已确认代码范围，现已实现并重新发布。

参考：Microsoft H.264 Video Decoder 要求含起始码及参数集的 Annex-B，支持低延迟和 DXVA 属性；D3D11 媒体链路通过 DXGI Device Manager 接入解码器。https://learn.microsoft.com/en-us/windows/win32/medfound/h-264-video-decoder 、https://learn.microsoft.com/en-us/windows/win32/medfound/supporting-direct3d-11-video-decoding-in-media-foundation 。

当前实现：新 WPF 目标 net10.0-windows，旧 MainWindow/Client.Core 依赖从新包移除。PluginSessionClient 接 WS v2，FragmentedMp4Reader 增量解析 avcC/moof/mdat 并转换 Annex-B；MTA 解码线程使用系统 H.264 MFT 与 D3D11，保持可见 1080 行而非宏块对齐 1088 行。最多八个压缩采样背压，不任意丢弃参考帧；关闭先取消队列、释放会话和图形资源，再延迟发起真正 Close，避免 Closing 同步重入崩溃。

统一窗口先停止网页视频/音频、等待心跳确认后把凭据仅经本地平台桥传入原生窗口，保留父插件会话用于监控/电源。原生窗口打开期间父页不重复注入输入；关闭后恢复按钮。Android 分支与资源流程未替换。原生播放器缺少系统音频设备时仍允许视频。Token 仅会话内存；服务器持久保存后重启不变。

验证：14 项拆封检查覆盖实际宿主 1920×1080 fMP4 不同分块一致，服务端 160 项检查通过。101 的 Windows .NET 10.0.11 实际呈现 30 帧、DXGI 输出、声音输出启动、退出码 0，无外部媒体子进程；UIAutomation 通过统一页认证→原生出画→关闭→父会话保留。该短测不是端到端延迟或长期性能基线；实体手柄、不同 GPU/编码和长时负载另待硬件回归。服务器封装仍用已有 FFmpeg，不声称全链路已去除。

## 网页 WebRTC 与原生客户端分流（2026-11-27，已实现并部署）

用户确认 WPF 使用现有播放器，Android 保持现有流程，普通网页使用 WebRTC。本节替代此前把 Windows 一同迁移 WebRTC 的草案。WPF 仍经插件 WS v2 接收 fMP4/PCM，再使用 MF/D3D11；不称为 WPF 到宿主的原厂四通道直连。本轮未修改 WPF/Android 原生代码、既有 Windows 发布包、宿主 SDK 或 EXE。

普通网页通过已认证 WS 发送 rtc.offer/rtc.ice，并接收 rtc.answer/rtc.ice/rtc.state；视频按钮启用 RTCPeerConnection，video.srcObject 接收视频与音轨。Windows/Android 平台桥存在时继续现有 video.start、fMP4/MSE 与各自原生入口。Token、键鼠/手柄/震动、截图、config.set/current、监控与电源仍走既有 WS；独立无视频音频继续原 PCM/WebAudio，不为播放声音强制开启视频。

插件复用 NativeVideoBridge 的宿主原协议接收出口，经私有二进制标准输入把 fMP4/PCM 送到所属 BrowserMedia .NET 10 组件。组件复用现有增量解析器恢复 Annex-B、等待 IDR，SIPSorcery 10.0.17 负责 ICE/DTLS/RTP/SRTP；Concentus 2.2.3 将 48kHz/16bit/双声道 PCM 按 20ms 编码为 Opus。视频不重新编码，不新增画面采集器。当前服务端 Core/厂商协议 DLL/FFmpeg 容器封装仍保留；本轮没有完成服务端去 FFmpeg。

H264 以实际 SPS 的 profile 编码族匹配浏览器提供的 packetization-mode=1，不兼容时明确失败，不伪装成 Baseline。Windows 测试禁用 GPU 时不提供宿主 High 编码族，不能出画；使用默认图形环境后真实解码通过。更多 profile/浏览器、RTCP PLI 到宿主 IDR 的映射和弱网长时恢复仍需后续适配，不声称所有浏览器均可接收任意宿主编码。

每个已认证会话最多拥有一个 WebRTC 组件，只有原生租约成功的会话能接宿主流。标准输入串行写入、单包上限 32MiB，解析器有界；协商限时并等新 IDR 后开始传输。关闭/失败/卸载先取消并终止所属组件，再清理原协议组件、输入与媒体租约。组件不提供独立 HTTP 控制服务；UDP 仅为 WebRTC 媒体，Windows 防火墙按组件程序、本机绑定地址与 LocalSubnet 限定。无 Linux 中转，保留局域网 HTTP 和当前 Token。

已在 101 独立版本目录部署 211 个运行文件（包版本 3e25971a50e5），保留原配置与 DLL 备份。Windows Chromium 实际 1920×1080、77 帧解码及非零 Opus 音频能量、截图/停止/重连/退出通过；39→101 跨机器 UDP/DTLS/SRTP 收到 20 帧，另验证收到的 H264 可解码。网页退出后组件为零，旧 WPF 版本 64129e6ed362 仍正常呈现 30 帧、DXGI 输出、退出码 0。此为短时功能验证，不代表端到端延迟或长时弱网测试完成。

## 普通网页低带宽档位（2026-11-27，已部署）

共享网页新增300KB/s与标准档位，经config.set(scope=browser.media)/config.current持久化和广播；重连恢复，缺配置默认low300，下次启动视频生效。普通浏览器每2秒反馈接收丢包、jitter、RTT与解码增长，由服务端降低/恢复宿主编码目标；网页显示目标码率/帧率，不能作为线速或实际帧率。保留宿主实际分辨率，不切换显示器模式。

共享BrowserBandwidth由插件、BrowserMedia与Core链接，low300视频上限1.5Mbps、Opus48kbps、请求30fps；原生入口不传参数时仍为原值。Client.BrowserCore独立.NET10项目链接Core源码，输出Client.Core.exe，与BrowserMedia成套部署；Client.Core默认.NET6和现有WPF包不重发布，Android原生流程不变。低带宽RTP使用实际时钟消除宿主帧率取整造成的偏移。101在300000字节/秒网络约束下完成60秒真实出画/音频/输入/截图/重连，原WPF包回归通过；详见Streamer任务记录。


## 2026-11-27原生控件修订

当前入口与工具布局以[统一界面文档](unified-ui.md)为准：网页保留HTML，WPF使用XAML，Android使用.NET Android View；原生端不再打包或加载共享网页，保留各自媒体协议与解码。此前共用HTML/WebView的入口描述仅为旧版历史。

### 2026-12-03 原协议工作进程鼠标时序

插件原协议视频输入经 Client.Core 标准输入排队，独立工作进程可能晚于插件收到输入；在工作进程实际调用 InputBridge 前保护鼠标定位与按钮状态持续时间，避免积压消息在原协议共享状态中被连续覆盖。仅处理插件发送的指针状态，保留键盘、手柄、主动释放和其他原生客户端输入。

2026-12-15 Android 真机验证同一授权连接上区分无视频数据与已有数据未出帧，停止后重试并恢复播放。独立包的回环触点、合成媒体与真实 Windows 验收分别记录。

### 2026-12-26 Android Release 构建启动稳定性修复

`.NET 10 Android` 在 `-c Release` 构建下默认开启 `AndroidEnableMarshalMethods=true`，会从自动生成的 Java Callable Wrapper（JCW）中移除 `static { mono.android.Runtime.register(...); }` 注册块，改用静态原生 JNI Marshal 导出；而本项目为兼容动态加载原厂协议程序集保留了 `<AndroidLinkMode>None</AndroidLinkMode>`，两者组合在 `Release` 打包时缺少对应静态 JNI 符号，导致应用启动挂载 `ContentProvider`（生产包为 `ClipboardImageProvider`、隔离验收包为 `TransferDocumentProvider`）时即刻触发 `java.lang.UnsatisfiedLinkError: No implementation found for ... n_onCreate()` 闪退。在 `android/Client.Android.csproj` 中显式固定 `<AndroidEnableMarshalMethods>false</AndroidEnableMarshalMethods>` 后，JCW 恢复标准 `Runtime.register` 动态注册，同时保留 `Release` 构建与原厂程序集动态加载能力。
