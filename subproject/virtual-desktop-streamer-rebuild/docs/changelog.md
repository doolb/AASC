# 变更记录

### 跨平台原协议宿主

- ✅ [2026-12-28] Linux X11 原协议直连与 Windows .NET 10 统一宿主通过实机验收
  - scripts/extract-protocol-core.cjs 和 tools/ProtocolCoreTemplates 新增完整 FrameData、短读与分帧处理、设置同步和控制消息表。抽取 176 个纯托管文件，保留原 6 项互操作测试。
  - UnifiedHost.Platform 链接既有桌面平台实现。LinuxUnifiedHost 实测 HDMI1、VAAPI、48000 Hz PCM、XTEST 和 uinput。未改动的 SM_N9500 两次直连均有动态画面。WPF 修复加密对象过早释放后通过。
  - WindowsUnifiedHost 提供 WPF 设置、账号和托盘，集成 .NET 10 插件、TLS 网关与硬件编码。run-net10-isolated.ps1 通过独立目录预检、正式端口双路径和正常恢复。
  - UnifiedHostTests 实测 HDMI1 48 项、隔离 X11 60 项。另加依赖目录选择测试，保留原 net471 恢复脚本与兼容性检查。命令、实机数据和限制详见[自测](self-test.md)。
  - 清理后的 Android 0.7 和 WPF 真实直连 Linux。两轮手机 330 秒采样均无音频欠载或跳写。WPF 另在 Windows 新进程复验插件常规及计算编码两条路径。

### Virtual Desktop Streamer Windows 宿主源码恢复工程

- ✅ [2026-12-28] 完成里程碑 1：抽取 `.NET 10` 跨平台原协议核心库 `VirtualDesktop.Protocol.Core` 及统一原协议编排器
  - 新增 `subproject/virtual-desktop-streamer-rebuild/scripts/extract-protocol-core.cjs`、`tools/ProtocolCoreTemplates/{VirtualDesktop.Protocol.Core.csproj,HostBackends.cs,UnifiedProtocolHost.cs}`、`tools/ProtocolCoreTests/{ProtocolCoreTests.csproj,Program.cs}`，更新 `package.json`（`extract:core`/`build:core`/`test:core`）、`.gitignore` 及 `docs/{design/protocol-core.md,spec/protocol-core.md,task/2026-12-28_抽取NET10跨平台原协议核心库.md,self-test.md,todo.md}`。
  - 自动闭包抽取收敛为 162 个纯托管跨平台协议文件（0 个 `DllImport`，零 WPF/WCF/SharpDX 引用），封装 `IDesktopCaptureBackend`、`IAudioCaptureBackend`、`IInputInjectionBackend`、`IPairingPromptBackend`、`IHostSettingsStore` 与 `UnifiedProtocolHost`（命名空间 `Aasc.VirtualDesktop.Host`）。
  - 验证结果：Linux `arch0`（`.NET 10.0.11`）与 Windows `192.168.1.61`（`.NET 10.0.405`）双端 `0 Error` 编译通过；`arch0` 运行 `npm run test:core` **`6/6 PASSED`**（含未修改客户端原厂 `VirtualDesktop.Net.dll` UDP 38850 RSA/AES 发现互操作、配对加白、17 字节唤醒及四通道 AES 加密/明文全链路闭环）。
