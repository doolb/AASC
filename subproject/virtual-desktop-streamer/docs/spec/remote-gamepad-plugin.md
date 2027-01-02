# 宿主音频与控制插件伪代码

```text
构建 = SDK/Host/插件生产目标 net471；Linux 协议自测 net10；插件只引用 SDK
补丁输入 = 校验原件 SHA-256、1.34.19.0、MVID、启动锚点 → 拒绝未知文件/已有输出/重解析点
补丁输出 = 在独占暂存目录写独立 EXE 和 Host/SDK → 追加引导及可选媒体委托桥 → 全量原元数据/原方法/资源审计 → 写摘要清单 → 原子改名为最终新目录；不修改输入原件
媒体挂钩 = 0x060001C3 前缀判断传输对象：非空进入原回调，空调用独立 PCM 代理后返回；0x06000467 前缀撤销插件租约后进入原媒体循环；新增委托包装捕获异常
宿主启动 = 读取现有 HostConfig → 创建 NativeMediaBackend 和 HostMediaHub → PluginRuntime 工厂持有主域 Hub → 恢复插件和管理入口
能力定位 = 只接受已审计 EXE 身份与追加桥接类型 → 按 token 解析厂商字段及接口 → 缺少挂钩报告 media_patch_required；原生完整会话活动时报告 native_session_active
插件域 = 每插件创建 MarshalByRef 主域服务 → 通过可序列化 PluginContext 传入隔离域 → 插件调用 SDK 代理；不在插件域重新加载厂商 EXE
宿主接口 = IHostMediaServices：GetCapabilities、Authenticate、OpenSession；IHostMediaSession：StartAudio、ReadAudio、StopAudio、SendInput、ReleaseInput、Close
配额 = 每插件最多四会话，全局最多十六；关闭会话后回收名额；插件停用后服务代理拒绝新会话
```

```text
开始音频 = 检查无原生会话 → 首订阅通过原 IServiceManager.Connect 申请本 PID 服务 → 创建空传输的原 LoopbackCapture → 等待原 IWaveSource 就绪 → 校验实际 PCM16LE/48000/双声道 → 回传格式
采集回调 = 从原 IWaveSource 读取最多 4096 字节一块 → 校验长度与双声道帧对齐 → 厂商缓冲复用前复制 → 为各已订阅会话入队；队列超过十二帧时丢最旧帧
读取音频 = 每次等待 0..500 毫秒 → 已关闭/未订阅/能力撤销时拒绝 → 返回一帧或 null；跨域序列化得到插件自己的副本
停止音频 = 撤销该订阅并唤醒等待 → 其他订阅仍存在则保留后端 → 最后一个订阅结束则调用原 Dispose、等待捕获线程退出、IAudioService 恢复默认输出设备 → 无输入租约时归还本 PID 的原服务连接
原生开始 = 媒体原循环调用 IServiceManager.Connect 之前，关闭插件音频并释放输入 → 继续原程序；不与同 PID 的完整原生会话共享服务引用计数
```

```text
输入申请 = 校验 DTO/范围及单一控制租约 → IServiceManager.Connect → 检查原厂 Server EXE 摘要 → 原 IInputInjection.Connect(false)、UseGamepadEmulation(true) → 打开 VirtualDesktop.InputInjection 共享记录
本地管道 = 使用原程序集契约及 net.pipe://localhost/VirtualDesktop/{契约名}，NetNamedPipeSecurityMode.None；仅对 EndpointNotFound 每 250 毫秒重建通道重试，最多二十次且五秒预算；其他错误立即返回
布局 = 对字段声明类型运行 sizeof 和 ldflda 地址差 → 计算外层状态偏移、状态大小、键盘八槽/鼠标/手柄/控制标志/模型偏移 → 检查边界与键盘槽格式；不依赖混淆字段名称、ClassSize 或声明顺序
共享记录 = 状态块实际偏移 8、状态大小 104、键盘大小 25；始终只写/清零 stateOffset 开始的状态范围，不覆盖外层反馈和服务状态
键盘 = VK 1..254 → MapVirtualKey 模式 4 → 维护最多八个按下扫描码 → 按实际三字节槽偏移编码快照 → 写入状态块
鼠标 = 0..1 坐标乘当前主显示器像素尺寸 → 写绝对鼠标模式/活动标志及像素位置；按钮 1/2/3 映射左/右/中；滚轮通过原 InjectScrollInput
手柄 = 校验按钮 0..65535、扳机 0..255、四轴 -32768..32767 → 原 Xbox360 模型与连接标志 → 写全量快照
输入释放 = 仅拥有者可释放 → 清零状态块 → 原 ReleaseInput 和 Disconnect → 释放映射与通道 → 归还空闲服务连接；清理异常不覆盖最初业务错误
会话关闭 = 先标记关闭并唤醒读取 → 停止自己的音频 → finally 释放自己的输入和会话名额
插件卸载 = 先撤销所属全部主域会话 → 插件取消监听/会话并等待清理 → 原 AppDomain 卸载；卸载失败保留错误以便重试
```

