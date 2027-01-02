# 客户端 Wintab 远程数位板采集伪代码（L4）

> 对应设计：[wintab-pen.md](../design/wintab-pen.md) · 线缆协议：[wintab-pen.md](../../../virtual-desktop-streamer/docs/spec/wintab-pen.md)

```text
模块 D3D11VideoHost:
    新增回调 WintabMessage: Action<int, nint, nint>?
    WndProc(hwnd, msg, wParam, lParam):
        若 msg >= 0x7FF0 且 msg <= 0x7FFF 且 WintabMessage != null:
            WintabMessage(msg, wParam, lParam)
            handled = true; 返回 0

模块 WintabCapture:
    TryOpen(hwnd, out error):
        加载 wintab32.dll 及 7 个标准导出函数，失败返回 "wintab_not_installed"
        读取 WTI_DEFSYSCTX / DVC_NPRESSURE / DVC_ORIENTATION / DVC_ROTATION / WTI_CURSORS
        设置 lcOptions = CXO_MESSAGES | CXO_SYSTEM
        设置 lcPktData = PK_CONTEXT|PK_STATUS|PK_CURSOR|PK_BUTTONS|PK_X|PK_Y|PK_Z|PK_NORMAL_PRESSURE|PK_ORIENTATION|PK_ROTATION
        hctx = WTOpenW(hwnd, ref lc, true); WTQueueSizeSet(hctx, 128)
        返回成功
    HandleMessage(msg, wParam, lParam):
        若 msg == WT_PROXIMITY 且 LOWORD(lParam) == 0: 通知离屏
        若 msg == WT_PACKET:
            调用 WTPacket 读取原始笔包
            转换系统坐标 → 屏幕像素 (sx, sy)
            归一化压感至 0..8191
            转换球坐标 (orAzimuth, orAltitude, orTwist) → 笛卡尔倾角 (tiltX, tiltY) 及 twist
            触发 OnSample
    Close():
        若 hctx != 0: WTClose(hctx); hctx = 0

模块 NativeVideoWindow.Pen:
    BindPen(ready):
        penAvailable = ClientUi.Capability(ready, "pen")
        更新按钮可见性与提示（wintab-bridge / uinput）
    TogglePen():
        若已开启: ClosePen(); 返回
        检查 PenReady && penAvailable；关闭冲突模式
        调用 WintabCapture.TryOpen(video.VideoHandle)
        成功则更新按钮为“退出 Wintab 数位板”并挂接 video.WintabMessage
    OnPenSample(sample):
        ScreenToClient(video.VideoHandle, ref pt)
        复用单窗口裁剪或视口+缩放映射计算归一化 (u, v)
        若不在画布内 且 !sample.TipDown:
            若 penInRange: 发送 Cancel 帧，置 penInRange = false
            返回
        penInRange = true
        打包 24B PenWire 载荷并调用 session.SendBinaryAsync(6, payload)
    HandleInput 过滤:
        若 penEnabled && penInRange && msg 属于 0x200..0x20D: 直接忽略
    ClosePen():
        若 penInRange: 发送 Cancel 帧
        penInRange = false; penEnabled = false
        WintabCapture.Close(); 解绑 video.WintabMessage
```
