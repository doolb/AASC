using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Microsoft.Win32.SafeHandles;
using Nefarius.ViGEm.Client;
using Nefarius.ViGEm.Client.Targets;

namespace VirtualDesktop.Server.Platform;

/// <summary>只使用本机已安装且用户有权访问的总线。不申请提权、不安装驱动，首次有效报告到达才连接设备。</summary>
internal abstract class GamepadDevice : IDisposable
{
    internal static (bool Available, bool Feedback) Probe()
    {
        try
        {
            if (OperatingSystem.IsWindows())
            {
                bool ready = WindowsPad.ProbeBus();
                return (ready, ready);
            }
            // 两次探测都只持有未发布的 uinput 文件，不会给系统增加输入设备。
            using SafeFileHandle duplex = LinuxPad.OpenDevice(true);
            if (!duplex.IsInvalid && LinuxPad.EnableFeedback(duplex)) return (true, true);
            using SafeFileHandle writer = LinuxPad.OpenDevice(false);
            return (!writer.IsInvalid, false);
        }
        catch (Exception) { return (false, false); }
    }
    internal static GamepadDevice Open(bool feedback) => OperatingSystem.IsWindows() ? WindowsPad.Create() : new LinuxPad(feedback);
    internal virtual int Feedback => 0;
    internal static void Validate(RemoteRequest frame)
    {
        if (frame.Buttons is < 0 or > 65535 || frame.LeftTrigger is < 0 or > 255 || frame.RightTrigger is < 0 or > 255 ||
            frame.LeftX is < -32768 or > 32767 || frame.LeftY is < -32768 or > 32767 ||
            frame.RightX is < -32768 or > 32767 || frame.RightY is < -32768 or > 32767)
            throw new InvalidDataException("invalid_gamepad");
    }
    internal abstract void Send(RemoteRequest frame);
    public abstract void Dispose();

    private sealed class WindowsPad : GamepadDevice
    {
        // ViGEm 在模块初始化时加载本机 DLL。让 JIT 在进入 Windows 分支后才触及此模块。
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        internal static bool ProbeBus() { using ViGEmClient available = new(); return true; }
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        internal static GamepadDevice Create() => new WindowsPad();

        private readonly ViGEmClient bus = new();
        private readonly IXbox360Controller controller;
        private int motors;
        internal WindowsPad()
        {
            try
            {
                controller = bus.CreateXbox360Controller();
                controller.AutoSubmitReport = false;
                controller.FeedbackReceived += (_, state) => Interlocked.Exchange(ref motors, state.LargeMotor | (state.SmallMotor << 8));
                controller.Connect();
            }
            catch { bus.Dispose(); throw; }
        }
        internal override int Feedback => Volatile.Read(ref motors);
        internal override void Send(RemoteRequest r)
        {
            controller.ButtonState = (ushort)r.Buttons;
            controller.LeftTrigger = (byte)r.LeftTrigger;
            controller.RightTrigger = (byte)r.RightTrigger;
            controller.LeftThumbX = (short)r.LeftX;
            controller.LeftThumbY = (short)r.LeftY;
            controller.RightThumbX = (short)r.RightX;
            controller.RightThumbY = (short)r.RightY;
            controller.SubmitReport();
        }
        public override void Dispose() { try { controller.Disconnect(); } finally { bus.Dispose(); } }
    }