```text
插件启动 = 读取 data/remote-gamepad/remote-gamepad.json 的 port（默认 38960） → 校验 1024..65535 → 使用宿主显式主机地址及回环监听 HTTP/WebSocket → 监听失败则启用失败
网页入口 = 独立端口 GET / 或管理路由 /web/remote-gamepad/ → 公开静态网页；GetPage 返回 text/html，Host 添加 UTF-8 → CSP 允许当前绑定主机的 WebSocket 端口，禁止任意其他主机
WebSocket = GET /session；拒绝 URL 查询参数；最多十二工作连接，JSON 最大 4096 字节
认证 = 五秒内首条 {type:session.authenticate,token} → 主域验证现有 Bearer 令牌或校验真实本机网页资格 → 清除帧中令牌 → 失败回 session.error/unauthorized 并有界关闭；成功才 OpenSession 并发送 session.ready 能力
音频消息 = audio.start → StartAudio → audio.ready 包含 sampleRate/channels/bitsPerSample → 异步发送二进制 PCM（复用带类型前缀缓冲与可重置发送超时，连续入队帧可单包合并发送）；慢发送超过两秒取消并关闭
办公模式优化 = OfficeStream 在空闲且无待补清区域时优先调用可选 IOfficeWaitable 事件阻塞等待（如 Linux poll(xcb_fd)），否则回退有界 Task.Delay；OfficeEncoder 对整区变化先测 Copy 滚动位移再拷贝 scratch；OfficeClearCodec 采用 8 字节展开哈希与 Span.SequenceEqual 加速图元查重（线协议不变）；OfficeRemoteFx 采用行优先 SSE4.2 Vector128<int> 5/3 DWT/量化、RLGR 零游程快跳，以及多核场景下对多个纯 RemoteFX 独立区域并行编码（ClearCodec 保持确定性顺序维护图元缓存一致）
输入消息 = input.send + kind/规范字段 → 主域校验并注入 → input.accepted；input.release → 释放所属输入
保活 = session.ping → session.pong；十五秒无控制消息则关闭；网页每五秒发送 ping
非法消息 = 未知 type/kind、超长、二进制请求、无效 JSON 或字段范围 → 受控错误并关闭；不记录认证帧或令牌
网页播放 = 用户点击后创建 AudioContext → PCM 双声道转浮点 → 按时间调度 AudioBufferSource；超前超过 350 毫秒或落后时重设到当前时间加 40 毫秒
网页输入 = 鼠标区域、可选键盘、虚拟手柄按钮/双摇杆/扳机 → input.send；松开触点归零；失焦/隐藏/断线发送释放；令牌只在连接内存中使用、不持久化
插件停用 = 取消全部连接、关闭监听、等待工作线程退出；主域已先撤销该插件资源
媒体部署 = 校验 EXE/Host/SDK 清单摘要 → 备份本次精确目标到指定 D 盘 → 停程序、复制并验摘要、保留令牌及其他启用项 → 启动验证两插件/页面/防火墙 → 回执实际文件摘要；失败精确回滚
媒体 npm 入口 = RequireMedia 标记要求显式传入 MediaDirectory；缺少时在读取安装文件或停止程序前拒绝，避免参数重复或误执行仅管理 DLL 更新
```

