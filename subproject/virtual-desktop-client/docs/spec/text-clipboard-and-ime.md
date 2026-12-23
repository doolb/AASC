# 三端文本复制与中文输入转发伪代码

```text
辅助插件连接 (WPF 直连 / Android MainActivity):
    SendTextOrClipboard(message):
        如果 主插件会话存在且支持对应能力 -> 经主插件会话发送
        否则如果 辅助插件会话存在且已认证且支持对应能力 -> 经辅助插件会话发送
        否则 -> 提示当前模式或宿主不支持

    ConnectAuxiliaryPluginAsync(address, port, account):
        如果 account 为空或 port 无效 -> 返回
        创建 PluginSessionClient(startVideo = false)
        使用 token = account 连接 ws://{address}:{port}/session
        监听 clipboard.text 与失败回调；连接失败仅更新局部状态，不中断原协议会话
```

```text
WPF IME、长按与剪贴板 (D3D11VideoHost / NativeVideoWindow):
    D3D11VideoHost:
        BuildWindowCore:
            注册独立 Win32 窗口类 (DefWindowProc + CS_DBLCLKS) 创建子窗口替代 "static"，设置 Focusable=true
        TabIntoCore / MouseDown:
            同步 WPF Focus() 与 Win32 SetFocus(hwnd)
        TranslateAcceleratorCore(ref msg, modifiers):
            若 msg 为 WM_KEYDOWN/WM_KEYUP/WM_SYSKEYDOWN/WM_SYSKEYUP 且 wParam 为 0xE5(VK_PROCESSKEY) 或 0xE7(VK_PACKET):
                调用 TranslateMessage + DispatchMessage 并返回 true，确保系统 IME/TSF 消息链路完整触发
            若 msg 为 WM_KEYDOWN/WM_KEYUP 且 wParam 为方向键/导航键 (Tab 0x09, PgUp..Down 0x21..0x28, Ins/Del 0x2D..0x2E) 且无 Alt 修饰:
                直接 DispatchMessage 返回 true，防止 WPF KeyboardNavigation 截走方向键与 Tab

    扩展扫描码映射 (DirectRemoteSession / Client.Core / NativeMediaBackend):
        ToScanCode(vk):
            scan = MapVirtualKey(vk, 4)
            若 scan != 0 且 (scan & 0xFF00) == 0 且 vk 属于扩展键集合 (0x21..0x28, 0x2D, 0x2E, 0x5B..0x5D, 0x6F, 0xA3, 0xA5):
                返回 scan | 0xE000

    画面帧延迟统计与展示:
        FrameTiming: 维护 LastMilliseconds 最近一次采样值
        NativePlayback:
            FeedSample 记录到达单调时间戳 ReceivedTimestamp (Stopwatch.GetTimestamp())
            DecodedFrame 携带 ReceivedTimestamp；PresentLoop 呈现完成后记录 FrameLatency = (now - ReceivedTimestamp) * 1000 / Frequency
        NativeVideoWindow Metrics.Text:
            显示 帧延迟 {FrameLatency.LastMilliseconds:F1} ms（解码 {DecodeTime.LastMilliseconds:F1} ms / 间隔 {Presented.LastMilliseconds:F1} ms）
            WriteProbe 输出 timings.frameLatency
        Web #rtcMetrics:
            WebRTC getStats() 按增量计算抖动缓冲、解码耗时与 RTT 并显示
            fMP4 播放期间每 1s 读取 video.buffered 尾部与 video.currentTime 差值显示缓冲延迟
        Android MainActivity metricsView:
            清晰标注 帧延迟 ms（基于 DirectSession 单调时钟接收→渲染耗时）

    绝对指针模式切换与视频区相对鼠标:
        绝对指针方式 (WPF / Web / Android):
            仅在绝对模式下启用 "普通鼠标" ("mouse") / "Windows 触屏" ("touch") 切换
            切换发送 config.set (scope="input.pointerMode", absolutePointerMode)
            接收 config.current 同步权威值到控件 (断线/未收到时本地默认 "mouse")
        WPF 视频区相对鼠标 (NativeVideoWindow / D3D11VideoHost):
            复用键盘/相对鼠标控制区 (TouchPad) 增量坐标方式，不使用 WM_INPUT、ClipCursor 或 SetCursorPos 回中
            D3D11VideoHost 在 WM_MOUSEMOVE 时注册 TrackMouseEvent(TME_LEAVE)，收到 WM_MOUSELEAVE(0x02A3) 转发给上层
            相对模式下视频区收到鼠标移动时按 (px - lastX, py - lastY) 发送 MouseRelative 并更新 relativePoint=(px, py)
            首次进入视口仅记录起点不发跳变位移；离开视口、收到 WM_MOUSELEAVE 或 ReleaseInput 时重置 relativePoint=null
        Web 视频区相对鼠标 (web/index.html):
            #relative 勾选时点击 #video 调用 requestPointerLock()；pointermove 发送 MouseRelative (movementX/Y) 不发送绝对 MouseMove
            取消 #relative / Escape / release() 时调用 exitPointerLock()

    三端滚轮缩放与增量累加:
        InputBridge.Mouse(..., scroll):
            scrollY = Clamp(scrollY + scroll, -127, 127) // 单帧内多次滚轮事件累加不覆盖
        WPF (NativeVideoWindow.Input.cs / Ui.cs):
            标准每格 120 映射为 ±15（限幅 [-120, 120]，非零小步进至少保留 ±1）；相对模式下直接转发滚轮
        Web (#video / #pad):
            统一发送 Math.sign(-event.deltaY) * 15；#relative 勾选时 #video 滚轮不触发绝对 videoPointer
        Android (MainActivity):
            实体鼠标滚轮与 滚↑/滚↓ 快捷按钮统一发送 ±15
        TranslateCharCore(ref msg, modifiers):
            转发 WM_CHAR / WM_IME_CHAR / WM_UNICHAR 到统一文本采集逻辑
        WndProc(msg, wParam, lParam):
            WM_GETDLGCODE(0x0087) -> 返回 0x0085 (DLGC_WANTALLKEYS|DLGC_WANTCHARS|DLGC_WANTARROWS), handled=true
            WM_IME_SETCONTEXT(0x0281) -> 保留候选 UI 显示
            WM_IME_STARTCOMPOSITION / WM_IME_ENDCOMPOSITION -> 维护 imeComposing 状态并用 ImmSetCompositionWindow 定位候选框
            WM_IME_COMPOSITION(0x010F) 且 (lParam & GCS_RESULTSTR) != 0 -> ReadImeResult 读取并记录短窗口去重后触发 TextInput
            WM_IME_CHAR(0x0286) / WM_CHAR(0x0102) / WM_UNICHAR(0x0109) -> 拼装代理项对、跳过控制符与 GCS_RESULTSTR 短窗口回声，对非 ASCII 或 VK_PACKET/IME 上屏文本触发 TextInput

    NativeVideoWindow.HandleInput / ControlKeyDown / ShortcutKeys:
        过滤 0xE5 / 0xE7 按键，不发送扫描码
        普通非修饰键放行系统长按重复 KeyDown (修饰键 Ctrl/Shift/Alt/Win/锁定键去重保持按住)
        屏幕 ShortcutKeys 非修饰按钮 Hold 增加长按定时器 (400ms 延迟 + 45ms 连发 KeyDown，松开/失焦停止并 KeyUp)
        TouchPad 启用 InputMethod.IsInputMethodEnabled="True"；窗口与 TouchPad PreviewTextInput 兜底转发 IME 上屏文本 (排除本地配置框)
        TextInputBox 旁增加 ImeLiveToggle (默认勾选)，实时转发输入及 Enter/Backspace
        SendTextInput 若 !textInputSupported -> 在 ClipboardStatus 给出提示而非静默返回

    InputBridge (Direct 模式与 Client.Core 共用):
        Key(code, down):
            down 时 keys[code] = true (每次长按重复均重武装 Pressed|Down=3，SendState 发送后复位为 1)
            up 时 keys.Remove(code)

    WPF 剪贴板双向同步:
        SourceInitialized -> AddClipboardFormatListener(hwnd)，Closing -> RemoveClipboardFormatListener(hwnd)
        HwndHook 收到 WM_CLIPBOARDUPDATE(0x031D) 或 Window.Activated -> SyncLocalClipboardToHost()
        连接且 clipboardSupported && SyncClipboard == true -> 发送 clipboard.subscribe(true)
        收到 clipboard.text -> 保存 lastRemoteClipboard 与 sequence -> 若 SyncClipboard 为真则设 isWritingLocalClipboard=true 并重试写入本机 Clipboard.SetText
        SyncLocalClipboardToHost():
            若 !SyncClipboard 或 !clipboardSupported 或 isWritingLocalClipboard -> 返回
            若 本地 Clipboard.GetText() 非空且 != lastRemoteClipboard -> 记录 lastRemoteClipboard 并发送 clipboard.set
```

