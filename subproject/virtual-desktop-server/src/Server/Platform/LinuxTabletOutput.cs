using System.Buffers.Binary;
using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.Host;
using Microsoft.Win32.SafeHandles;

namespace VirtualDesktop.Server.Platform;

/// <summary>Linux 多点触摸 B 协议。仅在收到合法的按下帧后才创建虚拟触摸屏，停流立即销毁。</summary>
internal sealed class LinuxTabletOutput : ITabletOutput, IDisposable
{
    [DllImport("libc", SetLastError = true)] private static extern int open(string path, int flags);
    [DllImport("libc", SetLastError = true)] private static extern int ioctl(SafeFileHandle fd, nuint req, int value);
    [DllImport("libc", SetLastError = true)] private static extern nint write(SafeFileHandle fd, byte[] data, nuint length);
    private SafeFileHandle? device;
    private static SafeFileHandle OpenDevice() => new(open("/dev/uinput", 1 | 0x80000 | 0x20000 | 0x800), true);

    public bool Available
    {
        get
        {
            if (!OperatingSystem.IsLinux() || !Environment.Is64BitProcess) return false;
            using SafeFileHandle test = OpenDevice();
            return !test.IsInvalid;
        }
    }

    private void Create()
    {
        device = OpenDevice();
        if (device.IsInvalid) throw new IOException("touch_unavailable");
        void Configure(nuint req, int value)
        {
            if (ioctl(device, req, value) < 0) throw new IOException("touch_setup_failed");
        }
        Configure(0x40045564, 1); // EV_KEY
        Configure(0x40045565, 0x14a); // BTN_TOUCH
        Configure(0x40045564, 3); // EV_ABS
        Configure(0x4004556e, 1); // INPUT_PROP_DIRECT
        byte[] setup = new byte[1116];
        "AASC Virtual Touchscreen"u8.CopyTo(setup);
        BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(80), 6);
        BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(82), 1);
        BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(84), 2);
        foreach (int axis in new[] { 0, 1, 47, 53, 54, 57 })
        {
            Configure(0x40045567, axis);
            BinaryPrimitives.WriteInt32LittleEndian(setup.AsSpan(92 + axis * 4), axis == 47 ? 9 : 65535);
        }
        if (write(device, setup, (nuint)setup.Length) != setup.Length) throw new IOException("touch_setup_failed");
        Configure(0x5501, 0);
        // 桌面需等待 udev 完成首次枚举。设备在整个视频会话内复用。
        Thread.Sleep(180);
    }

    internal static byte[] Frame(int[] before, int[] after)
    {
        List<(ushort Type, ushort Code, int Value)> events = [(1, 0x14a, after.Length > 0 ? 1 : 0)];
        static int Find(int[] points, int id)
        {
            for (int i = 0; i < points.Length; i += 3) if (points[i] == id) return i;
            return -1;
        }
        for (int id = 1; id <= 10; id++)
        {
            int previous = Find(before, id), current = Find(after, id);
            if (previous < 0 && current < 0) continue;
            events.Add((3, 47, id - 1));
            if (current < 0) { events.Add((3, 57, -1)); continue; }
            if (previous < 0) events.Add((3, 57, id));
            events.Add((3, 53, after[current + 1]));
            events.Add((3, 54, after[current + 2]));
        }
        if (after.Length > 0) { events.Add((3, 0, after[1])); events.Add((3, 1, after[2])); }
        events.Add((0, 0, 0)); // SYN_REPORT
        byte[] result = new byte[events.Count * 24];
        for (int i = 0; i < events.Count; i++)
        {
            (ushort type, ushort code, int value) = events[i];
            Span<byte> payload = result.AsSpan(i * 24 + 16);
            BinaryPrimitives.WriteUInt16LittleEndian(payload, type);
            BinaryPrimitives.WriteUInt16LittleEndian(payload[2..], code);
            BinaryPrimitives.WriteInt32LittleEndian(payload[4..], value);
        }
        return result;
    }

    public void Send(int[] before, int[] after, bool cancel)
    {
        try
        {
            if (device == null) Create();
            byte[] bytes = Frame(before, cancel ? [] : after);
            if (write(device!, bytes, (nuint)bytes.Length) != bytes.Length) throw new IOException("touch_delivery_failed");
        }
        catch { Dispose(); throw; }
    }

    public void Dispose()
    {
        if (device is { IsInvalid: false, IsClosed: false }) ioctl(device, 0x5502, 0);
        device?.Dispose();
        device = null;
    }
}
