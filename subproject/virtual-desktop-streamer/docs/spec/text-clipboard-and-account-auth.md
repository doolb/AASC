# 文本复制、中文输入转发与原协议用户名认证伪代码

```text
SDK 扩展 (IHostMediaServices.cs):
    HostInputKind 增加 TextInput
    HostInputCommand 增加 string? Text
    HostMediaCapabilities 增加 bool Clipboard, bool TextInput
    可选接口 IHostAccountAuthentication:
        AuthenticateAccount(account) -> bool
    可选接口 IHostClipboardSession:
        GetClipboardText() -> HostClipboardSnapshot?
        SetClipboardText(text)
        ReadClipboardChange(lastSequence) -> HostClipboardSnapshot?
    可选接口 IHostPointerModeSettings:
        GetTouchInputEnabled() -> bool
        SetTouchInputEnabled(enabled) -> bool
```

```text
原协议用户名认证 (NativeMediaBackend / HostMediaHub):
    MatchesStreamerAccount(candidate):
        如果 candidate 为 null 或空白 -> 返回 false
        读取 VirtualDesktop.Streamer.StreamerSettings.Default.Accounts
        如果未加载宿主程序集或 Accounts 为空 -> 返回 false
        遍历 Accounts 中 IDictionary 的值 (各平台 PlatformAccountCollection):
            遍历非空字符串 item:
                如果 string.Equals(item, candidate, OrdinalIgnoreCase):
                    返回 true
        返回 false

    RemoteGamepadPlugin 认证 (38960):
        authenticated = first.Type == "session.authenticate" 且 (
            LoopbackAccessPolicy.IsAllowed(...)
            或 host.Authenticate("Bearer " + first.Token)
            或 (first.Token 非空 且 (host as IHostAccountAuthentication)?.AuthenticateAccount(first.Token) == true)
        )
    ManagementServer 认证 (38890):
        保持仅接受 Loopback 或 HostConfig.Authenticate (admin-token.txt)
```

```text
Unicode 文本注入 (Win32TextClipboard.SendUnicodeText):
    校验非空且 Length <= 65536
    按批次构建 Win32 INPUT[] (含 MOUSEINPUT/KEYBDINPUT/HARDWAREINPUT 联合体):
        规范化 "\r\n" -> "\n"
        遍历 UTF-16 索引 i:
            如果 '\n' -> 追加 VK_RETURN Down + Up
            如果 '\t' -> 追加 VK_TAB Down + Up
            如果是高代理且后跟低代理 -> 追加高代理 Down、低代理 Down、高代理 Up、低代理 Up (KEYEVENTF_UNICODE)
            否则 -> 追加 wScan=ch 的 Down (KEYEVENTF_UNICODE) + Up (KEYEVENTF_UNICODE|KEYEVENTF_KEYUP)
        批量调用 SendInput 并校验返回值等于数组长度，否则抛出 Win32Exception

    NativeMediaBackend.SendInput(command):
        如果 command.Kind == HostInputKind.TextInput:
            校验 !disposed 且非空文本
            try:
                调用 Win32TextClipboard.SendUnicodeText(command.Text)
            catch Win32Exception:
                // UIPI 拦截（例如普通权限宿主向管理员前台窗口注入）时自动回退：
                保存原剪贴板文本 -> SetText(command.Text)
                通过宿主 SYSTEM 级 IInputInjection / NativeInputMerge 注入 VK_LCONTROL + VK_V 按下/释放
                短暂等待粘贴完成后恢复原剪贴板文本 (lastWrittenSequence 自动抑制回声)
            直接返回
        如果 command.Kind == HostInputKind.KeyDown 或 HostInputKind.KeyUp:
            将虚拟键映射到 scan (MapVirtualKey(code, 4)，对扩展虚拟键 0x21..0x28 / 0x2D / 0x2E / 0x5B..0x5D / 0x6F / 0xA3 / 0xA5 补齐 0xE000 前缀)
            KeyDown 时 keys.Add(scan)，KeyUp 时 keys.Remove(scan)
            重建 inputState 键盘槽位：
                当前命令为 KeyDown 且 key == scan -> 状态字节写 3 (Down | Pressed)
                其他已按下键 -> 状态字节写 1 (Down)
            Publish / WriteArray 写入共享状态后，将 inputState 中本次置为 3 的状态字节复位为 1

    NativeInputMerge.Merge(frame, overlay, layout, pointer):
        若 overlay 按键已在 frame 中存在且 (overlay[from + 2] & 2) != 0:
            frame[current + 2] |= (overlay[from + 2] & 2) // 透传长按重复 Pressed 脉冲
```

