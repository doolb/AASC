using System.Runtime.InteropServices;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>
/// 本地 Wintab 1.4 采集会话：只读取 wintab32.dll 上报的 WT_PACKET / WT_PROXIMITY，
/// 归一化压感与倾角，并输出 Windows 屏幕像素坐标供视频窗口复用统一画布映射。
/// </summary>
internal sealed class WintabCapture : IDisposable
{
    internal readonly record struct Sample(
        int ScreenX,
        int ScreenY,
        ushort Pressure,
        short TiltX,
        short TiltY,
        ushort Twist,
        ushort Distance,
        bool TipDown,
        bool Barrel1,
        bool Barrel2,
        bool Eraser);

    private WintabInterop.Library? lib;
    private nint hctx;
    private WintabInterop.LogContextW activeCtx;
    private int pressureMin, pressureMax = 1024;
    private int zMin, zMax = 255;
    private bool hasOrientation;
    private readonly HashSet<uint> eraserCursors = [];

    internal Action<Sample>? OnSample;
    internal Action? OnProximityOut;
    internal bool IsOpen => hctx != 0;

    internal unsafe bool TryOpen(nint hwnd, out string error)
    {
        Close();
        error = "";
        if (hwnd == 0) { error = "视频窗口句柄尚未就绪"; return false; }
        if (!WintabInterop.Library.TryLoad(out WintabInterop.Library? loaded, out error) || loaded == null)
            return false;

        try
        {
            if (loaded.WTInfoW(WintabInterop.WtiInterface, WintabInterop.IfcWintabId, 0) == 0)
            {
                loaded.Dispose();
                error = "未检测到活动的 Wintab 数位板驱动";
                return false;
            }

            WintabInterop.LogContextW lc = default;
            uint defBytes = loaded.WTInfoW(WintabInterop.WtiDefSysCtx, 0, (nint)(&lc));
            if (defBytes == 0)
            {
                loaded.Dispose();
                error = "读取 Wintab 默认系统上下文失败";
                return false;
            }

            int deskL = WintabInterop.GetSystemMetrics(76);
            int deskT = WintabInterop.GetSystemMetrics(77);
            int deskW = WintabInterop.GetSystemMetrics(78);
            int deskH = WintabInterop.GetSystemMetrics(79);
            if (deskW <= 0 || deskH <= 0)
            {
                deskL = 0; deskT = 0;
                deskW = Math.Max(1, WintabInterop.GetSystemMetrics(0));
                deskH = Math.Max(1, WintabInterop.GetSystemMetrics(1));
            }

            lc.Options |= WintabInterop.CxoMessages | WintabInterop.CxoSystem;
            lc.MsgBase = WintabInterop.WtDefBase;
            lc.PktData = WintabInterop.CapturePacketData;
            lc.PktMode = 0;
            lc.MoveMask = WintabInterop.CapturePacketData;
            lc.BtnDnMask = 0xFFFFFFFFu;
            lc.BtnUpMask = 0xFFFFFFFFu;
            lc.SysOrgX = deskL;
            lc.SysOrgY = deskT;
            lc.SysExtX = deskW;
            lc.SysExtY = deskH;
            lc.OutOrgX = deskL;
            lc.OutOrgY = deskT;
            lc.OutExtX = deskW;
            lc.OutExtY = -deskH; // 顶部原点屏幕像素坐标系

            QueryDeviceCapabilities(loaded);

            nint opened = loaded.WTOpenW(hwnd, ref lc, 1);
            if (opened == 0)
            {
                loaded.Dispose();
                error = "打开本地 Wintab 上下文失败（WTOpenW 返回空句柄）";
                return false;
            }

            loaded.WTQueueSizeSet?.Invoke(opened, 128);
            loaded.WTOverlap(opened, 1);
            if (loaded.WTGetW != null && loaded.WTGetW(opened, out WintabInterop.LogContextW confirmed) != 0)
                lc = confirmed;

            lib = loaded;
            hctx = opened;
            activeCtx = lc;
            return true;
        }
        catch (Exception ex)
        {
            loaded.Dispose();
            error = "初始化 Wintab 失败：" + ex.Message;
            return false;
        }
    }

