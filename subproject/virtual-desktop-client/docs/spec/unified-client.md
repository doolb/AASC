# 统一客户端伪代码（实施中）

```text
已有声明 = Core 原协议连接与 WPF 显示、Android DirectSession/MediaCodec、输入桥与虚拟手柄、插件 HTTP/WS 入口
新增定义 = NativeFrameFeedback、共享网页/消息契约、受限平台桥接、统一连接配置与能力展示
连接入口 = 目标与模式 → 插件认证会话或原生视频会话 → 实际能力 → 展示可用功能；令牌只在内存
原生视频 = 保留原四通道/宿主编码/各端解码 → FrameMetadata 提取左右震动振幅 → 平台手柄执行；过期、断线或失焦归零
Windows 公共功能 = WebView2 共享网页 → 受限 JSON 原生桥 → XInput/WOL/原生视频入口；网络能力仍由插件认证
Android 公共功能 = WebView 共享网页 → 受限原生桥 → 实体手柄/设备震动/WOL/原生视频入口；后台关闭并释放
网页视频 = 认证后由 Windows 插件内原协议接收器获取宿主流 → H.264 容器封装，不重编码 → MediaSource 播放；保留编解码能力探测
插件协议 = 复用 type/requestId/版本协商 → 能力、配置、音频、输入、截图、监控、电源、反馈各模块处理 → 异常和断线收敛到释放
本地设置 = 共享网页仅保存地址/MAC/原厂账号，原生直连保留本地路径 → 明确默认 → 不保存管理令牌
自测 = 原协议元数据夹具和可用厂商程序集 → Core/WPF/Android 构建 → 共享网页真浏览器 → 原生桥字段/拒绝非法消息 → 实机视频/输入/震动/WOL 分别记录
```

```text
Windows 同机原协议发现 = 不调用绑定固定 UDP 38850 的原 FindComputersAsync（会与宿主发现端口冲突） → 调用同版本原厂发现消息构造器 → 临时 UDP 源端口向宿主 38850 发送原发现消息 → 用原 RSA/AES 流和原 Computer 序列化器解码定向响应 → 接回既有四通道流程；不改变宿主原协议，不记录会话密钥
```

```text
原端口启动竞态 = UDP 原握手后宿主异步创建 TCP 监听 → 在十二秒期限内仅对尚未建立连接的 ConnectionRefused 重试，每次使用原工厂新 socket → 一旦 TCP 建立立即停止重试并安装原 AES 流 → 不重复发送已接受的控制操作
```

```text
同机连接时序 = 先准备所有原通道、设置监听器和回调 → 四个临时源 TCP 连接任务并行等待 → 再发送原 UDP hello → 及时进入宿主新建的监听，避免原对等连接的延时反连连回宿主自己；只有全部通道连接完成才启用音视频接收与输入
```

```text
网页编码协商 = 插件主域租用原厂 H264 编码器 → Core 以协商桌面帧率 60 封装时间戳 → 首个格式不兼容则立即令启动失败 → 插件回报错误并归还租约；视频不重新编码，退出恢复宿主编码偏好
```

```text
网页播放控制 = 点击视频立即发送 video.start，不等待本机音频设备初始化 → 视频期间点击播放系统音频只启用本机 PCM 播放，不再次申请宿主音频租约 → 停止视频/断开清理模式与缓冲；独立音频模式继续发送 audio.start
```

```text
Windows 插件同机会话 = 主域提供四个只绑定回环的临时端口与私有 AES 描述 → Core 使用原 NetClient/流/帧格式 → 宿主原采集编码 → 取消只回收所属会话；此路径不需要 UDP 发现
```

```text
WPF 固定运行时 = 读取本进程显式 WEBVIEW2_BROWSER_EXECUTABLE_FOLDER → 校验目录中运行文件 → 把目录直接传入 CoreWebView2Environment.CreateAsync，避免仅依赖未注册系统的自动发现；启动异常写本机受管数据目录，不写凭据
```


## 本机免令牌（已部署）

