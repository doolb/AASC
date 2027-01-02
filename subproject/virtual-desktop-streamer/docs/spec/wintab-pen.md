# Wintab 远程数位板转发实现伪代码（L4）

> 对应设计文档：[wintab-pen.md](../design/wintab-pen.md)

## 1. 二进制线缆协议（`PenWire.cs`）

```text
常量 PenWire:
    Kind = 6
    Version = 1
    PayloadLength = 24
    FlagInRange = 1 << 0
    FlagTipDown = 1 << 1
    FlagBarrel1 = 1 << 2
    FlagBarrel2 = 1 << 3
    FlagEraser  = 1 << 4
    FlagCancel  = 1 << 5

函数 EncodePenFrame(frame, destinationSpan[24]):
    校验 destinationSpan.Length >= 24
    destinationSpan[0] = Version
    destinationSpan[1] = 0
    写小端 uint16(flags)      至偏移 2
    写小端 uint32(seq)        至偏移 4
    写小端 uint16(x)          至偏移 8   // 裁剪 0..65535
    写小端 uint16(y)          至偏移 10  // 裁剪 0..65535
    写小端 uint16(pressure)   至偏移 12  // 裁剪 0..8191；无 InRange 或无 TipDown 时强制 0
    写小端 int16(tiltX)       至偏移 14  // 裁剪 -900..900 (0.1 deg)
    写小端 int16(tiltY)       至偏移 16  // 裁剪 -900..900 (0.1 deg)
    写小端 uint16(twist)      至偏移 18  // 取模 0..3599 (0.1 deg)
    写小端 uint16(distance)   至偏移 20  // 裁剪 0..255
    写小端 uint16(0)          至偏移 22

函数 TryDecodePenFrame(payloadSpan, out frame):
    若 payloadSpan.Length != 24 或 payloadSpan[0] != Version 或 payloadSpan[1] != 0:
        返回 false
    按小端读取 flags, seq, x, y, pressure, tiltX, tiltY, twist, distance, reserved1
    若 reserved1 != 0 或 (flags & ~0x3F) != 0:
        返回 false
    若 pressure > 8191 或 tiltX < -900 或 tiltX > 900 或 tiltY < -900 或 tiltY > 900 或 twist > 3599 或 distance > 255:
        返回 false
    若 (flags & (FlagInRange | FlagTipDown)) != (FlagInRange | FlagTipDown):
        pressure = 0
    输出规范化 HostPenFrame，返回 true
```

## 2. 宿主 SDK、租约与插件路由（`IHostPenSession` / `HostPen.cs` / `RemoteGamepadPlugin`）

