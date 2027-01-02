# Wintab 远程数位板转发设计（选项 A：全链路纯 Wintab）

> 状态：源码实现、双架构 `wintab32.dll` 交叉编译、全量自动化测试及 Linux `/dev/uinput` 实机验证已完成（2027-01-01）；Windows 实体数位板与绘图软件实机联调待在 Windows 环境验收。

## 1. 目标与范围

为 `virtual-desktop` 体系新增端到端**远程数位板（压感笔）转发**能力，满足以下核心约束：

1. **客户端采集端纯 Wintab**：仅在 `Client.Wpf`（Windows）接入本地 `wintab32.dll`（Wintab 1.4 C API）采集压感笔数据；不接入 Windows Ink / WPF `Stylus` 回退，不扩展 Android 或 Web 客户端。
2. **Windows 宿主全链路纯 Wintab（免内核驱动）**：通过宿主进程写入会话级共享内存环形队列（`WindowsPenOutput`），配合独立编译的原生用户态虚拟 **`wintab32.dll`（x64 + x86 双架构）** 向远端绘图软件投递标准 Wintab 1.4 消息（`WT_PACKET` / `WT_PROXIMITY` / `WTPacket` / `WTInfo` 等）。不安装内核驱动、不要求管理员提权或测试签名模式，且支持本机真实 `wintab32_real.dll` 代理透传。覆盖原版插件宿主（`Plugin.Host` / `net471`）与 `WindowsUnifiedHost`（`net10.0`）。
3. **Linux 宿主原生虚拟数位板**：`LinuxUnifiedHost` 通过 `/dev/uinput` 懒创建虚拟数位板设备 `AASC Virtual Wintab Pen`，上报绝对坐标、压感、倾角、悬停距离及笔/橡皮擦/侧键事件，并按当前采集显示器与 X11 虚拟根屏幕精确换算坐标。原生兼容 Linux 绘图软件（Krita / Blender / GIMP / Inkscape）以及 Wine 内的 `wintab32.dll`（经 X11 XInput2 映射）。
4. **通道与权限边界**：复用现有 `RemoteGamepad` 插件 WebSocket 通道（覆盖插件视频、办公模式与单窗口融合），不改动原协议 TCP 38820 固定结构。权限沿用现有 `input` scope 与 `HostMediaHub` 单一控制租约。

## 2. 线缆协议设计

### 2.1 能力协商（`session.ready`）

在 `RemoteReply` 新增可选字段（`EmitDefaultValue = false`，完全兼容旧客户端与旧宿主）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `pen` | `bool` | 当会话具备 `input` 权限且宿主 `IHostPenSession.PenAvailable == true` 时为 `true` |
| `penBackend` | `string?` | `"wintab-bridge"`（Windows 宿主）或 `"uinput"`（Linux 宿主） |

### 2.2 高频二进制笔帧（`PenWire.Kind = 6`）

现有插件 WebSocket 二进制帧前缀占用：`1` 音频 PCM、`2` 视频、`3` 截图、`4` 剪贴板 PNG、`5` 办公帧（`OfficeWire.Kind`）。远程数位板使用未占用的前缀字节 **`6`**，固定总长度 **25 字节**（1 字节前缀 + 24 字节小端载荷），避免 200~300Hz 高频绘画时的 JSON 序列化与 GC 抖动：

| 载荷偏移 | 类型 | 字段 | 范围与说明 |
|----------|------|------|------------|
| 0 | `uint8` | `version` | 固定 `1` |
| 1 | `uint8` | `reserved0` | 固定 `0` |
| 2 | `uint16` | `flags` | `bit0`: `InRange`（悬停入屏）；`bit1`: `TipDown`（笔尖接触）；`bit2`: `Barrel1`（下侧键）；`bit3`: `Barrel2`（上侧键）；`bit4`: `Eraser`（橡皮擦/笔尾倒置）；`bit5`: `Cancel`（强制取消并离屏） |
| 4 | `uint32` | `seq` | 单调递增序号，宿主拒绝旧序号乱序包（`Cancel` 除外） |
| 8 | `uint16` | `x` | 归一化 X，`0..65535`（对应远端采集画面 `[0.0, 1.0]`） |
| 10 | `uint16` | `y` | 归一化 Y，`0..65535`（对应远端采集画面 `[0.0, 1.0]`） |
| 12 | `uint16` | `pressure` | 归一化压感，`0..8191`（8192 级；`InRange=0` 或 `TipDown=0` 时必须为 `0`） |
| 14 | `int16` | `tiltX` | X 倾角，`-900..900`（单位 `0.1°`，即 `-90.0°..+90.0°`） |
| 16 | `int16` | `tiltY` | Y 倾角，`-900..900`（单位 `0.1°`，即 `-90.0°..+90.0°`） |
| 18 | `uint16` | `twist` | 笔杆旋转，`0..3599`（单位 `0.1°`） |
| 20 | `uint16` | `distance` | 悬停距离，`0..255`（落笔时为 `0`，悬停且设备未上报距离时填默认值 `64`） |
| 22 | `uint16` | `reserved1` | 固定 `0` |