```text
已有声明 = 共享网页目标地址、插件端口、会话认证首帧
新增定义 = 本机目标提示与可选令牌输入
连接 = 目标 127.0.0.1 可空令牌 → session.authenticate 保持原结构 → 服务端校验回环资格 → session.ready 或 unauthorized
远程连接 = 非本机目标仍要求令牌 → 原有认证流程
限制 = 页面判断只改善输入体验，不替代服务端授权；127.0.0.1 为客户端自身机器
验证 = 本机页面空令牌连接、远程目标空令牌拦截、令牌不写本地存储
```

```text
令牌查看 = POST /local-token → 真实回环 + 显式 127.0.0.1 + 同源或无 Origin 且无跨站标记 → 无查询/空请求体 → 读取固定私有文件(<=256字节、非链接) → 与配置摘要验证 → no-store JSON；远程访问始终 403
页面令牌 = 用户主动点击查看 → 只读框显示 → 可复制/隐藏 → 退出或 pagehide 清空；不写 Storage，不自动获取
本机网页来源 = 当前端口；媒体还接受本机管理页端口 38890；不允许 null Origin、外部网站、跨站 Fetch Metadata
```

## .NET 6 客户端伪代码（已确认）

```text
目标 = WPF net6.0-windows + Core net6.0 → win-x64 自包含发布 → Core 文件复制路径同步
精确读取 = 已读 0 → 循环读取剩余区间 → 每次读取推进偏移 → 返回 0 抛 EndOfStreamException → 完整才解析包
异步精确读取 = 同步语义 + 每次传入取消令牌；取消后释放所属流与进程
错误输出读取 = ReadLineAsync() + WaitAsync(取消令牌) → 窗口更新 → 断开取消不阻塞 UI
验证 = net6.0 自测短读/截断/取消 → 两个项目发布 → runtimeconfig 目标 6 → Windows 实际启动并连接/断开
```

```text
厂商程序集兼容 = Default.Resolving 仅在默认绑定失败后触发 → 按当前 TRUSTED_PLATFORM_ASSEMBLIES 精确文件名映射先返回本次运行时自带程序集 → 否则读取受控厂商目录；禁止从厂商 Android 提取目录加载 System.Net.* 9 覆盖 .NET 6 的系统库
验证 = 原厂 PlatformAccessToken/NetMessagingClient 在真实 .NET 6.0.36 构造成功 → Windows 实际四通道视频、音频帧和截图回归
```

```text
新增需求状态 = WPF/网页去 FFmpeg + 去 Virtual Desktop 依赖 → 待明确厂商依赖移除边界 → 合并最终文件范围并确认 → 再实施
播放草案 = 宿主采集/编码 → 原协议 → 代码内 H.264/fMP4 封装 → 浏览器 video 解码；WPF 原生使用系统解码；截图取已解码画面
.NET 6 验收状态 = WPF 运行时/窗口认证通过；Core 厂商库类型兼容未通过，不视为完成
临时恢复 = 保留 WPF 6.0.36 → 备份插件配置 → 服务端 corePath 指回已验证工作进程 → 仅重新启用媒体插件 → 原协议视频/截图复测
```

```text
依赖现状核对 = Android csproj 将 VendorAssembly 作为 vdassemblies 资源 → 原生 DirectSession.Load(Net, Interfaces, Mobile.Shared) → 发现/握手/设置/通道解析 → MediaCodec 解码视频 + AudioTrack 播音；不使用 FFmpeg
程序集可移植判断 = 核对托管 IL、平台 API 与运行时依赖 → 当前协议部分已在 Windows .NET 10 复用；Android JNI/原生库不能直接替代 Windows 实现 → .NET 6 完整媒体兼容仍未通过
Windows 对照实测 = 校验四个 Android DLL 摘要 → 原工作进程视频/截图通过 → 保存配置原始字节 → 临时指定已部署 net6.0 工作进程 → 三通道连接但 AesStream 精确构造匹配失败 → finally 恢复原字节并重启媒体插件 → 再次通过视频/截图/停止；调度恢复成功不得记作 net6.0 媒体成功
类型归属诊断 = 运行时 Aes 属于 Algorithms 6；厂商 AesStream 参数属于 Cryptography 9 → 同名类型不相等 → 获取 Stream+Aes 构造结果为空；修复仍为待处理，不原地替换厂商文件
默认插件入口 = UnifiedActivity 加载公共网页 → WebSocket 插件协议；页面不直接加载厂商 DLL，但服务端视频桥接仍引用它们
去依赖操作约束 = 先替换协议/桥接实现 → 核对运行包不含厂商客户端 DLL → 再删除打包项；保留宿主来源与已确认的传输约束
```