```text
接口 IHostPenSession (Plugin.Sdk):
    只读属性 PenAvailable: bool
    只读属性 PenBackend: string?
    方法 SendPen(frame: HostPenFrame)
    方法 CancelPen()

接口 IPenOutput (Plugin.Host):
    只读属性 Available: bool
    只读属性 BackendName: string
    方法 Send(frame: HostPenFrame)
    方法 Cancel()

模块 HostMediaHub (扩展 HostPen.cs):
    初始化:
        pen = (backend as IHostPenBackend)?.PenOutput
              ?? (backend is NativeMediaBackend ? new WindowsPenOutput() : null)
    属性 PenAvailable:
        若 pen == null 或 disposed: 返回 false
        state = backend.GetCapabilities()
        返回 state.Input 且 state.UnavailableReason != "native_session_active" 且 pen.Available

    方法 SendPen(session, frame):
        加锁 inputGate:
            session.CheckOpen()
            若 inputOwner != null 且 inputOwner != session: 抛出 InvalidOperationException("input_busy")
            若 contacts.Length != 0: 抛出 InvalidOperationException("touch_active")
            若 (frame.Flags & FlagCancel) != 0 或 (frame.Flags & FlagInRange) == 0:
                CancelPenInternal()
                返回
            若 !PenAvailable: 抛出 InvalidOperationException("pen_unavailable")
            若 penActive 且 frame.Seq <= lastPenSeq 且 (lastPenSeq - frame.Seq) < 0x80000000:
                返回 // 忽略乱序旧包
            pen.Send(frame)
            若 !penActive:
                penOwnsLease = (inputOwner == null)
            inputOwner = session
            penActive = true
            lastPenSeq = frame.Seq
            penAge.Restart()
            若 penTimer == null: 启动 250ms 周期定时器 CheckPenTimeout(penEpoch)

    方法 CheckPenTimeout(epoch):
        加锁 inputGate:
            若 !penActive 或 epoch != penEpoch: 返回
            若 penAge.ElapsedMilliseconds >= 1500 或 !PenAvailable:
                CancelPenInternal()

    方法 CancelPenInternal():
        停止并释放 penTimer，重置 penAge，递增 penEpoch
        wasActive = penActive; penActive = false; lastPenSeq = 0
        若 penOwnsLease: inputOwner = null
        penOwnsLease = false
        若 wasActive:
            try pen?.Cancel() catch 忽略桌面切换残留错误

    联动 DropOwner() / ReleaseInput():
        先执行 CancelPenInternal()，再执行原有 CancelTouches() 与 backend.ReleaseInput()

    联动 Input(session, command):
        若 penActive 且 command.Kind 属于 {MouseMove, MouseDown, MouseUp, MouseRelative, Scroll}:
            抛出 InvalidOperationException("pen_active") // 保留 KeyDown/KeyUp/ReleaseAll 正常放行

模块 RemoteGamepadPlugin:
    ReceiveAsync 收到 Binary 帧:
        查表首字节 raw[0]:
            4 => clipboard.image.binary (原逻辑)
            6 => 校验 raw.Length == 25，构造 RemoteRequest { Type="input.pen", BinaryData=raw[1..25] }
            其他 => 抛出 InvalidDataException
    session.ready:
        penCap = access.Has("input") 且 session is IHostPenSession ps 且 ps.PenAvailable
        写入 reply.Pen = penCap, reply.PenBackend = penCap ? ps.PenBackend : null
    HandlePen(session, access, request):
        校验 access.Has("input") && !access.Expired
        若 TryDecodePenFrame(request.BinaryData, out frame) 失败:
            ps.CancelPen(); 返回 "invalid_pen_frame"
        调用 ps.SendPen(frame)
```

## 3. Windows 宿主共享内存与虚拟 `wintab32.dll`