```text
自测层级 = Linux 假后端验证队列/引用计数/租约/失败清理 + 真实 HTTP/WebSocket → 原 EXE 全量补丁审计 → Windows Framework 实际透明代理/跨域值/卸载 → Windows 实际宿主键鼠/XInput/断线/有声 PCM → 39 的真实 Chromium 跨端口/WebAudio/网页输入/失焦/手机布局
边界 = 不创建插件视频对象；原四通道保持；原生完整客户端切换尚需实机回归；震动能力 false；旧 remote-gamepad TCP、物理手柄浏览器采集、多显示器选择和长时性能暂未实现/验收
```

```text
直接抓屏协议 = session.ready 声明 snapshot 与 captures=[dxgi,gdi]；desktop.snapshot 可选 capture(auto|dxgi|gdi|bitblt, 默认 auto) 与 quality(1..100, 默认 85)
抓屏路由 = protocol == 2 → 校验 capture 与 quality → 通过单并发门控异步执行 DirectScreenCapture → 先回 desktop.pending → 发二进制 kind=3 + JPEG → 回 desktop.ready(data={capture,width,height})；不触发 NativeVideoBridge 宿主进程
采集调度表 = 映射表 { "dxgi": CaptureDxgi, "gdi": CaptureGdi }；别名 "bitblt" -> "gdi"；"auto" 按 ["dxgi", "gdi"] 顺序尝试并在前项失败时回退，显式方式失败直接抛出
已有声明 = DirectScreenCapture 参数与 JPEG 编码 / RemoteGamepadPlugin 启停及 snapshotGate / 旋转像素算法
新增定义 = DesktopFrameCache { topology, session, latestPixels, disposed, gate }；DxgiSession { device, context, output, duplication, staging, rotation }
会话生命周期 = 插件启动创建采集服务 → 首次 DXGI 请求创建复制会话 → 跨截图复用设备与 staging → 插件停用串行等待采集完成并释放全部资源
主显示器识别 = MonitorFromPoint 主屏 → GetMonitorInfo 与 EnumDisplaySettingsEx 获取设备名/坐标/方向/尺寸/刷新率 → 枚举 DXGI 适配器和输出并匹配主屏 → 在所属适配器创建设备及复制会话
DXGI采集 = 每次请求比较显示指纹 → 变化则先清空缓存并释放会话 → 有缓存时 AcquireNextFrame(0)，无缓存时有限等待150ms → 成功时区分桌面更新与鼠标事件：桌面更新读取纹理，仅鼠标事件保留已有桌面缓存并继续有界查询→ staging复制/Map/逐行BGRA回读/Unmap → 方向修正 → 校验采集前后显示指纹一致 → 原子更新像素及尺寸 → 按本次quality编码JPEG
静态画面边界 = WAIT_TIMEOUT不销毁有效会话；有缓存则立即使用最近画面，无缓存则抛出等待失败；auto可返回标记为gdi的GDI画面，显式dxgi不回退
失效恢复 = 采集COM错误先清空旧缓存并释放会话 → 本次最多重建一次 → 仍失败则按实际错误返回；显示指纹查询失败也清空旧缓存，不能返回旧屏图像
鼠标变化 = 不按尝试次数丢弃成功帧；记录鼠标事件类别并归还帧，有桌面缓存时继续返回有效画面，无缓存则在150ms预算内等待首个桌面更新；每次最多8个事件防止鼠标洪泛；桌面更新时间/累计帧/元数据存在时才复制桌面纹理，绝不按像素全黑判无效；本次不额外合成独立硬件光标
并发释放 = 单实例锁保护会话与缓存；Dispose幂等并禁止后续重新创建；每次成功Acquire恰好ReleaseFrame，Map后始终Unmap，临时纹理引用每次释放
方向校验 = 固定非对称像素验证四种旋转；失效/主屏变化/方向变化后不得复用旧像素；61静态10次/鼠标8次/方向与尺寸切换恢复通过，GDI对照像素一致
实机自测入口 = npm run test:dxgi:windows -- -AssemblyPath <net471插件DLL> -OutputDirectory <报告目录> [-ChangeDisplayModes]；交互桌面运行，模式切换仅显式开关启用，finally恢复显示/鼠标/前台窗口并释放采集服务；报告与JPEG保留在产物目录
GDI采集 = GetSystemMetrics(0/1) 校验宽高 → GetDC(0) → CreateCompatibleDC → CreateCompatibleBitmap → BitBlt(SRCCOPY) → GdipCreateBitmapFromHBITMAP → 内存 IStream JPEG 编码 → finally 释放 HBITMAP/HDC/GDI+
```

