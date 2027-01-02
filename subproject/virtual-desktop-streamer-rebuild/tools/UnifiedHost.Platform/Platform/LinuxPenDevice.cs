using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using Aasc.Streamer.Plugin.Sdk;
using Microsoft.Win32.SafeHandles;

namespace VirtualDesktop.Server.Platform;

/// <summary>
/// Linux 虚拟数位板（/dev/uinput）：按需懒创建 AASC Virtual Wintab Pen，
/// 通过 INPUT_PROP_DIRECT + UI_ABS_SETUP 声明直投数位板，兼容 X11 原生绘图软件（Krita/Blender/GIMP）与 Wine wintab32.dll。
/// 严格执行 BTN_TOOL_PEN / BTN_TOOL_RUBBER 互斥切换与离屏归零。
/// </summary>
[SupportedOSPlatform("linux")]
internal sealed class LinuxPenDevice : IDisposable
{
    private const nuint UiDevCreate = 0x5501;
    private const nuint UiDevDestroy = 0x5502;
    private const nuint UiDevSetup = 0x405c5503;   // _IOW('U', 3, struct uinput_setup [92B])
    private const nuint UiAbsSetup = 0x401c5504;   // _IOW('U', 4, struct uinput_abs_setup [28B])
    private const nuint UiSetEvBit = 0x40045564;
    private const nuint UiSetKeyBit = 0x40045565;
    private const nuint UiSetAbsBit = 0x40045567;
    private const nuint UiSetPropBit = 0x4004556e;

    private const ushort EvSyn = 0x00, EvKey = 0x01, EvAbs = 0x03;
    private const ushort SynReport = 0x00;
    private const int InputPropDirect = 0x01;
    private const ushort BusUsb = 0x03;

    internal const ushort BtnToolPen = 0x140;
    internal const ushort BtnToolRubber = 0x141;
    internal const ushort BtnTouch = 0x14a;
    internal const ushort BtnStylus = 0x14b;
    internal const ushort BtnStylus2 = 0x14c;

    internal const ushort AbsX = 0x00;
    internal const ushort AbsY = 0x01;
    internal const ushort AbsPressure = 0x18;
    internal const ushort AbsDistance = 0x19;
    internal const ushort AbsTiltX = 0x1a;
    internal const ushort AbsTiltY = 0x1b;

    internal const string DeviceName = "AASC Virtual Wintab Pen";

    [StructLayout(LayoutKind.Sequential)]
    private struct InputAbsInfo
    {
        public int Value, Minimum, Maximum, Fuzz, Flat, Resolution;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UinputAbsSetup
    {
        public ushort Code;
        public ushort Pad;
        public InputAbsInfo AbsInfo;
    }

    [DllImport("libc", SetLastError = true)] private static extern int open(string path, int flags);
    [DllImport("libc", SetLastError = true)] private static extern int ioctl(SafeFileHandle fd, nuint request, int value);
    [DllImport("libc", SetLastError = true)] private static extern int ioctl(SafeFileHandle fd, nuint request, ref UinputAbsSetup setup);
    [DllImport("libc", SetLastError = true)] private static extern int ioctl(SafeFileHandle fd, nuint request, byte[] setup);
    [DllImport("libc", SetLastError = true)] private static extern nint write(SafeFileHandle fd, byte[] buffer, nuint length);

    private enum ActiveTool { None = 0, Pen = 1, Eraser = 2 }

    private SafeFileHandle? device;
    private ActiveTool activeTool = ActiveTool.None;
    private bool disposed;

    internal static bool Probe()
    {
        if (!OperatingSystem.IsLinux()) return false;
        try
        {
            using SafeFileHandle fd = OpenUinput();
            return !fd.IsInvalid;
        }
        catch (Exception) { return false; }
    }

    private static SafeFileHandle OpenUinput() =>
        new(open("/dev/uinput", 1 | 0x80000 | 0x20000 | 0x800), true); // O_WRONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK

