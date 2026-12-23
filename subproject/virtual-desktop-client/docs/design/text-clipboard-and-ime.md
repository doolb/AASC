# 三端文本复制与中文输入转发设计

## 背景与目标

目前 `virtual-desktop-client` 的 Windows WPF、Web 与 Android 三端仅支持 PC 扫描码按键转发，启用中文输入法时会发送无效键码 `VK_PROCESSKEY (229)` 导致报错，且三端无法复制宿主剪贴板文本或向宿主转发中文字符串。此外，原协议直连模式（WPF 原协议直连与 Android `MainActivity`）此前未连接插件控制通道。

本次目标：
1. 三端插件连接均接入宿主 `TextInput` 中文/Unicode 转发与 `clipboard.*` 文本剪贴板同步/复制。
2. 修复 WPF 与 Web 在中文输入法开启时误发 `229`（`VK_PROCESSKEY`）的问题，并在桌面窗口/控制区支持本地输入法上屏即转发。
3. WPF 与 Android 的原协议直连模式使用已填写的原协议用户名（`Account`）自动在后台建立控制专用的插件 WebSocket 辅助连接，使直连模式下中文输入与文本复制同样可用（插件不可用时平滑降级）。

## 各端设计

### 1. Windows WPF（`src/Client.Wpf/`）
- **输入法与中文转发**：
  - `D3D11VideoHost.cs` 与 `NativeVideoWindow.Input.cs` 忽略 `0xE5`（`VK_PROCESSKEY`）与 `0xE7`（`VK_PACKET`），其中 `D3D11VideoHost` 在收到 `WM_KEYDOWN(0xE5)` 时不吞掉消息（`handled = false`），允许系统 IME 正常弹出候选框并产生 `WM_IME_COMPOSITION (0x010F)`。
  - `D3D11VideoHost` 监听 `WM_IME_COMPOSITION`（`GCS_RESULTSTR`，调用 `imm32.dll` `ImmGetContext`/`ImmGetCompositionStringW`），通过 `TextInput` 回调把视频聚焦下的中文上屏结果转发为 `input.send(kind: "TextInput", data)`。
  - `TouchPad` 控制区忽略 `Key.ImeProcessed`，并在 `PreviewTextInput` 捕获 IME 组合上屏文本或非 ASCII 字符转发为 `TextInput`（避免与普通英文 `KeyDown` 重复）。
  - 在“键盘 / 鼠标”面板增加“中文 / 文本输入与剪贴板”区：`TextInputBox` + “发送输入”按钮（整段文本直接注入宿主光标）。
- **文本复制 / 剪贴板**：
  - 在“键盘 / 鼠标”面板增加“读取宿主剪贴板”、“发送到宿主剪贴板”、“自动同步剪贴板”复选框（保存到 `windows.json` 的 `SyncClipboard`，默认开启）。
  - 支持 `clipboard` 能力且启用自动同步时，连接就绪发送 `clipboard.subscribe`；收到 `clipboard.text` 时写入本机 Windows 剪贴板（带短重试与 `isWritingLocalClipboard`/内容去重防止回声）；窗口通过 Win32 `AddClipboardFormatListener`（`WM_CLIPBOARDUPDATE`）及 `Activated` 监听本机剪贴板变化并实时通过 `clipboard.set` 推给宿主，窗口关闭时注销监听。
- **原协议直连辅助连接**：
  - `NativeVideoWindow` 在 `IsDirectMode` 下连接 `DirectRemoteSession` 后，使用同一 `Address`、插件 `Port`（默认 38960）和 `Account` 创建控制专用的辅助 `PluginSessionClient`（`startVideo: false`），专责 `TextInput` 与 `clipboard.*`；辅助连接失败仅记录日志与本地提示，不阻断原协议视频/音频。

### 2. Web 端（`web/index.html`）
- **中文输入转发**：
  - `keydown`/`keyup` 过滤 `event.isComposing || event.keyCode === 229 || event.key === 'Process'`。
  - 在“键盘与鼠标”面板新增中文/文本输入区：`#textInput` 输入框 + `#imeLive`（“上屏即转发”复选框，默认开启）+ `#sendText` 按钮。
  - `#imeLive` 开启时：中文输入法通过 `compositionstart` / `compositionend` 在选词上屏瞬间自动发送 `TextInput` 并清空输入框；非组合态单字符输入也即时转发，普通 `Enter`/`Backspace`（输入为空时）转发对应虚拟键。
