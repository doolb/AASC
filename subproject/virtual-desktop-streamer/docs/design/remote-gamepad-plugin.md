# 宿主音频与控制插件

用户要求音频、键鼠和手柄由 Streamer 插件直接提供，复用现有宿主能力，仅由插件开放端口。已在 `192.168.1.101` 实现并部署；Linux `192.168.1.39` 仅用于开发与直连验证，没有中转服务。

## 组成与数据流

`Plugin.Sdk/IHostMediaServices.cs` 定义能力查询、认证和会话接口，以及可序列化的音频格式和输入 DTO。`Plugin.Host/HostMediaHub.cs` 在原程序主 AppDomain 管理后端、音频订阅与单一控制租约。`PluginRuntime` 为每个插件创建主域透明代理，停止插件时先撤销媒体资源，再停止并卸载插件域；旧生命周期接口和 API 版本保持为 1。

`NativeMediaBackend` 在主域使用原厂 `LoopbackCapture`、`IServiceManager`、`IAudioService` 和 `IInputInjection`。音频采用原采集及转换链；控制使用原命名管道和共享内存，由原服务处理键鼠及虚拟 Xbox 手柄。新插件没有独立 WASAPI/ViGEm 实现，没有启动或调用 remote-gamepad 服务端。

`plugins/RemoteGamepad` 只依赖 SDK，负责 HTTP/WebSocket、认证、会话、消息校验及内置网页。默认端口 38960；复用宿主管理地址的主机部分，并保留回环地址。浏览器可直接访问该端口，或访问管理端口的 `/web/remote-gamepad/`；管理页面 CSP 允许同一绑定主机地址的独立 WebSocket 端口。

## 版本与原厂路径

补丁器仅接受原件 1.34.19.0，SHA-256 `8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51`。`patch-media` 除原有启动引导外，在方法 `0x060001C3` 增加独立音频回调分支，在 `0x06000467` 的原生媒体循环入口撤销插件租约。非空原生音频传输仍进入原回调；原四通道握手保留。桥接委托异常受保护，EXE 不硬引用 Host。

输出为独立目录，保留输入原件。校验全部 441289 行原元数据身份字段、堆偏移与成员区间、129700 个未修改方法体及嵌入资源；另外逐条审计两个媒体方法移除新增指令后的原指令、分支和异常区域。当前媒体 EXE 摘要为 `0441d46b021abe730291d3e603e88c075a6635017a5be7e3c6f5ccfb58c4e23a`。

输入服务是另一套原厂二进制，首版仅接受实机 `VirtualDesktop.Server.exe` SHA-256 `a988f15dad6735d1c0c61a65fe83eb8b33bedc74b24fba804e97826c8c163a9c`。字段使用元数据 token 定位，再通过运行时 `sizeof` 与地址差获取托管布局。外层记录的状态块偏移实际为 8；键盘实际大小为 25，不能按显式 ClassSize 24 写入。归一化鼠标坐标转换为主显示器像素后交给原服务。

## 生命周期、认证与边界

WebSocket 首条消息在五秒内提交 `session.authenticate`，使用现有管理令牌校验；认证前不创建宿主会话、不采集和注入。令牌不进入 URL、浏览器持久化或日志。所有 JSON 消息包含 `type`，音频二进制为协商后的 PCM16LE / 48000 Hz / 双声道。

主域最多十六个会话、每插件最多四个。音频后端只启动一次；复用缓冲在回调内复制，每会话保留十二帧，拥塞丢旧帧。每连接 JSON 上限 4096 字节，认证超时五秒、空闲超时十五秒、慢音频发送超时两秒。网页每五秒保活，音频播放队列过长时重设播放时间。PCM 净数据率 192000 字节/秒；没有声称已测出端到端延迟或长期负载上限。

输入采用单一控制租约，非拥有者不能释放他人的状态。网页失焦、隐藏、断线以及插件停用均释放输入。音频最后一个订阅结束时停止原捕获并请求原服务恢复默认音频设备；输入/音频均空闲后释放本 PID 的原服务连接。端点尚未启动时只重试明确未送达的 EndpointNotFound，不重试可能已经执行的 Connect。