```text
脚本路径参数 = 可选 -AascDataRoot（默认 D:\AASC-Data，dashboard 脚本按需生效）；未显式传 -RuntimeRoot/-BackupRoot 时，运行时取 $AascDataRoot\Tools\{StreamerPlugins|BrowserMedia}，分发目录下备份默认取 $PSScriptRoot\backup（源码目录取 $AascDataRoot\Tools\StreamerBackups 或原位置）；显式参数优先
来源探测 = 检查仓库构建输出是否存在 → 否则回退 $PSScriptRoot（或上级目录）下的分发布局（Host/SDK/EXE 与 AASC\VirtualDesktopStreamer\plugins\*.dll）
分发输出 = host-endpoint.ps1 与四个 install-*-windows.ps1 均以 UTF-8 BOM 保存，同步复制至分发根目录
```

```text
安装Data = 校验目标路径无联接 → 复制 AASC\VDClient、VirtualDesktopStreamer(不含logs) 及 Tools(不含StreamerBackups) 至 $AascDataRoot → 保留已有 host.json/admin-token.txt(除非 -OverwriteConfig) → 按 $AascDataRoot\Tools 与 $InstallDirectory 自动重写 remote-gamepad.json 路径 → 设用户级 VD_PLUGIN_HOME 并广播变更 → 配置 icacls 权限与 LocalSubnet TCP/UDP 防火墙
替换二进制 = 定位 Host/SDK/插件DLL(及 -IncludeExe 时校验 patch-manifest.json 替换 EXE) → 停 VirtualDesktop.Streamer → 备份旧文件至 $BackupRoot\binaries-* → 复制并校验 SHA-256 → 启动验证 38890/38960 插件运行健康 → 失败精确回滚
统一入口 = install-windows.ps1 -Mode all|data|binaries；all 顺序调用 安装Data 与 替换二进制(-IncludeExe) 并汇总报告；所有脚本同步 UTF-8 BOM 复制至分发根目录
```

## 2026-12-02 Compute 封装与两端传输

```text
Annex-B 输入 → 只记录 NAL 偏移及长度 → SPS/PPS 仅在初始化时复制
样本 NAL 长度累计 → 一次分配 fragment → 写入 moof/mdat 及 NAL 长度 → 原数组拷贝一次
源帧时间差（含跳过帧）→ 片段时长 → 累积解码起点 → 相邻片段连续无间隙
显示模式 generation 变化 → 新初始化段 → 时间轴仍单调
低分配自测 → 回读码流逐字节相同 → 不规则输入间隔与跳帧仍保持容器连续
```

```text
直接源读取耗时、采集帧间隔、发送等待 → 固定字段累计最大值 → video.stats 输出
同步 DXGI/编码调用与同步音频读取 → 专用长任务线程 → 取消等待句柄控制节奏
异步网络输出 → 仍使用异步发送 → 不让阻塞读取占用共享线程池
停止 → 先取消 → 等待捕获/音频/输出任务退出 → 最后释放编码器和媒体租约
```

### 鼠标点击时序

点击输入 = 按会话顺序接收鼠标移动/按下/释放 → 在实际输入投递处记录单调时钟 → 按下前保证必要的鼠标定位稳定时间 → 释放前保证必要的按下持续时间 → 投递成功后回执并保持请求标识；长按和拖动继续遵循调用方实际操作，不额外合成点击。
生命周期 = 输入释放、断线、会话关闭或后端失败 → 立即清理会话时序状态与所属输入；不持有宿主控制锁等待时间。
验证 = 假后端模拟首次输入初始化延迟和连续消息 → 检查实际投递顺序、持续时间、请求标识、拖动和断线释放 → 分别核对无视频、直接视频、原协议视频路径 → 在61安全界面实测；具体保护间隔以验证结果确定。

时序参数 = 移动实际投递后至少 50ms 才投递新按下；同一按钮按下实际投递后至少 120ms 才投递释放；多按钮各自计时，重复按下不重置，主动释放立即清空。原协议视频的工作进程还需在自身 InputBridge 投递处执行相同检查，避免管道积压压缩间隔。
## UAC 安全桌面截图