```text
Win32 剪贴板 (Win32TextClipboard):
    GetText():
        读取 seq = GetClipboardSequenceNumber()
        如果 !IsClipboardFormatAvailable(CF_UNICODETEXT):
            返回 HostClipboardSnapshot { Sequence = seq, Text = "" }
        重试打开剪贴板 (最多 5 次, 间隔 10ms)
        锁定 CF_UNICODETEXT 句柄读取字符串 (截断/限制 <= 262144)
        解锁并关闭剪贴板
        返回 HostClipboardSnapshot { Sequence = GetClipboardSequenceNumber(), Text = text }

    SetText(text):
        校验 text != null 且 Length <= 262144
        GlobalAlloc(GMEM_MOVEABLE, (Length + 1) * 2) 写入 UTF-16LE 与终止符
        重试打开剪贴板 -> EmptyClipboard -> SetClipboardData(CF_UNICODETEXT, hMem)
        关闭剪贴板
        记录 lastWrittenSequence = GetClipboardSequenceNumber() (仍在 ClipboardGate 锁内)

    ReadChange(lastSequence):
        seq = GetClipboardSequenceNumber()
        如果 seq == 0 或 seq == lastSequence 或 seq == lastWrittenSequence:
            返回 null
        返回 GetText()
```

```text
插件消息路由 (RemoteGamepadPlugin):
    session.ready:
        附加 clipboard = capabilities.Clipboard, textInput = capabilities.TextInput

    input.send:
        如果 request.Kind == "TextInput":
            校验 request.Data 非空且 Length <= 65536
            try:
                调用 session.SendInput(TextInput, Text = request.Data)
                回传 input.accepted
            catch InvalidOperationException / ArgumentException / Win32Exception / TimeoutException:
                回传 { type: "operation.error", id, error: "input_busy" 或 "text_input_failed", data: ex.Message } // 不中断 WebSocket 辅助通道
            结束当前分支
        其他输入转发同样捕获 InvalidOperationException / ArgumentException 回传 operation.error 而不强断会话

    config.set (scope == "input.pointerMode"):
        校验并规范化 request.AbsolutePointerMode 仅为 "mouse" 或 "touch" (非法返回 operation.error: invalid_pointer_mode)
        通过 OptionStore.SetAbsolutePointerMode 持久化到 remote-options.json
        调用 (host as IHostPointerModeSettings)?.SetTouchInputEnabled(mode == "touch"):
            NativeMediaBackend 同步写入 StreamerSettings.Default.UseTouchInput 并调用 IInputInjection.UseTouchInput(enabled)
        广播权威 config.current (scope = "input.pointerMode", data = Json(normalized))

    clipboard.get:
        校验 session as IHostClipboardSession 可用
        snapshot = GetClipboardText()
        回传 { type: "clipboard.text", id, data: snapshot?.Text ?? "", sequence: snapshot?.Sequence ?? 0 }

    clipboard.set:
        校验 request.Data != null 且 Length <= 262144
        clipboardSession.SetClipboardText(request.Data)
        snapshot = clipboardSession.GetClipboardText()
        更新 lastClipboardSequence = snapshot?.Sequence ?? 0
        回传 { type: "clipboard.accepted", id, sequence }
        收集除当前 socket 外的所有已认证 clipboardPeers -> 并行推送 clipboard.text (避免回声到发送方，同步给其他订阅客户端)

    clipboard.subscribe:
        enabled = request.Enabled ?? true
        若 enabled:
            将 socket 加入 clipboardPeers
            启动剪贴板变更后台轮询任务 (若尚未启动)
            立即读取当前文本并单播 clipboard.text 给该 socket
        否则:
            从 clipboardPeers 移除 socket

    剪贴板轮询循环 (仅 clipboardPeers 非空时运行):
        每 300ms 检查 ReadClipboardChange(lastObservedSequence)
        若有新内容 -> 更新 lastObservedSequence -> 向所有 clipboardPeers 广播 clipboard.text
        连接断开/停用时从 clipboardPeers 移除并终止空轮询
```


