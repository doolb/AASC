# 文本复制、中文输入转发与原协议用户名认证设计

## 背景与目标

当前 `RemoteGamepad` 插件与主域 `Plugin.Host` 仅支持 PC 扫描码按键转发，无法输入中文或非基础 ASCII 字符，且缺少客户端与宿主之间的文本剪贴板同步机制。同时，原协议直连客户端仅持有 Streamer 配置的原协议用户名，不持有 `admin-token.txt` 管理令牌。

本次扩展目标：
1. 在插件媒体/控制端口（默认 38960）支持以 Streamer 已配置的原协议用户名作为会话认证令牌，同时保持管理端口（默认 38890）严格使用 `admin-token.txt` 或本机回环认证。
2. 为插件会话新增 Unicode 文本输入转发（`input.send` + `kind: "TextInput"`），支持中文输入法上屏文本及多语言字符注入宿主前台窗口。
3. 新增文本剪贴板读写与按需变更订阅协议（`clipboard.get`、`clipboard.set`、`clipboard.subscribe`、`clipboard.text`、`clipboard.accepted`）。

## 接口与协议设计

### 1. SDK 扩展（`src/Plugin.Sdk/IHostMediaServices.cs`）
- `HostInputKind` 新增 `TextInput`；`HostInputCommand` 新增 `string? Text`。
- `HostMediaCapabilities` 新增 `bool Clipboard` 与 `bool TextInput`。
- 新增可选接口（保持旧插件与旧测试替身兼容）：
  - `IHostAccountAuthentication`：`bool AuthenticateAccount(string account)`
  - `IHostClipboardSession`：`HostClipboardSnapshot? GetClipboardText()`、`void SetClipboardText(string text)`、`HostClipboardSnapshot? ReadClipboardChange(long lastSequence)`
  - `HostClipboardSnapshot`：`{ long Sequence, string Text }`

### 2. 原协议用户名认证（38960 端口）
- `NativeMediaBackend` 从 `VirtualDesktop.Streamer.StreamerSettings.Default.Accounts` 读取各平台已配置的非空用户名集合（通过反射读取 `IDictionary` 内的 `IEnumerable<string>`，不依赖混淆方法名）。
- `RemoteGamepadPlugin` 在 `session.authenticate` 校验顺序：
  1. 本机回环免令牌（`LoopbackAccessPolicy.IsAllowed`）
  2. 管理令牌（`host.Authenticate("Bearer " + token)`）
  3. 原协议用户名（`(host as IHostAccountAuthentication)?.AuthenticateAccount(token) == true`）
- 拒绝空字符串或纯空白用户名；管理端 `ManagementServer`（38890）不接入用户名认证，保持插件上传/启停的安全边界。

### 3. Win32 Unicode 文本注入与剪贴板（`src/Plugin.Host/Win32TextClipboard.cs`）
- **Unicode 输入注入**：
  - 使用完整 Win32 `INPUT` 联合体（包含 `MOUSEINPUT`、`KEYBDINPUT`、`HARDWAREINPUT` 以确保 x86/x64 `cbSize` 准确）调用 `SendInput`。
  - 使用 `KEYEVENTF_UNICODE (0x0004)` 注入 BMP 字符及 UTF-16 代理对（高/低代理成对发送），将 `\r\n`/`\n` 映射为 `VK_RETURN (0x0D)`，`\t` 映射为 `VK_TAB (0x09)`；单次请求文本长度限制 `1..65536`。
  - `NativeMediaBackend.SendInput` 在处理 `TextInput` 时不依赖 `VirtualDesktop.InputInjection` 共享内存或 `NativeInputMerge`，因此在无视频、Compute 视频、原厂插件视频及原协议直连活跃（`NativeActive == true`）时均可用，仍受 `HostMediaHub` 单一控制租约保护。
- **剪贴板读写与变更检测**：
  - 通过 `user32.dll` / `kernel32.dll` 读写 `CF_UNICODETEXT`（带短重试防止被其他进程短暂占用），单次文本长度限制 `<= 262144` 字符。
  - 使用 `GetClipboardSequenceNumber()` 检测变更；写入时在 `CloseClipboard()` 之后（仍在互斥锁内）记录 `lastWrittenSequence`，`ReadClipboardChange` 跳过由远端刚写入导致的序列号变化，避免回声循环。