    /// <summary>将单屏归一化坐标 (0..65535) 映射到 X11 虚拟根屏幕绝对轴坐标 (0..65535)。</summary>
    internal static int MapToRootAxis(ushort norm, int screenOrigin, int screenSize, int rootSize)
    {
        int sw = Math.Max(1, screenSize);
        int rw = Math.Max(1, rootSize);
        double pixel = screenOrigin + (norm / 65535.0) * (sw - 1);
        double ratio = rw <= 1 ? 0.0 : pixel / (rw - 1);
        return (int)Math.Clamp(Math.Round(ratio * 65535.0), 0.0, 65535.0);
    }

    private void EnsureOpened()
    {
        if (device != null && !device.IsClosed && !device.IsInvalid) return;
        SafeFileHandle fd = OpenUinput();
        if (fd.IsInvalid) throw new IOException("uinput_pen_unavailable");
        try
        {
            Configure(fd, UiSetEvBit, EvSyn);
            Configure(fd, UiSetEvBit, EvKey);
            Configure(fd, UiSetEvBit, EvAbs);
            Configure(fd, UiSetPropBit, InputPropDirect);

            foreach (ushort key in new[] { BtnToolPen, BtnToolRubber, BtnTouch, BtnStylus, BtnStylus2 })
                Configure(fd, UiSetKeyBit, key);

            ConfigureAbs(fd, AbsX, 0, 65535, 100);
            ConfigureAbs(fd, AbsY, 0, 65535, 100);
            ConfigureAbs(fd, AbsPressure, 0, 8191, 0);
            ConfigureAbs(fd, AbsTiltX, -90, 90, 57);
            ConfigureAbs(fd, AbsTiltY, -90, 90, 57);
            ConfigureAbs(fd, AbsDistance, 0, 255, 0);

            // struct uinput_setup (92B): input_id(8B) + name[80] + ff_effects_max(4B)
            byte[] setup = new byte[92];
            BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(0), BusUsb);
            BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(2), 0x28BD); // 通用虚拟数位板 VID/PID
            BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(4), 0xAA01);
            BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(6), 0x0001);
            Encoding.ASCII.GetBytes(DeviceName).CopyTo(setup, 8);
            if (ioctl(fd, UiDevSetup, setup) < 0) throw new IOException("uinput_pen_setup_failed");
            if (ioctl(fd, UiDevCreate, 0) < 0) throw new IOException("uinput_pen_create_failed");
            device = fd;
        }
        catch
        {
            fd.Dispose();
            throw;
        }
    }

    private static void Configure(SafeFileHandle fd, nuint request, int value)
    {
        if (ioctl(fd, request, value) < 0) throw new IOException("uinput_pen_config_failed");
    }

    private static void ConfigureAbs(SafeFileHandle fd, ushort code, int min, int max, int resolution)
    {
        Configure(fd, UiSetAbsBit, code);
        UinputAbsSetup setup = new()
        {
            Code = code,
            AbsInfo = new InputAbsInfo { Minimum = min, Maximum = max, Resolution = resolution }
        };
        if (ioctl(fd, UiAbsSetup, ref setup) < 0) throw new IOException("uinput_pen_abs_failed");
    }

    private void WriteEvents(ReadOnlySpan<(ushort Type, ushort Code, int Value)> events)
    {
        // Linux x86_64 struct input_event = 24B (timeval 16B + type 2B + code 2B + value 4B)
        byte[] buffer = new byte[events.Length * 24];
        for (int i = 0; i < events.Length; i++)
        {
            int off = i * 24 + 16;
            BinaryPrimitives.WriteUInt16LittleEndian(buffer.AsSpan(off), events[i].Type);
            BinaryPrimitives.WriteUInt16LittleEndian(buffer.AsSpan(off + 2), events[i].Code);
            BinaryPrimitives.WriteInt32LittleEndian(buffer.AsSpan(off + 4), events[i].Value);
        }
        if (write(device!, buffer, (nuint)buffer.Length) != buffer.Length)
            throw new IOException("uinput_pen_write_failed");
    }

    internal void Send(HostPenFrame frame, DesktopScreen screen, int rootWidth, int rootHeight)
    {
        ObjectDisposedException.ThrowIf(disposed, this);
        bool inRange = (frame.Flags & HostPenFrame.FlagInRange) != 0 && (frame.Flags & HostPenFrame.FlagCancel) == 0;
        if (!inRange)
        {
            Cancel();
            return;
        }
        EnsureOpened();
        ActiveTool wantTool = (frame.Flags & HostPenFrame.FlagEraser) != 0 ? ActiveTool.Eraser : ActiveTool.Pen;

        // 笔尖与橡皮擦切换时，必须先释放旧工具并 SYN_REPORT，严禁两工具同时置 1。
        if (activeTool != ActiveTool.None && activeTool != wantTool)
        {
            ushort oldToolKey = activeTool == ActiveTool.Eraser ? BtnToolRubber : BtnToolPen;
            WriteEvents([
                (EvKey, BtnTouch, 0),
                (EvKey, BtnStylus, 0),
                (EvKey, BtnStylus2, 0),
                (EvAbs, AbsPressure, 0),
                (EvKey, oldToolKey, 0),
                (EvSyn, SynReport, 0)
            ]);
            activeTool = ActiveTool.None;
        }

        int absX = MapToRootAxis(frame.X, screen.Left, screen.Width, rootWidth);
        int absY = MapToRootAxis(frame.Y, screen.Top, screen.Height, rootHeight);
        bool tipDown = (frame.Flags & HostPenFrame.FlagTipDown) != 0;
        int pressure = tipDown ? Math.Clamp((int)frame.Pressure, 0, 8191) : 0;
        int tiltX = Math.Clamp((int)Math.Round(frame.TiltX / 10.0), -90, 90);
        int tiltY = Math.Clamp((int)Math.Round(frame.TiltY / 10.0), -90, 90);
        int distance = tipDown ? 0 : Math.Clamp((int)frame.Distance, 0, 255);
        ushort toolKey = wantTool == ActiveTool.Eraser ? BtnToolRubber : BtnToolPen;

        WriteEvents([
            (EvKey, toolKey, 1),
            (EvKey, BtnTouch, tipDown ? 1 : 0),
            (EvKey, BtnStylus, (frame.Flags & HostPenFrame.FlagBarrel1) != 0 ? 1 : 0),
            (EvKey, BtnStylus2, (frame.Flags & HostPenFrame.FlagBarrel2) != 0 ? 1 : 0),
            (EvAbs, AbsX, absX),
            (EvAbs, AbsY, absY),
            (EvAbs, AbsPressure, pressure),
            (EvAbs, AbsTiltX, tiltX),
            (EvAbs, AbsTiltY, tiltY),
            (EvAbs, AbsDistance, distance),
            (EvSyn, SynReport, 0)
        ]);
        activeTool = wantTool;
    }

    internal void Cancel()
    {
        if (device == null || device.IsClosed || activeTool == ActiveTool.None) return;
        try
        {
            WriteEvents([
                (EvKey, BtnTouch, 0),
                (EvKey, BtnStylus, 0),
                (EvKey, BtnStylus2, 0),
                (EvAbs, AbsPressure, 0),
                (EvAbs, AbsDistance, 0),
                (EvKey, BtnToolPen, 0),
                (EvKey, BtnToolRubber, 0),
                (EvSyn, SynReport, 0)
            ]);
        }
        catch (Exception) { }
        finally { activeTool = ActiveTool.None; }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        Cancel();
        if (device == null || device.IsClosed) return;
        try { ioctl(device, UiDevDestroy, 0); } catch (Exception) { }
        finally { device.Dispose(); device = null; }
    }
}