```text
Web 中文输入、长按与剪贴板 (web/index.html):
    离屏输入法宿主 #imeSink:
        位于 #workspacePanel 内无视觉占位；当 #keyboard 与 #imeLive 开启且支持 textInputSupported 时：
            点击/聚焦 #video 或 #pad（或文档收到 229/Process）自动聚焦 #imeSink (preventScroll: true，不抢占工具抽屉表单)
        #imeSink 监听 compositionstart / compositionend / input -> 实时发送 TextInput 并清空
        非组合态按键在 #imeSink 或文档上均触发 KeyDown/KeyUp 转发（含 event.repeat 长按连发）

    屏幕快捷按键 #shortcutKeys:
        每个按钮以 activePointers(Set<pointerId>) 追踪活跃触点：0→1 时发 KeyDown 并对非修饰键启动 400ms 延迟 + 45ms 间隔连发定时器；pointerup/cancel/lostpointercapture 仅移除对应 pointerId，待最后一个触点释放(size===0)才停连发并发送 KeyUp

    #textInput (中文输入转发):
        compositionstart -> composing = true
        compositionend -> composing = false; 如果 #imeLive.checked 且 data 非空 -> sendTextInput(data) 并清空 #textInput
        input -> 如果 !composing && #imeLive.checked 且 value 非空 -> sendTextInput(value) 并清空 #textInput
        keydown -> 如果 !composing && #imeLive.checked:
            Enter (无 Shift) -> 阻止默认并发送 KeyDown(13)/KeyUp(13)
            Backspace (输入框为空) -> 阻止默认并发送 KeyDown(8)/KeyUp(8)

    双向剪贴板同步与操作:
        session.ready (clipboard == true):
            默认勾选 #clipboardSync 并自动发送 { type: 'clipboard.subscribe', enabled: true }
        收到 clipboard.text -> 记录 lastSyncedClipboard 并更新 #clipboardPreview.value；若由主动拉取或 #clipboardSync.checked 触发，调用 copyLocalText 尝试写入本机剪贴板
        document 'paste' (焦点不在输入/编辑框且 clipboardSupported):
            读取 event.clipboardData.getData('text') -> 若非空且 != lastSyncedClipboard -> 阻止默认，记录 lastSyncedClipboard 并发送 clipboard.set 同步宿主
        window 'focus' (clipboardSupported && #clipboardSync.checked):
            如果 navigator.clipboard?.readText 可用 -> 异步读取文本，若非空且 != lastSyncedClipboard -> 记录并发送 clipboard.set
        #clipboardPull -> 发送 { type: 'clipboard.get', id }
        #clipboardPush -> 取 #textInput.value || #clipboardPreview.value 发送 { type: 'clipboard.set', id, data }
        #clipboardSync -> 发送 { type: 'clipboard.subscribe', enabled }
        #clipboardCopyLocal -> 优先 navigator.clipboard.writeText，失败/不可用时 select() + execCommand('copy')
```

