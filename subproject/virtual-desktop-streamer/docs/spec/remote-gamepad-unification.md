# 服务端功能接入与客户端统一实现

帧率控制当前伪代码见 [采集帧序号控制](native-frame-pacing.md)：采集成功发布身份 → 同步复制时绑定身份 → 编码前跳过已成功消费的身份。此前平均FPS或像素比较均不作为当前实现。

```text
入口 = 既有版本限定补丁 EXE + 主域 Host + 隔离插件域；原件独立保留，EXE 元数据编号保持原值
接口 = 保持 IHostMediaSession 基础接口 → 可选 IHostInputFeedbackSession / IHostNativePeerSession 扩展 → 能力探测后调用
无视频音频 = 原 LoopbackCapture / IServiceManager → 有界 PCM 队列 → v1 原 PCM 或 v2 类型 1 → 客户端 WebAudio
无视频控制 = 校验命令 → 单输入拥有者 → 原输入服务和共享状态；相对移动/虚拟桌面调用原宿主 User32 包装，侧键按原状态布局写入
无视频反馈 = 输入拥有者消费原两字节反馈区 → /255 归一化 → input.feedback；非拥有者不能读取或释放

插件原生会话 = 校验宿主版本/MVID/媒体挂钩/原生空闲 → 主域单租约 → 暂停原发现 → 四个只绑定 127.0.0.1 的临时 TCP 监听
四通道接入 = Core 接收私有标准输入中的 AES 副本和端口映射 → 原 NetClient / 原 AesStream / 原 ConnectedToPeer 通知 → 原消息、视频、音频、输入处理
宿主启动 = 四通道已接受 + 原 SharedMobileSettings 带宽就绪 → 原 DynamicSettings.IsConnected → 原 StreamerManager / IMonitorDuplication / 编码器采集输出
终止 = 取消所属接受任务 → 停止临时监听 → 在媒体锁外等待原断开任务 → 恢复原发现；未接入即取消时主动重新注册；旧任务不能激活新租约
原厂兼容 = 不改变原固定端口实现、原协议或原厂完整客户端入口；本机原固定端口监听曾报 10013，插件私有端口绕过该环境限制

截图 = 新建短期原生会话，或复用正在播放的视频会话 → 原编码流 → 单帧解码为全尺寸内存 JPEG → v2 类型 3；无独立画面采集器
网页视频 = 租约保存 PreferredCodec → 原厂 H264 编码器输出 → Core 仅 copy 封装 fMP4，按请求的桌面 60 FPS 建立时间戳 → v2 类型 2 → MSE；退出恢复宿主原偏好
网页编码 = 从原 Annex B SPS 生成 avc1 MIME → 浏览器能力探测；不兼容立即失败，不重新编码
原生视频 = Windows/Android 保留原四通道与各端解码 → 原 FrameMetadata 读取左右振幅 → 物理设备按能力播放；过期/失焦/断线归零
画面约束 = 所有截图和连续视频的采集/编码均来自宿主；不移植 GDI/DXGI/WGC/ScreenWorker，不采用 JPEG 轮询视频，不经过 Linux

会话 = 五秒内完成首帧认证（合格回环免令牌，其他连接校验令牌） → v1/v2 能力 → v2 当前权威配置 → 接收 type/id 消息；媒体启动异步执行，不占用 ping/stop 接收循环
媒体操作 = 每连接一个启动任务和取消源 → 首帧完成源异步延续 → 错误回传 operation.error 并归还租约，保留认证连接 → 停止/断线取消并等待所属工作进程
二进制 = v1 保留原 PCM；v2 首字节 1 PCM / 2 fMP4 / 3 JPEG，余下为负载；WebSocket 提供消息长度
配额 = 单原生租约、单控制拥有者、有界帧/截图/音频/视频队列、认证和空闲期限；慢客户端受背压与取消控制
配置 = config.set(type, autoSleep) → 规范化 bool → 原子持久化 → config.current 只广播 v2 → 重连补发；默认 autoSleep=false；不新增 HTTP 配置接口
监控 = 首订阅启动唯一无监听端口 Features 工作进程 → 每秒 CPU/内存/GPU/显存/FPS/功耗 → 只广播订阅者 → 缺失为 null 并给提供者原因 → 最后订阅或插件结束释放计数器/ETW/硬件监控
工作进程 = 固定本地配置路径 → 标准输入/输出，网络不能传执行路径 → Windows Job Object 约束子进程 → EOF 优雅退出，超时结束并回收后代
电源 = power.sleep 先接受回执再请求操作系统；自动睡眠默认关闭 → 最后受管连接断开六十秒 → 重连/关闭/卸载取消 → 原生完整连接活跃时跳过
WOL = Windows/Android 规范化 MAC → 广播魔术包 → 回报发送状态；普通网页明确提示需要原生端，发送成功不代表硬件已唤醒

统一入口 = virtual-desktop-client/web/index.html 唯一源码 → 插件嵌入 / WPF WebView2 / Android WebView → 受限本地原生桥提供手柄、振动、WOL、原生视频入口
页面播放 = video.start 立即发送，不等待本机音频初始化 → 视频中播放音频按钮只启用同一连接的 PCM，不重复申请 SDK 音频 → 停止/后台/断线释放
凭据 = 认证后清空令牌输入；令牌只在会话内存；只持久化地址/MAC/原厂账号；内部 AES 只走受管标准输入，禁止 HTTP/WS/日志公开
自测 = 假后端租约/归属/配置/电源 → 原帧反馈与 WOL 格式 → Framework 真域 → 真实 Windows 媒体/反馈/监控 → 协议视频/截图 → MSE 与三端构建/设备回归；实际睡眠/硬件唤醒和物理效果另列未验收
```

