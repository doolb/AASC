# 服务端功能接入与客户端统一

2026-12-03帧率实现更新：主桌面已接入采集帧序号控制，不比较像素，61原厂/Compute30FPS及低变化桌面通过短测；当前设计与验证边界见 [采集帧序号控制](native-frame-pacing.md)，替代下文早期帧率研究的待实施描述。

用户已确认将 remote-gamepad 的其余服务端功能接入 Streamer 插件，客户端统一到 virtual-desktop-client，覆盖 Windows、Android 和网页。补充约束：所有画面获取使用宿主；连续视频走原协议；保持局域网 HTTP，不增加 Linux 中转。SDK/Host、插件、必要补丁、客户端、测试与部署文件范围已获明确确认。

## 功能与归属

音频、键鼠、虚拟手柄继续复用宿主。补齐相对鼠标、侧键、显示器坐标及无视频震动反馈；有视频时从原协议 FrameMetadata.LeftVibration/RightVibration 获取反馈，断线或过期归零。原厂反馈结构为两字节，DesktopStreamer 将其归一化后放入帧元数据。已完成接口、插件和三端实现，实机结果见任务与变更记录。

截图按需接收宿主原协议编码流并单帧解码，返回内存图像；原 IMonitorDuplication 的采集和编码仍完全由宿主负责；不移植 remote-gamepad 的独立 GDI/DXGI/WGC/ScreenWorker 采集器。旧独立采集方式选项由宿主实际能力替代。连续视频仍为原生握手、宿主采集及编码，Windows/Android 保留原直连链路；网页通过 Windows 插件内的原协议接收和封装适配播放同一宿主编码流，不重新采集或将 JPEG 轮询充当视频。

插件迁入 CPU、物理内存、GPU/显存、前台 FPS、CPU/GPU 功耗监控；优先原有 RTSS、PresentMon、nvidia-smi 与可用系统计数器。无法读取时返回 null 和原因，不写假零。监控首请求启动单一无端口工作进程，每秒采样并广播；插件停用时关闭其标准输入并释放计数器、ETW 和硬件监控；Windows Job Object 保证异常退出时回收子进程。硬件监控依赖按实际可用性注册。

电源功能包括手动睡眠、断开六十秒自动睡眠、重连取消及状态回执。WOL 是目标睡眠后由客户端发出的唤醒包，Windows/Android 原生侧发送；网页按实际可用发送能力显示支持状态，不能依赖已睡眠的目标自唤醒。不额外部署 Linux 常驻服务。

## 会话与统一客户端

virtual-desktop-client 为唯一客户端工程。公共网页作为插件功能界面，Windows/Android 可嵌入并提供原生手柄、震动及 WOL 桥接；原生视频模式保留各端原解码路径。共享目标、端口、模式、MAC、键鼠选择及能力展示，令牌默认仅会话内存；原厂账号与插件令牌区分用途。

插件连接使用现有认证入口，JSON 带 type 与请求编号；新增能力显式协商。音频与截图/视频二进制必须可区分，保留第一版 PCM 客户端兼容。协议处理使用类型路由和独立模块，不构造大段条件链。远端配置使用 config.set 消息，服务端规范化并持久化，广播权威配置并在重连时补发；没有配置时使用明确本地默认，不新增独立 HTTP 配置接口。

原生完整媒体占用时，插件音频/输入维持互斥规则。原生视频模式使用同一原生连接的音频与输入，插件只提供监控、电源等附加功能；无视频模式使用插件音频/控制。网页原协议适配会话启动前归还插件媒体占用，结束后可恢复插件模式。避免两个入口同时占用原服务或争抢输入/震动。

## 实施与验收

先更新接口与伪代码，再实现宿主反馈/截图、插件监控/电源/传输适配、共享网页与原生桥接。remote-gamepad 当前存在大量用户未提交改动，只按功能来源读取，客户端迁入后不批量删除旧工程。virtual-desktop-client 既有源码也完整保留。