```text
共享内存 ABI (AascWintabShm, #pragma pack(1), 共 8256B):
    Header(64B):
        uint32 magic (0x57544141), version (1), hostPid, active
        int32  desktopLeft, desktopTop, desktopWidth, desktopHeight
        int32  monitorLeft, monitorTop, monitorWidth, monitorHeight
        uint64 lastUpdateTickMs, writeSeq
        uint64 reserved
    Slot[256] (每槽 32B):
        uint32 seq, timestampMs
        int32  screenX, screenY
        uint16 normX, normY, pressure, twist, distance, flags
        int16  tiltX, tiltY
        uint16 buttons, reserved

模块 WindowsPenOutput (C#):
    Available:
        返回 Windows 交互会话 && OpenInputDesktop == "Default"
    EnsureMapping():
        创建/打开 MemoryMappedFile("Local\AascWintabBridgeV1_Shm", 8256)
        创建/打开 EventWaitHandle(ManualReset, "Local\AascWintabBridgeV1_Evt")
        初始化 Header (magic, version, hostPid)
    Send(frame):
        校验 Available，获取当前活动显示器 (monL, monT, monW, monH) 与虚拟桌面 (deskL, deskT, deskW, deskH)
        screenX = monL + Round(frame.X / 65535.0 * (monW - 1))
        screenY = monT + Round(frame.Y / 65535.0 * (monH - 1))
        写入 Header 屏幕边界、active = (frame.InRange ? 1 : 0)、lastUpdateTickMs = GetTickCount64()
        nextSeq = header.writeSeq + 1
        写入 slots[nextSeq & 255]
        MemoryBarrier()
        header.writeSeq = nextSeq
        Pulse/Set 命名事件
        若 frame.InRange 且坐标变化: SetCursorPos(screenX, screenY) // 仅定位光标，不发鼠标点击
    Cancel():
        若已映射: 写入 flags=0, pressure=0 的离屏槽位，置 active=0，递增 writeSeq 并通知事件

原生虚拟 wintab32.dll (C, x64 + x86):
    DllMain(DLL_PROCESS_ATTACH):
        初始化全局上下文表与临界区
        若环境变量 AASC_REAL_WINTAB_DLL 或同目录存在 wintab32_real.dll:
            加载真实 DLL 函数指针供透传回退

    WTInfoA / WTInfoW(wCategory, nIndex, lpOutput):
        若存在真实驱动 且 远程共享内存未激活 且 非显式仅远程模式: 可透传真实查询
        按查表处理 WTI_INTERFACE / WTI_STATUS / WTI_DEFCONTEXT / WTI_DEFSYSCTX / WTI_DEVICES / WTI_CURSORS:
            设备名 "AASC Remote Wintab"
            压感 AXIS {0, 8191, TU_NONE, 0}
            方向 AXIS[3]: Azimuth(0..3600), Altitude(-900..900), Twist(0..3600)
            坐标 AXIS: X(0..65535), Y(0..65535)
            光标 1: Stylus (CSR_TYPE=0x0822), 光标 2: Eraser (CSR_TYPE=0x082A)

    WTOpenA / WTOpenW(hWnd, lpLogCtx, fEnable):
        分配新 HCTX，拷贝 LOGCONTEXT（保存 lcPktData, lcMsgBase, lcOutOrg/Ext, lcSysOrg/Ext, lcOptions）
        分配环形包队列（默认 64，支持 WTQueueSizeSet 调整至 1..512）
        若后台分发线程未启动: 启动 ShmDispatchThread()
        返回 hctx

    ShmDispatchThread():
        打开 Local\AascWintabBridgeV1_Shm 与 Local\AascWintabBridgeV1_Evt
        循环直至无活动上下文或卸载:
            等待事件唤醒（超时 16ms）
            检查 Header.magic/version；若 active==1 且 now - lastUpdateTickMs > 2000ms:
                向所有仍在 inRange 的 HCTX 补发离屏 WT_PROXIMITY(0)
            当 localSeq < header.writeSeq:
                读取 slot = slots[++localSeq & 255]
                遍历所有 enabled 的 HCTX:
                    若 inRange 边沿变化:
                        PostMessage(ctx.hWnd, ctx.lcMsgBase + WT_PROXIMITY_OFF, ctx.hctx, MAKELPARAM(inRange, 1))
                    若 inRange:
                        按 ctx.lcPktData 位序打包 PACKET 写入 ctx 队列
                        PostMessage(ctx.hWnd, ctx.lcMsgBase + WT_PACKET_OFF, packetSerial, ctx.hctx)

    PackPacket(ctx, slot, outBuf):
        按 Wintab 1.4 严格位序追加字段:
            PK_CONTEXT          -> HCTX
            PK_STATUS           -> (slot.Eraser ? TPS_INVERT : 0) | (slot.InRange ? TPS_PROXIMITY : 0)
            PK_TIME             -> slot.timestampMs
            PK_CHANGED          -> changedMask
            PK_SERIAL_NUMBER    -> serial
            PK_CURSOR           -> (slot.Eraser ? 2 : 1)
            PK_BUTTONS          -> (TipDown?1:0) | (Barrel1?2:0) | (Barrel2?4:0)
            PK_X / PK_Y         -> 将 (screenX, screenY) 由 lcSysOrg/Ext 线性映射到 lcOutOrg/Ext
            PK_Z                -> slot.distance
            PK_NORMAL_PRESSURE  -> slot.pressure
            PK_TANGENT_PRESSURE -> 0
            PK_ORIENTATION      -> TiltToOrientation(slot.tiltX, slot.tiltY, slot.twist)
            PK_ROTATION         -> {0, 0, slot.twist}

    WTPacket / WTPacketsGet / WTPacketsPeek:
        按序从 HCTX 环形队列弹出或窥视已打包的 PACKET 字节
```