```text
Windows 运行时部署 = 校验微软固定版 CAB 摘要 → 仅解压到 D 盘新版本目录 → 验证 msedgewebview2.exe 的 Microsoft 签名 → 启动脚本仅对当前 Client.Wpf 子进程设置 WEBVIEW2_BROWSER_EXECUTABLE_FOLDER → 恢复脚本进程原环境，不修改系统 WebView 注册或其他程序
```

```text
独立截图完成 = JPEG 发送 → 释放所属原生会话并等待宿主空闲 → 清除会话引用 → desktop.ready；下一次启动只在仍有原生会话引用时判定 media_pending，避免已释放截图任务尾声误拒绝新操作
```

```text
WPF 启动 = 明确读取固定运行时目录并直接传入环境创建方法 → 失败写入本机数据目录；不记录令牌
```

```text
Windows 窗口自测 = 按明确 ClientPath 找到所属窗口 → UIAutomation 定位密码输入并填写私有令牌文件 → Invoke 连接 → 等待认证状态 → Invoke 断开 → 报告成功；不把令牌或完整输入值写入报告
```


## 本机免令牌（已部署）

```text
已有声明 = 管理端口 38890、媒体端口 38960、宿主令牌校验、协议认证首帧
新增定义 = 回环访问策略(实际远端端点, 实际本地端点, 请求目标, Origin, 受信本机入口)
本机资格 = 两端均为回环且目标为显式 127.0.0.1，来源为空的本机工具或已允许的本机网页；转发头不参与
管理授权 = 合法 Bearer 令牌 或 本机资格 → 原有查询/上传/启停与内容摘要校验
媒体授权 = 首帧 type 为 session.authenticate 且 (合法令牌 或 本机资格) → 原有 v1/v2 会话
网页 = 本机入口可留空令牌 → 服务端作最终授权；其他地址维持令牌输入 → 不持久化令牌
验证 = 本机空令牌成功、局域网空/错误令牌失败、合法令牌兼容、外部 Origin 与伪造转发头不免认证
状态 = 本机/LAN 15 项 Windows 实际检查、143 项宿主测试与真实浏览器通过
```

```text
令牌查看 = POST /local-token → 真实回环 + 显式 127.0.0.1 + 同源或无 Origin 且无跨站标记 → 无查询/空请求体 → 读取固定私有文件(<=256字节、非链接) → 与配置摘要验证 → no-store JSON；远程访问始终 403
页面令牌 = 用户主动点击查看 → 只读框显示 → 可复制/隐藏 → 退出或 pagehide 清空；不写 Storage，不自动获取
本机网页来源 = 当前端口；媒体还接受本机管理页端口 38890；不允许 null Origin、外部网站、跨站 Fetch Metadata
```

```text
Windows 回归 = test-local-access-windows.ps1 使用实际 HTTP/WS → 本机两入口无令牌成功 → LAN 空/错误令牌拒绝、正确令牌成功 → 本机令牌校验值与文件相同且 no-store → LAN 即使认证也不能查看 → 报告只记录通过项，不输出令牌
```

