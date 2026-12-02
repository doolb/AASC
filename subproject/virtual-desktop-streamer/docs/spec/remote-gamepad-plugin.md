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
音频消息 = audio.start → StartAudio → audio.ready 包含 sampleRate/channels/bitsPerSample → 异步发送二进制 PCM；慢发送超过两秒取消并关闭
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
