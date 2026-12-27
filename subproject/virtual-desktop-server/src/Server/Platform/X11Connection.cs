using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

namespace VirtualDesktop.Server.Platform;

/// <summary>
/// 使用用户当前的本机 DISPLAY 和 Xauthority。XCB 将连接错误交给调用者，
/// X 服务器退出时只结束相关会话，无头转发仍继续运行。
/// </summary>
internal sealed class X11Connection : IDisposable
{
    private const string Xcb = "libxcb.so.1", Randr = "libxcb-randr.so.0", Test = "libxcb-xtest.so.0", Keys = "libxcb-keysyms.so.1";
    private readonly nint connection;
    private nint symbols;
    private readonly uint root;
    private readonly int width, height;

    [StructLayout(LayoutKind.Sequential)]
    private struct Iterator { internal nint Data; internal int Remaining, Index; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Monitor
    {
        internal uint Name;
        internal byte Primary, Automatic;
        internal ushort Outputs;
        internal short Left, Top;
        internal ushort Width, Height;
        internal uint MillimetersX, MillimetersY;
    }

    [DllImport(Xcb)] private static extern nint xcb_connect(string display, out int screen);
    [DllImport(Xcb)] private static extern int xcb_connection_has_error(nint c);
    [DllImport(Xcb)] private static extern nint xcb_get_setup(nint c);
    [DllImport(Xcb)] private static extern Iterator xcb_setup_roots_iterator(nint setup);
    [DllImport(Xcb)] private static extern void xcb_screen_next(ref Iterator i);
    [DllImport(Xcb)] private static extern void xcb_disconnect(nint c);
    [DllImport(Xcb)] private static extern nint xcb_request_check(nint c, uint cookie);
    [DllImport(Xcb)] private static extern uint xcb_intern_atom(nint c, byte exists, ushort length, string name);
    [DllImport(Xcb)] private static extern nint xcb_intern_atom_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern uint xcb_get_selection_owner(nint c, uint selection);
    [DllImport(Xcb)] private static extern nint xcb_get_selection_owner_reply(nint c, uint cookie, nint error);

    private uint clipboardAtom;
    internal uint ClipboardOwner()
    {
        static uint Value(nint reply)
        {
            if (reply == 0) throw new IOException("clipboard_unavailable");
            try { return (uint)Marshal.ReadInt32(reply, 8); }
            finally { free(reply); }
        }
        if (clipboardAtom == 0)
            clipboardAtom = Value(xcb_intern_atom_reply(connection, xcb_intern_atom(connection, 0, 9, "CLIPBOARD"), 0));
        return Value(xcb_get_selection_owner_reply(connection, xcb_get_selection_owner(connection, clipboardAtom), 0));
    }
    [DllImport(Randr)] private static extern uint xcb_randr_get_monitors(nint c, uint window, byte active);
    [DllImport(Randr)] private static extern nint xcb_randr_get_monitors_reply(nint c, uint cookie, nint error);
    [DllImport(Randr)] private static extern Iterator xcb_randr_get_monitors_monitors_iterator(nint reply);
    [DllImport(Randr)] private static extern void xcb_randr_monitor_info_next(ref Iterator iterator);
    [DllImport(Keys)] private static extern nint xcb_key_symbols_alloc(nint c);
    [DllImport(Keys)] private static extern void xcb_key_symbols_free(nint symbols);
    [DllImport(Keys)] private static extern nint xcb_key_symbols_get_keycode(nint symbols, uint key);
    [DllImport(Test)] private static extern uint xcb_test_get_version(nint c, byte major, ushort minor);
    [DllImport(Test)] private static extern nint xcb_test_get_version_reply(nint c, uint cookie, nint error);
    [DllImport(Test)] private static extern uint xcb_test_fake_input_checked(nint c, byte kind, byte detail,
        uint time, uint root, short x, short y, byte device);
    [DllImport("libc")] private static extern void free(nint p);
    [DllImport(Xcb)] private static extern uint xcb_get_property(nint c, byte delete, uint window, uint property,
        uint type, uint offset, uint length);
    [DllImport(Xcb)] private static extern nint xcb_get_property_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern int xcb_get_property_value_length(nint reply);
    [DllImport(Xcb)] private static extern nint xcb_get_property_value(nint reply);