## 4. Linux 宿主 `/dev/uinput` 虚拟数位板（`LinuxPenDevice.cs`）

```text
模块 LinuxPenDevice (Linux):
    Probe():
        fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC)
        有效则关闭并返回 true，否则返回 false

    EnsureOpened():
        若 device 已打开: 返回
        打开 /dev/uinput
        ioctl(UI_SET_EVBIT, EV_SYN | EV_KEY | EV_ABS)
        ioctl(UI_SET_PROPBIT, INPUT_PROP_DIRECT)
        ioctl(UI_SET_KEYBIT, BTN_TOOL_PEN, BTN_TOOL_RUBBER, BTN_TOUCH, BTN_STYLUS, BTN_STYLUS2)
        对每个轴执行 ioctl(UI_SET_ABSBIT) 与 ioctl(UI_ABS_SETUP):
            ABS_X(0..65535, res=100), ABS_Y(0..65535, res=100)
            ABS_PRESSURE(0..8191, res=0)
            ABS_TILT_X(-90..90, res=57), ABS_TILT_Y(-90..90, res=57)
            ABS_DISTANCE(0..255, res=0)
        写入 uinput_setup(name="AASC Virtual Wintab Pen", bustype=BUS_USB)
        ioctl(UI_DEV_CREATE)

    Send(frame, activeScreen, x11RootWidth, x11RootHeight):
        EnsureOpened()
        wantTool = frame.Eraser ? ToolEraser : ToolPen
        // 笔尖与橡皮擦切换时，禁止两工具同时为 1
        若 currentTool != ToolNone 且 currentTool != wantTool:
            EmitKey(BTN_TOUCH, 0); EmitKey(BTN_STYLUS, 0); EmitKey(BTN_STYLUS2, 0)
            EmitAbs(ABS_PRESSURE, 0)
            EmitKey(currentTool == ToolEraser ? BTN_TOOL_RUBBER : BTN_TOOL_PEN, 0)
            EmitSyn()
        // 归一化坐标 → 当前采集显示器像素 → X11 根屏幕绝对坐标 0..65535
        px = activeScreen.Left + frame.X / 65535.0 * (activeScreen.Width - 1)
        py = activeScreen.Top  + frame.Y / 65535.0 * (activeScreen.Height - 1)
        absX = Clamp(Round(px / Max(1, x11RootWidth - 1) * 65535.0), 0, 65535)
        absY = Clamp(Round(py / Max(1, x11RootHeight - 1) * 65535.0), 0, 65535)
        EmitKey(wantTool == ToolEraser ? BTN_TOOL_RUBBER : BTN_TOOL_PEN, 1)
        EmitKey(BTN_TOUCH,   frame.TipDown ? 1 : 0)
        EmitKey(BTN_STYLUS,  frame.Barrel1 ? 1 : 0)
        EmitKey(BTN_STYLUS2, frame.Barrel2 ? 1 : 0)
        EmitAbs(ABS_X, absX); EmitAbs(ABS_Y, absY)
        EmitAbs(ABS_PRESSURE, frame.TipDown ? frame.Pressure : 0)
        EmitAbs(ABS_TILT_X, Round(frame.TiltX / 10.0))
        EmitAbs(ABS_TILT_Y, Round(frame.TiltY / 10.0))
        EmitAbs(ABS_DISTANCE, frame.TipDown ? 0 : frame.Distance)
        EmitSyn()
        currentTool = wantTool

    Cancel():
        若 device 未打开 或 currentTool == ToolNone: 返回
        EmitKey(BTN_TOUCH, 0); EmitKey(BTN_STYLUS, 0); EmitKey(BTN_STYLUS2, 0)
        EmitAbs(ABS_PRESSURE, 0)
        EmitKey(BTN_TOOL_PEN, 0); EmitKey(BTN_TOOL_RUBBER, 0)
        EmitSyn()
        currentTool = ToolNone
```

