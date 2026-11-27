using System.Runtime.InteropServices;

namespace VirtualDesktopClient;

// 使用 Windows 自带 XInput；保持结构与系统 ABI 一致。
internal static class GamepadInput
{
    public static uint Slot { get; set; }
    [StructLayout(LayoutKind.Sequential)]
    internal struct Pad
    {
        public ushort Buttons;
        public byte LeftTrigger, RightTrigger;
        public short LeftX, LeftY, RightX, RightY;
    }
    [StructLayout(LayoutKind.Sequential)]
    internal struct State { public uint Packet; public Pad Pad; }
    [DllImport("xinput1_4.dll")] private static extern uint XInputGetState(uint userIndex, out State state);
    [StructLayout(LayoutKind.Sequential)] private struct Vibration { public ushort Left, Right; }
    [DllImport("xinput1_4.dll")] private static extern uint XInputSetState(uint userIndex, ref Vibration vibration);
    public static void Vibrate(float left, float right)
    {
        try { var value = new Vibration { Left = (ushort)(Math.Clamp(left, 0, 1)*65535), Right = (ushort)(Math.Clamp(right, 0, 1)*65535) }; XInputSetState(Slot, ref value); }
        catch (DllNotFoundException) { } catch (EntryPointNotFoundException) { }
    }
    public static bool TryRead(out State state)
    {
        try { return XInputGetState(Slot, out state) == 0; }
        catch (DllNotFoundException) { state = default; return false; }
        catch (EntryPointNotFoundException) { state = default; return false; }
    }
}