```text
图片双向复制 (IHostClipboardSession / Win32TextClipboard / ClipboardImageCodec / RemoteGamepadPlugin):
    HostClipboardSnapshot:
        Sequence: long
        Kind: HostClipboardKind (None | Text | Image)
        Text: string
        ImagePng: byte[]?

    IHostClipboardImageSession (可选扩展接口，保持 IHostClipboardSession 二进制兼容):
        GetClipboardImage() -> HostClipboardSnapshot?
        SetClipboardImage(byte[] png) -> void
        ReadClipboardAnyChange(long lastSequence) -> HostClipboardSnapshot?

    ClipboardImageCodec (纯 C#，net471/net10.0 共用):
        IsValidPng(bytes):
            长度 in [33, 8 MiB] && 前 8 字节 == PNG 签名
        EncodeDibToPng(dibBytes):
            解析 BITMAPINFOHEADER (biSize>=40, biBitCount 24/32, |w|<=8192, |h|<=8192)
            提取 RGBA 扫描行 -> zlib(DeflateStream + Adler32) -> 封装 IHDR/IDAT/IEND PNG
        DecodePngToDib(pngBytes):
            校验 PNG 签名与 IHDR (bitDepth==8, interlace==0, w<=8192, h<=8192, w*h<=64M)
            合并 IDAT -> zlib 解压 -> 反滤波 (None/Sub/Up/Average/Paeth) -> 生成 32-bit BGRA bottom-up CF_DIB

    Win32TextClipboard 图片操作:
        GetImage():
            若注册格式 "PNG" 可用且合法 <=8 MiB -> 直接返回原始 PNG 字节
            否则若 CF_DIB(8) / CF_DIBV5(17) 可用 -> EncodeDibToPng 返回 PNG
        SetImage(png):
            校验 IsValidPng(png) 并 DecodePngToDib(png)
            OpenClipboardWithRetry -> EmptyClipboard -> 同时写入 CF_DIB 与 "PNG" 格式 -> CloseClipboard -> 更新 lastWrittenSequence
        ReadAnyChange(lastSequence):
            current = GetClipboardSequenceNumber()
            若 current==0 || current==lastSequence || current==lastWrittenSequence -> 返回 null
            若 CF_UNICODETEXT 可用 -> GetText()
            否则若 "PNG"/CF_DIB/CF_DIBV5 可用 -> GetImage()

    RemoteGamepadPlugin WebSocket 协议:
        ReceiveMessageAsync(socket):
            支持 Text 帧 (<= 1 MiB JSON) 与 Binary 帧 (首字节 4, <= 8 MiB + 1 PNG)
        收到 Binary 帧 (kind == 4):
            校验 clipboardImage 可用且 IsValidPng -> SetClipboardImage(png)
            回发 clipboard.image.accepted(sequence, size)，并向其余已订阅客户端广播 clipboard.image + Binary 帧 4
        收到 JSON clipboard.image.get:
            读取 GetClipboardImage() -> 回发 clipboard.image(id, sequence, size) + 若非空发送 Binary 帧 4
        WatchClipboardAsync:
            优先调用 IHostClipboardImageSession.ReadClipboardAnyChange(seen)
            Text -> 广播 clipboard.text；Image -> 广播 clipboard.image + Binary 帧 4
```
