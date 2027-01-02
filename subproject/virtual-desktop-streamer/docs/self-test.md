# 自测

## 2027-01-01 · 慢速 ADB 与多屏切换复核

双屏同时退出时，若等到最后才逐个撤销转发，慢速 `adb forward --list` 会使查看端等不到关闭确认。现按 [scrcpy 4.1 的连接顺序](https://github.com/Genymobile/scrcpy/blob/v4.1/app/src/server.c#L641-L685)，在每个目标需要的连接全部建立、设备头读取成功后，核验设备、端口及本轮 socket，立即移除相应的监听。既有数据连接保留，异常启动或提前撤销失败由最终释放补偿。关闭确认仍要求输入、进程、端口与本轮文件清理完成，未放宽 8 秒时限。

在客户端运行 `npm run test:native-desktop -- --stress`。`phone-slow-release` 对每个映射的前两次归属查询各等待 1.9 秒后报错。修改前复现关闭超时并残留一个尚未释放的映射。修复后确认两路监听都在出图时移除，主屏和预览仍可解码，完整测试连续切换 20 次，用到 40 个不同编码器实例，均完成退出。Linux x64 打包后的 `LinuxUnifiedHost --native` 与包内 `browser/BrowserMedia.dll` 再次通过本地管理和慢响应测试。

<a id="native-targets"></a>
## 2027-01-01 · VNC、RDP 与手机原流网关

共享的显示器解析、输入路由和媒体流还由 `virtual-desktop-client` 的 `npm run test:phone-lan` 在两个隔离私网地址间验证。Note 8 本机网关在机主现场确认调试授权后，通过 DeX 专用色块、点击和 A 键回执。Linux 网关另测双路和系统鼠标校准。测试条件、未覆盖的硬件及实机清理见[验收记录](../../virtual-desktop-client/docs/self-test.md#native-desktop-20270101)。
从 `virtual-desktop-client` 目录运行 `npm run test:native-desktop -- --stress`。可设置 `VD_TEST_FREERDP_SOURCE` 指向构建 RDP 使用的 FreeRDP 3.35.1 源目录，以启用带 NLA 的临时测试服务器。该命令只使用回环网关、独立的 Xvnc、测试账号及合成手机。实机验收须另获机主同意。

| 路径 | 本轮核验 |
|---|---|
| 目标与身份 | 未授权指纹、越权目标、错误证书和撤权均关闭相应通道。无 DISPLAY 的本地命令可登记、查指纹、检查显示元数据、只停止指定会话或移除目标。 |
| VNC | VncAuth 回环、TLSVnc、X509Vnc 都通过临时网关取得实际帧，鼠标、按键、UTF-8 文本两个方向一致。对未知证书和错误主机名有负例。 |
| RDP | FreeRDP Sample 的登录、实际画面与输入通过，验证拒绝错误指纹、未知证书和要求 NLA 时对端只提供 TLS。未使用企业域账号。 |
| 手机 | 合成设备检查 SDK、UHID、DeX 定位和键盘、旋转、失焦、物理路由变化、预览终止及 20 次交替切换，40 个独立上游实例。 |
| 真实设备 | Android 9 的 Note 8 以 scrcpy-server 4.1 同时解码主画面 1280×720 和预览 1024×498，计 127 帧和 11 帧，媒体合计 1,407,122 字节。专用页验证定位点击、校准后相对鼠标和两种组合的 DeX 键盘回执。没有保存个人画面。 |

另运行 `npm run test:native-relay`。使用临时证书、一次性本地目录、隔离 Linux 网络命名空间与虚拟路由，核验局域网加目录授权、反向信令、双 NAT 直达、TURN/UDP 和 TURN/TCP。TCP 用本轮专属 coturn，在 `AASC_TURNSERVER` 指定。每条路径各核对 65,539 字节回显。公网运营商线路、实体 Windows 服务器和 Android 11 以上系统音频未在本轮实测。

<a id="remote-taskbar"></a>
## 2026-12-30 · Windows 远程任务栏自动隐藏

[设计](design/window-fusion.md) · [伪代码](spec/window-fusion.md) · [WPF 实测](../../virtual-desktop-client/docs/self-test.md#remote-taskbar) · [任务](task/20261230_1803_融合模式远程任务栏.md)

### 复测步骤

1. 在 arch0 执行 `npm test -- "<原厂 EXE 只读路径>"`。编译 RemoteGamepad 的 net471、net10.0 及现网 SDK 兼容版本，运行 `npm run test:installer` 和 `npm run package:installer`。在独立 Windows 目录补做安装、取消与回滚测试，避免修改生产安装目录。
2. 在空闲交互桌面先读取主任务栏身份、自动隐藏标志与工作区。用两个经认证的协议 2 连接分别发起 `window.list`，普通清单不能改动系统。显式启用后反复轮询，只在最后一条使用连接结束后恢复。另测主动退出、异常掉线、原来已开启、人工关闭和仅停止清单。用协议 1 复核不公布新能力。
3. 在同一桌面最大化纯色测试窗口，记录任务栏位置、原任务栏区域像素和命中窗口，检查 `visible`、`enabled` 与屏幕实际显示。若提醒导致任务栏保持展开，手动打开再收起开始菜单。移到边缘呼出，退出后确认任务栏和工作区复原。不要关闭用户通知或强行隐藏外壳。
4. 先隔离联测，再检查现网无会话、桌面空闲、旧插件和配置哈希一致。备份后通过现有插件管理接口停用、上传和启用。复核原版程序、配置、媒体程序和协议组件未变，三插件运行，原协议网关和中继恢复后重复上述测试。

### 实机记录

- 本次源码范围内 HostTests 1,116 项通过，使用真实原厂输入，核对原文件未改和重复补丁输出一致。媒体与带宽 48 项、安装器核心 40 项通过。Linux 安装器脚本 4 项通过，平台限定项 1 项跳过，另在 61 执行 Windows 隔离安装测试 111 项通过。
- 61 生产进程 6792 热更新后，第一次请求 313 ms 确认。两条连接中第一条退出返回 `shared`，最后一条异常断开 318 ms 后恢复。重连再释放耗时 236 ms。原本开启的设置得到保留，人工关闭后两端均返回 `changed`。连接仍打开但停发清单，约 10.15 秒恢复，随后收到 `expired`。
- 61 桌面 1280×800。Windows 接受自动隐藏时工作区由 752 行扩到 800 行，有闪烁提醒时任务栏仍在 y=752。打开再收起远程开始菜单后任务栏移至 y=798，原区域的 11 个采样点都命中最大化测试窗口的颜色。指针到达底边可呼出任务栏，退出后工作区回到 1280×752，原任务栏句柄与标志不变。
- 生产宿主运行正式版 WPF 的 `--native-test`，三个档位均以 Office+BGR32 播放 1280×800 画面。省流、均衡、高清三个样本分别收到 18、16、5 帧，音频分别为 1,549,440、1,891,200、1,568,640 字节，报告丢帧均为 0。办公流按变化更新，这些计数不代表持续运动帧率。

- 重新生成的安装器逐项还原 637 个文件，安装器核心成品检查 61 项通过，协议音频事件、画质设置和依赖缺失反例通过。生产只替换 D 盘的 `plugins/remote-gamepad.dll`，SHA-256 为 `8a09355089bbdd00cf4a95ebbb55780ee68745af6c419aa867f88f507f997e4f`。
- 发布目录 `AASC/Tools/StreamerBackups/taskbar-20261230-a55a6275e7a2` 中 7 个文件经清单验证。办公包 412 个文件、插件包 5 个文件、宿主包 417 个文件均在写入后重新打开验证。Android、Linux、BrowserMedia 保留既有发行内容。

在 arch0 的 `virtual-desktop-streamer-rebuild` 下执行 `npm run test:unified` 通过 37 项，`npm run test:linux:fusion` 在隔离 X11 显示器上通过 20 项。另在临时测试副本增加 3 项兼容检查，合计 23 项通过。验证 X11 启用融合时没有通告 `taskbarAutoHide`，收到带该字段的清单请求仍返回正常窗口列表且没有 `taskbarStatus`，最后可以正常释放。未替换 Linux 发行包。

<a id="foreground-restore"></a>
## 2026-12-30 · 61 后台宿主切换普通窗口

### 复现与回归方法

1. 确认交互桌面空闲。将待选窗口、当前前台和宿主放在三个独立进程中，只对本轮创建并核实进程身份的窗口测试，检测到用户操作时中止。
2. 按插件协议 2 获取清单并激活另一个应用，不能仅看最大化或成功回执。核对真实前台句柄、最小化与最大化状态。旧插件在普通和已最大化两种状态分别等待 414、433 毫秒后返回 `window_focus`，A 已最大化但前台仍为 B。同一窗口最小化再选择仅 7 毫秒即成功。
3. 更新候选使用独立目录，先验证 `net471` 的两个窗口交替切换 10 次，实际前台和最大化 10/10，耗时 74–139 毫秒。固定窗口没有被强制最小化，撤权返回 `access_denied`，慢响应恢复用时 594 毫秒，模态场景命中真实对话框。挂起到超时返回 `restore_timeout`，该次端到端计时 1,319 毫秒，包含调度及探测开销。
4. 初版在请求受阻时停止等待，但已排队的还原仍会生效。最终版本先限时探测响应。切换中另一个测试弹窗获得前台，123 毫秒时返回 `interrupted`，840 毫秒后目标仍最小化且弹窗仍在前台。用新版 WPF 再次明确选择时，慢窗口可以正常恢复。
5. 61 运行独立 .NET 10 预检宿主，配合签名 WPF 分别测试局域网办公和同机 IPv6 QUIC。三档共 24 次真实前台、最大化和解码画面匹配。[客户端结果](../../virtual-desktop-client/docs/self-test.md#focus-and-notices)

### 构建与兼容性

- 在 arch0 运行 `npm test -- "<原版 Streamer 源文件路径>"`，HostTests 1,089 项通过。覆盖拒绝时序、前台已变、输入更新与计时回绕、未知原因不外发、撤权及旧平台不带详情的回执。运行 `npm run test:browser-media` 通过 48 项，`npm run test:office` 通过。
- 分别用匹配的旧 SDK 构建 `net471`、`net10.0` 插件。在重建工程运行 `npm run build:windows` 交叉编译 0 错误，仍有旧依赖与 Windows 平台分析警告。发布构建排除了工作区中已有的编码器改动。
- `npm run test:installer` 本地核心检查 40 项通过，Node 四项通过，缺少 pwsh 的安装流程移到 61 的临时测试树执行 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File tests/installer/install-tests.ps1`，111 项通过。使用测试夹具验证安装、重装、启动和回滚，未在生产机执行完整安装器。运行 `npm run package:installer` 及包内资源检查 61 项和原协议依赖校验通过。
- `VirtualDesktop.Streamer.AASC.Setup.exe` 为 134,033,408 字节，SHA-256 为 `2944870307f1ba7b467cc6c491a0a5461a23f3580e60e2af8e9f23cd83a05c8a`。对办公包、独立插件包与宿主包分别逐项校验 412、5、417 个条目。SDK、浏览器媒体组件及三档办公协议保持兼容。

### 生产热更新与回滚

- 只在 61 的宿主空闲时通过管理端热更新 `D:\AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll`。原插件、配置和校验记录保存在受限目录 `D:\AASC\Tools\StreamerBackups\focus-20261230-1338-3cvq`。需要回滚时先确认无会话，核对安装记录后仅停用并换回备份插件，启用后复核网关和功能。保持用户的最新配置。
- 旧插件摘要 `1a3c38ec5d27ce0ce01fff63141aab1eda20b3ab3d425a80aad993fea24e86c0`，新插件摘要 `f21f6ff46448a63bd1decd3cba06f59df7672c2d4eb6d78cf8f7f4248bce525f`。宿主 PID 6792 未变，原安装目录内 EXE 和 SDK、现有插件配置与媒体组件均保持原摘要。三个插件运行，窗口、画质、音频、输入、网关和目录连接均通过。
- 对热更新后的生产插件分别运行控制会话和办公会话。每轮先双向切换十次，再从最小化恢复一次。两轮共 22/22 命中前台且已最大化。普通和已最大化窗口确认耗时 123–174 毫秒，最小化后为 32–33 毫秒。办公流确认帧序号从 1 增长到 21，释放清单成功。
- 空闲时观察 UDP 38850 以及管理和插件端口。不能以空闲时没有四路 TCP 常驻监听判定故障。使用 `--direct-test` 后，从客户端和宿主同时核实 38810、38820、38830、38840 处于已建立状态。退出后两端临时程序和测试身份已清理，生产进程、插件与回滚数据再核验通过。
- 发布后核对公网 11 个更新路径和本地 12 个更新路径，本地另有一份插件别名。备份目录、局域网和公网的 Windows 安装器、办公包和宿主 ZIP 完整摘要一致。Android、Linux 和已有 BrowserMedia 组件未换版。

<a id="devices-yuv"></a>
## 2026-12-30 · 本地地址提示与三档办公编码

### 构建与兼容

- 本工程运行 `npm run build:media`、`npm test -- "<原版 Streamer 源文件路径>"`、`npm run test:office`、`npm run test:browser-media` 和 `npm run package:installer`。发布基线隔离了工作区原有的编码器改动，HostTests 1,082 项通过。包含工作区现有改动的独立复跑 1,087 项通过。Go 传输模块、48 项媒体与带宽、61 项安装器资源与协议依赖检查通过。
- 在 virtual-desktop-streamer-rebuild 设置 `EnableWindowsTargeting=true` 运行 `npm run build:windows`，0 错误。原协议核心 6/6、隔离统一宿主 60/60 通过，覆盖未修改客户端程序集的发现和四通道。
- 授权检查覆盖多网卡、回环、端口、过期、协助和无媒体权限等情况。只有通过目录授权的 v2 媒体会话可收到确定的私网地址。61 的 WPF 连接 arch0 隔离 X11，断开后重读记录验证提示尚未确认。普通 LAN 插件连接未收到该提示。
- 编解码覆盖奇数边界、稀疏块、对齐滚动复制、预览补清、混用格式、损坏数据和可逆色差与第四字节往返。256×128 高熵样本在压力下为 2,955、3,904、139,356 字节，无损档未生成预览。这是合成数据测试，现场数据单列。

### 61 交互桌面

Windows 客户端的 WindowFusionSmoke 先连接 61 本机隔离插件，再用同机 IPv6 UDP 和 QUIC 走公网办公流程。分别通过 43 和 47 项，包含真实鼠标移动、点击和滚轮。QUIC 三档均收到解码后的声音。表格测试固定 1280×800，初次补清后观察静止 1.4 秒，以 145 毫秒间隔滚动 16 行，随后再等 1.55 秒。按画面有效负载计数，排除首屏、声音和网络包头。

| 连接 | 实收采样 | 首屏毫秒 | 静止字节 | 滚动字节 | 停止后字节 | 滚动及停止后总字节 |
|---|---|---:|---:|---:|---:|---:|
| 本地插件 | 4:2:0 | 216 | 0 | 282,978 | 55,934 | 338,912 |
| 本地插件 | 4:2:2 | 262 | 0 | 510,727 | 0 | 510,727 |
| 本地插件 | 4:4:4 | 187 | 0 | 862,650 | 0 | 862,650 |
| QUIC | 4:2:0 | 198 | 0 | 292,055 | 40,395 | 332,450 |
| QUIC | 4:2:2 | 279 | 0 | 488,687 | 41,051 | 529,738 |
| QUIC | 4:4:4 | 122 | 0 | 862,650 | 0 | 862,650 |

同一组 QUIC 操作中，4:2:0 比 4:4:4 少约 61.5% 的画面字节。档位会同时影响采样、更新频率和预览精度。该结果只适用于这次表格内容和操作，无法据此推断固定码率或蜂窝网络的连接速度。完整的客户端与手机步骤见[双端验收](../../virtual-desktop-client/docs/self-test.md#devices-yuv)。

### 双 NAT 与拒绝路径

在 arch0 运行 `npm run test:office:nat -- <模式>`。每次新建隔离网络命名空间、临时证书、登记与最小测试插件端，检查双向包计数。直达与允许中转的场景使用真实 QUIC。仅为中转实验从独立目录加载 coturn，不在主机启动常驻服务。

| 模式 | 实际线路 | 结果 |
|---|---|---|
| direct | IPv4 UDP 打洞 | 建连 954 毫秒，首帧 5 毫秒，RTT 4.6 毫秒 |
| blocked | 仅直达且拦截 UDP | 更换本地端口重试后停止，两端各拦截 32 包，未申请中转 |
| udp | 允许 TURN UDP | 建连 13,633 毫秒，收到画面和音频，撤权后 164 毫秒断开 |
| tcp | 直达与 UDP 中转均不可达，允许 TURN TCP | 建连 23,247 毫秒，收到画面和音频，撤权后 68 毫秒断开 |

### 生产切换与回滚

在 61 确认无活跃媒体会话并保存回滚数据，只热更新 `D:\AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll`。进程 6792 保持运行。生产程序、配置、其余插件哈希保持不变，网关继续仅监听回环。旧 WPF 三档兼容，升级后的 WPF 在 1280×800 各播放 4 秒。

| 请求 | 实收 | 色度块 | 预览块 | 解码 PCM 字节 | 丢帧 |
|---|---|---:|---:|---:|---:|
| 未指定 | 4:2:0 | 320 | 111 | 491,520 | 0 |
| 均衡 | 4:2:2 | 301 | 31 | 508,800 | 0 |
| 无损 | 4:4:4 | 160 | 0 | 495,360 | 0 |

回滚副本保存在 `D:\AASC\Tools\StreamerBackups\devices-20261230-1057`。清理隔离程序、临时账号和安装缓存后复查网关、目录、窗口切换与办公能力。更新了 Windows 插件、安装器、办公套件和两端更新清单。Linux 分发包沿用前版，arch0 联验只在临时目录加载新版插件。

<a id="fusion-focus"></a>
## 2026-12-30 · Windows 办公窗口连续切换

[设计](design/window-fusion.md) · [伪代码](spec/window-fusion.md) · [任务](task/20261229_2026_办公融合连续切换.md) · [WPF 任务栏及升级验证](../../virtual-desktop-client/docs/self-test.md#fusion-focus)

### 可重复检查

1. 在宿主子工程执行 `npm test -- "$ORIGINAL_STREAMER_EXE"`，用已审计的原版 EXE 在独立副本上做完整检查。按发布基线排除工作区中已有的编码器桥接改动后通过 1,010 项，保留全部工作区代码复跑通过 1,014 项。新增的五项不依赖 Win32 调用，分别验证最小化期间等待、恢复后请求、在途确认、弹窗和用户切离。
2. `npm run test:office` 通过 4 项，`npm run test:browser-media` 通过 48 项。`npm run test:installer` 通过 .NET 40 项、Node 4 项。arch0 没有 pwsh，跳过的部署流程已在 61 通过 Windows PowerShell 运行，临时安装树验证 111 项。在统一宿主子工程用 `EnableWindowsTargeting=true npm run build:windows` 交叉编译，0 个错误。打包插件和 Windows 安装器，未将测试凭据和二进制写入版本库。
3. 用两个隔离的交互桌面，按链接中的步骤给窗口端设置 `VD_FUSION_SLOW_RESTORE=1`，客户端设置 `VD_FUSION_BURST_TEST=1`。旧版遇到繁忙 540 毫秒的最小化窗口，582 毫秒后返回 `window_focus`。新版确认实际还原后继续处理最后一次点击。原生 Windows 窗口端通过 10 项，隔离 Wine 客户端通过 91 项。验证过期标识、弹窗、固定尺寸窗口和授权拒绝。
4. 61 隔离预检的局域网办公 40 项、QUIC 办公 44 项均通过。对生产宿主只操作本次创建的临时窗口，检查同一办公会话中的 Win32 前台、最大化和下一帧。

| 生产宿主操作 | Win32 前台 | 最大化 | 确认耗时 | 下一帧编号 |
|---|---|---|---:|---:|
| 从最小化恢复编辑窗口 | 符合 | 是 | 73 毫秒 | 3 |
| 切换到固定尺寸窗口 | 符合 | 否 | 50 毫秒 | 4 |
| 切回编辑窗口 | 符合 | 是 | 34 毫秒 | 6 |

### 热更新和备份

61 空闲时在 `D:\AASC\Tools\StreamerBackups\fusion-focus-20261229-2031` 保存原插件、配置和安装记录。通过已有管理接口热替换 `D:\AASC\VirtualDesktopStreamer\plugins\remote-gamepad.dll`，SHA-256 为 `cdff17c935eca36e31f8e47fa388da402e0cb23e2bbc9ede1d4246b90c84122b`。原进程 6792 保持运行。复核 EXE、SDK、网关程序和配置摘要，三插件运行正常，38890、38960 和 38961 监听正常。连接验证返回办公、窗口、音频、输入、网关和中继全部可用。

公布 Windows 插件、办公包、宿主包和安装器，核对局域网备份的六份产物及 SHA256SUMS.txt。升级前后的 WPF 均能使用三个办公档位。正式更新后的三档播放数据、任务栏点击和冷启动观察见客户端记录。测试结束已清理临时桌面、设备证书、测试客户端和隔离账号，保留生产回滚备份。

<a id="office-x11-fusion"></a>
## 2026-12-29 · Windows 及 Linux X11 办公融合

[插件接口](design/window-fusion.md) · [伪代码](spec/window-fusion.md) · [WPF 现场检查](../../virtual-desktop-client/docs/self-test.md#office-x11-fusion)

- arch0 配置原版输入与构建资源，执行 `npm test -- "<原版 EXE 路径>"`，1005 项通过，含重复补丁、元数据、会话权限、窗口生命周期和超时后图标补齐。执行 `npm run test:office` 和 `npm run test:browser-media`，Go 传输和 48 项媒体检查通过。分别用旧 SDK 构建两个兼容插件，并交叉构建统一宿主的 .NET 10 插件。
- `npm run test:installer` 的核心 40 项及 Node 4 项通过，缺少 PowerShell 的 1 项在 61 用真实 Windows PowerShell 跑 4 类流程，111 项通过。测试使用临时安装树和替代的系统边界。执行 `npm run package:installer`，安装器校验 61 项、637 个文件和协议依赖测试通过。没有在生产电脑执行一体安装包。
- 独立 Windows 预检实例验证三插件和网关。WPF 局域网办公通过 40 项，临时设备授权的公网入口使用同机 IPv6 QUIC，通过 44 项。两条连接均检查三档真实移动、点击、滚轮、阻塞确认、整图刷新和激活测试窗口后的实际像素。表中静置为 1.4 秒内新增的画面字节，不包含协议心跳或声音。

| 同机 QUIC 档位 | 首屏 ms | 静置 B | 表格滚动 B | 停止后补清 B | 解码音频 B |
|---|---:|---:|---:|---:|---:|
| 均衡办公 | 568 | 0 | 330677 | 6293 | 1497600 |
| 极致省流 | 185 | 0 | 239533 | 35525 | 1470720 |
| 无损高清 | 154 | 0 | 335856 | 0 | 1463040 |

- 61 的生产 net471 宿主在空闲时备份插件与配置，再经本机管理接口停用、上传和启用。进程 6792 保持不变，三插件运行，核对配置、EXE、SDK、BrowserMedia 和 OfficeTransport 摘要。两代正式 WPF 包均能以三个档位接收画面。额外在均衡办公流里只激活新建的最小化测试窗口，50 ms 收到切换回执，Win32 回读前台和最大化均成功，随后收到第二帧和 `window.released`。未在 61 切换安全桌面或强制锁屏。
- Linux X11 授权拒绝、屏保、切换与公网跨网打洞见 [统一宿主记录](../../virtual-desktop-streamer-rebuild/docs/self-test.md#fusion-20261229)。公网身份和设备权限保持不变。

<a id="office-compression"></a>
## 2026-12-29 · Windows 宿主减流量与手机接入

[设计](design/office-compression.md) · [部署](usage.md#public-office) · [手机与 WPF 更新实测](../../virtual-desktop-client/docs/self-test.md#mobile-office)

### 编译、格式与流量

在宿主子工程执行下方[公网办公复测命令](#public-office)。另执行 `npm test -- "$ORIGINAL_STREAMER_EXE"`、`npm run package:browser-media`、`npm run package:installer` 与 `npm run test:installer`。匹配已安装 SDK 的 net471 和旧 net10.0 插件与现行 net10.0 插件分别构建，禁止混用。用校验过的原始 EXE 做测试输入，产物独立输出。HostTests 1002 项、BrowserMedia 48 项、Go 4 项、go vet、go test -race 及安装器校验通过。Linux 未安装 pwsh，另在 61 临时目录执行 install-tests.ps1 的 111 项部署流程检查。该脚本使用隔离替身，生产机走热更新。

|1280×800 测量场景|之前的画面字节|本次画面字节|减少|
|---|---:|---:|---:|
|10 次相同帧滚动，精确像素一致|1,929,010|74,769|96.1%|
|WPF 均衡办公，滚动 16 行|2,544,400|349,398|86.3%|
|WPF 极致省流，滚动 16 行|1,913,698|220,307|88.5%|
|WPF 无损高清，滚动 16 行|2,568,842|335,856|86.9%|
|手机均衡档，渐变、移动形状及恢复|1,830,151|974,712|46.7%|

第一项通过 OfficeCompressionChecks 对照旧格式，440 次复制和 330 个精确调色板块，保持相同采样序列。另测非法载荷、错序、交叠复制、重置、补清、预览隔离和旧客户端。

中间三项使用同一套 Windows 测试表格。之前是[上一版本的实机记录](#public-office)，滚动数据不计补清。新 WPF 三档首屏分别为 340、139、139 ms，静止 1.4 秒均为 0 字节，滚动后补清 4,257、70,913、0 字节。三档解码 PCM 分别为 1,501,440、1,443,840、1,463,040 字节。均衡档含补清由 2,549,690 降至 353,655 字节。滚动量、内容和交互节奏都会影响表现。

末项用 SM_N9500 验收包与 61 上的测试窗口，比较本次减色预览加入前后的两版。每轮按 180 ms 间隔改变 24 次，再恢复相同表格。以动作前和恢复稳定后累计画面字节之差计算，含补清，更新次数从 16 增至 23。该组分别选择 IPv6 和 IPv4 同网 UDP 直达，数据不含音频、信令及网络开销。正式版另验三档、手动重连和撤权。无损档不使用有损预览，软调度不能保证任意内容的瞬时上限。

### 网络、授权与生产部署

1. 真正的外网打洞使用外网 Linux 测试机上运行的共享 .NET 客户端连接 61 的隔离 Windows 宿主。两轮均为 IPv4 srflx 对 srflx，QUIC 建连耗时 3054 / 1587 ms，建连后首屏 286 / 248 ms，会话往返 48.1 / 45.2 ms，均有 1280×800 画面及 7680 字节 PCM。仅测试信令借临时转发到目录服务，画面和声音直达。手机在同一局域网，未用蜂窝网络跨 NAT。
2. 双 NAT 实验用受控插件端覆盖 direct、blocked、udp、tcp。仅直连受阻时未申请 TURN。直达、TURN UDP、TURN TCP 三种已建会话撤权分别在 27、29、25 ms 断开。手机对实机撤权也断开并拒绝再连，不将实验时延当成手机时延。
3. 确认 61 空闲后核对原 EXE、SDK、配置和旧插件，备份到 `D:\AASC\Tools\StreamerBackups\office-mobile-20261229-1544` 下的受限目录。热更新 net471 插件至 SHA-256 `283e169c98ad7cf44bf1c007d82a05c19455bdb5e97437b4a9d59ebc35b260a9`，校验 404 个组件文件，启用 BrowserMedia 59c41d33132c。仅配置中的 BrowserMedia 与 Core 路径变化。三插件、网关及目录连接健康，生产 PID 6792 和 EXE 摘要未变。没有在生产机使用用户公网账号做测试。
4. 使用实际 WPF 完整包运行 `--native-test` 回环连接生产 38960。首帧测试与 6 秒播放分开执行。均衡、省流、无损依次收到 13、12、12 帧和 958080、944640、944640 字节 PCM，均为 1280×800、播放中、零丢帧。旧版 b39c2b4f559b 另做三档回环，均有画面和声音。新增格式只发送给已声明能力的新流。
5. 安装包版本 ba8be705c8da。已同步安装器、适配不同 SDK 的插件、配套工作进程、办公完整包、WPF 和 Android。源站 HTTP 200 全文回读与摘要一致，共 631 项、814,358,241 字节。清单中原有 5 项 Relay 源码路径不属于已部署的下载文件，本次未发布这些源码。

<a id="public-office"></a>
## 2026-12-29 · Windows 公网办公接入

[部署](usage.md#public-office) · [设计](design/public-office.md) · [WPF 操作、更新与测试](../../virtual-desktop-client/docs/self-test.md#public-office)

### 可复测命令

在宿主子工程运行，Go 使用 1.26。双 NAT 脚本需要 Linux 用户与网络命名空间、iproute2、nftables、OpenSSL 及 coturn。测试脚本在独立的临时目录生成证书，退出时移除测试身份。

```sh
npm run test:office
(cd tools/OfficeTransport && go vet ./... && go test -race -count=1 ./...)
npm run test:browser-media
for mode in direct blocked udp tcp
do
  npm run test:office:nat -- "$mode" || exit 1
done
npm run build:media
npm test -- "<已核定的 VirtualDesktop.Streamer-src.exe 路径>"
npm run test:installer
npm run publish:browser-media
```

- Go 三项覆盖绝对坐标乱序与按键屏障、长度和身份、真实 UDP 端点，竞态检查通过。BrowserMedia 48 项、HostTests 带原始样本 960 项通过。使用两代 SDK 编译 RemoteGamepad，构建与打包排除工作区另一项编码桥的本地修改。
- `npm run test:installer` 通过 40 项和 Node 4 项，arch0 缺少 pwsh 跳过的一项在 61 执行 `tests/installer/install-tests.ps1` 补测通过 111 项，系统调用由测试隔离。运行 `npm run package:installer` 交叉构建 0 错误，安装器资源及路径 61 项通过，重读 637 个文件。未在生产桌面重装原厂服务。
- 在 Relay 子工程执行 `npm test` 通过 34 项，`npm run test:udp:original-gateway` 的五通道、续验和断线回收通过。

### 直连和回退

|方式|真实网络与授权结果|
|---|---|
|direct|两侧独立 NAT，选择 srflx/srflx，缺媒体授权拒绝，撤权 56 ms 断开|
|blocked|拦截端到端 UDP，仅直连重试一次后停止，未申请中转|
|udp|阻断直连并允许中转，双方选择 relay/relay，TURN UDP 撤权 163 ms 断开|
|tcp|只允许 TCP 到中转服务，双方选择 relay/relay，TURN TCP 撤权 71 ms 断开|

上表的媒体使用协议测试端，另验证大文本、按键与音频顺序。实际屏幕和回环采集由下面两组 Windows 测试验证。

1. 在 61 隔离交互桌面启动临时预检宿主，使用本次网关、.NET 10 插件、测试设备证书和隔离目录。通过 `BrowserMediaSmoke --office-client <身份目录>` 使用与 WPF 共用的连接代码。arch0 到 61 的连续八次连接成功，局域网 IPv6 归为直达。
2. 在外网 Linux 测试机运行同一程序，测试目录通过独立的信令转发连接。最终两轮均为 IPv4 srflx/srflx，桌面与声音走 QUIC，不经信令转发。连接用时 12,004 ms 和 2,001 ms，首轮更换端口，建连后完整首屏 275 ms 和 249 ms，应用层 ping 40.1 ms 和 41.2 ms。两轮均为 1280×800，均收到 7,680 B 解码音频。实测 GUI 在 Windows 同机直连，见客户端自测。本项不使用用户生产身份。
3. 61 的生产宿主先确认空闲，备份旧插件与 JSON 后热加载新插件和独立版本的 BrowserMedia。PID 6792 未变，UDP 38850 仍由该进程持有，38890、38960、38961 正常，三个插件运行。网关和 Relay 在线，原厂 EXE 摘要不变。`Client.Wpf.exe` 从最终 ZIP 启动，三档实际回环均通过。原厂回环在静音时可能不产包，用低音量测试信号复测，每档 14 个双声道 48 kHz PCM 包，完整首屏分别 275、139、131 ms，停止画面与音频后还能收到 pong。测试结束移除预检目录与测试身份。

### 发行与回退

- 61 保留 `D:\AASC\Tools\StreamerBackups\quic-20261229-1238\browser-media-20261229-053722-410c684f` 中的旧插件、配置和原版本工作进程目录。受限目录勿公开。当前进程目录为 `D:\AASC\Tools\BrowserMedia\cc9bdd27641b-0c09e04d`。
- 局域网 withplugin 备份位于 `AASC/Tools/StreamerBackups/quic-20261229-b39c2b4f559b`，四个发行文件以 SHA256SUMS.txt 校对。完整办公包 SHA-256 为 `7ceb8cd06e95272061305c3a522104dcbb8fc0957b18903a88ae030c44411678`。公网 IP 和域名共 56 个 HTTP 检查，局域网 7 个，公网源站完整 HTTP 回读 34 个文件，合计 547,510,576 字节。两套网关文件树、发行包内的 404 个工作进程文件及 Android 清单均核验。

<a id="office"></a>
## 2026-12-29 · Windows 办公传输

- 在本子工程执行 `npm run build:media`，对发行包中的既有 SDK 再指定 `-p:LegacyPluginSdk=<SDK 路径>` 分别构建 net471、net10.0。两套 SDK 各自构建通过。新版统一宿主在 `virtual-desktop-streamer-rebuild` 运行 `npm run build:windows`，交叉编译 0 错误，保留已有的 NU1701、CA1416 等警告。打包与测试使用本次改动和提交基线中对应的宿主编码文件，未带入工作区中另行开发的编码桥接修改。
- `npm test -- "<原始 VirtualDesktop.Streamer-src.exe 路径>"` 共通过 953 项。OfficeChecks 使用实际接收画布验证分片上限、区域边缘、静止零发包、纯色、无损重建、JPEG 选择与定时补清、丢片恢复、损坏负载拒绝及媒体授权。
- `npm run test:installer` 的路径和资源检查通过 40 项，Node 检查通过 4 项，arch0 缺少 pwsh 的一项改用 Windows PowerShell 实际运行 `tests/installer/install-tests.ps1`，隔离安装测试通过 111 项。该测试使用隔离安装目标和测试替身，未重装生产宿主。`npm run package:installer` 的路径与资源检查通过 61 项，安装包内 635 个文件。

Windows 实机使用独立交互桌面预检目录，端口偏移 1000，三插件正常运行。与正式 WPF 使用插件端口 39960 回环验证三档画面、声音和 fMP4 回归。测试表格逐档核对绝对移动、点击、滚轮，错流确认不会放开背压，明确要求同步后收到完整画面。25 项通过，三档稳定静止 1.4 秒均未发送图像字节。实测细节见 [WPF 自测](../../virtual-desktop-client/docs/self-test.md#office)。

兼容旧 SDK 的 net471 DLL 另在实机 Windows PowerShell 进程内加载，采集并编码 1280×800 普通桌面。极致省流、均衡办公、无损高清首屏分别 119,915、207,800、225,231 字节，静止均为 0，无损档无 JPEG 块。该项覆盖旧 SDK 的加载、采集、编码和分片。完整会话使用 .NET 10 隔离宿主，未在生产 AppDomain 热换插件。结束后核对生产进程和插件摘要未变，清理本次预检目录。

### 发布核对

局域网 `withplugin/AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll` 和公网固定 DLL 均为旧 SDK 的 net471 版本。插件分发包同时提供现代 net10.0、旧 SDK 的 legacy-net10.0 和 net471。ZIP 内有说明和各 DLL 摘要。安装包及插件均已放入 `withplugin/AASC/Tools/StreamerBackups/office-20261229-c98224773ee8/`。公网通过域名 HTTPS 和旧版 IP HTTP 分别核对固定名、大小、内容或首尾字节范围，服务器再对全部文件进行摘要核验。另经 HTTPS 完整下载 130,149,888 字节安装包及插件 ZIP，均与发布副本的 SHA-256 一致。

| 公开下载 | 字节 | SHA-256 |
|---|---:|---|
| `virtual-desktop-remote-gamepad-windows.zip` | 727,899 | `665365f133bb0b778a80f57218e71aa6a69bdf058b4cb1c9c5394136338dd2ac` |
| `remote-gamepad.dll` | 655,872 | `873ad67665e56518de4bf6374ea35694d68c41f76e4527da47883996fbcc95c7` |
| `VirtualDesktop.Streamer.AASC.Setup.exe` | 130,149,888 | `0480c8db08961a09574b9a09fe65a8f6c8287776031a4bed2c7f0f26259f67d4` |
| `virtual-desktop-streamer-win-x64.zip` | 84,648,847 | `66db917724d7de8c69e0e06b4c0aeef69cfd346b45c7d1c5349f807266835033` |

<a id="window-fusion"></a>
## 2026-12-28 · Windows 任务栏融合模式

在 arch0 使用 .NET 10.0.111 执行。测试输入是与补丁基线 SHA-256 相符的原件，真实补丁验证使用临时副本。生产安装目录未参与测试。

```sh
npm run build
npm test -- "$VD_ORIGINAL_EXE"
cd ../virtual-desktop-streamer-rebuild
npm run build:windows
npm run test:unified
```

- RemoteGamepad 的 net471 与 net10.0 均构建成功。Streamer 的 8 次构建全部 0 错误，已有 PackageFirewall 的 CA1416 提示。WindowsUnifiedHost 用 EnableWindowsTargeting=true 交叉编译 0 错误，保留 Open.NAT 的 NU1701 提示。统一宿主 37/37。
- HostTests 整合工作区 922 项通过。通过 CustomAfterMicrosoftCommonTargets 及独立 ArtifactsPath 使用索引中的 NativeEncoderBridge、NativeEncoderConfiguration、NativeMediaBackend 和 EncoderConfigurationChecks，排除未跟踪的 VendorMetadataResolver。该组合双框架 Plugin.Host 编译 0 警告、0 错误，HostTests 916 项通过。逐项比对，多出的为 5 项既有桥接测试和一次随调度变化的 assist.poll。两轮均验证真实 EXE 输入哈希不变。
- WindowCatalogChecks 使用可控窗口后端，验证权限交集、限速、身份复核、过期、改名、撤销授权、清单数量及图标增量。MediaChecks 通过真实插件 WebSocket 握手，核对旧协议不宣告能力、无输入能力时不能读取清单、同一会话可激活、跨会话拒绝、切换后仍能 ping。
- [双桌面检查](../../virtual-desktop-client/docs/self-test.md#window-fusion)使用真实 Win32 窗口和应用目录，限定在测试子进程。打包后复测客户端 59 项、窗口测试端 9 项通过。窗口探针的回环通道仅用于测试，鉴权用例在 HostTests 独立覆盖。net10.0 插件与 WindowsUnifiedHost 和窗口探针输出中的 DLL 逐字节一致。
- 12 月 29 日已补测 Explorer 分组、跨进程图标、两种框架的办公画面和切换，见上方回归记录。按[安装指引](usage.md#window-fusion)使用独立测试实例，验证只读会话和锁屏时无法获取清单，旧客户端正常连接。

<a id="net10-20261228"></a>
## 2026-12-28 · .NET 10 插件与统一宿主

1. 在 arch0 运行 `npm run build`、`npm test -- <恢复版宿主可执行文件>` 和 `npm run test:browser-media`。net471 与 net10.0 构建成功，HostTests 885 项、浏览器媒体 42 项均通过。包含实际加载插件、停止与异常回收、SDK 服务、原框架桥接和拒绝给 .NET 10 文件打旧补丁。
2. 在 [rebuild 工程](../../virtual-desktop-streamer-rebuild/docs/usage.md) 交叉编译，使用 Windows 交互会话执行 `scripts/run-net10-isolated.ps1`。偏移端口预检通过，包含 DXGI 与 D3D12 计算编码实测 467 帧。标准端口下进程 17900 的 gpu-encoder、plugin-dashboard、remote-gamepad 在会话前后均运行，38961 完成双向 TLS，38890 和 38960 由 HTTP.sys 注册并核对后端归属。
3. `--direct-test` 和 `--native-test` 各 16 秒，分别为 46.81、47.44 帧/秒，丢帧均为 0，两条路径音轨均在播放。生产进程从 10980 正常退出并恢复为 9876，四项生产文件校验不变。详见[完整验收](../../virtual-desktop-streamer-rebuild/docs/self-test.md#net10-20261228)。
4. 清理后的 WPF（DLL 摘要前缀 9041A4589491）在 192.168.1.61 通过 `-PreflightOnly -CheckCompute -Seconds 16`。隔离 PID 4116，三插件在检查前后均运行，常规与计算编码各呈现 351 和 427 帧，丢帧均为 0，音轨均在播放。生产 PID 9876 继续监听。

另外在 arch0 上按本次交付的源码独立验证。用 `git show :路径` 提取工作区已有差异的四份文件，设置 `CustomAfterMicrosoftCommonTargets` 仅对本轮构建替换输入，排除原有未跟踪的 VendorMetadataResolver.cs，并设置独立 `ArtifactsPath`。Plugin.Host 双框架编译 0 警告、0 错误，Windows 统一宿主交叉编译 0 错误，HostTests 880/880。逐项比较通过的断言，整合工作区多出四项 VendorMetadataResolver 和一项 NativeEncoderConfiguration.Bind 兼容测试，其他断言完全相同。

补跑 `npm run test:gpu-encoder`、`npm run test:original-worker:pipe`、`npm run test:web`，生命周期、异常管道包和真实 Chromium 管理页均通过。`npm run test:installer` 首次因缺少 PowerShell 跳过一项。在隔离工具目录安装 PowerShell 7.6.11，通过 `PWSH` 指定可执行文件后重跑，路径和资源检查 40 项、Node 测试 5/5，其中 PowerShell 安装流程检查 111 项，跳过 0 项。安装器用临时树和替代系统接口模拟安装与回滚，未操作生产安装目录。

本次覆盖 .NET 10 加载上下文和隔离目录。公网中继和不同设备的编码性能需要另行测量。

## 2026-12-27 · 独立桌面及既有插件兼容

先在 Streamer 子目录执行 `npm test` 和 `npm run build:browser-media -- --no-restore`。已有 NuGet 还原结果时，在 Relay 子目录执行以下命令。测试使用临时目录、本机 Node Relay、插件与 BrowserMedia，无需登录生产目录。

```sh
npm run test:udp:original-worker
media="$PWD/../virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia"
dotnet run --no-restore --project tests/OriginalPluginInterop/OriginalPluginInterop.csproj -- --plugin-tunnel-test "$media"
dotnet run --no-restore --project tests/OriginalPluginInterop/OriginalPluginInterop.csproj -- --port-forward-test "$media"
```

两个互通场景均通过。Phase 4A 覆盖专用入口认证、中文、文本与 1 MiB 图片、指针、目录和 128 KiB 文件，辅助插件退出后原隧道存活。Phase 4B 覆盖拒绝越权、仅转发、4 路 TCP 和 5 组 UDP、插件与转发共存、剪贴板文件双向校验及 32 MiB 边界。旧项目继续单独编译共享连接，无需链接独立桌面接收器。

另见[独立宿主验证](../../virtual-desktop-server/docs/self-test.md)。服务端在鉴权后才启用 Desktop，按需单独授权 TCP 和 UDP。该验证使用隔离 X11 和临时目录，未改变已安装 Streamer 的进程、配置和驱动。

## 2026-12-26 · Linux 复用后的共享组件回归

- `npm --prefix subproject/virtual-desktop-streamer run build:browser-media -- --no-restore` 通过，Release 构建 0 警告、0 错误。
- `npm --prefix subproject/virtual-desktop-relay run test:udp:original-worker` 通过。验证原五通道、双向数据、TCP FIN，以及对错误帧、重复 Bootstrap 和非法通道的拒绝。
- [OriginalPluginInterop 与复现命令](../../virtual-desktop-server/docs/self-test.md)的 `--port-forward-test` 通过。真实 Node Relay 和 BrowserMedia 拒绝无转发权限请求，在媒体占用时成功开轻量会话，完成多流 TCP、UDP、普通桌面并行插件和双向剪贴板文件回归。
- `npm --prefix subproject/virtual-desktop-server run test:limits` 验证共用 `ForwardTunnelHost` 的 64/128 配额、不读目标积压时的单流复位、邻流双向收发、UDP 固定回包来源与空闲清理。Windows 物理机与公网弱网仍需现场验证。

<a id="nvenc-20261226"></a>
## 2026-12-26 · 主桌面 NVENC 首包故障对照

Windows 宿主使用 RTX 4080、Streamer 1.34.19.0、原厂 H.264 和主屏 1920×1080。SteamDeck 上的 WPF 日志两次记录四通道连接、音频首包和 40 秒视频超时。通过 SSH 使用同机 `Client.Core` 直接连接该宿主，统计媒体后丢弃，不保存音视频。每次重启前确认没有其他活跃会话。

| Streamer 本次进程 | 客户端和观测结果 |
| --- | --- |
| 默认启用帧序号代理 | 四通道都建立，音频包持续到达，无视频格式。宿主反复记录 `Frame Dimension less than the minimum supported value.` |
| 仅子进程设置 `AASC_STREAMER_FRAME_GATE=0` | 同一客户端 `--web` 获取 H.264，至少 300 整帧，封装输出 1,595,344 字节。另一次 `--live` 在 2.906 秒收到首批解码输出。 |
| 同一临时状态下本机回环 | `VD_DIRECT_SOURCE=native`、`VD_DIRECT_SECONDS=3` 运行 `npm run test:direct:ws`。软件和 NVDEC 各解出 180 帧 1920×1080，均正常退出。两路像素摘要不同，原厂模式只验证可解码及帧数。 |
| 恢复原启动状态 | 同一客户端 `--web` 在 20 秒等待期结束后退出码 4。收到 3,241 个音频包、0 字节视频，同一尺寸异常复现。两个启用插件、网页入口和 UDP 发现监听恢复，宿主及插件配置摘要与测试前一致。 |

修复前用独立进程加载现场程序集，比较原厂对象直接设置尺寸与代理设置尺寸后执行实际 `CopyBase` 的结果。1920×1080、1280×720、1080×1920 三组输入均可复现基类尺寸正确、NVENC 三组宽高为零。仅在隔离对象上补调尺寸通知，三组宽高均随输入更新。安装前备份的宿主 DLL 也复现了 1920×1080 的字段差异。

### 默认帧过滤开启时的修复验证

确认无活动串流后备份并只替换 `Aasc.Streamer.Plugin.Host.dll`，正常重启桌面程序。保留旧 EXE、SDK、采集服务、原厂及插件配置。宿主启动后两个启用插件正常，UDP 发现和网页监听正常。以下时间均从各次探针启动或网页点击播放开始计算。

| 项目 | 结果 |
| --- | --- |
| `npm run build:gpu-encoder` 和 `npm test -- <Streamer 原件>` | 编译成功。历史输入与原包提取输入各通过 863 项。覆盖七项通知、基类事件、失败重试、Compute 回退、生成代理结构、可卸载引导探针和原元数据不变。 |
| 独立加载旧版及新生成的代理 | 分别以 1920×1080/60、1280×720/30、1080×1920/60、重复竖屏、恢复主屏设置。三组 NVENC 宽高及帧率均同步，未实际切换显示器。 |
| SteamDeck 原协议 `--web` | 四条连接正常，3.430 秒收到 H.264 的首批封装数据，5 秒内统计到 204,674 字节视频。宿主检查 320 次，跳过 308 次，提交 12 帧，编码失败 0 次。同步异常跟踪中没有再出现尺寸错误。 |
| SteamDeck 重连 `--live` | 3.237 秒收到首批解码输出，正常退出。另一次连续测试在 3.416 秒收到首批输出，到 51.539 秒仍在输出，共 10,613,351 字节。宿主检查 2,903 次，跳过 2,688 次，提交 215 帧，编码失败 0 次。输出分块数不作为完整帧数。 |
| 网页 `npm run test:direct:ws` 原厂源 | 桌面低更新率下，3、12、60 秒软件和 NVDEC 各解码 5、27、150 帧 1920×1080，解码退出码均为 0。三次未达到脚本要求的平均每秒 3 帧，按该断言记为未通过，未调低阈值。 |
| 实际部署页，Edge 仅观看 | WebRTC 首帧 14.020 秒，播放 42 秒后 1920×1080、83 帧、丢弃 0 帧。停止后重播 13.698 秒出画。手选 fMP4 时另复现已收到数据后 15 秒内未出画，浏览器已有宽高和缓存，但在首帧前连续跳转，和原先无视频数据的 40 秒超时分开处理。 |

浏览器 fMP4 对照使用同一宿主的原厂源和独立 MediaSource。只顺序追加、不追帧和主动裁剪时，1.102 秒收到首次呈现回调，50 秒时仍有画面，媒体时钟 45.55 秒。部署页仅抑制反复跳转能开始播放，但清理缓存后仍可能断档。这一对照只在临时的无界面浏览器里运行。

未对原版 APK、头显 VR、其他显卡及真实游戏负载作实机结论。网页回环只保留计数。原厂 EXE、SDK 和五个配置文件的摘要均与更换 DLL 前一致。

### 修复版一体安装器

- `npm run test:installer` 通过 40 项 .NET 检查及 5 组 Node 测试（含 Windows PowerShell 111 项）。另用 `npm run test:installer:windows -- -ExeSamples <目录>` 通过 115 项检查。该目录按完整 SHA-256 加 `.exe` 命名，提供两个已装旧版和一个目标版。只在临时树中替换文件，覆盖备份、升级、启动验证失败还原、重装和未知版本拒绝。
- `npm run package:installer` 通过，按 635 项清单落盘复核、61 项成品检查及 22 个协议程序集契约通过。成品 `--verify` 返回 0，六个嵌入脚本与工作区一致。用成品内 EXE、SDK 和 DLL 再测 NVENC 尺寸与帧率通过。两次不同路径构建的 Host 共 622 个方法体 IL 一致。`npm run test:browser-media` 通过 42 项。
- 只替换本地 `artifacts/installer/` 中的安装程序和摘要报告。未运行完整安装、未改驱动、未更新公网下载。实际新包摘要和备份边界见[任务](task/2026-12-26_修复原厂编码器配置转发.md)。

## 2026-12-26 · Windows 宿主与插件一体安装

在 `subproject/virtual-desktop-streamer` 下执行。安装流程测试只操作独占临时树，注册表、服务、权限、网络与桌面进程均使用测试替身。Windows 可单独运行 `npm run test:installer:windows`，Linux 需提供 `pwsh` 或将 `PWSH` 设为其绝对路径。缺少 PowerShell 时 Node 会明确标记跳过该组测试。

| 验证 | 结果 |
| --- | --- |
| `npm run test:installer` | 40 项 .NET 检查和 5 组 Node 测试通过，无跳过。包含 92 项 PowerShell 检查，使用 PowerShell 7.6.9 |
| `npm test -- <原包提取的 VirtualDesktop.Streamer.exe>` | 855 项通过，覆盖真原件摘要、重复构建、元数据、启动路径、插件管理与接口 |
| `npm run test:browser-media` | 42 项媒体和带宽检查通过 |
| `npm run test:web` | 本地 Host 和 Chromium 验证登录、拒绝无效令牌、刷新、断线清理及手机布局 |
| `npm run package:installer` | 成品检查通过 61 项，635 个文件解出后按 SHA-256 逐个复核，客户端 `test:protocol` 在解出目录核对 22 个协议程序集并通过契约测试 |

`tests/InstallerTests` 复用安装器的路径与归档检查代码。`tests/installer/package.test.cjs` 检查输入篡改、包内路径冲突、资源去重和未声明文件。`tests/installer/install-tests.ps1` 以中文和空格路径运行实际部署脚本，覆盖第一次安装、重复安装、已安装原件、原包取消、返回重启码、路径不符、未支持的版本、损坏配置、停用状态、旧版完整包、启动失败回滚和中文进度消息。

隔离 Wine 的网络和文件系统后运行本地原包。`/exenoupdates /exenoui /qn /norestart RUNAPPLICATION=0` 配合带空格的 `APPDIR` 返回 0，日志、注册表和指定目录中的 EXE 摘要一致。此测试没有验证原生 Windows 驱动、HTTP.sys、防火墙或实际设备串流，实机步骤见[验收清单](task/2026-12-26_Windows宿主与插件一体安装.md)。

对交付副本独立执行 `--verify` 返回 0。隔离桌面实际打开中文界面，核对系统登记的程序目录、默认 Data 和手动设置的 `VD_PLUGIN_HOME`。点击安装后工作进程建立管道并解包。Wine 自带的 PowerShell 未生成部署结果，界面正确提示未收到完整的安装结果并清理本次临时目录。此项覆盖异常分支，未在原生 Windows 完成整套向导。

另用交付副本解出的原始脚本、Host、SDK、插件和组件在临时目录回放部署。原版阶段用上一步落盘的 EXE 和 ffmpeg，进程、服务与权限操作由替身提供。首次安装及重装后工具目录均为 622 个文件，只调用一次原版安装替身。模拟管理页不健康，脚本报告验证失败，原 DLL、令牌和媒体配置的摘要及原启动状态恢复。6 个嵌入脚本与工作区逐字节相同。

可在构建机执行 `npm run test:installer:core -- --verify-exe artifacts/installer/VirtualDesktop.Streamer.AASC.Setup.exe` 单独核验资源。追加 `--extract-to-new <新目录>` 可复核实际写出的 SHA-256 和文件总数，该目录必须不存在。Windows 可对成品单独执行 `--verify`，仅进行内存校验。

## 2026-12-21 · WebRTC 控制聚合、RTCP PLI 转发与 Relay 细粒度授权

2026-12-21（上海）｜P2、P3、P7 宿主｜`npm run build` 7 个项目（含 `RemoteGamepad` `net471` + `net10.0` 与 `BrowserMedia`）全部通过（0 Error）。`npm test`（`HostTests`）**790/790 通过**，新增 29 项断言覆盖 `RelayPluginGrant` 双公钥轮换、交集裁剪、严禁回退回环/令牌/账号、本地撤权失效，以及 WebRTC `control` DataChannel 权限隔离与 `PointerSequenceGate` 乱序过滤。`npm run test:browser-media`（`BrowserMediaSmoke`）**38/38 通过**，含 RTCP PLI 500 ms 节流校验。`npm run test:web` 真实 Host + Chromium 面板回归通过。真实 Windows 交互桌面与硬件编码器实测仍待目标环境验收。详见[任务记录](task/2026-12-21_WebRTC控制聚合与Relay插件授权.md)。

## 2026-12-15 · 最新内嵌页和受限网络回归

2026-12-15 14:50–14:52（上海）｜P7 宿主｜工作区 `79c664d80` 及内嵌页增量，`npm run build`、`npm test`、`npm run test:web`、`npm run test:original-worker:pipe` 全部退出 0。最新 HostTests 输出 760 项。对照 14:36 的 761 项，按成功断言文本逐项比较，唯一差别是本机协助 `assist.poll` 成功的重复次数减少一次，场景未缺。真实 Host + Chromium 登录、失败认证、刷新、令牌失效、退出、窄屏与断线清理通过。原协议工作组件拒绝无效管道包、通配或公网绑定及奇数端口。早先同版媒体专项 19 项 WebRTC、35 项媒体及带宽检查通过。Windows 生产进程、驱动与实际权限仍需目标系统。

2026-12-15 14:58–15:00（上海）｜N05、N06、S14 Web｜`npm run test:media:route` 在临时 Linux 网络中使用真实 Chromium、回环插件、BrowserMedia 和本轮 coturn。合成 H.264 和 PCM，不接触用户桌面。首次直达、手动 TURN UDP、TURN TCP、切回直达的显示计数分别为 51、57、53、48 帧。随后重连并仅在命名空间中丢弃 UDP，主动停止后 9.1 秒未重试，重新开始自动选择直达 → TURN UDP → TURN TCP。实际提名两侧 relay 且本端 relayProtocol=tcp，22702 ms 首帧，显示 26 帧，接收视频 287356 B、音频 6000 B。

解除本轮 UDP 限制时 TCP 媒体仍连通，手动确认直达后保留同一次控制认证。候选两侧均为 host，5917 ms 首帧，显示 46 帧，视频 393224 B、音频 9480 B。旧对等连接及最终停止的对等连接均关闭。凭据拒绝、无应答、过期请求和退出用例另见分段超时测试。网页插件使用原 WebSocket 控制通道，未将原协议反向信令计为媒体。真实跨网切换、断连中的实际输入释放及异网打洞仍待验。

## 2026-12-15 · 内嵌页面修订后复验

2026-12-15 14:05–14:06（上海）｜P7 宿主｜网页映射库修订后重新运行 `npm run build`、`npm test`、`npm run test:web` 和 `npm run test:original-worker:pipe`，4 组均退出 0。761 项检查、真实测试 Host 和 Chromium 仪表盘登录与断线、拒绝非法管道包、通配和公网绑定及奇数端口全部通过。未安装至 Windows。

## 2026-12-15 · 平板多点与最新宿主构建

2026-12-15 13:30–13:33｜P7 宿主｜`npm run build`、`npm test`、`npm run test:web`、`npm run test:browser-media`、`npm run test:gpu-encoder` 全部退出 0。宿主检查 761 项，覆盖触点三项授权、兼容和免认证账户拒绝、结构大小、错误帧、其他会话不可抢占或取消、更新失败和超时释放。媒体包含 19 项 WebRTC 检查及 35 项媒体与带宽检查。构建覆盖 net471 和 net10.0。复核使用隔离进程与替身，未安装到 Windows。

2026-12-15｜S07、I14、N01｜`npm run test:media:route -- --tablet` 使用隔离的真实插件和触点记录替身。共享原生触控与 WPF 接收器收 41 个 H.264 样本及 207360 字节音频，Chromium 呈现 24 帧、接收 61440 个音频样本。双指相向移动、保持、抬起、取消，旧视频标识拒绝且不影响新手势。浏览器命令收 4 次确认，无重复鼠标。两端各走一轮正常收尾和取消。未使用 Windows 系统触摸设备。

2026-12-15 12:57（上海）｜P3.2、N05–N08｜第 5 轮，保留暂失会话后，Relay 目录 `npm run test:tcp:original-turn -- --duration 3900`。本机隔离双 NAT 丢弃直达和 TURN 的 UDP，实际选择 TCP 中转。发现和 hello 成功，持续 3900.4 秒，四路随机回声逐块相等，半关闭和两侧路由计数通过。网关续验 260 次，TURN REFRESH 成功 14 次，记录到 10 次 438。客户端累计 CPU 402.00 秒，RSS 104 → 138 MiB。此轮没有发生暂失，暂失后恢复另由受控隔断覆盖。并发运行了其他试验，各轮负载有差异。保留此前 2802.3 秒未知取消与 2077.9 秒暂失立即断开两条失败记录。

| 流 | 单向字节 | 往返次数 | 平均 / 最大往返 ms |
| --- | ---: | ---: | ---: |
| Video | 618940872 | 18888 | 204.8 / 505.3 |
| Audio | 63559680 | 33104 | 113.3 / 499.9 |
| Input | 1900992 | 29703 | 106.4 / 480.9 |
| Messaging | 1991680 | 7780 | 106.2 / 405.1 |

2026-12-15 12:35–12:41｜P2.1、N01、N09、D06。Relay `npm test` 14/14，`npm run test:directory:interop`、`npm run test:directory:ipv6` 通过。覆盖 v1 / v2 兼容、v3 存取和错误格式、只读、换证保留截止、配对缩短、签名和 TURN 时限、两端空闲反向连接到期关闭、过期隐藏地址、重授与原生本地时间显示。

第一次跨端验收错误启动了旧的独立宿主程序，未到截止就断开。用当前源码 `npm run build:browser-media` 后复跑 `npm run test:udp:original-gateway`，三种手动降级到五通道回收分别为反向 20 ms、直连监听 7 ms、只签名续验 14317 ms。到期自动关闭的监听和只签名续验分别比截止晚 3 / 2 ms，重连拒绝、UDP 与四个 TCP 端口均能重新绑定。脚本已补宿主增量构建。实际部署的主机时钟、已签发凭证撤销和独立安全评审另验。

2026-12-15｜N06、N07、P3.2｜双 NAT 中 `npm run test:udp:original-recover` 仅隔断媒体 10500 ms，保留目录和信令。两端均从 connected 到 disconnected 再回到 connected，13802 ms 内恢复，沿用原端口，四路各双向 32769 B 及半关闭通过。`npm run test:udp:original-lost` 持续隔断，16642 ms 后最终失败，四路本机端口拒绝新连接。两次均使用同一版 ICE 判断，未更改授权和信令时限。

2026-12-15｜P5、F08、F09、S05、S12｜共享原生端、WPF 与 Android、Web、RemoteGamepad 工作区增量。Streamer `npm run build`（net471、net10.0）和 `npm test` 734 项通过，客户端 `npm run test:security`、`test:assistance`、`test:display`、`test:ui`、WPF 编译和 Android 独立包编译通过。两个 Chromium 页面与共享 .NET 客户端连接隔离的真实插件，系统接口用内存替身。验证无许可、取消、等待超时、旧回执和迟到的发送异常、本地同意及撤销、静音前状态、原设备恢复、设备变更、手动恢复不重复写入、重连无继承、锁屏请求和实际已锁的区分。未在真实 Windows 上锁屏、改静音或执行解锁，实际交互登录、端点热插拔和界面联验仍待授权。

2026-12-15｜S10、S11、F06、C07｜宿主 `npm test` 通过 711 项，含初始化失败后同连接重建、外屏在初检与稳定枚举之间拔出、归属丢失、原厂屏冲突、取消、断线与退出。客户端 `npm run test:display`、`npm run test:ui` 通过。共享 .NET 端与两页 Chromium 连接一次性回环插件，实测 1920×1080 → 1080×1920，取消不会中止上传，确认先等暂停，恢复先等副屏回收，200000 字节与临时收件箱逐字节核对，其他授权的收件箱没有该文件。伪成功、超时和旧会话回执不产生新状态。WPF 与 Android 零编译错误。显示服务为内存替身，未操作真实驱动，尚无实际副屏采集和 DPI、旋转及输入热点的实机结论。

2026-12-15｜C07、S15、N11｜Linux master 增量。宿主 `npm test` 连续两轮各 691、690 项通过，新增覆盖房间容量、错误授权、不能由批注获得控制、重入、隔离、撤权和限频。客户端 `npm run test:annotations` 真实回环插件与 .NET 共享会话、两个独立 Chromium 进程互传通过。两页使用 640×360 合成视频，不连接真实桌面。验证黑边无落点、归一化位置实际像素、改变窗口大小、他人笔迹保留、五秒过期、画笔无 input.send、原生退出和末人离开后旧码失效。`test:ui` 原生共享状态、四视口浏览器及编译通过。Android、WPF 窗口与触控实机、不同系统的同屏视频联验仍待安排。

### 真机手机主动共享

2026-12-15｜D09、F11、N11｜SM-N9500 Android 9 arm64，ADB 独立版 0.4 (4)，SHA-256 `ca69be463bde6390a2fd8560251969d401c3f1d0453fe90b9499cd47bc6db2bf`。原正式包版本号仍为 1，前后 APK SHA-256 一致，未启动或读写正式应用数据。空闲时短暂唤醒内屏，外接屏不切换。前两次只定位窗口，未点允许。检测内屏 2220×1080 横向、带终端的系统 UIAutomator 获得完整节点，核对独立活动和系统按钮后只点了一次单次确认。未运行备用 Java 查询，已从脚本移除该路径。

客户端 `npm run test:mobile -- 192.168.1.6:5555` 的真机共享段通过。仅私有标记、端口反向转发与内存邀请。MediaProjection 实际采集测试页，校验色块内部后只发 240×122 样本，回环 Chromium 解密并逐块核对四色通过。自发出单次确认到观测首帧上界 1136 ms，收到 0 秒音频，未申请麦克风、无障碍或悬浮权限，没有保存画面。接收端主动停止后，实测系统投影为 null，前台服务和本轮端口已释放，回到原桌面。单次许可已使用，不重新申请。该结果不能替代整屏持续共享、其他系统版本、真机录音及其他可选权限验收。

### 主动共享隔离验收

2026-12-14｜D08、D09、F11、N11｜客户端 `npm run test:mobile` 通过。独立回环插件与 Chromium 拒绝非管理身份、重复加入和撤销后的旧邀请，篡改密文立即停止，.NET 端合成 160×90 红色测试帧、PCM、认证续约及接收页离开前台停止通过。独立 Android 9 x64 模拟器拒绝系统授权后无服务，允许后接收 540×960，点击至观测首帧上界 3661 ms，抽样 222 个色阶，手机与接收者分别停止，服务与投影清理通过。未在真实设备上采集麦克风或操作辅助功能。

### 协助接管

2026-12-14｜D10、D08、F11｜宿主 `npm test` 667 项检查，旧列表变化、非接待者、部分释放、释放异常、协助占用拒绝插入和结束后恢复普通接入通过。客户端 `npm run test:assistance` 使用回环插件、原生共享客户端、独立浏览器实例及另一条连接。取消时旧连接仍能回应，确认后旧连接断开，新协助只有受邀范围，人数为 1，全部断开、接待页隐藏、重新申请拒绝通过。未在真实 Windows 交互桌面注入输入。

### 剪贴板请求配对

2026-12-14｜F07、N11｜工作区增量，宿主 `npm test` 659 项及客户端 `npm run test:ui`、`npm run test:clipboard` 通过。两个独立回环插件使用内存剪贴板，Chromium 拦截本机 API，验证双向中文及 PNG、权限拒绝与无权操作、手动与自动分开、订阅去重、关闭与换端后才完成的异步读取无发送。12 次拉取和 12 次并发更新逐对核对二进制，带有效辅助块的 8 MiB PNG 逐字节一致，超一字节断开，边长 8193 拒绝，两次都未覆盖旧图。原生共享请求配对及边界检查通过，Android 与 WPF 构建成功。未接触实际剪贴板，待真机权限、系统回调及辅助通道联验。

## 双栈选路与媒体实测

2026-12-14｜N04、N06、D07｜master 工作区增量，Linux 隔离网。Relay 的 `npm test` 14 项、`npm run test:directory:interop`、`npm run test:directory:ipv6` 和 `npm run test:ipv6:original` 通过。真实 IPv6 UDP 映射、双网卡无路由候选跳过、错误证书指纹拒绝、选中 ULA 媒体地址、发现与四路回声通过。原厂服务由测试端代替，原始发现仍是 IPv4。

客户端 `npm run test:media:route -- --ipv6` 通过。WPF 接收器在 Linux 收到首包约 5035 ms、24 帧、138240 B 解码音频。Chromium 选中 IPv6 host/host，首帧回调 3134 ms，32 次回调，解码 39 帧，接收 89280 个音频样本，视频丢包计数 0。一次性命名空间使用合成画面与 440 Hz 音频。Linux 托管 HttpListener 直接绑定 IPv6 字面前缀返回 Invalid port in prefix，测试网页从私有 IPv4 加载，只有 WebSocket 升级经测试转接，音视频真实 IPv6 直达。未验证 Windows HTTP.sys、真机、多网关生产环境或 IPv6 TURN。

## 2026-12-14 P2.2 轮换、流量和撤权

- Relay 的 `npm test` 13 项通过。受控回环覆盖 TLS 与签名密钥不可复用、限制文件权限、删除和损坏后拒签、原子替换恢复、TURN 两次换钥、启动日志仅保留错误码、连接和字节分项限额与恢复。1.125 MiB 受控信令超限时两端回收，下一窗口可重连。拒绝文本帧且不向对端转发。
- Streamer 执行 `npm run build:browser-media` 后 Relay 执行 `npm run test:udp:original-gateway`。临时密钥、证书、运行中的真实签发端、网关及假原协议服务。旧钥、双公钥过渡、换签发端、只保留新钥均可建立。换回不再受信的旧签名、重复公钥、尾部损坏公钥文件均拒绝，恢复单个合法公钥后连接通过。权限降级回收五通道分别为反向 35 ms、带宿主监听的直接 8 ms、兼容签名续验 14218 ms。
- 仅为受控网络下的内部实现和复核。独立审计、真实异网、生产密钥托管与已分配 TURN 资源的外部回收仍待环境支持。

## 2026-12-14 N05、S14 会话媒体选路

- Linux 隔离网络命名空间、临时 coturn、真实 RemoteGamepad 插件、BrowserMedia 子进程、合成 320×180 H.264 和 440 Hz PCM。客户端执行 `npm run test:media:route`，用 VD_TEST_CHROMIUM、AASC_TURNSERVER 指定本地可执行文件。无实际桌面或声音采集。
- Chromium 直达、指定 UDP 中转、指定 TCP 中转、切回直达四轮分别显示 39、40、43、45 次画面回调，首次回调约 3456、2497、2744、3012 ms。独立连接的 selectedCandidatePairId 显示 host/host 或 relay/relay，relayProtocol 分别 udp、tcp。每轮均收到非零音频包与样本，旧 Peer 已关。快速切换受限，新连接复位。丢弃终端 UDP 后，取消未触发重试，下一次自动从直达经 UDP 尝试到 TCP 中转，首个回调 27435 ms，33 帧解码、26 次显示回调。
- 无窗口测试直接引用 WPF 的 PluginRemoteSession 和 RtcVideoReceiver，四轮各接收 24 份有效关键帧和至少 130560 字节非静音 PCM，首个 H264 样本 3939、2844、3433、2499 ms。接收样本、浏览器显示回调与显示器物理输出分开记录。WPF Release 构建成功，Windows 窗口、声卡及真实异网待验。

2026-12-14｜D04、D05、D12、C06｜宿主 `npm test` 636 项通过，`VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:shortcuts` 使用回环插件、两个编辑页及一个占用连接，验证筛选、排序、保存回显、移除、并发草稿、放弃、拒绝、限频和断开清除。原生共享编辑器校验、WPF 及 Android x64 独立版构建通过。回环夹具把实际执行替换成记录目标 id，仅核对 102 字节唤醒包。实际 Windows 启动、辅助主机转发、网卡开机尚未获验。

2026-12-14｜D08、D10、F11 插件协助｜`npm test` 宿主 614 项检查，`VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:assistance` 真实回环插件、假媒体后端、两个独立 Chromium 浏览器及原生共享客户端通过。拒绝离线、超时、过期申请复用、未批准输入、只凭回环及非本地管理身份，检查人数、范围、取消、同意、拒绝、逐个及全部断开、接待页切到后台中止协助。`test:ui` 及 WPF 构建通过。Android 被控端、真实 Windows 用户交互与共享指示待验。

2026-12-14｜F01–F06、N11｜`VD_TEST_CHROMIUM=/usr/bin/chromium npm run test:files` 通过。真实插件只监听回环，临时委派、假媒体后端和随机文件。原生共享调度器验证上传、空文件、暂停让位、重名、下载、拒绝保存与取消。Chromium 上传 2097153 字节，接收 1048577 字节并检查实际下载目录，摘要一致，暂停、恢复、取消、清除不损坏源，390/768/1280 宽度通过。流式哈希 12 组边界与 Node 一致。WPF 和 Android 模拟器独立版构建通过。Windows 对话框、真机存储权限、磁盘写满和真实音画冲突待验。

2026-12-14｜F01–F06、N11 · RemoteGamepad｜`npm test` 共通过 573 项检查。两个真实回环插件连接交替暂停及恢复 131073 字节文件，SHA-256 与逐字节核对一致。空文件、错误偏移与方向、越界、失效授权、目录链接、名称、同名、空间边界、8 个暂停位、1 GiB 预留限额、断开回收通过。测试使用私有临时目录，Windows 实际磁盘及用户界面待验。

## 2026-12-14 分项操作授权

2026-12-14｜P2.1–P2.2｜`npm test`（Streamer）共 469 项通过。使用一次性随机令牌和回环插件，验证只授媒体时禁用输入、剪贴板、配置、睡眠、监控、控制隧道与虚拟屏，二进制帧同样拒绝。权限变更主动断开，重新认证后可单独读取剪贴板。未保存测试令牌。Relay 的 `npm test` 11 项及 `npm run test:directory:interop` 通过，含签名私钥文件权限、符号链接拒绝、客户端显示权限与错误指纹。

## 2026-12-14 直接与反向撤权

- 工作区 P2 使用 `npm run build:browser-media`（Streamer）、`npm test` 和 `npm run test:udp:original-gateway`（Relay），.NET 10、独立网络命名空间、一次性证书、真实 Relay、插件和网关进程、回环假原协议端口。Relay 11 项通过，网关本地名单、无效挑战、跨连接重放、直接与反向、通道读写和半关闭通过。
- 先连接 Discovery 与四路 TCP，再把控制权降为仅目录。反向路径 20 ms、开通监听的直接信令 9 ms、旧签名模式一次合法续验后 14297 ms 断开。四路连接结束、五个本机端口可复用，未恢复控制权前重连失败。单次时长仅描述该环境。Windows 与手机仍待验证。

## 2026-12-14 内嵌网页

- 工作区 `npm test` 通过 448 项。MediaChecks 核对 HTTP 根页面有按键映射与原界面，没有残留占位标记、外部脚本或片段 URL，缓存同一份组装结果。客户端 Chromium 四视口与网页映射往返测试通过。未升级 61 上的现有版本。

## 2026-12-07 图片双向复制与 3 项服务端隧道健壮性修复

- 在 `192.168.1.39` 执行 `npm run build`（全部 7 个工程 `net471`/`net10.0` 0 错误）与 `DOTNET_ROLL_FORWARD=Major npm test`（共 **446 项检查**全部通过，新增 32-bit/24-bit DIB ↔ PNG 往返编解码与非法签名校验）。
- 范围说明：纯 C# `ClipboardImageCodec` 与插件协议已通过自动化验证；Windows 系统剪贴板 `CF_DIB`/`"PNG"` 实机读写与跨应用粘贴待打包部署实机验收。

## 2026-12-06 反向 Relay 快速重连控制连接保护

- 在 `192.168.1.39` 执行 `dotnet build tools/BrowserMedia/BrowserMedia.csproj -c Release`（0 警告 0 错误）与 `DOTNET_ROLL_FORWARD=Major npm test`（共 442 项检查全部通过）。

2026-12-06 WPF 反向 Relay 入口：`npm run build:browser-media` 成功；Relay `npm run test:udp:original-gateway` 验证服务器证书 SAN DNS 名称无需解析即可通过反向路径，错误 TLS 名称及指纹、错误 Host 和端口被拒绝，发现与四路 TCP 往返及释放通过。未在真实 Windows Streamer 或不同 NAT 实测。

## 2026-12-06 反向信令阶段

插件 `npm test` 通过 442 项，新增反向代理默认关闭、关闭时无凭据和未配置本机网关时拒绝启动。Relay 独立路由测试通过；`npm run test:udp:original-gateway` 在单个隔离网络命名空间验证真实 Relay、插件托管代理、客户端内层双向 TLS、五通道和在线撤销。尚未验证不同 NAT、真实原厂和公网部署。

## 2026-12-06 原协议聚合按需开通

Relay `npm run test:udp:original-worker` 验证发现、hello 后才开始监听四路假 TCP 的时序、拒绝 OPEN 之前业务数据、服务端首包在 READY 后送达和 FIN；`npm run test:udp:original-gateway` 串接真实 Relay、插件网关及共享客户端验证授权、五通道和异常清理。WPF/Android 各自构建成功。原厂真实发现、音画及跨 NAT 尚未验证。

## 2026-12-06 Relay 原协议连接授权

Relay `npm run test:udp:original-gateway` 在隔离网络中串接真实 Relay、插件托管的网关、WebRTC 工作进程和假原协议服务；通过短期授权、伪造签名、身份/目标/挑战不匹配、过期、跨连接重放、授权前发送业务命令、五通道以及断线释放验证。旧局域网证书模式同测。`npm test` 通过 439 项，`npm run build:media` 的 net471/net10.0 构建成功（后者有三条既有 Windows 平台 API 警告），BrowserMedia 构建成功；未验证公网、真实 Streamer、Android 和独立安全审计。

## 2026-12-06 原协议聚合宿主桥接原语

`npm test` 共 439 项通过，包含网关默认关闭与非法本地配置拒绝、四个回环假 TCP 服务的双向通道隔离、25,000 字节有界分段和顺序、背压、重复/未知/超限拒绝、UDP 发现报文往返、TCP 双方向半关闭、停止释放及回环试验入口的授权拒绝；`npm run build:media` 的 net471/net10.0 均成功。此为本机假服务测试，没有连接真实 Streamer、APK 或不同 NAT。

relay 子项目 `npm run test:udp:original-plugin` 在独立网络命名空间启动真实插件、工作进程和假原协议服务：校验回环免令牌、原厂账号名、外部 Origin、非回环均拒绝；回环令牌会话使用 38960/UDP 完成五通道、FIN、并发租约拒绝及停止后归还。`npm run test:udp:original-worker` 覆盖服务端主动创建通道、未知/无序客户端通道与非法帧拒绝。测试不代表公网信令或设备级认证已完成。

`npm run test:udp:original-gateway` 使用独立网络命名空间、临时证书和假原协议服务，验证插件托管网关、未登记/缺少客户端证书、错误服务端指纹、错误 Origin、非法 WebSocket 握手及无关命令拒绝，验证双向 TLS 信令、同一 38960/UDP 上的五通道、FIN、租约归还及插件停止关闭网关；额外验证信令突然断开后 TCP 连接关闭、租约归还和 UDP 端口重新绑定。未进行真实 Streamer、Android APK、双 NAT 或独立安全审计。

## 2026-12-06 局域网 STUN 配置

补充：真实 SIPSorcery 实验确认固定奇数端口无法绑定，配置层现在拒绝奇数；旧的奇数配置允许读取以便修正，不得推断已完成 Windows 端到端验收。

`npm test` 通过 408 项检查，覆盖配置的规范化、持久化、多客户端广播、拒绝公网地址、端口非法值及旧客户端更新兼容；`npm run build:media` 成功构建 net471/net10.0，BrowserMedia 单独构建通过。SIPSorcery 与本机 STUN 服务互通，实验验证单个 PeerConnection 可与 TCP 同号绑定，第二个 PeerConnection 争用被拒绝、关闭后释放；尚未对 Windows 宿主和远端播放器执行完整视频及跨 NAT 验证。

## 2026-12-06 绝对指针普通鼠标/Windows 触屏切换

- 在 `192.168.1.39` 执行 `npm run build`（`net471` + `net10.0` 全工程构建，`0` 错误）与 `npm test`（`HostTests` 全量通过）。
- 新增 `IHostPointerModeSettings` / `IHostPointerModeBackend` 与 `config.set(scope: "input.pointerMode")` 规范化持久化及广播；真实 Windows `IInputInjection.UseTouchInput(true/false)` 触屏手势表现待打包部署后实机验收。

## 2026-12-05 输入法转发容错、UIPI 回退与键盘长按支持

- 在 `192.168.1.39` 执行 `npm run build`（`net471` + `net10.0` 全工程构建，`0` 错误）与 `npm test`（`HostTests` 共通过 `400` 项检查，新增原协议已有按键槽位透传长按 `Pressed(2)` 标志验证）。
- `NativeMediaBackend.SendInput` 在 `KeyDown` 时为目标扫描码写入状态 `3`（`Down | Pressed`）并在投递后复位为 `1`；`TextInput` 在 `SendUnicodeText` 遇到 `Win32Exception`（如标准权限宿主向管理员窗口注入被 UIPI 拦截）时自动回退至临时剪贴板 + `SYSTEM` 级 `Ctrl+V` 并恢复原剪贴板；`RemoteGamepadPlugin` 在 `input.send` 遇到租约忙、`Win32Exception`、`TimeoutException` 或参数异常时返回 `operation.error` 而不断开 WebSocket 通道。
- `NativeMediaBackend.SendInput` 在 `KeyDown`/`KeyUp` 映射虚拟键时对扩展虚拟键（方向键 `37..40`、`PgUp/PgDn/End/Home/Ins/Del/Win/Apps/RCtrl/RAlt`）补齐 `0xE000` 扩展扫描码前缀；`npm run build`（`0` 错误）与 `npm test`（`HostTests` 400 项）全部通过。
- `61` 实机部署并核对 SHA-256（`Host` `771317a2d165`、`Sdk` `bc5b71eaa3c9`、`remote-gamepad.dll` `039a128cdc0f`），以管理员权限重启 `VirtualDesktop.Streamer.exe`，`38890/plugins` 三个插件均 `running: true`、`38960/` 返回 HTTP 200。

## 2026-12-05 文本复制、中文输入与用户名认证

- 在 `192.168.1.39` 执行 `npm run build`（含 `net471` 与 `net10.0` 全工程构建）`0` 错误通过，已重新嵌入最新版 `virtual-desktop-client/web/index.html`。
- `npm test`（`HostTests`）共通过 `399` 项检查：覆盖 `IHostAccountAuthentication`（忽略大小写且不放行 `38890` 管理认证）、`session.authenticate` 在 `38960` 接受已配置原协议用户名并拒绝未知用户名、`HostInputKind.TextInput` 参数校验与 UTF-16 中文/代理对保留，以及 `clipboard.get`/`clipboard.set`/`clipboard.subscribe` 主动推送、多订阅端同步广播与发送方防回声（未订阅连接握手顺序不变）。
- `61`（Windows 本机）实机部署与活体校验通过：`install-binaries-windows.ps1` 部署并确认 `gpu-encoder`/`plugin-dashboard`/`remote-gamepad` 均正常启用运行；实机补充 `http://+:38890/` 与 `http://+:38960/` 对 `STEAMDECK\as` 的 URL ACL 并以非管理员标准用户重启 `VirtualDesktop.Streamer.exe`（PID `15640`），确认 `38890`/`38960` 正常监听，连接 `http://127.0.0.1:38960/` 返回 200，连接 `ws://192.168.1.61:38960/session` 拒绝未配置用户名并接受真实 `StreamerSettings` 账号 `dwgx`（返回 `clipboard=true`、`textInput=true`），实机 `CF_UNICODETEXT` 剪贴板 `clipboard.set("61实机双向复制测试✅")` + `clipboard.get` 回读及原剪贴板恢复通过；真实桌面窗口 `SendInput(KEYEVENTF_UNICODE)` 与 WPF/Android 真机物理 IME 仍待交互式窗口实测。
- 范围说明：Linux 自测环境使用 `FakeBackend`，真实桌面窗口 `SendInput(KEYEVENTF_UNICODE)`（含 UAC/管理员窗口 UIPI 限制）待 Windows 交互界面实测验收。

## 2026-12-04 网页可变帧率兼容

`npm run test:browser-media` 35项通过：实际Opus编解码、有效采样时间与90kHz余数、36FPS长跨度不漂移、错误60FPS标称下按实际30FPS推进、两秒空档、同刻最小步长、倒退拒绝及新会话首帧。BrowserMedia/BrowserCore Release自包含发布成功，包 `b4ee4f5961f5` 含402文件、172264196字节。

客户端 `test:timestamps:browser` 使用产品实际FFmpeg参数封装100帧，约30/5/60FPS与两秒空档的DTS及完整严格解码检查通过。61原协议fMP4、RTC标准/low300、Compute fMP4/RTC共五组15秒短测均出画、正常推进时间、无应用级媒体错误；RTC三组零呈现丢弃，fMP4两组丢弃13/30帧。静态桌面和无活动音源，不作为游戏帧率、实际音频或长期性能验收。详细数据和环境重试见客户端self-test与 `artifacts/client-pacing-20261204/`。

withplugin/61逐项大小和SHA核对402文件及APK4，只切换插件两个工作进程路径、保留其他配置、恢复low300；WPF/Host/Server摘要未变，测试媒体进程退出。61无备份，101未唤醒；Android安装与实际MediaCodec播放尚未验收。

## 2026-12-03 采集帧序号控制

Release宿主、FrameSignals、补丁工具构建成功；Host 383项和WPF原生视频30项通过。新增用例覆盖重复序号、捕获代次、失败重试、关键帧、左右振动、带Point元数据、共享映射初始化/协议版本、未知来源降级、保活边界、旧宿主兼容及严格输入摘要。Linux既有首帧回收用例曾3秒超时，重试全套通过；未更改其测试期限。

采集补丁保留153808行原始元数据、34419个未改方法及全部资源，重复构建摘要一致：Server `0f19d2a2…`、发布器 `696fa71e…`。Streamer全量补丁身份及未改方法审计通过。Windows安装器Parser检查0错误；本轮61按无备份方式手动部署并核对摘要，未执行安装器的备份/回滚流程。

61 / 1280×800 / H.264：原厂30FPS，源813、提交813、检查1622、跳过809、编码失败0、未知信号0；客户端808完整帧/0切片，跨度26.82秒，呈现804帧、丢弃0，接收/呈现P50均34ms，音频正常。Compute30FPS源682次更新中观察680个不同身份并提交680帧，客户端667完整帧/22.24秒，P50 34ms，队列丢弃2帧；编码均成功。低变化桌面检查1378、提交134、跳过1244，仍有约4Hz桌面更新，因此未实测完全零更新条件下的保活，仅策略用例覆盖两秒边界。

重启、重连、捕获对象重建及原厂/Compute切换均恢复身份读取。插件点击实际进入设置并修改/恢复帧率；新增采集摘要仍被原先严格输入检查拒绝的问题已修复。游戏最终恢复全屏1280×800、60FPS及默认原厂编码。报告、日志位于 `artifacts/frame-sequence-20261203/reports/`，分发与61文件摘要一致性另行核对。外部原协议客户端、其他编码格式/捕获后端、UAC切换和长时功耗未作为本轮验收。

最终Release回归：60FPS设置下，可见WPF会话源864次更新/17.58秒，提交864次、跳过192/1056次；客户端855完整帧/17.41秒，呈现842、丢弃0，P50 19ms，最长约49ms，音频正常，未把输出固定在30FPS。另一轮WPF被遮挡时仍接收970完整帧/16.71秒，但呈现1帧且队列丢弃969，其 `passed=false` 不用于呈现验收；随后可见窗口复测通过。分发506个客户端运行文件及服务器文件摘要校验通过；61Host `65c779e6…`、Server `0f19d2a2…`、客户端 `66104fde99ef`。

## RTX2080Ti并行编码验收（2026-12-02）

- `npm run build:dx12-compute`：4354项CPU参考通过，并重建探针/原生DLL；`npm run test:gpu-encoder`：6项生命周期通过。
- Windows `npm run test:dx12-packet:windows -- -ProbeDirectory <候选> -OutputDirectory <报告> -FfmpegPath <原厂ffmpeg.exe> -Nvdec`：52组文件（各105轮、6帧严格解码）、9组内存（各105轮GPU/100轮CPU）、1026×4088边界105轮、片段容量与slice容量负例通过；三组720p/800p码流通过显式NVDEC逐像素校验。
- `npm run test:dx12-parallel:windows -- -BaselineDirectory <冻结基准> -CandidateDirectory <候选> -OutputDirectory <新报告> -Rounds 3`：101/2080Ti，三图案×两版本×三轮，各5预热100正式，共1890次编码；全部packet与CPU参考一致，A/B前6帧散列一致，空工作目录保持无文件；各轮p50改善且p95不退化超5%。
- 最终GPU着色器9个入口均显式编译，完整源码依赖入指纹；包内19文件/9CSO逐项校验，覆盖groupOffsets大写入口。分发清单和ZIP大小/SHA256一致。最后仅修正A/B脚本表格显示，将字典转换为PSCustomObject；已用真实结果验证显示，不改变测量数据或GPU代码。

原始结果位于`artifacts/codec-101/parallel-opt/reports/`；性能、限制和包版本见[任务报告](task/2026-12-02_RTX2080Ti编码并行优化.md)。本轮未重复解码器内部测试：解码源码未改，编码码流逐字节不变且另有实际NVDEC回归。

## 编解码联合修复（2026-12-02，101最终构建）

- CPU原4354项、90组解码参考（旧45+条带45，各6帧及4种截断）、4段实际NVENC参考通过；90组也经独立FFmpeg严格解码逐像素核验。反量化乘法前边界负例通过；CABAC level另有32767上限保护。
- 101编码52组文件用例，各105轮GPU/CPU码流比较及6帧软件严格解码；9组内存对照各105轮GPU、100轮CPU；1026×4088边界及容量溢出拒绝通过，无DEVICE_HUNG。共享纹理用例为合成上传，不是DXGI桌面。
- 自研压缩720p渐变/噪声与800p渐变各6帧，显式h264_cuvid/NVDEC输出与独立软件及重建参考完全一致。
- 四段真实NVENC（Main三段、Baseline一段）各6帧，Compute驻留/回读各5次预热+6次正式，共88次有效解码及4个GPU截断负例通过；NVDEC也与同一软件参考逐像素一致。最终带算术保护构建再次跑完四段。
- GPU旧45组首次Samples=6通过，条带45组首次Samples=1通过；最后带保护版本两套各Samples=1复测通过，每套540次有效解码及45个GPU截断负例。Samples=1仅验证正确性，不用于性能结论。
- 插件生命周期6项通过。最终显式编译编码8个、解码3个CSO并按源码指纹收集；正常编解码仅使用缓存或内存编译，计时循环不写媒体文件。

复现：先在子工程运行`npm run build:dx12-compute`、`npm run build:dx12-decode`及`npm run test:gpu-encoder`；Windows执行`npm run test:dx12-packet:windows -- -ProbeDirectory <编码工具> -OutputDirectory <报告> -FfmpegPath <原厂ffmpeg.exe>`。解码器工具目录执行：

```powershell
.\test-dx12-nvenc-decode-windows.ps1 -ProbeDirectory . -InputDirectory <四段NVENC目录> -OutputDirectory <新报告目录> -Samples 6
.\test-dx12-decode-windows.ps1 -ProbeDirectory . -Fixtures <旧45组目录> -OutputDirectory <旧回归报告> -Samples 1
.\test-dx12-decode-windows.ps1 -ProbeDirectory . -Fixtures <条带45组目录> -OutputDirectory <条带回归报告> -Samples 1
```

NVENC四段文件名与生成时profile保持在专用脚本中；NVDEC显式使用`-hwaccel cuda -hwaccel_output_format cuda -c:v h264_cuvid`，通过`hwdownload,format=nv12,format=yuv420p`输出I420，与独立软件解码按6帧长度及SHA256比较。自研三段也按同一方式对比。验证文件只在测试准备/结果核验阶段落盘，性能循环不写媒体。最终解码报告每段22次有效解码，原生DXGI失败不得计入通过。性能及完整范围见[任务报告](task/2026-12-02_Compute解码NVENC兼容修复.md)。

## NVENC兼容修复准备（2026-12-02）

- 四段NVENC原始输入已从101取回，使用现有FFmpeg trace_headers成功解析；三段Main熵标记1，一段Baseline熵标记0，均IDR I-slice、首宏块0、逐行及开启去块，包含SEI。
- 仅确认输入头部语法和修改方案；未修改解码器，未将兼容修复记为通过。后续验收覆盖四段原输入逐像素一致、原45组、CABAC/CAVLC边界/截断及101同码流性能。

## Compute直接解码NVENC输出（2026-12-02）

- 101现有Main三段：720p渐变、720p噪声、800p渐变；直接传入现有Compute解码EXE及先前验证的软件参考，均退出1且报SPS outside current encoder subset。
- 新增NVENC参数profile=baseline/coder=cavlc/g=1/bf=0，720p渐变6帧；编码成功，软件严格解码成功且输出8294400字节，Compute同样在SPS检查拒绝。
- 四段均未进入GpuDecoder，既不计为成功解码也不用于性能比较；输入SHA、参考SHA/大小及退出码保存在artifacts/codec-101/compute-decode-nvenc*.json。
- 只执行现有工具，未改实现，不重跑无关构建或既有45组矩阵；当前支持子集的既有正例结果保持独立。

## 101编解码对照（2026-12-02）

- WOL后SSH/ARP确认winblueg2、MAC30:9C:23:6D:0D:BE；工具包远端SHA-256与本地一致。
- 现有Compute工具三组混合编码+完整CPU对照，每组5预热100正式，packet比较通过；纯GPU封装共享纹理与buffer测试返回DEVICE_HUNG，失败报告保留，不列为通过。
- 现有test-dx12-decode-windows.ps1：45组/9450轮、45次GPU截断拒绝全部通过；另测720p渐变/噪声、800p渐变，各驻留/回读100正式帧，与参考像素一致。
- 原厂FFmpeg NVENC、NVDEC驻留和回读：三图案各3轮600帧，共27轮16200帧，退出码0且实际帧数正确；cuda输出格式核验。NVDEC三段共18帧I420与软件解码SHA-256及大小一致。
- 自研720p码流：CUVID失败并终止对应测试进程；原生H264+CUDA带xerror返回失败/0帧，含CUDA_ERROR_INVALID_VALUE及切片数警告。仅NVENC码流的NVDEC结果有效，不能作同码流速度比。
- 性能命令/报告：artifacts/codec-101/{ffbench.ps1,validation.ps1,decode-matrix.json,machine.json}；计时循环不写视频。未改代码，未重跑不相关宿主构建/回归。

## DXGI原厂编码接入与Compute解码（2026-12-02）

- `npm run test:gpu-encoder`：注册兼容、编码中撤销、旧会话失效、幂等关闭、异常清理；`npm test`当前249项通过。
- `npm run build:dx12-compute`：4354 CPU检查并构建原型、原生DLL、真实采集工具及解码能力探针。
- `npm run build:dx12-decode`：自动生成45组输入，CPU解码与独立FFmpeg逐像素比对，负例拒绝；不依赖旧artifacts输入。
- `npm run test:dx12-decode:windows -- -ProbeDirectory <目录> -Fixtures <生成目录> -OutputDirectory <报告目录>`：61的45组9450轮及45次GPU截断拒绝通过。大型720p/800p另做每组100帧计时；无专用硬件可用，报告不包含虚构硬件成绩。
- `npm run test:native-dxgi:windows -- -ProbeDirectory <目录> -OutputDirectory <报告目录> -ChangeDisplayModes`；增加`-Resize`测试分辨率。必须在交互桌面执行，测试自动恢复显示模式及鼠标；方向/尺寸两组各1000帧、2次重建通过。
- `test-gpu-encoder-bridge-windows.ps1`只验共享纹理/适配契约，不能冒充网络会话。`npm run test:gpu-encoder:stream`通过环境变量`VD_TEST_SOCKET`、`VD_TEST_TOKEN_FILE`、`VD_TEST_OUTPUT`选测试端与输出，收集60个完整fMP4片段；随后用FFmpeg严格解码，并以`dx12-decode/reference-test`核验自研子集像素。61已通过60帧原厂路径；停止后原厂120帧、活动会话撤销后71帧也通过严格解码。
- 原厂EXE补丁验证保留441289行元数据、129699个原方法体，未知输入哈希拒绝；只有对应1.34.19.0构建允许接入。完整头显、主屏跨适配器/热插拔及长时压力未覆盖，仍保留todo。


## DX12 Compute 计算原型（2026-12-01）

2026-12-01 实测通过：本地 4,211 项 CPU 参考检查，Windows 61 的 13 组 GPU 用例与 5 组错误输入用例。每组 5 轮预热 + 100 轮采样，全部逐项匹配，共 1,365 轮。真实适配器为 AMD Custom GPU 0405，Win10 19044，驱动 31.0.14033.2008，COMPUTE 队列与 cs_5_0；未启用软件回退。最小 I420 与系数导出也通过已知答案检查。

| 尺寸 | GPU颜色 p50/p95 ms | GPU变换 p50/p95 ms | 上传/提交/回读 p50/p95 ms |
| --- | --- | --- | --- |
| 1280×720 | 0.20068 / 0.45968 | 0.45828 / 0.48268 | 6.4015 / 7.6673 |
| 1280×800 | 0.18632 / 0.50960 | 0.50916 / 0.53544 | 6.4124 / 8.1340 |

CPU参考生成与逐项比较不计入墙钟样本；两类内核使用独立输入，不是完整编码流水线。GPU时间来自队列timestamp，墙钟包含上传内存复制、命令录制、提交、等待和两份结果回读。单次测试受机器并行负载影响，不代表持续串流性能或相对CPU编码的加速比。

实机覆盖黑白/原色/渐变/棋盘/固定噪声/混合色、2×2与非4/8倍数边界、正负极值残差；错误用例覆盖奇数/零/过大尺寸、无效适配器、缺失shader。5秒fence超时及设备移除报告已实现，但未人为制造GPU挂起或移除来实测。Windows PowerShell脚本使用UTF-8 BOM，并在失败时覆盖总报告为失败，避免残留成功报告误导。

本地报告：`artifacts/dx12-compute-61/reports/report.json`；远端独立目录：`D:/msys64/tmp/aasc-dx12-compute-20261201/`。未修改61的驱动、显示模式或现有Streamer插件。

运行 `npm run test:dx12-compute` 核验CPU参考，`npm run build:dx12-compute` 构建独立包，`npm run test:dx12-compute:windows` 执行实际GPU测试；参见 [原型伪代码](spec/dx12-compute-encoder.md)。

## 已有模块验证

2026-12-01 已完成：249 项工作区自测通过，net471/net10.0 构建通过；61 实机 10 次静态截图全部复用同一会话和缓存（本地采集/JPEG 8.6–13.2ms），8 次仅鼠标事件返回原桌面缓存，颜色变化正常替换像素；方向切换、1280×800→160×256 分辨率切换及恢复均产生新会话，方向/分辨率阶段 DXGI 与 GDI 对照逐像素一致。最终恢复1280×800并恢复前台游戏窗口和鼠标；实际WS连续15次截图正确返回来源/尺寸，动态稳定阶段约44.7–69.4ms（含JPEG及LAN，不是GPU耗时）。多物理显示器主屏切换未实测，由模拟状态机覆盖。

Windows交互桌面可运行 `npm run test:dxgi:windows -- -AssemblyPath <DLL> -OutputDirectory <目录> -ChangeDisplayModes`；开关允许临时切换方向/分辨率，结束自动恢复。测试报告 `artifacts/dxgi-cache-61/native/report.json`，协议报告 `artifacts/dxgi-cache-61/protocol-report.json`；首次试验发现仅鼠标首帧黑纹理，最终修复按元数据处理并通过复测。

2026-12-01：DXGI 旋转修复运行 `npm test`，218 项通过（含四种方向非对称 BGRA 样本及未知方向拒绝）；`npm run build:media` 的 net471/net10.0 构建通过。分发 DLL 与部署到 61 的上传文件 SHA-256 为 `abe5a59526a25c01bc06e00755929af25aefeef624b1ed178196fa30a1a47bb0`。61 静态桌面多次 DXGI 超时；触发桌面刷新后 DXGI 抓屏成功，与 GDI 同为 1280×800，画面方向和桌面内容一致。其他屏幕方向及切换场景仍待验证。

新增低带宽验证：`npm test` 当前169项；`npm run test:browser-media` 当前30项，涵盖48kbps Opus真实编解码、反馈节流/降码率/恢复上限/关键帧与非法数值、旧配置默认、配置广播与持久化、保持其他配置。`npm run test:webrtc:relay -- <本机IPv4> <报告路径>`启动5分钟自动退出的专用UDP限速器；仅测试时设置Windows环境VD_WEBRTC_BANDWIDTH_TEST=1及VD_WEBRTC_RELAY_SERVER/CLIENT，再运行test:webrtc:windows。测试将ICE强制经过限速器，并检查持续60秒真实浏览器解码增长、吞吐、音频能量、截图和重连；临时动画窗口自动退出。限速器将IP/UDP开销计入300,000字节/秒发送预算，不修改整机网络规则。最终实测已通过：60.098秒2013解码帧/1920×1080、音视频载荷144200字节/秒、播放推进60.09829秒；动态窗口1560次更新、零位移输入确认、非零音频、截图/重连。接收8个丢包仍持续出画，平均抖动缓冲约232ms，不等同端到端延迟；WPF原包与进程释放回归通过。新增VideoClock检查避免目标30fps与实际36fps不一致导致60秒时钟漂移，默认客户端构建及共享测试通过。历史WebRTC记录见下。

早期认证回归的 `npm test` 160 项通过：令牌短/长/UTF-8、错误值、重启读回、两文件失败恢复、跨会话配置广播、本机免令牌/读取限制及插件生命周期。Linux 不执行生产 AppDomain。

Windows `npm run test:authentication:windows -- -ReportPath <结果> -RestartStreamer` 在真实主域桥接设置 1/5000 字符及中文首尾空格，外部 Origin 强制认证，校验错误值、本机逐字读取、私有文件及实际重启；finally 恢复原用户 Token。报告只含长度、修订号和结果。101 实测通过，原 Token 已恢复。

`npm run test:web:streamer:windows -- <报告> <截图>` 在独立 Chromium 配置验证认证、状态、自动刷新、短/中文/1024 字符令牌保存、输入清空、无 storage 和退出，异常时经本机 WS 恢复原 Token。101 实测通过。Linux `test:web` 当前浏览器进程在导航/运行时退出，不能记为通过。

Windows 新 WPF 原生播放、正常退出和统一入口交接另见 [客户端自测](../../virtual-desktop-client/docs/self-test.md)。真实睡眠、WOL 网卡效果、物理手柄与完整原厂客户端兼容仍依赖硬件验收；一次 WOL 已恢复 101 端口连接，不能据此替代完整电源兼容矩阵。

三分钟刷新回归：scripts/dashboard-timer-probe.cjs 只在测试浏览器中记录实际 setTimeout，断言 180000ms 并主动触发原回调，检查真实 /plugins 响应和页脚文案；登录与手动刷新保持即时，退出取消定时器。生产页面不包含探针。


## WebRTC 分流

`npm test` 通过 163 项宿主检查，`npm run test:browser-media` 通过 19 项媒体检查；保留原 npm test 的 EXE 参数传递。新增缺组件/未建联 ICE 拒绝并保留原控制会话、PCM 跨块/Opus 实际编解码/重置与对齐、H264 SPS/SDP 编码族选择。`npm run test:browser-media -- <ws地址> <私有Token文件>` 额外运行真实网络 Peer，39→101 已经 UDP/DTLS/SRTP 收到20帧353655字节；首帧可解码为1920×1080 High H264。该网络测试证明传输，浏览器解码另测。

`npm run test:webrtc:windows -- <报告>` 在101实际默认图形环境通过：1920×1080、77帧解码、61632音频字节、Opus音频能量大于零、截图1920×1080、停止/重连/退出。会播放短暂低幅度音调；不把播放状态当作有声音的证据。首轮禁用GPU未提供High编码族，明确失败；未改写profile或重编码来隐藏差异。

网页结束后检查BrowserMedia进程为0，再运行原WPF包64129e6ed362，30帧/DXGI/退出码0通过，EXE0441d46b…c4e23a不变。未重新发布WPF或Android。更多浏览器/profile、RTCP PLI/IDR、弱网与长时音画同步另待验证；不以短测宣称端到端延迟数字。

## 原生控件与网页工作台

本轮UI无需更改Host/SDK/EXE或媒体编码参数；HostTests169项通过。客户端 `npm run test:ui` 验证四种布局尺寸、仅控制认证、配置/快照与输入释放，`test:unified:client:windows` 改为原生UIAutomation。`test:webrtc:windows` 使用新工具分组选择截图，继续实际H264/Opus、零位移输入、停止/重连及无Token持久化检查。新的测试记录以本次task/changelog为准，旧的WebView2统一页交接结果不作为新原生UI验收。

## 2026-11-27 单入口与单文件回归

网页`npm run test:ui`：四视口无页面溢出、单入口会话、认证、截图租约、工具切换、中心坐标点击、黑边不按下、越界拖动释放通过。Windows test-unified-client-windows.ps1：单文件真实认证、监控、截图、视频/停止保留控制通过；--native-test：30帧1920×1080、DXGI、音频、退出0。test-webrtc-windows.cjs：真实H264/Opus非零能量、输入确认、截图和重连通过。Host169项通过。清理后再次原生播放通过。Android构建、v3签名校验通过，实体手机操作尚未验证。报告位于Streamer artifacts/singlefile-*.json与客户端artifacts/ui-review/，不纳入Git。

- Windows `test-unified-client-windows.ps1` 增加 Address/Port 与 InputProbe 参数；隔离模式只允许 192.168.1.39:38961，使用客户端的 native-input-probe.cs。具体运行方法、49 项坐标单测与消息检查见 virtual-desktop-client/docs/self-test.md。实际接收与消息生成分开验证，正式播放仍使用原生协议。

### 2026-11-27 整个 AASC 目录迁移验收

- 15 文件 SHA-256、目录集合、Junction 目标与跨联接读写均通过；用户级和宿主子进程 VD_PLUGIN_HOME 均为 D 盘真实路径。
- 两插件 enabled/running 且无错误；39 到 101 管理 API/客户端网页均 200。
- 通过旧 LocalAppData 路径读取令牌，原生 WPF 30 帧、1920×1080、DXGI/音频均通过。
- 校验后备份删除成功，客户端重新打开。报告位于忽略目录 artifacts/aasc-migration-result.json、aasc-migration-verified.json、aasc-migration-playback.json，不提交运行数据。

### 2026-11-27 Tools 无联接迁移

- 实机复制校验 2962 文件、1280933258 字节，核对源/目标 SHA-256 后精确删除旧文件。
- 两个桌面快捷方式、插件 JSON 的四个路径、四条防火墙程序过滤器已切换；部署脚本无 AASC-Tools 默认引用，四个 PowerShell 脚本语法通过，package.json 解析通过。
- 原生视频 1920×1080、30 帧、DXGI 与音频通过；WebRTC 1920×1080、36 解码帧、音视频包丢失 0、控制与截图通过。
- WebRTC npm 调用完成后，PowerShell 将 npm notice 误判为错误；保留原失败包装报告和通过的媒体报告，另行只读复核最终状态，不重复媒体测试。报告位于 Streamer artifacts/tools-*.json，不提交运行数据。

### 2026-11-28 listen-address/port 与全网卡

- `npm run build` 通过；`npm test` 198 项通过，增加 ListenerChecks：新旧字段、序列化、端口边界、全网卡许可、认证更新、真实通配监听和伪造 Host 拒绝。部署候选重复同一198项检查通过。
- Windows 实际安装 Host/SDK/RemoteGamepad，EXE 摘要保持；默认38890及临时39891各15项本机/LAN认证通过，恢复38890。修改/恢复令牌并重启后listen-address与port保留，无prefix，原令牌保持。
- 192.168.1.101 与127.0.0.1分别原生1920×1080、至少30帧、DXGI/音频通过；两条路径分别WebRTC音视频/控制/截图通过。
- 39跨机缺失/错误令牌401，正确令牌200，网页200。无第二块实体网卡热插拔实测，通配注册与不同本地地址路径已覆盖。
- 证据保存在忽略目录artifacts/listen-*.json，候选管理逻辑基线及文件摘要见listen-release/source-audit.json。未将尚未完成的完整插件包API混入候选部署。

## 2026-11-30 主目录联接兼容

`npm test` 和兼容候选 HostTests 各通过 204 项。新增根目录联接、祖先联接、缺失目录、配置读写、非法文件根路径与上传检查；保留上传文件链接拒绝回归。Windows .61 独立加载发布 net471 DLL，默认联接解析、缺失子目录解析、物理根校验、原始链接拒绝四项通过。未做新版完整 Streamer 启动验收；HTTP 监听授权仍待处理。

## DX12共享纹理与I_PCM码流基线（2026-12-01）

2026-12-01 第二阶段实测通过：4,225项CPU参考/位流边界检查；61通过26组GPU用例（13组buffer静态+13组共享纹理交替），每组105轮，共2,730轮逐项一致，另有8组错误输入用例。共享模式在同一AMD Custom GPU 0405上使用Device5/Context4、两个共享fence及BGRA纹理，未进行D3D11→D3D12交接的CPU像素回读。

输出5段H.264 Constrained Baseline I_PCM码流，尺寸为2×2、6×10、18×34、1280×720、1280×800，各6帧。61便携FFmpeg master与本机FFmpeg 9.0.1均严格解码通过，像素逐字节等于CPU参考；BT.709 limited-range/居中色度、SPS裁剪、逐行33.333ms帧时长均核验。额外CPU码流用例覆盖全0/全255 PCM的防竞争字节；截断码流被严格解码拒绝。短裸码流的ffprobe汇总帧率会受探测影响，验收依据VUI及每帧duration，不能仅取r_frame_rate。

| 共享模式尺寸 | GPU颜色 p50/p95 ms | GPU变换 p50/p95 ms | 合成上传/同步/回读 p50/p95 ms | CPU组码流及文件写入 p50/p95 ms |
| --- | --- | --- | --- | --- |
| 1280×720 | 0.14916 / 0.43696 | 0.46816 / 0.48572 | 6.2899 / 8.1891 | 23.2532 / 23.5614 |
| 1280×800 | 0.16284 / 0.48856 | 0.51904 / 0.54360 | 6.4871 / 8.5859 | 26.1435 / 28.0105 |

前3列各100个正式样本，最后一列只有输出码流的6个样本，含CPU参考I420文件写入；不能相加这些分位数作为端到端延迟。720p/800p的6帧文件分别8,337,686/9,264,086字节，I_PCM没有压缩收益。变换内核仍是独立验证，不参与当前I_PCM码流。合成帧仍有CPU→D3D11上传；实际DXGI采集、帧流水线并发、设备移除/挂起，以及压缩算法未在本阶段验收。

报告位于 `artifacts/dx12-shared-61/reports/report.json` 与 `decode-report.json`，CPU码流用例见 `artifacts/dx12-h264-fixtures/`。远端目录为 `D:/msys64/tmp/aasc-dx12-shared-20261201/`；原Streamer/插件/驱动及显示模式未变。

命令：`test:dx12-h264` 生成CPU夹具并严格解码，`test:dx12-compute:windows -- -FfmpegPath <ffmpeg.exe>` 验证GPU与目标机解码，`test:dx12-h264:decode -- <下载报告目录>` 复核实际GPU输出。

## 2026-12-01 DX12帧内压缩

- `build:dx12-compute`：4,337项检查通过。
- `test:dx12-intra`：45组/270帧，QP 0/12/26/40/51，严格解码逐字节匹配重建；损坏码流被拒绝。
- 61完整Windows测试：45组GPU共4,725轮一致、10组错误输入、24段严格解码（19段压缩、5段I_PCM）。
- 同24段GPU码流在Linux `test:dx12-h264:decode` 再验通过；CAVLC/位流性能优化前后SHA-256均相同。
- 720p渐变QP26：633707字节/6帧，I_PCM 8337686字节，PSNR 45.45dB；GPU帧内核p50 4.46ms，CPU封装及写盘17.77ms。720p噪声CPU仍71.97ms，不宣称稳定实时串流。
- 报告：`artifacts/dx12-intra-61/reports/{report,decode-report}.json`。分发7项manifest文件大小/SHA-256已核对，UTF-8 BOM/CRLF `changlog.txt`已更新。
- 标量与HLSL共用算术源；独立规范验收由FFmpeg完成。真实DXGI输入、P帧、码率控制及游戏并行未在本阶段验收。

## 2026-12-01 DX12内存编码与CPU耗时对照

- `build:dx12-compute`：4,347项检查，非法sink/路径/CPU组合与默认模式兼容通过。
- 61：45组原有GPU+4组内存/CPU，5,145轮GPU一致；15组错误输入、24段严格解码通过。
- 4组内存模式各100正式帧+5预热，完整CPU从BGRA重新编码与GPU packet一致；前6帧SHA-256/大小与文件一致；空工作目录无文件。24段文件与前版已双平台严格解码的输出SHA-256一致。
- 分段指标样本数/非负值、同轮总时长、file/null网络字段检查通过；CPU单线程完整编码p50：720p渐变56.49ms、噪声89.15ms、800p渐变62.67ms；对应GPU+CPU封装路径27.15/63.46/29.94ms，均无文件IO。
- 报告：`artifacts/dx12-memory-61/reports/report.json`、`unchanged-bitstreams.json`、`../cpu-info.json`。已核验分发7项manifest文件，更新README/changlog.txt。
- 网络未连接、真实DXGI未接入；文件flush非物理落盘保证，CPU结果不代表通用优化编码器。

## DX12 GPU码流封装自测

- `npm run test:dx12-compute`：包含GPU/packet参数合法组合和拒绝用例。
- `npm run test:dx12-packet:windows -- -FfmpegPath <ffmpeg.exe>`：显式构建8个CSO，45组QP×图案完整GPU校验，4组边缘尺寸packet校验，3组大图packet校验；每组105轮CPU/GPU字节比较，52段六帧码流严格解码并核对重建像素、元数据、时序和SHA。
- 720p渐变/噪声及800p渐变分别执行gpu-packet、gpu-full、cpu-full内存对照，5预热100正式，无媒体文件，完整CPU参考逐帧比对；验证计时字段和同帧合计。
- 接近像素上限的1026×4088额外验证65组前缀扫描与边缘填充；临时着色器副本将首帧容量限制为8字节，必须报告GPU packet bounds失败；源码指纹改变使旧CSO不可用。生产源码和分发文件不受注入影响。
- 既有 `test:dx12-compute:windows` 验证CPU封装、I_PCM和参数失败兼容。

最终回归：旧45组GPU+4组内存、15组负例及24段独立解码通过；本机FFmpeg 9.0.1另行复核GPU生成的52段码流，全部重建像素一致，截断负例拒绝。分发18项清单资源SHA-256及大小一致。

### 101虚拟屏真实采集（2026-12-02）

- GameViewer DISPLAY5，2400×1080，RTX2080Ti：真实首帧和缓存短测通过；命名管道内存6帧码流由h264及h264_cuvid解码，逐帧像素哈希一致，媒体写盘0。
- test-native-dxgi-windows.ps1两轮1000帧均因ACCESS_LOST重建累计上限失败，未记为通过；独立DXGI探针也复现。持续恢复方案待确认与实现。
- 报告：artifacts/codec-101/firstframe-repair/；未测试61或替换原厂在线编码器。

## 2026-12-02 原厂vdvmd实机验证

101交互会话通过IServiceManager.Connect使原厂服务创建Server，IVirtualMonitor.Add返回true。活动输出DISPLAY37、Root\vdvmd、LNX0000/Linux FHD，DXGI仍由RTX2080Ti适配器0采集。2560×1440持续1000帧通过，fresh=2、cached=1003、pointerEvents=299、rebuilds=0，编码p50/p95=29.9879/35.8775ms（计数含5预热，分位数仅1000正式帧）。原始测试因探针DPI非感知得到2048×1152而失败；设置仅测试子进程HIGHDPIAWARE并读取物理模式后通过，尚未修改生产探针。

真实DXGI→自研编码→内存管道→h264/h264_cuvid各6帧，像素哈希全部相同，3697120字节码流没有媒体文件写入。先前临时NVDEC脚本逻辑尺寸读取导致管道连接超时，改用物理模式后通过。当前屏已按用户要求设置1920×1080/60Hz。报告归档artifacts/codec-101/vendor-monitor/，保留失败记录。上述是手动原厂Add测试，自动无屏兜底和插件控制接口另见virtual-monitor-control设计/伪代码，尚未实现；模式切换、重启和原厂会话自研编码接入均未据此验收。

- 1080p补测：1920×1080、60Hz，1000正式+5预热通过；p50/p95=20.2853/20.4652ms，fresh=2/cached=1003/pointerEvents=206/rebuilds=0。临时任务AascVendorMonitor20261202已注销，保留原厂虚拟屏和用户Streamer；报告vendor-monitor/native-1080。

## 插件原厂虚拟屏控制（2026-12-02）

`npm test`共280项通过：已有实体/GameViewer/Oray输出复用、强制无头路径不算有效屏、无屏创建幂等、并发串行、未知拓扑拒绝、服务故障、服务连接自动建屏不重复Add、归属冲突、仅回收自建兜底屏、手动模式排队后复核、权限撤销、认证拒绝和双客户端配置广播。

`npm run test:virtual-monitor:windows -- -AssemblyDirectory <三DLL目录> -ReportPath <JSON> [-Cycle]`测试真实Windows后端及隔离WS；Cycle要求开始无有效屏，会创建/改尺寸/移除/重建。目录需含Aasc.Streamer.Plugin.Sdk.dll、Aasc.Streamer.Plugin.Host.dll、Aasc.Streamer.Plugin.RemoteGamepad.dll。

`npm run test:virtual-monitor:installed -- -PluginHome <数据目录> -ReportPath <JSON>`验证实际宿主，读取本机令牌但不输出，设置auto/1920×1080并验证已有输出复用和非自建目标删除拒绝。101和61均通过；101额外真实Cycle、1000帧1080p DXGI/Compute及6帧内存NVDEC对照通过。报告在artifacts/virtual-monitor-verification-20261202。GameViewer热插拔/整机重启和原厂头显编码接入不在本次通过范围。

## 分发后DXGI再次实测（2026-12-02）

101 RTX2080Ti / DISPLAY49 / 1920×1080：test:dxgi:windows与test:native-dxgi:windows均退出0。已安装插件DLL冷启动直接dxgi 163.8802ms；静态缓存10/10，7.2011–7.8255ms；内容更新哈希变化、仅鼠标更新8/8且全程同一会话。原生1000帧p50/p95 16.9909/24.6461ms、重建0、fresh1/cached1004/pointer203，计数含5预热。未改显示模式；媒体文件0；完整报告artifacts/dxgi-retest-20261202。

## 编码/硬件解码复测（2026-12-02）

仅192.168.1.101：Ryzen 5 5500（6核12线程）/ RTX2080Ti / 驱动591.86。三种确定性输入：720p渐变、720p噪声、1080p渐变；原色与反色交替，QP26、全I帧。每种Compute/CPU测试3轮，每轮5预热+100正式；GPU逐帧码流与完整CPU参考一致。CPU为自研单线程参考，不代表x264/OpenH264性能。NVENC使用h264_nvenc/p1/ull/constqp26/g1/bf0/lookahead0，每种3轮×600帧；NVDEC用h264_cuvid/cuda，分别GPU驻留及hwdownload到NV12，各3轮×600帧。各路径依次运行，不并发争抢GPU。

表中单位ms/帧，取三轮结果中位数。Compute/CPU是单帧P50，NVENC/NVDEC是进程完整墙钟时间除600（含启动、管道传输），表示批量吞吐摊销而非单帧延迟。Compute/CPU从BGRA输入计入色彩转换，NVENC从等价I420输入开始；不能宣称同路径、同画质或同码率的严格延迟倍数。输入生成在计时前完成，720p两组与已有原始I420逐字节SHA校验一致。

| 输入 | Compute P50 | CPU参考 P50 | NVENC批次均值 | NVDEC留GPU批次均值 | NVDEC回读批次均值 |
|---|---:|---:|---:|---:|---:|
| gradient-720p | 8.1874 | 18.2451 | 0.9284 | 0.8205 | 0.8278 |
| noise-720p | 27.1115 | 44.3664 | 4.6457 | 5.1795 | 5.2114 |
| gradient-1080p | 17.1712 | 42.2948 | 1.7061 | 1.4846 | 1.4873 |

9轮Compute/CPU共900正式帧逐帧码流一致（另45预热GPU packet比较）；27轮硬件性能测试均得到600帧且退出0。新NVENC三组各6帧，及当前Compute输出SHA匹配的720p两组既有码流各6帧，分别用软件h264与NVDEC解码，5组共30帧像素哈希一致。旧Compute样本先比对本轮firstSixSha256，避免把旧版本码流测试算到新版本。1080p Compute本轮验证CPU/GPU码流一致，未另导出该合成码流给NVDEC；前次真实DXGI1080p→NVDEC验证单独保留。报告及临时基准脚本在artifacts/codec-retest-20261202，不提交生成物；媒体写盘0，临时任务AascCodecRetest20261202已注销。本次没有修改生产代码、重启宿主或测试61。

## 61 Compute只读检查（2026-12-02）

61只读核查：实际宿主/plugins返回gpu-encoder installed/enabled/running=true、error=null，版本1.0.0-ea515254a1d3；current.json一致，原生DLL SHA256=522f283abde27d24f06c4eb3759e174085b58059be29dd8debab3b47793767ac。历史plugin-encoder.log记录1280×800的AASC d3d12-compute会话及first plugin frame submitted to native transport；也存在一次ObjectDisposedException后的原厂编码器重建记录。当前插件运行不等于当前正在编码，历史首帧提交不等于接收端长时播放验收；本次未启动编码或性能测试、未改61配置。

## 码率控制待实现验收（2026-12-02）

计划仅101覆盖固定QP兼容、动态QP的CPU/NVDEC一致性、静态/噪声/场景切换、码率阶跃、时间异常和QP饱和。记录滚动1秒/5秒码率、缓冲越界、最大帧、QP与额外耗时，区分目标可达和不可达；这是计划，尚未执行。

## WebRTC直接源待验证范围（2026-12-02）

本轮仅静态核查NativeVideoBridge→fMP4→BrowserPeer现有路径与BGRA8→4:2:0格式。直接DXGI/Compute路径尚未接入；未来需在101验证浏览器协商/解码、帧时序、音画同步、断线停止重连、码率反馈及原厂视频会话未启动，不把既有NVDEC探针成功等同于浏览器端验收。

## 非WebRTC视频路径静态核查（2026-12-02）

核对RemoteGamepadPlugin的video.start/BinaryAsync、NativeVideoBridge帧映射、WPF PluginSessionClient与NativePlayback接收解析。证实现有WebSocket/fMP4代码路径；本轮未新增实机播放测试，不将AnnexB/WebTransport等候选方案列为已通过。

### 直接DXGI/Compute双传输验证（2026-12-02）

- npm test：295项；test:browser-media：30项；build:dx12-compute：4358项CPU参考；test:gpu-encoder包含桌面租约撤销、在途等待、过期代理和幂等关闭。
- test:direct:ws：参数为URL、令牌文件、报告文件、FFmpeg路径；默认Compute/60秒，双解码器仅消费stdin，逐帧像素哈希一致。VD_DIRECT_SOURCE=native与VD_DIRECT_SECONDS=5只测旧来源解码连通性，并单独保留pixelsMatch。
- test:direct:rtc：参数为浏览器CDP URL、页面URL、令牌文件、报告文件；真实浏览器60秒及10次启停。VD_DIRECT_MODE_TEST=1检查虚拟屏720p/原尺寸切换并finally恢复；VD_DIRECT_SMOKE=1仅基本连接，不作性能压测。
- 101：WS2046帧、RTC1450新增帧/60秒、10重启和mode重建通过；WPF30帧DXGI输出；音频能量非零。61：1280×800基本WS与RTC连接通过，不报告性能。
- 低码率饱和和原厂来源像素哈希差异是已记录限制，不能把解码成功写成严格带宽达标或所有来源逐像素一致。媒体文件0，原始报告在artifacts/direct-stream-verification-20261202。

## 缩放验收结果（2026-12-02）

- 本地313项Host检查、30项BrowserMedia检查、4372项CPU参考及GPU提供者生命周期套件通过；生产net471与Windows原生DLL构建通过。
- 101/2080Ti：48组GPU/CPU颜色像素及H264完整packet对照一致，覆盖gradient/checker/noise/mixed、四方向、原尺寸/2倍/1.5倍缩小；同一原生进程8次不同尺寸创建/读取/销毁通过。
- WS和WebRTC全部7档实际输出尺寸通过；WS每档5秒，NVDEC和软件解码逐像素一致。720p WS 60.000秒2474帧硬软解码一致；RTC 60.036秒1466帧，10次启停通过。显示模式720p→1080p时输出均限制为720p，generation从3变4且持续解码。
- 固定1920×1080桌面图、QP26、每档100帧：source与1080p编码字节完全相同；900p/720p/540p/360p分别减少29.1%/49.3%/64.6%/79.0%；custom 1024×768边界输出1024×576，减少60.5%。这不是网络吞吐或任意游戏画面的保证值；原始P50/P95保存在native-matrix.json，单轮数据不推断稳定加速倍数。
- 初次连续重连遇到DuplicateOutput E_ACCESSDENIED，增加100ms间隔、最多30次重试后完成上述逐档和重连测试；没有提升权限或回退采集来源。初次测试脚本UTF-8无BOM导致Windows PowerShell解析错误，已修复并重跑。最终48组对照还包含非整数缩放比例。
- 101和61均部署GPU包1.0.0-ef976a6604c1，Host/SDK与RemoteGamepad文件摘要验证；61仅功能检查，WS与RTC均1152×720，RTC18个解码帧，未测性能。
- 分发withplugin同步Host/SDK、RemoteGamepad、GPU包、原生工具/着色器与changlog.txt；生产视频不写盘。报告目录artifacts/scale-verification-20261202。

限制：低带宽720p复杂桌面在QP51仍约5.75Mbps编码产码率，高于1.5Mbps视频目标；未实现P帧、硬限速、自适应切档或光标形状合成。无人工AV同步/画质主观评分，RTC本次静音桌面的音频能量为0，不能据此宣称已测听感。原厂native视频来源不应用缩放配置。

## 三端 Compute 设置与播放（2026-12-02）

- 客户端 `npm run test:video-options`：27 项；`test:native`：10 项；`test:ui`：会话与4视口、七档配置和非法宽高通过。服务端 `npm test`：315 项，包含 Compute WS 带宽传递及 MIME 在初始化段之前。
- 101/RTX 2080 Ti：WPF UIAutomation 验证非法自定义拒绝、权威保存、720p 播放、保存不停止当前画面、重开540p、停止与断开；测试结束恢复宿主配置和本地设备记录。
- 网页 `test:encoding:browser` 使用101实际部署页面，逐档保存/重开并核验实际解码宽高；`VD_HOLD_SECONDS=60` 验证720p持续播放，记录总帧与丢帧，不能只用媒体时间当呈现结果。报告位于客户端 artifacts/client-controls-20261202。
- WPF 包6fa1d1c69313、Android APK0.3/versionCode3、GPU包1.0.0-1e86158c65f3及网页插件已分发到withplugin与101/61。61仅部署/摘要及运行状态检查，不测GPU性能。宿主EXE未修改。
- Android构建0错误、5项已有API弃用警告，v3签名验证通过，APK SHA-256：b90613c20e858e7fb2d5c45ed637f1592027eff994d726acff580664b218a333。用户明确只构建，不安装、不切换手机ASR应用，因此MediaCodec、旋转、后台返回及实际音频/输入仍待实机验收。

101/RTX 2080 Ti 实际部署页面七档播放/重开通过：WebRTC 720p 连续 60.028 秒、1458 帧、0 丢帧；fMP4 连续 60.725 秒、1463 总帧、79 丢帧、1384 实际呈现帧。fMP4 使用 D3D11VideoDecoder，起播/低缓存保护保留约250ms余量；该缓冲目标不是测得的端到端延迟。

最终网页低缓存保护更新后，再次在已部署页面完成 WebRTC 七档短回归，全部通过并恢复原配置；60秒统计来自上述独立持续播放轮次。

## 2026-12-02 Compute 周期卡顿回归

`npm test` 321 项通过。VirtualMonitorChecks 注入阻塞的稳定性等待，验证同代理 GetCapabilities 不等待该慢调用、Dispose 等待在途操作、关闭后拒绝新显示操作；覆盖与桌面读取共用 gate 的并发契约。DirectVideoChecks 校验连续解码时间、非均匀间隔/跳帧时长及大负载分配量。

实机 101 / RTX 2080Ti：WPF Compute 720p、fMP4 与 WebRTC 各 120 秒，换宿主前各 48/46 次 >500ms 接收间隔，换后两路 >100ms 均 0，实际呈现最大 51.45/51.10ms。所有统计是本地阶段间隔，不是端到端延迟；native 基线为1080p，未作同分辨率速度比较。原始报告保存在客户端 artifacts/pacing-20261202，不提交构建产物。


## 2026-12-03 原协议开关

335项Host检查通过，新增旧配置缺字段true、显式false持久化、不受mediaSource修改影响、状态快照隔离、初始化补发、多控制端广播、缺失布尔拒绝。61实际Compute/原厂会话均有画面/音频，编码器日志与状态一致；开关恢复true。原协议调用平均21.7ms含纹理同步，客户端两轮软件解码。Windows生产Host/SDK/RemoteGamepad构建及运行通过，101保持睡眠。


## 2026-12-03 Compute同步回读

`npm run test:dx12-compute`：4391项；`npm test`：335项；`npm run test:gpu-encoder`：编码与桌面会话撤销/释放通过。`build:dx12-probe`、`build:dx12-native`、`build:gpu-encoder`构建通过。

`npm run test:dx12-sync:windows -- -ProbeDirectory <候选> -FfmpegPath <原厂ffmpeg.exe> -OutputDirectory <报告>`覆盖正常/旧模式/强制补拷贝、同会话噪声突增、三轮交替性能对照；`-BoundsOnly`可独立验证两种容量故障。24组共2520帧码流与CPU参考一致，400帧严格解码I420摘要一致，2种容量故障拒绝；视频只走内存/管道。Windows PowerShell 5脚本使用UTF-8 BOM，修复初次测试注释编码导致解码器未启动的问题，失败轮不计入结果。

61原协议1280×800/QP26新旧各60秒：调用20.6619→20.3291ms，接收P50/P95均34/35ms、呈现34/36ms，>100ms均0；原厂开关15秒及Compute WebRTC/fMP4各20秒通过。报告artifacts/sync-20261203，测试只在61，未唤醒101。此轮验证同步改造和兼容性，不代表原协议已达60FPS，也未做物理热插拔/强制移除显卡验证。

## 2026-12-03 原协议默认原厂回归

完成验证：Host 335 项、客户端设置 34 项、Host/SDK/RemoteGamepad 与 WPF 构建通过。61 新版 WPF 0cb22e9adb01 原协议15秒播放767帧，1280×800，接收/呈现 P50=17ms、P95=19ms，>100ms=0；状态 nativeComputeEnabled=false、lastEncoder=native。Host/SDK/RemoteGamepad 及 WPF 已更新61和分发目录并逐文件校验，原厂EXE不变，101保持睡眠。报告 artifacts/vendor-default-20261203。

覆盖新配置、缺字段旧配置、显式true/false跨实例保留、初始化广播、客户端权威值及断线重置。原协议实机报告采用15秒短测，不替代长时性能基准。

2026-12-03：`npm test` 通过 344 项，包含模拟首次输入初始化阻塞、排队点击的投递间隔及请求 ID、断线释放、原协议指针拖动和多按钮；`npm run build:media` 的 net471/net10.0 均成功。61 热更新插件后实测冷启动连续鼠标消息的回执时间约为 1301/1361/1485ms；测试期间游戏画面发生额外切换，未单独确认目标控件响应。原协议 Client.Core 工作进程未更新，视频输入实机验证待进行。
## 安全桌面截图

运行 `npm run build:media`、`npm run build:secure-capture` 和 `npm test`，覆盖模式/画质、受限管道请求、超限和截断响应、桌面代次与缓存清理。Windows 61 验收：指定账户以标准权限调用，GDI/DXGI 普通桌面均有 JPEG；触发 UAC 后通过已认证的插件 WebSocket 分别取得确认框；关闭弹窗后两种方式恢复；非活动控制台会话请求被拒绝。未做长时间负载或其他远程桌面会话测试。


## 原协议与插件输入共存（验证中）

2026-12-03：`npm test` 通过 357 项，覆盖键盘去重、槽位溢出、鼠标、手柄、输入副本、清理及无帧超时；Release 宿主构建无警告，版本固定的补丁完整性审计通过。61 已部署，所有插件启动正常，空闲会话 F24 按下与松开收到接受回执。原协议连接中插件 F24 按下经 Windows GetAsyncKeyState 检测，按下/释放收到接受回执；随后通过 GDI 获取 UAC 画面，插件点击“否”后截图确认弹窗关闭、恢复普通桌面，原协议连接保持。原协议按键保持、滚轮、相对移动及连接切换长测尚未验证；回执本身不证明游戏或弹窗响应。

## 原协议有效帧率调查

2026-12-03：只读检查指定版本 Streamer/Server 调用链；61 通过已认证的遥测连续观察约 10 秒，前台为 explorer 且 FPS 为 null，原厂编码日志显示选择 native。尚未在限定游戏帧率下测量原协议输出，也没有自动上限可验收；无代码部署或服务重启。

随后在61将Endfield临时设为30 FPS：前台RTSS约29.6–30.1 FPS；同机原协议WPF 25秒接收1361视频样本，P50/P95间隔17/23ms。客户端接收统计混合整帧与切片，未区分事件类型；前几秒客户端在前台、其余时间切回游戏，游戏遮挡播放器使呈现计数无效。独立桌面DXGI采样在LSFG状态及关闭状态各约30次/秒，但采样进程曾抢占焦点，不能据此判定实际插帧结果；PresentMon 报告大量 ETW 丢失，输出不可用。游戏已恢复全屏、1280×800、60 FPS。尚无可验收的自动限帧。

## 2026-12-14 · P3.2 受控回退

基线 cf0e97cbe 加本工作区改动。Linux 用户、PID 与网络命名空间隔离，SIPSorcery 10.0.17，临时 coturn 4.19.0。Streamer 执行 `npm run build:browser-media`，Relay 的 `npm test` 11 项通过。设置 AASC_TURNSERVER 为本机 coturn 可执行文件后，在 Relay 运行下列脚本。

| 命令 | 实测证据 |
| --- | --- |
| npm run test:udp:original-nat | 允许回退但未申请中转，选中宿主外侧 10.254.0.2:38960 |
| npm run test:udp:original-turn | 阻断直连后重建认证路由，选中 TURN/UDP，双方到 3479 端口计数 285 和 281 |
| npm run test:tcp:original-turn | 阻断所有终端 UDP 外发，直达和 UDP 中转均超时后选中 TURN/TCP，计数 253 和 241 |
| npm run test:udp:original-quota | 真实 coturn 总分配为一，第二次分配拒绝，校验服务端 486 或配额错误，客户端未建立数据通道 |
| npm run test:udp:original-switch | 已通过中转建立通道后断开隔离客户端的信令，开放直接 UDP 路径。收到故障事件，释放旧连接，同身份重连直达，双向计数 284 和 289 |

成功路径均通过回环发现、hello、四路各 32769 字节随机数据及半关闭。补测的解析器拒绝过期凭证。初次混合 ICE 候选未完成协商，TCP 固定端口与插件监听有冲突风险，调整为分次协商及中转使用独立端口后通过。媒体端使用假原厂服务，实际视频、声音、实体输入、真实异网、长时续期及第三方安全评审仍待验。

## 2026-12-26 宿主测速与版本提示

Windows npm run build 成功，包含 Plugin.Host 与 RemoteGamepad。回归测试修复前透传 6,000,006 字节，修复后保留 1,048,582 字节（含头及尾部）。arch0 宿主测试通过 845 项。四个已有剪贴板文件参与本地验证，保持未提交。

见[执行记录](task/20261226_公网远控与运维.md)和[实现规格](spec/public-desktop-operations.md)。

在 Relay 子项目执行 `dotnet run --project tests/StunInterop -- --input-cap-test`，验证大端长度头分片、限额和同帧尾部。Windows 通配监听测试若返回 HttpListener 拒绝访问，不改本机 URL ACL，在独立 Linux 环境复跑 `npm test`。

## 2026-12-28 远程唤醒

npm run build:browser-media 和 npm run test:browser-media 通过，含 42 项已有媒体检查及新增网段检查。在独立命名空间执行 BrowserMediaSmoke --wake-isolated 验证指定源网卡、UDP 9、三份魔术包及内容。Relay 的 npm run test:wake 验证真实反向代理在线代发。未对真实关机设备进行唤醒。