- **文本复制 / 剪贴板**：
  - 新增 `#clipboardPull`（读取宿主剪贴板）、`#clipboardPush`（发送到宿主剪贴板）、`#clipboardSync`（自动同步开关，连接后默认勾选并订阅 `clipboard.subscribe`）、`#clipboardPreview`（只读预览框）与 `#clipboardCopyLocal`（复制宿主文本按钮）。
  - 启用自动同步时，收到宿主 `clipboard.text` 后自动调用 `copyLocalText` 尝试同步本机剪贴板；同时在页面监听非编辑态 `paste` 事件与窗口 `focus` 时的 `navigator.clipboard.readText()`（浏览器权限允许时），经去重自动通过 `clipboard.set` 同步到宿主。
  - 复制按钮优先调用 `navigator.clipboard.writeText`，在非 HTTPS 局域网 HTTP 环境下自动回退 `textarea.select() + document.execCommand('copy')`（避免自动接收时抢占焦点，自动静默写入仅优先 `navigator.clipboard.writeText`）。

### 3. Android 端（`android/`）
- **插件模式（`UnifiedActivity.cs`、`ImeEditText.cs`）**：
  - 增强 `ImeEditText`（增加 `SendKeyEvent` 拦截 `Enter`/`Del` 转发与输入法回调）。
  - 在 `UnifiedActivity` 的“键盘 / 鼠标”面板新增中文/文本输入（`ImeEditText` 实时监听输入法 `CommitText` 转发中文 + “系统键盘”按钮 + “发送输入”按钮）和剪贴板区（“读取宿主剪贴板”写入 `ClipboardManager`、“发送本机剪贴板”、“自动双向同步剪贴板”开关默认开启并自动 `clipboard.subscribe`、以及预览文本）；在 `OnWindowFocusChanged(true)` 回到前台时自动比对 `ClipboardManager` 并推送变化文本到宿主。
- **原协议直连（`UnifiedActivity.OpenVideoAsync` → `MainActivity.cs`）**：
  - `OpenVideoAsync` 仅向 `MainActivity` 传递 `address`、`port`（38960）与 `account`（不跨 Activity 传递管理 Token）。
  - `MainActivity` 在连接原协议后使用 `account` 在后台建立控制专用 `PluginSessionClient`（失败静默降级），就绪后自动订阅 `clipboard.subscribe` 并在 `OnWindowFocusChanged(true)` 时自动同步本机最新剪贴板到宿主（带 `lastSyncedClipboard` 防回声与“自动双向同步”开关）。
  - `MainActivity.SendText` 优先通过辅助插件会话发送 `TextInput` 转发中文；若辅助会话不可用再回退 `AndroidKeyMap.Character` 并提示；同时在“键盘 / 鼠标”面板提供“读取宿主剪贴板”与“发送本机剪贴板”按钮。

## 兼容与边界
- 辅助插件连接仅用于 `TextInput` 与 `clipboard.*`，不触发视频或音频租约，不影响原协议 4 通道。
- `clipboard.subscribe` 仅在客户端连接后按需发起，不破坏现有 `PluginSessionSmoke` 与 `test-ui.cjs` 握手检查。
- **输入法与键盘长按增强（2026-12-05）**：
  - WPF `D3D11VideoHost` 改用注册原生子窗口类（非 `"static"`）、响应 `WM_GETDLGCODE`、同步 WPF 键盘焦点并覆写 `TranslateAcceleratorCore`/`TranslateCharCore`，同时采集 `GCS_RESULTSTR`、`WM_IME_CHAR`、`WM_CHAR` 与 `WM_UNICHAR`（带短窗口去重），并在 `TouchPad` / 窗口 / `TextInputBox`（新增 `ImeLiveToggle`）提供统一 IME 转发。
  - Web 在 `#workspacePanel` 内增加离屏 `<textarea id="imeSink">`，在画面与触控板聚焦下直接支持系统中文输入法上屏转发。
  - Android `ImeEditText` 调整最小可见尺寸（`2dp`）与 `NoFullscreen`/`NoExtractUi` 标志，补充 `AfterTextChanged` 与 `DispatchKeyEvent(Multiple)` 提交捕获。
  - 键盘长按：`InputBridge.Key` 对重复 `KeyDown` 重武装 `KeyStateFlags.Pressed | Down (3)`；WPF、Web、Android 均放行非修饰实体键的长按重复，并为屏幕快捷按键增加 400ms 延迟 + 45ms 间隔连发定时器。