验收包括原协议画面和震动、无视频反馈、截图来源及像素、所有输入释放、监控缺失值、配置多端一致、电源状态机、浏览器连接与布局、Windows/Android 构建和可用设备实测、插件卸载/重启以及原件摘要。Windows 备份和临时产物使用 D 盘；不把二进制、厂商程序集、凭据或大构建产物提交 Git。

## 原协议本机适配

原厂固定 TCP 端口的同机连接在此 Windows 环境出现 10013。插件租约改用四个仅回环监听的临时端口，把已接受的 socket 交给原 NetClient、原 AesStream 和原状态事件；消息、音视频与输入帧仍是原协议。全部通道和带宽设置就绪后激活原宿主状态机，退出恢复原发现。内部密钥只通过受管标准输入传递。网页连续会话临时使用宿主 H.264 编码器，退出恢复原偏好；截图可从原编码解码。没有修改原厂固定端口路径，完整头显兼容矩阵仍需外部原厂客户端实测。

网页视频立即启动，系统声音通过音频按钮启用，避免本机音频设备初始化阻塞画面。输入增强中的侧键和虚拟桌面坐标目前属于无视频 SDK 路径；原视频输入保持厂商已有的三个鼠标按钮和坐标能力。


## 本机回环免令牌（2026-11-26 已部署）

新增需求：在运行 Streamer 的 Windows 本机，通过 127.0.0.1 打开网页时不再输入令牌。已覆盖 38890 插件管理入口与 38960 音视频/控制入口；192.168.1.101 等局域网地址仍使用现有令牌。127.0.0.1 始终指浏览器所在机器，不是 Linux 到 Windows 的转发地址。

免认证由服务端根据真实远端/本地回环端点、请求目标和允许的本机网页来源共同判断，不信任转发头；外部网页来源不享有免令牌资格。管理页自动查询插件状态，共享媒体页允许本机目标留空令牌。令牌认证、v1/v2 协议和管理动作校验继续复用现有实现。

本节范围已确认；已新增 SDK 公用回环访问策略，修改 ManagementServer、RemoteGamepadPlugin、Dashboard.html、统一 web/index.html，并扩展现有宿主/网页/实机认证测试。

用户确认两个本机入口免令牌，并增加网页查看令牌：ManagementServer 仅对真实本机、同源/无来源工具的 POST /local-token 返回现有 admin-token.txt，先验证文件大小、非链接和摘要匹配；远程即使携带正确令牌也禁止读取。页面默认隐藏，主动显示/隐藏、可复制，退出/离开清空，不存储或日志输出。媒体页链接到本机管理页；嵌入式客户端仍保留原令牌路径。

## 无 FFmpeg 与独立客户端（新增需求，范围确认中）

用户选择 WPF 与网页均移除 FFmpeg，并要求像 Android 一样直接播放宿主视频，随后补充“Virtual Desktop 的依赖也去掉”。已提出澄清：客户端不再需要厂商 DLL/原程序，服务端继续现有 Streamer，还是服务端也需脱离；尚未确认。去除 FFmpeg 不能直接把 Annex-B H.264 放入普通 video 标签：网页仍需代码内 fMP4 封装（不解码、不重编码），由浏览器解码；WPF 原生入口用系统解码，截图来自已解码画面。等待确认后整合最终文件范围；尚未实施这次播放链路变更。

.NET 6 当前实测：WPF 自包含 6.0.36 成功启动、实际 UI 认证和断开通过；Core 编译/短读自测通过，但厂商提取程序集含较新系统库引用与类型归属，实际视频不通过。优先当前运行时的绑定仅解决构造阶段，尚不足以兼容全部类型；不能记作 Core 视频验收通过。为保留可用功能，服务端视频工作进程临时恢复已验证的旧版，WPF 仍为 .NET 6。

### 厂商 DLL 实际用途核对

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

## 网页 WebRTC 与原生客户端分流（2026-11-27，已实现并部署）

用户确认 WPF 使用现有播放器，Android 保持现有流程，普通网页使用 WebRTC。本节替代此前把 Windows 一同迁移 WebRTC 的草案。WPF 仍经插件 WS v2 接收 fMP4/PCM，再使用 MF/D3D11；不称为 WPF 到宿主的原厂四通道直连。本轮未修改 WPF/Android 原生代码、既有 Windows 发布包、宿主 SDK 或 EXE。

