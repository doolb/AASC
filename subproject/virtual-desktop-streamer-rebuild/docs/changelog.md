# 变更记录

### 2027-01-01 · Linux 网关随包复核

- 重新打包含 scrcpy 监听释放改进的 Linux x64 宿主 `8a30418ae034`。包内 46 项检查、专用目录管理、授权与撤销、双屏慢速 ADB 解码和关闭确认通过。使用 .NET 10 运行时。没有替换运行中的宿主。

### 2027-01-01 · Linux 原生设备管理

- `LinuxUnifiedHost --native` 在创建图形桌面之前调用配套 BrowserMedia，提供 VNC、RDP、scrcpy 目标及授权、会话查看和本地停止操作，保留退出状态码及停止信号处理。
- 参见[说明](usage.md)、[实现](spec/native-targets.md)和[隔离验收](self-test.md#native-admin)。

### Linux `/dev/uinput` 虚拟数位板与 Windows 统一宿主 Wintab 桥接

- ✅ [2027-01-01] `LinuxUnifiedHost` 与 `WindowsUnifiedHost` 全面接入远程 Wintab 数位板后端，支持 8192 级压感、双轴倾角、悬停距离、双侧键与笔尖/橡皮擦切换。
  - 改动文件：
    - `tools/UnifiedHost.Platform/Platform/{LinuxPenDevice.cs,X11Connection.cs}`、`tools/UnifiedHost.Platform/UnifiedHost.Platform.csproj`：新增纯 `libc` `/dev/uinput` 虚拟数位板 `AASC Virtual Wintab Pen`（`INPUT_PROP_DIRECT` + `UI_ABS_SETUP`）、单屏归一化至 X11 根屏幕绝对坐标换算与严格 `BTN_TOOL_PEN` / `BTN_TOOL_RUBBER` 互斥切换；
    - `tools/LinuxUnifiedHost/LinuxPlugins.cs`：`LinuxPluginBackend` 实现 `IHostPenBackend`（`LinuxPenOutput`），校验当前 X11 桌面未锁屏并在切 DISPLAY/重连/退出时自动取消笔态；
    - `tools/WindowsUnifiedHost/WindowsPluginBackend.cs`：`WindowsPluginBackend` 实现 `IHostPenBackend`，复用 `WindowsPenOutput` 写入会话级共享内存供原生虚拟 `wintab32.dll` 消费；
    - `tools/UnifiedHostTests/Program.cs`：新增多屏根屏映射精度及真实 `/dev/uinput` 虚拟数位板全生命周期自测；同步更新 `docs/design/unified-host.md`、`docs/spec/unified-host.md` 与 `docs/todo.md`。
  - 验证结果：
    - `LinuxUnifiedHost` 与 `WindowsUnifiedHost` 均 0 Error 编译通过；`npm run test:unified` **49/49** 全通过；
    - 开发机 `192.168.1.39` `/proc/bus/input/devices` 实机核验：`AASC Virtual Wintab Pen` 正确注册 `PROP=2`、`EV=b`、`KEY=1c03 ...` 与 `ABS=f000003`；
    - `npm run package:linux` 46 项校验通过，产物已同步至 `build/virtual-desktop/virtual-desktop-linux-x64.tar.gz`（`12,885,467 B`，SHA-256 `06cd3306704ed2b8846dd5e8449e5340a8d93464f5a4ea1df09b3c4f9bf15aad`）。

### TigerVNC Xvnc 刷新保活兼容与多屏信息对齐

- ✅ [2027-01-01] 新增纯托管 C# RFB 3.8 本机回环刷新保活，解决 TigerVNC `Xvnc` 1.16+ 在无 VNC 客户端连接时 `VNCServerST::frameTimer` 降频至 1 FPS 导致 DRI3/Present GPU 应用（`glxgears`/浏览器/Qt 等）帧率被锁死的问题，并对称透传 Linux 多显示器切换。
  - 改动文件：
    - `tools/LinuxUnifiedHost/XvncRefreshKeepalive.cs`（新增）：扫描 `/proc` 匹配当前用户运行在当前 `DISPLAY` 的 `Xvnc` 进程（提取 `-rfbport` 与 `-rfbauth`，普通 Xorg 如 `:0` 自动跳过），纯托管 FIPS-46 DES 完成 `None`/`VncAuth` RFB 3.8 握手并发送 `ClientInit(shared=1)` 后**不请求帧缓冲、不发输入**（稳态 0 字节），按引用计数在活动 VD 办公/原协议会话期间维持 60 FPS，断开立即关闭恢复 1 FPS 节能，切 DISPLAY 自动重新判定；
    - `tools/LinuxUnifiedHost/{X11OfficeCapture.cs,LinuxPlugins.cs,X11Desktop.cs,Program.cs}`、`tools/UnifiedHost.Platform/UnifiedDesktopService.cs`：接入保活租约与 `OnDisplayChanged()`，同时将 `X11Desktop.SwitchMonitor` 与 `readScreens` 透传给 `RemoteGamepadPlugin`；
    - `tools/UnifiedHostTests/{UnifiedHostTests.csproj,Program.cs}`：新增托管 DES（NIST 标准测试向量）与 Xvnc 命令行识别/Xorg 跳过自测；同步更新 `docs/spec/unified-host.md`。
  - 验证与发布：
    - `npm run build:linux` 0 Error、`npm run test:unified` **45/45** 通过；
    - 本机 `:1` 实机 `glxgears` 验证：`:0` 判定跳过（`null`），`:1` 保活前 `1.296 FPS` → `xvnc keepalive ready display=:1 port=5901` 后升至 **`62.508 FPS`** → 释放租约后立即回落节能；
    - `npm run package:linux` 46 项校验通过，`virtual-desktop-linux-x64.tar.gz`（`12,875,838 B`，SHA-256 `00436f1ff0a8d66d8395d218a3b6955627cdadf9b9557fa043d2c0200bf8bf0e`）已同步至备份快照、`/mnt/AASC/build/virtual-desktop/` 与外网（HTTP/HTTPS 双端核验通过）。

### Linux 原协议静态降带宽（VBR + 静止自适应降帧 + 即时 IDR）与办公模式全面提速

- ✅ [2026-12-31] 完成 Linux 原协议静态画面带宽优化与办公模式空闲/动态全链路性能提速（零画质/帧率/协议兼容性损失）。
  - Linux 原协议静态降带宽与即时 IDR：
    - `tools/LinuxVaapiCapture/vd-vaapi-capture.c`：`h264_vaapi` 从严格 CBR 改为 `VBR`（目标码率 70%、峰值 100%）+ 2 秒长 GOP（`max(fps*2, 60)`），新增非阻塞 `stdin` 监听 `'K'` 字节即时触发下一帧输出 IDR，并在 `XDamage` 与光标连续 2 帧无变动后自动切入 `~3 fps` 保活（有变动 `<16ms` 瞬时恢复满 60 fps）；
    - `src/VirtualDesktop.Protocol.Core/{HostBackends.cs,OriginalControlSessionHandler.cs}`（同步 `tools/ProtocolCoreTemplates/`）与 `tools/UnifiedHost.Platform/MediaBackends.cs`：`IOriginalDesktopCaptureBackend` 新增默认方法 `RequestKeyFrame()`，收到客户端 `ForceKeyFrame` / `BeginStreaming` 立即向 `vd-vaapi-capture` `stdin` 写入 `'K'` 秒出 IDR，不再依赖 300ms 短 GOP 硬刷。
  - Linux 办公模式空闲优化：
    - `tools/LinuxUnifiedHost/LinuxPlugins.cs`：`StartAudio` 改用零拷贝静音检测（连续 200ms 全零暂停发布，有声 0ms 恢复）与 40ms（7680 B）批处理发布；
    - `tools/LinuxUnifiedHost/X11OfficeCapture.cs`：实现 `IOfficeWaitable`（`xcb_get_file_descriptor` + `libc poll` 阻塞等待 `XDamage` 事件，空闲循环降至 `~4.6/s`，变动 `<1ms` 唤醒）。
  - 实测验证（本机 2 核 Celeron 3865U，1920×1080）：
    - `npm run build:linux` 0 错误、`npm run test:unified` **40/40**、`HostTests` **1,234/1,234** 全通过；
    - 原协议静态码率从 **`20.57 Mbps` 降至 `0.140 Mbps`（17 KB/s，降幅 99.3%）**，`vd-vaapi-capture` 静态 CPU 从 `7.25%` 降至 **`0.94%`**，`stdin` 按需 IDR 延迟 **`25.8 ms`**，单 NAL 校验 0 错误；
    - 办公模式隔离空闲 E2E：`audioPublishes/s = 0.0`（原 100/s / 206 KB/s）、`officeLoops/s = 4.6`（原 40/s），零异常零残留；同步更新 `docs/spec/unified-host.md`。

### Linux 统一宿主 CPU 深度优化（零线程池自旋 + 独立阻塞媒体线程 + 单 NAL 快路径）

- ✅ [2026-12-31] 定位并消除 `LinuxUnifiedHost` 原协议 1080p60 推流时自身约 15%–21% 的 CPU 占用（无画质/帧率/协议兼容性损失）。
  - 实测根因：.NET 便携线程池默认 `UnfairSemaphoreSpinLimit=70` 叠加 60Hz 视频/100Hz 音频/25Hz 轮询异步唤醒触发 16,600–23,000 次/秒 `sched_yield`、`FormatNalsSlice` 每帧扫描 2.5 MB/s H.264 载荷，以及 `ObfT_3DC0.Write()` 每包调用 `RNGCryptoServiceProvider.GetBytes(16)`（160 次/秒 OpenSSL `RAND_bytes`）。
  - 改动文件：
    - `tools/LinuxUnifiedHost/LinuxUnifiedHost.csproj`：新增 `<RuntimeHostConfigurationOption Include="System.Threading.ThreadPool.UnfairSemaphoreSpinLimit" Value="0" />` 禁用线程池空闲自旋，并将 `vd-vaapi-capture` 构建/发布目标改为 `.tmp` + `mv -f` 原子替换避免运行期热编译 `ETXTBSY`；
    - `tools/LinuxVaapiCapture/vd-vaapi-capture.c`：显式配置 `enc->slices = 1`、`aud = 0`、`sei = 0`，非关键帧单 slice NAL（`nal_type == 1`）在帧头置 `0x02` 单 NAL 标志位，并改用 `writev()` 单次合并写入 5B 帧头与帧体；
    - `tools/UnifiedHost.Platform/MediaBackends.cs` 与 `tools/UnifiedHost.Platform/Platform/DesktopAudio.cs`：`TryCaptureVaapiNativeAsync` 改为独立 `LongRunning` 阻塞线程同步读管道 + 1Hz 时间戳看门狗（消除每帧 2 次 `ReadExactlyAsync` 与 120 次/秒 `CancelAfter`），新增 `FormatSingle4ByteNalFast` 对单 NAL P 帧走 `O(1)` 原地改写零扫描快路径；Linux `PlatformAudioCaptureBackend` 改为独立 `LongRunning` 阻塞线程 + `libc poll(SafeHandle)`（兼容 .NET 10 `AnonymousPipeClientStream.SafePipeHandle` 与 `FileStream.SafeFileHandle`，正常态 60ms / 挂起静音态 20ms）直接同步读 `parec` 20ms PCM 并拆为标准 1920B 包直发（无声或 sink 挂起时超时平滑补发静音，消除 `PeriodicTimer(10ms)` 与 `Channel`）；
    - `src/VirtualDesktop.Protocol.Core/ObfN_C29402/ObfT_3DC0.cs`：`Write()` 块对齐填充改用每实例 4KB `RandomNumberGenerator.Fill` 批量 CSPRNG 池（每 ~256 包补充一次，系统调用减少 99.6%）；
    - `src/VirtualDesktop.Protocol.Core/OriginalControlSessionHandler.cs`（同步 `tools/ProtocolCoreTemplates/OriginalControlSessionHandler.cs`）：`VideoLoopAsync` 改用 `SemaphoreSlim` 事件唤醒替代 40ms 轮询；
    - `tools/UnifiedHostTests/Program.cs`：新增单 NAL 4 字节 Annex-B/AVCC 零扫描快路径及回退自测用例；同步更新 `docs/spec/unified-host.md`。
  - 验证结果：
    - `npm run build:linux` 0 错误（`LinuxUnifiedHost.runtimeconfig.json` 含 `UnfairSemaphoreSpinLimit: 0`，产出 38 KB `vd-vaapi-capture`）、`npm run test:unified` **40/40** 全通过；
    - `ObfT_3DC0` 600 包跨 4KB 池边界 AES-256-CBC 加解密回环 0 错误；实机 `:1` 验证 `vd-vaapi-capture` 非关键帧 94/94（100%）命中 `0x02` 单 NAL 标志且 0 额外起始码；
    - 两轮连续建连/1080p60 加密推流/断开重连 E2E 全通过（R1 `vFps=59.9, aRate=99.9/s`，R2 `vFps=60.4, aRate=99.8/s`）；
    - 独立收包进程稳态性能实测（1920×1080 @ 60 fps @ 19.86 Mbps AES-256-CBC，2 核 Celeron 3865U）：**.NET 宿主自身 CPU 从 20.99% 降至 `3.50%` 单核（整机 `1.75%`，降幅 83%，视频线程 `2.2%` + 音频线程 `0.5%`，`nvcs` 从 23,000/s 降至 39/s）**，`vd-vaapi-capture` `7.25%`，`parec` `1.00%`，**全链路合计 `11.74%` 单核（双核整机 `5.87%`）**。

### Linux 零拷贝 DRI3+VAAPI 原协议编码 + 图文剪贴板与中文输入

- ✅ [2026-12-31] 新增零拷贝 `vd-vaapi-capture` 原生 GPU 采集编码器，并完整打通 Linux 图文剪贴板双向同步与中文输入（`TextInput`）。
  - 零拷贝原协议性能优化（无损画质）：
    - 新增 `tools/LinuxVaapiCapture/vd-vaapi-capture.c`（38 KB 独立原生二进制，由 `LinuxUnifiedHost.csproj` 构建/发布目标自动编译并随 `scripts/package-linux.py` 打包）：通过 `XCB DRI3` GPU Pixmap + `xcb_copy_area`（GPU-to-GPU 拷贝）+ `XFixes/XRender` 硬件光标叠加 + `XDamage` 静止表面复用 + `DRM_PRIME` VAAPI 导入 + VAAPI VPP 硬件 `BGRX→NV12` 与缩放 + `libavcodec h264_vaapi` 直出长度前缀 H.264 Annex-B 帧，彻底绕过 `500 MB/s` CPU `hwupload` 与 fMP4 封装/解封装（无需 root / `CAP_SYS_ADMIN` / 合成器）；本机 Celeron 3865U 实测 1920×1080 @ 60 fps：`:0`（Xorg）CPU **9.7%**（双核整机 4.8%，对比最初 90.2% 下降近 10 倍，解码像素 vs `x11grab` `RGB MAE = 2.50`）、`:1`（Xvnc）CPU **6.3%**（`RGB MAE = 1.85`）；
    - `tools/UnifiedHost.Platform/MediaBackends.cs`：优先调用 `vd-vaapi-capture` 并在首帧前失败时自动无感回退 FFmpeg；`TryCaptureVaapiNativeAsync` 复用单块按需扩容帧缓冲（消除 60 次/秒大数组分配），`PlatformAudioCaptureBackend` 复用 16 槽 `1920 B` 环形缓冲（消除 100 次/秒音频数组分配）；`FormatNalsSlice(byte[], int, bool)` 返回零拷贝 `ReadOnlyMemory<byte>`（单 NAL 4 字节 Annex-B 帧原地改写 3 字节起始码零拷贝，同时支持混用 3/4 字节起始码）；短 GOP 调整为 `fps*3/10`（~300 ms，减少 33% 大体积 IDR）；
    - `tools/UnifiedHost.Platform/Platform/DesktopCapture.cs`：FFmpeg VAAPI 回退路径在 1:1 不缩放时省略冗余 `w:h`（保留默认缩放画质）。
  - Linux 图文剪贴板双向同步与中文输入：
    - `tools/LinuxUnifiedHost/Program.cs`：本机存在 `/usr/bin/xclip` 时默认开启剪贴板（保留 `--clipboard` / `--no-clipboard` 开关）；
    - `tools/LinuxUnifiedHost/{X11Desktop.cs,LinuxPlugins.cs}`：`XcbDesktop` 新增复用长连接的 `ReadClipboardOwner()`，将 `RequireLogin(false)` 缓存延至 2000 ms；`LinuxPluginBackend` 实现 `IHostClipboardBackend` 与 `IHostClipboardImageBackend` 并在 `GetCapabilities()` 宣告 `Clipboard`、`ClipboardImage`、`TextInput = true`，修复 `PollClipboard` 在剪贴板为空/非文本时每 300ms 反复 fork `xclip` 与新建 X11 连接的问题（消除实测 8.3 次/秒子进程 fork 开销），通过 X11 `CLIPBOARD` 持有者 XID + SHA-256 哈希实现空闲零 `xclip` 轮询与防回声；
    - `tools/UnifiedHost.Platform/Platform/{X11Connection.cs,DesktopInput.cs}`：新增 `ForegroundWindowClass()` 与 `X11Input.Text()` 剪贴板粘贴路径（优先通过 `xclip` 写入 UTF-8 并按当前前台窗口是否为终端自动发送 `Ctrl+Shift+V` 或 `Ctrl+V`，同时抑制剪贴板回声，无 `xclip` 时回退 `Ctrl+Shift+U`），兼容无输入法桌面（如 Openbox）及浏览器/编辑器/终端。
  - 验证结果：`npm run build:linux` 0 错误（自动产出 38 KB `vd-vaapi-capture`）、`npm run test:unified` 37/37 全通过；`:0` 与 `:1` 1080p60 零拷贝 CPU 与解码像素一致性验证通过；同步更新 `docs/spec/unified-host.md`。

### Linux 原协议性能优化与动态切换 X11 Display

- ✅ [2026-12-31] 优化 Linux 原协议视频采集/编码 CPU 占用并打通原协议动态切换本机 X11 Display（`:0` ↔ `:1`）。
  - 性能优化：
    - `tools/UnifiedHost.Platform/Platform/{DesktopOptions.Capture.cs,DesktopCapture.cs}`：`h264_vaapi` 优先改用全 GPU 管线（`-filter_threads 1`、`-vf format=bgr0,setsar=1,hwupload,scale_vaapi=w=<W>:h=<H>:format=nv12`、`-threads 1 -compression_level 7`），消除 CPU `swscale` 缩放与 `bgr0→nv12` 色彩转换（本机 Celeron 3865U 实测 1080p60 FFmpeg CPU 从 `90.2%` 降至 `41.4%`，直降 54%；`:1` Xvnc 实测 `40.3%`），旧驱动首帧失败时自动平滑回退 CPU `swscale` VAAPI；`CaptureAsync` 单会话复用同一个 `CancellationTokenSource` 消除 60 fps 下 120 次/秒 CTS 与定时器分配；
    - `tools/UnifiedHost.Platform/Platform/DesktopAudio.cs`：`parec` 循环复用 `3840 B` 音频读取缓冲。
  - 原协议动态切换 Display：
    - `src/VirtualDesktop.Protocol.Core/{HostBackends.cs,OriginalControlSessionHandler.cs}`（同步 `tools/ProtocolCoreTemplates/`）、`tools/UnifiedHost.Platform/{InputBackends.cs,UnifiedDesktopService.cs}`、`tools/LinuxUnifiedHost/{LinuxPlugins.cs,Program.cs}`：新增 `IOriginalInputBackend.ReloadDisplay()`（锁内安全释放旧键鼠并按新 DISPLAY 重建 XTEST）、`OriginalControlSessionHandler.RequestDisplayReload()` 与 `UnifiedDesktopService.NotifyDisplaySwitched()`，实现不断开原协议四通道热重启 FFmpeg 与重发 `FormatChanged`；双向打通 WPF 辅助插件 `config.set (scope: "desktop.x11Display")` 精确切换与原生原协议 `SwitchMonitor` 跨 Display 轮换（手机/Quest 同样支持）。
  - 验证结果：`npm run build:linux` 0 错误、`npm run test:unified` 37/37、`Client.Wpf` Release 0 警告 0 错误全通过；本机实测 `format=bgr0,setsar=1,hwupload,scale_vaapi` 1080p60（`:0` 41.4%、`:1` 40.3%）通过（未中止用户当前运行的 38850 实机宿主，待重启后可补跑隔离端口回归）；同步更新 `docs/spec/unified-host.md`。

### Linux 办公模式高性能采集优化（XDamage + MIT-SHM + 双缓冲 + SSE4.2）

- ✅ [2026-12-31] 优化 `LinuxUnifiedHost` 办公模式 CPU 占用（双核 Celeron 3865U @ 1.80 GHz 上从 ~60% 降至静止 4.7% 单核 / 2.3% 整机、20 Hz 局部打字 14.3% 单核 / 7.2% 整机，`Xvnc` 降至 0.0%–0.7%）。
  - 改动文件：`tools/LinuxUnifiedHost/X11Desktop.cs`（在既有 XCB 连接上新增 `ReadActiveScreen` 直接查 XRandR 消除每帧 2 次新建/销毁 X11 连接，对 `RequireDesktop(false)` 的 `XScreenSaver` 查询加 200 ms 短期缓存消除发包循环数百次/秒同步往返）、`tools/LinuxUnifiedHost/X11OfficeCapture.cs`（接入 `libxcb-damage.so.0` `BOUNDING_BOX` 脏区追踪 + `RandR ScreenChangeNotify` + `libxcb-shm.so.0` 共享内存抓屏并在挂载后即刻 `IPC_RMID` 防泄漏 + 双缓冲复用 `byte[]` 消除 8.3 MB/帧 LOH GC + `Vector128<uint>` 单遍拷贝并填充不透明 Alpha，实现 `IOfficeDirtyHint` 并在缺失扩展时优雅回退）、`tools/LinuxUnifiedHost/LinuxUnifiedHost.csproj`（启用 `AllowUnsafeBlocks`）；同步更新 `docs/spec/unified-host.md`。
  - 验证结果：`HostTests` 1,234/1,234、`npm run build:linux` 0 错误、`npm run test:unified` 37/37、`npm run test:linux:fusion` 28/28 全通过；1920×1080 实机稳态压测：静止空闲 `host=4.67% / xvnc=0.00%`（0 额外抓屏），20 Hz 局部文字刷新 `host=14.33% / xvnc=0.67%`（19.7 fps，12.9 KB/s），退出后 `ipcs -m` 零共享内存泄漏。

### Linux 统一宿主全量对齐与归并 `virtual-desktop-server`

- ✅ [2026-12-31] 将 Linux 服务端彻底统一到 `virtual-desktop-streamer-rebuild`（`LinuxUnifiedHost`），迁移底层平台文件至 `tools/UnifiedHost.Platform/Platform/` 并移除旧 `subproject/virtual-desktop-server`，同时完整补齐办公模式 ClearCodec+RemoteFX、RemoteApp 单窗口、X11 动态虚拟分辨率、`:0`/`:1` 自动发现与客户端动态切换以及一键公网扫码入网。
  - 迁移文件：将 13 个共用平台文件迁入 `tools/UnifiedHost.Platform/Platform/`，将 `X11DisplayResolutionBackend.cs` 放入 `tools/LinuxUnifiedHost/`，更新 `tools/UnifiedHost.Platform/UnifiedHost.Platform.csproj` 彻底消除对 `virtual-desktop-server` 的依赖。
  - 功能升级：
    - `tools/UnifiedHost.Platform/Platform/X11Connection.cs`：新增 `DiscoverDisplays()` / `SelectDisplay()` / `EnsureActiveDisplay()`，通过 `libc` `setenv/unsetenv` 同步原生环境并预先解析 MIT Xauthority 二进制记录中的 Display 编号（按编号精确匹配 SDDM `/tmp/xauth_*` 的 `:0` 与 `~/.Xauthority` 的 `:1`，消除不匹配凭证试连导致的 `libxcb` `Authorization required` 误报），隔离测试下严格限定在隔离 Xvnc。
    - `tools/LinuxUnifiedHost/{X11AppWindows.cs,X11Desktop.cs,LinuxPlugins.cs,Program.cs}`：`XcbDesktop` 升级实现 `IMoveAwareAppWindows`（`windowSingle` / `windowMove` / 稳定排序 / `active` / 弹窗合并边界 / `noMaximize` / 远程 `window.resize` / 聚焦裁剪 / 拖动监听）；`XcbDesktop.RequireDesktop()` 区分真正锁屏/外部屏保与已解锁 `logind` 会话的 Xorg/Xvnc 内置空闲黑屏（`HasLogin && state==1 && kind==0 BLANKED` 时实时复核 `LockedHint=no` 后自动 `xcb_force_screen_saver(RESET)` 唤醒，修复 `:0`/`:1` 空闲后办公连接报 `office_desktop` 看不到画面与无法鼠标唤醒的问题）；注入 `X11DisplayResolutionBackend`（策略 A 动态分辨率与 CVT 临时模式自动回收）；支持客户端经 `config.set (scope: "desktop.x11Display")` 动态切换 `:0`/`:1` 并重建 XCB 与 XTEST 输入；新增 `--join` 一键准备 `plugin-token.txt`、`remote-gamepad.json` 并拉起 `BrowserMedia --bind-relay-web` 扫码入网。
    - 同步更新 `docs/design/unified-host.md`、`docs/spec/unified-host.md`、`docs/usage/linux-fusion.md` 与 `scripts/test-linux-fusion.py`。
  - 验证结果（删除 `subproject/virtual-desktop-server` 后复测）：
    - 无 `DISPLAY`/`XAUTHORITY` 实机验证 `env -u DISPLAY -u XAUTHORITY npm run start:linux -- --list` 自动识别用户 `as` 的 `:0 (1920×1080)`；
    - `npm run build:linux` 0 错误；`npm run test:linux:fusion` 28/28 项全通过（含 `vdf1.clear-rfx.4` 首帧、RemoteApp 单窗口裁剪/缩放、X11 `1280×720` 动态分辨率切换与还原、屏保保护与 Openbox 窗口切换）；
    - `npm run test:unified` 37/37 全通过；`npm run package:linux` 通过 45 项核验（`virtual-desktop-linux-x64.tar.gz`，`12,835,121 B`，SHA-256 `e00d86a59a7d477e80eac8a5eb3861f37e0d8e4e89bc90edc7efcfb5b4747992`）；
    - `virtual-desktop-streamer` `HostTests` 1,234/1,234、`BrowserMediaSmoke` 49/49、`Client.Wpf` 0 警告 0 错误全部通过。
  - 发布同步与清理：`virtual-desktop-linux-x64.tar.gz`（`12,835,121 B`，SHA-256 `e00d86a59a7d477e80eac8a5eb3861f37e0d8e4e89bc90edc7efcfb5b4747992`）与 `.sha256` 已同步至备份快照 `withplugin/AASC/Tools/StreamerBackups/clear-rfx-single-20261231-5586941d5fcb`、`/mnt/AASC/build/virtual-desktop/` 与外网 `as@120.79.245.103:/home/as/a/virtual-desktop/`；`http://120.79.245.103/mnt/virtual-desktop/` 与 `https://c.aasc.us/mnt/virtual-desktop/` 清单与下载校验全通过，旧临时打包目录已清理；同时已将本机原 `vd-server` 公网凭证无损迁移至 `~/.local/share/aasc/linux-unified/remote-gamepad/` 并就绪 `browser/BrowserMedia`。

### Linux X11 原协议统一宿主支持办公和任务栏融合

- ✅ [2026-12-29] `LinuxUnifiedHost` 通过 `--plugin-address` 显式启用同进程插件。`X11Desktop`、`X11AppWindows`、`X11Properties` 与 `X11OfficeCapture` 对接同一显示器、窗口管理器、输入和差分画面。无管理器时保留办公。检测到屏保时拒绝清单、插件输入和办公画面。
  - `npm run test:linux:fusion` 和配套脚本连续 5 轮各 20 项通过。核心 6/6、通用 37/37、隔离 60/60，Windows 交叉编译 0 错误，Linux 发布核对 45 项。61 的 WPF 通过真实点击 Explorer 任务栏切换应用，公网主机以 UDP 打洞直连。见[自测记录](self-test.md#fusion-20261229)。
  - `npm run package:linux` 产出 `virtual-desktop-linux-x64.tar.gz`，12,765,803 B，SHA-256 `6b8b112b2df2ff0cb33abe440265e3d8ade1adb6da460b0ba37e5a6f3e774162`。已同步至备份和公网，见[启动与连接](usage/linux-fusion.md)。

### Windows 61 双宿主隔离部署

- ✅ [2026-12-28] 在 192.168.1.61 的 `D:\AASC\Tools` 分别部署 `VirtualDesktop.Net10\20261228-0abbde2e` 和 `VirtualDesktop.Patch\20261228-0abbde2e`。两份 `README-61.txt` 记录版本、文件摘要、独立插件路径和验证边界。原安装目录保持不变。
  - `npm run build:windows` 为 0 错误，`npm run test:unified` 通过 37/37。统一宿主清单 67 项逐文件核对，另校验 FFmpeg 和 GPU 资源。非交互会话 0 无法初始化桌面输入，在会话 3 使用 `run-net10-isolated.ps1 -PreflightOnly -CheckCompute -Seconds 16` 通过。偏移端口的隔离进程 11332 通过 TLS 网关、三插件和窗口列表验证，退出后测试端口与临时身份均已清理。
  - WPF 在 1152×720 下实测常规路径 410 帧、25.62 fps、0 丢帧，计算路径 417 帧、26.06 fps、2 丢帧。两者都有音频，客户端帧延迟 p95 分别为 10 ms 和 13 ms。本轮未切换生产端口做统一宿主直连。
  - 从原始 `VirtualDesktop.Streamer-src.exe` 使用 `npm run patch:media` 生成独立副本，配套新版 net471 Host、SDK、三插件与 40 项原版依赖。保留 441289 条元数据及 129697 个未改动的方法体。修改后的副本不再具有原厂有效签名。
  - 核实 `App.Main` 入口及 `OnStartup` 中唯一的引导调用。在独立 CLR 进程实际调用副本引导，加载仪表盘并读取 12301 字符页面，验证 GPU 插件独立加载、卸载和标准 RemoteGamepad 的 97 个方法预编译。实测新接口可读取，原版后端的独立平台视频能力关闭。未运行第二个完整原版 EXE，未复制生产账号、令牌或 Relay 绑定。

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
