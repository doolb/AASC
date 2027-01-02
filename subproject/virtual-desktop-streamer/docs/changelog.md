# 变更记录

### 2027-01-02 · 双栈 OfficeTransport（IPv6+IPv4 QUIC）通用隧道与 TCP/UDP 反向端口转发

- ✅ [2027-01-02] 为 Windows 与 Linux 宿主统一接入 `OfficeTransport`（`pion/ice/v4` IPv4+IPv6 全网卡 + QUIC TLS 1.3）通用隧道模式，并扩展 `ForwardTunnelHost` 支持双向（正向 + 反向）TCP/UDP 端口转发。
  - Go 传输层：`tools/OfficeTransport/{endpoint.go,main.go,tunnel.go,transport_test.go}` 新增 `Mode = "tunnel"`（8 条独立单向 QUIC 流 `30–37`，与办公模式零冲突），重编 `win-x64`、`linux-x64`、`android-arm64` 三端产物并全通过 `npm run test:office`（含 `TestRealTunnelPeer`）。
  - 宿主网关与插件：`plugins/RemoteGamepad/{RemoteMessages.cs,RemoteGamepadPlugin.cs,OriginalTunnelSession.cs,WebRtcBridge.cs}` 与 `tools/BrowserMedia/{BrowserMedia.csproj,OriginalTlsGateway.cs,OriginalTunnelProgram.cs,OriginalTunnelPeer.cs,OriginalQuicTunnelPeer.cs}` 新增 `originalTunnelQuic` / `gateway.ready.quicTunnel` 协商与 `--quic` / `--turn-tcp` 工作模式，自动兼容旧客户端 `SIPSorcery` 路径。
  - 反向端口转发：`tools/BrowserMedia/ForwardTunnelHost.cs` 切换为 `ITunnelChannel`，新增 `ForwardTcp` 操作码 `10–19` 与 `ForwardUdp` 操作码 `10–12`，支持宿主端监听 `1024–65535`（默认 `127.0.0.1`，可选 `0.0.0.0`、单会话限 16 监听/64 TCP/128 UDP、60s 空闲回收、断线全量释放）。
  - 验证与发布：新增 `tests/BrowserMediaSmoke/ReverseForwardChecks.cs`，`npm run test:browser-media` **64/64**（实机 IPv6 QUIC 正/反向 TCP & UDP 往返、端口冲突及释放）、`npm run test` **1256/1256** 全通过；Linux 宿主 `LinuxUnifiedHost` 编译完成并将新版 `BrowserMedia` + `OfficeTransport` 原子同步至 `/home/as/.local/share/aasc/linux-unified/browser/`；Windows 一体安装器 `VirtualDesktop.Streamer.AASC.Setup.exe`（组件版本 `4ccc08be2e80`，`134,275,584 B`，SHA-256 `91c8972601d6e38c71a795a61633c1e088d87bc2f78f7a1da6ab9429ab8eec9f`，61 项 `--verify-exe` 与 `test:protocol` 全通过）已发布并核验至局域网、备份目录（含快照 `setup-quic-20270102-4ccc08be2e80`）与外网 HTTP/HTTPS。[伪代码](spec/original-protocol-udp-bridge.md)

### 2027-01-02 · Windows 一体安装器改回基于已禁自动更新的 8412fb16 宿主构建

- ✅ [2027-01-02] 修复 Windows 一体安装器升级时因内置 `VirtualDesktop.Streamer.exe` 基于未改更新逻辑的原厂 `5add9376…` 触发 `Updater.exe` 自动更新自杀退出并报 `Streamer exited during binary verification` 的问题。
  - 改动文件：`scripts/package-installer.cjs`、`scripts/installer-plan.ps1`、`scripts/install-binaries-windows.ps1`、`tests/installer/install-tests.ps1`、`docs/spec/windows-installer.md`：一体包生成补丁 EXE 的基础输入改回 `8412fb169f6fb273…`（保留原版 `VirtualDesktop.Streamer.Setup.exe` 负责全新安装驱动与服务，再覆盖为基于 `8412fb16…` 生成的插件+编码器补丁版 `095f989c253e3ff9…`）；同时将 `ec7b7283…` 与 `8412fb16…` 加入允许升级的旧版本名单。
  - 验证与发布：Windows PowerShell 安装器自测 **140/140** 全通过；开发机 `npm run test:installer` 全通过；成品 `VirtualDesktop.Streamer.AASC.Setup.exe`（组件版本 `eb16d4072ab3`，639 文件，`--verify-exe` 61 项与 `test:protocol` 全通过，`134,345,728 B`，SHA-256 `b57969fc279ef8fc09b9e4a8a871c9c8fe30bf3bd49de9b3453dcc5d33f70c8f`）已同步至 `/mnt/AASC/build/virtual-desktop/`、`/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`（含快照 `setup-8412-20270102-eb16d4072ab3`）与公网 `http://120.79.245.103/mnt/virtual-desktop/` / `https://c.aasc.us/mnt/virtual-desktop/` 并核验通过。

### 2027-01-01 · scrcpy 慢速 ADB 退出

- `tools/BrowserMedia/ScrcpyDevice.cs` 在流建立后及时移除本轮转发监听，避免双屏同时退出时串行查询引起确认超时。保留归属检查、重试和最终释放。已验证两路慢响应、20 次切屏和打包版本，详见[自测](self-test.md)。

### 2027-01-01 · 手机网关复用显示与输入逻辑