普通网页通过已认证 WS 发送 rtc.offer/rtc.ice，并接收 rtc.answer/rtc.ice/rtc.state；视频按钮启用 RTCPeerConnection，video.srcObject 接收视频与音轨。Windows/Android 平台桥存在时继续现有 video.start、fMP4/MSE 与各自原生入口。Token、键鼠/手柄/震动、截图、config.set/current、监控与电源仍走既有 WS；独立无视频音频继续原 PCM/WebAudio，不为播放声音强制开启视频。

插件复用 NativeVideoBridge 的宿主原协议接收出口，经私有二进制标准输入把 fMP4/PCM 送到所属 BrowserMedia .NET 10 组件。组件复用现有增量解析器恢复 Annex-B、等待 IDR，SIPSorcery 10.0.17 负责 ICE/DTLS/RTP/SRTP；Concentus 2.2.3 将 48kHz/16bit/双声道 PCM 按 20ms 编码为 Opus。视频不重新编码，不新增画面采集器。当前服务端 Core/厂商协议 DLL/FFmpeg 容器封装仍保留；本轮没有完成服务端去 FFmpeg。

H264 以实际 SPS 的 profile 编码族匹配浏览器提供的 packetization-mode=1，不兼容时明确失败，不伪装成 Baseline。Windows 测试禁用 GPU 时不提供宿主 High 编码族，不能出画；使用默认图形环境后真实解码通过。更多 profile/浏览器、RTCP PLI 到宿主 IDR 的映射和弱网长时恢复仍需后续适配，不声称所有浏览器均可接收任意宿主编码。

每个已认证会话最多拥有一个 WebRTC 组件，只有原生租约成功的会话能接宿主流。标准输入串行写入、单包上限 32MiB，解析器有界；协商限时并等新 IDR 后开始传输。关闭/失败/卸载先取消并终止所属组件，再清理原协议组件、输入与媒体租约。组件不提供独立 HTTP 控制服务；UDP 仅为 WebRTC 媒体，Windows 防火墙按组件程序、本机绑定地址与 LocalSubnet 限定。无 Linux 中转，保留局域网 HTTP 和当前 Token。

已在 101 独立版本目录部署 211 个运行文件（包版本 3e25971a50e5），保留原配置与 DLL 备份。Windows Chromium 实际 1920×1080、77 帧解码及非零 Opus 音频能量、截图/停止/重连/退出通过；39→101 跨机器 UDP/DTLS/SRTP 收到 20 帧，另验证收到的 H264 可解码。网页退出后组件为零，旧 WPF 版本 64129e6ed362 仍正常呈现 30 帧、DXGI 输出、退出码 0。此为短时功能验证，不代表端到端延迟或长时弱网测试完成。

## 网页 300 KB/s 带宽目标（2026-11-27，已部署）

普通网页默认low300，目标为总可用带宽300,000字节/秒（2.4Mbps）；标准档位保留原网页默认参数。视频编码目标最高1.5Mbps，Opus固定48kbps，请求30fps，预留传输、控制与突发空间。保留宿主实际分辨率，不切换显示器模式；实际帧率可能按刷新率取整，不能把请求值当成测得帧率。SDK/Host/EXE不新增挂钩，通过原协议SharedMobileSettings.MeasuredBandwidth和SharedUserSettings.DesktopBitrateLimit原值往返通知更新活动宿主编码器。普通video.start与原生入口未提供新档位时仍用100Mbps带宽设置、60fps，WPF/Android播放流程保持原状。

共享BrowserBandwidth源文件约束档位。BrowserMedia使用浏览器每2秒经已有认证WS返回的丢包、jitter、RTT与解码增长统计：丢包超过2%、jitter超过50ms、RTT超过250ms或收字节但解码停滞，目标降25%，最低350kbps；连续5次稳定反馈后每次增加75kbps且不超过1.5Mbps。解码停滞按不短于5秒请求宿主IDR。此为应用层反馈策略，不宣称完整实现GoogCC或原生RTCP PLI处理。低带宽RTP时间戳按实际到达时钟推进，避免宿主取整帧率与固定30fps封装不一致产生累计漂移。