```text
WebRTC 状态 = 方案待确认；现有生产链路仍是旧的原协议接收/封装路径
已有声明 = Streamer 宿主采集编码、插件认证、输入桥、音频 PCM、config.set/config.current、Windows/Android 平台桥
新增定义 = 可选编码帧会话(格式、SPS/PPS、时间戳、关键帧、请求 IDR、有界队列)、WebRTC 媒体适配器、RTP/Opus、认证后协商状态机
连接 = 既有 WS 认证(合格回环免令牌) → 绑定会话与 SDP/ICE → LAN ICE/DTLS → H.264 RTP 视频 + Opus 音频 + 控制/反馈 DataChannel
视频 = 宿主输出编码帧 → 协商兼容 H.264 profile → RTP 分包/时间戳/RTCP 反馈请求关键帧 → 浏览器 video 接收 MediaStream；不重采集、不转 JPEG 视频
音频 = 宿主 PCM → Opus 编码 → WebRTC 音轨；无视频音频/控制连接继续可用
配置 = 保留现有 WS config.set → 持久化/权威广播 → 重连补发；不新增配置 HTTP API
清理 = 断开/取消/卸载 → 归还按键/手柄/震动/媒体租约 → 关闭 ICE 与工作进程 → 清空队列
客户端 = 公共网页 + WPF net6.0 WebView2 → 移除这些入口的必选厂商 DLL/FFmpeg 路径 → 原协议处理留宿主侧；Android 保留现有原协议与 MediaCodec/AudioTrack，不迁移
验证边界 = HTTP LAN createOffer 的 H.264/Opus/DataChannel 已通过；端到端 WebRTC 视频/音频/控制尚未实现和验收
```

```text
最新范围 = Android 现有原生流程保留 → 不替换 DirectSession、不删其厂商引用、不调整系统解码/音频/输入反馈 → 共享页面仍保留 Android 原生入口
待确认 WebRTC 范围 = 网页与 Windows 入口；不部署 Sunshine，不擅自增加 GameStream 兼容模块
延迟评估 = 固定同一宿主源/编码/网络/帧率/码率/分辨率/显示与硬解 → 分别记录采集、编码、传输、解码、排队和呈现 → 测输入到显示的端到端结果
结论边界 = 原生客户端更精细控制播放的机制推断，不等同于 WebRTC 协议必然更慢；当前无同条件两方案实测数值
```

## Windows 原生播放器（2026-11-27，已实现并部署）

```text
已有声明 = 插件 WS v2 认证、PCM/fMP4/截图帧、控制/反馈；宿主采集编码；Android MediaCodec/AudioTrack 原生入口
旧 Windows 路径 = WebView2/MSE 统一页与 FFmpeg/JPEG MainWindow；新发布已切换到下述原生播放器
新增定义 = PluginSessionClient、NativeVideoWindow、FragmentedMp4Reader、MediaFoundationVideoDecoder、D3D11VideoHost、会话内认证资料
启动 = Windows 原生入口接管视频 → 释放上一视频租约及输入 → 原生 WS 使用现有令牌认证 → 请求现有 H.264 视频 → 接收媒体和反馈
拆封 = 增量收集 MP4 box → 校验长度与轨道 → avcC 提取 NAL 长度及 SPS/PPS → moof/trun/tfdt 与 mdat 还原样本、时间和关键帧 → Annex-B；不把 WS 块边界当作完整帧
播放 = Media Foundation 配置 H.264 低延迟 → 检查实际 D3D/DXGI 解码能力 → D3D11 呈现 → 记录实际帧数与队列；硬解不可用按系统能力报告，不伪报硬解
配套 = PCM 经现有本地音频输出 → 原生鼠标/键盘/手柄发送 input.send → input.feedback 驱动震动 → 配置继续 config.set/权威回复
拥塞 = 压缩采样队列容量八 → 满时背压网络读取 → 不任意丢弃参考帧；解析/解码错误结束会话，重新连接时重建参数集与解码器
清理 = 取消/关闭/断线 → input.release 与震动清零 → video.stop → 关闭 WS、音频、MFT 和 D3D 资源 → 清空内存令牌
边界 = 新 Windows 播放入口无客户端 FFmpeg/厂商 DLL 必选项；服务器现有封装/截图依赖未移除；Android、网页与旧 Sender.Wpf 保持现有入口
验收 = MP4 分块/截断/非法长度/时间戳/关键帧测试 → 实际 Windows 首帧、持续显示、尺寸变更、断线重连、输入反馈与无 FFmpeg 客户端进程 → 核对发布包依赖
```