首版插件媒体与原生完整媒体会话互斥。原生会话开始前撤销插件租约，再执行原流程；原生会话活动时插件拒绝开启媒体。插件路径不创建 DesktopStreamer、屏幕采集或视频编码器。原生旧客户端仍使用原四通道；完整 VR 客户端兼容性和切换实测尚待具备客户端时补测。

当前支持网页虚拟手柄，震动能力明确返回 false；不提供旧 remote-gamepad TCP 线协议、屏幕视频、截图、电源管理或 Linux 转发。旧维护服务仍保留供管理，不属于插件运行依赖。鼠标绝对位置覆盖主显示器，多显示器选择与震动回传列入可选后续。

## 部署与验证

媒体部署检查补丁清单中的 EXE、Host、SDK 摘要，并记录实际目标文件摘要。Windows 安装目录仍为 `C:\Program Files\Virtual Desktop Streamer`，原 EXE 和本次替换文件均保留备份；C 盘空间紧张，新增备份及测试临时文件放在 D 盘。管理端口 38890 和媒体端口 38960 对 LocalSubnet 开放 HTTP，管理和媒体操作分别认证。

已通过 Windows 实际程序的错误令牌拒绝、F13 按下/抬起、鼠标位置/按钮、全部 XInput 按钮/扳机/摇杆字段、断线松键和系统回环音频验证；音频实测 49920 字节、峰值 3599，格式 48000/2/16。真实 Framework AppDomain 验证代理、DTO、PCM、运行中卸载释放和 DLL 替换，额外覆盖媒体管理网页路由。

从 39 上的真实 Chromium 访问 101 管理路由，已验证跨端口认证、WebAudio PCM 调度、网页控制、失焦释放、无令牌持久化、断开和手机布局。音频验证期间由 Windows 测试产生低幅度短音；静音时没有音频帧不等于故障。精确执行结果见 task 与 changelog。

## 直接 GDI 与 DXGI 抓屏（不走宿主，2026-12-01）

2026-12-01 会话修复设计：插件持有可释放的采集服务，首次使用 DXGI 时初始化并跨请求保留复制会话、staging 纹理及最近有效 BGRA 像素/尺寸。请求时有缓存即零等待查询最新帧，静态桌面返回缓存；首次尚无帧最多等待 150ms，auto 可回退 GDI，显式 dxgi 保持真实错误。采用按需采集，不运行持续回读线程，避免闲置时占用 GPU/CPU。主显示器设备、坐标、方向、尺寸、刷新率变化或会话失效时先废弃缓存并重建，最多重试一次；查询显示状态失败同样不得返回旧缓存。仅鼠标变化帧作为有效事件接收并归还，不按尝试次数丢弃；有桌面缓存则沿用，无缓存则在150ms内等待桌面更新，每次最多处理8个事件。61实测新会话的首个仅鼠标事件曾带全黑纹理，故用桌面更新元数据判断是否复制，不以全黑像素作为拒绝条件；本次不新增独立硬件光标合成。插件停用与采集串行清理，旧请求不能在停用后重建会话。旧版“刷新后成功”仅证明等待新帧是可能原因之一，验收同时覆盖静态、鼠标与显示切换。API依据：[DXGI 帧更新元数据](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/ns-dxgi1_2-dxgi_outdupl_frame_info)、[Microsoft AcquireNextFrame](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/nf-dxgi1_2-idxgioutputduplication-acquirenextframe)。

在无完整视频组件（`video: false`）或需要独立快速抓屏时，`RemoteGamepad` 插件需要不依赖宿主 `NativeVideoBridge` / `Client.Core.exe` / `ffmpeg` 的直接桌面截图能力：