## 3. SDK、HostMediaHub 与插件层设计

1. **`Plugin.Sdk/IHostPenSession.cs`（向后兼容扩展）**：
   - 新增 `[Serializable]` 类型 `HostPenFrame`（保证 `net471` 跨 AppDomain 透明代理可序列化）与可选接口 `IHostPenSession`：
     - `bool PenAvailable { get; }`
     - `string? PenBackend { get; }`
     - `void SendPen(HostPenFrame frame);`
     - `void CancelPen();`
2. **`Plugin.Host/HostPen.cs`**：
   - 定义 `IPenOutput`（`Available`、`BackendName`、`Send(HostPenFrame)`、`Cancel()`）及 `IHostPenBackend`（`IPenOutput? PenOutput { get; }`），使 `LinuxPluginBackend`、`WindowsPluginBackend` 与单测替身均可注入自定义后端；原版 Windows `NativeMediaBackend` 自动创建 `WindowsPenOutput`。
   - `HostMediaHub` 在 `inputGate` 内维护 `penActive`、`penOwnsLease`、`penAge`（`Stopwatch`）与 `penTimer`（1500ms 活跃看门狗）。
   - 互斥规则：
     - 同一时刻仅 `inputOwner` 可发笔帧；
     - 若多点触控 `contacts.Length != 0` 活跃，拒绝笔帧（`touch_active`）；若 `penActive == true`，拒绝冲突的普通指针注入（`pen_active`），但允许键盘按键（画师快捷键如 `Ctrl+Z`/`Space`/`Alt`）与 `ReleaseAll` 正常执行；
     - `ReleaseInput` / `DropOwner` / `Revoke` / `Close` / 1500ms 超时均自动调用 `CancelPen()`，向后端提交离屏归零帧并释放独占租约。
3. **`RemoteGamepadPlugin`**：
   - `ReceiveAsync` 识别前缀 `6` 且总长 25 字节的二进制帧，解析为 `RemoteRequest { Type = "input.pen", BinaryData = payload }`，零 JSON 分配。
   - `RemoteAccess.Allows("input.pen")` 映射至 `Has("input")`。
   - 收到非法帧长度/版本或越权时拒绝并取消该会话笔态；收到 `input.release` 时同步触发 `CancelPen()`。

## 4. Windows 宿主：共享内存桥与原生虚拟 `wintab32.dll`

### 4.1 跨 32/64 位共享内存 ABI（`wintab_shm.h`）

宿主进程（64 位 `VirtualDesktop.Streamer.exe` 或 `WindowsUnifiedHost.exe`）与目标绘图软件（64 位 PS/CSP/Krita/Blender 或 32 位 SAI1）通过同一当前登录会话对象通信：

- 共享内存对象：`Local\AascWintabBridgeV1_Shm`
- 事件对象：`Local\AascWintabBridgeV1_Evt`（AutoReset 或 ManualReset + 序列号比较，保证多绘图软件同时打开也能不丢包：设计采用 **ManualReset 事件 + 消费者游标序列号** 或低延迟 `WaitForSingleObject(evt, 8)` 唤醒轮询，避免多消费者互相抢走 AutoReset 信号！）
- 结构体全部使用 `#pragma pack(push, 1)` 与定长整型（`uint32_t / int32_t / uint64_t / uint16_t / int16_t`），总大小 64 + 256 × 32 = **8256 字节**：
  - `AascWintabShmHeader`（64B）：`magic = 0x57544141 ("AAWT")`, `version = 1`, `hostPid`, `desktopLeft`, `desktopTop`, `desktopWidth`, `desktopHeight`, `monitorLeft`, `monitorTop`, `monitorWidth`, `monitorHeight`, `active`, `lastUpdateTickMs`, `writeSeq`（单调原子递增）, `reserved`。
  - `AascWintabSlot[256]`（每槽 32B）：`seq`, `timestampMs`, `screenX`, `screenY`, `normX`, `normY`, `pressure`, `tiltX`, `tiltY`, `twist`, `distance`, `flags`, `buttons`。