```text
当前发布 = WPF net10.0-windows 自包含 x64 → 排除旧 MainWindow 与 Core 工程引用 → 核查无 ffmpeg.exe / Client.Core.exe / VirtualDesktop.Net.dll
原生验收 = --native-test 使用私有令牌文件 → 实际接宿主 1920×1080 → 至少呈现 30 帧且 DXGI 输出 → 退出码必须为 0 → 不存在外部媒体/WER 子进程
关闭重入 = Closing 取消本次关闭 → await 取消/释放 → Dispatcher 延迟 Close → 已释放标记允许最终关闭
统一入口交接 = video.stop + audio.stop + ping → pong 后本地平台桥传内存凭据 → 原生播放器启动 → 父插件连接保留且暂停重复控制 → 子窗口关闭通知恢复按钮
令牌生命周期 = 用户值在服务端保存 → 重启读取同值；客户端只会话内存 → 退出后再次输入；本机回环仍按宿主资格判断免令牌
验证边界 = H.264 短时实际呈现与生命周期通过 → 声音输出已启动 → 不以无实物测试声称硬件振动/端到端延迟通过
```

## 网页 WebRTC 与原生客户端分流（2026-11-27，已实现并部署）

```text
用户确认 = WPF 保留当前 WS/fMP4 原生播放器 → Android 保持现有流程 → 只对普通网页启用 WebRTC
已有声明 = NativeVideoBridge 宿主 fMP4/PCM/输入/截图；插件 WS v2 认证与权威配置；现有增量 FragmentedMp4Reader
新增定义 = WebRtcBridge、BrowserMedia/BrowserPeer、OpusAudio、RemoteConfig.browserMediaPath、session.ready.webrtc
能力 = 本地部署的 BrowserMedia/Core/FFmpeg/程序集齐全 → 回传 webrtc=true；无组件不分配媒体且保留原控制连接
认证 = 既有 Token 或合格回环 → 创建所属插件会话 → 才能发送 rtc.offer/rtc.ice；不新增 HTTP 配置入口
协商 = rtc.offer.data 为受限 JSON SDP → 插件启动所属组件 → 私有管道类型5传信令 → 等宿主首个参数集/IDR → 选择 H264 编码族/分包模式 → SDP answer/ICE 仅回原会话
媒体管道 = 类型1 PCM / 类型2 fMP4 / 类型5信令 + 四字节小端长度 → 串行写入系统管道 → 媒体最大32MiB / 信令受限 → 组件输出只含逐行 JSON 信令/统计
视频 = 现有 fMP4 增量拆封 → SPS/PPS/Annex-B/时间基 → ICE已连接后等待IDR → 按90k时钟发送H264 RTP/SRTP；不重编码，不新增采集器
音频 = PCM48000/16/双声道 → 跨块累计3840字节 → 960采样/声道 → Opus20ms/128kbps → SRTP；未建联清空残余
网页 = 无Windows/Android平台桥 → RTCPeerConnection recvonly音视频 → 排队ICE直到应答 → video.srcObject → 用户点击启用声音；停止/超时/断开关闭Peer并释放会话
原生兼容 = Windows/Android 平台桥保留 video.start 与 fMP4/MSE或各自原生入口 → 旧WPF发布包不重新发布；独立无视频音频保持PCM路径
控制与附加功能 = 当前原生视频租约的输入/震动与截图继续 NativeVideoBridge；认证/配置/监控/电源使用已有WS
生命周期 = 停止/取消/失败/卸载 → 先终止所属WebRTC组件解除管道阻塞 → 等待媒体任务并停止原协议组件 → 归还输入/音频/视频租约
部署 = 自包含Windows组件及许可/版本清单 → 逐项SHA256验证 → 本地browserMediaPath → 仅更新媒体插件 → 按程序/绑定IP/LocalSubnet开放UDP → 失败恢复精确备份
验收 = Host163检查 + 媒体19检查 → Windows真实浏览器1920×1080/77帧/Opus非零能量/截图/停止重连 → 39到101跨机20帧SRTP → 退出组件为0 → 原WPF30帧/DXGI/退出0
边界 = 当前H264需浏览器提供兼容编码族；默认图形环境已通过 → 禁用GPU下的当前浏览器缺High能力时拒绝；端到端延迟、弱网和更多编码尚待实测
```

