# Virtual Desktop Streamer Windows 宿主源码恢复设计

## 1. 目标与边界

本子工程（`subproject/virtual-desktop-streamer-rebuild/`）建立了一套**可重复、可审计、可双端零错误编译、可在 Windows 实机真实运行的 C# 源码恢复流水线**，支持从以下两种已核验 1.34.19.0 输入程序集完整恢复工程：

1. **纯原版官方程序集**（Authenticode `Valid`）：`VirtualDesktop.Streamer-src.exe`（SHA-256 `5add9376b645184500b22336d526230156ef0d7385321b650d36798e5072c080`）。
2. **最新插件宿主补丁程序集**（默认输入，按用户明确要求采用最新 `StreamerPatch patch-media` 补丁，含 `PluginBootstrapBridgeV2` / `NativeMediaBridgeV1` / `PluginEncoderV1` + `本地` 离线 `UpdateHelper`）：`artifacts/original/patched-latest/VirtualDesktop.Streamer.exe`（SHA-256 `095f989c253e3ff948b0c16c41a07535bcd29bcea5c372309bc1fe6d3ee7492c`，由最新 `a629c87f9` 补丁器对 `8412fb16...` 生成）。

核心边界（第一阶段已达成）：
- 目标框架保持 `.NET Framework 4.7.1` / Windows x64 / WPF，完整保留原版认证、`WinVerifyTrust` 校验、通信协议、音视频编解码与 WPF 界面行为。
- 暂未实施 `.NET 10` 迁移、Linux/ARM64 移植、协议重写、修改客户端、新增 Desktop DataChannel 或改动生产目录。

## 2. 工具对比结论（dnSpyEx 6.6.0 vs ICSharpCode.Decompiler 9.1）

实测在同一预处理程序集上对比两者导出结果：
- **dnSpyEx 6.6.0（`dnSpy.Console.exe`）**：内置 `dnSpy.BamlDecompiler` 可完整还原全部 **16 个 WPF `.xaml`**（已保留至 `_DnSpyXamlReference/` 供查阅与后续界面编辑），但 C# 反编译引擎停留在 `ICSharpCode.Decompiler 2.4`，无法解析 Roslyn `<>c` 闭包与 `calli`/`delegate*`，基线编译产生 **23,897 条**语法错误（2,259 文件）。
- **ModernDecompiler（`ICSharpCode.Decompiler 9.1.0.7988` + `net471/Facades`）**：启用 `CSharp12_0` + `FunctionPointers = true` 并提供 `Facades/netstandard.dll` 搜索路径后，语法错误直降为 **0 条**。
- **最终组合策略**：以 `dnSpyEx 6.6.0` 承担 IL 分析、原始校验与 BAML→XAML 还原，以 `ModernDecompiler 9.1` 承担主 C# 源码导出，以 `ResourceRecovery` 精确保留原版编译态二进制嵌入资源（含 `VirtualDesktop.Streamer.g.resources`、`MipmapCS.cso`、`VirtualDesktop.Streamer.ObfResources.resources`），确保 Linux (`arch0`) 与 Windows 双端编译产物在 `App.InitializeComponent()` / `MainWindow.Connect()` ID 上与原版 100% 一致。

## 3. 已落地流水线架构