### 4.2 宿主端 `WindowsPenOutput.cs`

- 仅在 Windows 交互式用户会话普通桌面启用（与 `WindowsTabletOutput` 一致，通过 `OpenInputDesktop` 检查 `Default` 桌面，拒绝系统服务或锁屏/UAC 安全桌面）。
- 收到 `HostPenFrame` 后读取当前活动显示器与虚拟桌面边界，计算物理屏幕像素坐标 `(screenX, screenY)`，写入 `slots[writeSeq & 255]`，内存屏障后原子递增 `writeSeq` 并置位共享事件。
- 若客户端发来 `Cancel` 或离屏，写入 `flags = 0, pressure = 0` 的离屏槽位并清 `active = 0`。
- 当需要同步系统光标（如在绘图软件界面点击工具栏或悬停定位）时，仅在 `InRange` 更新且坐标变化时调用 `SetCursorPos(screenX, screenY)` 移动光标，不额外注入 `MOUSEEVENTF_LEFTDOWN` 以免与 Wintab `PK_BUTTONS` 产生双点击；真正的绘画点击/菜单点击由目标 Wintab 软件或常规鼠标接管。

### 4.3 原生虚拟 `wintab32.dll`（`native/wintab-bridge/`）

在开发机 `192.168.1.39` 使用 `x86_64-w64-mingw32-gcc` 与 `i686-w64-mingw32-gcc` 静态编译输出 `x64/wintab32.dll` 与 `x86/wintab32.dll`（无任何外部 CRT/GCC DLL 依赖）：

1. **标准 Wintab 1.4 导出表（`.def` 精确导出，32 位无 `@N` 修饰）**：
   - `WTInfoA`, `WTInfoW`, `WTOpenA`, `WTOpenW`, `WTClose`, `WTEnable`, `WTOverlap`, `WTGetA`, `WTGetW`, `WTSetA`, `WTSetW`, `WTPacket`, `WTPacketsGet`, `WTPacketsPeek`, `WTDataGet`, `WTDataPeek`, `WTQueuePacketsEx`, `WTQueueSizeGet`, `WTQueueSizeSet`, `WTConfig`, `WTExtGet`, `WTExtSet`, `WTMgrOpen`, `WTMgrClose`。
2. **`WTInfoA/W` 能力声明**：
   - 声明 Wintab 1.4 规格、1 个虚拟设备 `AASC Remote Wintab`、2 个物理光标（Cursor 1 = Stylus 笔尖；Cursor 2 = Inverted Eraser 橡皮擦）、压感量程 `0..8191`、输出量程 `0..65535`、`DVC_ORIENTATION`（Azimuth `0..3600`、Altitude `-900..900`、Twist `0..3600`）。
3. **动态 `PACKET` 位序打包**：
   - 严格按 Wintab 1.4 位掩码从低到高依次打包 `PK_CONTEXT` → `PK_STATUS` → `PK_TIME` → `PK_CHANGED` → `PK_SERIAL_NUMBER` → `PK_CURSOR` → `PK_BUTTONS` → `PK_X` → `PK_Y` → `PK_Z` → `PK_NORMAL_PRESSURE` → `PK_TANGENT_PRESSURE` → `PK_ORIENTATION` → `PK_ROTATION`。
   - 坐标变换：将物理屏幕坐标 `(screenX, screenY)` 按 `HCTX` 的 `lcSysOrg/lcSysExt` 与 `lcOutOrg/lcOutExt` 精确线性映射，同时遵守 `lcOutExtY < 0`（Y 轴翻转）惯例。
   - 角度反算：由 `(tiltX, tiltY, twist)` 精确计算 `ORIENTATION { orAzimuth, orAltitude, orTwist }`，使 PS/CSP/SAI/Krita 倾斜笔刷角度准确一致。
