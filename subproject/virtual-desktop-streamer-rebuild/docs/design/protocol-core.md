# Virtual Desktop 跨平台原协议核心库设计（`.NET 10`）

当前版本。在里程碑 1 的 162 个文件之上补全原版 FrameData 依赖闭包，共 176 个抽取文件和 4 个自研 C# 模板。固定端口按真实客户端的用途校正。会话接入、设置同步和媒体分发见[统一宿主](unified-host.md)。

## 1. 目标与背景

在完成原版 Windows 宿主恢复（`.NET Framework 4.7.1` 双端零错误编译 + 实机双路径验收）后，本里程碑从已恢复源码中抽离无 Windows / WPF / SharpDX / WCF 依赖的原版协议栈，构建面向 `.NET 10` 的跨平台核心类库 **`VirtualDesktop.Protocol.Core`**，作为后续 Linux X11 后端与 Windows `.NET 10` 宿主的共用底座：

1. **100% 保留原版线协议**：完整复用原版 UDP `38850` 局域网发现（RSA/AES 加密与 `DataContractSerializer(typeof(Computer))`）、四通道 TCP（控制 `38810` `NetMessagingClient`、视频 `38830` `ObfT_3DE4`、音频 `38840` `ObfT_3DD3`、输入/追踪 `38820` `ObfT_3DE3`）、`ObfT_3DC0` AES 加密流以及 `NetMessage` / `SharedMobileSettings` / `SharedStreamerSettings` / `AccountCollection` 契约。
2. **零 Windows 强耦合**：编译目标 `net10.0`，不引用 WPF、WinForms、SharpDX、WCF 或 Win32 `DllImport`；原 `Xenko.Core.Mathematics` 向量/矩阵/姿态结构仅保留纯托管数值类型，原 Windows 专属调用（如配对 `MessageBox`）抽象为可注入回调接口。
3. **里程碑 1 仅做核心抽取**：当时的 `.NET Framework 4.7.1` 恢复工程、`virtual-desktop-server`（提交 `789d2b3b`）、`virtual-desktop-client` 与生产安装目录均保持不变。

## 2. 模块与接口划分

```text
VirtualDesktop.Protocol.Core (net10.0, 跨平台无 UI)
├── 抽取自已恢复源码的原版协议层（自动确定性抽取，不入 Git）
│   ├── VirtualDesktop.Core / Interfaces(数据契约) / Mobile / Net
│   ├── ObfT_3DC1 / ObfT_3DC3 (UDP 38850 RSA/AES 发现服务)
│   ├── ObfT_3DC0 (AES-CBC 无填充双向加密流)
│   ├── ObfT_3DD4 (四通道基础 TCP 传输/重连/保活)
│   ├── ObfT_3DE4 (视频通道 38830，含 Annex-B -> AVCC 封包与 ObfT_3DD2 帧头)
│   ├── ObfT_3DD3 (音频通道 38840，4 字节长度前缀 48kHz/2ch/16-bit PCM)
│   ├── ObfT_3DE3 (输入/追踪通道 38820，LZ4 + XxHash3 压缩帧)
│   └── 必要纯托管数学/辅助闭包依赖（Xenko.Core.Mathematics 值类型、ObfT_3D46 等）
└── 自研跨平台抽象与编排层（入 Git：tools/ProtocolCoreTemplates/，命名空间 Aasc.VirtualDesktop.Host）
    ├── HostBackends.cs
    │   ├── HostIdentity / UnifiedHostOptions / DisplayDescriptor / VideoFramePacket / AudioCaptureFormat
    │   ├── IDesktopCaptureBackend   （显示器枚举、采集与 H.264/HEVC 编码）
    │   ├── IAudioCaptureBackend     （系统音频 48kHz/2ch/16-bit PCM 采集）
    │   ├── IInputInjectionBackend   （原版 ObfT_3DA1 追踪/手柄状态及键鼠事件注入）
    │   ├── IPairingPromptBackend    （未知客户端配对授权回调，内置 DefaultPairingPromptBackend）
    │   └── IHostSettingsStore       （宿主身份与授权账号配置存储，内置 InMemoryHostSettingsStore）
    ├── OriginalWire.cs              （有界控制消息与完整输入帧解析）
    ├── OriginalControlSessionHandler.cs（两端共用的设置同步和实时媒体控制）
    └── UnifiedProtocolHost.cs       （无 UI 原协议宿主生命周期：UDP 38850 发现 + 四通道并发监听 + 音视频发送与输入解包派发 + 凭据轮换）
```

## 3. 关键跨平台设计决策

1. **命名空间隔离**：自研宿主抽象层使用 `Aasc.VirtualDesktop.Host` 命名空间，避免与 `VirtualDesktop.Net.UPnPManager` 中的 `Open.Nat.Protocol.Tcp` 发生 `VirtualDesktop.Protocol` 前缀遮蔽。
2. **协议闭包精确抽取**：排除第三方已由 NuGet 提供的目录（`NLog`、`Newtonsoft`、`ProtoBuf`、`K4os`、`Open`、`Cysharp`、`CSCore`、`FFmpeg`、`SteamKit2` 等）与 Windows-only 目录；索引扩展方法 `(this ...)`、`*Attribute` 短名及父命名空间继承，加入原版输入帧后收敛至 **176 个纯托管文件、0 个 `DllImport`**。
3. **跨平台最小源码适配**：移除已废弃的 `[HandleProcessCorruptedStateExceptions]`；将 `Xenko/Core/Utilities.cs` 中两处 `NativeInvoke.Sleep` 替换为 `Thread.Sleep`；将 `System/Threading/Tasks/TaskExtensions.cs` 重命名为 `VirtualDesktopTaskExtensions` 消除与 `.NET 10` 内置 `TaskExtensions` 的命名冲突。
4. **客户端 OS 枚举兼容**：现有客户端 `DataContractSerializer` 仅识别 `OS.Windows (0)` 与 `OS.MacOS (1)`，`UnifiedProtocolHost` 统一在 `Computer` 契约中宣告 `OS.Windows` 以保证未修改 WPF/Android 客户端 100% 兼容。

## 4. 里程碑 1 验收结果（2026-12-28，加入媒体和完整输入帧之前）

1. **自动可重复抽取与双端零错误编译**：`npm run extract:core && npm run build:core` 在 Linux `arch0`（`.NET 10.0.11`）与 Windows `192.168.1.61`（`.NET 10.0.405`）双端均达成 **`0 Error`**（162 个纯托管抽取文件 + 2 个自研模板文件，0 个 `DllImport`，零 WPF/WCF/SharpDX 引用）。
2. **未修改客户端真协议发现互操作**：`ProtocolCoreTests` 的 `T6_UnmodifiedClientDirectProtocolDiscovery` 在隔离 `AssemblyLoadContext` 中直接加载 `subproject/virtual-desktop-client/artifacts/direct-protocol/` 的原厂 `VirtualDesktop.Net.dll` + `VirtualDesktop.Interfaces.dll`，对运行在 Linux `.NET 10` 上的 `UnifiedProtocolHost` 发起真实 `UDP 38850` 发现，RSA-OAEP / AES-CBC 解密与 `Computer` 反序列化及 `ConnectionID`/`Key` 校验全部通过。
3. **四通道加密与明文收发闭环**：`ProtocolCoreTests` **`6/6 PASSED`**（含 `T2` UDP 38850 发现+配对回调+17 字节唤醒、`T3` 四通道 AES 加密闭环、`T4` 四通道明文闭环、`T5` 会话凭据轮换与清理）。