配置使用config.set(scope=browser.media)/config.current，持久化并广播权威browserBandwidth；旧配置缺字段时默认low300。自动睡眠配置与网页档位修改相互保留，未添加HTTP配置接口。网页显示编码目标，切换档位下次启动视频生效；停止取消反馈和媒体，工作进程退出时恢复原协议默认参数。网页专用Client.BrowserCore以.NET10独立构建目录复用Core源码，避免覆盖.NET6原项目中间文件；成套组件校验发布，installer同时切换corePath/browserMediaPath并可回滚。

实测：101普通浏览器经39临时300KB/s UDP限速器，动态宿主桌面1920×1080连续60.098秒解码2013帧，有效音视频载荷平均144200字节/秒，播放时间推进60.09829秒；出现8个接收丢包，仍持续每6秒有解码增长，末目标1.22Mbps，平均接收抖动缓冲约232ms。该缓冲数字不是端到端延迟。音频能量、零位移输入确认、截图、停止/重连通过；WPF原包64129e6ed362实际30帧、DXGI、正常退出，EXE摘要不变。高运动画质可能下降；长时同步、更多GPU/profile、更低带宽和RTCP PLI映射仍待后续。限速器仅为验收工具，不是生产Linux中转。
## 三端一致布局与原生控件改造（2026-11-27，已部署网页与WPF）

用户最新要求Android/WPF使用原生控件，替代此前共用HTML/WebView草案。客户端计划分别使用网页HTML/CSS、WPF XAML和现有.NET Android原生View实现一致的设备首页、远控工作台、工具分组和状态反馈；各自保留现有媒体流程。Streamer仅嵌入网页端web/index.html，原生客户端通过已有接口连接，不依赖该HTML页面。按需同步UI相关测试/打包部署，不更改认证、宿主采集、视频传输或300KB/s策略。详见客户端docs/design/unified-ui.md；本项网页与原生控件已实现，Android实机验证单独待办。

用户提供的uuyc_4.48.2.apk静态调研已完成，客户端方案进一步采用可收起工具入口、控制中心与分离输入面板；详见客户端docs/design/uuyc-apk-reference.md，已按四组控制中心与原生控件方案实施，见客户端task验收记录。

## 2026-11-27 单入口客户端修订

用户已确认参考UU远程：设备页进入会话后收起主导航，单一工具入口打开控制中心，画面支持坐标校正的鼠标点击/拖动/滚轮。内嵌网页资源继续来自virtual-desktop-client/web/index.html；原生端独立实现。单文件发布只打包托管辅助程序及各自运行时；Framework Streamer、动态插件、厂商DLL、FFmpeg和PresentMon仍按实际依赖保留。候选包经WPF/UIAutomation/WebRTC验证后才更新快捷方式和精确删除旧版本。

部署结果：101辅助程序单文件目录2221150f012f-c98cada9已切换，UI/WebRTC/原生回归通过；旧版本精确清理完成，活动厂商程序集和原EXE保留。客户端详细验收见其unified-ui设计。

## Windows 原生客户端完整性回归（2026-11-27）

本轮新增客户端功能直接复用 input.send/input.release、telemetry 与已有 config.set/config.current；宿主 EXE、SDK、插件与服务配置均不变。Windows 测试增加隔离输入代理模式：只在 39 的临时 38961 端口记录输入，媒体/认证沿用 101 插件；另在专用接收窗口验证宿主实际注入。正式客户端仍直连 38960，测试代理不作为运行依赖。

2026-11-27：客户端输入回归新增系统命中/系统鼠标路由，避免直接窗口消息掩盖透明命中。新机迁移需完整原版安装与当前补丁、插件、成套辅助组件，不能仅复制 EXE；首次部署步骤与现有升级脚本区分，见 usage.md。

### 2026-11-27 完整插件包