### 4. 插件 WebSocket 协议（`plugins/RemoteGamepad/RemoteGamepadPlugin.cs`）
- `session.ready` 新增 `clipboard` 与 `textInput` 能力字段；不改变握手阶段的默认消息顺序。
- `input.send` 收到 `kind == "TextInput"` 时直接交由 `session.SendInput` 执行（即使当前处于 `NativeVideoBridge` / `DirectVideoBridge` 视频会话）。
- 新增剪贴板消息（需已认证）：
  - `clipboard.get` → 回复 `clipboard.text`（`data`、`sequence`）。
  - `clipboard.set` → 校验 `data != null` 且长度 `<= 262144` → 写入宿主剪贴板并更新 `lastClipboardSequence` → 回复发送方 `clipboard.accepted`（`sequence`），并向其他已订阅 `clipboard.subscribe` 的控制端推送 `clipboard.text`（跳过发送方防回声）。
  - `clipboard.subscribe`（`enabled`）→ 管理订阅连接集合；仅当订阅集合非空时，每 300ms 轮询 `ReadClipboardChange` 并在宿主剪贴板变更时向订阅者广播 `clipboard.text`。

## 异常与兼容边界
- `SendInput` 返回计数不足或剪贴板被长期锁定时抛出显式异常（附带 `NativeErrorCode` 与 `sent/batch.Length`）；`NativeMediaBackend` 在 `TextInput` 遭遇 `Win32Exception`（如标准权限宿主向管理员窗口注入被 UIPI 拦截）时，自动回退为临时写入剪贴板并通过 `SYSTEM` 级 `VirtualDesktop.InputInjection` / `NativeInputMerge` 注入 `Ctrl+V` 后恢复原剪贴板。插件在 `input.send` 捕获 `InvalidOperationException` / `ArgumentException` / `Win32Exception` / `TimeoutException` 并回传 `operation.error`，不断开控制/辅助 WebSocket 会话。
- `NativeMediaBackend.SendInput` 处理 `KeyDown` 时对本次目标扫描码写入状态 `3`（`Down | Pressed`）并在投递后复位为 `1`（`Down`），`NativeInputMerge.Merge` 在已存在同键槽位时按位合并 `Pressed (2)` 标志，支持键盘长按连发脉冲。
- 绝对指针模式（`absolutePointerMode`: `"mouse"` | `"touch"`，默认 `"mouse"`）复用 AASC WebSocket `config.set`（`scope: "input.pointerMode"`）与 `config.current` 持久化并广播，宿主经可选接口 `IHostPointerModeSettings` 同步 `StreamerSettings.Default.UseTouchInput` 与 `IInputInjection.UseTouchInput(bool)`，支持普通鼠标与 Windows 触屏实时切换。
- 未订阅 `clipboard.subscribe` 的旧客户端或既有自测收到的初始消息流完全不变。
- 非 Windows 宿主环境（如 Linux 自测）`NativeMediaBackend` 报告不可用，可通过假后端验证协议、校验、租约与订阅推送逻辑。


## 图片双向复制扩展

### 协议与容量
- 能力位：`session.ready` 新增 `clipboardImage: true`（旧客户端忽略未知字段）。
- 传输格式：统一使用无损 PNG 字节流，单张上限 **8 MiB**（`8 * 1024 * 1024`），强制校验 PNG 签名（`89 50 4E 47 0D 0A 1A 0A`）及解码尺寸上限（最大 `8192×8192` 且总像素不超过 `64M`），防止解压炸弹与内存溢出。
- 帧类型：
  - 客户端拉取宿主图片：发送 JSON `{ type: "clipboard.image.get", id }`；宿主有图片时先回发元信息 `{ type: "clipboard.image", id, sequence, size }`，再发送 WebSocket Binary 帧（首字节 `4` + PNG 原始字节）；无图片时回发 `{ type: "clipboard.image", id, sequence, size: 0 }`。
  - 客户端发送图片到宿主：直接发送 WebSocket Binary 帧（首字节 `4` + PNG 原始字节，上限 `8 MiB + 1`）；宿主校验并同时写入 `CF_DIB` 与注册格式 `"PNG"`，回发 `{ type: "clipboard.image.accepted", sequence, size }`，并向其余已订阅客户端广播元信息与 Binary 帧 `4`。
  - 宿主剪贴板变更监听：`WatchClipboardAsync` 检测到序列号变化且非本进程写入回声时，按变化类型（文本或图片）分别推送 `clipboard.text` 或 `clipboard.image` + Binary 帧 `4`。

### 纯 C# PNG ↔ DIB 编解码
- 新增 `ClipboardImageCodec`（无第三方依赖，兼容 `net471` 与 `net10.0`）：
  - 读取宿主剪贴板时，优先直读 `"PNG"` 格式，否则读取 `CF_DIB` / `CF_DIBV5`（支持 24-bit BGR / 32-bit BGRA、`BI_RGB` 与常见 `BI_BITFIELDS`、自底向上与自顶向下）编码为标准 PNG。
  - 写入宿主剪贴板时，将 PNG 解码为 32-bit BGRA `CF_DIB`（支持 PNG 8-bit 非隔行色型 0/2/3/4/6 与 5 种行滤波）并与原始 PNG 字节一同写入系统剪贴板。
