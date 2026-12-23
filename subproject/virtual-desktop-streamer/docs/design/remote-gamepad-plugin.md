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

## 安装脚本 `AascDataRoot` 参数与分发目录直接运行（2026-12-01）

为适配不同 Windows 机器的数据盘路径与脱离源码目录的统一分发部署：

- **统一参数 `-AascDataRoot`**：`install-dashboard-windows.ps1`、`install-unified-windows.ps1`、`install-browser-media-windows.ps1`、`install-client-web-windows.ps1` 均新增可选参数 `-AascDataRoot`（在后三者中默认 `D:\AASC-Data`）。未显式传入 `-RuntimeRoot` 或 `-BackupRoot` 时，分别自动推导为 `$AascDataRoot\Tools\StreamerPlugins`、`$AascDataRoot\Tools\BrowserMedia` 和 `$AascDataRoot\Tools\StreamerBackups`；显式传入对应参数时仍以显式值为准。
- **双布局来源探测与分发侧备份**：安装脚本在仓库 `scripts/` 运行时优先读取 `src\`/`plugins\` 的 `bin\Release\net471\` 构建产物；直接放置在分发目录（如 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/` 根目录）时，自动识别同目录下的 `Aasc.Streamer.Plugin.Host.dll`、`Aasc.Streamer.Plugin.Sdk.dll`、`VirtualDesktop.Streamer.exe`、`patch-manifest.json` 及 `AASC\VirtualDesktopStreamer\plugins\*.dll`。在分发目录运行且未显式传 `-BackupRoot` 时，所有安装/升级脚本的备份默认放在分发目录 `$PSScriptRoot\backup` 下，不在目标机安装目录或 `AASC-Data` 生成备份目录。`install-unified-windows.ps1` 新增可选 `-InstallDirectory`、`-FfmpegPath` 与 `-BackupRoot` 并透传至基础安装脚本，减少对固定盘符路径的写死。

## 统一入口、二进制替换与 Data 安装分离（2026-12-01）

为满足分发根目录直接运行时的三种常见场景，新增三个互补的 PowerShell 脚本：