- ✅ [2026-12-28] 完成第二阶段 `Plugin.Host` 与 `RemoteGamepad` 兼容桥接及双路径实机验收
  - 新增 `subproject/virtual-desktop-streamer-rebuild/tools/SourceRecovery/Templates/RebuildMetadataV1.cs`，更新 `scripts/restore-dependencies.cjs` 与 `tools/CompatibilityTests/Program.cs`（增至 33 项校验）。
  - 在 `subproject/virtual-desktop-streamer/src/Plugin.Host/` 新增表驱动 `VendorMetadataResolver.cs`，更新 `NativeMediaBackend.cs`、`NativeEncoderBridge.cs`、`NativeEncoderConfiguration.cs` 与 `tests/HostTests/EncoderConfigurationChecks.cs`（原版 MVID 直通零回归，重编译宿主走 `RebuildMetadataV1` 强类型查表）。
  - 验证结果：`HostTests` `858/858` 全通过；`arch0` 与 Windows `192.168.1.61` 双端 `0 Error` 构建，`CompatibilityTests` `33/33` 全通过；隔离目录实机验证 `gpu-encoder` / `plugin-dashboard` / `remote-gamepad` 全部 `running: true, error: null`，`TCP 38890/38960/38961` 与 `UDP 38850` 同时就绪，未修改 `Client.Wpf.exe --native-test`（fMP4 867 KB + 音频 495 KB, `dropped=0, p50=5ms`）与 `--direct-test`（直连 603 KB + 音频 270 KB, `dropped=0, p50=5ms`）双路径全部通过，验证后无损恢复生产 Streamer。
- ✅ [2026-12-27] 完成第一阶段可重复源码恢复流水线搭建、双端零错误编译与 Windows 实机全链路验收
  - 新增自动化工具链与脚本：`subproject/virtual-desktop-streamer-rebuild/tools/{AssemblyInspector,DependencyAnalyzer,IlPreprocessor,ModernDecompiler,ResourceRecovery,SourceRecovery,BuildErrorAnalyzer,CompatibilityTests}/`、`scripts/{inspect.cjs,preprocess.cjs,export.ps1,export-modern.cjs,restore-dependencies.cjs,recover-source.cjs,build.cjs,build.ps1,analyze-errors.cjs,test.cjs,run-isolated.ps1}`、`tools/SourceRecovery/Templates/ModuleInitBootstrap.cs`。
  - 完成 `dnSpyEx 6.6.0`（完整还原 16 个 WPF `.xaml`，2.4 引擎 C# 基线 23,897 错误）与 `ICSharpCode.Decompiler 9.1`（`IlPreprocessor v7` + `Facades/netstandard.dll`）实测对比与工程融合。
  - `IlPreprocessor v7` 实现不透明谓词折叠（4,086~4,088）、CFG 栈槽精确内联全部 `MemberRefsProxy`（4,061~4,062，跳过 0）、精准剥离 `SmartExceptionsCore`（120,241~120,243，跳过 0）、全量精确同步泛型 `MemberRef`（818~819，未匹配 0）、属性/事件 `value` 参数名恢复及托盘资源 `ObfResources.resources` 同步。
  - 核验并替换 19 个匹配版本 NuGet 包（保留定制 `SharpDX.*`/`Xenko.*`/`WindowsAPICodePack`/`ParallelExtensionsExtras`），编写 29 条确定性 `SourceRecovery` 规则并修复合并特性导致的 `AssemblyInformationalVersion`（恢复为 `1.34.19.0`）；按用户要求切换至最新 `StreamerPatch patch-media` 补丁包（`a629c87f9`，含 `PluginBootstrapBridgeV2`/`NativeMediaBridgeV1`/`PluginEncoderV1`）。
  - 验证结果：
    - 阶段 A：`arch0`（`44.3s`）与 Windows `192.168.1.61`（`70.1s`）双端均 **`0 Error`** 编译通过；`CompatibilityTests` **`32/32`** 全通过。
    - 阶段 B–E：隔离目录 `D:\Temp\vd-streamer-rebuild-run` 本地开发签名通过原版 `WinVerifyTrust`，WPF 主窗口显示 `版本 1.34.19` 与账号 `<本机账号>`；`DiscoverySmoke` 通过 `UDP 38850` RSA/AES 发现；未修改 `Client.Wpf.exe --direct-test` 连续 4/4 轮通过（`1280×800 NV12`, `audioPlaying=true`, `dropped=0`, `p50=4~5ms`）；未修改 Android 客户端（ADB 真机 `192.168.1.6:5555` `SM_N9500`）四通道 `38810-38840` 全部 `Established`，实测 `H264 1280×800 @ 59.1–60.9 fps`，总帧延迟 `~25.1–27.2ms`，触控鼠标移动生效，优雅退出码 `0`；验证后已无损恢复生产 Streamer（PID `4608`）。