- **画面帧延迟显示与方向键扩展扫描码修复（2026-12-05）**：
  - 方向键与导航键：`DirectRemoteSession`、`Client.Core` 与服务端 `NativeMediaBackend` 在 `MapVirtualKey(vk, 4)` 基础上对扩展虚拟键（方向键 `37..40`、`PgUp/PgDn/End/Home`、`Insert/Delete`、`LWin/RWin/Apps`、`Numpad /`、`RCtrl/RAlt`）补齐 `0xE000` 前缀，避免 NumLock 开启时被误判为小键盘数字键；WPF `D3D11VideoHost.TranslateAcceleratorCore` 直接派发方向键与 `Tab` 防止被 WPF 焦点导航拦截。
  - 画面帧延迟显示：WPF 使用 `Stopwatch` 单调时钟记录 `接收→呈现` 帧处理延迟、解码耗时与帧间隔并展示在 `Metrics.Text` 与探针报告；Web 在 `#rtcMetrics` 展示 WebRTC 抖动缓冲/解码/RTT 或 fMP4 缓冲延迟；Android `MainActivity` 明确展示单调时钟接收→渲染帧延迟。
- **绝对指针普通鼠标/Windows 触屏切换与视频区相对鼠标修复（2026-12-06）**：
  - 绝对指针模式：三端（WPF、Web、Android）均提供“普通鼠标 / Windows 触屏”切换（仅绝对模式可用，默认普通鼠标），复用 `config.set(scope: "input.pointerMode")` 与 `config.current` 同步宿主 `IInputInjection.UseTouchInput`（直连模式经 `auxPlugin` 同步）。
  - 视频区相对鼠标：WPF `D3D11VideoHost` 改用 Win32 `WM_INPUT`（`RAWMOUSE`）读取硬件相对位移，彻底消除 `WM_MOUSEMOVE` 与 `SetCursorPos` 回中竞态；Web `#video` 响应 `#relative` 开关，结合 Pointer Lock 发送 `MouseRelative`。
  - 滚轮速度优化：`InputBridge.Mouse` 改为累加 `scrollY` 防单帧覆盖；WPF 视频区/控制区、Web `#video` 及 Android 滚轮与快捷按钮统一按每格 `±15` 缩放（与 Web `#pad` 一致）。


## 图片双向复制扩展（WPF / Web / Android）

- 协议通道：复用插件 WebSocket（直连模式经 `auxPlugin`），通过 `session.ready.clipboardImage` 探测能力；使用 Binary 帧类型 `4` 传输原始 PNG（上限 8 MiB），并配合 `clipboard.image.get` / `clipboard.image` / `clipboard.image.accepted` 元信息消息。
- 防回声：各端记录最近一次同步图片的 SHA-256 摘要，仅当本地或远端图片摘要变化时才同步。
- **WPF**：`WM_CLIPBOARDUPDATE` 与窗口激活时检测 `Clipboard.ContainsImage()`，用 `PngBitmapEncoder` 编码上传；收到宿主 Binary 帧 `4` 时用 `PngBitmapDecoder` 解码并 `Clipboard.SetImage` 写入本机；工具面板提供“发送图片 / 读取图片”按钮及状态显示。
- **Web**：监听 `paste` 事件直接读取图片项（经 Canvas 转 PNG）发送 Binary 帧 `4`；面板提供“读取宿主图片 / 发送剪贴板图片”按钮、接收图片缩略图预览与一键“复制图片到本机”（安全上下文走 `ClipboardItem`，非安全上下文降级下载/右键复制）。
- **Android**：新增无第三方依赖的 `ClipboardImageProvider`（`ContentProvider`，`content://com.aasc.virtualdesktopclient.clipboard/latest.png`）将收到的 PNG 写入缓存并通过 `ClipData.NewUri` 写入系统剪贴板；支持从系统剪贴板读取图片 URI 转 PNG 上传至宿主，工具面板提供读写按钮与缩略图预览。

Android 插件与原协议共用的 ImeEditText 应只发送已提交的文本。拼音、尚在修改的候选和已取消的预编辑不得发送。输入法单独结束组合时提交当前内容，重复结束不重发。切换仅观看、断连、后台或失焦应使旧的输入连接失效。长按普通功能键可重复，取消或释放后停止。

### Android 剪贴板与前台切换

回复内容只用于本地复制，不在重新获得焦点时自动发回。手动发送仍按当前权限执行。仅直接文本可用作文本剪贴板，不以 URI 或 Intent 代替文本。图片新旧地址、缓存和验证规则见[连接隔离](clipboard-session.md)。