```text
[原版或最新 patch-media EXE]
   │
   ▼
[1. AssemblyInspector] ──► 元数据/资源/签名/差异报告 (artifacts/reports/assembly-inspect.json)
   │
   ▼
[2. DependencyAnalyzer] ─► 解析 1,695/1,695 代理委托字段 + 扫描第三方非公开耦合（实测 0 处）
   │                       ──► artifacts/reports/dependency-inventory.json / .md
   ▼
[3. IlPreprocessor v7] ──► Stage 0: 折叠 4,086~4,088 个不透明谓词 + 清理死指令
   │                       Stage 1: CFG 前向栈槽模拟内联 4,061~4,062 个 MemberRefsProxy（跳过=0）
   │                       Stage 2: 精准剥离 120,241~120,243 个 SmartExceptionsCore 包装（跳过=0）
   │                       Stage 3: 预反序列化 CA typeof、解除 81 个错加 sealed、恢复属性/事件元数据、
   │                                保留 CS$<> 与闭包可见性、暴露 5 个含混淆异步状态机的 ObfClosure_*、
   │                                恢复 set_/add_/remove_ 的 value 参数名、全量精确同步 818~819 个泛型 MemberRef（未匹配=0）、
   │                                规范化托盘资源为 VirtualDesktop.Streamer.ObfResources.resources 并同步 ldstr
   ▼
[4. ModernDecompiler 9.1 + dnSpyEx 6.6.0] ─► 12,088~12,091 个 .cs + 16 个参考 .xaml
   ▼
[5. restore-dependencies + ResourceRecovery + SourceRecovery]
   │  - 19 个已核验匹配版本 NuGet 包（保留定制 SharpDX.* / Xenko.* / WindowsAPICodePack / ParallelExtensionsExtras）
   │  - 注入 _ModuleInitBootstrap.cs（[ModuleInitializer] 恢复全部 9 个 <Module>..cctor 静态初始化）
   │  - 29 条确定性源码恢复规则（含 AssemblyInformationalVersion 恢复 1.34.19.0 与 PluginEncoderV1 覆写适配）
   ▼
[6. 双端零错误编译 + CompatibilityTests (32/32)]
   │  - arch0 (.NET SDK 10.0.111) 与 Windows 192.168.1.61 (.NET SDK 10.0.405) 均 0 Error 编译通过
   ▼
[7. 隔离实机验收 (D:\Temp\vd-streamer-rebuild-run)]
   - 本机自签代码签名证书通过原版未修改 WinVerifyTrust 校验
   - 阶段 B–E 实机与未修改 WPF / Android 真机联调全部通过
```

## 4. 第三方依赖核验与替换清单（已实机验证）

- **经验证无非公开耦合，采用匹配版本 NuGet 替换（19 个包）**：
  `SteamKit2 2.3.0`（保留 `PICSRequest(..., only_public)` 签名）、`protobuf-net 3.2.30`、`NLog 5.3.4`、`Newtonsoft.Json 13.0.3`、`K4os.Compression.LZ4 1.3.8`、`Open.NAT 2.1.0`、`ZString 2.6.0`、`DirectShowLib 1.0.0`、`MediaFoundation 3.1.0`、`SharpClipboard 3.5.2`、`CSCore 1.2.1.2`、`FFmpeg.AutoGen 7.0.0`、`Microsoft.Win32.Registry 5.0.0`、`System.Buffers 4.5.1`、`System.Memory 4.5.5`、`System.Numerics.Vectors 4.5.0`、`System.Runtime.CompilerServices.Unsafe 6.0.0`、`System.Collections.Immutable 8.0.0`（含 Frozen）、`System.IO.Hashing 8.0.0`、`Microsoft.Bcl.HashCode 1.1.1`。
- **含原厂定制或 BAML/扩展耦合，保留反编译源码修复编译**：
  `SharpDX.*`（含定制 `SharpDX.OpenVR` 与 `SharpDX.Toolkit`）、`Xenko.*`（`3.2.0.2-dev`）、`Microsoft.WindowsAPICodePack`（与 `g.resources` BAML 绑定）、`ParallelExtensionsExtras`（`System/Linq/LinqToTasks.cs`、`ParallelAlgorithms.cs`、`Pipeline.cs` 等）、`SmartAssembly` 运行时辅助（10 文件）以及全部 `VirtualDesktop.*` / `ObfN_*` / `Aasc.Streamer.*` 业务代码（共 3,989 个 `.cs`）。

## 5. 已知边界与后续演进

1. **原版 `WinVerifyTrust` 签名校验**：原版 `App.OnStartup` → `ObfT_3ED4.ObfM_2170A` 仅校验 Windows Authenticode 信任链返回 `ERROR_SUCCESS`，未硬编码厂商指纹。当前完整保留该校验逻辑不修改，在测试机使用本地受信任开发代码签名证书签名即可原生通过。
2. **`Plugin.Host` 与 `RemoteGamepad` 兼容集成（第二阶段已完成）**：通过向重编译宿主注入编译期强校验元数据桥 [RebuildMetadataV1.cs](../../tools/SourceRecovery/Templates/RebuildMetadataV1.cs)，并在 `subproject/virtual-desktop-streamer/src/Plugin.Host/` 新增表驱动解析器 `virtual-desktop-streamer/src/Plugin.Host/VendorMetadataResolver.cs`，同时兼容原版 IL 补丁 EXE（MVID `6dea84b4-...` 零回归直通）与重编译 C# EXE。实机验证 `gpu-encoder`、`plugin-dashboard`、`remote-gamepad` 三大插件均进入 `running: true, error: null`，`Client.Wpf.exe --native-test`（插件 WS/fMP4）与 `--direct-test`（原协议四通道）双路径全部通过。
