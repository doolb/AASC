using System.Runtime.InteropServices;

namespace VirtualDesktop.Server.Platform;

/// <summary>只向当前交互桌面提交输入，不切换桌面或尝试提升权限。INPUT 的联合体按系统指针宽度布局。</summary>
internal sealed class WindowsInput(DesktopScreen screen) : DesktopInput(screen)
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Mouse { internal int X, Y; internal uint Data, Flags, Time; internal nuint Extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Keyboard { internal ushort VirtualKey, Scan; internal uint Flags, Time; internal nuint Extra; }
    [StructLayout(LayoutKind.Explicit)]
    private struct Payload
    {
        [FieldOffset(0)] internal Mouse Mouse;
        [FieldOffset(0)] internal Keyboard Keyboard;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { internal uint Kind; internal Payload Value; }
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);

    private static void Submit(params Input[] events)
    {
        if (SendInput((uint)events.Length, events, Marshal.SizeOf<Input>()) != events.Length)
            throw new IOException("windows_input_denied");
    }

    private static Input KeyboardEvent(ushort key, ushort scan, uint flags) =>
        new() { Kind = 1, Value = new() { Keyboard = new() { VirtualKey = key, Scan = scan, Flags = flags } } };
    private static void MouseEvent(uint flags, int x = 0, int y = 0, uint data = 0) =>
        Submit(new Input { Value = new() { Mouse = new() { X = x, Y = y, Flags = flags, Data = data } } });

    protected override void Key(int code, bool down)
    {
        bool extended = code is >= 33 and <= 40 or 44 or 45 or 46 or 91 or 92 or 93 or 111 or 144 or 163 or 165;
        Submit(KeyboardEvent((ushort)code, 0, (extended ? 1u : 0) | (down ? 0 : 2u)));
    }

    protected override void Button(int code, bool down)
    {
        uint flag = code switch { 1 => 2u, 2 => 8u, 3 => 32u, _ => 128u };
        MouseEvent(down ? flag : flag << 1, data: code >= 4 ? (uint)(code - 3) : 0);
    }

    protected override void Move(int x, int y, bool relative)
    {
        if (relative) { MouseEvent(1, x, y); return; }
        MouseEvent(0xc001, DesktopScreen.VirtualAxis(x, GetSystemMetrics(76), GetSystemMetrics(78)),
            DesktopScreen.VirtualAxis(y, GetSystemMetrics(77), GetSystemMetrics(79)));
    }

    protected override void Wheel(float x, float y)
    {
        if (x != 0) MouseEvent(0x1000, data: unchecked((uint)(int)Math.Round(x * 8)));
        if (y != 0) MouseEvent(0x800, data: unchecked((uint)(int)Math.Round(y * 8)));
    }

    protected override void Text(string text)
    {
        foreach (char ch in text) Submit(KeyboardEvent(0, ch, 4), KeyboardEvent(0, ch, 6));
    }

    protected override void Close() { }
}