用户确认将所有插件辅助组件放到插件目录，并经认证API成套更新。使用 plugins/<id>/versions/<version> 与 current.json，数据和令牌独立保留。旧单DLL插件继续兼容；SDK提供实际包目录，RemoteGamepad不再依赖外部绝对路径。ZIP包带独立清单与文件摘要，上传校验、停用切换、失败回滚均由Host管理。当前API能力升级需要首次替换Host/SDK并重启，之后包内DLL、EXE和依赖可一起更新；不将patch-manifest误作插件包清单。

用户追加确认整个LOCALAPPDATA/AASC迁移D:/AASC-Data并建立NTFS目录联接。VD_PLUGIN_HOME指向真实目录，Host启动支持用户级环境值，避免旧Explorer继承环境导致默认路径碰到联接。

迁移验收（2026-11-27）：整个 C:/Users/as/AppData/Local/AASC 已迁移至 D:/AASC-Data，原位置为 Junction。15 个文件（177727 字节，含迁移任务临时文件）及空目录结构校验通过。用户级 VD_PLUGIN_HOME 指向真实 VirtualDesktopStreamer 目录，并广播环境变更；本次不替换正在运行的 Host/SDK/EXE。两插件恢复、LAN 页面/API 200、WPF 原生 1920×1080/30 帧及音频通过后，精确清除已校验 C 盘迁移备份。完整插件包 API 和外部辅助组件归位仍属待完成范围。

2026-11-27 用户确认将 D:/AASC-Tools 收进 D:/AASC-Data/Tools，并明确不保留旧目录联接。此次直接调整实际配置、快捷方式、防火墙和部署默认路径；完整插件包 API 另行继续。

Tools 迁移已完成：2962 文件/1280933258 字节复制校验后清理源目录，旧路径不存在，无联接。配置、两快捷方式、四条防火墙及部署默认值已同步；原生与 WebRTC 媒体通过，最终只读复核通过。

## 原协议有效帧率上限（进行中）

原协议可能按协商帧率发送画面，即使桌面或游戏未以相同速度产生新图像，也可能出现重复内容；是否发生以及可控点需按原厂编码器和 Compute 路径分别测量。显示器刷新率是显示模式上限，不等同游戏 Present 速率；桌面更新也可能包含鼠标、叠加层和其他窗口。用户确认跟随实际新画面；需研究桌面中游戏与其他区域的区分及不可用时的反馈，在不破坏编码依赖、音画同步、鼠标变化和重连的前提下选择有效帧调度策略；不可仅按图像重复推断游戏帧率。

2026-12-03 只读核查：原厂 DesktopStreamer 先从共享纹理复制画面，再调用原厂编码接口；Compute 是同一接口上的可选编码器，61 当前选择原厂。原厂 Server 的 DXGI 采集方法调用 TryAcquireNextFrame 并检查 LastPresentTime 与 LastMouseUpdateTime，但现有共享纹理的调用接口未发现将该信息提供给 Streamer 编码循环。LastPresentTime 是桌面图像更新，不是指定游戏的 Present，其他窗口也可触发；鼠标专用更新另有时间戳。现有 PresentMon 监控是两秒窗口的前台平均值，不可当作逐帧事件实现严格上限。61 实测时前台为 explorer，监控未检测到前台 FPS；尚无游戏帧率与原协议同时间段对照，不启用未经验证的限帧。参考 https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/ns-dxgi1_2-dxgi_outdupl_frame_info。

2026-12-03 随后实测：61 将 Endfield 临时限制 30 FPS，RTSS 前台采样约 29.6–30.1 FPS；同机 WPF 原协议 25 秒诊断收到 1361 个视频样本，接收间隔 P50 17ms、P95 23ms。客户端启动初期在前台，随后切回游戏；同机播放窗口受遮挡且队列丢弃 999 个样本，不可用其呈现计数推断接收 FPS。接收统计合并整帧与切片事件，具体事件类型尚未分开记录，不能直接声称 1361 个完整帧。采集端的原厂/Compute 自动限帧尚未实现；需按事件类型、源 Present 和实际编码提交进一步对应。测试后游戏恢复全屏 1280×800 与 60 FPS 设置。