```text
Android 中文输入、长按与剪贴板 (UnifiedActivity / MainActivity / ImeEditText / NativeUi):
    ImeEditText:
        设置 InputTypes.ClassText 与 ImeFlags.NoFullscreen | ImeFlags.NoExtractUi
        CommitText(text) -> 若非空触发 TextCommitted(text)
        AfterTextChanged / DispatchKeyEvent(Multiple) -> 捕获经 Editable 或 Characters 提交的文本并安全清空防递归
        DeleteSurroundingText -> 触发 DeleteRequested()
        SendKeyEvent(KeyEvent) -> 拦截 Enter / Del 分别转发或回退

    NativeUi.Hold(view, down, up, repeat):
        repeat=true 时：按下后 400ms 启动每 45ms 触发 down() 的定时连发，Up/Cancel/Detach 取消并触发 up()

    MainActivity (原协议直连):
        ime 尺寸 2dp x 2dp (Alpha=0.05f) 避免 OEM 输入法抑制
        DispatchKeyEvent 放行非修饰实体键的 e.RepeatCount > 0 长按连发
        非修饰屏幕快捷键启用 NativeUi.Hold(..., repeat: true)
        读取 Intent extra: address, port(默认38960), account
        建立 DirectSession 后后台尝试 ConnectAuxiliaryPluginAsync(address, port, account)
        辅助会话 session.ready 且 clipboardSupported -> 若 syncClipboard 默认为真，自动发送 clipboard.subscribe(true)
        OnWindowFocusChanged(hasFocus == true) -> 若 auxClipboardSupported && syncClipboard -> 读取 ClipboardManager，若非空且 != lastSyncedClipboard 则自动发送 clipboard.set
        SendText(text):
            如果 辅助会话已就绪且支持 textInput -> 发送 input.send(kind="TextInput", data=text)
            否则 -> 沿用 AndroidKeyMap.Character 并对不支持字符给出提示
        提供读取/发送宿主剪贴板按钮及自动双向同步开关 (经辅助会话完成)

    UnifiedActivity:
        非修饰屏幕快捷键启用 NativeUi.Hold(..., repeat: true)
        键盘/鼠标面板：ime 输入框 + 发送按钮 + 系统键盘按钮 + 剪贴板同步按钮与开关
```


