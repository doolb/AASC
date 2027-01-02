# 使用说明

## 指定目标网关

若发送手机已开启本机 TCP ADB，可直接使用[手机自带网关](../../virtual-desktop-client/docs/usage.md#手机自带网关直接选内屏或-dex)。这种方式由手机主动启动，无需运行下方的网关命令。
本机运行 `BrowserMedia --native --help`。Linux 也可用 `LinuxUnifiedHost --native` 执行相同命令。机主在本地运行，端口示例为 38443。独立的目标网关不依赖 X11、办公令牌或原版桌面客户端。

```sh
cfg="$HOME/.config/vd-native"
BrowserMedia --native init "$cfg"
BrowserMedia --native add "$cfg" x1 桌面 vnc 127.0.0.1 5901
BrowserMedia --native add "$cfg" work 办公机 rdp 192.168.1.20 3389
BrowserMedia --native add "$cfg" phone 手机 scrcpy "$SERIAL" /usr/bin/adb /usr/share/scrcpy/scrcpy-server phone,dex sdk,keyboard,mouse,dexMouse,dexKeyboard,preview
BrowserMedia --native inspect "$cfg" phone
BrowserMedia --native allow "$cfg" phone "$CLIENT_SHA256"
BrowserMedia --native pin "$cfg"
BrowserMedia --native run "$cfg" 192.168.1.39 38443
```

按需选择 add 命令，私网地址与端口替换为实际值。init 只运行一次，使用新的私有目录。`SERIAL` 指获得机主信任且连接到该网关的具体 ADB 设备。仅观看时省略最后一个能力参数。角色允许 `phone,dex,external` 的子集。`sdk` 表示可选触控，`keyboard` 依赖 SDK。`mouse` 表示系统鼠标，`uhidKeyboard` 依赖它且由设备能力限制。`dexMouse` 依赖机主预置且摘要一致的 DexMouse。`dexKeyboard` 要求打包网关内含三星适配器及已允许的相应鼠标模式。`preview` 与 `audio` 单独授权。命令中的手机权限示例是控制模式，若仅需要只读应去掉对应参数。

每个目标均须单独 allow。`CLIENT_SHA256` 取自客户端所选线路的本机指纹，手机与电脑的控制端证书各不相同。客户端填写 pin 输出，打开专用线路后只可见已授权目标。`list 目录` 在机主本地查看目标和活动会话，`stop 目录 会话ID` 只断开本次。`revoke 目录 目标ID 控制端指纹` 收回后续授权。`remove 目录 目标ID` 取消登记。配置改变会使旧会话失效，新加入的证书需要重启独立 run 以更新 TLS 准入名单。只读 inspect 不推送程序、采集画面或注入输入。原协议网关可显式指定 `VD_NATIVE_TARGETS` 的绝对配置路径，有手机时同一网关不开放通用转发。

开发环境先用 `npm run build:dex-keyboard` 生成可选的三星按键组件，再执行 `npm run build:browser-media`。没有组件时不可登记 dexKeyboard。正式使用保护好整个目录，不共享私钥、密码或登记文件。详见[设计](design/native-targets.md)。

<a id="public-office"></a>
## Windows 公网办公部署

Android 0.9 与 WPF 3ef645253844 支持三档色度。Windows 宿主沿用 59c41d33132c 版配套组件，更新 RemoteGamepad 插件即可。保留原有账号、证书和监听配置。新版默认极致省流 4:2:0，均衡办公 4:2:2，无损高清采用逐像素可逆的 4:4:4。旧客户端继续使用兼容画面。参见[手机与电脑操作步骤](../../virtual-desktop-client/docs/usage.md#public-office)。

已授权的公网桌面连接可以向用户提示同一宿主的普通插件地址。仅在监听地址对应唯一可用的私网 IPv4 时提供。无提示时可在「设备 → 更多」手动填写。只有用户确认关联后才优先在本地连接。原协议使用已有 Streamer 账号，插件使用宿主接受的账号或令牌，均不需要公网网关认证。仅在受信局域网使用普通插件 WebSocket。不要为此将公网网关从回环改为对外监听。

首次安装可使用下文完整安装包。已有媒体补丁和 Plugin.Host 的 Windows 机器可下载 [公网办公组件包](https://c.aasc.us/mnt/virtual-desktop/virtual-desktop-office-windows.zip)。包内包含三种 SDK 对应的插件、成对的 BrowserMedia 和 BrowserCore、`OfficeTransport.exe`、授权文件和部署脚本。单独升级插件只具备本地办公能力。更新公网办公时须同时升级网关。

先核对压缩包摘要、关闭活跃会话、备份插件和配置。原厂媒体补丁宿主可在解压目录用管理员 PowerShell 运行以下脚本，按实际安装位置填写两个目录。脚本会校验每个文件，在新的版本目录安装工作进程，备份旧配置与插件，通过插件管理接口重载。原厂程序目录保持不动。

```powershell
.\install-browser-media-windows.ps1 -WorkersDirectory "$PWD\browser-media" -PluginAssemblyPath "$PWD\net471\remote-gamepad.dll" -PluginHome "D:\AASC\VirtualDesktopStreamer" -AascDataRoot "D:\AASC" -ReportPath "$PWD\install-result.json"
```

保留已绑定的目录身份、网关证书和授权监听配置。检查三个插件、原协议网关和 Relay 在线状态。登录解锁后通过 [Android 或 WPF 公网办公连接](../../virtual-desktop-client/docs/usage.md#public-office) 验收。使用动态出站 UDP，无需将本机插件端口转发至公网。控制设备需要原协议控制与插件媒体权限，输入、文件和剪贴板受各自授权限制。关掉客户端中转回退即可强制直连。原厂系统回环采集在没有播放声音时可能停发音频包，验收时请播放测试音。

构建环境需要 .NET 10、Node.js、Go 1.26 及模块依赖。Windows 交叉编译使用 `EnableWindowsTargeting=true`。常规 BrowserMedia 和 WPF 构建会自动调用共享的 OfficeTransport 构建目标。可以在本子工程执行 `npm run build:office -- win-x64` 和 `npm run test:office` 单独核对组件。保留发行目录中的第三方许可。

<a id="office"></a>
## 给 Windows 宿主启用办公模式

完整安装使用 [Windows 安装包](https://c.aasc.us/mnt/virtual-desktop/VirtualDesktop.Streamer.AASC.Setup.exe)。已有插件宿主可以下载 [Windows 插件包](https://c.aasc.us/mnt/virtual-desktop/virtual-desktop-remote-gamepad-windows.zip)，解压，按照包内说明选择一个 `remote-gamepad.dll`。

| 当前宿主 | 压缩包内文件 |
|---|---|
| 原版 Windows 宿主已打媒体补丁，使用随包旧 SDK | `net471/remote-gamepad.dll` |
| 带平台视频服务接口的新版 .NET 10 统一宿主 | `net10.0/remote-gamepad.dll` |
| 使用旧 SDK 的 .NET 10 插件宿主 | `legacy-net10.0/remote-gamepad.dll`，先按随包说明核对 SDK 摘要 |

先确认没有活跃会话，备份插件和配置，核对下载摘要。通过已有插件管理流程更新对应的 DLL，保留原凭据与配置。不要把整个分发 ZIP 上传到插件管理器。更新后核对 RemoteGamepad 运行状态，再重新连接 WPF。原安装目录中的 EXE 无需为此功能打补丁。

在已解锁的交互桌面使用具备媒体权限的插件会话，按 [WPF 操作步骤](../../virtual-desktop-client/docs/usage.md#office)选择办公画质。音频、键鼠和剪贴板按原权限工作。此模式沿用插件 WebSocket，不新增 RDP 或 VNC 监听端口。更新 WPF 客户端不会自动改动运行中的宿主。

Linux X11 与 Windows 可运行 [统一原协议宿主](../../virtual-desktop-streamer-rebuild/docs/usage.md)。WPF 和 Android 均使用原协议直连，插件凭据与原协议账号分开管理。旧版 vd-server 画面协议只适用于匹配的历史客户端。

<a id="window-fusion"></a>
## WPF 任务栏融合模式

**自动隐藏远程任务栏**需要 WPF 及 Windows 宿主插件都已支持，授权包含 `media`、`input`、`apps` 和 `settings`。打开融合后再[单独勾选](../../virtual-desktop-client/docs/usage.md#window-fusion)。只影响当前远端交互桌面，无需配置管理端口、网关或常驻服务。指针移到屏幕边缘可呼出。应用提醒可能让任务栏保持展开。

最后一位使用者退出时恢复，失联的窗口清单约 10 秒后过期，已检测到的手动更改优先。外壳或宿主进程被强制结束、系统故障等情况下，若未自动恢复，请在远端打开「设置 → 个性化 → 任务栏 → 任务栏行为」核对「自动隐藏任务栏」。

可以用鼠标验证是否已收起。先将指针移到远程画面中央，确认最大化窗口能用到原任务栏区域，再移到屏幕边缘呼出任务栏。如果 Windows 因应用提醒而让任务栏保持展开，可手动打开并收起远程开始菜单。插件不会模拟按键或关闭通知。

支持交互 Windows 桌面与显式启用插件的 [Linux X11 统一宿主](../../virtual-desktop-streamer-rebuild/docs/usage/linux-fusion.md)。原协议直连还需要能访问同一宿主的辅助插件，默认 TCP 38960。局域网办公、公网办公的三个档位都复用原来的会话。插件协议 2 的 `session.ready` 应返回 `windowSwitch: true`。连接后到[控制中心](../../virtual-desktop-client/docs/usage.md#window-fusion)手动勾选「融合模式 · 本机任务栏」。新版 WPF 在暂不可用时会说明原因。

| 宿主 | 选择的插件 |
|---|---|
| .NET Framework 4.7.1 原版桥接或恢复版 | `net471/remote-gamepad.dll` |
| .NET 10 Windows 统一宿主 | `net10.0/remote-gamepad.dll` |

在隔离测试环境中确认无活跃会话，正常退出测试宿主。找到该测试实例的插件数据根目录（包含 `host.json`）。把其 `plugins/remote-gamepad.dll` 备份到插件目录外，用对应框架的 DLL 替换后重新启动并检查运行状态。回滚时正常退出测试宿主并换回备份。不要混用两个版本，不要覆盖生产安装目录。也可通过现有插件管理 API 停用、上传、启用同名插件。状态页只用于查看。

.NET 10 宿主只在插件尚未安装时载入程序目录的内置副本，已安装版本以该实例的插件数据目录为准。仅更新 WPF 无法为旧宿主增加能力。

委派会话须同时获得 `media`、`input` 和 `apps`。仅观看、未授予应用权限、无交互桌面或缺少窗口管理能力时拒绝切换。更新不会扩大已有授权。Windows 的安全桌面以及 X11 检出的锁屏或屏保都需要先恢复桌面。系统拒绝前台切换时可在画面中手动选择。窗口不会被移动到其他显示器。

在 Windows 上，后台宿主收到明确的前台拒绝后，可能将普通窗口短暂最小化再恢复一次。操作期间请勿同时在宿主上切换应用。若应用设置为最小化到托盘，请在远程桌面的托盘中恢复它。弹窗需要先处理，菜单、拖动或其他输入会阻止补救。

## Windows 一体安装

新电脑或现有 1.34.19.0 宿主可使用 [Windows 一体安装向导](usage/windows-installer.md)。只需一个 `VirtualDesktop.Streamer.AASC.Setup.exe`。选择 EXE 和插件 Data 的最终目录后，向导自动安装原版、部署管理页与远程控制插件，并核对启动状态。默认沿用现有数据位置。

## 授权插件的多点触控

仅限受信任的协议 2 委派。管理员在同一条 `remote-access.json` 授权中明确允许 `media`、`input` 和 `input.touch`，客户端才能在支持的桌面视频上看到平板模式。未设置时保持关闭，管理员旧连接也不会自动获得该能力。适用环境为可交互的 Windows 普通桌面、单显示器及当前直接采集画面。切换桌面、会话退出或持续 1.5 秒收不到触点更新会触发取消。测试替身的回执只能证明收发流程，实际触控效果需在获准的 Windows 会话核验。

## 双栈测试与使用范围

原厂直连保留 IPv4。插件与聚合网关内网测试可指定已分配的 ULA，URL 形式须用方括号包裹 IPv6 地址。选路失败先检查网络、地址和证书，不自动回退到未认证连接。Linux 自测单独转接 WebSocket，不能用于确认实际 Windows HTTP 监听。

- [原协议 UDP 聚合局域网服务端试用](usage/original-tunnel-lan.md)

2026-12-04网页配套版本为 `b4ee4f5961f5`，已同步withplugin与61。原协议中转采用可变到达时间封装fMP4，WebRTC标准/低带宽按有效采样时间推进，不以目标60FPS合成固定时间。界面不变；中转解析时间不能当作源采集时间，fMP4仍有原有缓存与呈现丢弃边界。配套APK为0.4/versionCode4，WPF保持66104fde99ef，Android尚未进行安装/播放验收。

## 原协议按采集帧序号编码

帧过滤在编码前检查本次采集的桌面是否已经发送过。画面静止时可以只发送少量帧。它不改登录、配对或网络协议。原版 APK 和 Windows 客户端若使用同一个主桌面编码器，都会受宿主编码故障影响。

在 1.34.19.0 上，若连接成功、有音频却始终没有首个视频包，且反复出现 `Frame Dimension less than the minimum supported value.`，可用[修复版安装器](usage/windows-installer.md)更新宿主。已有旧版媒体引导也可在退出 Streamer、备份旧文件后单独更新配套的 `Aasc.Streamer.Plugin.Host.dll`。正常启动无需禁用帧过滤。连接后检查 `frame-sequence source connected`，断开后核对 `submitted` 大于零和 `encodeFailures` 为零。没有采集序号信号时仍可回退到原厂逐帧提交。

主桌面原厂和Compute在编码前使用与共享纹理同步的帧序号，序号不变则跳过。来源是整个桌面的采集更新，其他窗口和系统更新也会计入；关键帧、振动和两秒静态保活可单独提交。不读取或比较像素，不将桌面更新率称为游戏独立FPS。

`npm run build:frame-signals` 构建net471发布器；`npm run patch:capture -- <已审计Server原件> src/FrameSignals/bin/Release/net471 <全新输出目录>` 生成Server补丁、发布器DLL和清单。正常生成Streamer媒体补丁后，将采集输出放入其 `capture/` 子目录；运行 `install-binaries-windows.ps1 -IncludeExe` 时自动校验并部署两部分，停止/恢复服务并沿用备份与失败回滚。发布器DLL是采集补丁的必需依赖，不能只复制Server EXE。仅共享信号缺失时，宿主才按原提交流程降级。

诊断日志为 `<VD_PLUGIN_HOME>/logs/plugin-encoder.log` 的 `frame-sequence` 汇总，分别记录检查、跳过、提交、源更新、关键帧、保活、失败及未知信号。排障可在Streamer启动环境设置 `AASC_STREAMER_FRAME_GATE=0`，重启后关闭序号控制。61已部署，未新建备份；分发目录 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/` 包含 `capture/` 和WPF新版。不要将视频切片数量当完整FPS。

## RTX2080Ti并行编码版本（2026-12-02）

插件包`gpu-encoder-1.0.0-1857a19c1a60.zip`沿用现有安装管理接口。编码仍输出相同的固定QP、最多16条带slice全IDR码流；改为组协作预测/重建与宏块并行CAVLC。本版只在101/RTX2080Ti验收，未把61历史结果当作本版结果；分发更新不自动切换在线会话。

`Dx12ComputeProbe.exe --compile-shaders <目录>`现在显式生成9份指纹缓存；保留新增`shaders/intra-parallel.h`。正常编码使用缓存或内存编译，无媒体写盘。`test-dx12-packet-windows.ps1`增加`-Nvdec`校验三组主要尺寸（需FFmpeg的h264_cuvid/CUDA）。

`test-dx12-parallel-windows.ps1 -BaselineDirectory <冻结基准> -CandidateDirectory <候选> -OutputDirectory <报告> -Rounds 3`仅接受RTX2080Ti，先核对两套工具manifest，再按固定参数交替测试，输出`parallel-benchmark.json`；JSON的ok表示完整测量/正确性成功，comparisons.consistentlyImproved单独表示每轮性能是否满足采用条件。A/B关闭逐帧CPU benchmark，CPU参考正确性比较仍保留。完整三轮p50中位数约6.33/25.58/7.83ms（720p渐变/噪声、800p渐变），不含真实桌面采集或网络。

## 2026-12-02 编解码兼容版本

编码插件改为最多16个多宏块条带slice，修复101封装挂起，并通过NVDEC逐像素验证。升级仍使用现有插件管理安装脚本；工具/ZIP复制到分发不等于正在运行的会话已经升级。

解码CLI末尾可增加`[samples]`（1..1000，默认100）；每个驻留/回读模式另有5次预热。实际NVENC回归推荐`-Samples 6`覆盖输入6帧，当前Compute每帧约2–4秒，适合正确性研究，不能承担实时串流。`test-dx12-nvenc-decode-windows.ps1`同时调用独立软件、显式NVDEC和Compute逐像素核验。

解码器需随包保留`dxc/dxcompiler.dll`、`dxc/dxil.dll`及许可证。`Dx12DecodeProbe.exe --compile-shaders <shaders/decode.hlsl>`显式生成3份源码指纹缓存；正常启动使用缓存或内存编译。编码仍使用cs_5_0，解码改为DXC cs_6_0；本轮101通过，其他GPU/驱动需单独验证。构建用`npm run prepare:dxc`获取固定散列的官方工具链。

101真实DXGI补测仍在5秒内拿不到首帧，交互桌面动态窗口也未解决；编码器明确返回失败，尚不能把本轮合成纹理/NVDEC验证作为真实采集或原厂新版串流通过。以下分阶段原型说明保留历史行为，以本节和最新任务报告为当前兼容范围。

## 可选DX12 Compute编码插件与解码工具

61已接入原厂主桌面会话。分发根目录包含配套EXE、Host、SDK和`patch-manifest.json`；升级运行文件使用已有`install-binaries-windows.ps1 -IncludeExe`流程。编码插件包位于`AASC/Tools/GpuEncoder/`，使用分发根目录`install-gpu-encoder-windows.ps1 -PackagePath <zip> -Enable`安装并启用，或在仓库执行`npm run install:gpu-encoder:windows -- -PackagePath <zip> -Enable`。该命令通过现有插件管理API验证与安装版本，不直接覆盖运行目录；需要已升级且正在运行的新宿主。

插件ID为`gpu-encoder`。启用后新建原厂主桌面会话选择计算编码，停用后回原厂编码；活动会话失效也会重建原厂编码器。当前只支持H264固定QP全IDR，不提供动态码率控制、VR或其他codec能力。正常编码不写视频文件，不回读像素；日志仅记录会话/首包/失败。独立采集工具不合成光标，原厂会话沿用原光标渲染。

`AASC/Tools/Dx12ComputeProbe/NativeEncoderProbe.exe <shader目录> <宽> <高> - 100`可测试真实DXGI内存编码；把`-`替换为显式文件路径才保存最多6个验证帧。首次静态且显示输出休眠可能没有有效帧；需在交互桌面唤醒显示，不把GDI标成DXGI。工具会在显示失效时清空缓存并有限重建。

`AASC/Tools/Dx12DecodeProbe/Dx12DecodeProbe.exe <输入.h264> <参考.i420> <宽> <高> <shaders/decode.hlsl>`测试当前自研子集解码，输出两种回读边界的p50/p95与进程CPU时间。参考文件需由独立解码器验证；正常性能循环不写视频文件。`--compile-shaders <shader>`仅用于显式生成缓存。本版支持受限Baseline/CAVLC及Main/CABAC全IDR，尚不支持P/B、High、交错、高位深、FMO、CABAC I_PCM或播放器接入。

61的专用硬件H264解码当前不可用，因此这些工具结果不能证明Compute比硬件解码更快。详细数据、支持边界及验证方法见[编码与解码设计](design/dx12-compute-encoder.md)。


构建、修改副本、Windows 部署、配置、认证管理 API 和自测命令见 [README](../README.md)。

- 插件状态：`http://192.168.1.101:38890/`，登录查看安装、启用、运行及错误状态。
- Windows 本机入口：`http://127.0.0.1:38960/`，当前已在本机浏览器打开。
- 无视频音频/控制：`http://192.168.1.101:38960/`，或管理路由 `/web/remote-gamepad/`；使用相同管理令牌认证，点击播放音频，使用鼠标、可选键盘和虚拟手柄。
- 令牌：Windows `%LOCALAPPDATA%\AASC\VirtualDesktopStreamer\admin-token.txt`；网页不持久化令牌。回环入口仍可用，局域网 HTTP 和 LocalSubnet 防火墙已开启。

当前音频与控制由插件直接调用宿主能力，无需独立 remote-gamepad 服务端或 Linux 中转。无视频媒体与原生完整媒体互斥；新版已接入震动、宿主截图、原协议网页视频、监控和电源状态机。Windows/Android/网页统一入口及构建部署见[统一客户端](usage/unified-client.md)。旧 TCP 客户端与多显示器选择仍不在本次兼容范围。

管理页已提供“设置连接令牌”，用户可输入自己的非空 Token，支持短值/长值/中文且保留首尾空格。保存通过已认证 WS config.set，管理与媒体共用新值，服务端重启仍不变；已有连接可继续，新连接需新值。客户端不记住 Token，重新打开需再输入。本机 127.0.0.1 自动登录及主动查看仍有效，远程不能读取原文。空值不自动放开 LAN，通用 HTTP/WS 容量仍有效。

Windows 回归可执行 `npm run test:authentication:windows -- -ReportPath <报告.json> -RestartStreamer`，会临时修改 Token、按校验路径重启 Streamer 并在 finally 恢复原值；桌面需空闲。`test:web:streamer:windows` 包含实际页面短值/中文/长值保存与恢复。

管理页自动刷新与网络失败重试间隔为 3 分钟；登录后立即加载，仍可点击“立即刷新”。令牌轮换后旧页面会提示失效，请使用新值重新登录。

普通浏览器视频现已使用 WebRTC H.264/Opus，点击“WebRTC 视频”后可启用声音、截图并停止/重连；认证和控制仍用既有 WS，独立无视频音频保留 PCM。WPF 和 Android 现有播放器保持不变，部署与自测见 [统一客户端](usage/unified-client.md#普通网页-webrtc)。

## 单入口版本（2026-11-27）

设备页进入会话后，通过画面边缘的“控制中心”按钮打开播放、声音、输入和设备工具。视频区域可直接点击、拖动、滚轮；收起工具恢复画面空间。WPF和Android使用原生控件，网页使用WebRTC。

WPF已安装101的`D:\AASC-Tools\NativeWpf\b1e3cc80d238\Client.Wpf.exe`，桌面Native/Unified均已更新。单文件包含.NET运行时，首次启动仍会在临时目录解包原生库。服务端各辅助EXE可单文件发布，但动态插件和厂商运行依赖继续独立保留。

复现发布：在对应子工程执行`dotnet publish <csproj> -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -o <全新产物目录>`。不启用裁剪；WPF为src/Client.Wpf，服务端为tools/BrowserMedia、tools/PluginFeatures，以及客户端src/Client.BrowserCore。发布到新版本目录并实测后才清理旧目录。

## 手动迁移到另一台 Windows 电脑

以下为历史脚本的分步部署方式。使用[一体安装器](usage/windows-installer.md)时，原版安装与初始插件部署已由向导处理。

先安装版本受限补丁对应的原版 Streamer 1.34.19.0（仍校验 README 所列原始 SHA-256），以便安装服务、驱动和资源；孤立复制修改版 EXE 不足以运行。部署补丁 EXE、Host/SDK DLL、patch-manifest.json、plugins/plugin-dashboard.dll 与 plugins/remote-gamepad.dll，以及当前有效的 StreamerPlugins、BrowserMedia 成套运行目录。插件宿主目标 .NET Framework 4.7.1，辅助组件使用当前自包含发布，无需开发 SDK/Node.js。

手动部署时，优先沿用现有 `VD_PLUGIN_HOME`。未设置环境变量时宿主仍支持历史的 `%LOCALAPPDATA%\AASC\VirtualDesktopStreamer`。核对 host.json 的监听地址、remote-gamepad.json 的组件路径与账号、enabled.json 和管理令牌。需要局域网访问时为本地子网开放 TCP 38890/38960，并按 BrowserMedia 的程序路径开放 UDP。媒体 UDP 端口默认自动分配，也可通过 WPF 宿主网络配置为 38960。固定端口目前为单会话独占，控制仍使用 WebSocket。提前备份原文件，避免带入旧日志、临时测试插件和历史版本。

### 101 的 AASC 数据位置（2026-11-27）

整个 `%LOCALAPPDATA%\AASC` 实际存放在 `D:\AASC-Data`，原路径为 NTFS Junction。VDClient 等程序仍可使用原路径。插件宿主的用户级 `VD_PLUGIN_HOME` 设置为 `D:\AASC-Data\VirtualDesktopStreamer`；部署工具若显式要求 PluginHome，应传这个真实路径，避免插件安全校验拒绝包含联接的路径。迁移未改变令牌和端口，也未迁移 D:\AASC-Tools 下的独立辅助组件；后者属于完整插件包升级任务。

### Tools 实际路径（2026-11-27 更新）

`D:\AASC-Tools` 已迁入 `D:\AASC-Data\Tools`，旧位置不保留联接。BrowserMedia、StreamerPlugins、NativeWpf、StreamerBackups、dnSpyEx 和 Temp 都位于 Tools 下。插件配置、桌面 Native/Unified 快捷方式与防火墙程序路径直接指向新位置；部署脚本默认根目录与备份路径也已同步。`%LOCALAPPDATA%\AASC` 到 `D:\AASC-Data` 的联接仍保留，因此可经原 LocalAppData 目录访问 Tools。

### listen-address 与 port（2026-11-28）

当前 101 的配置文件位于 `D:\AASC-Data\VirtualDesktopStreamer\host.json`。新监听配置示例（保留现有 enabled、令牌摘要、上传限制等字段）：

```json
{
  "listen-address": "0.0.0.0",
  "port": 38890,
  "allowLanHttp": true
}
```

修改后重启 Streamer。0.0.0.0 表示监听所有网卡；浏览器仍访问真实 IP，例如 `http://192.168.1.101:38890/`，本机访问 `http://127.0.0.1:38890/`。插件音视频端口由 remote-gamepad.json 的 port 独立设置，当前为 38960。新字段必须一起提供，端口范围 1–65535；支持原先显式私有 IPv4/回环模式。旧 prefix 可读取，HTTP 配置再次保存时转为新字段；旧 HTTPS 保留旧格式，不静默降级。新字段完整时优先于旧 prefix。

SDK 向插件提供管理端口，回环跨端口来源认证随之更新。全网卡模式下，媒体实际地址来自请求本地端点；浏览器、原生工作进程不会连接 0.0.0.0。安装脚本新增 `-ListenAddress 0.0.0.0 -Port 38890 -AllowLanHttp`，旧 `-ListenerPrefix` 参数兼容保留，两种参数不能混用。使用自定义 PluginHome 时传真实目录，避免目录联接触发路径保护。

### `-AascDataRoot` 与分发目录运行（2026-12-01）

`install-dashboard-windows.ps1`、`install-unified-windows.ps1`、`install-browser-media-windows.ps1`、`install-client-web-windows.ps1` 与 `host-endpoint.ps1` 已同步置于分发目录（`withplugin` 根目录），无需源码编译树即可直接运行。在分发目录运行时，未显式传入 `-BackupRoot` 的备份默认统一放在分发目录 `$PSScriptRoot\backup` 下，不会在目标机创建备份目录。各安装脚本新增可选 `-AascDataRoot` 参数（默认 `D:\AASC-Data`），例如：

```powershell
.\install-dashboard-windows.ps1 -AascDataRoot 'C:\AASC-Data' -PluginHome 'C:\AASC-Data\VirtualDesktopStreamer' -InstallDirectory 'C:\Program Files\Virtual Desktop Streamer' -ListenAddress 0.0.0.0 -Port 38890 -AllowLanHttp -ReportPath 'C:\AASC-Data\Tools\dashboard-install.json'
.\install-client-web-windows.ps1 -AascDataRoot 'C:\AASC-Data' -PluginHome 'C:\AASC-Data\VirtualDesktopStreamer' -ReportPath 'C:\AASC-Data\Tools\client-web.json'
```

### 统一入口、替换二进制与安装 Data（2026-12-01）

分发目录根目录新增三个互补脚本（均默认将回滚备份放在分发目录 `$PSScriptRoot\backup`，不占用目标机目录）：

- **统一入口**（默认同时安装 Data 与替换补丁 EXE/SDK/DLL）：
  `.\install-windows.ps1 -AascDataRoot 'C:\AASC-Data' -InstallDirectory 'C:\Program Files\Virtual Desktop Streamer' -ReportPath '.\install-report.json'`
- **仅替换 SDK 与插件 DLL**（加 `-IncludeExe` 可同步替换补丁 EXE，不改配置与令牌）：
  `.\install-binaries-windows.ps1 -AascDataRoot 'C:\AASC-Data' -InstallDirectory 'C:\Program Files\Virtual Desktop Streamer' -ReportPath '.\binaries-report.json'`
- **仅安装/修复 Data**（初始化/迁移 `VDClient`、`Tools`、`VirtualDesktopStreamer`，自动重写 `remote-gamepad.json` 路径，设 `VD_PLUGIN_HOME` 并开放防火墙）：
  `.\install-data-windows.ps1 -AascDataRoot 'C:\AASC-Data' -InstallDirectory 'C:\Program Files\Virtual Desktop Streamer' -ReportPath '.\data-report.json'`

## 直接截图与静态桌面缓存

协议v2发送 `desktop.snapshot`，可带 `capture: auto|dxgi|gdi`（默认auto）及 `quality: 1..100`（默认85）。`desktop.ready.data` 中的capture、width、height反映实际来源与尺寸。DXGI会话在首次使用后持续保留，静态桌面返回最近有效画面；仅鼠标更新沿用已有桌面像素，本次不额外合成硬件光标。刚启动尚无有效桌面帧时auto可暂用GDI，显式dxgi仍返回snapshot_failed；显示模式变化会清除旧缓存并重建。停用插件会释放会话。

## DX12 Compute 计算验证工具

在子工程运行 `npm run build:dx12-compute`（Linux需要g++及x86_64-w64-mingw32-g++；Windows需要MinGW g++）。仅运行CPU参考测试用 `npm run test:dx12-compute`。可用 `DX12_PROBE_NATIVE_CXX` 与 `DX12_PROBE_WIN_CXX` 指定编译器可执行文件路径。

将 `artifacts/dx12-compute/` 中 EXE、shaders、manifest.json 和 test-dx12-compute-windows.ps1 放在同一Windows目录，执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\test-dx12-compute-windows.ps1
# 源码目录已有对应npm入口：
npm run test:dx12-compute:windows -- -ProbeDirectory D:/Tools/Dx12ComputeProbe -OutputDirectory D:/Tools/Dx12ComputeReports
# 单独选择真实DXGI适配器；stdout是JSON，退出码0才表示成功：
.\Dx12ComputeProbe.exe --width 1280 --height 800 --pattern noise --iterations 100 --adapter 0
```

默认报告写入工具目录 `reports`。`--dump-prefix D:/Temp/probe` 可导出8位平面I420（BT.709 limited-range、2×2 box采样）及小端32位有符号变换系数；父目录必须已存在。宽高为2..4096的偶数、总像素最多4194304、采样100..1000轮，另含5轮预热。`--help` 列出可用图案。

分发位置为 `withplugin/AASC/Tools/Dx12ComputeProbe/`。默认模式仅验证计算内核；新增共享纹理与可选H.264 I_PCM输出见下节。它尚未启用Streamer压缩编码；测试不修改驱动或显示模式。性能定义与本次实测见 [设计](design/dx12-compute-encoder.md)。

## 共享纹理及H.264 I_PCM码流验证

```powershell
# 同一硬件适配器的D3D11→D3D12纹理交接，每轮交替RGB和残差：
.\Dx12ComputeProbe.exe --input shared-texture --sequence alternating --width 1280 --height 800 --pattern noise --h264-output D:/Temp/probe.h264
# 全部45组GPU用例，并用指定便携FFmpeg/同目录ffprobe严格解码24段视频：
powershell -NoProfile -ExecutionPolicy Bypass -File .\test-dx12-compute-windows.ps1 -FfmpegPath D:/Tools/ffmpeg/ffmpeg.exe
```

输出路径父目录须存在。`--h264-output` 写前6个正式采样帧，同时生成 `<输出文件>.expected.i420` CPU参考。码流采用I_PCM无压缩宏块，SPS/PPS、全IDR、BT.709 limited-range、居中色度与VUI 30fps；非16倍数的偶数尺寸通过SPS裁剪恢复。I_PCM模式下独立变换对照不参与码流，不能当作压缩性能。共享模式目前使用合成图像，仍有CPU→D3D11上传，API交接阶段不做CPU像素回读。

`npm run test:dx12-h264` 在本机生成CPU码流夹具并严格解码；需要g++、FFmpeg和ffprobe。`npm run test:dx12-h264:decode -- artifacts/dx12-shared-61/reports` 可复核从61下载的同一批GPU码流。环境变量 `DX12_PROBE_FFMPEG`、`DX12_PROBE_FFPROBE` 可指定工具路径。

解码验证已使用FFmpeg 9.0.1及便携master版本；测试入口需要支持 `-fps_mode passthrough` 和逐帧duration的FFmpeg/ffprobe。Windows脚本不传 `-FfmpegPath` 时只跑GPU/文件生成，报告 `decodedCases=0`，不代表码流已通过解码验收。裸流汇总帧率可能由探测估计，验证按每帧duration及像素执行。报告与原始视频不提交Git。


## DX12 帧内压缩验证

```powershell
.\Dx12ComputeProbe.exe --input shared-texture --sequence alternating --width 1280 --height 720 --pattern gradient --video-mode intra --qp 26 --h264-output D:/Temp/intra.h264
```

`--video-mode intra` 启用 GPU 的亮度4×4/色度DC预测、整数变换、量化、反量化和重建，CPU执行CAVLC及NAL封装；默认 `ipcm` 保留无压缩对照。`--qp` 为0..51，默认26，较大QP一般产生较小码流和较大失真，QP=0也不保证无损。每宏块一个IDR切片、关闭去块，全帧内，仍未接入真实DXGI桌面或Streamer串流。

每次输出6帧，并附 `.expected.i420`（编码器重建）和 `.original.i420`（量化前参考）；从未压缩原图到解码图像可能有差异，但标准解码结果必须与重建逐字节相等。JSON的 `gpuIntraMs` 记录GPU预测/变换/量化/重建；schema 4起，`cpuCavlcNalMs` 与 `fileWriteFlushMs` 分别记录CAVLC/NAL和文件写入，替代旧的混合计时字段。I_PCM大小对照在计时外计算。标量验证使用同一算术源，独立正确性由FFmpeg解码判定。

本机 `npm run test:dx12-intra` 生成45组、5档QP的压缩夹具并严格解码；`npm run test:dx12-h264:decode -- artifacts/dx12-intra-61/reports` 复核61结果。解码报告包含每段文件与I_PCM大小比、全部YUV样本PSNR和重建SHA-256；PSNR为null且lossless=true表示样本完全相同。Windows完整自测含26组原有用例及19组压缩用例、10组错误输入，传 `-FfmpegPath` 时严格解码24段视频。

本工具用于算法与GPU路径验证。全I帧与独立宏块切片的码率开销、CPU封装、验证数据回读和文件写入仍影响性能；GPU内核耗时不能当作完整串流帧率。尚无P帧、码率控制、生产编码会话或专用视频编码引擎。


## 内存编码与完整CPU耗时对照

```powershell
# 无媒体文件输出，5轮预热后真实编码100帧；同算法单线程CPU对照也跑100帧。
.\Dx12ComputeProbe.exe --input shared-texture --sequence alternating --width 1280 --height 720 --pattern gradient --video-mode intra --encode-sink memory --cpu-benchmark on --iterations 100
```

`--video-mode intra` 未指定输出路径时默认使用memory。`--h264-output D:/Temp/test.h264` 仍选择file，并仅输出6个正式帧；`--encode-sink none` 只跑计算核；memory禁止携带h264-output或dump-prefix。CPU对照默认off，`--cpu-benchmark on` 要求启用intra编码。

内存模式仅向stdout输出JSON，不打开媒体或参考文件。`videoFrames` 是实际正式编码次数，`fileFrames=0`，文件指标为null。`firstSixSha256` 与 `firstSixBytes` 包含SPS/PPS及前6个正式帧，可与同输入文件输出的SHA-256/大小比较；校验、SHA-256和参考生成均在编码计时外。

| 指标 | 范围 |
| --- | --- |
| gpuColorMs / gpuIntraMs | GPU颜色转换 / 预测变换量化重建 |
| gpuReadbackMs | GPU复制所有验证/系数缓冲到readback资源 |
| uploadRecordMs | CPU合成纹理上传与命令录制 |
| submitFenceWaitMs | 提交至fence完成，含GPU执行与同步等待 |
| readbackMapCopyMs | fence完成后Map和CPU内存复制，不含GPU执行 |
| cpuCavlcNalMs | GPU量化系数回读后的CPU CAVLC/NAL封装 |
| gpuPathToPacketMs | 每轮上传/执行/回读墙钟加同轮CAVLC，排除验证，不含文件或网络 |
| fileWriteFlushMs | 三文件write+流flush，只有file模式有6个样本；不保证物理介质持久化 |
| fileOpenHeadersMs / fileCloseMs | 调试文件打开和头部写入 / 关闭，单次值 |
| cpuFullColorMs / cpuFullIntraMs / cpuFullCavlcMs | CPU每轮重新转换、预测变换量化重建、封装 |
| cpuFullEncodeMs | 从BGRA开始的完整CPU编码墙钟，单线程标量实现，排除文件和码流对比 |
| networkQueueMs | 当前为null，networkStatus=not-connected，尚无网络发送队列 |

GPU时间包含于submitFenceWaitMs中，不得重复相加。gpuPathToPacketMs仍含验证用途的独立变换及回读，不是生产串流端到端延迟。CPU结果代表本原型同算法实现，不代表x264/x265或经过SIMD、多线程优化的编码器；CPU/GPU测量在同一进程串行交替，报告p50/p95，不从分位数推算稳定帧率。

## GPU熵编码与NAL封装

新增 `--entropy gpu --verification packet`：颜色转换、预测/变换/量化/重建、CAVLC、NAL防竞争字节、长度扫描和码流合并在GPU完成。CPU保留静态SPS/PPS、命令提交、有效码流回读。默认 `--entropy cpu --verification full` 保持旧行为；`full`额外回读系数和像素逐项校验，`packet`跳过这些回读及独立变换，但仍在计时外与预生成CPU码流逐字节比较。尚无真实DXGI采集、网络发送、P帧或码率控制。

```powershell
# 显式构建着色器字节码（可选，避免每次启动重复编译；该构建步骤会写CSO）
.\Dx12ComputeProbe.exe --compile-shaders .\shaders
# 正常编码无媒体写盘；100正式帧、5预热，CPU对照可关闭
.\Dx12ComputeProbe.exe --video-mode intra --entropy gpu --verification packet --encode-sink memory --width 1280 --height 720 --input shared-texture --sequence alternating --pattern noise --cpu-benchmark on
# 在源码目录执行GPU封装、独立解码及性能对照套件
npm run test:dx12-packet:windows -- -FfmpegPath D:/path/to/ffmpeg.exe
```

正常编码只读匹配源码指纹的CSO，缺失时在内存编译，不生成缓存。首帧前的着色器编译、资源初始化及参考数据预生成不包含在逐帧计时中。源码或依赖改变会使旧CSO失效；指纹只避免旧缓存误用，分发完整性由manifest中的SHA-256校验。`file`模式只供六帧解码验收，才写码流和参考图像；这不是运行时编码的必要步骤。

schema 5新增：

| 字段 | 含义 |
|---|---|
| entropy / verification | CPU或GPU熵编码；完整或仅码流校验 |
| gpuEntropyMs | GPU切片头、CAVLC及NAL转义 |
| gpuCompactMs | GPU分组长度扫描、组偏移和有序合并 |
| gpuPacketCopyMs | 第二次提交中，GPU仅复制有效压缩字节的时间 |
| packetSubmitWaitMs | 第二次命令录制、提交及等待，已包含于完整路径时间 |
| packetReadbackBytes | 每帧实际回读的压缩码流字节数，不含8字节长度/状态及诊断时间戳 |
| packetComparedFrames | 与CPU预生成码流逐字节一致的帧数，含5帧预热 |

GPU封装时 `cpuCavlcNalMs=null`，可选完整CPU对照另记 `cpuFullCavlcMs`。`packet`模式的像素/系数比较和独立变换、旧验证回读计时为null、样本数为0，不能解释成已执行且耗时0。`gpuPathToPacketMs`涵盖上传、全部GPU处理、长度回读、两次同步及有效码流复制；GPU内部时间包含在等待中，不应重复相加。SHA、逐字节比较、CPU对照、文件IO和网络发送不包含在该路径时间中。网络未接入，`networkQueueMs=null`。

61当前驱动上细分GPU时间戳出现周期性异常低值；调整query顺序及在同一命令列表解析后仍出现，原因尚未确定。`gpuTimestampStatus=raw-diagnostic`明确这些字段是未过滤的诊断数据，不据此宣称单个内核的准确耗时或计算加速倍数。性能验收以CPU steady_clock测得、包含两次fence等待的 `gpuPathToPacketMs` 为主；CPU完整路径另行计时。

## 插件原厂虚拟屏控制

通过 RemoteGamepad 插件现有 `ws://<主机>:38960/session` 使用显示控制；先发送 `session.authenticate`（远端必须携带现有令牌，推荐 `protocol: 2`），收到 `session.ready` 后发送命令。连接时的 `config.current.data` 包含 `virtualMonitor` 权威配置；`data` 沿用现有协议，是 JSON 字符串。

```json
{"type":"monitor.status","id":"status-1"}
{"type":"config.set","scope":"display.virtual","id":"config-1","monitorMode":"auto","width":1920,"height":1080}
{"type":"monitor.ensure","id":"ensure-1"}
```

`auto` 是无配置时的默认值：插件启动后每约2秒复核，已有活动实体屏、GameViewer或其他有效虚拟屏时直接复用；全无时建立原厂屏，默认1920×1080。仅安装/禁用的驱动和强制无显示器路径不算有效屏幕；拓扑未知或变化中不会触发创建。`manual` 停止自动增删，但保留显式控制接口。默认尺寸用于新建屏幕，不改已有外部屏幕。

| 消息type | 参数 | 行为 |
|---|---|---|
| monitor.status | id | 查询活动输出、物理尺寸、原厂归属及服务状态 |
| monitor.ensure | id | 按当前配置尺寸执行一次无屏兜底，已有屏则复用 |
| monitor.add | id，可选width/height | 显式添加一个原厂屏；已有原厂屏时拒绝重复 |
| monitor.mode | id、target、width、height | 设置指定原厂屏的驱动支持模式并回读尺寸 |
| monitor.remove | id、target | 仅移除本控制器创建且可唯一确认的原厂屏 |

成功回复 `monitor.current`，保留请求 `id`，`data` 内为 `{supported,serviceReady,outputs,error}`。每个输出含 `target/source/name/driver/vendorMonitor/valid/owned/width/height/refreshRate`。`target` 必须使用状态查询返回的完整值，不使用易变的DISPLAY编号作为身份。失败回复 `operation.error`；常见原因有 `monitor_ownership_conflict`、`display_topology_changing`、`monitor_mode_unsupported`、`unsupported`。

配置经现有 `config.set` 校验尺寸范围、原子保存到 `remote-options.json` 并向已认证v2控制端广播 `config.current(scope=display.virtual)`；实际显示应用独立返回状态/错误，不将保存成功当作屏幕操作成功。模式是否由驱动支持在应用阶段检查。没有新增HTTP配置接口。自动状态只发给使用过显示控制的会话，不打断旧媒体客户端的数据顺序。

原厂服务、驱动和交互桌面是依赖；插件不安装驱动。原厂Server未运行时通过已有IServiceManager请求启动，不从SSH会话直接运行Server。进程重启后不认领此前的屏幕；原厂Remove没有目标ID，多原厂屏或归属不明时拒绝猜测删除。自动回收仅针对本次自动创建的兜底屏，不删除显式手动创建或其他软件创建的屏幕。

自测入口：`npm run test:virtual-monitor:windows -- -AssemblyDirectory <三份DLL目录> -ReportPath <JSON路径>`，必须在交互会话运行；默认只验证已有屏幕复用和错误归属拒绝。`-Cycle` 只允许无有效屏幕的受控测试环境，验证1080p创建、720p切换/恢复、移除及重新创建；测试结束保留1080p输出。

### 直接Compute视频来源（WebSocket与WebRTC）

升级配套Host、SDK、remote-gamepad、BrowserMedia与GPU插件包并启用gpu-encoder后，两种传输默认auto优先直接DXGI→Compute。原厂共享纹理接口和直接桌面接口不同：直接模式视频不启动Client.Core/FFmpeg或原厂视频会话，音频仍复用独立宿主PCM服务。

已认证v2连接可发送：

```json
{"type":"config.set","scope":"video.source","mediaSource":"compute"}
```

允许auto、compute、native；服务端保存并广播config.current，重连补发，对下一次视频会话生效。video.start或rtc.offer也可带mediaSource覆盖本次选择；rtc.offer仍需原有data/请求id。显式compute不可用会报错，运行途中不会偷偷换源。video.ready报告实际source，video.stats提供尺寸、QP、编码产码率（actualBitrate，不等同网卡发送速率）、budgetExceeded和generation。

WebSocket保持kind1 PCM/kind2 H264-fMP4；已有WPF客户端可直接播放。WebRTC直送AnnexB到BrowserMedia并发送H264/Opus。两者共用单会话租约，停止分别使用video.stop、rtc.stop（对应id）。无视频文件写盘。

当前为8-bit 4:2:0全I帧。RTC沿用browser.media档位；动态QP不保证硬性限速，复杂1080p即使QP51仍可能远超low300的1.5Mbps视频目标。原厂共享纹理编码仍固定QP，独立硬件光标尚未合成。

### Compute编码分辨率

直接Compute来源默认720p，支持source、1080p、900p、720p、540p、360p和custom。GPU在颜色转换阶段缩放，桌面显示模式不变，WS/fMP4和WebRTC共用同一配置；原厂native来源不应用该设置。修改后重新启动视频生效。

通过已认证WebSocket发送，服务端保存后广播config.current，并在重连时补发：

```json
{"type":"config.set","scope":"video.resolution","encodingResolution":"540p"}
```

```json
{"type":"config.set","scope":"video.resolution","encodingResolution":"custom","maxWidth":1024,"maxHeight":768}
```

预设横屏最大尺寸为1920×1080、1600×900、1280×720、960×540、640×360；竖屏自动交换预设宽高。自定义宽高是固定方向的边界，必须为16至4096的偶数，面积不超过4194304；缺失、奇数或越界会拒绝。非custom档位清除残留自定义字段。

所有缩放保持宽高比、不放大、不裁切，输出对齐偶数。1920×1080在custom 1024×768下输出1024×576；1280×800在720p下输出1152×720。source恢复原尺寸，仍受现有编码器尺寸上限约束。

video.stats的encodingResolution表示选中档位，width/height表示实际输出，encodeMilliseconds表示该帧编码耗时；actualBitrate仍是编码字节移动平均，不能当成网络硬限速。降低分辨率会损失小字细节；本次固定桌面、QP26、相同帧数对照中，900p/720p/540p/360p的编码字节分别减少约29%/49%/65%/79%，不是所有画面的保证值。当前全I帧仍不保证300KB/s总带宽目标。


## Compute合并回读（2026-12-03）

GPU插件1.0.0-955ccfe39076默认将元数据和有界码流回读合并提交；码流突然增大时自动补拷贝，不改变现有远端设置、QP或编码分辨率。61和分发目录已更新；101保持睡眠待同步。原协议现默认使用原厂编码（Compute 开关关闭）；显式保存的开关值仍保留，修改后重连生效。61 自研 Compute 本轮原协议仍约29FPS，同步优化不保证其达到60FPS。

探针可用`--packet-readback staged`与默认`combined`比较；`--packet-prefetch-bytes 4`强制覆盖补拷贝，`--sequence burst`验证中途噪声突增。`--packet-stdout on`要求GPU内存编码，stdout输出二进制H264、stderr输出JSON；应使用提供的测试脚本连接二进制管道，避免PowerShell文本管道破坏码流。测试入口`npm run test:dx12-sync:windows -- -ProbeDirectory <目录> -FfmpegPath <ffmpeg.exe> -OutputDirectory <报告目录>`；可追加`-BoundsOnly`单独验证GPU容量错误拒绝。JSON schema 6区分有效字节、实际复制字节、提交次数、CPU事件等待次数与补拷贝次数。

脚本使用 RemoteGamepad 点击时，应保持 WebSocket 会话直到移动、按下和释放各自收到 `input.accepted`，并为每条请求传入不同 `id`；建议设置 60 秒整体超时。首次宿主输入初始化可能超过一秒，不能固定在发送后几百毫秒关闭连接。`input.pending` 表示视频输入尚未投递；回执只表示输入已交给当前后端，并不证明游戏控件已响应，后续应检查画面。
## UAC 安全桌面截图

普通桌面继续由插件直接抓取。要支持 `desktop.snapshot` 的 `gdi` 和 `dxgi` 抓取 UAC 安全桌面，先运行 `npm run build:secure-capture`，再在 Windows 管理员 PowerShell 中运行：

```powershell
npm run install:secure-capture:windows -- -AllowedUser '计算机名\用户名'
```

安装脚本将 `AascSecureCapture` 服务安装到 `%ProgramFiles%\AASCSecureCapture` 并以 LocalSystem 自动启动；可用 `-Source` 指定已构建的 `Aasc.SecureCapture.exe`。需要指定运行 Streamer 的交互用户。只安装插件、未安装助手时，普通桌面截图正常，遇到安全桌面会返回受控错误。

助手允许指定账户在活动控制台会话中的本地程序读取安全桌面截图，包括 UAC 弹窗；不要把此账户授予不可信程序。插件远端访问仍受原有令牌认证控制。当前实现限活动控制台，不覆盖其他远程桌面会话；服务不提供键鼠输入，UAC 操作可以继续使用原协议。

## 原协议与插件输入并存

固定版本的 Streamer 媒体补丁支持原协议连接期间通过 RemoteGamepad 同时发送键盘、鼠标及手柄状态，由原厂输入链路执行。原协议输入帧未及时到达时插件输入会报错；请保持连接，并以截图或实际界面响应确认操作。61 已实测插件按键及 UAC“否”按钮；原协议按键保持、滚轮、相对移动和长时切换仍待进一步验证。

## 原协议授权中转试验

在已有双向证书、网关授权、反向信令配置基础上，管理员可在 original-relay.json 设置 allowTurn 为 true。默认关闭。须使用本机受保护的绝对证书与密码文件路径，部署同版 BrowserMedia。连接仍须由控制端显式允许和目录核准，首次优先普通直达。

### 本次 WebRTC 路径

插件协议 v2 在获授权的 WebRTC 连接中显示本次路径选择。默认直达，可改为先直达后自动尝试授权中转，也可指定仅走 UDP 或 TCP 中转。TCP 仅在管理员启用时提供。重新应用会释放输入并重连视频，两次操作至少间隔 10 秒。重新连接设备后复位。是否经过中转以实际路径状态为准，控制仍走插件连接。明文 WebSocket 仅适用于可信隔离网络，不用于公网。

管理员可在插件私有数据目录建立受操作系统访问控制保护的 media-turn.json，包含 version 为 1、server 为 turn:主机名:端口、secret 为与受控 coturn 一致的 32–256 个可见 ASCII 字符、lifetime 为 300–86400 秒，tcp 默认为 false。只为同一 remote-access.json 委派同时授予 media 和 media.turn。未配置、管理员连接、回环或旧协议均不提供中转。密钥不得写入启动参数、日志或版本库。服务独立限制分配、目标和带宽。移除配置停止签发，已下发的短期凭据不能靠删除本地文件回收，紧急停用时还需在受控服务端回收分配。

### 签发密钥轮换

管理员先将原协议网关的 relayGrantPublicKeyFile 原子替换为包含旧、新两把 RSA 公钥的 PEM，再替换 Relay 的 --grant-key，确认新签名已被接受后移除旧公钥。每个文件使用独立受限普通文件，Linux 下 TLS、签名和 TURN 私钥文件仅限所有者读取。不可共用 TLS 与签名密钥。重复公钥、损坏文件或缺失均会拒绝后续验证或签发。TLS 监听证书不随签名密钥轮换，设备换证走既有登记流程。中转密钥须与服务端协调切换；删除本地文件无法强制回收现有分配。

建议对真实受控测试启用 relayWatchFile。隔离测试中直接连接的撤权监听耗时 8 ms，兼容签名续验耗时 14218 ms。这是单次测试结果。兼容模式在续验或短期授权到期前仍有延迟。

剪贴板工具可分别发送和读取文本、PNG，关闭自动同步后仍可主动请求。宿主图片上限 8 MiB，宽高各不超过 8192 像素。浏览器需要剪贴板权限，拒绝时可手动使用预览，在 HTTP 非安全来源上 API 可能不可用。切换目标、断线或更改同步开关会废弃未完成的请求。只有授予 clipboard 的委派才能操作。

协助申请到达时，已有插件控制者会显示在本机接待页。点「确认接管」前请核对旧连接标识、任务和申请人的权限。取消会保留原控制者，人员变更需重新确认，旧会话释放失败时拒绝这次接管。仅本机显式管理身份可接管，原协议独立连接不在此列表。

### 手机上主动共享给本机浏览器

接收者在宿主本机使用回环地址和显式管理令牌进入设备面板，创建一次性邀请。手机从设备页选择「共享本机」，填入电脑局域网地址、端口和邀请。通过可信方式核对双方显示的六位数字后，接收者先同意，手机用户再确认系统共享。手机可选择本次麦克风和悬浮停止按钮，接收页默认静音。通知、手机页面或接收端都可以停止。离开接收页、锁屏、撤销授权、续约失败都会结束。邀请有效 120 秒，单次最多 30 分钟。仅在可信本地网络使用，勿公开或持久保存邀请。

### 批注权限

仅在 `remote-access.json` 的受控配置中为需要协作的身份同时授予 `media` 和 `annotate`。没有 `input` 也能参加，只有组码不能建立会话。v2 连接显式建组或加入，最多四人，每条最多 16 点、每轴 0–10000、每秒 30 段。仅向当前成员转发，退出后不提供历史。

## 会话虚拟副屏

由宿主为受信任的临时身份授予 `display`，使用插件协议 2。Android 与 WPF 在设备工具里打开「会话虚拟副屏」，网页展开同名区域，先刷新实际显示器。宿主需要已安装相应显示服务，另有正常输出，且不存在冲突的原厂虚拟屏。确认操作后再等列表出现「本次副屏」。输入偶数宽高，宽 640–7680、高 480–4320，可交换宽高后应用，以回读为准。驱动可能不接受特定分辨率。创建不会自动切换采集源，也不改变默认分辨率。

变更前页面会说明要停止的音画、暂停的文件。恢复文件前需要结束本次副屏，取消会保留原任务。结束前请先把窗口移回原屏。断线后宿主只尝试回收本连接创建且归属明确的副屏。最后一屏、拓扑不明或正在切换时先恢复外接显示器，再核对结果。勿连续重发未确认的操作。

## 协助中的锁屏和临时静音

使用协议 2，在受信任的本机接待页批准本次协助。需在协助授权中明确配置 `requireConsent=true`，并按需分别授予 `workstation.lock` 与 `audio.mute`。未授予的功能保持不可用。先刷新会话工具中的状态，再确认某一操作。立即锁屏被系统接受后连接结束，只有读回确认后才显示已锁定。断开时锁屏仅针对本次连接，可提前取消。被撤销或存在其他控制者时不执行锁屏。再次解锁由宿主本人使用系统登录，不向远端提供系统密码。

临时静音可能影响被传送的声音。原先已静音时不会取得恢复权。恢复或退出时只尝试恢复原设备，设备切换后请在宿主确认原输出状态。提示待核对时先刷新状态，切勿按未知结果推定已恢复。

### 原协议会话有效期

配对到期时监听连接会关闭。只启用签名续验时，新凭证可能受配对截止限制，相同截止不会延长当前会话。启用监听可缩短手动撤权到本机断开的等待。

已建立的原协议聚合出现 ICE 暂失时，先保留原通道等待恢复。此时输入及画面可能停顿。底层确认失败、信令结束或授权失效后关闭会话，核对网络和权限后再手动连接。此等待不延长授权。

## Windows 更新提示

交互桌面的宿主托盘启动后检查一次发布清单，发现差异时可从右键菜单打开固定 ZIP 下载地址。下载后应先核验来源并按原安装方式更新，组件包不包含用户绑定和配置。
