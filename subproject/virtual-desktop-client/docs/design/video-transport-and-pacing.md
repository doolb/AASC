# WPF 与网页视频传输及 Compute 周期卡顿

2026-12-04已接入WPF独立Lossless桥接（实验），61离线验证原生状态和窗口恢复；实际输出及鼠标待验收，详见 [增强设计](frame-enhancement.md)。此前画质/Wine调查作为历史记录保留，不把可变帧率更新当作增强功能已实现。

## 2026-12-04 APK 与网页可变帧率适配（已完成）

用户要求补齐 APK 和网页。WPF `66104fde99ef` 保持已验收版本；APK已更新为0.4/versionCode4，网页配套工作进程已更新为 `b4ee4f5961f5`。界面无需修改，实际更新的是时序与配套组件。

APK通过 `MonotonicVideoTimestamp` 保证同刻或倒退时的提交微秒严格递增，完整帧/切片分开计数，格式重建复位；插件fMP4沿用容器时间。网页保留FFmpeg解析与无重新编码封装，采用 `use_wallclock_as_timestamps`、`copyts`、`start_at_zero` 和逐帧fragment，移除固定输入 `-r`。该时间是中转解析到达估计，初始探测可能合并起始帧时间，不能当作源采集时间。WebRTC标准与低带宽档、容器与直接视频均按有效采样时间差推进RTP并保留余数。

原生视频35项、BrowserMedia35项、真实H264100帧变速/两秒空档与严格解码通过。61五组15秒网页播放短测通过，RTC三组零呈现丢弃，fMP4仍有13/30帧丢弃；静态桌面不代表游戏帧率或长期性能。APK构建/v3签名/旧证书一致性通过，尚未安装手机；现场无活动音源，实际音频承载未验收。配套包402文件/172264196字节及APK已同步withplugin和61并核对摘要；101未唤醒，61未创建备份。

2026-12-03当前帧率实现：服务端主桌面以同步采集帧序号跳过重复编码，WPF已用 `VideoArrivalClock` 的单调到达时钟替代固定60FPS时间递增，并在探针中独立记录FrameReceived/SliceReceived。首帧从0开始，后续时间严格递增；到达时间不能推算跨机器延迟。61原厂及Compute30FPS短测均约30完整帧/秒，音频正常；源是整个桌面，其他窗口仍会产生更新。画质处理与Lossless Scaling仍未集成。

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


## 2026-12-02 61 原协议帧率与 WebRTC 底部拉伸诊断

用户报告其他设备连接 61 原协议约 30 FPS，并补充 WebRTC 画面下部拉伸；用户后续已确认拉伸发生在 WPF。只读核查：DirectRemoteSession 请求 DesktopFramerate=60；61 的 Win32_VideoController 报告活动 AMD/Virtual Desktop Monitor 为 60 Hz。系统报告不足以证明原厂实际选中的输出与有效协商值，亦不能据此断言编码/呈现达到 60 FPS。

61 plugin-encoder.log 于 2026-12-02T15:40:08Z 记录 plugin encoder selected、AASC d3d12-compute encoder active: 1280x800、first plugin frame submitted to native transport。NativeEncoderBridge.Wrap 在插件提供者可用时替换主桌面编码器，因此原协议并不等于原厂硬件编码。当前共享纹理编码路径无显式 30 FPS 限速；同步编码、原厂采集调度和客户端呈现的具体瓶颈仍需同会话实测，不能把上述日志当作已确定的 30 FPS 根因。

拉伸候选检查点：RTC SPS 可见尺寸、MF 输出尺寸/裁剪区域、DXGI 纹理尺寸、软件 NV12 行跨度和 UV 起始位置。现有软件上传直接以 codedWidth 作为行跨度，属于待验证假设，尚未证明是本次原因。在 WPF 用同尺寸、同来源的 fMP4/WebRTC 及画面边缘图案对照，避免只靠“有帧输出”判断图像正确。暂未修改运行代码、配置或重启服务；101 保持睡眠。


## 2026-12-03 原协议 Compute 开关与 WPF 布局

用户确认默认开启。已实现宿主共享 `nativeComputeEnabled`，新配置及旧文件缺字段均为 true；DataContract 的 OnDeserializing 显式初始化，已保存的 false 不被覆盖。配置沿用认证 WebSocket `config.set` / `config.current`，服务端校验、原子持久化、应用策略并广播，连接初始化补发。WPF 插件连接的“画面/声音→宿主编码设置”提供保存与刷新状态；原协议账户不替代插件配置权限。旧宿主没有能力回执时控件禁用。

NativeEncoderBridge 只在创建主桌面编码器时读取开关，已建立会话不热切换。关闭用原厂；开启且提供者可用则 Compute；初始化/编码失败记录原厂回退原因。状态明确显示“最近实际选择”，不将偏好冒充正在运行。此策略也适用于插件借用原厂编码链路的 native 来源；不改写 mediaSource，不影响独立 DXGI/Compute 来源选择。SDK 新增可选 IHostNativeEncoderSettings，HostMediaHub 提供代理。

