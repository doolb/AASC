using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

namespace VirtualDesktop.Server.Platform;

internal sealed record DiscoveredX11Display(string Display, string XAuthority, int Width, int Height, int Monitors);

/// <summary>
/// 使用用户当前的本机 DISPLAY 和 Xauthority。XCB 将连接错误交给调用者，
/// X 服务器退出时只结束相关会话，无头转发仍继续运行。
/// </summary>
internal sealed class X11Connection : IDisposable
{
    private const string Xcb = "libxcb.so.1", Randr = "libxcb-randr.so.0", Test = "libxcb-xtest.so.0", Keys = "libxcb-keysyms.so.1";
    private static readonly object DisplayGate = new();
    private static readonly Regex DisplayPattern = new(@"\A:[0-9]{1,5}(\.[0-9]{1,3})?\z", RegexOptions.CultureInvariant);
    private static readonly string? InitialDisplay = Environment.GetEnvironmentVariable("DISPLAY");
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
    [DllImport("libc", CharSet = CharSet.Ansi)] private static extern int setenv(string name, string value, int overwrite);
    [DllImport("libc", CharSet = CharSet.Ansi)] private static extern int unsetenv(string name);

    private static void SetProcessEnv(string name, string? value)
    {
        Environment.SetEnvironmentVariable(name, value);
        if (OperatingSystem.IsLinux())
        {
            if (value == null) unsetenv(name);
            else setenv(name, value, 1);
        }
    }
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

    /// <summary>读取当前前台窗口的 WM_CLASS（小写），用于识别终端窗口并在中文粘贴输入时自动使用 Ctrl+Shift+V。</summary>
    internal string ForegroundWindowClass()
    {
        const uint windowType = 33, stringType = 31;
        uint active = ReadNumber(root, "_NET_ACTIVE_WINDOW", windowType);
        if (active == 0) return "";
        nint atom = xcb_intern_atom_reply(connection, xcb_intern_atom(connection, 1, 8, "WM_CLASS"), 0);
        if (atom == 0) return "";
        uint key;
        try { key = (uint)Marshal.ReadInt32(atom, 8); }
        finally { free(atom); }
        if (key == 0) return "";
        nint reply = xcb_get_property_reply(connection, xcb_get_property(connection, 0, active, key, stringType, 0, 64), 0);
        if (reply == 0) return "";
        try
        {
            int len = xcb_get_property_value_length(reply);
            if (len <= 0 || len > 256) return "";
            byte[] buf = new byte[len];
            Marshal.Copy(xcb_get_property_value(reply), buf, 0, len);
            return Encoding.ASCII.GetString(buf).Replace('\0', ' ').Trim().ToLowerInvariant();
        }
        finally { free(reply); }
    }

    internal static uint TryReadClipboardOwner()
    {
        try
        {
            using X11Connection x = new(false);
            return x.ClipboardOwner();
        }
        catch (Exception) { return 0; }
    }

    internal static string Display
    {
        get
        {
            lock (DisplayGate)
            {
                string value = Environment.GetEnvironmentVariable("DISPLAY") ?? "";
                if (!DisplayPattern.IsMatch(value))
                    throw new IOException("local_x11_required");
                return value;
            }
        }
    }

    internal static string? TryReadCurrentDisplay()
    {
        lock (DisplayGate)
        {
            string value = Environment.GetEnvironmentVariable("DISPLAY") ?? "";
            return DisplayPattern.IsMatch(value) ? value : null;
        }
    }

    internal static bool ValidDisplayName(string? value) => value != null && DisplayPattern.IsMatch(value);

    /// <summary>收集当前用户可读且非符号链接的 Xauthority 候选文件（支持 SDDM /tmp/xauth_* 与 ~/.Xauthority）。</summary>
    private static List<string> CandidateAuthorities()
    {
        List<string> result = [];
        HashSet<string> seen = new(StringComparer.Ordinal);
        void TryAdd(string? path)
        {
            if (string.IsNullOrWhiteSpace(path) || !seen.Add(path)) return;
            try
            {
                FileInfo info = new(path);
                if (!info.Exists || info.Attributes.HasFlag(FileAttributes.ReparsePoint) || info.Length <= 0 || info.Length > 1024 * 1024)
                    return;
                using FileStream probe = info.Open(FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                result.Add(path);
            }
            catch (Exception) { }
        }

        bool isolated = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("VD_TEST_ISOLATED_X11")) ||
            !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("VD_ISOLATED_X_PID"));
        TryAdd(Environment.GetEnvironmentVariable("XAUTHORITY"));
        if (isolated) return result;

        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (!string.IsNullOrEmpty(home)) TryAdd(Path.Combine(home, ".Xauthority"));