```text
截图请求 → 规范化 capture/quality → 查询输入桌面名称及线程桌面名称 → 匹配则直接截图，否则交给受限助手；直接采集时发生切换则重新判断并路由 → 采集前后输入桌面不一致则丢弃帧
安全桌面或输入桌面无法访问 → 客户端通过 SCM 核验本地管道服务端 PID、服务账户与受保护的固定程序路径 → 使用仅 SYSTEM 和安装时指定账户可访问的本地管道发送有限模式与画质 → 服务验证本地调用方会话是活动控制台 → 在该会话以 SYSTEM 创建一次性工作进程 → 工作线程绑定输入桌面 → 按指定方式采集 JPEG → 验证输入桌面未切换 → 有界返回；进程及管道超时清理
DXGI 桌面或显示拓扑变化 → 清除旧帧并释放复制会话 → 在新桌面重新创建；GDI 使用当前已绑定输入桌面的采集线程获取 DC
访问受限或助手不可用 → 明确返回错误 → 不返回旧桌面截图；不修改 UAC 策略
权限边界 = 助手二进制与配置仅管理员及 SYSTEM 可写；通信仅允许配置的本机账户和 SYSTEM，校验请求、数据大小及会话；不得提供任意命令或路径执行
系统助手安装 = 管理员固定安装到 Program Files/AASCSecureCapture，拒绝目录重解析点及非预期文件并重设 ACL → 将允许账户 SID 写入 HKLM 受保护配置 → 注册 LocalSystem 服务；无安装时安全桌面截图明确失败，普通桌面直接截图不依赖服务
服务访问范围 = 安装指定账户的活动控制台进程可请求截图，NETWORK SID 拒绝、其他会话拒绝；固定三字节请求，仅传方式与质量；内部管道限 SYSTEM，校验工作进程 PID；响应限制 64 MiB、超时回收进程，不接受命令、路径或输入
61 实测 = 标准权限账户 GDI/DXGI 截图普通桌面 → 触发 UAC → WebSocket 两种方式均返回包含 UAC 的 JPEG → 原协议关闭 UAC 后普通桌面恢复；非控制台会话被拒绝
插件输入诊断 = 原协议空闲且普通桌面 → KeyUp 请求 input.accepted；原协议完整连接活动 → input=false → 请求 input.send → host_unavailable；宿主日志为 CheckAvailable 的原生完整连接独占保护，未证明安全桌面本身使输入失败
```

## 原协议与插件输入共存（进行中）

```text
原厂写入点 = 校验 Streamer 指定版本及输入循环 token 和指令锚点 → 在两条原生输入写入路径各自的写入之前调用宿主回调 → 其余原始 IL 与异常区域必须通过全量审计
原厂输入帧 → 在两条共享写入分支之前复制并装箱输入状态 → 回调在固定的装箱副本中合并插件状态 → 原厂将副本写入共享记录并继续注入；不修改原始帧，不使用跨垃圾回收的不受管原帧地址
插件输入 = 原厂完整连接活动时不申请 IServiceManager / IInputInjection、不关闭原厂连接 → 更新单一插件租约状态 → 等待原厂输入帧有界应用 → 无帧/断开时报告失败并清理插件状态
释放 = 插件断线或切换 → 仅清理插件状态 → 下个原厂输入帧保留原协议独立状态；原协议停止时不能使用过期地址
安全 = 非活动原厂会话继续原有独立路径；沿用认证和输入校验；截图 SYSTEM 助手不新增输入能力
验证现状 = 宿主 Release 编译和完整补丁元数据审计通过；npm test 357 项通过；61 原协议连接中插件 F24 被系统检测到，UAC 测试弹窗经插件点击“否”后关闭，连接保持；原协议按键保持、滚轮、相对鼠标及切换长测待验证
```

## 分项操作授权伪代码