    private uint ReadNumber(uint window, string name, uint type)
    {
        // EWMH 的这两项都只允许一个 32 位值，窗口销毁或窗口管理器不提供属性时返回 0。
        if (window == 0) return 0;
        nint atom = xcb_intern_atom_reply(connection, xcb_intern_atom(connection, 1, (ushort)name.Length, name), 0);
        if (atom == 0) return 0;
        uint key;
        try { key = (uint)Marshal.ReadInt32(atom, 8); }
        finally { free(atom); }
        if (key == 0) return 0;
        nint reply = xcb_get_property_reply(connection, xcb_get_property(connection, 0, window, key, type, 0, 1), 0);
        if (reply == 0) return 0;
        try
        {
            if (Marshal.ReadByte(reply, 1) != 32 || (uint)Marshal.ReadInt32(reply, 8) != type ||
                Marshal.ReadInt32(reply, 12) != 0 || xcb_get_property_value_length(reply) != 4) return 0;
            return (uint)Marshal.ReadInt32(xcb_get_property_value(reply));
        }
        finally { free(reply); }
    }

    internal uint ForegroundProcess()
    {
        const uint window = 33, cardinal = 6;
        return ReadNumber(ReadNumber(root, "_NET_ACTIVE_WINDOW", window), "_NET_WM_PID", cardinal);
    }

    internal static string Display
    {
        get
        {
            string value = Environment.GetEnvironmentVariable("DISPLAY") ?? "";
            if (!Regex.IsMatch(value, @"\A:[0-9]{1,5}(\.[0-9]{1,3})?\z"))
                throw new IOException("local_x11_required");
            return value;
        }
    }

    internal X11Connection(bool input)
    {
        connection = xcb_connect(Display, out int index);
        try
        {
            if (connection == 0 || xcb_connection_has_error(connection) != 0) throw new IOException("x11_unavailable");
            Iterator screens = xcb_setup_roots_iterator(xcb_get_setup(connection));
            for (int i = 0; i < index && screens.Remaining > 0; i++) xcb_screen_next(ref screens);
            if (screens.Remaining <= 0 || screens.Data == 0) throw new IOException("x11_screen_missing");
            root = (uint)Marshal.ReadInt32(screens.Data);
            width = (ushort)Marshal.ReadInt16(screens.Data, 20);
            height = (ushort)Marshal.ReadInt16(screens.Data, 22);
            if (!input) return;
            nint version = xcb_test_get_version_reply(connection, xcb_test_get_version(connection, 2, 2), 0);
            if (version == 0) throw new IOException("xtest_unavailable");
            free(version);
            symbols = xcb_key_symbols_alloc(connection);
            if (symbols == 0) throw new IOException("x11_keyboard_unavailable");
        }
        catch { Dispose(); throw; }
    }

    internal static DesktopScreen[] Screens()
    {
        using X11Connection x = new(false);
        List<DesktopScreen> result = [];
        nint reply = 0;
        try
        {
            reply = xcb_randr_get_monitors_reply(x.connection, xcb_randr_get_monitors(x.connection, x.root, 1), 0);
            if (reply != 0)
            {
                Iterator monitors = xcb_randr_get_monitors_monitors_iterator(reply);
                while (monitors.Remaining > 0 && result.Count < 64)
                {
                    Monitor m = Marshal.PtrToStructure<Monitor>(monitors.Data);
                    if (m.Left >= 0 && m.Top >= 0 && m.Left + m.Width <= x.width && m.Top + m.Height <= x.height)
                        result.Add(new(m.Left, m.Top, m.Width, m.Height, m.Primary != 0));
                    xcb_randr_monitor_info_next(ref monitors);
                }
            }
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { }
        finally { if (reply != 0) free(reply); }
        return result.Count == 0 ? [new(0, 0, x.width, x.height, true)] : result.ToArray();
    }

    internal void Event(byte kind, byte detail, int x = 0, int y = 0)
    {
        uint cookie = xcb_test_fake_input_checked(connection, kind, detail, 0, root, checked((short)x), checked((short)y), 0);
        nint error = xcb_request_check(connection, cookie);
        if (error != 0) free(error);
        if (error != 0 || xcb_connection_has_error(connection) != 0) throw new IOException("xtest_failed");
    }

    internal byte Keycode(uint keysym)
    {
        nint codes = xcb_key_symbols_get_keycode(symbols, keysym);
        if (codes == 0) throw new ArgumentException("unsupported_key");
        try
        {
            byte code = Marshal.ReadByte(codes);
            return code != 0 ? code : throw new ArgumentException("unsupported_key");
        }
        finally { free(codes); }
    }

    public void Dispose()
    {
        if (symbols != 0) xcb_key_symbols_free(symbols);
        if (connection != 0) xcb_disconnect(connection);
    }
}