```text
新增需求状态 = WPF/网页去 FFmpeg + 去 Virtual Desktop 依赖 → 待明确厂商依赖移除边界 → 合并最终文件范围并确认 → 再实施
播放草案 = 宿主采集/编码 → 原协议 → 代码内 H.264/fMP4 封装 → 浏览器 video 解码；WPF 原生使用系统解码；截图取已解码画面
.NET 6 验收状态 = WPF 运行时/窗口认证通过；Core 厂商库类型兼容未通过，不视为完成
临时恢复 = 保留 WPF 6.0.36 → 备份插件配置 → 服务端 corePath 指回已验证工作进程 → 仅重新启用媒体插件 → 原协议视频/截图复测
```

```text
依赖现状核对 = Android csproj 将 VendorAssembly 作为 vdassemblies 资源 → 原生 DirectSession.Load(Net, Interfaces, Mobile.Shared) → 发现/握手/设置/通道解析 → MediaCodec 解码视频 + AudioTrack 播音；不使用 FFmpeg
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

## 网页 300 KB/s 带宽策略（2026-11-27，已实现伪代码）

已有数据：认证WS会话，权威配置，宿主原协议fMP4与PCM，原生客户端默认值。
新增数据：BrowserBandwidth { name, videoBitrate, audioBitrate, frameRate, totalBytesPerSecond }；接收反馈 { lost, received, decoded, bytes, jitter, rtt }。
读取remote-options → 缺失browserBandwidth则low300 → 只接受low300或standard。
收到config.set且scope为browser.media → 规范化档位 → 原子保存并保留autoSleep → 广播所有现代控制端config.current；非法值回operation.error并保留控制会话。
普通网页rtc.offer → 快照当前档位 → 将档位仅传入所属WebRTC与Core进程 → 低档设置1500000bps和30fps → 原协议发送MeasuredBandwidth并往返通知DesktopBitrateLimit原值 → 宿主更新活动编码器。
宿主视频 → 原fMP4拆封 → 根据真实到达时钟生成90kHz RTP增量 → H264原码流发送；PCM → 48kbps固定码率Opus → 音频RTP。
每2秒网页getStats → 同一rtc会话的rtc.feedback → 校验非负计数与有限jitter/RTT → 计算丢包增量与解码停滞。
拥塞反馈 → 目标乘0.75且不低于350000 → rtc.encoding内部管道消息 → NativeVideoBridge写入Core → 原协议设置更新宿主编码器。
连续5次稳定反馈 → 目标增加75000且不高于1500000；解码停滞且距离上次IDR不少于5秒 → 原ForceKeyFrame消息。
停止/断线/失败 → 清除网页反馈定时器 → 终止WebRTC工作组件 → 取消并等待媒体任务 → Core退出恢复60fps与100Mbps原协议默认值 → 归还宿主租约。
原生video.start或旧入口不传档位 → 沿用原参数与播放方式。
成套打包 → 校验BrowserMedia与core/Client.Core.exe及所有摘要 → 备份原配置与DLL → 原子切换插件及两组件路径 → 失败恢复备份；Token、EXE、厂商路径与WPF客户端包保持原值。
验收 → 300000字节/秒临时UDP限速 → 强制两端ICE经限速器 → 验证实际60秒音视频、动态画面、播放时钟、零位移输入、停止/重连 → 回归旧WPF。
## 网页UI资源与原生控件客户端（2026-11-27，与实现同步）

读取客户端网页端页面 → 嵌入RemoteGamepad资源 → 保持既有认证/媒体/配置消息 → 浏览器显示HTML工作台；WPF/Android以原生控件调用既有接口 → UI自测覆盖三端一致的动作/状态和各自布局、原媒体行为 → 构建并精确部署网页资源与客户端；本端布局及工具处理见客户端spec/unified-ui.md，不增加HTML视口桥依赖。

APK参考补充 → 网页工作台按控制中心分组呈现既有能力 → 工具显隐与键盘/手柄面板作为客户端UI状态处理 → 不因借鉴APK而增加新的服务端接口或假能力；网页与WPF已实测部署，Android已出包待真机。

## 单文件辅助程序与单入口网页部署

已有声明：浏览器辅助程序、原协议Core、性能采样器、插件路径配置、版本目录及逐文件摘要。
操作流程：源文件摘要清单 → 独立版本目录复制校验 → 备份旧配置 → 依次停插件/切换辅助程序路径/启插件 → 验证原生与网页音视频 → 更新客户端快捷方式 → 校验无进程/配置/快捷方式引用旧目录 → 逐项清理；任一验证失败 → 恢复原配置 → 保留旧目录。
网页输入：有效画面坐标 → 指针定位 → 按钮事件；黑边不发起按下；拖动捕获取消或失焦 → 释放。WebRTC协议及300KB/s档位沿用原实现。

实机验收：发布清单5项校验→复制PresentMon/许可→路径切换→UI/原生/WebRTC通过→快捷方式更新→引用扫描及旧目录删除→原生复验通过。首次WebRTC测试因旧navCenter选择器中止，恢复路径后修正测试再验证成功；未将失败记为部署成功。

## 原生输入验证伪代码

```text
读取指定 WPF 测试窗口，定位 NativeVideo 子窗口
在隔离代理下向该窗口发送按下、抬起、双击、侧键、滚轮和组合键
记录客户端产生的 input 消息，不向宿主转发这些测试输入
切换工具面板、缩放与全屏，核对归一化坐标保持一致
打开宿主专用接收窗口，通道初始化后重放已核对的点击并比较实际屏幕位置
回到正式插件端口，验证 UI、音频和原生 30 帧播放；成功后才更新快捷方式
关闭临时测试代理，保留原服务配置及认证令牌
```

### 原生客户端系统鼠标回归

```text
建立隔离代理会话，仅转发认证和媒体，截获输入消息
检查视频客户区命中，再由系统鼠标输入进入窗口
按消息顺序验证坐标和按钮，分别记录输入通过与媒体停止结果
新机迁移先安装版本匹配的原版服务与驱动，再验证补丁摘要与配套组件
更新新机监听地址、组件绝对路径和令牌，按程序及局域网范围开放网络
```

### 2026-11-27 完整插件包 API 更新

```text
已有声明：PluginManager、ManagementServer、PluginRuntime、PluginContext、RemoteGamepad
新增定义：PackageManifest { format, id, version, entryAssembly, files[{path,bytes,sha256}] }
新增定义：ActivePackage { version, previousVersion }
认证 PUT /plugins/{id}/package：ZIP 内容与 X-Content-SHA256 一致，最多512MiB
按缓冲区流式暂存系统临时目录，总上传超时五分钟；不整体读入内存
验证清单格式、ID、版本、入口程序集、文件数量与展开总量，拒绝链接、绝对/越界/保留路径及重复项
逐文件流式校验摘要，只有清单列出的完整文件才能进入 plugins/{id}/versions/{version}
版本不可覆盖；相同版本及同内容重试为幂等，冲突拒绝
当前插件启用时先停止再启动候选版本，成功后原子保存current.json；失败恢复原实例与指针
卸载失败保留实例及错误，不并行启动旧版掩盖失败
新安装默认停用，原启用状态保持；启用与停用沿旧API
POST /plugins/{id}/rollback 携带 type=plugin.rollback，切回上一版本或初始旧DLL
SDK传入PackageDirectory与PackageVersion，持久数据仍为data/{id}
RemoteGamepad从包目录解析 browser/BrowserMedia.exe、core/Client.Core.exe、features/PluginFeatures.exe、assemblies
首次引导升级Host/SDK后，后续插件及辅助组件只通过整包API更新；厂商EXE与Host/SDK不属于插件包
以原生播放、WebRTC和失败回滚验证后清理已校验旧辅助目录，保留原版EXE备份
```

```text
用户追加授权：整个LOCALAPPDATA/AASC迁到D:/AASC-Data，原路径建立mklink /J目录联接
核对所有子目录与链接，停止本次涉及的客户端和宿主后复制，逐文件摘要与文件集合校验
原目录改为临时备份，创建联接并验证读写；失败恢复原目录
用户级VD_PLUGIN_HOME设置为D盘真实VirtualDesktopStreamer路径，Host读取进程值或用户注册值
插件路径继续拒绝链接；不能通过放宽RejectLinks让包内容越过根目录
宿主/客户端验证成功后只清理经校验的原目录备份
```

```text
2026-11-27 实机迁移执行结果：
复制整个 AASC 到 D:/AASC-Data，保留文件/目录与 ACL，验证 15 文件 SHA-256 和目录集合
将原目录改名备份，mklink /J 将原路径指向 D:/AASC-Data，验证联接读写
持久化用户 VD_PLUGIN_HOME=D:/AASC-Data/VirtualDesktopStreamer，广播 WM_SETTINGCHANGE(Environment)
以显式继承新环境的进程重启原有 Streamer；不要求本次升级 Host/SDK
从重启的宿主启动验证任务，确认进程和用户环境均为 D 盘真实路径
通过原路径读取令牌并执行 WPF 原生播放，30 帧/1920×1080/DXGI/音频均成功
核对原目录备份完整清单，拒绝链接及变动内容，逐文件删除再自底向上删除空目录
重新打开客户端；保留完整插件包升级待办
```

```text
2026-11-27 Tools 归入 AASC（用户确认，不保留旧目录联接）：
已有声明：插件配置媒体路径、客户端快捷方式、按程序路径绑定的防火墙规则、部署默认根目录
新增定义：工具根目录 = D:/AASC-Data/Tools；旧工具根目录 = D:/AASC-Tools
操作流程：盘点文件和占用，目标必须为空；停止关联进程，同卷移动完整目录
将实际插件配置、桌面/开始菜单快捷方式、用户环境中的旧工具路径替换为新工具路径
同步现有防火墙程序过滤器；校验移动前后文件摘要，失败恢复原目录及引用
所有后续部署/备份脚本默认使用新工具根目录
不创建旧目录联接；验证原生视频、网页 WebRTC、旧目录缺失及快捷方式目标有效
```

```text
迁移边界补充：Windows 拒绝直接重命名时，复制到目标并逐文件校验，不提前删除源
新路径配置、快捷方式和防火墙切换且宿主恢复后，从新路径启动清理任务
清理先校验源文件集合及源/目标 SHA-256，拒绝链接；只删除清单内文件及空目录
清理失败保留未删除内容并报告，不能创建旧路径联接替代用户要求
```

```text
Tools 实施状态：原子重命名被 Windows 拒绝，采用复制/校验/切换/精确清理流程完成
源目录不存在且没有旧路径联接；活动配置、快捷方式和防火墙均指向新根目录
4 个部署脚本语法检查通过；原生 30 帧/音频及 WebRTC 视频/音频/控制/截图通过
最终只读复核确认两插件运行、原 Streamer EXE 摘要保持、无旧目录残留
```

## 原协议有效帧率上限（进行中伪代码）

```text
定位阶段 = 校验原厂EXE摘要 → 只读分析DesktopStreamer采集、共享纹理与编码调用 → 区分原厂和Compute入口
实机基线 = 独立读取前台游戏Present统计 + 客户端接收/呈现间隔 → 对比同一时间段；探测不可用时标注未知
约束 = 两秒平均FPS不得冒充逐帧信号；无可靠游戏帧事件时不启用自动上限、不丢弃编码后的预测帧
只读核查 = Server.TryAcquireNextFrame → 检查LastPresentTime及LastMouseUpdateTime → 共享纹理 → Streamer复制 → 原厂或Compute编码；共享纹理接口未发现新帧时间传递
初始61基线 = 原厂编码已选择 + 前台explorer + 前台FPS未知；后续游戏对照见下
实测补充 = 61游戏限制30 FPS → 同机原协议客户端按单调计时统计收到的帧间隔，与RTSS游戏FPS并行对照；窗口遮挡使呈现数不可作为输出帧率
25秒报告 = 接收1361视频样本、间隔P50 17ms/P95 23ms；前台切回Endfield后RTSS约30 FPS；统计混合FrameReceived及SliceReceived，事件类型未区分，不能断言样本数即完整帧数
未完成 = 区分帧/切片与源Present并验证服务端编码前限帧；不把上述比较当成已实现上限
附加桌面采样 = 临时诊断程序只读DXGI采集元数据、统计非零LastPresentTime与鼠标更新、记录采样时长；桌面更新不解释为游戏或帧生成数量
采集来源 + 实际新画面来源及帧率定义 → 对应计数与时间戳 → 与编码、发送、接收计数分开观测
原厂编码 / Compute 路径 → 实机查明重复帧及可控点 → 按确认策略限制无效重复输出；保留鼠标、关键帧、音画时序与重连
切换显示器 / 游戏失焦 / 指标不可用 → 明确状态并按已确认的安全策略处理；桌面更新不直接等同游戏 Present
```