    private unsafe void QueryDeviceCapabilities(WintabInterop.Library loaded)
    {
        WintabInterop.Axis pAxis = default;
        if (loaded.WTInfoW(WintabInterop.WtiDevices, WintabInterop.DvcNPressure, (nint)(&pAxis)) >= Marshal.SizeOf<WintabInterop.Axis>() &&
            pAxis.AxMax > pAxis.AxMin)
        {
            pressureMin = pAxis.AxMin;
            pressureMax = pAxis.AxMax;
        }
        else { pressureMin = 0; pressureMax = 1024; }

        WintabInterop.Axis zAxis = default;
        if (loaded.WTInfoW(WintabInterop.WtiDevices, WintabInterop.DvcZ, (nint)(&zAxis)) >= Marshal.SizeOf<WintabInterop.Axis>() &&
            zAxis.AxMax > zAxis.AxMin)
        {
            zMin = zAxis.AxMin;
            zMax = zAxis.AxMax;
        }
        else { zMin = 0; zMax = 255; }

        WintabInterop.Axis* oriAxes = stackalloc WintabInterop.Axis[3];
        hasOrientation = loaded.WTInfoW(WintabInterop.WtiDevices, WintabInterop.DvcOrientation, (nint)oriAxes) >=
                         Marshal.SizeOf<WintabInterop.Axis>() * 2 &&
                         oriAxes[0].AxMax > oriAxes[0].AxMin && oriAxes[1].AxMax > oriAxes[1].AxMin;

        eraserCursors.Clear();
        uint cursorCount = 0;
        if (loaded.WTInfoW(WintabInterop.WtiInterface, WintabInterop.IfcNCursors, (nint)(&cursorCount)) >= 4 &&
            cursorCount > 0 && cursorCount <= 64)
        {
            char* nameBuf = stackalloc char[64];
            for (uint i = 0; i < cursorCount; i++)
            {
                uint caps = 0;
                uint csrType = 0;
                bool isEraser = false;
                if (loaded.WTInfoW(WintabInterop.WtiCursors + i, WintabInterop.CsrCapabilities, (nint)(&caps)) >= 4 &&
                    (caps & WintabInterop.CrcInvert) != 0)
                    isEraser = true;
                if (!isEraser && loaded.WTInfoW(WintabInterop.WtiCursors + i, WintabInterop.CsrType, (nint)(&csrType)) >= 4 &&
                    (csrType & 0x0F0F) == 0x080A) // Wacom/标准橡皮擦光标类型码
                    isEraser = true;
                if (!isEraser)
                {
                    uint bytes = loaded.WTInfoW(WintabInterop.WtiCursors + i, WintabInterop.CsrName, (nint)nameBuf);
                    if (bytes >= 2)
                    {
                        string name = new string(nameBuf, 0, Math.Min(63, (int)(bytes / 2) - 1));
                        if (name.Contains("Eraser", StringComparison.OrdinalIgnoreCase) ||
                            name.Contains("Invert", StringComparison.OrdinalIgnoreCase))
                            isEraser = true;
                    }
                }
                if (isEraser) eraserCursors.Add(i);
            }
        }
    }

    internal void HandleMessage(int message, nint wParam, nint lParam)
    {
        if (hctx == 0 || lib == null) return;
        if (message == WintabInterop.WtProximityMsg)
        {
            bool entering = ((long)lParam & 0xFFFF) != 0;
            if (!entering) OnProximityOut?.Invoke();
            return;
        }
        if (message != WintabInterop.WtPacketMsg) return;
        if (lParam != hctx) return;

        if (lib.WTPacket(hctx, unchecked((uint)(long)wParam), out WintabInterop.PacketData pkt) == 0) return;

        int sx = MapOutToScreenX(pkt.X, in activeCtx);
        int sy = MapOutToScreenY(pkt.Y, in activeCtx);

        int pRange = Math.Max(1, pressureMax - pressureMin);
        double pNorm = Math.Clamp((pkt.NormalPressure - pressureMin) / (double)pRange, 0.0, 1.0);
        ushort pressure = (ushort)Math.Round(pNorm * PenWire.MaxPressure);

        bool eraser = (pkt.Status & WintabInterop.TpsInvert) != 0 ||
                      eraserCursors.Contains(pkt.Cursor) ||
                      (hasOrientation && pkt.Orientation.Altitude < 0);
        bool tipDown = (pkt.Buttons & 1u) != 0 || pressure > 0;
        bool barrel1 = (pkt.Buttons & 2u) != 0;
        bool barrel2 = (pkt.Buttons & 4u) != 0;

        short tiltX = 0, tiltY = 0;
        ushort twist = 0;
        if (hasOrientation)
        {
            PenWire.OrientationToTilt(pkt.Orientation.Azimuth, pkt.Orientation.Altitude, out tiltX, out tiltY);
            int tw = pkt.Orientation.Twist % 3600;
            if (tw < 0) tw += 3600;
            twist = (ushort)tw;
        }

        int zRange = Math.Max(1, zMax - zMin);
        ushort distance = tipDown
            ? (ushort)0
            : (ushort)Math.Clamp((int)Math.Round((pkt.Z - zMin) / (double)zRange * PenWire.MaxDistance), 1, PenWire.MaxDistance);

        OnSample?.Invoke(new Sample(sx, sy, tipDown ? pressure : (ushort)0, tiltX, tiltY, twist, distance, tipDown, barrel1, barrel2, eraser));
    }

    internal static int MapOutToScreenX(int pkX, in WintabInterop.LogContextW ctx)
    {
        if (ctx.OutExtX == 0 || ctx.SysExtX == 0) return pkX;
        double t = (pkX - ctx.OutOrgX) / (double)ctx.OutExtX;
        return ctx.SysOrgX + (int)Math.Round(t * ctx.SysExtX);
    }

    internal static int MapOutToScreenY(int pkY, in WintabInterop.LogContextW ctx)
    {
        if (ctx.OutExtY == 0 || ctx.SysExtY == 0) return pkY;
        // 负 OutExtY 表示顶部原点向下递增；正 OutExtY 表示 Wintab 默认底部原点向上递增。
        double t = ctx.OutExtY < 0
            ? (pkY - ctx.OutOrgY) / (double)(-ctx.OutExtY)
            : 1.0 - (pkY - ctx.OutOrgY) / (double)ctx.OutExtY;
        return ctx.SysOrgY + (int)Math.Round(t * ctx.SysExtY);
    }

    internal void SetEnabled(bool enabled)
    {
        if (hctx != 0 && lib != null)
        {
            try
            {
                lib.WTEnable(hctx, enabled ? 1 : 0);
                if (enabled) lib.WTOverlap(hctx, 1);
            }
            catch (Exception) { }
        }
    }

    internal void Close()
    {
        if (hctx != 0 && lib != null)
        {
            try { lib.WTClose(hctx); } catch (Exception) { }
        }
        hctx = 0;
        lib?.Dispose();
        lib = null;
    }

    public void Dispose() => Close();
}