4. **分发线程与消息派发**：
   - 首个 `WTOpen` 创建后台轮询/等待线程监听 `Local\AascWintabBridgeV1_Shm`；发现新槽位后遍历活动且 `enabled` 的 `HCTX`，写入环形包队列，按 `InRange` 边沿 `PostMessage(hwnd, lcMsgBase + WT_PROXIMITY_OFF, hctx, MAKELPARAM(inRange, 1))`，按新包 `PostMessage(hwnd, lcMsgBase + WT_PACKET_OFF, serial, hctx)`。
   - 宿主失活超时（`now - lastUpdateTickMs > 2000ms`）且上下文仍处于 `inRange` 时，DLL 自身兜底补发离屏 `WT_PROXIMITY(0)`，防止宿主异常崩溃后绘图软件卡笔。
5. **真数位板代理透传（Proxy Fallback）**：
   - 启动时按优先级检查环境变量 `AASC_REAL_WINTAB_DLL` 或同目录 `wintab32_real.dll`。若存在，则同时加载真实 DLL：远程笔未激活时透传真实数位板调用，远程笔激活时优先输出远程笔流。
6. **绿色部署边界**：
   - 将对应架构 `wintab32.dll` 放入目标绘图软件 `.exe` 同目录即可生效（支持同步复制原驱动为 `wintab32_real.dll` 实现透传），不修改 `C:\Windows\System32` 或注册表。

## 5. Linux 宿主：`/dev/uinput` 虚拟数位板（`LinuxPenDevice.cs`）

1. **探测与懒创建**：
   - `Probe()` 仅打开并立即关闭 `/dev/uinput` 检查读写权限（不发布设备）；首次收到 `InRange=true` 合法笔帧时创建 `AASC Virtual Wintab Pen`。
2. **设备能力与 `UI_ABS_SETUP`**：
   - `EV_SYN`、`EV_KEY`（`BTN_TOOL_PEN=0x140`, `BTN_TOOL_RUBBER=0x141`, `BTN_TOUCH=0x14a`, `BTN_STYLUS=0x14b`, `BTN_STYLUS2=0x14c`）、`EV_ABS`（`ABS_X/Y 0..65535 res=100`、`ABS_PRESSURE 0..8191`、`ABS_TILT_X/Y -90..90 res=57`、`ABS_DISTANCE 0..255`）。
   - `UI_SET_PROPBIT -> INPUT_PROP_DIRECT`，保证 `libinput` / `udev` / X11 XInput2 将设备正确识别为直投数位板（`ID_INPUT_TABLET`），同时让 Wine 内置 `wintab32.dll` 自动映射出完整压感与倾角。
3. **X11 根屏幕绝对坐标映射**：
   - 读取当前采集显示器 `DesktopScreen(Left, Top, Width, Height)` 与 X11 根屏幕总宽高 `(rootW, rootH)`（由 `X11Connection` 复用已打开连接查询，避免逐帧重连）。
   - 换算公式：`absX = Clamp(Round((screen.Left + normX / 65535.0 * (screen.Width - 1)) / Math.Max(1, rootW - 1) * 65535.0), 0, 65535)`（Y 同理）。
4. **严格事件状态机**：
   - 笔尖与橡皮擦切换时，严格先发上一 `BTN_TOOL_* = 0` + `SYN_REPORT`，再发新 `BTN_TOOL_* = 1` + 轴数据 + `SYN_REPORT`（杜绝内核/libinput 拒绝双工具同时激活）。
   - 离屏/取消/切屏/切换 `DISPLAY`/断线时，归零 `BTN_TOUCH`, `BTN_STYLUS`, `BTN_STYLUS2`, `ABS_PRESSURE`, `BTN_TOOL_PEN`, `BTN_TOOL_RUBBER` 并提交 `SYN_REPORT`。

## 6. 安全与验收策略

- **安全边界**：不申请管理员提权、不安装内核驱动、不写入系统目录、不记录用户绘画轨迹到日志；日志仅记录后端可用性、错误类型及汇总计数。
- **Linux 实机验收（`192.168.1.39`）**：验证真实 `/dev/uinput` 创建、`evdev` 读取到的全轴/按键事件序列（入屏→悬停→落笔压感→倾角→侧键→切橡皮擦→离屏）、多屏根屏映射精度及 X11 `xinput` 设备识别。
- **Windows 端到端与交叉构建验收**：`192.168.1.39` 上使用 MinGW 编译 x64/x86 `wintab32.dll` 核对导出表无 `@N` 修饰且零额外 DLL 依赖；`dotnet test` 覆盖 `PenWire` 编解码、租约超时互斥、共享内存 ABI 字节对齐与 `PACKET` 位序打包、`Client.Wpf` 坐标与球坐标换算逻辑。