- **`install-data-windows.ps1`（安装 Data）**：从分发种子目录 `AASC\` 初始化/修复目标机的 `-AascDataRoot`（默认 `D:\AASC-Data`，包含 `VDClient`、`VirtualDesktopStreamer` 与 `Tools`，跳过 `Tools\StreamerBackups` 与旧 `logs`）。已有 `host.json` / `admin-token.txt` 默认保留（可由 `-OverwriteConfig` 显式覆盖），并按 `-AascDataRoot` 与 `-InstallDirectory` 自动重写 `data\remote-gamepad\remote-gamepad.json` 中的 `corePath`、`browserMediaPath`、`featuresPath`、`assembliesDirectory` 与 `ffmpegPath`；持久化用户级 `VD_PLUGIN_HOME` 并广播 `WM_SETTINGCHANGE`，配置 `icacls` 权限与 `LocalSubnet` 入站 TCP/UDP 防火墙规则。
- **`install-binaries-windows.ps1`（替换 SDK 与 DLL）**：仅停服备份并替换安装目录的 `Aasc.Streamer.Plugin.Host.dll`、`Aasc.Streamer.Plugin.Sdk.dll`、插件目录的 `plugin-dashboard.dll`、`remote-gamepad.dll`（传 `-IncludeExe` 时校验 `patch-manifest.json` 并替换 `VirtualDesktop.Streamer.exe`），不改动目标机 `host.json`、`admin-token.txt`、`enabled.json`、`remote-gamepad.json` 或 `Tools`；替换后校验 SHA-256 并重启验证插件健康状态，失败回滚。
- **`install-windows.ps1`（统一入口）**：支持 `-Mode all|data|binaries`（默认 `all`）。`all` 模式依次执行 `install-data-windows.ps1` 与 `install-binaries-windows.ps1 -IncludeExe`（可通过 `-IncludeExe:$false` 关闭），并输出汇总 JSON 报告；备份统一落在分发目录 `$PSScriptRoot\backup`（未显式传 `-BackupRoot` 时）。

## 2026-12-02 直接媒体调度和客户端传输

WPF 和网页区分编码来源与传输选择；auto/webrtc/fmp4 为各客户端本地偏好，不写宿主共享配置。网页按真实 RTC/MSE 能力选择并显示实际路径。DirectVideoBridge 同步采集与音频等待使用独立长驻线程，输出仍异步；video.stats 增加捕获间隔、读帧和发送最大耗时。Fmp4Muxer 使用输入片段视图及一次最终负载复制，tfdt 自零连续推进，时长保留发送帧之间的源时间差。周期卡顿根因及锁修复见 plugin-host 设计。

### 脚本点击时序修复

61 实机观察到首次输入初始化期间，已排队的鼠标移动、按下和释放可能集中到达后端；原厂输入使用共享状态，游戏可能看不到短暂的按下状态。插件在输入投递链路保护移动和按键状态的时序，保持长按、拖动、断线释放和控制租约语义；无视频和直接视频使用宿主同步投递时间。原协议视频通过独立进程转发输入，Client.Core 在自身投递处再次保护时序，不能仅以写入进程管道作为游戏已接收的证明。61 已热更新插件；配套工作进程尚未更新，原协议视频实机验证待完成。
## UAC 安全桌面截图

GDI 和 DXGI 均应在当前交互会话的输入桌面采集，安全桌面应由具备权限的受控辅助程序处理。沿用现有认证和截图协议；桌面切换须丢弃旧画面和复制会话，访问失败返回明确错误。辅助组件本地接口需限制授权用户，部署文件仅管理员可修改。普通桌面保持现有路径，不能改变 UAC 策略。

现状：输入桌面身份校验和 DXGI 缓存失效保护已实现。安装受限 LocalSystem 服务后，切换至安全桌面时由活动控制台会话内的一次性工作进程绑定输入桌面并执行指定采集方式；普通桌面继续直接采集。61 实测标准权限用户经插件 WebSocket 用 GDI 和 DXGI 均取得 UAC 确认框，并验证普通桌面采集与切换恢复。

安全边界：安装时指定的本机账户在活动控制台会话中的进程可以直接调用截图管道，包括获取 UAC 安全桌面画面；远端仍须通过插件现有认证。服务仅支持本地固定格式截图请求，限制模式、质量、数据长度与执行时间，不提供命令执行或输入注入。原协议可操作 UAC。61 实测原协议完整连接占用宿主时插件输入返回 host_unavailable；服务日志记录 `NativeMediaBackend.CheckAvailable` 拒绝原生完整连接使用期间的输入。原协议会话空闲时普通桌面的插件输入被接受；上述旧版独占保护不能仅通过取消检查解决，现已增加输入帧合并路径。

## 原协议与插件输入共存（进行中）

原厂 `StreamerManager` 的输入循环在原协议数据到达后将输入状态写入原厂共享记录；已在版本固定的两个写入点追加受保护回调，合并原协议状态与插件独立状态，继续由原厂输入服务执行。插件不重新连接或释放原厂服务；需分别处理键盘、鼠标、手柄状态与拥有者断开，避免影响原协议按住的键。以原厂帧驱动发布并限制等待时间，不到达或会话切换则明确失败；滚轮、相对位移和连接切换须单独验证。仅在全量补丁审计与实机并存测试通过后视为完成。

当前状态：宿主和补丁已构建，原程序完整性审计及 357 项 HostTests 通过；61 已备份并部署；原协议连接中，系统实际检测到插件 F24 按键，插件点击 UAC 的“否”后弹窗关闭，原协议仍保持连接。原协议按键保持、滚轮、相对鼠标和连接切换长测仍待验证。

## 分项操作授权

现有本地令牌、回环和原厂帐号作为兼容连接入口。新建的 remote-access.json 仅由宿主管理员维护，采用散列的独立随机令牌、有时限的命名配置和明确权限。无策略文件时保留原有入口。启用策略后默认关闭旧回环与账号入口，只有明确配置 allowLegacy 才保留。管理令牌可单独使用，目录可见权不能变成插件授权。新令牌前缀禁止回退到回环或账号。端点沿用原会话，远程客户端不可写权限表，也不能使用被委派的令牌更换管理员令牌或启动原协议隧道。

按媒体、输入、剪贴板、监控、显示、配置、电源区分。原协议的五条通道作为一项，要求回环和独立管理员令牌，且网关只允许白名单信令。插件连接按本次会话的有效范围下发能力，越权消息只返回统一拒绝。范围变更、撤销、过期、策略损坏或不能读取时终止受影响的活动授权并释放输入。宿主操作失败日志只含错误类型，不写请求、异常正文、用户数据和令牌。普通插件的现有局域网 WS 不提供传输加密，只用于受控网络。

### S07、I14 平板多点输入

在已授权的 v2 插件桌面画面中显式选择，仅对本次播放生效。默认关闭，不能与按键映射、仅观看、画笔、沉浸鼠标同时生效。未获授权、旧宿主、非桌面画面或非活动窗口不投递，不能退化成其他鼠标操作。用真实画面区域换算归一化坐标，黑边不开始触摸，触点移动到边缘裁剪。系统失焦、离开前台、切换控制模式、换源、断线和按键释放均取消全部触点。键盘、原协议和原有单点绝对指针配置保持原语义。

宿主必须同时具备显式委派的 `media`、`input`、`input.touch`，当前会话拥有控制权且使用活动的桌面采集。仅 Windows 当前交互会话的普通桌面和单显示器提供此能力，不能在锁屏、安全桌面、系统服务或原厂会话中启用。与宿主现有输入使用同一会话占用及撤销流程。每个触摸帧为完整触点集合，最多 10 点。坐标随物理显示器大小换算。依据 [Microsoft 的触点帧要求](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-injecttouchinput)生成按下、更新、抬起与取消，抬起使用上一帧位置。自动测试的目标仅限替身和合成画面，真实 Windows 操作需另有获准空闲测试桌面。