    private sealed class LinuxPad : GamepadDevice
    {
        // Linux 64 位 input_event 包含 16 字节时间戳、两个 16 位字段及有符号值。
        [DllImport("libc", SetLastError = true)] private static extern int ioctl(SafeFileHandle fd, nuint request, int value);
        [DllImport("libc", SetLastError = true)] private static extern int open(string path, int flags);
        [DllImport("libc", SetLastError = true)] private static extern nint write(SafeFileHandle fd, byte[] buffer, nuint length);
        internal static SafeFileHandle OpenDevice(bool feedback) =>
            new(open("/dev/uinput", (feedback ? 2 : 1) | 0x80000 | 0x20000 | 0x800), true);
        internal static bool EnableFeedback(SafeFileHandle fd) =>
            ioctl(fd, 0x40045564, 21) == 0 && ioctl(fd, 0x4004556b, 0x50) == 0 && ioctl(fd, 0x4004556b, 0x60) == 0;
        private readonly SafeFileHandle device;
        private readonly LinuxRumblePump? rumble;
        internal override int Feedback => rumble?.Feedback ?? 0;
        private static readonly (int Mask, ushort Key)[] Buttons =
        [
            (0x1000,304), (0x2000,305), (0x4000,307), (0x8000,308), (256,310), (512,311),
            (32,314), (16,315), (1024,316), (64,317), (128,318)
        ];
        private static readonly int[] Axes = [0, 1, 2, 3, 4, 5, 16, 17];
        internal LinuxPad(bool feedback)
        {
            device = OpenDevice(feedback);
            try
            {
                if (device.IsInvalid) throw new IOException("gamepad_unavailable");
                Configure(0x40045564, 1); Configure(0x40045564, 3);
                foreach ((int _, ushort key) in Buttons) Configure(0x40045565, key);
                byte[] setup = new byte[1116];
                Encoding.ASCII.GetBytes("AASC Virtual Gamepad").CopyTo(setup, 0);
                BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(80), 6);
                BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(82), 0x1);
                BinaryPrimitives.WriteUInt16LittleEndian(setup.AsSpan(84), 0x1);
                if (feedback)
                {
                    if (!EnableFeedback(device)) throw new IOException("gamepad_setup_failed");
                    BinaryPrimitives.WriteInt32LittleEndian(setup.AsSpan(88), LinuxRumble.Capacity);
                }
                foreach (int axis in Axes)
                {
                    Configure(0x40045567, axis);
                    (int low, int high) = axis switch { 2 or 5 => (0, 255), 16 or 17 => (-1, 1), _ => (-32768, 32767) };
                    BinaryPrimitives.WriteInt32LittleEndian(setup.AsSpan(92 + axis * 4), high);
                    BinaryPrimitives.WriteInt32LittleEndian(setup.AsSpan(348 + axis * 4), low);
                }
                Write(setup);
                Configure(0x5501, 0);
                if (feedback) rumble = new(device);
            }
            catch { device.Dispose(); throw; }
        }
        private void Configure(nuint request, int value)
        {
            if (ioctl(device, request, value) < 0) throw new IOException("gamepad_setup_failed");
        }
        private void Write(byte[] data)
        {
            if (write(device, data, (nuint)data.Length) != data.Length) throw new IOException("gamepad_write_failed");
        }
        internal override void Send(RemoteRequest r)
        {
            byte[] events = new byte[(Buttons.Length + Axes.Length + 1) * 24];
            int offset = 16;
            void Emit(ushort type, ushort code, int value)
            {
                BinaryPrimitives.WriteUInt16LittleEndian(events.AsSpan(offset), type);
                BinaryPrimitives.WriteUInt16LittleEndian(events.AsSpan(offset + 2), code);
                BinaryPrimitives.WriteInt32LittleEndian(events.AsSpan(offset + 4), value);
                offset += 24;
            }
            int Bit(int mask) => (r.Buttons & mask) != 0 ? 1 : 0;
            foreach ((int mask, ushort key) in Buttons) Emit(1, key, Bit(mask));
            Emit(3, 0, r.LeftX); Emit(3, 1, Math.Min(32767, -r.LeftY)); Emit(3, 2, r.LeftTrigger);
            Emit(3, 3, r.RightX); Emit(3, 4, Math.Min(32767, -r.RightY)); Emit(3, 5, r.RightTrigger);
            Emit(3, 16, Bit(8) - Bit(4)); Emit(3, 17, Bit(2) - Bit(1));
            Emit(0, 0, 0);
            Write(events);
        }
        public override void Dispose()
        {
            if (device.IsClosed) return;
            try { ioctl(device, 0x5502, 0); }
            finally { rumble?.Dispose(); device.Dispose(); }
        }
    }
}