## 5. 客户端 `Client.Wpf` 纯 Wintab 采集（`WintabCapture.cs` + `NativeVideoWindow.Pen.cs`）

```text
模块 WintabCapture (纯 wintab32.dll):
    Open(hwnd):
        hLib = LoadLibrary("wintab32.dll"); 失败则返回驱动未安装错误（不回退 Windows Ink）
        解析 WTInfoW / WTOpenW / WTClose / WTPacket / WTEnable / WTOverlap / WTQueueSizeSet
        调用 WTInfoW(WTI_DEFSYSCTX, 0, ref lc) 获取默认系统上下文
        配置 lc.lcOptions = CXO_MESSAGES | CXO_SYSTEM
        配置 lc.lcPktData = PK_CONTEXT|PK_STATUS|PK_CURSOR|PK_BUTTONS|PK_X|PK_Y|PK_Z|PK_NORMAL_PRESSURE|PK_ORIENTATION|PK_ROTATION
        读取 WTInfoW(WTI_DEVICES, DVC_NPRESSURE / DVC_ORIENTATION / DVC_ROTATION) 缓存真实轴量程
        读取 WTInfoW(WTI_CURSORS) 标记橡皮擦 cursor 索引表
        hctx = WTOpenW(hwnd, ref lc, true)
        WTQueueSizeSet(hctx, 128)

    OnWndProc(msg, wParam, lParam):
        若 msg == WT_PROXIMITY:
            inRange = (LOWORD(lParam) != 0)
            若 !inRange: 触发 OnProximityOut()
        若 msg == WT_PACKET:
            调用 WTPacket(lParam, wParam, out rawPacket)
            将 (rawPacket.pkX, rawPacket.pkY) 按系统输出范围换算为屏幕坐标 (sx, sy)
            将 pkNormalPressure 按 pressureRange 归一化至 0..8191
            将 (orAzimuth, orAltitude, orTwist) 经三角公式转为 (tiltX, tiltY, twist)
            判定 eraser = (pkStatus & TPS_INVERT) != 0 或 eraserCursors.Contains(pkCursor)
            触发 OnPenSample(sx, sy, pressure, tiltX, tiltY, twist, buttons, eraser)

模块 NativeVideoWindow.Pen:
    PenReady: AllowInput && session is PluginRemoteSession && IsActive && playback.Frames > 0 && !immersive && !tablet.Enabled && !mappingPanel.Enabled
    收到 Wintab 采样(sx, sy, ...):
        调用 ScreenToClient(video.VideoHandle, ref pt)
        按当前模式复用坐标映射:
            若 playback.OfficeCrop != null: SingleWindowGeometry.MapClientToDesktop(...)
            否则: CurrentViewport().Map(...) + VideoFrameLayout.MapZoom(...)
        若落点在画布外 且 当前未按下笔尖: 若此前 inRange 则发送 Cancel 帧并恢复鼠标
        否则: 置 penSuppressMouse = true，编码 24B 二进制帧并通过 session.SendBinaryAsync(6, payload) 发送
    HandleInput(msg, wParam, lParam):
        若 penSuppressMouse 且 msg 属于鼠标消息 (0x200..0x20D): 直接返回（抑制驱动重复模拟鼠标）
        键盘(0x100..0x105) 与滚轮(0x20A/0x20E) 照常转发
    失焦 / Esc / 切窗 / 停用 / 断线:
        发送 Cancel 帧，置 penSuppressMouse = false，调用 WintabCapture.Close()
```