        // SDDM / GDM 等显示管理器常把当前登录用户的 :0 认证 Cookie 放在 /tmp/xauth_* 或 $XDG_RUNTIME_DIR 下。
        void ScanDir(string? dir, string pattern)
        {
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return;
            try
            {
                foreach (string file in Directory.EnumerateFiles(dir, pattern)) TryAdd(file);
            }
            catch (Exception) { }
        }
        ScanDir("/tmp", "xauth_*");
        string? runtimeDir = Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR");
        ScanDir(runtimeDir, "xauth_*");
        ScanDir(runtimeDir, ".mutter-Xwaylandauth.*");
        if (!string.IsNullOrEmpty(runtimeDir)) TryAdd(Path.Combine(runtimeDir, "gdm", "Xauthority"));
        return result;
    }

    private static string ExtractDisplayNumber(string display)
    {
        if (string.IsNullOrEmpty(display) || display[0] != ':') return "";
        int dot = display.IndexOf('.');
        return dot > 1 ? display[1..dot] : display[1..];
    }

    /// <summary>
    /// 解析标准 MIT Xauthority 二进制记录中的 Display 编号集合（空字符串表示通配记录）。
    /// 预先按编号匹配可避免把 :1 的 ~/.Xauthority 传给 :0 导致 libxcb 向 stderr 输出误导性的 Authorization required 提示。
    /// </summary>
    private static HashSet<string>? ReadXauthDisplayNumbers(string path)
    {
        try
        {
            byte[] data = File.ReadAllBytes(path);
            HashSet<string> numbers = new(StringComparer.Ordinal);
            int offset = 0;
            bool readSegment(out ReadOnlySpan<byte> seg)
            {
                seg = default;
                if (offset + 2 > data.Length) return false;
                int len = BinaryPrimitives.ReadUInt16BigEndian(data.AsSpan(offset, 2));
                offset += 2;
                if (offset + len > data.Length) return false;
                seg = data.AsSpan(offset, len);
                offset += len;
                return true;
            }
            while (offset + 2 <= data.Length)
            {
                offset += 2; // family (uint16 big-endian)
                if (!readSegment(out _)) break;                  // address
                if (!readSegment(out ReadOnlySpan<byte> num)) break; // display number
                if (!readSegment(out _)) break;                  // auth protocol name
                if (!readSegment(out _)) break;                  // auth cookie data
                numbers.Add(num.Length == 0 ? "" : Encoding.ASCII.GetString(num));
            }
            return numbers.Count > 0 ? numbers : null;
        }
        catch (Exception)
        {
            return null;
        }
    }

    private static bool TryProbeDisplay(string display, string? authority, out int width, out int height, out int monitors)
    {
        width = height = monitors = 0;
        string? prevAuth = Environment.GetEnvironmentVariable("XAUTHORITY");
        try
        {
            SetProcessEnv("XAUTHORITY", authority);
            nint conn = xcb_connect(display, out int index);
            if (conn == 0) return false;
            try
            {
                if (xcb_connection_has_error(conn) != 0) return false;
                Iterator roots = xcb_setup_roots_iterator(xcb_get_setup(conn));
                for (int i = 0; i < index && roots.Remaining > 0; i++) xcb_screen_next(ref roots);
                if (roots.Remaining <= 0 || roots.Data == 0) return false;
                uint rootWin = (uint)Marshal.ReadInt32(roots.Data);
                width = (ushort)Marshal.ReadInt16(roots.Data, 20);
                height = (ushort)Marshal.ReadInt16(roots.Data, 22);
                if (width < 16 || height < 16) return false;

                int count = 0;
                nint reply = 0;
                try
                {
                    reply = xcb_randr_get_monitors_reply(conn, xcb_randr_get_monitors(conn, rootWin, 1), 0);
                    if (reply != 0)
                    {
                        Iterator it = xcb_randr_get_monitors_monitors_iterator(reply);
                        while (it.Remaining > 0 && count < 64) { count++; xcb_randr_monitor_info_next(ref it); }
                    }
                }
                catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { }
                finally { if (reply != 0) free(reply); }
                monitors = Math.Max(1, count);
                return true;
            }
            finally { xcb_disconnect(conn); }
        }
        catch (Exception) { return false; }
        finally { SetProcessEnv("XAUTHORITY", prevAuth); }
    }

    /// <summary>枚举当前用户实际可连接的本机 X11 显示会话（按序号升序，自动匹配对应 Xauthority）。</summary>
    internal static DiscoveredX11Display[] DiscoverDisplays()
    {
        if (!OperatingSystem.IsLinux()) return [];
        lock (DisplayGate)
        {
            List<string> candidates = [];
            bool isolated = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("VD_TEST_ISOLATED_X11")) ||
                !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("VD_ISOLATED_X_PID"));
            if (isolated)
            {
                if (ValidDisplayName(InitialDisplay)) candidates.Add(InitialDisplay!);
                string? cur = Environment.GetEnvironmentVariable("DISPLAY");
                if (ValidDisplayName(cur) && !candidates.Contains(cur!, StringComparer.Ordinal)) candidates.Add(cur!);
                string? extra = Environment.GetEnvironmentVariable("VD_TEST_EXTRA_DISPLAYS");
                if (!string.IsNullOrEmpty(extra))
                {
                    foreach (string item in extra.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                        if (ValidDisplayName(item) && !candidates.Contains(item, StringComparer.Ordinal)) candidates.Add(item);
                }
            }
            else if (Directory.Exists("/tmp/.X11-unix"))
            {
                List<(int Number, string Name)> found = [];
                try
                {
                    foreach (string entry in Directory.EnumerateFileSystemEntries("/tmp/.X11-unix", "X*"))
                    {
                        string file = Path.GetFileName(entry);
                        if (file.Length > 1 && int.TryParse(file.AsSpan(1), System.Globalization.NumberStyles.None,
                            System.Globalization.CultureInfo.InvariantCulture, out int num))
                            found.Add((num, ":" + num));
                    }
                }
                catch (Exception) { }
                foreach (var item in found.OrderBy(x => x.Number)) candidates.Add(item.Name);
            }

            List<string> auths = CandidateAuthorities();
            List<(string Path, HashSet<string>? DisplayNumbers)> parsedAuths = [];
            foreach (string auth in auths) parsedAuths.Add((auth, ReadXauthDisplayNumbers(auth)));

            List<DiscoveredX11Display> result = [];
            foreach (string display in candidates)
            {
                string number = ExtractDisplayNumber(display);
                bool matched = false;
                bool hadSpecificAuth = false;
                foreach (var entry in parsedAuths)
                {
                    if (entry.DisplayNumbers != null &&
                        !entry.DisplayNumbers.Contains(number) &&
                        !entry.DisplayNumbers.Contains(""))
                        continue;
                    hadSpecificAuth = true;
                    if (TryProbeDisplay(display, entry.Path, out int w, out int h, out int m))
                    {
                        result.Add(new DiscoveredX11Display(display, entry.Path, w, h, m));
                        matched = true;
                        break;
                    }
                }
                // 部分无认证本地 X11（如未配 -auth 的 Xvnc）允许空 XAUTHORITY 连接，仅在未找到匹配 Xauthority 时兜底尝试一次。
                if (!matched && !hadSpecificAuth && TryProbeDisplay(display, null, out int w0, out int h0, out int m0))
                    result.Add(new DiscoveredX11Display(display, "", w0, h0, m0));
            }
            return result.ToArray();
        }
    }

    internal static void SelectDisplay(string display, string authority)
    {
        if (!ValidDisplayName(display)) throw new InvalidDataException("invalid_display");
        lock (DisplayGate)
        {
            SetProcessEnv("DISPLAY", display);
            if (!string.IsNullOrEmpty(authority))
                SetProcessEnv("XAUTHORITY", authority);
        }
    }

    /// <summary>按持久化偏好或可用列表确保进程已绑定有效的本机 DISPLAY 与 XAUTHORITY。</summary>
    internal static DiscoveredX11Display? EnsureActiveDisplay(string? preferredDisplay)
    {
        if (!OperatingSystem.IsLinux()) return null;
        DiscoveredX11Display[] all = DiscoverDisplays();
        if (all.Length == 0) return null;
        if (!string.IsNullOrEmpty(preferredDisplay))
        {
            DiscoveredX11Display? pref = all.FirstOrDefault(d => string.Equals(d.Display, preferredDisplay, StringComparison.Ordinal));
            if (pref != null)
            {
                SelectDisplay(pref.Display, pref.XAuthority);
                return pref;
            }
        }
        string? cur = TryReadCurrentDisplay();
        if (cur != null)
        {
            DiscoveredX11Display? matchCur = all.FirstOrDefault(d => string.Equals(d.Display, cur, StringComparison.Ordinal));
            if (matchCur != null)
            {
                SelectDisplay(matchCur.Display, matchCur.XAuthority);
                return matchCur;
            }
        }
        SelectDisplay(all[0].Display, all[0].XAuthority);
        return all[0];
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

    internal static (int Width, int Height) RootSize()
    {
        using X11Connection x = new(false);
        return (Math.Max(1, x.width), Math.Max(1, x.height));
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