```text
三端图片双向复制 (PluginSessionClient / WPF / Web / Android):
    PluginSessionClient:
        事件: Action<ReadOnlyMemory<byte>>? ClipboardImage
        SendBinaryAsync(byte kind, ReadOnlyMemory<byte> payload): 发送首字节 kind + payload 的 Binary 帧
        接收 Binary 帧: case 4 -> ClipboardImage?.Invoke(payload)

    WPF (NativeVideoWindow.Tools.cs / xaml.cs / xaml):
        session.ready 读取 clipboardImage -> 更新图片按钮可用状态
        SyncLocalClipboardToHost():
            先检查本地文本变化；若无文本但 Clipboard.ContainsImage() && clipboardImageSupported:
                PngBitmapEncoder 编码 <=8 MiB，计算 SHA-256，与 lastSyncedClipboardImageHash 不同则发送 Binary 帧 4
        HandleRemoteClipboardImage(pngBytes):
            校验非空 <=8 MiB，记录 lastSyncedClipboardImageHash；若 syncClipboard 或手动拉取则 PngBitmapDecoder 解码并 Clipboard.SetImage
        面板新增“读取宿主图片”(#PullClipboardImageButton)与“发送本机图片”(#PushClipboardImageButton)

    Web (web/index.html):
        session.ready 读取 clipboardImage -> 启用 #clipboardImagePull / #clipboardImagePush
        Binary 帧首字节 4 -> 生成 image/png Blob 展示到 #clipboardImagePreview，并按需写入本机剪贴板
        document 'paste' 检测到 image/* item -> Canvas 转 PNG Blob -> 发送 Binary 帧 4
        #clipboardImagePull -> 发送 { type: 'clipboard.image.get', id }
        #clipboardImagePush -> navigator.clipboard.read() 读取 image/* 转 PNG 发送 Binary 帧 4
        #clipboardImageCopyLocal -> navigator.clipboard.write([ClipboardItem({'image/png': blob})]) 或降级提示/下载

    Android (ClipboardImageProvider / MainActivity / UnifiedActivity):
        ClipboardImageProvider (ContentProvider, authority=com.aasc.virtualdesktopclient.clipboard):
            每次只提供当次随机地址 (image/png) 供 ClipData.NewUri 跨应用粘贴，旧地址不能指向新图
        收到 Binary 帧 4:
            校验 PNG <=8 MiB、SHA-256 去重并验证解码 → 订阅或手动请求有效 → 临时新图与带来源标记的 URI 写入成功 → 更新预览及去重并退役旧图
        发送本机图片:
            仅获取一次系统剪贴板 → 自动同步时跳过已标记的远端项目 → 图片 URI 仅按图像读取 → 校验尺寸、解码并压缩为 ≤8 MiB PNG → 发送 Binary 帧 4
        发送本机文字 → 只读直接文本 → 含 URI 或 Intent 的项目不转为文本 → 检查权限、长度和邀请限制后提交
```

```text
新建输入连接 → 保存当前代次 → 上轮缓冲及旧连接不再接受输入
设置预编辑 → 更新本地 Editable 和组合区域，不触发远端文本
提交文本 → 抑制本地回调并清空候选 → 仅发送本次非空提交，不按时间去掉用户有意重复的文字
结束组合 → 读取尚未消费的候选 → 结束本机组合并清空 → 只转发一次
删除当前候选 → 仅处理本地编辑；没有候选时转发退格
Multiple 事件 / 普通 Editable 文本 → 接受一次，安全清空
仅观看、释放、后台或断开 → 取消旧的输入连接和预编辑 → 迟到的提交、删除或回车不进入新会话
专用验收包 → 向本应用输入连接传入固定中文，发送长按和取消 → 只在合成回环比对序号及按键边沿
```