- **能力与协议**：
  - `session.ready` 新增 `snapshot`（Windows 上为 `true`）与 `captures`（`["dxgi", "gdi"]`）字段。
  - `RemoteRequest` 对 `desktop.snapshot` 新增可选字段 `capture`（`"auto"` | `"dxgi"` | `"gdi"`，兼容 `"bitblt"` 别名，默认 `"auto"`）和 `quality`（`1..100`，默认 `85`）。
  - `desktop.snapshot` 直接调用插件内置的 `DirectScreenCapture`，不再启动宿主视频/截图工作进程；也不因 `video: false` 或原生会话占用而失败。
- **采集实现（单 DLL 自包含，无外部依赖）**：
  - **DXGI (`dxgi`)**：通过纯 P/Invoke 与 COM vtable 调用 `d3d11.dll` / `dxgi.dll`（枚举当前主屏的适配器/输出 → `D3D11CreateDevice` → `IDXGIOutput1::DuplicateOutput` → `AcquireNextFrame` → 复用 CPU Staging Texture），将桌面 BGRA 像素通过 `gdiplus.dll`（`GdipCreateBitmapFromScan0` + `GdipSaveImageToStream`）编码为 JPEG；跨请求复用会话与缓存，有限处理更新事件并在停用时释放资源。
  - 读取复制会话 `Rotation`，编码前按桌面方向旋转像素，90°/270° 交换输出宽高；未知方向报错，`auto` 可回退 GDI。已有有效缓存时静态桌面立即复用；新建会话尚无有效桌面更新时才保持有限等待/真实失败。
  - **GDI (`gdi` / `bitblt`)**：使用 `user32.dll` / `gdi32.dll` `BitBlt` 抓取主显示器交互桌面，通过 `gdiplus.dll`（`GdipCreateBitmapFromHBITMAP` + `GdipSaveImageToStream`）在内存中直接编码为 JPEG，不落临时文件。
  - **统一调度与回退**：通过表驱动映射调度 `dxgi` 与 `gdi`；`auto` 模式下优先尝试 `dxgi`，不可用或采集失败时自动回退到 `gdi`；显式指定 `dxgi` 或 `gdi` 时失败直接返回 `operation.error`。
- **响应与边界**：
  - 继续沿用协议 v2 响应流程：`desktop.pending` → 二进制帧（首字节 `3` + 完整 JPEG）→ `desktop.ready`（`data` 附带 `{"capture":"...","width":...,"height":...}`）。
  - 使用单并发信号量防止同时堆积抓屏占用过多显存/内存。Linux 测试仅验证协议契约、参数校验、映射/回退逻辑及平台拒绝边界；实际 Windows 交互桌面 GDI/DXGI 像素采集需部署到目标 Windows 机验证。

2026-12-01 已完成：249 项工作区自测通过，net471/net10.0 构建通过；61 实机 10 次静态截图全部复用同一会话和缓存（本地采集/JPEG 8.6–13.2ms），8 次仅鼠标事件返回原桌面缓存，颜色变化正常替换像素；方向切换、1280×800→160×256 分辨率切换及恢复均产生新会话，方向/分辨率阶段 DXGI 与 GDI 对照逐像素一致。最终恢复1280×800并恢复前台游戏窗口和鼠标；实际WS连续15次截图正确返回来源/尺寸，动态稳定阶段约44.7–69.4ms（含JPEG及LAN，不是GPU耗时）。多物理显示器主屏切换未实测，由模拟状态机覆盖。

## 2026-12-02 直接媒体调度和客户端传输

WPF 和网页区分编码来源与传输选择；auto/webrtc/fmp4 为各客户端本地偏好，不写宿主共享配置。网页按真实 RTC/MSE 能力选择并显示实际路径。DirectVideoBridge 同步采集与音频等待使用独立长驻线程，输出仍异步；video.stats 增加捕获间隔、读帧和发送最大耗时。Fmp4Muxer 使用输入片段视图及一次最终负载复制，tfdt 自零连续推进，时长保留发送帧之间的源时间差。周期卡顿根因及锁修复见 plugin-host 设计。