```text
策略 = 从本机私有目录读有界 JSON → 校验版本、标识、SHA-256 格式、过期时间、作用域和唯一性 → 快照
连接 = 按前缀区分委派令牌与历史认证 → 委派仅接受 v2，校验摘要与有效期 → 其他连接按管理凭证和兼容策略 → 失败统一拒绝
能力 = 实际能力与授权范围求交 → 连接初始化仅发送允许的配置和反馈 → 每项请求按类型及 scope 映射所需权限 → 缺少权限返回 operation.error
撤销 = 每秒核对存储和截止时间 → 撤销、换证或策略变更关闭受影响连接 → 现有清理流程释放按键、影音与观察者
错误日志 = 固定阶段、时间戳、错误类型 → 禁止输出原消息、异常正文与认证材料
目录 = 显示宿主在线状态、可见范围与控制授权 → 只读不得代填控制目标 → 连接仍须独立认证
```

### S07 平板输入帧

```text
video.ready → 当前为直接桌面采集且有三项委派、插件协议 2 和可用宿主 → tabletTouch = true
启用平板触控 → 取消鼠标和映射等冲突状态 → 仅触摸画面内开始，分配本轮 1..10 稳定编号
input.touch → kind = start / frame / end / cancel，contacts 为整数三元组的连续数组 [编号, x, y, ...]，x,y ∈ [0,65535]
    首点 start，多点增减/移动/保持为 frame，最后一指 end，异常 cancel。长按期间定期重发当前帧
宿主在同一输入占用锁内检查 → 未获当前活动媒体、错误身份或越权拒绝
    id 不重复、坐标和帧序合法 → 按现有和上一帧计算 DOWN、UPDATE、UP
    每次 UP 固定在上次触点坐标，取消带 CANCELED。检查普通桌面与物理显示，变化即停止
    持续触点短时补发 UPDATE，超过 1.5 秒未收到当前控制端心跳 → 取消，拒绝无 start 的迟到帧
    其他会话不能夺取或释放原触点。输入错误、撤权、应用失焦、媒体停止、断开均取消并清理
旧客户端与不具备该能力的宿主 → 不发送触点。仅测试替身写入触点记录，正式会话不存坐标
```

```text
每次桌面采集生成新的 tabletStream（32 位十六进制会话内标识），video.ready 仅在可用时附 tabletTouch 与 tabletStream
客户端 input.touch 必须带本次 tabletStream；标识只防止换源串帧，授权仍由独立委派、当前会话和输入占用核对
旧标识或已停播 → 拒绝，不能释放新会话。普通输入的 input.release 仍可随时取消本会话触点
```

```text
Windows 多显示器枚举与采集切换（desktop.monitor）：
  DirectScreenCapture.EnumerateMonitors():
    调用 EnumDisplayMonitors + GetMonitorInfoW + EnumDisplaySettingsExW 枚举活动显示器
    主屏固定排在 index=0，其余显示器按系统坐标 (Left, Top) 稳定排序，返回 { index, handle, deviceName, left, top, width, height, primary }
  DirectScreenCapture(Func<int>? selectMonitorIndex):
    ReadDisplayTopology() 解析目标显示器（越界/拔出回退主屏），将 monitorIndex + handle + bounds + mode 拼入指纹
    DxgiSession(IntPtr targetMonitor) 匹配 description.Monitor == targetMonitor
    ReadGdi() 按目标显示器 (Left, Top, Width, Height) 执行 BitBlt
  RemoteGamepadPlugin:
    持有当前 monitorIndex（默认 0）并注入 DirectScreenCapture 工厂与快照实例；可选接受 readScreens / switchMonitor 回调（Linux 对称透传）
    session.ready 下发 monitor 与 screens（RemoteScreenItem[]）
    config.set (scope == "desktop.monitor", 需 display 权限):
      解析目标 index 并校验有效范围 → 停止当前活动办公流、重置单窗口裁剪 → 更新 monitorIndex → 广播 desktop.displays 与 config.current
    副屏绝对鼠标坐标映射：
      Windows 办公/插件模式收到 MouseMove 且 VirtualDesktop == false 且当前选中显示器非主屏（或偏移非 0）时，
      按目标显示器边界与虚拟桌面范围 (SM_XVIRTUALSCREEN..SM_CYVIRTUALSCREEN) 换算为 [0,1] 并置 VirtualDesktop = true，
      复用 NativeMediaBackend 现有 MOUSEEVENTF_VIRTUALDESK 注入路径（兼容负坐标与任意拼接布局）
```