## 网页低带宽参数（2026-11-27，已实现伪代码）

普通浏览器入口 → 显示网页带宽选择器 → 使用config.current或默认low300 → 选择档位后发送config.set(browser.media) → 收到服务端规范化值再显示。
rtc建联 → 启动每2秒getStats采样 → 提取视频累计丢包/收包/解码/字节、jitter与候选对RTT → 以同一rtc会话ID发送rtc.feedback；断线清除定时器和旧ICE。
收到rtc.stats → 显示宿主分辨率与编码目标 → 不误标为实测网络速度。
Core网页会话收到显式low300参数 → 设置30fps请求和1500000bps预算 → 通过原协议通知宿主更新编码器 → 收到media.settings时验证350000至1500000并动态更新 → 可请求原ForceKeyFrame。
视频仍来自宿主 → WebRTC低档以实际到达时钟推进RTP；声音按48000bps编码。
标准/原生入口未提供低档参数 → 保留原60fps与100Mbps设置；停止低档进程恢复原协议默认值。
独立Client.BrowserCore项目 → 链接Core源码和共享BrowserBandwidth → .NET10自包含发布 → 与媒体桥成套校验部署；不替换WPF桌面包或Android程序。


2026-11-27界面修订 → 进入本端原生控件/网页 → 复用认证WS与原媒体流程 → 按统一分组展开工具 → 截图等desktop.ready、原生切换等停止心跳回执 → 生命周期释放；详见[统一界面伪代码](unified-ui.md)。

### 原协议工作进程指针时序

管道指针状态 → 比较上次实际投递的位置和各按钮 → 对新增按下等待最近移动稳定，对释放等待对应按钮的最短按下时间 → 调用 InputBridge.Pointer → 用单调时钟记录实际投递状态；不改变连续拖动，release/close/EOF 立即释放并清除时序状态。插件与 Client.Core 使用同一套最短间隔规则；管道写入回执不代表游戏已处理。

## 真机超时回归

```text
受控回环服务仅发合成音频 → 等待 40 秒首数据超时并在同一会话释放播放器
重试只收到不完整视频头 → 等待 15 秒首帧超时，验证提示不同
再试恢复完整视频 → 验证媒体输出与控制会话未重建；多次试验均不访问真实 Windows
```

## Android Release 构建与 JNI 注册约束（2026-12-26）

```text
项目配置 = Client.Android.csproj 保持 <AndroidLinkMode>None</AndroidLinkMode>（兼容动态加载原厂协议程序集）
         + 显式设置 <AndroidEnableMarshalMethods>false</AndroidEnableMarshalMethods>
原因 = .NET 10 Android Release 在 AndroidIncludeDebugSymbols=false 时默认启用 _AndroidUseMarshalMethods=true
     → 生成的 Java Callable Wrapper（ClipboardImageProvider / TransferDocumentProvider / UnifiedActivity 等）会移除 static { mono.android.Runtime.register(...); }
     → 与 AndroidLinkMode=None 组合未产出静态 JNI Marshal 导出符号，启动挂载 ContentProvider 时立即抛出 UnsatisfiedLinkError: n_onCreate()
发布前校验 = 清理 android/obj/Release → 编译签名 APK → 核对生成 JCW 包含 mono.android.Runtime.register → 真机隔离包（VdTestProfile=true）启动存活且 crash 缓冲为空
```