- ✅ [2027-01-01] `tools/BrowserMedia/ScrcpySession.cs`、`ScrcpyInput.cs`、`ScrcpyKeyboard.cs`、`ScrcpyDisplays.cs` 通过受限接口分别连接独立网关的 `ScrcpyDevice` 或手机内的助手。共用选屏、预览与输入释放，Linux 侧仍按登记的目标检查 ADB 身份和文件。
- ✅ [2027-01-01] [两种网关的验收](self-test.md#native-targets)覆盖隔离私网、取消授权、切屏，以及机主授权的 Note 8 和 DeX 专用测试页。

### 2027-01-01 · 指定目标网关

- BrowserMedia 新增 `--native` 机主管理和专用网关入口，给 VNC、RDP 及 Android 设备分别指定证书名单与可选能力。支持本地查看、停止、撤权及目录线路，原有原协议和办公入口保留。
- scrcpy-server 4.1 支持主屏与只读预览、旋转、受控键鼠及三星 Android 9 DeX 键盘。新增 `npm run build:dex-keyboard`。媒体不在网关重新编码，旧会话退出释放租约和本轮映射。
- 详见[使用说明](usage.md)、[协议](spec/native-targets.md)和[验收记录](self-test.md#native-targets)。

### Wintab 远程数位板转发（选项 A：全链路纯 Wintab + Linux uinput）

- ✅ [2027-01-01] 实现端到端远程数位板（Wintab）转发：插件高频二进制笔帧（`PenWire.Kind = 6`，24B 载荷）、`Plugin.Sdk` / `Plugin.Host` 笔租约与看门狗、Windows 宿主会话级共享内存桥接与原生虚拟 `wintab32.dll`（x64/x86）。
  - 改动文件：
    - `src/Plugin.Sdk/IHostPenSession.cs`（新增）：定义跨 AppDomain 可序列化 `HostPenFrame` 与可选会话接口 `IHostPenSession`；
    - `src/Plugin.Host/{HostPen.cs,WindowsPenOutput.cs,HostMediaHub.cs,HostTablet.cs}`：新增 `IPenOutput` / `IHostPenBackend` 抽象、`HostMediaHub` 笔租约/与鼠标触控互斥/放行键盘快捷键/1500ms 无心跳自动 `CancelPen` 兜底，以及 Windows 会话级共享内存 `Local\AascWintabBridgeV1_Shm`（64B Header + 256×32B Slot 跨 32/64 位定长 ABI）；
    - `plugins/RemoteGamepad/{RemoteGamepad.csproj,RemoteMessages.cs,RemoteAccessPolicy.cs,RemoteGamepadPlugin.cs,RemoteGamepadPlugin.Transport.cs}`：`session.ready` 新增 `pen` / `penBackend`、`input.pen` 复用 `input` 权限、`ReceiveAsync` 识别前缀 `6` 的 25B 二进制帧并零 JSON 分配投递；
    - `native/wintab-bridge/{wintab_shm.h,wintab_pack.h,wintab32.c,wintab32.def,test_wintab_pack.c,build.sh}`（新增）：完整实现 Wintab 1.4 26 个导出函数、按 `lcPktData` 位序动态打包 `PACKET`、球坐标反算、多上下文与 `wintab32_real.dll` 代理透传；
    - `tests/HostTests/{PenChecks.cs,MediaChecks.cs}`：新增 19 项权限、ABI、编解码、倾角精度、租约互斥、1500ms 看门狗、写入失败清理及真实 WebSocket 1000 帧二进制流端到端自测；同步更新 `docs/design/wintab-pen.md`、`docs/spec/wintab-pen.md` 与 `docs/task/2027-01-01_Wintab远程数位板转发.md`。
  - 验证结果：
    - 开发机 `192.168.1.39` `wintab_pack` C 单元测试通过；MinGW 静态交叉编译输出 `x64/wintab32.dll`（128 KB）与 `x86/wintab32.dll`（123 KB），`objdump -p` 核验 26 项标准导出无 `@N` 修饰且无 MinGW 运行时依赖；
    - `Plugin.Sdk`、`Plugin.Host`、`RemoteGamepad`（`net471` + `net10.0`）0 Error 编译通过；`HostTests` **1,256/1,256** 全通过（含 1000 帧 WebSocket 端到端无损传输）；
    - Windows `192.168.1.61`（`SteamDeck`，Console Session 3，1280×800）隔离真机 E2E 验证通过：本机（`192.168.1.33`）WebSocket 模拟发送 9 帧完整 Wintab 轨迹，远端同时运行的 **x64 与 x86 原生 Wintab 应用**经共享内存与虚拟 `wintab32.dll` 同步无损收到全部 `WT_PROXIMITY` 与 8 帧 `WT_PACKET`（压感 `0→512→2048→4096→6144→8191→0→3072`、侧键、倾角/旋转、橡皮擦 `cursor=2`/`TPS_INVERT`/`alt=-600`），并完成 `wintab32.c` 空闲零空转与首帧防丢优化；
    - 正式打包产物已同步至 `build/virtual-desktop/` 并更新 `manifest.json`：`VirtualDesktop.Streamer.AASC.Setup.exe`（`134,087,168 B`，SHA-256 `42448459208079244ec20a9380106fe676b6bfb25a06f1f91c9f6cde0275ddad`，637 文件 + 安装器与原协议校验通过）、`virtual-desktop-remote-gamepad-windows.zip`（`607,251 B`，SHA-256 `d0b831334e52a70431f549b5bac283e3fa9fbcaa90f50340ba0fde272a5e843b`）、`virtual-desktop-wintab-bridge-windows.zip`（`88,146 B`，SHA-256 `fd30284c966862f690929391dcdca509749c3b44678ad860f8bf63fa2a319053`，含 `x64/wintab32.dll` 与 `x86/wintab32.dll`）。
- ✅ [2027-01-01] Windows 一体安装器集成 `WintabBridge` 全局系统目录部署（方案 1：`System32` / `SysWOW64`）并完成全量 LAN/WAN 正式发布。
  - 改动文件：
    - `native/wintab-bridge/{wintab32.c,wintab32.def}`：新增 `AASC_VIRTUAL_WINTAB_V1` 标识与 `AascVirtualWintabMarker` 导出防递归自加载；完善真实厂商驱动（`wintab32_real.dll`）在 `WTInfoA/W`、`find_context_locked`、`WTPacket`/`WTPacketsGet`/`WTPacketsPeek` 中的透明透传；
    - `scripts/package-installer.cjs`：将 `x64`/`x86` 虚拟 `wintab32.dll` 打包进 `AASC/Tools/WintabBridge/<version>/`；
    - `scripts/installer-deploy.ps1`：新增 `Get-WintabSystemDirs`、`Test-AascWintabDll`、`Register-DeleteOnReboot`、`Replace-SystemWintabDll`、`Install-SetupWintabSystem`、`Undo-SetupWintabSystem`，安装时自动备份真厂商 `wintab32.dll` 为同目录 `wintab32_real.dll`、部署虚拟 `wintab32.dll`（遇占用支持改名 + 重启删除），失败时完整回滚；
    - `tests/installer/{install-tests.ps1,package.test.cjs}`：补齐空环境部署、真厂商备份、重复安装保留原备份与失败回滚用例；同步更新 `docs/design/windows-installer.md` 与 `docs/spec/windows-installer.md`。
  - 验证与发布：
    - `wintab_pack` C 单测通过；本机 Windows PowerShell 安装器自测 **124/124** 全通过；开发机 `npm run test:installer` 全通过；
    - 新版 `VirtualDesktop.Streamer.AASC.Setup.exe`（组件版本 `f5fb0a27bcc1`，639 文件，安装器 61 项与原协议校验全通过，`134,243,328 B`，SHA-256 `f3499fdc4026351ffccda290ee2cdc9b6160ad7726f94810875b26cb80390ba1`）、更新版 `virtual-desktop-wintab-bridge-windows.zip`（`87,946 B`，SHA-256 `0624d3662219eafe1de02dfba1f14ac9e00a66611f92eee831437918b5bfed46`，x64 `d896b400…` / x86 `f99a7234…`）、`virtual-desktop-linux-x64.tar.gz`（`12,885,467 B`，SHA-256 `06cd3306704ed2b8846dd5e8449e5340a8d93464f5a4ea1df09b3c4f9bf15aad`）、`remote-gamepad.dll`（`795,136 B`，SHA-256 `bfcc744f0c1b78088a2da63a92ec8292904089d4e3bfb5ae975fbacafc12f31e`）与 `manifest.json` 已同步至 `/mnt/AASC/build/virtual-desktop/` 及外网 `as@120.79.245.103:~/a/virtual-desktop/`，通过 `http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 双端校验。

### Windows 宿主多显示器枚举、采集切换与副屏坐标映射

- ✅ [2027-01-01] Windows 宿主办公/截图插件新增多显示器切换支持（`desktop.monitor`），并与 WPF / Android 客户端及原协议切屏全面对齐。
  - 改动文件：
    - `plugins/RemoteGamepad/RemoteMessages.cs`：新增 `RemoteScreenItem` 与 `RemoteReply.Monitor` / `Screens`；
    - `plugins/RemoteGamepad/{DxgiCaptureSession.cs,DirectScreenCapture.cs}`：通过 Win32 `EnumDisplayMonitors` + `GetMonitorInfoW` + `EnumDisplaySettingsExW` 枚举全部活动显示器（主屏固定排在 `index=0`），按目标索引动态匹配 DXGI 输出与 GDI `BitBlt` 边界（拔屏或越界回退主屏），新增 `MapRectToVirtualDesktop` / `TryMapToVirtualDesktop`；
    - `plugins/RemoteGamepad/RemoteGamepadPlugin.cs`：`session.ready` 下发 `monitor` 与 `screens`，`config.set (scope: "desktop.monitor")` 停流切换目标显示器并广播 `desktop.displays` / `config.current`；副屏办公绝对鼠标坐标自动换算为 Windows 虚拟桌面 `[0,1]` 坐标并置 `VirtualDesktop=true`（兼容负坐标与任意拼接布局，不改动 `Plugin.Sdk`）；
    - `tests/HostTests/DesktopCaptureChecks.cs`：新增右侧副屏、负坐标左侧副屏与非法尺寸虚拟桌面映射单元测试；同步更新 `docs/spec/remote-gamepad-plugin.md`。
  - 验证与发布：
    - `RemoteGamepad`（`net471` + `net10.0` + `legacy-net10.0`）0 Error 编译通过，`HostTests` **1,237/1,237** 全通过；
    - `VirtualDesktop.Streamer.AASC.Setup.exe`（组件版本 `e9e0af8fbaad`，`134,081,536 B`，SHA-256 `ad88a6e16d70d3a257c8bc6b59fc57066e16fc2f49d42ff3d4a1cbc36ade61bf`，637 文件 + 61 项与协议校验通过）、`virtual-desktop-remote-gamepad-windows.zip`、`virtual-desktop-office-windows.zip`、`virtual-desktop-streamer-win-x64.zip` 已同步至备份快照 `display-xvnc-20270101-690ea30d3921`、`/mnt/AASC/build/virtual-desktop/` 与外网（HTTP/HTTPS 双端核验通过）。

### 办公模式空闲事件驱动、音频批发送与 ClearCodec/RemoteFX 编码提速

- ✅ [2026-12-31] 优化办公模式 WebSocket 音频发送、事件驱动空闲等待及 ClearCodec/RemoteFX 热路径编码性能（跨 Windows / Linux 共享生效，线协议完全不变）。
  - 改动文件：
    - `plugins/RemoteGamepad/RemoteGamepadPlugin.Transport.cs`：`PumpAudioAsync` 复用带协议前缀的发送缓冲与单个可重置 `CancellationTokenSource`（消除每包分配与频繁 CTS 构造），并零等待合并已入队的连续 PCM 帧；
    - `plugins/RemoteGamepad/OfficeCapture.cs`、`OfficeStream.cs`、`OfficeEncoder.cs`：新增 `IOfficeWaitable` 可选事件驱动等待接口及 `HasPendingRepair` 属性（空闲无待补清时替代 25ms 轮询）；`OfficeEncoder` 对整区变动优先零拷贝 `IsSolidArea` 与 `Copy` 滚动匹配再拷 `scratch`，并新增多核大面积纯 RemoteFX 预分流并行编码（复用 `changedCache` / `uiLikeCache` 避免二次采样，ClearCodec 与输出顺序保持严格确定性）；
    - `plugins/RemoteGamepad/OfficeClearRfxEncoder.cs`：支持 `PreEncodeParallelRfx`（`Parallel.For` + `ThreadLocal<Workspace>`）与无除法 `LooksLikeTextOrUiArea`；
    - `../virtual-desktop-client/src/Shared/OfficeClearCodec.cs`：`.NET 8+` 采用 8 字节展开本地查表哈希（全流程单次哈希传入，消除每新图元 4 次重复哈希）、SIMD `SequenceEqual` 查重/纯色检测、4 像素展开 `PackTile` 与单遍 `tileColorIndices` 避免二次字典查表；
    - `../virtual-desktop-client/src/Shared/OfficeRemoteFx.cs`：`.NET 8+` 将 5/3 垂直 DWT 改为行优先 `Vector128<int>` SSE4.2、`Quantize` 改无分支 `Vector128<int>`、`RlgrEncode` 用 SIMD `IndexOfAnyExcept(0)` 快跳零游程 + `BitOperations.LeadingZeroCount` + 64 位批量 `BitWriter`；
    - 同步更新 `docs/spec/remote-gamepad-plugin.md`。
  - 验证结果：`HostTests` **1,234/1,234** 全通过；本机 2 核 Celeron 3865U（1920×1080 `balanced` 稳态中位数）实测对比：整屏 UI ClearCodec **`64.08 ms → 15.73 ms`（4.07×）**、滚屏 60px **`42.10 ms → 29.45 ms`（1.43×）**、全屏照片 RemoteFX **`414.17 ms → 211.50 ms`（1.96×）**、局部打字 200×40 **`0.060 ms → 0.026 ms`（2.31×）**。

### 共享办公/单窗口/分辨率模块跨平台复用

- ✅ [2026-12-31] 为共享办公流新增可选平台脏区提示接口 `IOfficeDirtyHint`，供 Linux `XDamage` 在局部刷新时跳过明确未变化区域的像素比对（不改协议、不影响 Windows 采集器与单窗口裁剪基线一致性）。
  - 改动文件：`plugins/RemoteGamepad/OfficeCapture.cs`、`OfficeStream.cs`、`OfficeEncoder.cs`（裁剪区变化时自动忽略脏区提示确保新露出区域立即补齐）。
  - 验证结果：`HostTests` 1,234/1,234 全通过。
- ✅ [2026-12-31] 扩展 `RemoteGamepadPlugin` 与共享协议模块支持 Linux 统一宿主（`LinuxUnifiedHost`）复用，支持注入平台 `IDisplayResolutionBackend`（Linux X11 策略 A 动态分辨率）、`X11Display` 列表与客户端动态切换 `config.set (scope: "desktop.x11Display")`。
  - 改动文件：`plugins/RemoteGamepad/RemoteMessages.cs`、`RemoteAccessPolicy.cs`、`RemoteGamepadPlugin.cs`、`OfficeEncoder.cs`、`OfficeCapture.cs`、`WindowsTaskbar.cs`、`DisplayResolutionControl.cs`（新增 `ICustomDisplayResolutionBackend` 可选接口）、`tools/BrowserMedia/OfficeMessages.cs`（`config.set` 白名单放行 `desktop.x11Display` 与 `desktop.monitor`）。
  - 验证结果：`HostTests` 1,234/1,234 通过，`BrowserMediaSmoke` 49/49 通过，对既有 Windows Streamer 插件行为零影响。

### 办公模式提帧与远端任务栏顺序/计算机名增强

- ✅ [2026-12-31] 提高办公模式三档帧率上限并降低空闲延迟，同时为 `session.ready` 新增 `hostName` 并按远端任务栏默认创建顺序稳定排序 `window.list`（附带 `active` 前台标记）。
  - 改动文件：`plugins/RemoteGamepad/OfficeEncoder.cs`（三档最短间隔 / 参考带宽 / 最长间隔提升为 `economy: 50ms / 120 KB/s / 280ms (20 FPS)`、`balanced: 33ms / 320 KB/s / 160ms (30 FPS)`、`lossless: 16ms / 1500 KB/s / 90ms (60 FPS)`）、`OfficeStream.cs`（静止 0 字节帧空转轮询收紧至 `≤ 25ms`）、`RemoteMessages.cs`、`RemoteGamepadPlugin.cs`（`session.ready` 附带 `hostName`）、`WindowsAppWindows.cs` 与 `WindowCatalog.cs`（通过 `GetProcessTimes` 按进程启动先后升序稳定排列且同进程相邻，通过 `GetForegroundWindow` 输出 `active: true` 标识当前前台窗口）、`tests/HostTests/OfficeCompressionChecks.cs`、`WindowCatalogChecks.cs`；同步更新 `docs/spec/window-single.md`、`docs/spec/office-compression.md`。
  - 验证结果：`RemoteGamepad`（标准 + 兼容随包 SDK `net471`/`net10.0`）0 错误编译通过，`HostTests` 1,233 项全通过；新版 `VirtualDesktop.Streamer.AASC.Setup.exe`（组件版本 `1a9e8916d06d`，`134,074,880 B`，SHA-256 `ea2f261dfb410f931255c80587cbceaa562994f8b8339bc6f8dae800e38ee718`，637 文件 + 61 项与协议校验通过）、兼容 `net471` `remote-gamepad.dll`（`772,096 B`，SHA-256 `0edfc5c67e6d8bdfe5235463d64ac7980996c50a09025d8f3fbd99367b27e51a`）及各压缩包已同步至备份快照 `clear-rfx-single-20261230-6b4bd95274ea`、`/mnt/AASC/build/virtual-desktop/` 与外网（29/29 LAN/WAN 核验通过并清理旧包）。
  - 61 实机热更新：保留原厂宿主进程 `PID 6792`、EXE、SDK 与配置不变，热更 `0edfc5c6...` 后三插件全部 `running=True`；实机回环验证 `session.ready` 返回 `hostName=STEAMDECK`、`window.list` 按远端启动顺序输出 4 窗口且准确标记 `Vivaldi (active=True)`、`office.start (vdf1.clear-rfx.4)` 正常输出 `VDF1` 关键帧。

### 公网办公网关白名单扩展与清理

- ✅ [2026-12-31] 修复公网办公连接因 `BrowserMedia` 白名单未放行新命令导致立即掉线并报 `Unable to read beyond the end of the stream` 的问题。
  - 改动文件：`tools/BrowserMedia/OfficeMessages.cs`（白名单新增 `window.resize`、`window.crop`、`display.resolution.status`、`display.resolution.match`、`display.resolution.restore`）、`tools/BrowserMedia/OriginalTlsGateway.cs`（`gateway.challenge` 新增向后兼容标记 `officeExtended: true`）、`tests/BrowserMediaSmoke/OfficeLab.cs` 与 `OfficeExercise.cs`；同步更新 `docs/design/public-office.md`、`docs/spec/public-office.md`。
  - 验证结果：`BrowserMediaSmoke` 49/49 通过（新增 5 条命令白名单放行与非法命令拒绝断言）；`VirtualDesktop.Streamer.AASC.Setup.exe`（组件版本 `16bd99c2b505`，`134,074,368 B`，SHA-256 `50495c66e9421f1351b37f065f6168b8204665895e430397f5d23f3784756237`，637 文件 + 61 项与协议校验通过）与打包 `BrowserMedia`（版本 `272d0c20d967`，`BrowserMedia.dll` SHA-256 `349cd7d43b25786e86e4216010213dc2946317d5a99a29ff0a453cab517930d5`）构建通过。
  - 61 实机热更新：在 `192.168.1.61` 保留原厂宿主 `PID 6792` 与旧版 `59c41d33132c-1e652b1c` 备份目录，将 `272d0c20d967` 部署至 `D:\AASC\Tools\BrowserMedia\20261231-office-ext\` 并经管理接口重载 `remote-gamepad`，实机 mTLS 探测 `wss://127.0.0.1:38961/original` 确认返回 `"officeVersion":1,"officeExtended":true`。
  - 同步与清理：已同步至备份快照 `clear-rfx-single-20261230-ad0378983235`、`/mnt/AASC/build/virtual-desktop/` 与外网（29/29 LAN/WAN 核验通过），并精确清理外网与本地备份目录中未被引用的旧版整包、孤立增量对象及过时快照，外网降至 ~830 MB、本机 `/dev/sdb1` 释放约 16 GB 空间。

### 远程虚拟分辨率匹配本机当前屏幕（策略 A）

- ✅ [2026-12-31] 新增协议 2 远程分辨率动态匹配能力（`session.ready.displayResolution` 与 `display.resolution.status / match / restore`），按策略 A（主屏精确切换优先 → 原厂虚拟屏 `Root\vdvmd` 兜底并临时设为主屏 → 主屏更优近邻安全回退，绝不反向降级，断开自动还原）全自动匹配客户端当前屏幕真实物理分辨率，统一支持办公新协议、插件视频与原协议辅助插件。
  - 改动文件：新增 `plugins/RemoteGamepad/DisplayResolutionControl.cs`；修改 `plugins/RemoteGamepad/RemoteMessages.cs`、`RemoteAccessPolicy.cs`、`RemoteGamepadPlugin.cs`、`tests/HostTests/VirtualMonitorChecks.cs`；新增并同步 `docs/design/display-resolution-match.md`、`docs/spec/display-resolution-match.md`、`docs/task/20261231_0940_远程虚拟分辨率匹配本机屏幕.md`。
  - 实机发现并同步修复 4 项真机问题：① 旋转屏（Steam Deck `ANX7530 U` 等）使用 `EDS_ROTATEDMODE (0x4)` 按当前 `dmDisplayOrientation` 枚举与切换模式，不漏横屏模式且不误旋转；② 兼容旧版宿主机 SDK（无 `IHostSessionDisplayServices` 时自动回退 `monitor.add / monitor.remove`）；③ 首次冷启动 `VirtualDesktop.Server` 管道超时自动延迟 800 ms 重试一次；④ 虚拟屏建出后经纯内存 `SetDisplayConfig`（不含 `SDC_SAVE_TO_DATABASE`，绝不写注册表）临时设为主屏，使办公/视频/原协议采集按目标虚拟分辨率推流，恢复或断线时严格按「先切回原物理主屏 → 再卸载临时虚拟屏 → 校正原分辨率」还原。
  - 验证结果：`RemoteGamepad`（标准 + 兼容随包 SDK 的 `net471`/`net10.0`）0 错误编译通过，`HostTests` 1,232 项全通过；新版一体安装器 `VirtualDesktop.Streamer.AASC.Setup.exe`（`134,073,856 B`，SHA-256 `5c84b4441cd752f2f649c0c3eb736994fd7e87c0566865c25446176332b84f2f`，637 文件 + 61 项校验通过）、兼容 `net471` `remote-gamepad.dll`（`770,048 B`，SHA-256 `099135fc7f5ef5d4570b490ffb25285ff864dc4ca6dcb6d0a529046e56a2c1f4`）、单插件包（`9cdafcd6...`）、办公包（`386e1ac2...`）与宿主包（`6f6281ac...`）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-acf8e884834a`、局域网与外网并通过 29 项 LAN/WAN 核验。
  - 61 实机 5 阶段端到端验收（Steam Deck `AMD Custom GPU 0405` / `ANX7530 U` `1280×800@60Hz`，保留原厂进程 `PID 6792`、EXE、SDK 与配置不变）：热替换 `099135fc...` 后三插件均 `running=True`；依次验证 `1280×800` 基线 → `1280×720` 匹配与恢复 → `1920×1080` 虚拟屏自动创建并动态升为主屏（回读主屏 `1920×1080`，`max=3840×2160`）且实时输出 `ClearCodec+RemoteFX (VDF1)` 关键帧 → 同会话连续切换 `2560×1440` → `3840×2160 (4K)`（始终保留原基线 `1280×800`）→ 强断 WebSocket 不发 `restore` 后自动切回 `1280×800` 单物理屏并清空虚拟屏，全程 `PID 6792` 零中断。

### 单窗口独立显示（RemoteApp 模式）宿主能力与裁剪编码

- ✅ [2026-12-31] `window.list` 新增会话级 16 位匿名进程分组标识 `group`（同进程共享同 `group`、新进程分新 `group`，绝不暴露真实 PID 或路径），支撑客户端任务栏按进程分组（同进程合并、新进程分离）。
  - 改动文件：`plugins/RemoteGamepad/WindowCatalog.cs`、`tests/HostTests/WindowCatalogChecks.cs`；同步更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 验证结果：`RemoteGamepad`（标准 + 兼容随包 SDK 的 `net471`/`net10.0`）0 错误编译通过，`HostTests` 1,220 项全通过；新版 `VirtualDesktop.Streamer.AASC.Setup.exe`（`134,063,616 B`，SHA-256 `826803f5633322bd67977ad1c4c2873422b51793fdad316b8c4e791f6ad44da2`，637 文件 + 61 项校验通过）、兼容 `net471` `remote-gamepad.dll`（`746,496 B`，SHA-256 `00d5132036f690c0c369c6362ad01926e3cf0a334bd1b7eefe3b38a5e77eeb84`）及各压缩包已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-8f050119d748`、局域网与外网并通过 29 项 LAN/WAN 核验。
  - 61 实机热更新：保留原厂宿主进程 `PID 6792`、EXE、SDK 与配置不变，已热替换为 `00d51320...`，三插件全部 `running: True, error: null`，协议 2 握手实测通过。
- ✅ [2026-12-30] 原协议辅助插件全面放开 `windowSingle` / `windowMove` 能力，并新增宿主侧实时事件推送（`window.updated`）、标准系统光标同步（`window.cursor`）、主窗口锚点矩形（`mainX/Y/W/H`）与虚拟桌面尺寸（`desktopWidth/Height`）：
  - 改动文件：`plugins/RemoteGamepad/RemoteMessages.cs`、`WindowCatalog.cs`、`WindowsAppWindows.cs`、`RemoteGamepadPlugin.cs`、`tests/HostTests/WindowCatalogChecks.cs`；同步更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 核心行为：复用聚焦窗口 `WinEventHook` 监听最小化/还原、位置尺寸、弹窗菜单与标题变化（35 ms 合并节流推送 `window.updated`，消除 1.5 s 轮询延迟）；50 ms 轻量 `GetCursorInfo` 匹配 14 种系统标准 `IDC_*` 光标变化推送 `window.cursor`（零图片流量）；`Bounds()` 区分主窗口与弹窗联合边界并携带 `desktopWidth/Height` 支撑原协议缩放编码精确裁切。
  - 验证结果：`RemoteGamepad`（标准 + 兼容随包 SDK 的 `net471`/`net10.0`）0 错误构建通过，`HostTests` 1,218 项全通过；新版 `VirtualDesktop.Streamer.AASC.Setup.exe`（`134,063,616 B`，SHA-256 `17c8ede83af38ea858dc4c7fea8ae9b34693e38786ee96bbfdd1c9c3b0e6e026`，637 文件 + 61 项校验通过）、兼容 `net471` `remote-gamepad.dll`（`745,984 B`，SHA-256 `627e9273f26587d5ac114ea8cdb0c52caaaf58b25801f8f0337e06ba3c4b3653`）及各压缩包已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-889b7541596b`、局域网与外网并通过 29 项 LAN/WAN 核验。
  - 61 实机热更新：保留原厂宿主进程 `PID 6792`、EXE、SDK 与配置不变，已热替换为 `627e9273...`，三插件全部 `running: True, error: null`；回环协议 2 握手实测返回 `office=True, officeYuv=True, officeRfx=True, windowSwitch=True, windowSingle=True, windowMove=True`。
- ✅ [2026-12-30] 新增宿主侧远端标题栏拖动监听（`IMoveAwareAppWindows` 与 `session.ready.windowMove` 能力）：在单窗口聚焦期间通过 `SetWinEventHook(EVENT_SYSTEM_MOVESIZESTART, WINEVENT_OUTOFCONTEXT)` 仅监听目标窗口所在 `(process, thread)` 的系统拖动开始事件，排除拖边缩放（`WM_NCHITTEST` `10..17`）并加 250 ms 防抖后，立即发 `WM_CANCELMODE`、注入左键抬起并必要时恢复原位，同时推送 `{ type: "window.moveStart", target }` 通知客户端无缝接管本机窗口拖动，彻底避免拦截远程标题栏上的自定义按钮与标签页。
  - 改动文件：`plugins/RemoteGamepad/WindowCatalog.cs`、`WindowsAppWindows.cs`、`RemoteMessages.cs`、`RemoteGamepadPlugin.cs`、`tests/HostTests/WindowCatalogChecks.cs`；同步更新 `docs/design/window-single.md`、`docs/spec/window-single.md`。
  - 验证结果：`RemoteGamepad`（标准 + 兼容随包 SDK 的 `net471`/`net10.0`）0 错误编译通过，`HostTests` 1,214 项全通过；新版 `VirtualDesktop.Streamer.AASC.Setup.exe`（`134,059,520 B`，SHA-256 `0640f0b94bbc903e14a323a83018597c2dc457512dbe37b6547ffd6e72ee7c69`，637 文件 + 61 项校验通过）、兼容 `net471` `remote-gamepad.dll`（`736,256 B`，SHA-256 `113aa15372b268f820a10e8fe0300bd58dca0f1e6c4b47bc1cc8a692cd80de6a`）及单插件/办公/宿主 ZIP 已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-7271e6926d6d`、局域网与外网并通过 29 项 LAN/WAN 核验。
  - 61 实机热更新：保留原厂宿主进程 `PID 6792`、EXE、SDK 与配置不变，已热替换为 `113aa153...`，三插件全部 `running: True, error: null`；回环协议 2 握手实测返回 `office=True, officeYuv=True, officeRfx=True, windowSwitch=True, windowSingle=True, windowMove=True`。
- ✅ [2026-12-30] 修复单窗口模式下远程任务栏仍可能露入窗口裁剪区域的问题：`WindowsAppWindows.Bounds()` 改为先查询目标窗口所在显示器的工作区（`MonitorFromWindow` + `GetMonitorInfoW` 的 `rcWork`），将窗口及所属弹窗联合矩形与 `rcWork` 求交，排除未自动隐藏的远程任务栏像素。
  - 改动文件：`plugins/RemoteGamepad/WindowsAppWindows.cs`、`docs/spec/window-single.md`。
  - 验证结果：`RemoteGamepad`（标准 + 兼容随包 SDK 的 `net471`/`net10.0`）0 错误构建，`HostTests` 1,205 项通过；新版一体安装器 `VirtualDesktop.Streamer.AASC.Setup.exe`（组件版本 `5750949a57c2`，637 文件 + 61 项安装与协议检查通过，`134,056,448 B`，SHA-256 `9a0ec6c5c3d352adcaea79c0ce42a49728d4d3734204229c9ed4207c0b0263d1`）及兼容 `net471` `remote-gamepad.dll`（`729,600 B`，SHA-256 `0c6585858243a7df6a32baa91447b22f9d2e1177b6fc0b11b1f5187fbe986705`）、单插件包（`d6d24562...`）、办公包（`93a9b0fc...`）、宿主包（`7a340497...`）已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-af66f1032069`、局域网与外网并通过 29 项 LAN/WAN 核验。
  - 61 实机热更新：保留原厂宿主进程 `PID 6792`、EXE、SDK 与配置不变，经管理接口热替换为 `0c658585...`，三插件全部 `running: True, error: null`；回环协议 2 握手实测 `officeRfx=True, windowSingle=True`，`window.list` 返回实机 1280×800 屏幕下工作区裁切后的窗口高度（`721` / `752`），不再包含底部任务栏。
- ✅ [2026-12-30] 新增可选平台扩展 `ISingleAppWindows` 与 `session.ready.windowSingle` 能力声明，在既有 `apps` 权限与办公流基础上支持类 RemoteApp 单窗口独立显示：
  - `WindowCatalog.cs`、`WindowsAppWindows.cs`、`RemoteMessages.cs`、`RemoteAccessPolicy.cs`、`RemoteGamepadPlugin.cs`：在 `window.list` 附带窗口及所属可见弹窗/活动菜单的联合桌面矩形；`window.activate` 支持 `noMaximize: true` 置顶不最大化；新增 `window.resize` 调整远端窗口尺寸并安全限幅；新增 `window.crop` 绑定或清除当前聚焦裁剪目标。
  - `OfficeStream.cs`、`OfficeEncoder.cs` 与共享 `SingleWindowGeometry.cs`：单窗口聚焦期间自动跳过背景桌面无关区域的编码，保留未发送区域的同步基线，窗口移动、弹出菜单或退出单窗口时自动补齐差异且零残影。
  - 验证结果：`RemoteGamepad`（`net471` + `net10.0`）0 错误编译通过；`HostTests`（含 `WindowCatalogChecks.cs` 与 `OfficeClearRfxChecks.cs` 新增 21 项检查）共 1,205 项全部通过。
  - 发布同步：已打包并同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261230-e2ebf9b17ede`（7 文件及 `SHA256SUMS.txt`）、局域网 `/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:~/a/virtual-desktop/`。`VirtualDesktop.Streamer.AASC.Setup.exe`（134,055,936 B，SHA-256 `ab2e46bef5309097b062220fcb8d9299e03eac2d6feb729b78c689da69e267bd`，637 文件 + 61 项资源/协议检验通过）、兼容随包 SDK（`076e517b...`）的 `net471` `remote-gamepad.dll`（729,088 B，SHA-256 `6cd333b5098fcf4183cde7101628b4b1e9aa5333e5219ba496b8380ffeb6e2d3`）、单插件包（`ed03b39b...`）、办公包（`c09fa45c...`）与宿主包（`94103afe...`）均通过远端全量 SHA-256 与 LAN/WAN 双入口 HTTP 200 校验。
  - 61 实机热更新：在 `192.168.1.61` 保留原厂宿主进程 `PID 6792`、EXE、SDK 与配置不变，原插件（`8a093550...`）与配置已备份至 `D:\AASC\Tools\StreamerBackups\clear-rfx-single-20261230-2201\`；经本机管理接口完成 `remote-gamepad` 热替换（`6cd333b5...`）并启用，三插件全部 `running: True, error: null`，本机回环协议 2 握手实测返回 `office=True, officeYuv=True, officeRfx=True, windowSwitch=True, windowSingle=True, gateway=True, relay=True`。

### Windows 插件的任务栏自动隐藏与恢复

- ✅ [2026-12-30] 在融合模式下按连接申请 Windows 自动隐藏。复用协议 2 窗口权限并要求设置授权，最后一个使用者退出后按原值恢复，检测到手动更改后不重复写入。
  - 新增 `WindowsTaskbar.cs`、`TaskbarAutoHide.cs` 和 `TaskbarChecks.cs`。更新 `RemoteGamepadPlugin.cs`、`RemoteAccessPolicy.cs`、`RemoteMessages.cs`、`WindowCatalog.cs`、`WindowsAppWindows.cs` 与 `WindowCatalogChecks.cs`。
  - HostTests 1,116 项通过。61 的隔离宿主与生产宿主均验证了任务栏可见性、双连接、意外断开、恢复与超时。生产插件热更新后保留原进程，三插件运行，音视频、输入、网关和中继通过复核。[自测记录](self-test.md#remote-taskbar)
  - 发布 `remote-gamepad.dll`、插件包、办公包、Windows 宿主包与 `VirtualDesktop.Streamer.AASC.Setup.exe`。安装器版本 `f5f23400700f`，SHA-256 为 `80b29671183a75c952340425a02612269dc277a82d2ab5452c38b5f77a843b0e`。备份目录 `AASC/Tools/StreamerBackups/taskbar-20261230-a55a6275e7a2` 的 7 个文件校验通过。

### 办公传输 ClearCodec + RemoteFX 纯 C# 混合编码

- ✅ [2026-12-30] 参考 FreeRDP（MS-RDPEGFX ClearCodec + MS-RDPRFX RemoteFX）为办公 `VDF1` 新增按流协商扩展 `vdf1.clear-rfx.4`（能力 `officeRfx`），带宽、节流与补清预算完全沿用既有 `OfficeProfile` 与 `OfficePacing`。文字/表格/UI 走无损 ClearCodec（1024 槽确定性环形图元缓存 + 两阶段提交 + 主导色带 + RLEX/位打包 + 可选区级 Deflate），照片/渐变/高熵区走 64×64 瓦片 RemoteFX（定点 YCbCr/可逆 RCT + 3 级 5/3 整数提升小波 + 10 子带移位量化 + RLGR1/RLGR3），无损档严禁有损块并在 ClearCodec、无损 5/3 RCT 与可逆 `Yuv444` 间择优。旧客户端自动回退 `vdf1.copy-yuv.3` 或基础 `VDF1`。
  - 改动文件：`virtual-desktop-client/src/Shared/OfficeWire.cs`、新增 `OfficeClearCodec.cs` / `OfficeRemoteFx.cs`；`plugins/RemoteGamepad/RemoteGamepad.csproj`、`RemoteMessages.cs`、`RemoteGamepadPlugin.cs`、`OfficeStream.cs`、`OfficeEncoder.cs`、新增 `OfficeClearRfxEncoder.cs`；`tests/HostTests/OfficeClearRfxChecks.cs`、`Program.cs`、`tests/BrowserMediaSmoke/BrowserMediaSmoke.csproj`。
  - 验证结果：`RemoteGamepad`（`net471` + `net10.0`）与 `BrowserMediaSmoke` 0 错误编译通过，`HostTests` 1,184 项检查全部通过。1280×720 对照 `vdf1.copy-yuv.3`：文档首屏 54.9~73.1 KB → 9.3 KB（降幅 83.1%~87.2%），图文混合首屏降幅 31.8%~46.9%，局部编辑降幅 51.9%~63.0%，且全档文字区逐像素无损并支持奇数偏移滚动复制。

### Windows 后台宿主切换普通窗口

- ✅ [2026-12-30] 修复 Windows 宿主把普通应用最大化后仍停留在后台的问题。`WindowsAppWindows.cs` 在工作线程限时探测窗口响应，系统拒绝且前台与输入未变时允许一次受控恢复。应用忙、撤权或用户另有操作时不追加切换。
  - `WindowCatalog.cs` 保留 `window_focus`，仅返回四种约定原因。`WindowCatalogChecks.cs` 覆盖中断、未知输入和旧版回执等边界。HostTests 1,089 项通过。
  - 61 空闲时只热更新插件，生产端 22/22 次实际前台核对成功，原安装目录保持不变。已更新 Windows 安装器、宿主与插件 ZIP、备份目录、局域网及公网清单。[实机与回滚记录](self-test.md#foreground-restore)

### Windows 宿主的本地地址提示与办公画质

- ✅ [2026-12-30] `LanDeviceHint.cs`、`RemoteGamepadPlugin.cs` 和 `RemoteMessages.cs` 在已通过目录媒体授权的 v2 会话返回可选的本地插件地址，供用户核对和关联。普通本地连接保持原认证方式。
- ✅ [2026-12-30] `OfficeStream.cs`、`OfficeEncoder.cs`、`OfficeYuvEncoder.cs` 与 `OfficeScroll.cs` 按流协商 4:2:0、4:2:2、可逆 4:4:4，默认 4:2:0。兼容旧客户端，滚动只复用已补清且采样对齐的区域。
  - HostTests 发布基线 1,082 项、工作区 1,087 项通过。隔离检查覆盖直达、禁止回退和两种获准的 TURN 中转。61 实机表格滚动及停止后实收 QUIC 画面量分别为 332,450、529,738、862,650 字节，详见[验收记录](self-test.md#devices-yuv)。
  - 61 已备份并热更新 net471 插件，旧版和升级后的 WPF、Android 真机均有画面。Windows 插件、安装器及办公套件已同步至备份目录和公网，原生产安装目录保持不变。

### Windows 办公融合前台确认

- ✅ [2026-12-30] `WindowsAppWindows.cs` 在慢应用恢复后核实真实前台和交互弹窗。用户切走或授权失效时中止，固定尺寸窗口保留原大小。
  - `WindowCatalogChecks.cs` 新增 5 项。HostTests 发布基线 1,010 项、含现有工作区改动 1,014 项通过。61 生产办公会话中三次窗口确认耗时 73、50、34 毫秒。
  - 已备份并热替换 61 的 `remote-gamepad.dll`，保留原 EXE、配置和进程，复核三个插件与网关。Windows 插件、办公包、宿主包和安装器已同步备份和公网。[自测记录](self-test.md#fusion-focus)

### Windows 与 X11 共享办公和窗口切换协议

- ✅ [2026-12-29] `RemoteGamepadPlugin`、`OfficeCapture` 与 `OfficeStream` 接收宿主提供的窗口和办公采集后端。Windows 保留 Win32 路径。两端复用窗口授权、帧确认和办公协议，不自动增加设备权限。
  - `WindowCatalog` 在本轮 90 ms 图标预算不足时先返回标题与标识，下轮补齐图标。按公网控制消息大小限制图标，不改变窗口顺序和身份。HostTests 1005 项、媒体检查 48 项、Go 传输及安装器验证通过。
  - 61 上的 .NET 10 隔离 WPF 联测通过局域网 40 项和公网入口 44 项。生产 net471 插件通过管理接口备份和热换，SHA-256 `4bd76ef00a6139fc51327a121ac707c3c007a0cb44282d689b814c67f36aa79c`。原程序 PID 6792、EXE、SDK 和配置不变。旧新客户端三档均通过，生产插件实测窗口恢复、最大化、前台、办公画面继续和释放。见[实测数据](self-test.md#office-x11-fusion)。
  - 更新备份和公网的单插件、办公组件、完整宿主和一体安装包。完整宿主 SHA-256 `db73a1cd9217fcd69b0327614a8b3239d40c4c3e79f9acaafea326185b9db31c`，一体安装包 SHA-256 `44c39985f4d842f42caf6d056b5397e2eca3e47fb25cba3c1c41de4d680990d7`。保留旧 SDK 兼容目录和现有网关。

### Windows 办公滚动复用与带宽调度

- ✅ [2026-12-29] OfficeEncoder、OfficeCompression、OfficeScroll 和 OfficePacing 增加滚动复制、调色板、可逆行滤波、临时预览和分批补清。OfficeStream 按本次声明的能力发送，保留旧版客户端。OfficeTransport 支持 Android arm64 和两端时钟偏差。
  - HostTests 1002 项、媒体 48 项、Go 4 项、双 NAT 四种线路通过。同帧滚动画面数据减少 96.1%，手机大范围变化的对照样本减少 46.7%。[测试条件](self-test.md#office-compression)。
- ✅ [2026-12-29] 61 热更新 net471 插件与网关 59c41d33132c，原厂进程未重启。新旧 WPF 生产回环各三档音画通过。保留旧配置和插件，同步备份、安装器 ba8be705c8da、办公组件和公网下载清单。

### Windows 公网办公网关与 61 部署

- ✅ [2026-12-29] BrowserMedia 的 OriginalTlsGateway、OfficeGateway、OfficeMessages 与 tools/OfficeTransport 接入授权信令、原生 UDP 打洞、QUIC 多流、Opus 声音与可选 TURN 回退。RemoteGamepadPlugin 修复停止音画时误断整个插件连接的问题。
  - HostTests 960 项、BrowserMedia 48 项、Go 3 项与双 NAT 四种模式通过。外网测试机到 61 隔离宿主的最后两次直连往返 40.1 和 41.2 ms。[实测结果](self-test.md#public-office)。
- ✅ [2026-12-29] 61 空闲时完成 net471 插件和 cc9bdd27641b 网关热更新，保留旧插件及配置，未改原厂目录。三插件在线，生产回环三档实际画面与声音通过。
  - 已更新 withplugin 备份、办公组件包、插件包、宿主 ZIP、安装器及公网索引。安装器版本 98249521aea5，SHA-256 以发行清单为准。公网 HTTP 56 项和局域网 7 项通过。

### Windows 61 生产宿主启用办公模式

- ✅ [2026-12-29] 11:40 在 192.168.1.61 确认无活动会话后，使用 `install-client-web-windows.ps1` 将生产 `remote-gamepad.dll` 热更新为兼容随包 SDK 的 net471 办公版。宿主 PID 6792 和桌面会话 3 保持不变。
  - 新 DLL 的 SHA-256 为 `873ad67665e56518de4bf6374ea35694d68c41f76e4527da47883996fbcc95c7`。原 DLL 及配置保存在本机受限目录 `D:\AASC\Tools\StreamerBackups\office-20261229-1138-873ad676\`，旧版 DLL 文件名为 `remote-gamepad.before.dll`。生产 EXE、Host、SDK、凭据与配置等 8 项摘要未变，三个插件均运行，插件页面返回 HTTP 200。
  - 生产端协议 2 宣告办公、窗口切换、音频和视频能力，协议 1 认证通过。回环逐档接收 1280×800 完整首屏，每档验证 70 个区域及确认、停止和心跳应答。未指定档位时返回均衡办公（201,857 B），极致省流 119,096 B，无损高清 223,036 B 且 JPEG 块为 0。仅保留统计。
  - 空闲时已核对 UDP 38850 及原协议四通道归属。随后检测到使用中的会话，停止主动连接测试。11:44 只读复核 38961、38960 及 38810、38820、38830、38840 均有已建立连接。

### Windows 宿主办公传输与插件分发

- ✅ [2026-12-29] RemoteGamepad 提供三档办公传输，复用插件媒体授权、音频与输入。新增 `OfficeCapture.cs`、`OfficeEncoder.cs`、`OfficeStream.cs`，按变化区域压缩，静止后无损补清。
  - 新旧 SDK 构建、HostTests 953 项、Windows 安装流程隔离检查 111 项通过。实机验证 .NET 10 隔离会话、三档与 fMP4 回归，另测 net471 兼容 DLL 采集和分片。生产插件未替换。[验收数据](self-test.md#office)
  - 一体安装包、宿主 ZIP、`remote-gamepad.dll` 与 Windows 三种 SDK 组合的插件包已更新公网。withplugin 备份新增 `office-20261229-c98224773ee8` 发行目录，保留旧版回退副本。

### Windows 61 生产宿主重启与窗口切换验证

- ✅ [2026-12-28] 在 192.168.1.61 的原版 1.34.19.0 补丁宿主更新 `remote-gamepad.dll`，随后正常退出旧进程 9876 并在同一桌面会话重启为 6792。
  - 生产 EXE 已有插件、媒体和编码桥接。原安装的 SDK 缺少 `UseReservedLoopbackPrefix` 和 `IHostPlatformVideoServices`。以 `0abbde2eb` 的窗口功能配合 `8d01622c6` 的旧版媒体调用，在临时构建目录针对实机 SDK 编译 net471 兼容包，0 警告、0 错误。标准 net471 插件留给新版 SDK，两套 DLL 不能混用。
  - 使用 `install-client-web-windows.ps1` 完成插件停用、上传、启用。原插件已保存到 `D:\AASC\Tools\StreamerBackups\fusion-20261228-2255-426cc021\remote-gamepad.before.dll`。重启后复查生产 EXE、Host、SDK、配置和备份等 11 项摘要均一致，38850 发现和四个通道归属新进程，三插件运行，网关和 Relay 正常。
  - 从 61 本机经局域网地址验证账号认证。协议 2 宣告 `windowSwitch`，协议 1 保持兼容。回环首轮目录 61 ms 返回 6 个窗口及图标，重复快照省略条目，失效目标被拒绝。只激活本次创建的 WPF 夹具，53 ms 收到确认，Win32 核实从最小化恢复、前台及最大化，随后释放映射并正常退出。Windows Shell 的独立分组和图标等 12 项通过。本轮未进行两台电脑之间人工点击任务栏的验收。

### Windows 宿主任务栏融合支持

- ✅ [2026-12-28] RemoteGamepad 的 net471 和 net10.0 版本支持查询和切换已打开的 Windows 应用。仅向获准的插件会话返回短期标识、清理后的标题与可选图标，保留整屏采集。
  - 新增 WindowCatalog、WindowsAppWindows 和 WindowIcon，调整 RemoteGamepadPlugin、RemoteMessages、RemoteAccessPolicy 及 HostTests。传输辅助代码移入 RemoteGamepadPlugin.Transport.cs。枚举与激活要求交互桌面，复核身份及权限，避免误激活和错误确认。
  - 两个框架和 Windows 统一宿主构建 0 错误，HostTests 工作区 922 项、排除已有改动后 916 项通过，统一宿主 37/37。已交付分框架的 DLL 测试包，未修改生产安装，Windows 现场测试见[自测](self-test.md#window-fusion)。

### Windows 统一宿主

- ✅ [2026-12-28] 在 .NET 10 进程中运行三插件并打通原协议与插件媒体
  - PluginRuntime.Net10.cs 复用 SDK 类型并隔离加载插件。HostMediaHub、DirectVideoBridge 接入平台 H.264 与 PCM，保留 DXGI、计算编码和原 net471 运行时。
  - ManagementServer 校验 HTTP 注册，OriginalTlsGateway 支持就绪检查和取消。新增 Net10RuntimeChecks。HostTests 在当前工作区通过 885 项，单独按本次提交的输入通过 880 项。
  - Windows 隔离目录实测同一进程运行三插件。直接和插件路径分别显示 749、759 帧，均无丢帧。已正常恢复生产宿主。详见[实机记录](self-test.md#net10-20261228)。

### 插件宿主重编译兼容

- ✅ [2026-12-28] 新增 `src/Plugin.Host/VendorMetadataResolver.cs`，更新 `NativeMediaBackend.cs`、`NativeEncoderBridge.cs`、`NativeEncoderConfiguration.cs` 与 `tests/HostTests/EncoderConfigurationChecks.cs`，使 `Plugin.Host` 在保留原版 MVID 零回归直通的同时，通过 `Aasc.Streamer.RebuildMetadataV1` 完整兼容重编译 C# 宿主。
  - `HostTests` 通过 858 项检查（含 5 项新增桥接单测）；在 Windows `192.168.1.61` 隔离目录实测重编译宿主加载 `gpu-encoder`、`plugin-dashboard`、`remote-gamepad` 三插件全部 `running: true, error: null`，`Client.Wpf.exe --native-test`（fMP4 867 KB + 音频 495 KB）与 `--direct-test`（原协议四通道 603 KB + 音频 270 KB）双路径全部通过，生产目录保持未改动。

### 远程唤醒

- ✅ [2026-12-28] BrowserMedia.csproj 链接共享 WakeOnLan.cs，OriginalReverseAgent.cs 按握手能力登记活动网卡，收到唤醒请求后复核网段并发送三次广播。
  - npm run build:browser-media 和 npm run test:browser-media 通过，含 42 项已有媒体检查及新增网段检查。在独立命名空间执行 BrowserMediaSmoke --wake-isolated 验证指定源网卡、UDP 9、三份魔术包及内容。Relay 的 npm run test:wake 验证真实反向代理在线代发。

### 原协议与独立桌面共用组件

- ✅ [2026-12-27] `OriginalTunnelPeer.cs` 为已授权的独立宿主增加 Desktop 通道与可选媒体轨。未提供处理器时继续原厂或仅转发流程。`OriginalConnectionGrant.cs`、`OriginalWebSocket.cs` 复用分项授权与握手检查。
  - `RemoteGamepad/` 和 `Plugin.Host/` 抽出文件、批注、快捷项、触控、显示器、手机分享与会话安全的公共部分。独立宿主通过 `VD_SERVER` 选择适配，不拉起原厂服务。安装目录和现有插件配置保持原状。
  - [兼容性回归](self-test.md)通过插件 853 项检查、BrowserMedia Release 构建、Relay 32 项测试和原五通道工作组件。Phase 4A 和 4B 分别完成原有插件、文件与转发互通。插件构建仍有 3 条 Windows COM 平台警告，未指定原厂 EXE，未执行实际补丁或生产 AppDomain 验收。

### 原协议转发与 Linux 复用

- ✅ [2026-12-26] 将端口转发和网关公共逻辑提供给 [Linux 宿主](../../virtual-desktop-server/docs/design/linux-server-forward.md)，保留 BrowserMedia 命令行。
  - 从 `OriginalTlsGateway.cs`、`RelayHostSetup.cs` 提取 `OriginalWebSocket.cs`、`RelayHostIdentity.cs`。更新 `OriginalReverseAgent.cs`、`OriginalAuthorization.cs`、`OriginalConnectionGrant.cs` 的进程内使用方式。
  - `OriginalTunnelPeer.cs` 和 `ForwardTunnelHost.cs` 增加可选的本机策略收窄、连接预留、有界队列、UDP 固定目标和取消回收。空或超长 TCP DATA 会重置出错的流。
  - BrowserMedia Release 构建无警告。原五通道工作组件与 Phase 4B 的桌面、轻量转发、剪贴板互操作回归通过。

### 原协议桌面串流和一体安装器

- ✅ [2026-12-26] 修复主桌面帧序号代理遗漏原厂 NVENC 尺寸通知，导致已连通、有音频却没有视频首包的问题。
  - `NativeEncoderBridge.cs`、`NativeEncoderConfiguration.cs`、`EncoderHooks.cs` 补齐七项配置转发、旧版差异同步和 Compute 回退。保留默认重复帧过滤。`tests/HostTests` 通过 863 项。现场只更换宿主 DLL，SteamDeck 3.43 秒收到 H.264，重连和持续解码通过，WebRTC 可播放。原版 APK 未实测，静态桌面手选 fMP4 仍需处理，详见[自测](self-test.md#nvenc-20261226)。
- ✅ [2026-12-26] 更新 `package-installer.cjs`、`installer-plan.ps1`、`install-binaries-windows.ps1` 和 `tests/installer/install-tests.ps1`，安装器识别两种旧版后备份升级，新版复用，未知版本拒绝。
  - 使用实际新旧 EXE 在临时目录完成 115 项安装检查。更新本地 `artifacts/installer/VirtualDesktop.Streamer.AASC.Setup.exe` 和 `installer-build.json`，635 个文件逐项核验，成品 `--verify` 通过。未对外发布。设计、伪代码、版本摘要和回滚说明见[任务记录](task/2026-12-26_修复原厂编码器配置转发.md)。

### SteamDeck 宿主升级

- ✅ [2026-12-26] 已在 SteamDeck（`ff64c723`）部署 `vd-host-relay-1226-components.zip`（SHA-256 `a9c8fd5969281009e7d1bd83d3cfcbd4be59742e65ff9745d736e27638c7313d`）。更新 BrowserMedia 及自包含 .NET 10.0.16、Plugin.Host 和 RemoteGamepad 的 net471 组件，包含本地已有的四处剪贴板改动。保留原厂 Streamer 1.34.19.0、业务配置、设备身份和绑定。
  - 目标清单共 209 项，替换 192 项、新增 1 项、16 项相同，逐项校验通过。原机 `D:\AASC\Tools\StreamerBackups\relay-20261226-1349-79b9a850\previous` 保存 208 个已校验的原文件，上一级的 `checked-files.json` 记录升级前后摘要。回滚时按清单恢复对应目录，单独核对并处理原状态为 `ABSENT` 的新增运行库文件。
  - 首次切换时普通用户无法注册 HTTP 监听，回滚旧版后复现同一问题。经确认仅为本机 as 补回 `http://+:38890/` 和 `http://+:38960/` 两条 URL ACL，两个端口从拒绝访问恢复正常。未修改防火墙。新版以普通用户在原桌面会话启动，三个插件、两个 BrowserMedia 进程及原协议网关正常。
  - Relay 上报 `1.0.0+2aadab4d`，这是提交前构建的程序集标记。已核对现场 `BrowserMedia.dll`、`remote-gamepad.dll`、`Aasc.Streamer.Plugin.Host.dll` 的 SHA-256 前缀依次为 `9e7e82a78ee4`、`2067fe65ed6f`、`e9d590a3eacf`。公网路由、原网关指纹、内层 TLS 与短期授权均通过。确认 `gateway.ready` 报告插件通道和测速限制。
  - 不启用 TURN、不添加转发规则的三次轻量会话合计四轮 ICE，一轮 UDP 直达（建连约 3.2 秒，RTT 51 ms），三轮超时。末轮双方均收到 host 和 srflx 候选，仍停在 checking。断开后两项常驻工作进程和公网连接正常。此次未验收实时音画或实际剪贴板传输。

### Windows 宿主与插件安装

- ✅ [2026-12-26] 在 `docs/usage/windows-installer.md`、对应设计和伪代码中说明 `Tools`、`VDClient` 和 `VDClientWebView` 的用途，细化 `docs/todo.md` 的实机验收项。核对已发布安装器的内嵌清单，`BrowserMedia` 398 项、`StreamerPlugins` 224 项，无控制端个人配置或 WebView2 历史目录。核对旧版 `UnifiedWindow.cs` 和现行 `RelayDirectoryClient.cs`，确认共享组件会按需创建 Relay 日志。未修改安装程序。

- ✅ [2026-12-26] 将已构建的 [VirtualDesktop.Streamer.AASC.Setup.exe](https://c.aasc.us/mnt/virtual-desktop/VirtualDesktop.Streamer.AASC.Setup.exe) 和 [SHA-256 校验文件](https://c.aasc.us/mnt/virtual-desktop/VirtualDesktop.Streamer.AASC.Setup.exe.sha256) 同步到 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`、`/mnt/AASC/build/virtual-desktop/` 和公网 `/home/as/a/virtual-desktop/`。
  - 原文件 130122752 字节，SHA-256 `b44af91ca0d1ec1a2f1adf9f3ccb50128f8029d3468932dc2fc2fd415c24a3e7`。发布前 `npm run test:installer:core -- --verify-exe` 通过 59 项检查，逐项核对 635 个内嵌文件。备份、分发目录及公网服务器端的大小和摘要一致。
  - 本地和公网 `manifest.json` 分别在各自原清单上增加 EXE 与校验文件，保留原有 15 条和 18 条记录，未改动旧 ZIP、APK、插件和用户数据。公网目录、清单和校验文件均返回 HTTP 200，首尾分段请求返回 HTTP 206。
  - 通过 HTTPS 完整下载 EXE，HTTP 200，130122752 字节。使用公网下载的 `.sha256` 校验通过，并与构建原件逐字节比较一致。

- ✅ [2026-12-26] 完成 `VirtualDesktop.Streamer.AASC.Setup.exe` 中文一体安装器。可选择程序与插件 Data 的最终目录，沿用已有 `VD_PLUGIN_HOME`，全新安装默认 `D:\AASC-Data\VirtualDesktopStreamer`。原包使用 `/exenoupdates` 跳过安装阶段的更新检查。
  - `tools/StreamerInstaller/`、`tools/StreamerPatch/PatchEngine.cs`、`scripts/package-installer.cjs` 和 `package.json` 负责原件核对、插件引导生成、按内容去重、向导提权与交付前复核。本次本地成品 130122752 字节，SHA-256 `b44af91ca0d1ec1a2f1adf9f3ccb50128f8029d3468932dc2fc2fd415c24a3e7`。原厂文件与安装器不入库。
  - `scripts/installer-plan.ps1`、`scripts/installer-deploy.ps1`、`scripts/install-windows.ps1`、`scripts/install-data-windows.ps1` 和 `scripts/install-binaries-windows.ps1` 处理兼容性、路径、配置与用户环境保护、启动验证和失败回滚。旧的 `all`、`data`、`binaries` 模式继续保留。
  - `tests/InstallerTests` 和 `tests/installer` 完成安装器自测，5 组 Node 用例、92 项脚本检查、61 项成品检查通过。635 个文件还原后逐个核验，客户端 `test:protocol` 通过。原件宿主 855 项、媒体 42 项和管理页 Chromium 回归通过。
  - 隔离 Wine 验证原包静默安装和成品 `--verify` 均返回 0，程序落在指定路径，摘要、注册表与 MSI 参数一致。真实文件回放核对 622 个工具文件的首次部署、重装复用和故障恢复。Wine 的 PowerShell 未完成整套部署，向导正确提示没有收到安装结果。未操作现用 Windows 主机。原生驱动、服务、HTTP.sys 与真实桌面联调见[实机验收清单](task/2026-12-26_Windows宿主与插件一体安装.md)。
  - 已同步 `README.md`、`docs/usage.md`、[使用与恢复](usage/windows-installer.md)、[设计](design/windows-installer.md)、[伪代码](spec/windows-installer.md)、`docs/self-test.md` 和 `docs/todo.md`。

### 宿主测速与版本提示

- ✅ [2026-12-26] 按 NetworkBinaryReader 使用大端测速长度，保留第一 MiB 后消费余下测速数据并透传后续内容。原厂 PCM 仍按小端处理。Windows 托盘提供手动下载入口。
  - OriginalTunnelPeer.cs、RelayTrayIcon.cs、RemoteGamepad.csproj 和共享 DesktopUpdates.cs。
  - Windows npm run build 成功，包含 Plugin.Host 与 RemoteGamepad。回归测试修复前透传 6,000,006 字节，修复后保留 1,048,582 字节（含头及尾部）。arch0 宿主测试通过 845 项。四个已有剪贴板文件参与本地验证，保持未提交。

### 动态 Relay 控制端信任、网关元数据上报与一键公网绑定向导（Phase 3）

- ✅ [2026-12-26] 修复宿主机托盘扫码绑定向导（`BrowserMedia --bind-relay-web`）在 Windows 10（Schannel 不支持 TLS 1.3）连接默认公网域名 `c.aasc.us` 报 `Received an unexpected EOF or 0 bytes from the transport stream.` 的问题：新增默认公网域名受控 DNS 解析 IPv4 回退（仅对 `c.aasc.us` + `ca` 在 TLS/传输层握手失败时解析 IPv4 并校验固定自签证书指纹 `DefaultPublicRelayIpPin`，同时补齐 `BrowserMedia.csproj` 缺失的 `TotpUtility.cs` 共享引用）。
  - 改动：`subproject/virtual-desktop-client/src/Shared/RelayAccountStore.cs`、`subproject/virtual-desktop-streamer/tools/BrowserMedia/{RelayBindWebServer.cs,BrowserMedia.csproj}`、`subproject/virtual-desktop-streamer/tests/BrowserMediaSmoke/Program.cs`、`subproject/virtual-desktop-streamer/docs/{design,spec}/original-protocol-udp-bridge.md`、`subproject/virtual-desktop-streamer/docs/task/2026-12-26_宿主机绑定公网自动解析IP回退.md`。
  - 验证：`BrowserMediaSmoke` **42/42** 全量通过；`publish:browser-media`（`win-x64`）0 错误（`BrowserMedia.dll` SHA-256 `7a562c925b5f8538...`、`BrowserMedia.exe` SHA-256 `b731758e5b054032...`），已同步至 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/BrowserMedia/20261221-phase3/`、`/mnt/AASC/build/virtual-desktop/streamer/browser-media/` 与本机 `%LOCALAPPDATA%\AASC\Tools\BrowserMedia\20261221-phase3\`；本机 Windows 10 22H2 实测 `BrowserMedia.exe --bind-relay-web` 默认 `c.aasc.us` 自动解析回退至 `wss://120.79.245.103/vd-relay/devices` 并成功生成二维码 SVG 与 4 位确认码。

### Phase 4B：公网受控 TCP/UDP 局域网端口转发、轻量仅转发模式与 `< 32 MiB` 剪贴板文件桥接

- ✅ [2026-12-25] 修复远端向本地复制 `< 32 MiB` 文件时的宿主剪贴板读取与回声问题：`ClipboardFileBridge` 在 `net471` 改用纯 Win32 P/Invoke（`OpenClipboard`/`CF_HDROP`/`DragQueryFileW`/`DROPFILES` + `Preferred DropEffect=DROPEFFECT_COPY`），移除轮询新建 WinForms STA 线程，仅拦截文件本身为目录/设备/符号链接而不误拒 OneDrive 等带重解析点的父目录；`RemoteGamepadPlugin` 为写入与监听加 `fileClipboardGate` 互斥锁消除上传后回声，且无论剪贴板是否为文件均推进 `lastFileClipboardSequence`。
  - 改动：`plugins/RemoteGamepad/{ClipboardFileBridge.cs,RemoteGamepadPlugin.Clipboard.cs,RemoteGamepadPlugin.cs}`、`tests/HostTests/RelayGrantAndControlChecks.cs`、`docs/spec/original-protocol-udp-bridge.md`。
  - 验证：`RemoteGamepad` 双框架编译 0 错误、`HostTests` **845/845**、`OriginalPluginInterop --port-forward-test` **13/13** 全量通过；已热更新至 `SteamDeck`（`remote-gamepad.dll` SHA-256 `c709bb3f7072a201...`）并同步公网下载目录与 `arch0` `withplugin` 离线备份。
- ✅ [2026-12-25] 实现宿主侧双向 `< 32 MiB` 剪贴板文件复制粘贴桥接（零改动 `Plugin.Host`/`Plugin.Sdk`，支持热更新免重启 Streamer）、受控 TCP + UDP 端口转发（允许宿主机本机及宿主机局域网私网 IP，严拒公网/云元数据/组播/广播/域名）以及不占媒体租约的轻量 `ForwardOnly` 仅端口转发模式。
  - 改动：`plugins/RemoteGamepad/{ClipboardFileBridge.cs,ForwardTargetPolicy.cs,RelayPluginGrant.cs,OriginalTunnelSession.cs,WebRtcBridge.cs,RemoteGamepadPlugin.Clipboard.cs,RemoteGamepadPlugin.cs,RemoteMessages.cs,RemoteAccessPolicy.cs}`（`ClipboardFileBridge` 经 Win32 STA `CF_HDROP` 实现单文件及批次严格 `< 32 MiB`、最多 8 个普通非重解析点文件校验与 SHA-256 读写；`ForwardTargetPolicy` 统一放行 `127/8`、`::1`、`10/8`、`172.16/12`、`192.168/16`、`fc00::/7`、`fe80::/10` 并拒绝其余目标；`OriginalTunnelSession.StartForwardOnly` 跳过 `MediaLease.Gate` 与 `native_session_active` 阻断；`WebRtcBridge` 传 `--enable-forward`/`--forward-only`）、`tools/BrowserMedia/{BrowserMedia.csproj,ForwardTunnelHost.cs,OriginalConnectionGrant.cs,OriginalTlsGateway.cs,OriginalTunnelProgram.cs,OriginalTunnelPeer.cs}`（`OriginalTlsGateway` 并发会话槽扩至 `2`，发可选 `forwardChallenge` 验签 `forwardToken` 的 `port.forward` 权限，声明 `portForward`/`forwardOnly`；`ForwardTunnelHost` 在独立 `ForwardTcp`（有序可靠，上限 64 流）与 `ForwardUdp`（无序不可靠 `maxRetransmits=0`，上限 128 流，60s 空闲回收，单包上限 16 KiB）DataChannel 上复用转发并二次强校验 `ForwardTargetPolicy`）、`tests/HostTests/RelayGrantAndControlChecks.cs`、`docs/{design,spec}/original-protocol-udp-bridge.md`、`docs/todo.md`。
  - 验证：`RemoteGamepad` 双框架（`net471` + `net10.0`）与 `BrowserMedia`（Windows + Linux）编译 0 错误；`HostTests` **843/843**（含 26 项 `ForwardTargetPolicy` 边界与 9 项 `< 32 MiB` 剪贴板文件测试）全量通过；`OriginalPluginInterop --plugin-tunnel-test` **17/17** 与 `--port-forward-test` **13/13** 全链路通过；已热部署至 `SteamDeck`（备份 `D:\AASC\Tools\StreamerBackups\phase4b-20261225\`，验证 `remote-gamepad` `running=true`、`clipboardFiles=True`、`originalRelayConnected=True`，`remote-gamepad.dll` SHA-256 `61e80fbe88bffe90...`、`BrowserMedia.dll` `bed491b2b529783f...`、`BrowserMedia.exe` `181ef9cbe69e227f...`），并同步更新公网 `c.aasc.us` 下载目录与 `arch0` `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/` 离线备份目录。

### 公网隧道受控 Plugin 通道（Phase 4A）

- ✅ [2026-12-25] 实现原协议公网隧道受控 `Plugin` DataChannel 与专用强制鉴权回环端口，在严禁放宽 `38960` 回环免认证的前提下，为公网模式完整解锁中文输入法、双向文字/图片剪贴板、绝对指针切换、截图、性能监控与文件收发能力（并采用 `enablePlugin` 显式协商确保旧客户端连接新宿主 100% 零回归）。
  - 改动：`plugins/RemoteGamepad/{RemoteGamepadPlugin.cs,RelayPluginGrant.cs,RemoteAccessPolicy.cs,FileTransferSession.cs,RemoteMessages.cs,OriginalTunnelSession.cs,WebRtcBridge.cs}`（新增独立回环 `tunnelPluginListener` 强制 `tunnelOnly=true`、`GET /` 返回 404、强制 `session.challenge(protocol=2)` + `relay.grant` 且固定 `localAllowed=false`/`bearerAuthenticated=false`；`RelayPluginGrant` 在无静态 `relay-plugin-grant.json` 时复用 `original-gateway.json` 动态 `"relay"` 模式并按 30s 防重放握手校验、会话存活与外层网关撤权联动；修复 `FromRelayGrant` 隔离目录 ID 冒号与 `TokenHash` 导致 `FileTransferSession` 路径崩溃缺陷；`input.pointerMode` 收敛至最小权限 `Has("input")`）、`tools/BrowserMedia/{OriginalTlsGateway.cs,OriginalTunnelProgram.cs,OriginalTunnelPeer.cs}`（`gateway.ready` 声明 `pluginChannel`，仅当客户端 `rtc.original.offer` 显式携带 `enablePlugin: true` 时传入 `--plugin-port` 并创建可靠有序 `"Plugin"` DataChannel，其异常严格隔离不触发主隧道 `Fail()`）、`tests/HostTests/RelayGrantAndControlChecks.cs`、`docs/{design,spec}/original-protocol-udp-bridge.md`、`docs/todo.md`。
  - 验证：`RemoteGamepad` 双框架（`net471` + `net10.0`）与 `BrowserMedia` 编译 0 错误；`HostTests` **807/807** 全量通过；`BrowserMediaSmoke` **38/38** 通过；`OriginalPluginInterop --plugin-tunnel-test` **17/17** 实网端到端断言通过；产物已同步至 `/mnt/AASC/build/virtual-desktop/streamer/`、`E:\native-windows-android-order\streamer\` 与 `c.aasc.us` 公网下载目录（`Aasc.Streamer.Plugin.RemoteGamepad.dll` `net471` SHA-256 `317865f76f27f034...`、`net10.0` SHA-256 `c1a76c2d8e8fcd51...`、`BrowserMedia.dll` SHA-256 `bb36ad517df4ed78...`、`BrowserMedia.exe` SHA-256 `d79e95ab3ccd1e8a...`）。

### 动态 Relay 控制端信任、网关元数据上报与一键公网绑定向导（Phase 3）

- ✅ [2026-12-25] 新增宿主机独立 AASC 系统托盘右键「绑定公网 Relay（手机扫码）…」入口与一次性本机回环绑定网页（`BrowserMedia --bind-relay-web`），支持手机扫码批准后自动获取 `grantPubPem`、生成宿主/网关证书、完成 `/enroll` 写入配置并热重启公网通道。
  - 改动：`tools/BrowserMedia/{Program.cs,RelayHostSetup.cs,RelayBindWebServer.cs}`（新增 `--bind-relay-web` 仅监听 `127.0.0.1:<随机端口>` + 32 字节 `state` 令牌 + 同源校验，提供零外链扫码网页并在手机批准后自动校验写入 `grant.pub.pem`、调用 `RelayHostSetup.SetupWithBindUriAsync` 写配置、输出 `bind.completed` 并自动关闭端口退出）、`plugins/RemoteGamepad/{RemoteGamepad.csproj,RelayTrayIcon.cs,RemoteGamepadPlugin.cs,RemoteGamepadPlugin.RelayBind.cs}`（Windows `net471` 交互桌面托管独立 `NotifyIcon`，右键启动扫码绑定网页，完成后自动热重启 `OriginalGatewayService` 与 `OriginalReverseService`）、`docs/{design,spec}/original-protocol-udp-bridge.md`、`docs/task/2026-12-25_宿主托盘扫码绑定与客户端删除公网电脑.md`、`docs/todo.md`。
  - 验证：`RemoteGamepad`（`net471` + `net10.0`）与 `BrowserMedia`（win-x64 + Linux）构建 0 错误；在 `arch0` 实测 `BrowserMedia --bind-relay-web --no-browser` 端到端闭环（403 拒无 `state` 请求 → 200 HTML → `/api/create` 生成 SVG 二维码与 4 位码 → 手机 mTLS 审批 → `/api/poll` 自动保存 `grant.pub.pem`、`host.pfx`、`gateway.pfx`、`original-gateway.json`、`original-relay.json` 并验证宿主入网目录且自动退出 0）全部通过；产物已输出至 `/mnt/AASC/build/virtual-desktop/streamer/`（`Aasc.Streamer.Plugin.RemoteGamepad.dll` SHA-256 `39906fd160fa078f...`、`BrowserMedia.dll` SHA-256 `37a2c1f0ac86c01d...`）及本机工作区外 `E:\native-windows-android-order\streamer\`。
- ✅ [2026-12-24] 新增原协议 `Input` 通道 `1 MiB` 带宽测速限流（向后兼容）：`OriginalTlsGateway` 在 `gateway.ready` 声明 `inputBitrateCap: true`；`OriginalTunnelPeer` 支持 `Input` 通道 `OPEN_BITRATE_CAP(8)`，通过 `InputBitrateCapFilter(1_048_576)` 将原厂 `38820` 下行的 `6,000,000 B` 测速流截顶为 `1 MiB`（`1,048,576 B` 偶数对齐）转发公网，其余 `4,951,424 B` 在宿主本机回环就地丢弃后恢复全透明透传；旧客户端发 `OPEN(3)` 或开启本地加密时保持原透传行为。
  - 改动：`tools/BrowserMedia/{OriginalTlsGateway.cs,OriginalTunnelPeer.cs}`、`docs/{design,spec}/original-protocol-udp-bridge.md`、`docs/task/2026-12-24_原协议Input测速1MB限流.md`、`docs/todo.md`。
  - 验证：`BrowserMedia.csproj` Release 编译 0 警告 0 错误；`InputBitrateCapFilter` 3 组单测（6,000,000 B 拆包头截顶至 1 MiB + 尾包透传、0 长度透传、512 KiB 保留）全部通过；待部署至公网宿主机后联调验证 TURN 路径。
- ✅ [2026-12-23] 新增原协议音频 64 kbps Opus 实时压缩与移动网切网/回退 TURN 租约容错：`OriginalTlsGateway` 在 `gateway.ready` 声明 `audioOpus: true`；`OriginalTunnelPeer` 支持 `Audio` 通道 `OPEN_OPUS(6)`，使用纯托管 `Concentus 2.2.3` 将原厂 48 kHz 立体声 16-bit PCM（`1.54 Mbps`）实时压缩为 10 ms / 64 kbps Opus 包（`type=6`）及静音合并标记（`type=7`，静音带宽近似 `0 kbps`），客户端发常规 `OPEN(3)` 仍保持透传；`OriginalTunnelSession.Start` 获取 `MediaLease.Gate` 与 `RemoteGamepadPlugin` 遇到 `native_session_active` 均改为最多 `2 秒` 有界等待，消除移动网直达回退 TURN 或切网重连时的零等待竞态误拒。
  - 改动：`plugins/RemoteGamepad/{OriginalTunnelSession.cs,RemoteGamepadPlugin.cs}`、`tools/BrowserMedia/{OriginalTlsGateway.cs,OriginalTunnelPeer.cs}`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`RemoteGamepad` 双框架（`net471`/`net10.0`）与 `BrowserMedia`（0 警告 0 错误）构建成功、`HostTests` **799/799** 通过、Concentus 10 ms 编解码往返验证通过（`1920 B → 108 B → 480 samples / 1920 B`）；已热更新 `Aasc.Streamer.Plugin.RemoteGamepad.dll`（`583,168` B，SHA-256 `91c6b87866d165d5...`）与 `BrowserMedia.dll`（`205,312` B，SHA-256 `bc007ebcfa4225f8...`）至 `192.168.1.61` 并复测 `test:discovery` 通过；已同步更新 `/mnt/AASC/build/virtual-desktop/virtual-desktop-streamer-win-x64.zip`（`84,735,655` B，SHA-256 `c45bcf0e2f55ff58...`、`manifest.json` `f33ee668...`）、公网下载目录（HTTP 200 及 SHA-256 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] 优化公网画面变化突发时的 SCTP 队列膨胀与节流延迟：`OriginalTunnelPeer` 在首个 DataChannel 打开时一次性安全调优 SIPSorcery `SctpDataSender`（`_burstPeriodMilliseconds` `50 → 2 ms`、`_rtoMinimumMilliseconds` `1000 → 200 ms`、`_rtoInitialMilliseconds` `3000 → 400 ms`、初始 `_congestionWindow` 抬升至 `64 KiB`）；出站背压按通道区分水位，`Video` 通道收紧至 `64 KiB` 抑制大帧排队积压，`Discovery` / `Input` / `Messaging` / `Audio` 保持 `256 KiB` 不受视频反压阻塞（保留 `10s` 超时）。
  - 改动：`tools/BrowserMedia/OriginalTunnelPeer.cs`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`BrowserMedia` 0 错误 0 警告构建、`HostTests` **799/799** 通过（`BrowserMedia.dll` `201,728` B，SHA-256 `7920941116ac6ad6...`）；已热更新至 `192.168.1.61` 并复测 `test:discovery` 通过；已同步更新 `/mnt/AASC/build/virtual-desktop/virtual-desktop-streamer-win-x64.zip`（`78,929,155` B，SHA-256 `5ddda2b73704cbc4...`、`manifest.json` `543e31f4...`）、公网下载目录（HTTP 200 及 SHA-256 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] 新增隧道媒体链路 9 字节 Ping/Pong RTT 轻探针：`OriginalTlsGateway` 在 `gateway.ready` 声明 `rttProbe: true`（兼容旧版客户端/宿主）；`OriginalTunnelPeer` 在已就绪的 `Discovery` 通道收到 `type=4`（9 字节 Ping）后立即原样回传 `type=5`（9 字节 Pong），供客户端在公网 `UDP 直达` 与 `TURN 中转` 下精确测量真实媒体往返延迟。
  - 改动：`tools/BrowserMedia/{OriginalTlsGateway.cs,OriginalTunnelPeer.cs}`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`BrowserMedia` 0 错误构建、`HostTests` **798/798** 通过、`publish:browser-media`（`BrowserMedia.dll` SHA-256 `ac0cbf51c404f666...`）；已热更新至 `192.168.1.61` 并经公网探针与 ADB 真机实测通过；同步更新 `/mnt/AASC/build/virtual-desktop/virtual-desktop-streamer-win-x64.zip`（`79,108,896` B，SHA-256 `1b7014b98bf24baa...`、`manifest.json` `271aa9a1...`）、公网下载目录（HTTP 200 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] 公网 NAT 打洞（UDP 直达）低延迟优化：`OriginalProtocolBridge` 连接本机原厂 4 端口的 `TcpClient` 全部开启 `NoDelay = true` 消除 Nagle + Delayed ACK（40–200 ms）延迟；`OriginalTunnelPeer` 出站 SCTP 背压水位从 `1 MiB` 收紧至 `256 KiB`（保留 `10s` 超时防外网抖动误断，轮询间隔缩至 `1 ms`），抑制 SCTP 缓冲膨胀。
  - 改动：`plugins/RemoteGamepad/OriginalProtocolBridge.cs`、`tools/BrowserMedia/OriginalTunnelPeer.cs`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`npm run build`（7 项目 0 错误）、`HostTests` **799/799** 通过；已热更新 `Aasc.Streamer.Plugin.RemoteGamepad.dll`（`582,656` B，SHA-256 `58ec2d1dc4b53eb2...`）与 `BrowserMedia.dll`（`200,192` B，SHA-256 `ef414954cdf2a17a...`）至 `192.168.1.61`，重载及会话后 `test:discovery` 均通过；已同步更新 `/mnt/AASC/build/virtual-desktop/virtual-desktop-streamer-win-x64.zip`（`79,108,570` B，SHA-256 `e0ef568e062898cf...`、`manifest.json` `9b72b5f1...`）、公网下载目录（HTTP 200 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
- ✅ [2026-12-22] 补齐反向 Relay 宿主侧公网 NAT 打洞（`srflx` 候选收集）：`OriginalReverseConfig` 新增可选 `stunServer` 字段，留空时由 `OriginalReverseService.ResolveStunServer` 自动从 `relayUrl` 派生 `stun:<host>:<port>`（如 `stun:120.79.245.103:443`）；`RemoteGamepadPlugin` 仅在反向 Relay 已连接、本轮直达协商（无 TURN）且 `remote-options.json` 未配置内网 STUN 时将该管理员信任的 STUN 透传给 `BrowserMedia.exe --original-tunnel`；远端可写的 `OptionStore.NormalizeStun` 仍严格维持私网 IPv4 限制。
  - 改动：`plugins/RemoteGamepad/{OriginalReverseService.cs,OriginalTunnelSession.cs,WebRtcBridge.cs,RemoteGamepadPlugin.cs}`、`tests/HostTests/OriginalGatewayChecks.cs`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`RemoteGamepad` 双框架（`net471`/`net10.0`）0 错误、`HostTests` **799/799** 通过；热更新 `Aasc.Streamer.Plugin.RemoteGamepad.dll`（`net471`，`582,656` B，SHA-256 `84f77d5d7d2bc586...`）至 `192.168.1.61`，实测公网 Relay 直达探测已稳定收到宿主上报的 `远端候选 srflx` 与 `本地候选 srflx`（跨网锥形 NAT 优先 P2P UDP 打洞直连，对称 NAT 自动回退 TURN 中转）；重载后 `test:discovery` 通过，并已同步更新 `/mnt/AASC/build/virtual-desktop/virtual-desktop-streamer-win-x64.zip`（`79,108,518` B，SHA-256 `410080dbd98d474e...`、`manifest.json` `0992edb0...`）、公网 `c.aasc.us:~/a/virtual-desktop/`（HTTP 200 核对一致）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll`。
- ✅ [2026-12-22] 适配公网高 RTT / 突发流量：`OriginalTunnelPeer` 入站有界队列 `QueueDepth` 由 `32` 提高至 `256`，出站 DataChannel 背压阈值由 `256 KiB / 5s` 调整至 `1 MiB / 10s`，避免宿主向公网 TURN / 4G / 5G 客户端推送高码率关键帧时误触 `original_channel_backpressure`。
  - 改动：`tools/BrowserMedia/OriginalTunnelPeer.cs`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`npm run build`（7 项目 0 错误）、`HostTests` 789/789 通过、`publish:browser-media`（`BrowserMedia.dll` SHA-256 `70aa2a511c21cffd...`）；已热更新至 `192.168.1.61` 并配合新版 Android APK 完成 ADB 真机公网 Relay 直达（148s / 791 帧）与纯公网 TURN 中转连续推流实测通过；同步更新 `/mnt/AASC/build/virtual-desktop/virtual-desktop-streamer-win-x64.zip`（`79,107,455` B，SHA-256 `5b370a76877f5a14...`）、公网下载目录及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/BrowserMedia/20261221-phase3/BrowserMedia.dll`，哈希与 HTTP 200 核对一致。
- ✅ [2026-12-22] 修复 Windows 下 `RemoteGamepad` 插件拉起 `BrowserMedia.exe` 子进程时因 `Process.Start` 隐式 `bInheritHandles=TRUE` 继承宿主 `[::]:38850` UDP 发现套接字句柄、导致原厂 `VirtualDesktop.Streamer` 重建发现监听器时报端口占用并留下僵尸端口（客户端报“未找到 Streamer”）的根因。
  - 改动：`plugins/RemoteGamepad/{RemoteFeatures.cs,OriginalGatewayService.cs,OriginalReverseService.cs,WebRtcBridge.cs,NativeVideoBridge.cs,RemoteGamepadPlugin.cs}`、`docs/{design,spec}/original-protocol-udp-bridge.md`；Windows 分支改为使用显式 `CreatePipe` + `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 仅放行子进程标准输入/输出/错误三个管道句柄，以 `EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED` 创建 `BrowserMedia.exe` 并立即绑定作业对象后恢复运行，非 Windows 保持原有 `Process.Start` 路径。
  - 验证：`dotnet build plugins/RemoteGamepad/RemoteGamepad.csproj -c Release`（`net471`/`net10.0`）0 错误、`HostTests` 790/790 通过；已热更新 `Aasc.Streamer.Plugin.RemoteGamepad.dll`（`net471`，`581,632` B，SHA-256 `6d4632779df933a28bac8217e2309219bd3eee0d55c28bf9f72be811ae554ac7`）至 `192.168.1.61` 并确认 `originalGatewayRunning: true` / `originalRelayRunning: true` / `originalRelayConnected: true`；同步更新 `/mnt/AASC/build/virtual-desktop/`、`c.aasc.us:~/a/virtual-desktop/virtual-desktop-streamer-win-x64.zip`（`79,099,587` B，SHA-256 `3cfa28ee9efc6612...`、`manifest.json` SHA-256 `d54d16ee5441043d...`）及 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll`（`6d463277...`），所有位置哈希核对一致。`192.168.1.61` 重启 `VirtualDesktop.Streamer`（PID `25984`）后，确认 `UDP 0.0.0.0:38850` 与 `UDP [::]:38850` 干净绑定、`test:discovery` 通过、ADB 真机（`192.168.1.6:5555`）实测连接 `192.168.1.61` 出流 `H264 1280×800` 画面正常，且断开会话后在 `BrowserMedia.exe` 常驻情况下 `test:discovery` 复测依然通过（发现监听器恢复正常，不再泄漏端口句柄）；同步清理 `todo.md` 对应历史待办。
- ✅ [2026-12-21] 已将最新 2026-12-21 全量离线产物同步至 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin`（`Aasc.Streamer.Plugin.Host.dll`、`Aasc.Streamer.Plugin.Sdk.dll`、`client-web.html`、`remote-gamepad.dll` SHA-256 `85956565...`、`BrowserMedia/20261221-phase3` SHA-256 `822fa7a0...` 含 `core/Client.Core.exe` 并更新 `remote-gamepad.json`、`NativeWpf/client` SHA-256 `342a05d5...`、`AndroidClient/virtual-desktop-client-v4.apk` SHA-256 `0d690f8f...` 及 `package.json`）。
- ✅ [2026-12-21] 实现通过 Relay 认证后安全下发宿主原协议账号（`session.ready.originalAccount` → `gateway.ready.account`，仅对通过 mTLS + Relay 短期授权验签的同账号客户端可见，不暴露给 Relay 服务器），并修复反向 Relay 回环网关把 `127.0.0.1` 传入 `OriginalTunnelPeer` 导致 Windows 无法发出公网 STUN/TURN 候选的 ICE 超时问题（改由 `MediaSourceAddress.ChooseAsync` 解析真实出站私网 IP）。
  - 改动：`plugins/RemoteGamepad/{RemoteMessages.cs,RemoteGamepadPlugin.cs}`、`tools/BrowserMedia/{BrowserMedia.csproj,OriginalAuthorization.cs,OriginalTlsGateway.cs,OriginalTunnelProgram.cs}`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`HostTests` 790/790 通过；已完成 `192.168.1.61`（`SteamDeck`）公网绑定（账号 `ilysia`，`originalGatewayRunning: true` / `originalRelayConnected: true`）、热更新 `RemoteGamepad.dll`（`85956565...`）与 `BrowserMedia.dll`（`822fa7a0...`）、添加 Windows 防火墙 UDP 入站规则，并同步更新公网 `virtual-desktop-streamer-win-x64.zip`（`79,094,185` B，SHA-256 `0473e7a99e5da4db...`）。
- ✅ [2026-12-21] 修复 Windows Schannel 不支持 `X509KeyStorageFlags.EphemeralKeySet` 的问题：`BrowserMedia` 5 处 PKCS#12 加载（`RelayHostSetup`、`OriginalAuthorization`、`OriginalTlsGateway`、`OriginalReverseAgent`、`OriginalTunnelProgram`）全部切换为 `RelayDirectoryClient.TlsKeyStorageFlags`（Windows 走非持久化 `UserKeySet`）。
  - 改动：`tools/BrowserMedia/{RelayHostSetup.cs,OriginalAuthorization.cs,OriginalTlsGateway.cs,OriginalReverseAgent.cs,OriginalTunnelProgram.cs}`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`HostTests` 789/789 通过；重新发布 `BrowserMedia`（`BrowserMedia.dll` SHA-256 `8393e8d87cabaabb...`）部署至 `192.168.1.61` 并实测打通与 `wss://120.79.245.103/vd-relay/enroll` 的 Windows Schannel mTLS 握手；同步更新 `virtual-desktop-streamer-win-x64.zip`（`79,089,843` B，SHA-256 `f003e70f3796bc15...`）至公网下载目录。
- ✅ [2026-12-21] 已完成 `192.168.1.61`（SteamDeck）全量宿主部署：热部署 `Aasc.Streamer.Plugin.RemoteGamepad.dll`（`net471`，`576,512` B，SHA-256 `404a9af3842ada70...`），部署新版 `BrowserMedia` 至 `D:\AASC\Tools\BrowserMedia\20261221-phase3`（`BrowserMedia.dll` SHA-256 `15c15ab37a145931...`）并更新 `remote-gamepad.json`，部署 `c.aasc.us` 签名公钥 `grant.pub.pem`；重载 `remote-gamepad` 后 `running: true, error: null`，`http://192.168.1.61:38960/` 返回 HTTP 200。
- ✅ [2026-12-21] `OriginalGatewayService`（`net471`/`net10.0`）与 `OriginalTlsGateway` 支持在同时开启 `relayGrantPublicKeyFile` 与 `relayWatchFile` 时使用 `controllerFingerprints: "relay"` 动态信任同账号授权控制端；`OriginalReverseService` / `OriginalReverseAgent` 支持向 Relay 上报只读网关元数据；新增 `BrowserMedia --setup-relay` 一键生成宿主/网关证书、完成 2FA 或一次性绑定码入网并写出配置。
  - 改动：`plugins/RemoteGamepad/{OriginalGatewayService.cs,OriginalReverseService.cs}`、`tools/BrowserMedia/{OriginalTlsGateway.cs,OriginalReverseAgent.cs,Program.cs,RelayHostSetup.cs,BrowserMedia.csproj}`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`npm run build`（7 项目 0 错误）、`HostTests` 790/790 通过、`publish:browser-media` 通过；同步打包上传至 `https://c.aasc.us/mnt/virtual-desktop/` 并核对 SHA-256。

### 同域名 443 反代前缀与公网 CA 校验兼容

- ✅ [2026-12-21] `OriginalReverseService`（`net471`/`net10.0`）、`OriginalReverseAgent` 与 `OriginalAuthorization` 支持同域名 443 反向代理路径前缀（如 `wss://c.aasc.us/vd-relay/rendezvous/host` 自动派生 `/vd-relay/rendezvous/data` 与 `/vd-relay/grants/watch`）及公网域名 `relayFingerprint: "ca"` 系统根 CA 校验；重新发布 `BrowserMedia`（win-x64）与 `RemoteGamepad` 插件并同步至 `https://c.aasc.us/mnt/virtual-desktop/`。
  - 改动：`plugins/RemoteGamepad/OriginalReverseService.cs`、`tools/BrowserMedia/{OriginalReverseAgent.cs,OriginalAuthorization.cs}`、`docs/{design,spec}/original-protocol-udp-bridge.md`。
  - 验证：`npm run build`（7 项目 0 错误）、`HostTests` 790/790 通过、`publish:browser-media` 通过；公网 ZIP 与插件 DLL 校验一致。

### WebRTC 控制聚合、RTCP PLI 与 Relay 插件授权

- ✅ [2026-12-21] 实现插件 WebRTC 可靠有序 `control` DataChannel 控制聚合（复用 `RemoteAccess` 细粒度权限与单调指针序号门控、断连即释放）、视频 RTCP PLI/FIR 500 ms 节流转宿主 IDR 请求，以及基于双公钥轮换的 `RelayPluginGrant` 细粒度插件短期凭证认证（严禁回退回环免认证/旧令牌）。
  - 改动：`tools/BrowserMedia/BrowserPeer.cs`、`plugins/RemoteGamepad/{WebRtcBridge.cs,NativeVideoBridge.cs,RemoteMessages.cs,RemoteAccessPolicy.cs,RelayPluginGrant.cs,RemoteGamepadPlugin.cs}`、`tests/HostTests/{RelayGrantAndControlChecks.cs,Program.cs}`、`tests/BrowserMediaSmoke/Program.cs` 及相关设计/伪代码/任务文档。
  - 验证：`npm run build` 7 项目全过、`HostTests` 790/790 通过、`BrowserMediaSmoke` 38/38 通过、`test:web` 通过。详见[任务记录](task/2026-12-21_WebRTC控制聚合与Relay插件授权.md)。
- ✅ [2026-12-21] 发布 `BrowserMedia`（win-x64 自包含）并连同 `RemoteGamepad`（`net471`/`net10.0`）、`PluginDashboard`、`Plugin.Host`/`FrameSignals` 一并复制到 `/mnt/AASC/build/virtual-desktop/streamer/`（412 文件，173,888,693 B，SHA-256 见 `/mnt/AASC/build/virtual-desktop/manifest.json`）。

### 内嵌页与原协议回归

- ✅ [2026-12-15] `plugins/RemoteGamepad` 内嵌新版视频阶段、协助、方案库与文件页面后重新构建 net471、net10.0，四组工作区复测通过。
  - `HostTests` 本轮 760 条成功断言。与旧轮 761 条相比少一次等待期间重复轮询。管理仪表盘、工作进程管道、受限网络 TCP 回退与恢复直达通过。Windows 交互桌面与真实异网性能仍待验。

### 插件桌面的多点触控

- ✅ [2026-12-15] 新增原生端和 Web 共用的可选平板触控协议与宿主触点回收。
  - `IHostTabletSession.cs`、`HostMediaHub.cs`、`HostTablet.cs`、`WindowsTabletOutput.cs`、`DisplayTopology.cs` 和 RemoteGamepad 的授权、视频回执与消息处理。要求三项委派并绑定当前画面，默认关闭。
  - 双框架构建、761 个宿主检查、Web、媒体和编码器回归通过。共享原生和 Chromium 接入真实插件并由替身验证手势。Windows 系统落点待实测。

### 原协议聚合的短时断连

- ✅ [2026-12-15] 保留已建立的通道直至恢复、底层最终失败或会话授权结束
  - `OriginalTunnelPeer.cs` 聚合宿主。仅媒体中断 10.5 秒恢复，持续中断后端口释放，TCP 中转 3900.4 秒四路回声和半关闭通过。

### 原协议限时配对

- ✅ [2026-12-15] 补齐配对截止和到期释放
  - `OriginalAuthorization.cs` 与隔离网关联验。目录 14 项、两种地址族互操作与五通道到期释放通过，监听和签名续验截止偏差 3 / 2 ms。

### RemoteGamepad 授权协助

- ✅ [2026-12-15] 增加本次锁屏、断开锁屏和原输出恢复
  - `SessionSecurity.cs`、`WindowsSessionSecurity.cs`、`RemoteAccessPolicy.cs`、`RemoteMessages.cs` 与插件按本地协助同意及单独权限执行。宿主两种目标框架构建和 734 项检查通过。回环替身验证恢复、撤权和异常，未操作真实 Windows 设备。

### 临时虚拟显示器与文件传输

- ✅ [2026-12-15] 接入会话副屏创建、改尺寸、结束及断开回收。修复创建失败时待恢复标记残留，保护临时屏占用与文件互斥。
  - SessionDisplay、HostVirtualMonitors、HostMediaHub、RemoteGamepadPlugin、FileTransferSession、HostTests 及可选宿主接口。宿主 711 项、授权回环、双浏览器及共享原生端通过，见[验收记录](task/2026-12-15_会话虚拟副屏与文件互斥.md)。

### 临时批注

- ✅ [2026-12-15] 新增显式 `media` 与 `annotate` 委派下的短时批注。可新建、加入、清本人的笔迹及退出，五秒自动过期。回环插件、两个 Chromium 和原生共享会话互传通过。
  - AnnotationRooms.cs、RemoteMessages.cs、RemoteGamepadPlugin.cs、RemoteAccessPolicy.cs、HostTests。限制四人，同一连接每秒至多三十段。

### 手机主动共享

- ✅ [2026-12-15] 验证 Android 系统录屏授权与主动停止
  - MobileShareActivity、MobileShareService、MobileShareCapture、MobileShareLink、MobileSharing、mobile-sharing 与 test-mobile-sharing。回环单次邀请、密文篡改、Android 9 系统拒绝和真实设备单次确认通过。仅真机授权的合成色块通过浏览器校验，麦克风关闭。

### 接管确认

- ✅ [2026-12-14] 校验旧控制者列表并等待释放后移交
  - Assistance、RemoteGamepadPlugin、assistance.js、PluginSessionClient、AssistanceChecks 和 test-assistance 覆盖取消、列表变化、部分退出与失败。宿主 667 项及回环接管通过。

### 图片剪贴板

- ✅ [2026-12-14] 元数据与 PNG 二进制成对发送
  - RemoteGamepadPlugin.Clipboard、ClipboardImageCodec 和 MediaChecks 统一检查尺寸、大小和发送顺序。659 项检查及 Chromium 和并发回环通过。

### 双栈地址与多网卡

- ✅ [2026-12-14] 支持内网 IPv6 选路并核对实际媒体
  - OriginalNetwork、OriginalTlsGateway、OriginalReverseAgent 和媒体测试支持已分配的私有网段和 ULA。实际网关五通道与 WebRTC IPv6 媒体通过，Linux 测试使用信令适配。

### 连接授权

- ✅ [2026-12-14] 实现签发密钥轮换及受控信令限额
  - private-material.cjs、connection-grants.cjs、server.cjs、turn-credentials.cjs、request-limits.cjs、reverse-rendezvous.cjs、OriginalConnectionGrant.cs 与 GrantRotationChecks 等更新。13 项与网关隔离联调通过。

### 会话媒体选路

- ✅ [2026-12-14] 插件 WebRTC 按连接授权中转并核对实际候选
  - MediaTurnAuthority、MediaRelayInfo、BrowserPeer、RemoteGamepadPlugin、media-route、RtcVideoReceiver 和 MediaRouteSmoke 等接入。修正授权判定早于 v2 初始化导致中转能力缺失的问题。隔离环境通过 Chromium 和 WPF 接收器直达及 UDP/TCP 路径，浏览器主动取消与自动回退通过。

### 快捷应用与辅助唤醒

- ✅ [2026-12-14] 新增独立授权目录、快捷列表顺序、编辑冲突与辅助唤醒
  - `ShortcutCatalog.cs`、`RemoteGamepadPlugin.Shortcuts.cs`、`ShortcutEditor.cs`、三端快捷面板和 `test-shortcuts.cjs`。临时宿主与双页测试通过，未调用真实应用或广播。

### 现场协助

- ✅ [2026-12-14] 增加需现场同意的委派、查看插件控制者与停止共享。真实插件联测验证取消、拒绝、同意、切后台和断开。

### 授权文件

- ✅ [2026-12-14] 新增双向委派文件任务及挂起清理
  - `FileTransferSession.cs`、`RemoteAccessPolicy.cs`、`RemoteMessages.cs`、`RemoteGamepadPlugin.cs`、`FileTransferChecks.cs`，回环测试与宿主 573 项检查通过。

### 插件会话授权

- ✅ [2026-12-14] RemoteAccessPolicy 与 RemoteGamepadPlugin 分项校验委派权限，拒绝时保留合法操作，权限变更终止受影响的会话。拆分 RemoteMessages 与剪贴板观察，异常日志不再写出正文。HostTests 469 项通过。

### 聚合会话持续授权

- ✅ [2026-12-14] OriginalGatewayService、OriginalTlsGateway、OriginalConnectionGrant、OriginalAuthorization 接入宿主持续授权与限时续验。显式要求目录时拒绝无挑战网关，监听中断不降级。独立环境验证降级释放、重连拒绝和五通道回收。

### 内嵌控制页面

- ✅ [2026-12-14] RemoteGamepad.csproj、RemoteGamepadPage 和 RemoteGamepadPlugin 从程序集内部组装并缓存单页，MediaChecks 验证仅提供根路径。宿主自测通过 448 项。

### 原协议跨 NAT 与授权中转

- ✅ [2026-12-14] OriginalTlsGateway、RemoteGamepad 与 BrowserMedia 只在已授权会话为本机工作组件申请 TURN。独立动态端口避免 TCP 监听冲突。
  - 隔离双 NAT 直达、TURN/UDP、TURN/TCP、配额拒绝和切网重连回归通过。原厂音画及真实异网待验。

### 图片双向复制与原协议隧道健壮性修复

- ✅ [2026-12-07] 新增宿主图片剪贴板双向复制能力（无损 PNG、8 MiB 上限、Binary 帧 `4`），并修复 `rtc.original.ice`、DataChannel 背压/伪 FIN 与反向 Relay 重复邀请处理。
  - 图片双向复制：新增 `src/Plugin.Host/ClipboardImageCodec.cs`（纯 C# PNG ↔ 24/32-bit `CF_DIB` 编解码，兼容 `net471`/`net10.0`），扩展 `IHostClipboardImageSession`/`HostClipboardKind`、`Win32TextClipboard`（同时写入 `CF_DIB` 与 `"PNG"` 格式及文本/图片统一变更监听）、`HostMediaHub`、`NativeMediaBackend`、`RemoteGamepadPlugin`（`clipboardImage` 能力位、`clipboard.image.get`、Binary 帧 `4` 读写与广播）及 `tests/HostTests/MediaChecks.cs` 4 项编解码测试。
  - 隧道修复：`RemoteGamepadPlugin.cs` 在 `rtc.original.ice` 分支校验非空与 `<=65536` 长度并捕获写入异常返回 `operation.error`；`OriginalTunnelPeer.cs` 背压超时/通道关闭立即调用 `Fail(...)` 且 `StopAsync` 吞除清理期异常；`OriginalProtocolBridge.cs` 仅在真正读到 TCP EOF 时发 FIN 避免伪 FIN；`OriginalReverseAgent.cs` 对 500ms 后仍活跃的旧路由直接忽略重复 `route.offer`，不打断健康会话与控制连接。
  - 全量 7 工程构建（0 错误）与 `npm test`（446 项检查）全部通过；同步 `docs/design/`、`docs/spec/` 与 `docs/self-test.md`。
  - 已打包并同步分发目录 `withplugin` 与本机 `61`：`Aasc.Streamer.Plugin.Sdk.dll`（`3750364cf867...`）、`Aasc.Streamer.Plugin.Host.dll`（`c39aee606aca...`）、`remote-gamepad.dll`（`7aa7f2283197...`）、`BrowserMedia` 版本 `6486ac19f501`（402 文件，`BrowserMedia.dll` `3e6d0b711d47...`）；本机 `61` 已重启 `VirtualDesktop.Streamer.exe`（Session 1，`38890` 三插件全部 `running: true`，`38960` HTTP `200`）。

### 原协议反向 Relay 网关

- ✅ [2026-12-06] 修复反向 Relay 快速重连时旧路由尚未收尾导致宿主断开整条控制连接的问题。
  - 修改 `tools/BrowserMedia/OriginalReverseAgent.cs`（收到合法新 `route.offer` 且旧路由任务尚未退出时，先短暂等待并按需取消旧路由任务，不再抛 `invalid_reverse_offer` 断开 Relay 控制连接）；同步 `docs/spec/original-protocol-udp-bridge.md` 与 `docs/self-test.md`。
  - `BrowserMedia` Release 构建（0 警告 0 错误）及 `npm test`（442 项检查）全部通过。
- ✅ [2026-12-06] 网关 WebSocket 升级兼容服务端证书 SAN 中的精确 DNS 名称，保留监听地址、端口、双向 TLS 和授权校验。
  - 更新 `tools/BrowserMedia/OriginalTlsGateway.cs`；`npm run build:browser-media` 和 Relay `test:udp:original-gateway` 隔离联调通过，错误 Host、端口、证书名称和指纹被拒绝。真实 Streamer 和跨 NAT 仍待验证。

### 反向安全信令

- ✅ [2026-12-06] 增加默认关闭、按本机配置托管的 Relay 反向代理，只连接既有本机原协议网关并转发 TLS 密文。
  - 新增 `OriginalReverseService.cs`、`OriginalReverseAgent.cs`；宿主 442 项检查和单命名空间 Relay/客户端五通道及授权撤销联调通过。真实原厂、跨 NAT 和公网仍待验证。

### 原协议通道开通时序

- ✅ [2026-12-06] 原协议聚合发现通道先行，TCP 通道改为客户端按需 OPEN，并在本机监听尚未就绪时限时重试；发送 READY 后才转发原厂数据。
  - 更新 `OriginalProtocolBridge.cs`、`OriginalTunnelPeer.cs`、`OriginalTlsGateway.cs`，升级试验协议为 2；假原厂在收到 hello 后才监听 TCP 的测试、真实 Relay/插件网关客户端互通及连接释放通过。原厂主机时序与跨 NAT 仍待验证，局域网原直连不变。

### 原协议连接授权

- ✅ [2026-12-06] 原协议网关可选验证 Relay 设备授权及每次连接随机挑战，未启用时保留局域网证书模式。
  - 更新 `OriginalGatewayService.cs`、`OriginalTlsGateway.cs`，新增 `OriginalConnectionGrant.cs` 和配置说明；隔离网络中的真实 Relay 签发、错误凭证、重放和五通道往返测试通过。真实 Streamer、客户端和公网仍待验证。

### 原协议 UDP 聚合宿主原语

- ✅ [2026-12-06] 增加默认关闭、由插件按本机配置托管的局域网双向 TLS 原协议信令网关；只允许登记证书和原协议协商消息。
  - 新增 `OriginalGatewayService.cs`、`OriginalTlsGateway.cs` 与 `docs/usage/original-tunnel-lan.md`，插件经显式本机令牌控制 UDP 工作进程；`npm test` 439 项通过，隔离网络网关实测通过证书、Origin、畸形握手、命令限制、五通道、突然断线与停止回收。未部署公网或验证真实原厂、Android 与跨 NAT。

- ✅ [2026-12-06] 插件增加仅本机回环、必须提供有效宿主令牌的原协议 UDP 聚合试验入口，使用独立 WebRTC 工作组件和原有媒体租约。
  - 新增 `OriginalProtocolTunnel.cs`、`OriginalTunnelSession.cs`、`OriginalTunnelPeer.cs`、`OriginalTunnelProgram.cs`，更新 `RemoteGamepadPlugin.cs`、`WebRtcBridge.cs`；隔离网络实际插件测试通过令牌/来源限制、四路 TCP、UDP 发现、FIN、租约冲突和停止释放。客户端、真实原厂和跨 NAT 尚未完成。

- ✅ [2026-12-06] 新增仅限本机固定端口的原协议桥接原语，四路 TCP 独立读取与写入，发现 UDP 保留报文边界；大块数据受限，断线和退出回收连接。
  - 新增 `plugins/RemoteGamepad/OriginalProtocolBridge.cs`、`tests/HostTests/OriginalProtocolBridgeChecks.cs` 及 design/spec/task；`npm test` 通过 439 项，覆盖 TCP 半关闭和认证边界，`npm run build:media` 成功构建 net471/net10.0。WPF/Android 客户端与 relay 授权联动尚未接入。

### 局域网 WebRTC STUN

- ✅ [2026-12-06] 修复固定媒体 UDP 端口允许奇数、实际绑定失败的问题。
  - 更新 `RemoteFeatures.cs`、`BrowserMedia/Program.cs` 和 `HostTests/MediaChecks.cs`；新配置只接受 0 或 1024–65534 的偶数，旧奇数配置仍可读取并修改；WPF 同步验证输入。

- ✅ [2026-12-06] 宿主通过现有认证 WebSocket 配置内网 STUN，保存并广播权威值，在新媒体会话传入 BrowserMedia。
  - 更新 `RemoteGamepad`、`BrowserMedia`、`HostTests/MediaChecks.cs` 及相应 design/spec/task；可配置单会话媒体 UDP 端口，旧客户端不传时保留已有值；`npm test` 通过 408 项检查，`npm run build:media` 和 BrowserMedia 构建通过。Windows 两端视频及跨 NAT 尚待实测。

### 文本复制、中文输入与原协议用户名认证

- ✅ [2026-12-06] 重编 `remote-gamepad.dll`（`224483fdd2a4...`）嵌入最新滚轮缩放网页端，同步 `withplugin` 并部署重启本机 `61` Streamer（PID `2700`，`38890` 三插件均 `running: true`、`38960` HTTP `200`）。
- ✅ [2026-12-06] 绝对指针转发新增“普通鼠标 / Windows 触屏”实时切换（复用 AASC `config.set` / `config.current`）。
  - 修改 `src/Plugin.Sdk/IHostMediaServices.cs`（新增可选 `IHostPointerModeSettings`）、`src/Plugin.Host/HostMediaHub.cs`、`src/Plugin.Host/NativeMediaBackend.cs`（同步写入 `StreamerSettings.Default.UseTouchInput` 并实时调用 `IInputInjection.UseTouchInput(bool)`，支持插件模式与原协议直连活跃模式）、`plugins/RemoteGamepad/RemoteFeatures.cs`（`RemoteOptions.absolutePointerMode`，仅允许 `"mouse"`/`"touch"`，默认 `"mouse"`）与 `plugins/RemoteGamepad/RemoteGamepadPlugin.cs`（`config.set` `scope: "input.pointerMode"` 落盘、应用宿主并广播权威 `config.current`）；同步 `docs/design/`、`docs/spec/`、`docs/task/` 与 `docs/self-test.md`。
  - `npm run build`（`0` 错误）与 `npm test`（`HostTests`）全部通过；同步 `withplugin` 并部署本机 `61`（`Host` `56d5710f3cb7`、`Sdk` `4171a726b89a`、`remote-gamepad.dll` `66f1fa166210`），以交互式管理员重启 `VirtualDesktop.Streamer.exe`（PID `14952`），`38890` 三插件均 `running: true`、`38960` HTTP `200`。
- ✅ [2026-12-05] 修复服务端方向键与扩展导航键缺少 `0xE000` 扩展扫描码前缀的问题，重新打包并同步 `withplugin` 与本机 `61`。
  - 修改 `src/Plugin.Host/NativeMediaBackend.cs`（`ToExtendedScanCode` 为方向键及 `PgUp/PgDn/End/Home/Ins/Del/Win/Apps/RCtrl/RAlt` 补齐 `0xE000` 前缀，避免 NumLock 开启时被误判为小键盘数字键）；同步 `docs/spec/` 与 `docs/self-test.md`。
  - `npm run build`（0 错误）与 `npm test`（`HostTests` 400 项）全部通过；同步 `withplugin` 并部署本机 `61`（`Host` `e74d764d12a8`、`Sdk` `85354395b259`、`remote-gamepad.dll` `708e00b8a5bd`），以交互式管理员重启 `VirtualDesktop.Streamer.exe`（PID `16704`），`38890` 三插件均 `running: true`、`38960` HTTP `200`。
- ✅ [2026-12-05] 修复宿主 `TextInput` 在管理员前台窗口触发 UIPI 拦截（`Win32Exception`）导致中文无法上屏并断开 WebSocket 会话的问题，同步分发目录并部署本机 `61`。
  - 修改 `src/Plugin.Host/Win32TextClipboard.cs`（异常附带 `NativeErrorCode` 与 `sent/batch.Length`）、`src/Plugin.Host/NativeMediaBackend.cs`（`SendUnicodeText` 遇 `Win32Exception` 自动回退临时剪贴板 + `SYSTEM` 级 `Ctrl+V` 并恢复原剪贴板）与 `plugins/RemoteGamepad/RemoteGamepadPlugin.cs`（`input.send` 捕获 `Win32Exception`/`TimeoutException` 返回 `operation.error` 不断连）；同步 `docs/design/`、`docs/spec/`、`docs/self-test.md`。
  - `npm run build`（0 错误）、`npm test`（`HostTests` 400 项）通过；已同步 `withplugin`（`Host` `771317a2d165`、`Sdk` `bc5b71eaa3c9`、`remote-gamepad.dll` `039a128cdc0f`）并部署本机 `61`，以管理员权限重启 `VirtualDesktop.Streamer.exe`，`38890` 三个插件均 `running: true`、`38960` 返回 HTTP 200。
- ✅ [2026-12-05] 重新构建并打包最新服务端产物（内嵌含 `#imeSink` 与快捷键长按的最新版网页端），同步至分发目录 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin` 并部署到本机 `192.168.1.61`。
  - 产出并核对 SHA-256：`VirtualDesktop.Streamer.exe`（`d00043669e6c`）、`Aasc.Streamer.Plugin.Host.dll`（`1ae5f4fc772b`）、`Aasc.Streamer.Plugin.Sdk.dll`（`0424bc8bebaa`）、`remote-gamepad.dll`（`030bd6b64cc9`）；同步 `patch-manifest.json` 并清理临时 `artifacts/patched-media`。
  - 已部署本机 `61` 并以非管理员标准用户重启 `VirtualDesktop.Streamer.exe`（PID `20308`），`http://127.0.0.1:38890/plugins` 确认三个插件均 `running: true`，`http://127.0.0.1:38960/` 返回 HTTP 200 且确认包含 `#imeSink`。
- ✅ [2026-12-05] 补强键盘长按 `Pressed(2)` 连发脉冲与 `input.send` 会话容错。
  - 修改 `src/Plugin.Host/NativeMediaBackend.cs`（`KeyDown` 为目标扫描码写入 `3` 并在写入/发布后复位为 `1`）、`src/Plugin.Host/NativeInputMerge.cs`（同键已存在槽位按位合并 `Pressed` 标志）、`plugins/RemoteGamepad/RemoteGamepadPlugin.cs`（`input.send` 遇租约忙或参数异常回传 `operation.error` 而不断开控制/辅助 WebSocket 通道）及 `tests/HostTests/NativeInputMergeChecks.cs`；同步 `docs/design/`、`docs/spec/`、`docs/task/` 与 `docs/self-test.md`。
  - `npm run build`（0 错误）与 `npm test`（`HostTests` 400 项）通过；真实 Windows 交互桌面端到端长按与 IME 上屏待部署后验收。
- ✅ [2026-12-05] 为 `61`（`STEAMDECK\as`）补充 `http://+:38890/` 与 `http://+:38960/` HTTP.sys URL ACL，解决非管理员标准用户启动 `VirtualDesktop.Streamer.exe` 时管理与媒体端口绑定被拒问题；以受限用户重启 `VirtualDesktop.Streamer.exe`（PID `15640`）验证 `38890`/`38960` 正常监听且 `ws://192.168.1.61:38960/session` 使用 `dwgx` 认证成功（同步移除 `todo.md` 中旧的 `61` URL ACL 待办）。
- ✅ [2026-12-05] 复制最新 Host/SDK/RemoteGamepad、`patch-manifest.json` 到分发目录 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin` 并部署到本机 `192.168.1.61`。
  - 通过 `npm run patch:media` 生成匹配副本（`VirtualDesktop.Streamer.exe` `d00043669e6c` 不变，`Host` `f0a87995fe32`、`Sdk` `4a9d01fec3fd`、`remote-gamepad.dll` `46449b00264d`）；`install-binaries-windows.ps1` 部署到 `61`（备份在 `D:\AASC-Data\Tools\StreamerBackups\binaries-20261205-093404-2dc5bb5e`），`38890` 校验三个插件运行正常。
  - 在 `61` 实机启动 `VirtualDesktop.Streamer.exe` 验证：`http://127.0.0.1:38960/` 返回 200，`ws://192.168.1.61:38960/session` 拒绝未知账号并接受原协议 `dwgx` 用户名认证，`session.ready` 返回 `clipboard=true`/`textInput=true`，`CF_UNICODETEXT` 剪贴板写入/回读与原值恢复通过（测试用临时进程随后停止）；`Win32 SendInput` 中文窗口注入仍待交互界面实测。
- ✅ [2026-12-05] 为插件媒体/控制端口（38960）增加 Streamer 原协议用户名认证、宿主 Unicode 中文输入注入（`TextInput`）及文本剪贴板双向读写/按需订阅推送。
  - 新增 `src/Plugin.Host/Win32TextClipboard.cs`；修改 `src/Plugin.Sdk/IHostMediaServices.cs`、`src/Plugin.Host/HostMediaHub.cs`、`src/Plugin.Host/NativeMediaBackend.cs`、`plugins/RemoteGamepad/RemoteGamepadPlugin.cs` 及 `tests/HostTests/MediaChecks.cs`；`clipboard.set` 同步向其他已订阅端广播而不向发送方回声，Win32 写入序列号在 `CloseClipboard()` 后更新；同步 `docs/design/`、`docs/spec/`、`docs/task/`、`docs/self-test.md`、`docs/usage/unified-client.md` 与 `docs/todo.md`。
  - `npm run build`（`net471` + `net10.0`，0 错误）与 `npm test`（`HostTests` 399 项）通过；真实 Windows `SendInput`、`CF_UNICODETEXT` 与原协议用户名实连待实机部署后验收。

### 网页可变帧率兼容

- ✅ [2026-12-04] BrowserMedia两种视频来源、标准/低带宽档统一按有效采样时间差推进RTP并保留余数。
  - `BrowserPeer.cs`、`VideoClock.cs`及BrowserMediaSmoke，35项通过；配套Client.Core移除原协议fMP4固定输入帧率。真实100帧H264变速/两秒空档、61原协议及Compute五组网页短测通过，fMP4仍有呈现丢弃，现场音频未验收。
  - 配套包 `b4ee4f5961f5` 402文件/172264196字节与APK4同步withplugin/61、核对摘要；WPF保持66104fde99ef，Host/采集补丁未变。61无新增备份，101未唤醒；同步设计、伪代码、自测、使用说明及待办，详细任务位于客户端2026-12-04任务文档。

### 原协议采集帧序号控制

- ✅ [2026-12-03] 改用采集更新信号和共享帧序号，在编码前跳过重复输入，不比较像素。
  - 新增 `src/FrameSignals/*`、`NativeFrameGate.cs`、`CaptureHooks.cs`、`FrameSequenceChecks.cs`；修改 `EncoderHooks.cs`、`NativeEncoderBridge.cs`、`NativeMediaBackend.cs`、构建及二进制安装流程。原厂与Compute保留关键帧、振动、失败重试和保活，旧信号不可用时恢复原提交；仅允许原件及已审计采集补丁输入摘要。
  - Host 383项、客户端原生视频30项通过；真实元数据、方法体及资源审计和重复构建一致性通过。61原厂30FPS约27秒跳过809/1622次提交，发送813帧、客户端呈现804帧且无丢弃；Compute接收约30FPS，低变化桌面跳过1244/1378次。音频及实际设置点击通过；详见 `docs/self-test.md`。
  - Release已部署61并同步 `withplugin/capture`、宿主、安装器及WPF `66104fde99ef`，61未创建备份。101保持睡眠；主桌面H.264短测不替代其他后端、外部客户端及长时回归。

### 三端客户端媒体接入修复

- ✅ [2026-12-02] Compute WebSocket/fMP4 也应用宿主保存的 browserBandwidth，WPF/APK 与 WebRTC 使用同一预算；RemoteGamepadPlugin.cs 与 HostTests/DirectVideoChecks.cs 增加传递及回归校验。
- ✅ [2026-12-02] Fmp4Muxer.cs 从真实 SPS 生成 avc1 MIME，DirectVideoBridge.cs 在初始化段前发送 video.format，解决网页等待格式并最终队列溢出；浏览器起播先缓存约250ms，低于80ms时暂停补充缓存，过期 SourceBuffer 回调不干扰新会话。
- ✅ [2026-12-02] native-session.cpp 将 DXGI_ERROR_MODE_CHANGE_IN_PROGRESS 纳入原有100ms/最多30次恢复；WPF 720p→540p 重开通过，物理热插拔仍为独立补测边界。
  - Host 315 项、生产 net471、原生 DLL/探针构建通过；GPU 包 1.0.0-1e86158c65f3 在101/61运行，分发包与35项原生工具摘要核对。客户端完整实现、实机结果与 Android 只构建限制见 virtual-desktop-client/docs/task/2026-12-02_三端Compute视频与编码设置.md。

### 直接Compute多档GPU缩放

- ✅ [2026-12-02] 实现source/1080p/900p/720p/540p/360p/custom，默认720p；DXGI源尺寸与编码尺寸分离，GPU整数双线性缩放合并YUV420转换，两种传输共用，原桌面模式不变。
  - 修改IHostDesktopVideoServices.cs、DesktopEncoder.cs、RemoteFeatures.cs、RemoteGamepadPlugin.cs、DirectVideoBridge.cs、native-session.cpp、gpu-core.h、color-convert.hlsl；新增desktop-scale.h及scale-check.cpp；扩展构建、自测脚本及package.json。config.set(video.resolution)规范化保存、广播和重连补发，下一视频会话生效；custom保持指定边界方向，原尺寸接口兼容。
  - 313项Host、30项BrowserMedia、4372项CPU参考及生命周期检查通过；101的48组GPU像素/packet对照与双传输七档解码通过。720p WS 60.000秒2474帧NVDEC/软件一致；RTC 60.036秒1466帧、10次启停及显示模式恢复通过。修复切换时DuplicateOutput短暂拒绝的有界重试。
  - 固定桌面QP26、同帧数：900p/720p/540p/360p编码字节较1080p分别减少29.1%/49.3%/64.6%/79.0%。复杂720p低带宽实测仍约5.75Mbps，未宣称300KB/s达标。
  - 分发withplugin及101/61更新GPU包1.0.0-ef976a6604c1、SDK/Host/RemoteGamepad、原生工具与changlog.txt；61只做1152×720基本连接，RTC18帧。报告artifacts/scale-verification-20261202；详情见task/2026-12-02_直接Compute编码分辨率缩放.md。

### 直接Compute编码分辨率缩放准备

- ✅ [2026-12-02] 按新增需求将缩放方案扩展为原尺寸、1080p/900p/720p/540p/360p及自定义最大宽高，默认720p。
  - 同步design/spec/direct-compute-streaming.md、task与todo；补充等比适配、预设横竖屏、自定义边界校验和多档自测。仅更新方案，尚未实现或测出码率收益。

- ✅ [2026-12-02] 核对采集/共享纹理/编码尺寸耦合，形成720p GPU缩放具体文件方案和伪代码。
  - 更新design/spec/direct-compute-streaming.md、todo.md和task/2026-12-02_直接Compute编码分辨率缩放.md；明确配置流程、兼容边界和101验收方法。当前仅完成方案，尚未修改程序、构建、实测或分发缩放功能。

### RTX2080Ti编码并行优化

- ✅ [2026-12-02] 组共享64-lane协作预测/变换/重建，宏块并行CAVLC精确位片段，连续slice拼接/转义及并行word合并；CPU参考与输出码流保持不变。
  - 修改intra.hlsl、新增intra-parallel.h、packet.hlsl、gpu-packet.h、main.cpp及缓存/构建/打包脚本；仅101三轮同机对照：720p渐变35.1742→6.3282ms（5.56×）、噪声85.5893→25.5834ms（3.35×）、800p渐变46.3735→7.8304ms（5.92×），均为三轮完整编码p50中位数。
  - 4354项CPU、52文件/软件解码、9内存对照、1026×4088边界、两种容量负例、三组NVDEC逐像素与6项插件生命周期通过；A/B共1890次编码，码流逐字节一致，无媒体写盘。
- ✅ [2026-12-02] 更新分发编码工具/原生DLL/9个CSO、A/B脚本、`gpu-encoder-1.0.0-1857a19c1a60.zip`和根`changlog.txt`；文件大小/SHA256及包内清单通过。修复groupOffsets大写入口CSO漏打包。
  - 未测试61或切换在线原厂会话；真实DXGI首帧和Compute解码吞吐仍为独立待办。见[完整验收](task/2026-12-02_RTX2080Ti编码并行优化.md)。

### RTX2080Ti编码并行优化准备

- ✅ [2026-12-02] 按go推进源码分析，冻结当前兼容编码工具/缓存及SHA256，形成线程组协作预测与宏块并行CAVLC的具体文件方案和L4伪代码。
  - 新增RTX2080Ti编码并行优化任务，更新design/spec/todo；仅101同机A/B，保留码流逐字节与NVDEC逐像素验收。尚未修改程序或运行新性能测试，按项目规则等待具体代码方案确认。

### Compute测试设备约束

- ✅ [2026-12-02] 按用户要求将后续编解码测试限定192.168.1.101/RTX2080Ti，改为固定输入与计时范围的同机优化前后对照；更新design/spec/todo，取消此前安排的61对照复测。本轮未改代码或运行新基准。

### Compute跨版本性能解释

- ✅ [2026-12-02] 核对61旧版与101修复版的720p报告及着色器：计时类别/参数一致，但主要预测和熵编码从3600个独立宏块任务变为15个slice线程、每线程串行240宏块；性能差不能直接归为显卡差异。
  - 更新design/spec与同版本对照待办；101预测/熵编码诊断约26.09/6.64ms，无媒体写盘。本轮未改代码或分发产物。


### DX12 Compute 编解码互通修复

- ✅ [2026-12-02] 修复101 GPU封装挂起与NVDEC兼容性；多宏块压缩slice和跨宏块上下文保留GPU CAVLC/NAL封装。
  - 修改Dx12ComputeProbe预测、CAVLC、packet.hlsl、gpu-packet.h及原生共用编码核；52组文件、9组内存、边界/容量负例通过，三段自研码流经NVDEC逐像素验证。
- ✅ [2026-12-02] 支持真实NVENC Main/CABAC及Baseline/CAVLC全IDR的Compute解码；参数解析、I4/I16预测、逆变换、去块在相应CPU头部/GPU像素阶段完成。
  - 新增有界GPU熵状态、DXC构建与算术保护；90组CPU/FFmpeg参考、90组GPU回归及四段NVENC最终复测通过，插件6项通过。计时循环不写媒体文件；Compute解码仍约2–4秒/帧，性能未达实时。
- ✅ [2026-12-02] 同步两套分发工具、DXC/许可证、8+3个源码指纹CSO、`gpu-encoder-1.0.0-7d24b81380b3.zip`和根`changlog.txt`，复制后核对SHA256/大小。
  - 101真实DXGI首帧超时未通过，独立留在todo；本次没有切换在线原厂会话。完整结果见[联合修复任务](task/2026-12-02_Compute解码NVENC兼容修复.md)。

### NVENC Compute兼容修复方案

- ✅ [2026-12-02] 按“修复”请求核对四段NVENC真实输入语法，形成可审阅改动方案；实现尚未修改。
  - Main三段使用CABAC，Baseline一段使用CAVLC；全部单slice IDR、包含SEI、开启去块，头追踪成功。未从头追踪推断实际宏块模式。
  - 规划语义参数解析、完整slice处理、GPU熵解码/预测/去块及同码流验收，列明源文件、测试与分发步骤；更新design/spec/task/todo/self-test，按AGENTS.md等待代码方案确认。

### Compute解码NVENC码流兼容性验证

- ✅ [2026-12-02] 按用户要求在101实测三段NVENC Main码流及一段新增Baseline/CAVLC/全I码流。
  - 四段Compute均退出1，错误`SPS outside current encoder subset`；新增Baseline参考严格软件解码6帧通过（8294400字节）。错误在CPU参数集检查阶段，尚未创建GPU解码器，不产生可比较的GPU解码耗时。
  - 确认当前固定SPS/PPS和独立宏块slice契约，不能靠调整profile或删除参数集检查直接兼容。更新design/spec/self-test/task/todo；未改代码、生产程序或分发，原始报告保存在artifacts/codec-101。

### 101唤醒与NVIDIA编解码实测

- ✅ [2026-12-02] WOL唤醒101并完成可运行路径的CPU/Compute/NVENC编码及Compute/NVDEC解码测试。
  - 确认MAC `30:9C:23:6D:0D:BE`、Ryzen 5 5500、RTX 2080 Ti/591.86；工具传输SHA一致。复用现有EXE和原厂FFmpeg，未修改生产代码或分发资源。
  - 720p渐变/噪声CPU完整编码p50为18.99/44.96ms，混合GPU计算+CPU封装10.49/32.91ms；NVENC批量吞吐1102/216fps。三种尺寸/图案的NVENC/NVDEC合计27轮16200帧通过，NVDEC三段18帧与软件像素哈希完全一致。
  - Compute解码45组/9450轮及45次截断拒绝通过；720p渐变/噪声GPU驻留p50为2.32/12.15ms。NVDEC使用NVENC码流，两者不是同码流对比；进程摊销耗时不作为单帧延迟，未测能耗。
  - 纯GPU封装在共享纹理和buffer输入均DEVICE_HUNG；自研每宏块切片码流在CUVID及原生CUDA解码失败，已记录待修复，不宣称全部路径通过。同步design/spec/task/todo/self-test，原始报告在artifacts/codec-101。

### 101编码解码测试准备

- ✅ [2026-12-02] 记录101对照范围并完成首次连接预检；实机性能测试尚未完成。
  - 更新design/spec/dx12-compute-encoder.md和todo.md，明确Compute/CPU/NVENC编码、Compute/NVDEC解码及计时/硬件证据要求。
  - SSH返回No route to host，邻居解析FAILED，ping两次无响应，38890连接失败；未获得101硬件信息或基准结果，未修改程序或分发资源。

### 原厂桌面计算编码与DX12子集解码

- ✅ [2026-12-02] 接入真实DXGI及Virtual Desktop原厂桌面编码会话，并实现DX12 Compute H264子集解码。
  - 新增SDK提供接口、Host注册/版本固定适配、GpuEncoder插件、EncoderHooks补丁和原生共享纹理会话；保留同适配器共享mutex/fence、原厂元数据/发送及停用/异常回退。新增源码打包/安装/验收npm入口。
  - NativeEncoderProbe持久GPU缓存与旋转映射，显示失效清缓存并有限重建；61初测100帧及方向/分辨率各1000帧通过，两组均重建2次。正常路径不回读像素或写码流。
  - 原厂实际接收60帧逐像素核验；停用后原厂120帧通过；运行中撤销后71帧连续严格解码。共享纹理契约、编码撤销生命周期和宿主249项回归通过；CPU编码4354检查通过。
  - Dx12DecodeProbe覆盖GPU CAVLC、反量化、逆变换及重建，GPU输出NV12 buffer；45组自动生成输入的CPU/FFmpeg/GPU对照通过，9450轮GPU和45次GPU截断拒绝。修复高QP下HLSL非短路求值的试探读位错误。
  - 最终GPU驻留解码p50：720p渐变9.4213ms、720p噪声41.4088ms、800p渐变11.8137ms；包含解析与同步。61专用解码接口不可用，硬件速度/功耗对照仍无结果；不宣称通用H264或完整头显验收。
  - 配套运行文件、可选版本包、采集/解码工具同步分发，更新`changlog.txt`；独立子项目，不影响Offline发布状态。详情见design/spec/self-test/usage和任务文档。


### 原厂编码接入与DX12解码对照方案

- ✅ [2026-12-01] 完成范围澄清与接入方案记录，尚未修改实现或执行解码基准。
  - 用户明确要求原厂会话实际使用插件编码器；已定位原厂DesktopStreamer共享D3D11纹理输入及编码提交链，原始IL补丁契约仍需核验。
  - 更新`design/spec/dx12-compute-encoder.md`、`todo.md`，新增对应task；规划真实采集/插件接口/原厂发送验收及当前H.264子集Compute解码与专用硬件对照。未修改生产插件或分发资源，不将计划记入分发`changlog.txt`。

### DX12 GPU熵编码与码流合并

- ✅ [2026-12-01] 将CAVLC、切片头、NAL转义及按序合并移至DX12计算着色器，新增仅有效压缩码流回读的无写盘路径。
  - `packet.hlsl`、`gpu-packet.h`、`main.cpp`：4096字节/宏块有界暂存，256宏块组内前缀扫描、组基址及32位无重叠合并；溢出明确失败。新增entropy=cpu|gpu及verification=full|packet，保留旧默认；schema 5区分GPU封装/复制及两次提交，CPU未封装时指标为null。
  - `shader-bytecode.h`、构建脚本、`test-dx12-packet-windows.ps1`：显式8入口CSO构建，源码指纹避免旧缓存，正常编码只读或内存编译；新增独立自测入口，CPU/HLSL码表单一来源并保留CC0许可。
  - 4,354项CPU检查通过；61的新52组文件+9组内存+1组像素上限边界共6,510轮，52段312帧严格解码；9组内存900个正式CPU对照帧一致，空目录无媒体文件，容量故障明确拒绝。本机FFmpeg再次严格解码52段且拒绝截断数据。旧45组GPU+4组内存共5,145轮、15组负例及24段解码全部通过，代表性码流新旧SHA-256一致。
  - 无写盘GPU完整路径p50/p95：720p渐变11.28/13.95ms、720p噪声20.14/24.00ms、800p渐变12.28/15.32ms；旧GPU计算+CPU封装本轮26.91/30.06、65.89/73.54、29.02/32.95ms。完整CPU参考在cpu-full组57.11/58.30、91.04/98.34、63.14/64.87ms；其他负载下CPU结果及完整测量边界见design，不由分位数承诺帧率。细分GPU timestamp异常低样本保留为诊断数据，原因待定位。
  - 分发`AASC/Tools/Dx12ComputeProbe/`包含测试过的EXE、6份着色器源/共享头、8个CSO、2个自测脚本、许可及SHA-256清单；更新分发`changlog.txt`和README。EXE SHA-256：`00a5a18c617928f294513888ffc6672842a8204edd233191d8ff5611a0369ffa`。仍为合成输入的全帧内研究工具，真实DXGI、网络串流和P帧后续处理。

### DX12内存编码与CPU耗时对照

- ✅ [2026-12-01] 将编码packet与可选文件sink分离，新增无写盘100帧基准和同算法完整单线程CPU对照。
  - `packet-output.h`、`main.cpp`、参数/测试/构建脚本：默认intra无路径进入memory，保留文件调试；schema 4拆分GPU回读、CPU等待/Map复制、CAVLC、write+flush，网络未连接返回null。CPU逐帧重新转换/预测量化重建/封装并比较packet。
  - 4,347项检查；61的45组原有GPU+4组内存/CPU共5,145轮通过，15组负例、24段严格解码通过；内存没有媒体文件，400个正式CPU对照帧与GPU一致，前6帧hash与文件匹配，24段码流与前版SHA-256一致。
  - QP26完整CPU编码p50：720p渐变56.49ms、噪声89.15ms、800p渐变62.67ms；对应GPU计算+CPU封装路径27.15/63.46/29.94ms。文件write+flush单列约1.88..2.26ms，CAVLC仍为主要CPU瓶颈；CPU结果为本原型单线程标量实现。
  - 已更新design/spec/task/todo/self-test/usage及分发工具、README、`changlog.txt`。EXE SHA-256 `bbf0a020c1b74901f642c5360ae2ea63e8819edf0c3e00a24e437d5d46b27047`。未修改生产插件或Offline状态；二进制、视频和原始报告不提交Git。

### DX12帧内压缩

- ✅ [2026-12-01] 实现DX12预测/变换/量化/重建与CPU CAVLC全帧内H.264压缩，保留I_PCM对照。
  - 新增 `intra-core.h`、`intra.hlsl`、`intra-reference.h`、`cavlc.h`、CC0码表及许可证、`intra-fixtures.cpp`；扩展main、位流器、参数、npm构建/Windows/独立解码自测。每宏块独立slice、QP 0..51、无去块；颜色GPU输出直接进入压缩内核，回读系数后CPU封装。
  - 4,337项CPU检查、45组压缩夹具/270帧通过；61的45组GPU用例共4,725轮逐项一致、10组错误用例、24段Windows/Linux严格解码通过（19段压缩、5段I_PCM）。CAVLC栈数组和字节填充优化前后24段SHA-256一致。
  - 720p渐变QP26六帧633707字节，对照I_PCM 8337686字节，PSNR 45.45dB；GPU内核p50约4.46ms，CPU封装含写盘从94.23ms降至17.77ms。720p噪声CPU仍约71.97ms，尚不满足稳定实时串流要求。
  - 已同步design/spec/task/todo/self-test/usage、分发工具与 `changlog.txt`。EXE SHA-256 `8618f901e5e2362ef7308a7a078f2cc7bf2d3c5bc2edbb3047803045db250ce3`，manifest 7项文件核对一致；真实DXGI/P帧/码率控制/生产接入保留后续任务。未修改生产插件、驱动或Offline状态，二进制及测试视频不提交Git。

### DX12共享纹理与H.264码流基线

- ✅ [2026-12-01] 打通D3D11→D3D12共享BGRA纹理与双向fence，新增交替帧验证及自写H.264 I_PCM封装；尚未实现压缩。
  - `shared-texture.h`、`h264-ipcm.h`、`main.cpp`、颜色HLSL、CPU/Windows/码流测试与npm入口：同LUID真实设备、共享句柄生命周期、旧帧检查、SPS/PPS/IDR/裁剪/VUI/防竞争字节；CPU组码流耗时独立统计，变换内核未参与I_PCM。
  - 4,225项CPU检查；61的26组GPU用例共2,730轮逐项匹配、8组错误用例通过；5段6帧码流在61和本机严格解码均与CPU像素一致，截断码流被拒绝。共享720p/800p上传同步回读p50约6.29/6.49ms，不代表完整编码延迟。
  - 已更新design/spec/task/self-test/usage/todo，并同步 `withplugin/AASC/Tools/Dx12ComputeProbe/` 与 `changlog.txt`；EXE SHA-256 `07399e4863577331157d7edd0ac2e320219dc101e93fd9ea34a4d1148f430f6e`。真实DXGI接入和预测/量化/CAVLC压缩保留待办，原始报告/视频/二进制不入Git；Offline产物状态不变。

### DX12 Compute 计算原型

- ✅ [2026-12-01] 实现并验证无AMF的DX12颜色转换与4×4整数变换原型，尚未生成H.264码流。
  - 新增 `tools/Dx12ComputeProbe/` CPU参考、矩阵/已知答案自测、两个HLSL内核及D3D12资源/同步/回读工具；新增构建、Windows测试脚本与三个npm入口。真实适配器身份、逐项误差、GPU timestamp、墙钟样本及失败HRESULT均记录。
  - `build:dx12-compute` 通过4,211项CPU检查；61通过13组GPU用例（1,365轮逐项一致）和5组错误输入用例，最小导出文件通过已知答案验证。720p/800p完整上传提交回读p50分别6.4015/6.4124ms；各内核p50/p95详见对应design/spec/self-test；不作为实时编码性能承诺。
  - 独立验证包已同步 `withplugin/AASC/Tools/Dx12ComputeProbe/`，并追加分发 `changlog.txt`；EXE SHA-256 `97a4ced3e54fbae607e9a099c1a147187b173252da6a28ae4c0acebaa2bdbe84`。源代码与文档入Git，二进制和原始报告不入Git；独立工具不影响Offline APK产物状态。

### DX12 Compute 编码研究

- ✅ [2026-12-01] 整理下一阶段计算原型方案及验收条件，新增 `design/dx12-compute-encoder.md`、`spec/dx12-compute-encoder.md` 和对应 task，更新索引与 todo。
  - 明确独立原型文件、npm 构建/测试入口、CPU/GPU 逐项验证及 61 性能记录边界；本轮只核对已有探测材料并准备方案，尚未修改产品代码或执行新的 GPU 测试，分发 changlog.txt 不记录未交付功能。

### 分发包更新记录

- ✅ [2026-12-01] 在 `withplugin/changlog.txt` 添加面向分发用户的更新记录，按用户指定保留文件名。
  - 记录 DXGI 会话缓存、鼠标事件、显示模式重建、安装脚本变化及实机验证边界；使用 UTF-8 BOM 与 CRLF，核对分发插件 SHA-256 与已验证版本一致。本次仅新增分发说明，未修改程序或配置。

### RemoteGamepad 抓屏

- ✅ [2026-12-01] 修复 DXGI 静态桌面截图：插件持续持有复制会话、复用 staging 并缓存最近有效像素；显示模式变化/会话失效先清空缓存后重建，停用串行释放。
  - `DirectScreenCapture.cs`、`DesktopFrameCache.cs`、`DxgiCaptureSession.cs`、`RemoteGamepadPlugin.cs`：有缓存零等待；仅鼠标事件沿用已有桌面，冷启动有限等待首个桌面更新，避免61新会话返回的全黑占位纹理；auto保留GDI真实来源，显式dxgi不回退。
  - `DesktopCaptureChecks.cs`、`MediaChecks.cs`、`scripts/test-dxgi-cache-windows.ps1` 与 `test:dxgi:windows`：249项工作区检查和双框架构建通过；61静态10次、鼠标8次、方向/分辨率切换恢复通过，DXGI/GDI对照逐像素一致；本地静态JPEG约8.6–13.2ms，多实体主屏切换待补测。
  - 已部署61并同步 `withplugin/AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll`，SHA-256 `502c16ed85d7ef39f4d7cafbd95f1441fc4fb37ddabf08122f03d35bad2f4c24`。临时测试插件已停用删除，原显示模式/前台窗口/鼠标已恢复；报告在 `artifacts/dxgi-cache-61/`。独立Windows插件不影响Offline APK产物状态。

- ✅ [2026-12-01] 复测 61 的 DXGI 截图：静态桌面连续超时，触发桌面刷新后抓取成功，1280×800 且方向与 GDI 一致；静态画面可靠性仍待改进。

- ✅ [2026-12-01] 将修复版 remote-gamepad.dll 通过管理接口部署到 192.168.1.61，插件重新启用并正常运行。
  - 上传 SHA-256 `abe5a59526a25c01bc06e00755929af25aefeef624b1ed178196fa30a1a47bb0`；GDI 实机抓屏为 1280×800，DXGI 多次报告未获取到新桌面帧，方向对照尚未完成。

- ✅ [2026-12-01] 修复 DXGI 旋转屏幕时截图方向和尺寸错误。
  - `DirectScreenCapture.cs` 根据复制会话方向转换 BGRA；`MediaChecks.cs` 覆盖四种旋转及异常；`npm test` 218 项通过，`npm run build:media` 通过。net471 DLL 已同步到 `withplugin/AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll` 并核对 SHA-256；61 安装与实机对照待验证。

### 61 AMF 硬件编码诊断

- ✅ [2026-12-01] 完成自研编码 DX12/Vulkan 选型比较：当前 Windows 与 D3D11/DXGI 抓屏场景建议优先 DX12 Compute，跨平台编码端再考虑 Vulkan；选型不代表已证明性能或稳定性优势。
  - 更新 `docs/design/lan-management.md`、`docs/spec/lan-management.md`、`docs/todo.md`，记录共享资源接入、HLSL 可移植边界及 CPU 参考计算验收建议；未新增产品代码或执行远端变更。

- ✅ [2026-12-01] 完成 61 D3D12 Video Encode、Vulkan Video 与 Vulkan Compute 编码探测，使用临时原生程序及 SHA-256 已核对的 FFmpeg 8.1/master 便携包。
  - D3D12 普通设备成功但视频接口 E_NOINTERFACE、编码队列 E_INVALIDARG；Vulkan H.264 缺少 video_encode_queue；FFv1 shader 初始化失败；ProRes 两版本虽输出文件但严格解码失败，CPU 对照解码通过。Vulkan scale shader 成功缩放回读 3 帧。
  - 日志与临时工具保存在本地 `/tmp/aasc-gpu-probe-20261201/`，结果同步 `docs/design/lan-management.md`、`docs/spec/lan-management.md`、`docs/todo.md`。未替换现有程序、安装驱动或重启，未宣称现成 GPU 编码可用。

- ✅ [2026-12-01] 核对 DX12 Compute Shader 自研编码可行性，区分通用 GPU 计算编码与 D3D12 Video Encode 专用硬件入口；将未实现的 H.264 原型路径、能力探测与性能验收边界记录到 design/spec/todo，未新增代码或修改目标机。

- ✅ [2026-12-01] 找到 Ally2Deck-v3 + ASUS 32.0.21025.27003 社区候选，读取适配/安装源码并核对 61 完整硬件 ID；前代项目作者明确报告该版本 OBS 硬件编码成功、新版 32.0.21043.3002 失败。
  - 同步 design/spec/todo，记录官方包入口、证据边界、根证书导入/强制绑定与重启影响，以及唤醒黑屏和音频问题报告。未取得验证指定旧版驱动二进制，未执行第三方脚本或改动目标机。

- ✅ [2026-12-01] 经 SSH 确认 61 为 Valve Jupiter / LCD、BIOS F7A0116，读取当前驱动 INF；检查 Valve LCD 官方包完整 ZIP 中央目录和显示 INF，确认新版 31.0.21020.1014 匹配目标显卡但没有 amfrt 运行库条目。
  - 使用 HTTP Range 读取 713232954 字节官方 ZIP 的尾部 1 MiB，解析 304 条目并成功解压校验 u0394729.inf；更新 design/spec/todo 的后续路径。未安装驱动、替换 DLL 或重启，不将官方更新当作 AMF 可用的证明。

- ✅ [2026-12-01] 核对 AMD AMF 与 Valve Windows 驱动官方说明，补充运行库与驱动匹配、型号确认及实际编码验收流程到对应 design/spec/todo；现有 FFmpeg 无需先重新编译，未安装驱动或承诺复制 DLL 即可启用。

- ✅ [2026-12-01] 经 SSH 检查 192.168.1.61 的 AMD Custom GPU 0405（驱动 31.0.14033.2008，设备状态 OK），使用 Virtual Desktop Streamer 自带 FFmpeg 实测 AMF。
  - h264_amf、hevc_amf、av1_amf 均已编入 FFmpeg，但实际全部报 `DLL amfrt64.dll failed to open`、输出 0 帧；系统、驱动仓库及 Streamer 检查未找到 AMF 运行库，当前环境 AMF 不可用，硬件能力上限未验证。
  - 更新 `docs/design/lan-management.md`、`docs/spec/lan-management.md`、`docs/todo.md`；未修改产品代码、驱动或远端配置，未记录登录凭据。

### 统一入口与二进制及 Data 分离安装脚本

- ✅ [2026-12-01] 新增统一入口 `install-windows.ps1`、替换 SDK/DLL `install-binaries-windows.ps1` 与安装 Data `install-data-windows.ps1`，并同步放置于 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/` 根目录。
  - `install-data-windows.ps1`：支持 `-AascDataRoot`（默认 `D:\AASC-Data`），复制 `AASC\VDClient`、`VirtualDesktopStreamer`（不含 `logs`）与 `Tools`（跳过 `StreamerBackups`），默认保留已有 `host.json`/`admin-token.txt`（`-OverwriteConfig` 可覆盖），自动按 `-AascDataRoot` 与 `-InstallDirectory` 重写 `remote-gamepad.json` 路径，持久化用户级 `VD_PLUGIN_HOME` 并配置 `icacls` 与 `LocalSubnet` TCP/UDP 防火墙规则。
  - `install-binaries-windows.ps1`：仅停服备份并替换 `Host.dll`、`Sdk.dll`、`plugin-dashboard.dll`、`remote-gamepad.dll`（加 `-IncludeExe` 时校验 `patch-manifest.json` 替换 `VirtualDesktop.Streamer.exe`），不改动配置与 Data；备份统一落在分发目录 `$PSScriptRoot\backup`（未显式传 `-BackupRoot` 时），重启后校验插件健康，失败自动回滚。
  - `install-windows.ps1`：支持 `-Mode all|data|binaries`（默认 `all`），顺序执行 Data 与二进制部署并输出汇总报告。
  - 全部 3 个脚本保持 UTF-8 BOM 编码，分发根目录与仓库 SHA-256 一致；同步更新 `design`、`spec`、`usage.md` 与 `task` 文档。Windows 实机运行待目标机验证。


### 安装脚本 AascData 路径参数与分发

- ✅ [2026-12-01] 为 Windows 安装脚本新增 `-AascDataRoot` 可选参数与分发根目录兼容，并将脚本直接部署至 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
  - 修改 `scripts/install-dashboard-windows.ps1`、`scripts/install-unified-windows.ps1`、`scripts/install-browser-media-windows.ps1` 与 `scripts/install-client-web-windows.ps1`：新增 `-AascDataRoot`（默认 `D:\AASC-Data`）控制 `Tools\StreamerPlugins`、`Tools\BrowserMedia` 与 `Tools\StreamerBackups` 路径；兼容仓库构建产物与分发根目录（`Aasc.Streamer.Plugin.Host.dll`、`Aasc.Streamer.Plugin.Sdk.dll`、`AASC\VirtualDesktopStreamer\plugins\*.dll`）。
  - 在分发根目录运行且未显式传入 `-BackupRoot` 时，备份统一落在分发目录 `$PSScriptRoot\backup` 下，目标机安装目录与 `AASC-Data` 不生成备份目录。
  - 已同步将上述 4 个安装脚本及 `host-endpoint.ps1` 保持 UTF-8 BOM 编码复制到 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/` 并核对 SHA-256 一致；同步更新 `design`、`spec`、`usage.md` 与 `task` 文档。Windows 实机脚本运行待目标机验证。


### 插件直接 GDI 与 DXGI 抓屏

- ✅ [2026-12-01] `RemoteGamepad` 插件新增不依赖宿主进程（`NativeVideoBridge` / `Client.Core.exe` / `ffmpeg`）的直接抓屏实现，支持 `dxgi` 与 `gdi`。
  - 新增 `plugins/RemoteGamepad/DirectScreenCapture.cs`，通过纯 Win32/GDI+ 与 D3D11/DXGI COM vtable 在插件单 DLL（`net471;net10.0`）内直接完成桌面截取和内存 JPEG 编码；支持 `auto`（优先 `dxgi`、失败回退 `gdi`）、`dxgi`、`gdi`（及兼容别名 `bitblt`）和画质参数 `1..100`（默认 `85`）。
  - 修改 `plugins/RemoteGamepad/RemoteGamepadPlugin.cs` 与 `RemoteGamepad.csproj`：`session.ready` 新增 `snapshot` 与 `captures` 能力；`desktop.snapshot` 独立路由至 `HandleSnapshotAsync`，保持 `desktop.pending` → 二进制 `kind=3` 帧 → `desktop.ready`（附带 `capture`/`width`/`height` 元数据）协议；在 `tests/HostTests/MediaChecks.cs` 新增直接抓屏校验、回退与 WebSocket 集成测试。
  - 验证结果：`npm run build`（0 Error）与 `npm test -- /mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop.Streamer.exe` 共 224 项检查全部通过；已将 `net471` 编译产物更新至 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll`（SHA-256 `756c8c698576961d73fdc954dc1012b6d74731fed29cd02fc0055b0d5a3ae273`）。Windows 交互桌面实机 DXGI/GDI 像素采集尚待部署到目标机验证。


### 新电脑 Host DLL 部署

- ✅ [2026-11-30] 按用户要求无新增备份替换 192.168.1.61 安装目录的 Aasc.Streamer.Plugin.Host.dll，SHA-256 为 487cec57ac46ba999de4e63a4b98a688b5474f5b3a30f3382b5b64f78ccbbea0。
  - 普通权限写入 Program Files 被拒后，通过 Windows RunAs 提升权限完成替换与重启；EXE 未替换。38890/38960 跨机页面均 200，管理接口无认证 401、正确认证 200；plugin-dashboard 与 remote-gamepad 均 installed/enabled/running，error=null。
  - 当前 Streamer 继承管理员权限运行，未配置普通用户 URL ACL；未宣称普通权限重启或完整音视频回归通过。临时传输 HTTP 服务已关闭。


### 插件主目录联接兼容

- ✅ [2026-11-30] Storage.cs 新增根目录物理路径解析，PluginBootstrap.cs 在初始化时统一使用解析结果，允许用户的根目录及祖先使用目录联接；主目录内文件链接与包越界检查保持。
  - HostTests/Program.cs 新增 6 项；工作区和兼容候选各 204 项通过，net471/net10 构建通过；.61 独立加载 net471 候选，4 项实际 Windows 联接检查通过。
  - 新 Host DLL 和匹配实际媒体补丁 EXE 的 patch-manifest.json 已输出到 /mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin；原 EXE/SDK 和配置保留。候选引用原 SDK，并沿用原已验收管理逻辑，不混入未完成插件包 API。HTTP 监听授权和完整宿主启动验收尚待处理。


### 新电脑插件服务排查

- ✅ [2026-11-30] 通过 remote-gamepad 检查 192.168.1.61，确认已补丁 EXE、Host/SDK、配置存在；将用户 VD_PLUGIN_HOME 设置为 D:/AASC/VirtualDesktopStreamer 并重启，避开默认目录联接限制。
  - 当前用户 HttpListener 实测返回拒绝访问，管理和媒体端口尚未恢复；待管理员补 URL ACL 后继续验证。未修改程序代码，未把截图、日志和令牌纳入 Git。


### 监听地址与端口配置

- ✅ [2026-11-28] 以 `listen-address`、`port` 替换新配置中的 `prefix`，支持 `0.0.0.0` 全网卡监听并保留旧配置读取兼容。
  - HostConfig 负责字段校验与 HTTP 保存迁移；HostAuthenticationSettings 保留监听字段；HostMediaHub/SDK 向插件传递真实管理端口。新增 ListenerAddress，为管理/媒体监听生成前缀，并从请求本地端点选择媒体地址。
  - RemoteGamepad 原生/WebRTC 使用实际本地地址；回环来源认证采用配置端口。同步初始化、安装、认证与浏览器测试脚本及 host-endpoint 公共辅助脚本。
  - 构建通过，工作区和候选各198项检查通过。101部署后默认/临时自定义端口各15项认证、令牌修改/重启/恢复、LAN与回环原生1080p及WebRTC音视频/控制/截图全部通过；39跨机401/200符合预期。最终配置0.0.0.0:38890，插件38960，原令牌和EXE保持。
  - 候选以已发布管理逻辑为基线，不包含未完成的完整插件包API。已同步design/spec/usage/self-test/task及索引，移除本项todo；运行报告、私有备份和构建产物不提交。


### Tools 归入 AASC 数据目录

- ✅ [2026-11-27] 将 `D:\AASC-Tools` 整体迁至 `D:\AASC-Data\Tools`，按要求删除旧目录且不建立联接。
  - 2962 文件、1280933258 字节，复制前后 SHA-256 与目录集合一致；清理源文件前再次核对源/目标摘要。更新插件 JSON、两个桌面快捷方式和四条防火墙程序过滤器。
  - 修改 Client 的 install-native-windows.ps1，以及 Streamer 的 install-browser-media-windows.ps1、install-client-web-windows.ps1、install-unified-windows.ps1、package.json 默认部署/备份路径。
  - 四个 PowerShell 脚本语法与 package.json 校验通过；原生 1920×1080/30 帧/DXGI/音频、WebRTC 1920×1080/音频/控制/截图通过。npm notice 曾使外层任务误报，已独立复核最终状态通过；原 Streamer EXE 摘要保持，配置/快捷方式/防火墙正确，旧目录不存在。
  - 同步 design/spec/task/usage/self-test/todo；完整插件包 API 和辅助组件进一步归入插件版本目录仍在后续待办。


### AASC 数据目录迁移

- ✅ [2026-11-27] 将 101 的整个 `%LOCALAPPDATA%\AASC` 迁移到 `D:\AASC-Data`，原目录建立 `mklink /J` 联接。
  - 保留 Tools、VDClient、VirtualDesktopStreamer，15 文件共 177727 字节（含操作临时文件）逐个 SHA-256 及目录集合校验通过；保留配置与令牌，设置用户 VD_PLUGIN_HOME 为 D 盘真实路径并广播环境变更。
  - 未替换 Host/SDK/Streamer EXE 或客户端版本。两个插件运行正常，39 访问管理 API 与网页均 HTTP 200；WPF 实机原生播放 1920×1080、30 帧、DXGI 输出及音频通过，客户端已重新打开。
  - 验证通过后，按原文件清单精确清理 C 盘迁移备份；同步 design/spec/todo/usage/self-test。完整插件包 API 与外部辅助组件迁入插件版本目录尚未完成。

### Windows 历史部署目录清理

- ✅ [2026-11-27] 按用户要求继续清理 D:\AASC-Tools 历史媒体探针、WebView/CEF 运行时、旧启动器、历史插件包冗余内容与备份，以及 C:\Program Files\Virtual Desktop Streamer 下 6 个 aasc 备份目录。
  - 此轮历史内容共 3151886602 字节（约 3.15 GB），不含另外替换的 WPF EXE。按清单校验活动路径与文件引用；保留当前 BrowserMedia、插件 assemblies、dnSpy 调试工具、.net 解包缓存与一份原始 Streamer EXE。
  - 最后一个备份中的 VirtualDesktop.Streamer.exe 为指向原始备份的符号链接，验证目标后仅删除链接本身，原始目标摘要保持。活动 Streamer EXE SHA-256 仍为 0441d46b021abe730291d3e603e88c075a6635017a5be7e3c6f5ccfb58c4e23a，配置与令牌未修改。
  - 清理后旧版与新压缩完整解包 WPF 均实测 30 帧、1920×1080、DXGI/音频；新版 UI 认证、监控、截图与停止保留控制通过，网页 HTTP 200。仅部署/资源清理，按规则仅更新 changelog，不改 design/spec/todo；清单、报告和凭据不提交 Git。

### 统一客户端网页与原生入口

- ✅ [2026-11-27] 更新RemoteGamepad内嵌网页为设备首页/远控工作台，支持四组控制中心、移动横竖屏与画面鼠标映射；WPF/Android改用本端原生控件，媒体分流及300KB/s策略延续现有实现。
  - 新增install-client-web-windows.ps1及npm入口，更新原生启动、UIAutomation和WebRTC测试；前端等待独立截图desktop.ready归还租约，使用已有配置/认证/媒体消息，无新Host/SDK/EXE挂钩。
  - 101部署插件0ded3c7c…3216并保留精确备份、配置与Token；真实WebRTC1920×1080/Opus非零能量/截图/零位移输入/停止重连通过，随后新WPF30帧/DXGI/退出0，工作组件0。39访问新页面HTTP200且SHA与源文件一致，EXE仍0441d46b…c4e23a。
  - Host169项通过；同步design/spec/usage/self-test与todo，已完成UI部署项删除。Android新包构建/签名已通过，手机实际安装/出画待空闲，详见客户端task。截图导出曾因PowerShell类型缩写失败，改为完整System.Drawing类型后单独捕获成功，不重复部署已通过的媒体组件。

### 原生控件客户端方案同步

- ✅ [2026-11-27] 同步Android/WPF原生控件要求，明确Streamer仅提供网页HTML资源，两端原生界面直接复用现有接口和媒体流程。
  - 更新design/remote-gamepad-unification.md、spec/remote-gamepad-unification.md和todo.md，修订共享HTML草案；代码范围待确认，本轮无插件代码、协议、配置或部署变化。

### UU远程APK交互参考

- ✅ [2026-11-27] 将客户端uuyc_4.48.2.apk静态调研结果关联到共享页面的待确认方案，补充可收起控制中心与能力分组的design/spec和待办；无运行代码或部署变化。

### 统一客户端UI方案

- ✅ [2026-11-27] 核对三端共享页面与独立原生播放器现状，记录设备首页/工作台UI资源同步方案、伪代码与待办。
  - 本轮仅调研与文档，等待共享页面、WPF/Android原生适配及UI/媒体回归范围确认，未改插件代码或部署页面。

### 网页300KB/s低带宽

- ✅ [2026-11-27] 完成网页低带宽档位、宿主动态码率控制与Windows成套部署。
  - BrowserBandwidth共享档位、RemoteGamepad配置与进程隔离、BrowserMedia反馈控制/48kbps Opus/真实RTP时钟，Client.BrowserCore独立.NET10项目和发布/安装脚本；保留WPF、Android及原厂EXE，未新增SDK/Host挂钩。
  - 169项HostTests、30项媒体检查、客户端构建与共享自测通过；300000字节/秒网络约束下，动态1920×1080画面60.098秒解码2013帧，有效载荷144200字节/秒，播放推进60.09829秒。接收8个丢包仍持续出画，非零Opus音频、零位移输入确认、截图及停止/重连通过。WPF64129e6ed362原包30帧/DXGI/退出码0，工作进程归零，EXE摘要不变。
  - 101部署b606b2b11a1d-6902f09d，共402文件172258564字节校验，插件摘要420af04d…21041；成套corePath/browserMediaPath与精确备份，Token与厂商路径不变。总预算不是逐秒视频硬上限；动态画质、更多弱网/GPU与长时同步仍需后续验证。

### 网页 WebRTC 与现有原生客户端分流

- ✅ [2026-11-27] 按用户最终选择，只将普通网页视频切为 WebRTC H264/Opus；WPF 保留当前播放器，Android 保持现有流程。
  - RemoteGamepad 新增 rtc.offer/answer/ice/state/stop 与能力协商、新 WebRtcBridge；BrowserMedia/BrowserPeer/OpusAudio 使用 SIPSorcery10.0.17/Concentus2.2.3、版本锁与实际许可。复用宿主原协议 fMP4/PCM 出口和现有解析器，视频不重编码；认证/控制/配置/截图/监控/电源仍用原WS，无视频音频保留PCM。服务端Core/DLL/FFmpeg仍保留，未修改SDK、宿主EXE或原生客户端代码。
  - 共享 web/index.html 按普通浏览器/Windows/Android分流；新增组件独立打包/安装与真实媒体测试、npm入口，既有整体打包支持组件目录。211文件91834717字节的3e25971a50e5包已逐项校验并部署到101的D盘，只更新媒体插件与本地browserMediaPath，保留Token、原配置/DLL备份与现有WPF包。
  - 163项宿主检查与19项媒体检查通过；默认Windows Chromium实际1920×1080/77帧、61632音频字节和非零Opus能量、截图/停止/重连/退出通过。39→101真实UDP/DTLS/SRTP收到20帧353655字节，收到的H264另解码验证。网页断开组件为0，原WPF64129e6ed362仍30帧/DXGI/退出0，EXE0441d46b…c4e23a不变。
  - 禁用GPU的测试配置缺少宿主High编码族，未伪装profile或转码；默认环境协商/解码成功。更多浏览器/profile、RTCP PLI/IDR与弱网长时/端到端延迟另列todo。同步design/spec/task/usage/self-test/ref与README，完成项从todo删除；凭据、媒体样本、报告、运行时与厂商二进制不提交Git。


### 端协议分流方案

- ✅ [2026-11-27] 记录用户最新要求：网页使用 WebRTC，WPF 保持原协议方向，Android 现有流程保留；旧的 Windows 一并迁移 WebRTC 草案由最新章节替代。
  - 核对当前 WPF 实际通过插件 WS/fMP4 接宿主码流；已澄清其是否要求原厂四通道直连。更新 design/spec/todo 与分流 task；仅方案核对，未改生产代码、Token、协议或部署，不把 WebRTC 库候选及媒体链路记为已通过。


### 管理页刷新与运行配置

- ✅ [2026-11-27] 按用户明确指令设置新的统一 Token，通过现有 WS config.set 持久化；管理 HTTP 200、媒体 session.ready、旧 Token HTTP 401 验证通过，凭据不写入 Git。
- ✅ [2026-11-27] 管理页自动刷新与网络失败重试由 3 秒改为 3 分钟，保留登录和手动即时刷新。
  - Dashboard.html 更新定时 180000ms、页脚与错误提示；新增 dashboard-timer-probe.cjs，test-dashboard/test-dashboard-windows/test-lan 共用测试专用定时器探针，核对实际延迟并触发原回调验证真实请求，避免回归等待三分钟；生产页面不注入探针。
  - npm run build 全部通过，0 warning/0 error；已仅更新 101 的 plugin-dashboard，SHA-256 22a6525bb23ebe471f1d99e0b5ce2ec3d7d96ced95358c7ef51757e24bfbceb2，管理与媒体插件健康。Windows 实际 Chromium 验证认证、180000ms 调度/真实刷新、文案、设置恢复与退出通过；测试结束恢复用户指定 Token。
  - 同步 design/spec/task/usage/self-test/README，完成项从 todo 删除；构建产物、备份和浏览器回执只放忽略的 artifacts，未修改媒体协议或部署原 EXE。


### 用户自设认证令牌

- ✅ [2026-11-27] 实现管理页设置统一 Token，移除 32–256 字符与本机查看 256 字节门槛，并在 192.168.1.101 部署。
  - 新增 HostAuthenticationSettings、可选 SDK IHostAuthenticationSettings/状态 DTO；HostConfig、Bootstrap/MediaHub 统一认证，RemoteGamepad 接 WS config.set scope=host.auth，成功后非明文广播 configured/revision；持久化失败恢复旧文件与认证。Dashboard 新增设置入口，UTF-8 令牌使用 AascToken Base64 请求头，旧 Bearer 保留；初始化支持 --token-file，安装及回归不再 Trim 用户值。
  - 160 项 Linux 宿主检查通过，覆盖短/8192 字符/Unicode、两文件失败回滚和跨会话配置；Windows 真实域实测 1/5000 字符、中文首尾空格、本机读取、错误值拒绝、实际重启后同值，finally 恢复原用户 Token。Windows Chromium 通过短/中文/1024 字符页面保存、认证、自动刷新、退出及不写 storage；Linux Chromium 导航/运行期退出未记通过。
  - Host/SDK/两插件更新，EXE 仍为 0441d46b…c4e23a，D 盘精确备份保留。服务端重启使用同一 Token，客户端会话不持久保存；已有认证连接继续，新认证改用新值。空值暂按未设置，LAN 非空认证不变；通用 HTTP/WS 容量仍存在。
  - test-authentication-windows.ps1 与 npm test:authentication:windows 可重复验证并恢复；同步设计、伪代码、任务、待办、说明和自测文档。独立 WPF 10 客户端的原生播放与交接实机通过，服务器仍保留现有媒体封装组件；不改 Android 原生流程或 Offline 发布状态。


### 用户自设令牌方案

- ✅ [2026-11-27] 核对并记录用户自设 token、取消业务长度限制的需求：现存 HostConfig 32–256 字符、本机查看 256 字节与页面 minlength/maxlength 限制需一起移除。
  - 同步 design/spec/todo/task，拟复用 WS config.set 与统一宿主持久化，保留回环免令牌及本机查看；空字符串的 LAN 行为已询问。尚未改生产代码、当前令牌或服务器部署，等待文件范围确认。

### Streamer 扩展

- ✅ [2026-11-26] 接入剩余服务能力并统一 Windows、Android 与网页客户端，连续视频保留宿主原协议。
  - SDK/Host 增加可选反馈和主域原生租约，RemoteGamepad 增加原宿主截图、H.264/fMP4 适配、相对/虚拟桌面/侧键输入、震动、监控、电源及 config.set 权威配置；v1 PCM 兼容，新版二进制按类型区分。新增 NativeVideoBridge、RemoteFeatures、PluginFeatures、打包/部署/启动及实际回归脚本。
  - 原厂同机固定 TCP 监听在当前 Windows 报 10013，采用四个仅回环的临时端口交给原 NetClient/AesStream/状态机；消息与音视频/控制格式不变，所有画面采集/编码来自宿主。网页仅封装原 H.264，退出恢复编码偏好；内部 AES 只走受管标准输入。修复首帧异步延续自等待、配置 BOM 和截图 ready 早于租约清理的问题。
  - virtual-desktop-client 的唯一共享网页嵌入 WPF WebView2、Android WebView 和插件；原生桥提供手柄/震动/WOL与原生直连入口，后台/失焦释放，令牌只放内存。Features 无额外服务端口，共享每秒监控并通过 Job Object 回收后代；监控缺失返回 null，自动睡眠默认关闭。
  - 126 项服务端检查、客户端输入/震动/WOL 自测、Core/WPF 自带运行时发布和 Android 9 构建通过；Android 仅有三条兼容旧 API 警告。Windows 真 Framework AppDomain、实际键鼠/相对移动/虚拟桌面/侧键、全部 XInput 状态、断线释放与 48,000 字节 PCM（峰值 3599）通过；真实左右反馈约 0.502/0.251，监控收到内存/GPU/功耗，FPS 提供者正常等待前台呈现。
  - 实际连续 H.264/fMP4、播放中截图与停止回归通过（约 4.6 MB）；原码流解码出 1920×1080 图像。Android 真机共享网页通过认证、清空令牌、原生桥、独立截图→视频→播放中再次截图；实测画面为宿主协商的 1920/2400×1080。Linux Chromium 曾播放成功，组合回归受高 I/O 等待和浏览器进程退出影响，未记为完整通过。
  - Windows 192.168.1.101 已部署，HTTP 38890 管理 / 38960 媒体保持原令牌和局域网访问；原件保留，修改 EXE SHA-256 仍为 0441d46b…c4e23a，D 盘运行组件 1232 文件逐项复核。补齐微软签名固定版 WebView2 158.0.4370.45 到 D 盘及专用启动脚本/桌面入口，不修改系统运行时注册。
  - 同步 design/spec/task/usage/ref/README 与 todo；实际睡眠、网卡 WOL、实体振动效果、完整头显兼容矩阵与长时负载仍待硬件验证，未冒充实测完成。原厂二进制、运行时、APK、凭据、截图与报告不提交 Git。
  - Windows 统一窗口加载共享页面、UIAutomation 填写令牌/认证/断开实测通过；桌面 `Virtual Desktop Unified` 已可使用，新增 `test:unified:client:windows` 可重复回归。

- ✅ [2026-11-26] 实现并在 192.168.1.101 部署宿主音频/控制插件，支持无视频网页连接。
  - 新增 `Plugin.Sdk/IHostMediaServices.cs`、`Plugin.Host/HostMediaHub.cs`、`NativeMediaBackend.cs` 与 `plugins/RemoteGamepad`；跨真实 AppDomain 的认证/音频/输入会话复用原厂 LoopbackCapture、命名管道及共享状态，无独立 remote-gamepad 服务端依赖。
  - 新增版本限定 `MediaHooks.cs`/`MediaReport.cs`、`patch:media` 与研究命令。保护 441289 行原元数据、129700 个未修改方法体及资源；媒体补丁 EXE 为 `0441d46b021abe730291d3e603e88c075a6635017a5be7e3c6f5ccfb58c4e23a`，原件及备份摘要不变。原四通道保留，首版与插件媒体互斥。
  - 修复本地 WCF 绑定、端点就绪重试、键盘实际大小 25、外层状态偏移 8 和主屏鼠标像素单位；临时固定样本探针已移除。修复认证错误响应被 Abort 丢弃、管理网页 ContentType 被拒绝和跨端口 CSP 问题。
  - `RemoteGamepad` 在 HTTP/WS 38960 提供令牌认证、PCM16LE/48000/双声道、键鼠和虚拟手柄，网页支持按钮/双摇杆/扳机、失焦释放及 WebAudio 播放；有界音频队列、会话/帧/超时限制及单控制租约。38890 管理网页仍显示两个正式插件，局域网 LocalSubnet 可直连；没有 Linux 中转。
  - 安装脚本增加媒体清单校验、D 盘备份、媒体端口规则、实际文件摘要回执及回滚；新增 Windows 媒体和 Chromium 自测脚本与 npm 入口。保留现有令牌、其他插件和用户工作区改动。
  - 构建及 FrameworkSmoke 编译 0 warning/0 error；含真实原件的 112 项检查通过，最后一轮无原件快速检查 101 项及管理页 Chromium 回归通过；Windows 安装脚本解析与缺少媒体目录时无副作用拒绝通过。Windows 真域代理/DTO/PCM/管理路由/卸载释放通过。
  - Windows 实际程序键盘、鼠标、全部 XInput 字段、断线松键及系统回环 PCM 通过：49920 字节、峰值 3599。39 的 Chromium 直连管理路由验证认证/WebAudio/控制/失焦/断开/手机布局通过，收到 59520 字节并调度 20 帧。
  - 最终 EXE/Host/SDK/插件及原件备份摘要核对通过，Streamer PID 1968 运行，测试断开后原厂输入 Server 已退出；已在 Windows 浏览器打开回环媒体网页 `http://127.0.0.1:38960/`；其现有浏览器访问局域网地址报错，39 的直连验收正常，未修改浏览器配置。完整 VR 客户端兼容/原生切换及多设备恢复仍需补测，震动、旧 remote-gamepad TCP、物理手柄采集和插件视频未实现，相关后续保留 todo。
  - 同步 README、usage、design/spec 索引与正文、实施 task 和 todo；临时测试凭据和一次性任务插件已移除，原厂二进制、报告及截图不提交。

- ✅ [2026-11-26] 补充宿主音频/输入复用的静态核查，调整音频控制插件待确认方案。
  - 定位 `LoopbackCapture` 与原输入服务/共享内存；当前 SDK 无相关 API，采集启动仍耦合完整连接，隔离插件域需要主域能力代理，单纯开放端口不足。
  - 同步 `design/remote-gamepad-plugin.md`、对应 spec/task 和 todo：优先宿主复用，独立 WASAPI/ViGEm 为备选；记录格式适配、缓冲复制、设备恢复、会话资源归属及必要版本限定补丁。
  - 本次仅只读源代码核查和方案文档更新；未修改运行代码或配置、未部署、未实测独立音频/控制。
- ✅ [2026-11-26] 完成音频控制连接现状与 remote-gamepad 插件化可行性核查。
  - 原生 Streamer 无视频模式仍未实现；四通道及媒体启动依赖见既有 IL 研究。当前 SDK 只提供生命周期、数据目录和静态网页，尚无原生媒体桥接。
  - 检查 remote-gamepad 音频/控制/键鼠及 net6.0 目标、本地 NAudio/ViGEm 的 netstandard2.0 资产；提出首版音频/键鼠/手柄插件与独立端口、依赖隔离、旧协议兼容和认证边界。
  - 新增待确认 design/spec/task、更新索引和 todo；本轮只写方案文档，没有实现或部署音频控制插件，也未覆盖 remote-gamepad 工作区用户改动。
- ✅ [2026-11-26] 按用户确认开放局域网 HTTP 管理，允许局域网所有设备访问。
  - `HostConfig.cs` 新增默认关闭的 `allowLanHttp`，显式私有 IPv4 HTTP 开放后保留同端口回环入口；`ManagementServer.cs` 注册两条前缀，原认证和 HTTPS 行为保留。
  - 更新 `init-config.cjs`、`install-dashboard-windows.ps1`、npm 入口及 `test-lan.cjs`；部署保留配置/令牌、共用 HostConfig 校验、兼容共享目录 DLL 字节加载、创建目标 IP/端口的 LocalSubnet 防火墙规则并支持失败回滚。
  - 构建与 FrameworkSmoke 编译通过；74 项检查、原浏览器回归、Windows 真实插件域、配置预检、实际启动失败回滚和重复部署通过。39 直接访问 `http://192.168.1.101:38890/` 页面 200，未认证/错误令牌 401，认证查询 200，浏览器登录/状态/自动刷新/退出通过；测试临时令牌文件已删除。
  - Windows 实际规则为目标 192.168.1.101/TCP38890、来源 LocalSubnet、Profile Any；原 `127.0.0.1:38890` 入口保持可用，原 EXE 未改动，没有 Linux 中转。
  - C 盘零空间曾阻断测试，已将本任务创建的原版 EXE 备份迁到 D 盘并保留旧路径链接，迁移前后原版 SHA-256 不变，释放约 25 MiB；只清理本工程过期影子副本，其他用户文件未动。详情记录在局域网 design/task。
  - 同步 README/design/spec/task/todo/usage，完成项移出 todo；凭据、二进制与部署临时文件不提交。
- ✅ [2026-11-26] 管理网页作为独立插件实现，并部署到 192.168.1.101。
  - SDK 新增可选 `IPluginWebProvider` / `PluginWebPage`，Host 新增跨 AppDomain 网页转发与 `/web/{id}/` 命名空间，生命周期旧接口不变，停用后撤销页面。新增 `plugins/PluginDashboard`，根入口跳转管理页。
  - `PluginManager` 增加 `installed`，网页认证后分别显示已安装/已启用/实际运行/错误，每三秒刷新，断线清空过期状态；令牌只保存在页面内存，数据和管理 API 继续认证。网页响应限制类型/体积并设置安全头。
  - 修复 Windows Framework 通过 Headers 设置受限 `WWW-Authenticate` 导致 500，改为响应 AddHeader；未登录和错误令牌实测返回 Bearer 401。
  - 新增可回滚的 `install-dashboard-windows.ps1`、Chromium 与 Windows 实际浏览器测试脚本、npm 入口；Windows 两次安装验收成功，现有令牌和其他插件清单得到保留。原 EXE 与原厂备份保留，EXE 哈希未变；本机入口 `http://127.0.0.1:38890/` 已用 Vivaldi 打开。
  - `npm run build` 及 FrameworkSmoke 构建通过；Linux 55 项检查、真实 Chromium 交互、Windows Framework 真实域及实际 Streamer + Vivaldi 登录/状态/自动刷新/退出均通过。旧客户端媒体与输入未重新回归。本次没有重写 EXE、增加 Linux 中转或修改媒体协议。
  - 同步 README、design/spec/task/todo/usage；完成项移出 todo。凭据、报告、截图与二进制不提交。
- ✅ [2026-11-26] 修复补丁导致的 Windows 初始化崩溃，并在 192.168.1.101 重新部署打开。
  - 修改 `tools/StreamerPatch/PatchEngine.cs`、csproj，新增 `TokenPreservingWriter.cs`：dnlib 4.5.0 PreserveAll、末尾追加引导类型；旧补丁移动 142843 个原方法 token，新方案校验 441289 行原元数据、129702 个未改动方法体及嵌入资源。
  - `tests/HostTests/Program.cs` 新增编号位移故障用例及真实 EXE 元数据检查，49 项通过，重复生成 EXE 哈希一致。新产物 `artifacts/plugin-host-v3/VirtualDesktop.Streamer.exe` SHA-256 `ac9ca19e31675cf60ada1bb9bc69692127ebc3f293e740e4b7d17393a2b2fda9`。
  - Windows 实际 AppDomain 自测及新程序启动通过；新增 `scripts/test-streamer-windows.ps1` 和 npm 入口，在真实进程内验收认证上传、实际插件 Start/Stop、权威状态及日志。脚本兼容 Windows PowerShell 5.1，结束后关闭临时监听、禁用测试配置并正常打开程序。
  - 部署目录 `C:\Program Files\Virtual Desktop Streamer`；原 EXE 保留在 `aasc-backup-20261126-101949-7ba35069`，哈希与输入一致。旧 `plugin-host-v2` 已确认不可运行，不再部署；未宣称旧客户端音视频和控制已回归。
  - 官方来源 dnSpyEx 6.6.0 Framework ZIP 经 SHA-256 核验，安装到 `D:\AASC-Tools\dnSpyEx-6.6.0\dnSpy.exe` 并打开，通过 remote-gamepad 远程操作；下载包、截图、临时脚本、报告及调试数据不提交 Git。
  - 同步 README/design/spec/task/todo，完成项从 todo 移除。
- ✅ [2026-11-26] 完成基于现有 EXE 的可编译插件基础及受版本限制补丁工程。
  - 新增 `package.json`、`Directory.Build.props`、`src/Plugin.Sdk`、`src/Plugin.Host`、`tools/StreamerPatch`、`examples/DiagnosticPlugin`、配置初始化和自测脚本；生产 DLL 为 net471，工具与 Linux 测试为 net10。
  - 补丁只接受已检查 SHA-256/1.34.19.0，保留原件及文件名，在原启动入口初始化成功后注入一次异常保护反射引导，避免提前退出路径启动插件；重新检查原指令、分支、异常区域及输入哈希，输出哈希清单。重复构建 EXE 哈希一致。
  - 完成 Bearer 认证、远程 HTTPS 约束、受限托管 DLL 上传、SHA-256、原子替换、独立 AppDomain 生命周期、影子复制、启用清单、重启恢复、持久化失败回滚及卸载失败重试。管理默认关闭。
  - `npm run build` 及 `FrameworkSmoke` 编译均为 0 warning/0 error；`npm test -- <真实原始EXE>` 通过 47 项检查，含真实 HTTP、引导 IL 异常分支及实际二进制补丁。配置初始化验证默认关闭、摘要匹配、0600 权限及拒绝覆盖。
  - 已提供 `npm run test:windows`，生产 AppDomain 与 Streamer 实机启动、旧客户端音视频和输入仍需 Windows 验收；Linux Wine/Mono 尝试超时，不计为验证通过。EXE、DLL、反编译产物、凭据和 Wine 缓存不提交 Git。
- ✅ [2026-11-26] 定位无视频连接的服务端握手及媒体生命周期依赖。
  - 新增 `research:protocol` 和 `docs/design/no-video-protocol.md`，记录原始 MVID、方法 token 和 IL 位置。服务端串行等待消息/视频/音频/控制，连接后共同启动音频与桌面采集；`StopVideo` 会切回桌面，不是无视频开关。
  - 更新 design/spec/task/todo/README/usage；完成基础实现的条目已移出 todo，保留 Windows 回归、能力协商/媒体解耦及后续原生浏览器插件。本轮没有部署 Linux 中转或修改旧媒体协议。
- ✅ [2026-11-26] 记录反编译全量导出及失败构建结果。
  - 全量规范化导出完成，`artifacts/normalized-build.log` 为 1850 个错误；完整厂商工程尚不能普通重建，后续列为可选研究，插件补丁工程独立编译。
- ✅ [2026-11-26] 建立基于用户现有 EXE 的插件扩展设计、伪代码与任务；不实施 Linux 转发。
- ✅ [2026-11-26] 补充从现有 EXE 导出工程并尝试编译的验证方案。


### 本机认证与令牌

- ✅ [2026-11-26] 127.0.0.1 的管理和媒体/控制入口免令牌，本机管理网页新增主动查看、复制、隐藏现有令牌；媒体页链接本机管理入口。
  - LoopbackAccessPolicy 校验实际双端点、目标与 Origin/Fetch Metadata，ManagementServer 的 POST /local-token 仅本机读取固定私有文件并校验配置摘要；远程即使认证也禁止读取；无缓存、不持久化凭据。PluginBootstrap 传固定文件路径，两个网页适配，无需更换原令牌或修改原 EXE。
  - 143 项 Host/HTTP/WS 检查、真实 Chromium 本机与 LAN 页面、Windows Framework 域、Windows 本机/LAN 15 项回归与跨机登录实测通过；新增 test:local:windows。Android 共享资源重新构建并安装成功。

### 客户端运行时兼容进展

- ✅ [2026-11-26] 按用户要求在 101 复测 Android 协议 DLL：四库来源摘要一致，原工作进程视频/截图通过；临时切换 Core 6 复现加密通道失败，finally 恢复原配置与媒体插件，恢复后连续视频/截图/停止通过（1058 块、29,602,731 字节）。本次未修复 Core 6，也未修改厂商 DLL、宿主 EXE 或 Android；诊断与凭据清理完成。
- [2026-11-26] 已部署 .NET 6.0.36 WPF，窗口认证/断开通过；Core 6 的真实媒体测试发现厂商新版系统类型不兼容，未验收通过。服务端视频工作进程临时恢复已验证版本，保留本机免令牌和令牌查看新功能；后续去 FFmpeg/厂商依赖的范围等待澄清。

### 客户端依赖核对

- [2026-11-26] 核对 Android 项目资源与 DirectSession：原生直连也使用厂商 DLL 处理发现/握手/原协议，解码由系统 MediaCodec 承担，不使用 FFmpeg；默认插件页面无直接 DLL 加载，但服务端桥接仍有厂商依赖。本轮仅核对并同步文档，未实施去依赖代码。

### 浏览器协议转发评估

- [2026-11-26] 记录插件转 WebRTC 的待确认方案：宿主 H.264 在协商兼容时只封 RTP、PCM 转 Opus，DataChannel 控制/震动，复用 WS 认证和远端配置；客户端去厂商 DLL/FFmpeg，无 Linux 中转。真实 Chromium HTTP LAN 的接收端 createOffer 已包含 H.264/Opus/DataChannel；尚未实现宿主端 WebRTC。

### Android 范围修订与协议延迟比较

- [2026-11-26] 按用户最新要求保留 Android 现有原协议、MediaCodec/AudioTrack 和输入反馈，不纳入 WebRTC 替换或厂商 DLL 移除。同步待确认 design/spec/todo/task，未修改实现或部署新协议。
  - 查阅 Moonlight 官方 FAQ、GameStream 核心库及 WebRTC 缓冲接口说明：原生链路通常更容易优化最低端到端延迟属于机制推断，不承诺固定协议差值；浏览器仍需 WebRTC 等协议适配，当前无两方案同条件实测。

### 单文件发布准备与客户端交互修订同步

- ✅ [2026-11-27] 只读盘点101运行依赖、桌面入口及旧版本目录，生成BrowserMedia单文件候选。
  - 命令行PublishSingleFile/IncludeNativeLibrariesForSelfExtract发布，BrowserMedia.exe为84930847字节，许可证随包保留；尚未实机部署验证或清理旧文件。PluginFeatures/BrowserCore候选构建继续核验。
  - 宿主为Framework插件加载架构，厂商程序集、FFmpeg、PresentMon及插件目录不能因辅助程序单文件化而直接删除。客户端新增UU远程单入口/画面输入方案见客户端design/spec/task，待确认后更新内嵌网页。

### 单入口会话、画面鼠标与单文件发布

- ✅ [2026-11-27] 完成三端单入口交互修订，保留各端原生播放器；网页和WPF部署101并实机回归。
  - 修改web/index.html、NativeVideoWindow.xaml/.cs/.Ui.cs、D3D11VideoHost.cs、Android UnifiedActivity/MainActivity以及test-ui、Windows UIAutomation/WebRTC测试；详见design/spec和客户端task/20261127_UU远程单入口交互与画面输入.md。网页四视口与中心坐标/黑边/拖动回归通过，Host169；101截图/监控/音视频/重连/输入确认通过。
- ✅ [2026-11-27] WPF.NET10自包含单文件b1e3cc80d238已部署并更新两条桌面快捷方式；服务端BrowserMedia/Core/PluginFeatures分别发布单文件并切换至2221150f012f-c98cada9。
  - WPF EXE174911613字节；服务端仍保留Framework宿主、插件DLL、厂商DLL、FFmpeg、PresentMon及许可证，不能把整个Streamer描述为一个无依赖EXE。只使用发布参数，无裁剪；原生运行时启动时会解包缓存。
  - 清理19个无活动引用旧版本目录，共17844文件/6588958456字节；保留活动程序集目录、未确认归属的WpfNet10旧目录及原始EXE/配置/Token。清理后30帧1920×1080/DXGI/音频通过；Streamer摘要0441d46b…c4e23a保持，新首页已打开。
  - Android APK已重新签名并通过v3校验；初次Java签名失败生成无效包，删除该构建产物后重签，未交付无效包。手机实测待执行。产物和远端运维报告留在忽略的artifacts目录，不提交Git。

### Windows 原生输入与功能回归

- ✅ [2026-11-27] 扩展 test-unified-client-windows.ps1，增加指定端点、隔离 HWND 输入与布局探针；对应客户端新增功能继续使用现有插件接口。
  - 101 实际鼠标接收位置误差 1 像素；原生 UI/截图/控制保留与 30 帧/DXGI/音频通过，临时 38961 测试代理已关闭，正式客户端仍直连 38960。
  - 连续测试出现 StopNativePeer 原厂会话清理超时，旧版客户端亦复现；确认 EXE 摘要后重启 Streamer，最终直连回归通过。该问题未修复，单独列入 todo。EXE 仍 0441d46b…c4e23a，服务代码、配置与令牌不变。
  - 同步 design/spec/self-test/todo，完整执行记录见客户端 task/20261127_Windows原生功能补齐与画面输入.md；无新服务端发布包。

### 原生鼠标测试与新机部署说明

- ✅ [2026-11-27] 更新 test-unified-client-windows.ps1，覆盖系统命中、真实鼠标和四布局目标点；旧版命中透明可复现，新版真实输入已通过。
  - 补充 usage.md 的新机组件、版本约束和网络配置清单，同步 design/spec；原厂停止媒体超时仍保留 todo，未声称已修复。

### 原厂发现端口诊断

- ✅ [2026-11-30] 确认 101 账户 dwgx、原厂发现套接字为空，IPv6 双栈 UDP 38850 绑定冲突；旧端点 PID 8496 无活动进程，具体残留来源未确定。插件 HTTP 可用，未改服务端产品代码或配置；临时诊断插件已清理。用户选择先不重启，后续恢复与原协议复测保持待办。

### 61 MSYS2 SSH 运维

- ✅ [2026-12-01] 在 192.168.1.61 的 D:\msys64 注册并启动 msys2_sshd，LocalSystem 自动启动，局域网 TCP22 入站。
  - 独立生成主机密钥、配置禁用的 sshd 账户；39 实际密码登录、SFTP 上传读取删除及 Windows 命令通过，主机名 SteamDeck。
  - 更新 design/spec/lan-management.md，完成客户端 SSH 待办；临时安装插件已清理。未重启 101，纯原协议问题保持待办。

### DXGI首帧诊断说明

- ✅ [2026-12-02] 复核101既有首帧日志及采集调用顺序：DuplicateOutput成功，AcquireNextFrame等待超时，尚未取得可编码纹理；区分超时与成功后的鼠标帧过滤，明确根因未确认。
  - 更新design/spec/todo诊断记录；本轮未改程序、未重新运行实机测试。

### 101 DXGI强制显示输出诊断

- ✅ [2026-12-02] 仅在101/RTX2080Ti完成活动桌面、GDI/DXGI/DisplayConfig关联及首帧对照，确认DISPLAY1为friendlyNameForced强制无可检测显示器输出；安装的虚拟输出未启用。
  - 动态窗口、保持唤醒和显示器唤醒消息均未恢复；独立D3D11/DXGI探针绕过编码后仍5次超时。更新design/spec/todo，记录到firstframe-diagnosis报告目录；尚待有效显示输出恢复后的因果验收，未改生产代码或分发文件。临时任务与窗口已清理。

### 101有效虚拟屏与真实编码验收

- ✅ [2026-12-02] 用户启用GameViewer虚拟屏后确认DISPLAY5可采集，解除原先强制无显示器输出的首帧阻塞；2400×1080真实DXGI短测通过并复用缓存。
  - 真实桌面经自研编码后，NVDEC与CPU解码6帧像素哈希一致，码流通过命名管道/内存传输，媒体写盘为0。更新design/spec/todo与恢复任务。
  - 两轮1000帧因ACCESS_LOST累计重建上限退出，独立DXGI也复现失效；持续采集修复待具体方案确认，不能将短测通过写成长期稳定通过。未更改生产源码或分发产物。

- ✅ [2026-12-02] 独立DXGI恢复验证300次获取，10次失效全部成功重建；归档firstframe-repair报告。恢复未使用VD驱动的原禁用状态并注销临时测试任务，保留GameViewer虚拟屏；持续采集源码方案仍待确认。

### 原厂虚拟屏能力核对

- ✅ [2026-12-02] 核对1.34.19的IVirtualMonitor与DesktopStreamer调用，确认原厂具备添加/移除虚拟显示器功能；101原厂驱动已安装但禁用，当前出帧仍来自GameViewer。更新design/spec/todo能力说明，本轮只读核对，未切换显示输出。

### 原厂虚拟屏控制链与插件接口方案

- ✅ [2026-12-02] 101交互会话调用原厂IServiceManager.Connect后成功启动Server，IVirtualMonitor.Add创建vdvmd DISPLAY37；2560×1440真实DXGI持续1000帧、缓存及鼠标覆盖通过，0次重建，p50/p95=29.9879/35.8775ms。
  - 显式NVDEC与软件解码6帧像素哈希一致，3697120字节码流仅经管道/内存，无媒体写盘。探针缩放尺寸问题用测试进程DPI感知环境验证，生产程序尚未修改。
  - 当前原厂屏已设为1920×1080、60Hz并回读。新增virtual-monitor-control设计/伪代码/任务方案；自动兜底与插件API仍待确认实现。未将原厂屏验收描述为原厂会话使用自研编码器。

- 1080p补测：1920×1080、60Hz，1000正式+5预热通过；p50/p95=20.2853/20.4652ms，fresh=2/cached=1003/pointerEvents=206/rebuilds=0。临时任务AascVendorMonitor20261202已注销，保留原厂虚拟屏和用户Streamer；报告vendor-monitor/native-1080。

### 插件原厂虚拟屏控制与双机分发

- ✅ [2026-12-02] 完成可选SDK显示控制能力与认证WS接口，自动模式复用实体/第三方虚拟屏，无有效屏时创建默认1920×1080原厂屏；支持状态、确保、添加、移除及模式设置，删除限制为唯一可确认的自建屏。
  - 新增`IHostVirtualMonitorServices.cs`、`HostVirtualMonitors.cs`、`DisplayTopology.cs`、`VendorMonitorBackend.cs`、`VirtualMonitorControl.cs`；修改`HostMediaHub.cs`、`RemoteFeatures.cs`、`RemoteGamepadPlugin.cs`；配置复用config.set并持久化、广播和重连补发。
  - `VirtualMonitorChecks.cs`、两种Windows测试脚本及npm入口同步；完整构建成功，280项自测通过。101真实创建/改尺寸/移除/重建及101、61实际宿主认证接口均通过；61保留1280×800实体屏，101原厂屏1920×1080。
  - 101 RTX2080Ti连续DXGI/Compute编码1000帧，p50 24.3403ms、p95 24.485ms、重建0；内存管道6帧NVDEC与软件解码一致，媒体写盘0。不代表原厂头显会话已接入自研编码器。
  - 更新withplugin分发目录Host/SDK/remote-gamepad及清单、`changlog.txt`，附`AASC/Tools/VirtualMonitor`说明和自测；已安装两机并通过HTTP200及插件运行检查，保留各自EXE字节和安装备份。详细报告与备份位置见`design/virtual-monitor-control.md`。

### 分发后DXGI复测

- ✅ [2026-12-02] 101/RTX2080Ti在当前原厂1920×1080虚拟屏上复测通过；仅测试和文档记录，未修改生产代码。
  - 已安装插件DLL冷启动直接DXGI约163.88ms；10次静态缓存复用约7.2–7.8ms，8次仅鼠标变化通过，桌面变化替换缓存。
  - 原生DXGI→Compute连续1000帧通过，p50/p95=16.9909/24.6461ms，重建0；这包含采集和编码，非纯DXGI耗时。
  - 复用npm的两项Windows自测，临时副本跳过图片保存；报告artifacts/dxgi-retest-20261202，媒体文件0，已清理测试任务。设计/伪代码/自测与待验证边界同步。

### 编码与NVDEC复测

- ✅ [2026-12-02] 仅101/2080Ti复测Compute、完整CPU参考、NVENC编码及NVDEC驻留/回读；三种输入各三轮，所有计时与正确性检查通过，生产代码未修改。
  - 1080p渐变：Compute/CPU单帧P50分别17.1712/42.2948ms；NVENC/NVDEC驻留/NVDEC回读批量墙钟摊销分别1.7061/1.4846/1.4873ms每帧。口径与完整720p结果见design/spec/dx12-compute-encoder.md。
  - 900正式帧CPU/GPU码流一致；27轮硬件各600帧通过；5组共30帧NVDEC与软件像素哈希一致。媒体文件0，已注销测试任务；报告artifacts/codec-retest-20261202。

### 61 Compute能力核查

- ✅ [2026-12-02] 确认61已安装并运行gpu-encoder 1.0.0-ea515254a1d3，当前加载无错误；历史记录有1280×800 Compute会话及首帧提交原厂传输。仅只读检查，未做新性能或长时串流测试；版本、哈希与历史会话回退记录见设计/伪代码。

### Compute码率控制方案

- ✅ [2026-12-02] 完成当前固定QP与原厂动态配置接线核查，记录目标平均码率/VBV预算、动态QP一致性和验收方案；尚未实现，未将RateControl能力改为已支持。方案见design/spec/dx12-compute-encoder.md。

### WebRTC路径与画面格式核查

- ✅ [2026-12-02] 确认当前WebRTC媒体源仍走NativeVideoBridge/原厂本机会话，记录直接DXGI→Compute→AnnexB→WebRTC的可行接线方案，尚未实现。
  - 核查BGRA8采集→逻辑I420→8-bit H264 4:2:0；NVDEC回读NV12同属4:2:0。无代码、配置或部署改动，详见design/spec/dx12-compute-encoder.md。

### 插件非WebRTC视频路径核查

- ✅ [2026-12-02] 确认已有WebSocket v2的H264/fMP4发送及WPF接收解码路径，记录自研Compute复用和AnnexB/WebTransport等扩展边界；当前媒体源仍走原厂，新直接链路未实现。本次仅文档核查。

### 双传输直接DXGI/Compute串流

- ✅ [2026-12-02] WebSocket/H264/fMP4与WebRTC接入同一直接DXGI→D3D12 Compute媒体源；保留auto/compute/native选择与旧来源，视频不经过原厂传输或Client.Core/FFmpeg工作进程。
  - 新增IHostDesktopVideoServices、DesktopEncoder、MediaSource、DirectVideoBridge、Fmp4Muxer、DirectVideoPacket、rate-control.h；更新HostVideoEncoders/HostMediaHub、RemoteGamepad、BrowserMedia与native-session。持久GPU采集、单槽最新帧、可撤销会话、独立PCM/输入、内存封装与100ns/90kHz时间映射。
  - config.set(video.source)原子保存并广播权威配置；两条路径共享单会话租约；管道/网络写入有界。修复通配监听时WebRTC UDP规则错误使用管理回环地址的问题，仍限制指定组件与LocalSubnet。
  - 295项Host检查、30项BrowserMedia检查、4358项CPU参考检查，以及共享纹理/桌面会话撤销检查通过；生产net471及原生Windows构建通过。
  - 101/RTX2080Ti：WS 1080p连续60.006秒，NVDEC和软件均解码2046帧、全部像素哈希一致；WebRTC连续60.037秒新增1450个解码帧，播放推进60.036546秒、音频有能量，10次启停通过；同会话720p→1080p自动重建通过；WPF呈现30帧且DXGI纹理输出、声音正常。媒体文件写盘0。
  - 直接路径动态QP/平均码率反馈已实现，但复杂1080p全I帧在QP51仍约12–16Mbps，无法满足low300的1.5Mbps视频预算，video.stats明确budgetExceeded；未宣称严格CBR或300KB/s达标。共享纹理原厂接口仍固定QP。
  - 分发目录withplugin更新Host/SDK、remote-gamepad、BrowserMedia 3b8c0cfcdfa2、GPU包1.0.0-b173be5ed492与changlog.txt；文件大小/SHA-256核对通过。101与61安装通过且各自原EXE不变；61仅WS与RTC基本连接（1280×800/RTC15帧），未做性能测试。
  - 原厂来源短回归：两个解码器均正常解码300帧，但像素哈希不一致，独立记录为旧来源待查差异，不影响自研码流已通过的逐像素一致验收。报告：artifacts/direct-stream-verification-20261202/。

### WPF停顿与61入站原协议诊断

- ✅ [2026-12-02] 完成只读核查和修改方案；用户确认卡顿在WPF、原协议失败为其他设备连接61。
  - 61进程运行、插件监听正常、UDP38850无监听但临时双栈绑定可用；账号已配置，日志有pause-discovery，复查无原厂TCP连接。优先排查退出后发现恢复，尚未修改运行代码或重启。WPF传输选择/阶段耗时方案见客户端design/spec/video-transport-and-pacing.md。

### 61服务重启与发现恢复

- ✅ [2026-12-02] 按用户授权通过SSH重启61的VirtualDesktop.Service.exe与桌面会话中的Streamer，未重启整机、未改代码或配置。
  - 服务PID由2280变为15596；Streamer由9032变为1716，仍在交互会话1。UDP双栈38850恢复并属于新Streamer；38890插件管理及38960网页正常，gpu-encoder、remote-gamepad、plugin-dashboard均运行无错误。
  - 通过npm run test:discovery从本机向61发送原协议发现请求，RSA/AES解密与Computer反序列化通过；未执行四通道完整播放验收。EXE SHA-256保持d74c19df75264e150623e37fb484f85da71641eb68d4542ffe669bb1b8cb9274，临时启动任务已清理。发现退出生命周期的代码修复仍待确认。

### 61入站原协议客户端依赖修复

- ✅ [2026-12-02] 61入站原协议后续诊断确认WPF发行包缺失Xenko.VR，客户端修正版417492bef51d已分发到101/61；清理测试会话并启动61 Streamer后，101→61原协议首次和两次重连均出画并接收音频。宿主EXE未修改；原厂native借用退出恢复仍独立待查。

### Compute 周期卡顿与两端真实传输

- ✅ [2026-12-02] HostMediaHub.cs 将虚拟屏慢调用移出桌面读取共享锁，活动计数保证插件停用等待；VirtualMonitorChecks 增加并发回归，工作区 npm test 共321项通过。
  - 101/2080Ti同一Compute720p客户端和插件、每路120秒只换Host：fMP4/RTC >500ms接收间隔48/46次均降为0；最大51.47/50.17ms，实际呈现>100ms均0。虚拟屏检查内部500ms等待与旧共用锁吻合，线程/封装单改未解决。
- ✅ [2026-12-02] DirectVideoBridge 独立采集/音频线程与阶段统计，Fmp4Muxer 连续解码时间和一次负载拷贝；网页自动/WebRTC/fMP4选择与实际路径显示，WPF配套真实RTC接收。
  - DirectVideoChecks 增加非均匀/跳帧连续性与分配检查；网页两种传输各120秒和切回均出画，最大实际呈现间隔83.6ms。主机编码配置仍沿用现有权威流程。
- ✅ [2026-12-02] Host 68764c06fe36、RemoteGamepad f95c4d6e7a84 及 WPF 57572b991b35 已同步 withplugin、101和61，原厂EXE不变、三个插件健康，分发changlog.txt同步；本轮性能仅101，Android未操作。

测试收尾：已清理本轮10个101计划任务、回环WPF和专用浏览器，配置已恢复；通过既有 PowerControl.SleepAsync 执行睡眠，2026-12-02 15:36 UTC 检查101的22/38960均不可达。网络检查不用于判定具体S3/S0电源模式。


### 原协议 Compute 可选接管

- ✅ [2026-12-03] 新增默认开启的原协议Compute宿主共享开关，旧配置缺字段同样开启，显式关闭跨重启保留；重连生效，WPF可保存并刷新最近编码器/回退原因。
  - NativeEncoderBridge、HostMediaHub、SDK IHostNativeEncoderSettings、RemoteFeatures、RemoteGamepadPlugin及HostTests，335检查通过。61实机Compute/原厂1280×800接收P50分别35/17ms，自研调用含同步平均21.7ms；不能将回环数据当纯GPU内核耗时。
  - Host772e08fb7feb、SDK0f6b0dda49c0、RemoteGamepad70272c8d2ec7更新61和withplugin，原EXE不变，三个插件健康。WPF5cbd2ec93795及changlog.txt同步；101保持睡眠，待唤醒后分发。


### 原协议 Compute 同步优化调查

- ✅ [2026-12-03] 确认每帧编码与码流复制存在两轮提交等待，完成有界预读/超额补拷贝及分阶段计时方案。
  - 更新design/spec/task/todo；尚未改运行代码、测试候选或部署，不将方案记录为优化完成。


### 原协议 Compute 合并回读

- ✅ [2026-12-03] 合并GPU编码元数据及有界码流回读，正常帧两轮提交降为一轮；容量不足保留安全补拷贝，并增加宿主关闭时聚合计时。
  - 修改gpu-packet.h、gpu-core.h、reference.h、reference-tests.cpp、main.cpp、native-session.cpp、NativeEncoderBridge.cs；新增test-dx12-sync-windows.ps1和npm入口。探针支持staged对照、强制预算、中途噪声和无媒体落盘的严格解码管道。
  - CPU参考4391项、宿主335项、生命周期检查通过；61共2520帧码流比对、400帧解码像素摘要及两种GPU容量故障通过。60秒原协议平均调用20.66→20.33ms，接收/呈现仍约29FPS，>100ms均0；原厂开关、WebRTC/fMP4通过，未宣称达到60FPS。
  - 发布GPU插件1.0.0-955ccfe39076（ZIP SHA256 8e1e3a9d0bd1c98535d1ac3fb3af2173ca495fe4cc3f490fe4e58840636552e2）及Host973beb8f8a58748da650128e37e18bca4898fb226895958178d293facfb9a790至61和withplugin；SDK保留0f6b0dda49c0已测二进制，EXE不变，分发changlog.txt同步，101保持睡眠。

### 原协议默认原厂编码

- ✅ [2026-12-03] 原协议默认关闭 Compute，使用原厂编码；保留手动开启及显式保存的选择，保存后重连生效。
  - 修改 NativeEncoderBridge.cs、IHostNativeEncoderSettings.cs、RemoteFeatures.cs、Shared/VideoOptions.cs 和 NativeVideoWindow.xaml；更新既有默认值/兼容自测。
  - Host335项、VideoOptions34项、构建通过；61原协议15秒767帧、接收/呈现P50 17ms/P95 19ms，>100ms为0，实际选择native且开关false。
  - Host b91a7318f1d4、SDK a147ea3c0630、RemoteGamepad 30b11d68a3aa、WPF 0cb22e9adb01 已更新61与分发目录并校验；分发changlog.txt同步，101保持睡眠。

### RemoteGamepad 点击诊断

- ✅ [2026-12-03] 记录 61 脚本点击时序排查及待确认修复方案。
  - 实测首次输入回执约 1.2 秒后集中返回；等待回执并保持按下后可切换游戏通行证页。设计、伪代码与任务文档记录了验证范围，尚未修改程序。

### RemoteGamepad 输入时序

- ✅ [2026-12-03] 修复脚本连续点击在输入冷启动后可能错过鼠标按下的问题。
  - `RemoteGamepadPlugin.cs` 及共享 `InputTiming.cs` 在同步投递后计时，无视频回执保留请求 ID；Client.Core 原协议管道读取也在实际指针投递处保护时序。
  - `MediaChecks.cs` 模拟冷启动积压、连续点击、拖动、多按钮和断线释放；`npm test` 通过 344 项，`npm run build:media` 成功。61 插件已热更新，连续消息回执间隔满足规则；原协议工作进程尚未更新，游戏目标控件响应尚未单独确认。
### RemoteGamepad 桌面截图

- ✅ [2026-12-03] 排查 61 插件输入不可用：普通桌面原协议空闲时输入被接受；原协议完整连接活动时宿主 `CheckAvailable` 明确拒绝共享媒体能力，插件显示 host_unavailable。共存输入尚未实现。

- ✅ [2026-12-03] 实现 UAC 安全桌面的 GDI/DXGI 截图：新增 `tools/SecureCapture`、受限本地管道和安装脚本，插件识别桌面切换并调用 SYSTEM 工作进程；61 标准账户的实际 UAC 截图、WebSocket 两种采集、普通桌面恢复和非控制台会话拒绝通过，HostTests 350 项通过。原协议可操作 UAC，插件输入路径的一次 host_unavailable 仍待排查。
- ✅ [2026-12-03] 增加输入桌面与采集线程桌面的身份校验，并将输入桌面纳入 DXGI 帧缓存代次；GDI 采集前后检查桌面变化。`InputDesktop.cs`、`DirectScreenCapture.cs`、`DxgiCaptureSession.cs`、`DesktopCaptureChecks.cs`；Release 构建、HostTests 及 61 普通桌面 GDI/DXGI 单帧通过。

### 原协议与插件输入共存

- ✅ [2026-12-03] 增加版本限定的输入帧副本合并和原协议输入挂钩，构建及完整性审计通过；`NativeInputMerge.cs`、`NativeMediaBackend.cs`、`MediaHooks.cs` 和自测覆盖键盘、鼠标、手柄与超时，HostTests 357 项通过。61 已备份部署；原协议连接中系统检测到插件 F24，插件点击 UAC 的“否”后弹窗关闭且连接保持。原协议按键保持、滚轮、相对移动和切换长测待补。

### 分发目录更新

- ✅ [2026-12-03] 同步原协议与插件输入共存补丁及 UAC 安全桌面截图组件到 `/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`。
  - 更新 `VirtualDesktop.Streamer.exe`、Host、SDK、`patch-manifest.json`、`remote-gamepad.dll`，加入 `AASC/Tools/SecureCapture/Aasc.SecureCapture.exe` 与 `install-secure-capture-windows.ps1`，追加分发 `changlog.txt`。全部七个文件的大小及 SHA-256 与已验证源文件一致，EXE/Host/SDK 与清单一致；本次未操作 61 或在其上创建备份。

### 原协议有效帧率评估

- ✅ [2026-12-03] 记录原协议有效帧控制方案与验证边界；显示刷新率、桌面更新和游戏 Present 分开统计，原厂与 Compute 路径分别验证。用户目标及实施方案待确认，本轮未修改程序或部署。

### 原协议实际画面帧率目标确认

- ✅ [2026-12-03] 根据用户说明将待设计的帧率上限明确为实际新画面帧率；显示器刷新率及桌面中其他窗口更新只作为辅助信息，具体检测和编码路径仍待实测，未修改程序。
### 原协议帧率研究

- ✅ [2026-12-03] 核查原厂采集及编码调用链，确认 DXGI 桌面/鼠标更新时间与 Streamer 共享纹理、原厂/Compute 编码器的位置；61 当前前台无可测游戏帧率。记录研究结果和未完成的受控实测，未启用限帧或替换服务。

- ✅ [2026-12-03] 61 临时将终末地设为30 FPS，开展原协议同机接收时序对照；接收样本P50为17ms，但统计合并帧与切片且窗口被遮挡，需继续区分事件类型。游戏设置已恢复，自动限帧仍进行中。