WPF 用 VideoFrameLayout 分开表示 MF 存储尺寸、有效区域/偏移及 NV12 行跨度。优先读取有效显示区域，验证范围；GPU 视频处理器按真实纹理大小建立，源矩形只取有效画面。软件路径优先 IMF2DBuffer2 的实际跨度与边界，否则使用连续缓冲和 MF 默认跨度。越界/无效布局明确报错，分辨率改变重建布局。保留既有硬件初始化失败时的系统软件解码回退。

微软依据：[有效显示区域](https://learn.microsoft.com/en-us/windows/win32/medfound/mf-mt-minimum-display-aperture-attribute)、[行跨度](https://learn.microsoft.com/en-us/windows/win32/medfound/mf-mt-default-stride-attribute)。这些说明是布局处理的依据，不作为用户原场景已复现的证据。

61 实机：原协议两轮同为1280×800。Compute接收间隔P50 35ms、呈现34ms，编码调用（含同步）平均21.7345ms、最大34.7336ms；原厂接收/呈现P50均17ms。客户端两轮都走软件解码，解码P50分别17/4ms，无队列丢弃。这证明本轮30FPS瓶颈在Compute原协议链路，不是客户端固定限30；回环测量不能直接代表独立客户端或纯GPU内核耗时。

NativeRenderSmoke 真实 D3D11 呈现验证960×540存储544行、1920×1080存储1088行，每行额外32字节，分别通过内存与GPU纹理输入；六条灰阶采样均17/57/97/137/177/217。另有WPF真实RTC、fMP4与540p重开通过。原用户故障客户端机器尚待确认，未宣称覆盖所有显卡驱动或完成其原画面的逐像素对照。

范围：NativeEncoderBridge、HostMediaHub、SDK接口、RemoteFeatures/RemoteGamepadPlugin；WPF VideoOptions/NativeVideoWindow及MediaFoundationVideoDecoder/D3D11VideoHost/NativePlayback/VideoFrameLayout；NativeRenderSmoke、NativeVideoSmoke、VideoOptionsSmoke、HostTests及Windows UI脚本。需求按enterprise分析拆为L6接口、L5配置与会话生命周期、L4布局数据流，原场景复现边界单独保留。


### 2026-12-03 30 FPS 原因说明补充

用户纠正观测为自研约30 FPS。复核既有61回环报告：同为1280×800，Compute接收P50 35ms、原厂17ms；Compute同步编码调用含纹理重新加锁平均21.7345ms，已超过60 FPS的16.67ms预算。当前桥接逐帧等待Encode与Acquire返回，未发现显式30 FPS限制；这支持同步路径吞吐不足，但尚不能把约35ms全部归因于GPU内核或断言垂直同步具体丢掉哪一帧。客户端软件解码P50 17ms（原厂4ms），接收本身已较慢，不能只归因于WPF呈现。插件直采720p为1152×720，与原协议1280×800不是同尺寸同链路基准。


### 2026-12-03 原厂编码实现核查

SSH只读核查61：AMD驱动仍31.0.14033.2008；Streamer进程加载Windows System32/mfh264enc.dll与厂商libVirtualDesktopAMF.DLL，筛选中未见amfrt运行库。既有AMF实测初始化失败。这些证据倾向原厂使用Media Foundation软件编码，但模块加载本身不能证明具体会话实际调用；lastEncoder=native也只证明桥接回原厂，不代表硬件编码。此前dxgiOutput=false及解码17/4ms属于客户端软件解码，不作为服务端CPU编码证据。


### 2026-12-03 同步优化后复测

61原协议1280×800新旧各60秒，调用均值20.6619→20.3291ms；接收/呈现P50均仍34ms，>100ms均0。重新加锁约0.0737ms，原生流程19.4262ms包含同步；主瓶颈仍在编码内部，未达60FPS。原厂开关15秒、Compute RTC/fMP4各20秒通过，无>100ms呈现间隔；WPF版本保持5cbd2ec93795。宿主同步实现及验证详见Streamer对应设计，101保持睡眠。

### 2026-12-03 当前默认策略修订：原厂编码

用户确认以本节替代此前默认开启策略。Host 启动、SDK 空状态、RemoteOptions 新配置及缺字段旧配置、客户端初始和重置均默认关闭 Compute。明确保存的 true/false 仍由宿主决定；WPF 提示默认使用原厂，并保留手动 Compute 入口。新会话生效，既有会话需重连；独立 DXGI 来源仍按 mediaSource 选择。61 已保存关闭，101 保持睡眠。

完成验证：Host 335 项、客户端设置 34 项、Host/SDK/RemoteGamepad 与 WPF 构建通过。61 新版 WPF 0cb22e9adb01 原协议15秒播放767帧，1280×800，接收/呈现 P50=17ms、P95=19ms，>100ms=0；状态 nativeComputeEnabled=false、lastEncoder=native。Host/SDK/RemoteGamepad 及 WPF 已更新61和分发目录并逐文件校验，原厂EXE不变，101保持睡眠。报告 artifacts/vendor-default-20261203。

## 帧率与客户端画质处理（方案待确认）

目标：原协议发送的有效画面不超过用户选定的来源上限，并为 Windows 客户端评估类似 Lossless Scaling 的超采样和帧生成。用户确认上限跟随实际新画面帧率；显示器刷新率只作辅助信息，客户端平台范围待确认。应先实测原厂编码的重复帧、时间戳和来源变化，再确定截断点。

现有原协议 WPF 请求 DesktopFramerate=60，接收时以固定 166667 个 100ns 单位合成每帧时间；接收速率不代表画面更新速率，固定时间戳也不代表真实产生时间。画质处理拟在解码后的 D3D11 视频纹理及显示调度之间接入，保留有界队列、原比例和输入坐标，分别统计输入真实帧、合成帧和呈现帧。分辨率变化、断线与帧间隔异常清理历史，失败回退原显示，额外时延和丢帧必须实测。

本地 Lossless Scaling 3.2 包含可执行程序和 DLL；目前未找到稳定公开的帧处理 SDK，仅能先评估独立程序作用于客户端窗口的兼容性，不预设可直接嵌入或分发专有二进制。可评估自有 GPU 光流/插帧和开源 FSR 1 空间超分，但它们不是 LSFG/LS1 的相同算法。客户端只收到合成视频，不具备原游戏的深度及运动矢量，不能假定常规 FSR 3 游戏集成可直接使用。

2026-12-03 Wine 验证：隔离 Wine 11.17 前缀与 Xvnc，Mesa Intel HD 610 报告硬件加速；自制 25 FPS 动态测试窗口可显示和更新。Lossless Scaling 3.2 的 .NET 9 界面启动进入 Core.Init 时抛 SEHException；Wine 的 IDXGIOutput6.DuplicateOutput1 日志为 stub。隔离配置中选择 WGC 后仍在初始化时异常且仍出现 DXGI 探测；该结果不能证明缺失接口是唯一根因，也不能证明 WGC 本身不可用。未进入主界面、未完成插帧或超采样实测。

可继续研究独立 lsfg-vk 对自有 Lossless.dll 的支持，但其 Vulkan 路径不同于现有 Windows D3D11 客户端，版本兼容、部署及授权边界须核实，不能将 Wine 运行结果当作 Windows 成功验证。

补充：Wine 默认版本配置为 Windows 10 build 19045；隔离前缀使用 winecfg 设为 Windows 11 并将注册表 build 设为 26100 后，WGC 配置仍出现 Core.Init 异常及 DXGI 未实现探测。此设置只改变兼容版本配置，不证明 Wine 已提供 Windows 11 24H2 的完整接口。

2026-12-03 61 原生 Windows 验证：独立测试目录内的 Lossless Scaling 3.2 正常进入界面，DXGI 捕获、LSFG 3.1 ×2 和 LS1 可选择，应用状态显示 Endfield 800×600 → 1067×800；这是程序自报，尚非独立测得的显示或插帧成功。激活后通过插件的 GDI 和 DXGI 快照仅观察到未放大的源窗口及黑色背景，不能由此断定原协议采集到 LS 输出；PresentMon 出现大量 ETW 丢失，独立DXGI采样时焦点受扰，因此没有可采信的插帧速率、质量或端到端延迟。该测试在服务端游戏上运行独立程序，不代表已接入客户端；客户端窗口测试仍待完成。游戏已恢复全屏 1280×800、60 FPS，测试进程已退出，独立目录保留供后续研究。

## Android 插件慢解码恢复

2026-12-14 在 1280×800 的真实宿主上复现模拟器软件解码积压，旧实现把原始 fMP4 字节堆至 8 MiB 后抛出错误，连带关闭控制会话。改为先增量解析，再按完整样本在有界队列等待解码。超过 8 MiB 或帧数限制时只从下一个独立关键帧恢复。损坏流停止视频并说明原因，保留输入和主连接。显示统计明确区分解码器提交和系统实际呈现。

复测发现单核软件解码时直接清空完整队列会长期等待关键帧。移动端在上限内继续消费溢出前的完整链，拒收已失去依赖的增量帧，收到独立关键帧后立即换链。音频在已有视频期间仅切换本地播放，不重复启动宿主音频。视频错误按请求编号隔离，清除手动断开后的陈旧提示。

Android 原协议与插件视频分别展示提交数量和 MediaCodec 渲染回报。渲染回报与屏幕实际呈现可能有差异，不能用相减推算丢帧。延迟沿用本端样本时间到输出提交的统计，明确标作本地处理；ICMP 为可达地址的往返，不能表示中转延迟。无样本及过期状态标记未知。设备异常或不支持渲染回调时不打断原有播放。

收到无有效时间的渲染通知时显示次数并标记时间未知。这样可以区分无通知、通知缺失时间、有效回报和过期。
