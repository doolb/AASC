# 自测与分阶段验证记录

<a id="native-admin"></a>
## 2027-01-01 · 原生会话本地管理

在 `virtual-desktop-client` 目录执行 `npm run test:native-desktop -- --stress`，其中 `scripts/test-native-admin.py` 把 `VD_TEST_LINUX_HOST` 指向本地构建的 LinuxUnifiedHost。所有文件、证书及服务创建在本轮临时目录，清除 DISPLAY 和 VD_ACCOUNT 后运行。

- 全新目录初始化成功，重复初始化被拒绝。证书、口令和策略仅当前用户可读。重新查询的指纹与初始化一致。
- 目标登记、错误参数拒绝、只读屏幕检查、移除、授权及本机列表正确。活动连接可见，按 ID 停止后不再列出，撤权后重连失败。
- 现场未重启或替换用户正在使用的 X11、办公或原协议服务。媒体验证详见[网关记录](../../virtual-desktop-streamer/docs/self-test.md#native-targets)。

<a id="fusion-20261229"></a>
## 2026-12-29 · Linux X11 统一宿主、办公与 WPF 融合

[使用说明](usage/linux-fusion.md) · [WPF 验证](../../virtual-desktop-client/docs/self-test.md#office-x11-fusion) · [插件验证](../../virtual-desktop-streamer/docs/self-test.md#office-x11-fusion)

在 arch0 已抽取核心、准备依赖的工作区执行。隔离检查需要 Xvnc、Openbox、X11 工具、Python 及脚本列出的模块。只使用临时桌面和测试用户的身份。

```sh
npm run test:core
npm run test:unified
npm run test:unified:isolated
npm run test:linux:fusion
npm run build:windows
npm run package:linux
```

- 协议核心 6/6、通用会话 37/37、隔离集成 60/60。一次构建后，启动脚本的 `--fusion` 检查连续五轮各 20 项通过。没有窗口管理器时仍可办公，管理器就绪并重连后才启用窗口能力。覆盖匿名和缺少应用权限的拒绝、屏保期间拒绝清单、插件输入和办公画面、屏保退出后恢复、真实图标、最小化还原、窗口销毁及释放后旧标识失效。
- Windows 交叉编译 0 错误。Linux x64 发布核验 45 项。解出发行包，在私有 Xvnc 1280×800、Openbox、PipeWire 独立监听源下复核 SHA256SUMS 和 `--list`。按[使用说明](usage/linux-fusion.md)显式启用插件，设置 libx264、25 fps、5000 kbps。两个真实 X11 测试窗口分别命名 VD-Green、VD-Blue，绿色、蓝色背景用于验证客户端呈现。没有占用用户当前桌面。
- 61 上的 WPF 连接 arch0，原协议四路与插件 38960 各得到 14 次同时建立的 TCP 样本，累计 129 帧、609 个非静音 PCM 块。客户端首屏 7116 ms，宿主前 5.08 秒实际 18.9 fps。该轮在并发编译和软件编码下运行，不代表硬件编码性能。局域网和公网办公入口均完成三个档位的清单、窗口切换、画面、声音、停用和断开检查。随后由 Explorer 实际任务栏点击切换并核对画面。
- 另由公网机器运行 WPF 共用的 .NET 10 连接和画布组件，借助临时 mTLS 测试信令、真实 STUN 和 UDP，确认 IPv4 QUIC 两端均为 srflx。只有测试信令通过回环转发，办公数据走打洞直连，未用 TURN。连接 5948 ms，首屏 511 ms，两个窗口呈现分别 1024、520 ms，收到 552960 B 音频、138 个非静音块。临时身份仅用于本轮，结束后清理。此项未启动公网机器的 WPF 图形界面。
- 从 arch0 通过公网 HTTPS 回读 Linux x64 发布包，核对 12,765,803 B 和整包摘要。归档的 45 个条目全部为相对路径下的普通文件，逐个匹配其中的 `SHA256SUMS.txt`，并复核 LinuxUnifiedHost、BrowserMedia、OfficeTransport 的可执行权限。备份目录的六份发布包均通过 `sha256sum -c SHA256SUMS.txt`。

## 阶段 A：编译与兼容性自测（✅ 已全部通过）

- **收敛轨迹（17 轮可复现迭代）**：
  - 历史 ILSpy 裸导：`1,850` 错误（482 文件）
  - Round 1（dnSpyEx 6.6.0 / 2.4 引擎对照）：`23,897` 语法错（2,259 文件，但完整导出 16 个 WPF `.xaml`）
  - Round 2–4（`IlPreprocessor v2/v3` + `ModernDecompiler 9.1` + `Facades/netstandard.dll`）：`71` → `3,026` → `1,220`（语法错清零）
  - Round 5–10（19 个匹配 NuGet + `IlPreprocessor v4/v5` + `SourceRecovery` R6–R13）：`358` → `224` → `166` → `1` → `0`（声明阶段全通）
  - Round 11–14（方法体暴露 + `IlPreprocessor v6/v7` 全量精确同步 819/819 泛型 `MemberRef` + `SourceRecovery` R14–R26）：`923` → `620` → `17` → **`0`**（纯原版 `5add9376...` `arch0` 49.0s + Windows 本机 146s 双端 `0 Error`，`CompatibilityTests 28/28` 通过）
  - Round 15–17（按用户要求切换为最新 `StreamerPatch patch-media` 补丁包 `095f989c...` + `SourceRecovery` R27–R29 + `ProductVersion = 1.34.19.0` 修复）：`15` → `2` → **`0`**（`arch0` 44.3s + Windows 本机 70.1s 双端 `0 Error`）
- **最新 `CompatibilityTests` 结果（`32/32` 通过，`0` 失败）**：
  - 重编译产物：`src/VirtualDesktop.Streamer/bin/Release/net471/VirtualDesktop.Streamer.exe`（Windows 本地签名后隔离副本 SHA-256 `2073069240d9164a42f0ae9c22111ff5c622fe72fe52b6be45fb8507e17aa56e`，非原版复制）
  - `VirtualDesktop.Streamer 1.34.19.0`、`AssemblyInformationalVersion = 1.34.19.0`、`AMD64`、`net471`、`App::Main`、`<Module>..cctor`（指令数=2）
  - 全部 13 个核心业务类型 + 3 个插件宿主桥接类型（`PluginBootstrapBridgeV2` / `NativeMediaBridgeV1` / `PluginEncoderV1`）齐全
  - `VirtualDesktop.Streamer.g.resources`、`MipmapCS.cso`、`VirtualDesktop.Streamer.ObfResources.resources` 齐全
  - 39 个非框架程序集引用全部就绪、残留 SmartAssembly 代理委托 `0` 个

## 阶段 B：Windows 实机启动验证（`192.168.1.61`，隔离目录 `D:\Temp\vd-streamer-rebuild-run`，✅ 已通过）

- 本地受信任开发代码签名证书（`CN=AASC Local Dev Rebuild`，指纹 `47816C5E2A61685237EF1A92F75EC9DCE3692516`）签名后原版未修改 `WinVerifyTrust` 校验返回 `Valid`。
- 启动 PID `9044`，WPF 主窗口（`700x516`，标题 `Virtual Desktop Streamer`）像素级还原渲染，左下角正确显示 `版本 1.34.19`，正常解密并读取 `C:\ProgramData\Virtual Desktop\StreamerSettings.json` 中 Meta 账号 `<本机账号>`（配置文件验证前后哈希完全一致）。
- 原生模块 `VirtualDesktop.Shell.Native.dll` 与 `libVirtualDesktopAMF.dll` 从隔离目录正常加载；`Plugin.Host` 在 `38890` 正常响应（`gpu-encoder` 与 `plugin-dashboard` `running: true`）；`C:\ProgramData\Virtual Desktop\StreamerLog.txt` 无任何错误日志。
- 连续运行 `12m41s` 稳定无异常，执行 `VirtualDesktop.Streamer.exe -exit` 优雅退出（退出码 `0`，进程干净终止）。验证结束后已恢复生产目录 Streamer（PID `4608`）并核对配置文件无损。

## 阶段 C：宿主能力验证（✅ 已通过）

- **局域网发现与加密认证**：`UDP 0.0.0.0:38850` 与 `UDP [::]:38850` 双栈监听正常；运行 `subproject/virtual-desktop-client/tests/DiscoverySmoke` 对 `192.168.1.61` 实测通过：`临时源端口发现、原 RSA/AES 解码及 Computer 反序列化通过`。
- **四通道与音视频编码**：`TCP 38810 / 38820 / 38830 / 38840` 全部正常建连与断开释放；AMD AMF 硬件 H.264 `1280×800 @ 60 fps` 桌面采集编码与系统音频回环采集发送正常。
- **输入注入**：Android 真机触控拖动实时驱动 Windows 桌面鼠标从 `(1214, 13)` 移动至 `(385, 281)`（`MOVED=True`）。

## 阶段 D：未修改现有客户端兼容验证（✅ 双端均已通过）

1. **未修改 WPF 客户端**（`D:\AASC\Tools\NativeWpf\client\Client.Wpf.exe --direct-test 192.168.1.61 <本机账号>`）：
   - 首轮：`exit=0, passed=true, error=null, 30 帧 1280×800 NV12, 视频 837,468 B (60 包/0.954s), audioPlaying=true, 音频 337,536 B, dropped=0, frameLatency p50=4ms, presented p50=17ms`。
2. **未修改 Android 客户端（ADB 真机 `192.168.1.6:5555` `SM_N9500`，`com.aasc.virtualdesktopclient v0.4`）**：
   - 原协议四通道 `38810/38820/38830/38840` 全部 `Established`，真机屏幕截屏确认完整显示 Windows 实时桌面：`视频：H264 1280×800`，实测 `59.1–60.9 fps`，总帧延迟 `~25.1–27.2 ms`（编码 `6.9–7.5ms` · 网络 `2.5–6.0ms` · 解码 `14.3–15.1ms`），触控鼠标移动生效，断开后四通道完整释放且 `UDP 38850` 保持监听。

## 阶段 E：连续运行与多次重连稳定性验证（✅ 已通过）

- 连续 3 轮 WPF 连接 / 推流 / 断开 / 重连测试全部通过（累计 4/4 成功）：
  - R1：`30 帧, 视频 529,124 B, 音频 191,232 B, dropped=0, p50=5ms, Host WS=241.4MB`
  - R2：`30 帧, 视频 529,947 B, 音频 196,992 B, dropped=0, p50=5ms, Host WS=278.7MB`
  - R3：`30 帧, 视频 633,347 B, 音频 193,536 B, dropped=0, p50=5ms, Host WS=316.0MB`
- 3 轮 + Android 真机连接后 `UDP 38850` 保持监听、`StreamerLog.txt` 零错误、优雅退出码 `0`。

## 第二阶段：`Plugin.Host` 与 `RemoteGamepad` 兼容实机验收（2026-12-28，✅ 已全部通过）

- **单元测试与构建自测**：
  - `subproject/virtual-desktop-streamer/tests/HostTests`：**`858/858`** 全部通过（含 5 项新增 `VendorMetadataResolver` 与 `NativeEncoderConfiguration.Bind` 桥接单测）。
  - 重编译宿主（含 `_RebuildMetadataV1.cs`）：`arch0`（`45.7s`）与 Windows 本机 `192.168.1.61`（`91.5s`）双端 `0 Error` 编译通过；`CompatibilityTests` **`33/33`** 全部通过。
- **隔离实机三插件与双路径验收**（`D:\Temp\vd-streamer-rebuild-run\VirtualDesktop.Streamer.exe`，PID `7836`，SHA-256 `fdd47254d774e689...`）：
  - `http://127.0.0.1:38890/plugins`：**`gpu-encoder`、`plugin-dashboard`、`remote-gamepad` 三者全部 `running: true, error: null`**；`TCP 38890 / 38960 / 38961` 与 `UDP 38850` 全部同时监听。
  - **路径 1（插件通道 `Client.Wpf.exe --native-test 192.168.1.61 38960`）**：`exit=0, passed=true, error=null, connectionMode=plugin, transport=fmp4, 30 帧 1280×800 NV12, 视频 867,235 B, audioPlaying=true, 音频 495,360 B, dropped=0, frameLatency p50=5ms`。
  - **路径 2（原协议四通道 `Client.Wpf.exe --direct-test 192.168.1.61 <本机账号>`）**：`exit=0, passed=true, error=null, connectionMode=direct, transport=direct, 30 帧 1280×800 NV12, 视频 603,475 B, audioPlaying=true, 音频 270,720 B, dropped=0, frameLatency p50=5ms, over100=0`。
  - 双路径验证后全部 3 个插件持续 `running: true`、`UDP 38850` 保持监听、`StreamerLog.txt` 零错误、`-exit` 退出码 `0`；随后已无损恢复生产目录 Streamer。

## 里程碑 1：`.NET 10` 跨平台原协议核心库验证（2026-12-28，✅ 已全部通过）

- **自动抽取与双端零错误编译**：
  - `npm run extract:core` 从 `src/VirtualDesktop.Streamer` 自动计算最小协议闭包：**162 个纯托管跨平台文件，0 个 `DllImport`**，生成 `src/VirtualDesktop.Protocol.Core/`（被 `.gitignore` 忽略）及报告 `artifacts/reports/protocol-core-extract.json`。
  - `npm run build:core` 在 Linux `arch0`（`.NET 10.0.11`，`7.63s`）与 Windows `192.168.1.61`（`.NET 10.0.405`，`15.91s`）双端均 **`0 Error`** 编译通过。
- **Linux `arch0` 全链路协议闭环自测（`npm run test:core`，`6/6 PASSED`）**：
  - `T1_CrossPlatformAssemblyAndMetadata`：确认 `VirtualDesktop.Protocol.Core.dll` 零引用 `Presentation*`/`WindowsBase`/`WinForms`/`ServiceModel`/`SharpDX`。
  - `T2_Udp38850DiscoveryAndPairingAndKnock`：验证 UDP 38850 原协议 RSA-1024/AES-256-CBC 发现、`IPairingPromptBackend` 未知账号配对批准加白、及 17 字节 `ConnectionID` 唤醒事件。
  - `T3_FourChannelAesLoopbackControlVideoAudioInput` & `T4_FourChannelPlainLoopbackControlVideoAudioInput`：验证四通道在 AES 加密与明文双模式下，Control 通道大端长度头 `NetMessage` 双向收发、Video 通道 3 字节起始码 Annex-B→AVCC 转换与 `ObfT_3DD2` 帧头封装、Audio 通道 1920B PCM 收发、以及 Input 通道 LZ4+`XxHash3` `ObfT_3DA1` 解包派发至 `IInputInjectionBackend` 全通过。
  - `T5_CredentialRotationAndCleanDispose`：验证会话密钥/ConnectionID 轮换与 `DisposeAsync` 干净释放。
  - `T6_UnmodifiedClientDirectProtocolDiscovery`：在独立 `AssemblyLoadContext` 中直接加载未修改客户端 `subproject/virtual-desktop-client/artifacts/direct-protocol/VirtualDesktop.Net.dll` + `VirtualDesktop.Interfaces.dll`，调用原厂 `ComputerDiscoveryClient`、`AesStream` 与 `ComputerSerializer` 对 Linux `.NET 10` `UnifiedProtocolHost` 执行真实 UDP 38850 发现并校验 `Name`/`ConnectionID`/`Key` 100% 一致。

## 2026-12-28 统一宿主实机回归

### 交付前重跑

在 arch0 使用 .NET SDK 10.0.111。以下结果来自同一次连续执行，复用了本机授权的恢复输入与协议 DLL。

| 命令 | 结果 |
|---|---|
| `npm run build:tools`、`npm test` | 七个恢复工具构建成功，依赖目录 4/4，net471 兼容性 33/33 |
| `npm run extract:core`、`npm run build:core`、`npm run test:core` | 176 份纯托管源码、4 份 C# 模板，0 个 DllImport，无 WPF、WCF、SharpDX 引用，6/6 |
| `npm run build:linux`、`npm run test:unified` | 0 错误，基础检查 37/37 |
| `npm run test:unified -- --live`、`npm run test:unified:isolated` | HDMI1 48/48，独立 X11 双屏 60/60。两组均含基础检查 |
| `npm run build:windows` | EnableWindowsTargeting=true 构建及 BrowserMedia 发布成功，0 错误。WindowsUnifiedHost.dll 的 SHA-256 与两次 Windows 报告相符，均为 `f5bc6a14789b22af5758d685a3b1fa9aa9ea29d943a786ab33f649fdd04c5d83` |

原协议源码的三处 CA1416 提示对应 IsDnsEligible、AllowNatTraversal 和 KeepAliveValues。逐处核对均有 PlatformID.Win32NT 条件。另有 Open.NAT 的 NU1701 兼容性警告。未修改原始恢复源码或屏蔽警告。

### Linux 平台检查

在 arch0 的 X11 登录会话执行 `npm run extract:core && npm run build:core && npm run test:core`、`npm run build:linux`。已验证抽取闭包 176 份托管源码、原协议 6/6。使用 `npm run test:unified -- --live` 在 HDMI1 完成 48/48。另用 `npm run test:unified:isolated` 验证 60/60，独立 Xvnc 的两次连接均切换 400×600 左右屏，双向剪贴板文本与 PNG 比特一致，不提供 Pulse 设备时正常发送持续静音。首次剪贴板测试错误地假定客户端提供与宿主同名的读流接口，修订为客户端的 ReadBytes 后通过。

### 未修改 Android 与 WPF 基线

手机 SM_N9500 运行原有 0.4，APK 摘要 SHA-256 为 `4ed1fb4608572e32060f792430499d3e56166dbb729ba44fff9f9b83a01b7076`。新 LinuxUnifiedHost 进程 589963 使用 Xorg :0 和 VAAPI。通过 DiscoverySmoke 的同机源端口模式及两轮 adb 真机连接。各轮均有同一 PID 对手机的四路 ESTAB，第二轮换用新端口。截图核对实时 X11 时钟、移动指示、触控操作和键盘计数。在 /dev/input 中确认 AASC Virtual Gamepad 的 EV_KEY 305 按下和释放。

| 项目 | 首次连接 | 返回后再连 |
|---|---:|---:|
| 发送视频帧 | 1772 | 1627 |
| PCM 字节 | 6787200 | 6005760 |
| 非静音块 | 401 | 401 |
| 末次输入帧号 | 2254 | 1982 |
| 手机截图帧率 | 43.1 | 49.1 |
| SurfaceFlinger 采样帧率 | 44.0 | 45.6 |
| 手机截图估算延迟 | 22.8 ms | 18.8 ms |

测试音经本机 PipeWire 的 auto_null.monitor 进入捕获，手机 AudioFlinger 轨道 2073 和 2081 为 48000 Hz 双声道，采样点无欠载。没有通过麦克风或听音人确认声压。截图中的编码项缺失，网络时延以 ICMP 往返的一半估算，不能当作物理端到端时延。

Windows 机的历史 WPF 包在加密直连时失败。使 DirectRemoteSession 持有 AES 到通道释放后，重新编译，使用 `--direct-test` 直连 15 秒，819 帧、丢 3 帧，帧延迟中位 8 ms、p95 为 23 ms，音轨播放 2993280 字节。Android 基线测试没有安装替换包。

<a id="net10-20261228"></a>
## 2026-12-28 · M3 Windows 实机

- arch0 运行 `npm run build:windows`，Windows 目标和网关发布成功，0 个错误。Open.NAT 2.1.0 保留 NU1701 兼容性警告。插件侧 [HostTests 和 BrowserMedia](../../virtual-desktop-streamer/docs/self-test.md#net10-20261228) 分别通过 885 和 42 项检查。
- 首次在 192.168.1.61 交互桌面运行隔离脚本，轮次 `e12a5d55c52b4b72ace055446b505dc8`，进程 8448，12 秒内直接路径 540 帧、插件路径 500 帧。实机门槛通过后才开始移除旧客户端入口。
- 复测发现桌面节能时 GDI 采集变慢。验收时启用临时显示保活，按实际采样时间输出，不复制帧凑足目标帧率。普通启动默认不保活。
- 最终命令 `.\scripts\run-net10-isolated.ps1 -AllowIdleExit -CheckCompute -Seconds 16`，轮次 `8615248f426d4d1d9cf5fc5ec8833b6d`。偏移端口进程 8488，插件标准视频 542 帧，DXGI + D3D12 计算编码 467 帧。预检后两次确认无活动会话，正常退出生产进程 10980。

| 标准端口进程 17900 | --direct-test | --native-test |
|---|---:|---:|
| 测试时长 | 16 s | 16 s |
| 分辨率 | 1280×800 | 1152×720 |
| 显示帧数 / 丢帧数 | 749 / 0 | 759 / 0 |
| 每秒显示帧数 | 46.81 | 47.44 |
| 客户端帧延迟 p50 / p95 | 3 / 10 ms | 3 / 9 ms |
| PCM 字节数 | 3054720 | 3066240 |
| 播放器报告播放中 | 是 | 是 |

原协议发现使用 UDP 38850。直连时四条 TCP 连接归属同一个进程。验证前后 `gpu-encoder`、`plugin-dashboard`、`remote-gamepad` 均运行。核验 HTTP.sys 38890 和 38960 注册归属以及 38961 双向 TLS。隔离目录使用临时身份，清理凭据后恢复生产进程 9876。检查 UDP 38850、两个 HTTP 注册、38961 口及四项生产文件摘要。脚本 `passed=true`。未在生产目录安装、覆盖或替换程序。

## 2026-12-28 · M4 统一入口回归

在同一个 X11 登录桌面上以 `npm run start:linux -- --account-stdin --fps 60 --kbps 16000` 启动新进程 649956。再次用 `test:discovery` 的 `--stdin --same-host` 参数，已占用的 UDP 38850 保持运行，临时源端口发现并反序列化通过。手机经原协议连接时，首轮两次执行 60→30→60，四条 TCP 均连续，四次窗口的 PCM 最大发送空隙为 15、17、13 和 14 ms。两次从设备页面主动连接后都回到监听，正常关闭进程后释放 UDP 和输入设备。

[客户端报告](../../virtual-desktop-client/docs/self-test.md#unified-20261228)记录四次实际 WPF 直连、SM_N9500 两次 330 秒采样、版本与资源检查。新版 WPF 另在 192.168.1.61 复验 `-PreflightOnly -CheckCompute -Seconds 16`。进程 4116，常规和计算编码各显示 351 和 427 帧，生产宿主 9876 仍在监听。该补测与此前标准端口的 M3 验证各自使用独立目录。
