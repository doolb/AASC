using System.Runtime.InteropServices;
using System.Text;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;

namespace Aasc.LinuxUnifiedHost;

internal sealed partial class XcbDesktop
{
    private readonly Dictionary<string, uint> atoms = new(StringComparer.Ordinal);
    private readonly Dictionary<uint, uint> generations = [];
    private uint nextGeneration;
    private const uint Atom = 4, Cardinal = 6, StringAtom = 31, Window = 33;

    [DllImport(Xcb)] private static extern uint xcb_intern_atom(nint c, byte existing, ushort length, string name);
    [DllImport(Xcb)] private static extern nint xcb_intern_atom_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern uint xcb_get_property(nint c, byte delete, uint window, uint atom,
        uint type, uint offset, uint words);
    [DllImport(Xcb)] private static extern nint xcb_get_property_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern nint xcb_get_property_value(nint result);
    [DllImport(Xcb)] private static extern int xcb_get_property_value_length(nint result);
    [DllImport(Xcb)] private static extern uint xcb_get_geometry(nint c, uint window);
    [DllImport(Xcb)] private static extern nint xcb_get_geometry_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern uint xcb_translate_coordinates(nint c, uint window, uint root, short x, short y);
    [DllImport(Xcb)] private static extern nint xcb_translate_coordinates_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern uint xcb_change_window_attributes_checked(nint c, uint window, uint mask, in uint bits);
    [DllImport(Xcb)] private static extern uint xcb_send_event_checked(nint c, byte propagate, uint to, uint mask, in ClientMessage message);
    [DllImport(Xcb)] private static extern nint xcb_request_check(nint c, uint cookie);
    [DllImport(Xcb)] private static extern nint xcb_poll_for_event(nint c);

    [StructLayout(LayoutKind.Sequential)]
    private struct ClientMessage
    {
        public byte Event, Format;
        public ushort Sequence;
        public uint WindowId, Type, A, B, C, D, E;
    }

    private uint Key(string name)
    {
        if (atoms.TryGetValue(name, out uint result)) return result;
        // 仅以本地代码中的固定 ASCII 常量申请原子。绝不把远程字符串送入 X 服务器。
        nint reply = xcb_intern_atom_reply(connection, xcb_intern_atom(connection, 0, checked((ushort)name.Length), name), 0);
        if (reply == 0) throw new IOException("x11_atom");
        try { return atoms[name] = U32(reply, 8); }
        finally { free(reply); }
    }

    private byte[] Property(uint id, string key, uint type, int format, int maxBytes, bool truncate = false)
    {
        uint cookie = xcb_get_property(connection, 0, id, Key(key), type, 0, checked((uint)(maxBytes + 3) / 4));
        nint reply = xcb_get_property_reply(connection, cookie, 0);
        if (reply == 0) { Check(); return []; }
        try
        {
            if (Marshal.ReadByte(reply, 1) != format || U32(reply, 8) != type ||
                (!truncate && U32(reply, 12) != 0)) return [];
            int size = xcb_get_property_value_length(reply);
            if (size <= 0 || size > maxBytes || size % (format / 8) != 0) return [];
            byte[] bytes = new byte[size];
            Marshal.Copy(xcb_get_property_value(reply), bytes, 0, size);
            return bytes;
        }
        finally { free(reply); }
    }

    private uint[] Numbers(uint id, string key, uint type = Atom, int limit = 64, bool truncate = false) =>
        MemoryMarshal.Cast<byte, uint>(Property(id, key, type, 32, limit * 4, truncate)).ToArray();

    private uint? Number(uint id, string key, uint type = Cardinal)
    {
        byte[] bytes = Property(id, key, type, 32, 4);
        return bytes.Length == 4 ? BitConverter.ToUInt32(bytes) : null;
    }

    private string Text(uint id, string key, bool utf8 = false)
    {
        byte[] bytes = Property(id, key, utf8 ? Key("UTF8_STRING") : StringAtom, 8, 2048, true);
        return (utf8 ? Encoding.UTF8 : Encoding.Latin1).GetString(bytes).TrimEnd('\0');
    }

    // X11 顶层窗口可能被窗口管理器重新挂到装饰框下。用根窗口坐标判断采集区域，
    // 不能直接采用应用窗口相对父节点的 (0, 0)。
    private bool Inside(uint id, DesktopScreen screen)
    {
        uint geo = xcb_get_geometry(connection, id);
        uint position = xcb_translate_coordinates(connection, id, root, 0, 0);
        nint size = xcb_get_geometry_reply(connection, geo, 0);
        nint point = xcb_translate_coordinates_reply(connection, position, 0);
        try
        {
            if (size == 0 || point == 0 || Marshal.ReadByte(point, 1) == 0 || U32(size, 8) != root) return false;
            int width = (ushort)Marshal.ReadInt16(size, 16), height = (ushort)Marshal.ReadInt16(size, 18);
            int left = Marshal.ReadInt16(point, 12), top = Marshal.ReadInt16(point, 14);
            return width > 1 && height > 1 && left < screen.Left + screen.Width && top < screen.Top + screen.Height &&
                left + width > screen.Left && top + height > screen.Top;
        }
        finally { free(point); free(size); }
    }

    private bool Checked(uint cookie)
    {
        nint error = xcb_request_check(connection, cookie);
        if (error == 0) { Check(); return true; }
        free(error);
        return false;
    }

    private void Drain()
    {
        Check();
        // 即使应用复用了 XID、窗口类和进程，也不能让已关闭窗口的短期标识激活新窗口。
        for (nint ev; (ev = xcb_poll_for_event(connection)) != 0;)
        {
            if ((Marshal.ReadByte(ev) & 127) == 17) generations.Remove(U32(ev, 8)); // DestroyNotify
            free(ev);
        }
        Check();
    }

    private uint Watch(uint id)
    {
        Drain();
        if (generations.TryGetValue(id, out uint generation)) return generation;
        const uint structureNotify = 1u << 17;
        if (!Checked(xcb_change_window_attributes_checked(connection, id, 1u << 11, structureNotify))) return 0;
        return generations[id] = checked(++nextGeneration);
    }

    private void Message(uint id, string name, uint a, uint b, uint c, uint d = 0)
    {
        // EWMH 的 source indication 2 表示窗口切换器。只向根窗口发 ClientMessage，
        // 不向应用注入组合键、强制设焦点或直接移动它的窗口。
        ClientMessage message = new() { Event = 33, Format = 32, WindowId = id, Type = Key(name), A = a, B = b, C = c, D = d };
        if (!Checked(xcb_send_event_checked(connection, 0, root, (1u << 20) | (1u << 19), in message)))
            throw new WindowFailure("window_focus");
    }
}
