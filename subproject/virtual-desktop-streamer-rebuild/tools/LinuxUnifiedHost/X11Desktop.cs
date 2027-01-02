using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Aasc.VirtualDesktop.Host;
using VirtualDesktop.Server.Platform;

namespace Aasc.LinuxUnifiedHost;

/// <summary>每轮由本机 XRandR 清单确定范围，不信任网络端提交的像素坐标或显示器名称。</summary>
internal sealed class X11Desktop(int monitor)
{
    private string display = X11Connection.Display;
    private string? login = FindLogin(X11Connection.Display);
    private readonly object gate = new();
    private long checkedUntil;
    private int active = monitor;
    private DesktopScreen? latest;
    internal DesktopScreen InputScreen() => Volatile.Read(ref latest) ?? Screen();
    internal string CurrentDisplay { get { lock (gate) return display; } }
    internal bool HasLogin { get { lock (gate) return login != null; } }
    internal int ActiveMonitor => Volatile.Read(ref active);
    internal void UpdateLatest(DesktopScreen screen) => Volatile.Write(ref latest, screen);

    /// <summary>动态切换到当前用户可访问的另一个本机 X11 DISPLAY（如 :0 / :1）。</summary>
    internal bool SwitchDisplay(string targetDisplay)
    {
        DiscoveredX11Display? chosen = X11Connection.DiscoverDisplays()
            .FirstOrDefault(d => string.Equals(d.Display, targetDisplay, StringComparison.Ordinal));
        if (chosen == null) return false;
        lock (gate)
        {
            X11Connection.SelectDisplay(chosen.Display, chosen.XAuthority);
            display = chosen.Display;
            login = FindLogin(display);
            checkedUntil = 0;
            Volatile.Write(ref active, 0);
            Volatile.Write(ref latest, null);
        }
        return true;
    }

    internal void Select(DisplayDescriptor item)
    {
        if (int.TryParse(item.Id, NumberStyles.None, CultureInfo.InvariantCulture, out int index) && index >= 0)
        {
            Volatile.Write(ref active, index);
            Volatile.Write(ref latest, new DesktopScreen(item.Left, item.Top, item.Width, item.Height, item.IsPrimary));
        }
    }

    /// <summary>在当前 X11 DISPLAY 内切换采集的逻辑显示器索引。</summary>
    internal bool SwitchMonitor(int index)
    {
        DesktopScreen[] screens = DesktopScreen.List();
        if ((uint)index >= screens.Length) return false;
        Volatile.Write(ref active, index);
        Volatile.Write(ref latest, screens[index]);
        return true;
    }

    internal DesktopScreen Screen()
    {
        DesktopScreen[] screens = DesktopScreen.List();
        int index = Volatile.Read(ref active);
        if ((uint)index >= screens.Length) throw new IOException("monitor_removed");
        Volatile.Write(ref latest, screens[index]);
        return screens[index];
    }

    // 启动宿主的终端可能来自 SSH。只认与本地 DISPLAY 匹配的图形登录，
    // 不把 SSH 登录或别的用户的活动状态误认为当前桌面。私有 Xvnc 没有 logind 项。
    private static string? FindLogin(string display)
    {
        const string root = "/run/systemd/sessions";
        if (!Directory.Exists(root)) return null;
        foreach (string path in Directory.EnumerateFiles(root))
        {
            string id = Path.GetFileName(path);
            if (id.Length is 0 or > 32 || !id.All(char.IsAsciiLetterOrDigit)) continue;
            try
            {
                string[] values = File.ReadAllLines(path);
                if (!values.Contains("DISPLAY=" + display.Split('.')[0])) continue;
                if (values.Contains("TYPE=wayland")) throw new NotSupportedException("x11_required");
                if (values.Contains("TYPE=x11")) return id;
            }
            catch (FileNotFoundException) { /* 并发注销，下一次 XCB 请求仍要验证连接。 */ }
        }
        return null;
    }

    internal void RequireLogin(bool fresh = false)
    {
        string expected;
        string? sessionId;
        lock (gate)
        {
            expected = display;
            sessionId = login;
        }
        if (X11Connection.Display != expected) throw new UnauthorizedAccessException();
        if (sessionId == null) return;
        lock (gate)
        {
            // 操作窗口前强制重新查询。对同一批画面块短暂复用系统总线的结果，
            // 防止高分辨率整屏分片时每一块都启动一次 loginctl。
            if (!fresh && Environment.TickCount64 < checkedUntil) return;
            string[] state = Encoding.UTF8.GetString(LocalProcess.ReadAsync("/usr/bin/loginctl",
                ["show-session", sessionId, "--no-pager", "-p", "LockedHint", "-p", "Active", "-p", "Type", "-p", "Display"],
                4096, CancellationToken.None, 2).GetAwaiter().GetResult()).Split('\n');
            if (!state.Contains("LockedHint=no") || !state.Contains("Active=yes") ||
                !state.Contains("Type=x11") || !state.Contains("Display=" + expected.Split('.')[0]))
                throw new UnauthorizedAccessException();
            checkedUntil = Environment.TickCount64 + 2000;
        }
    }
}

/// <summary>
/// 窗口与像素分别使用独立 XCB 队列，避免采集大图阻塞窗口回执。连接失败或窗口消失
/// 都转为当前请求的错误，不触发 Xlib 默认的全进程退出处理。
/// </summary>
internal sealed partial class XcbDesktop : IDisposable
{
    private const string Xcb = "libxcb.so.1", Randr = "libxcb-randr.so.0";
    private readonly X11Desktop desktop;
    private nint connection;
    private uint root;
    private uint visual;
    private byte depth;
    private int rootWidth, rootHeight;
    private long screensaverCheckedUntil;
    [StructLayout(LayoutKind.Sequential)]
    private struct Iterator { internal nint Data; internal int Count, Offset; }
    [StructLayout(LayoutKind.Sequential)]
    private struct RandrMonitor
    {
        internal uint Name;
        internal byte Primary, Automatic;
        internal ushort Outputs;
        internal short Left, Top;
        internal ushort Width, Height;
        internal uint MillimetersX, MillimetersY;
    }
    [DllImport(Xcb)] private static extern nint xcb_connect(string name, out int index);
    [DllImport(Xcb)] private static extern int xcb_connection_has_error(nint connection);
    [DllImport(Xcb)] private static extern nint xcb_get_setup(nint connection);
    [DllImport(Xcb)] private static extern Iterator xcb_setup_roots_iterator(nint setup);
    [DllImport(Xcb)] private static extern void xcb_screen_next(ref Iterator screen);
    [DllImport(Xcb)] private static extern void xcb_disconnect(nint connection);
    [DllImport(Xcb)] private static extern uint xcb_force_screen_saver(nint connection, byte mode);
    [DllImport(Xcb)] private static extern uint xcb_get_selection_owner(nint c, uint selection);
    [DllImport(Xcb)] private static extern nint xcb_get_selection_owner_reply(nint c, uint cookie, nint error);
    [DllImport(Randr)] private static extern uint xcb_randr_get_monitors(nint c, uint window, byte active);
    [DllImport(Randr)] private static extern nint xcb_randr_get_monitors_reply(nint c, uint cookie, nint error);
    [DllImport(Randr)] private static extern Iterator xcb_randr_get_monitors_monitors_iterator(nint reply);
    [DllImport(Randr)] private static extern void xcb_randr_monitor_info_next(ref Iterator iterator);
    [DllImport("libc")] private static extern void free(nint memory);
    [DllImport("libxcb-screensaver.so.0")] private static extern uint xcb_screensaver_query_info(nint connection, uint root);
    [DllImport("libxcb-screensaver.so.0")] private static extern nint xcb_screensaver_query_info_reply(nint connection, uint cookie, nint error);

    internal XcbDesktop(X11Desktop desktop)
    {
        this.desktop = desktop;
        ConnectCurrent();
    }

    private void ConnectCurrent()
    {
        connection = xcb_connect(X11Connection.Display, out int index);
        try
        {
            Check();
            Iterator screen = xcb_setup_roots_iterator(xcb_get_setup(connection));
            for (int i = 0; i < index && screen.Count > 0; i++) xcb_screen_next(ref screen);
            if (screen.Count <= 0 || screen.Data == 0) throw new IOException("x11_screen_missing");
            root = U32(screen.Data);
            rootWidth = (ushort)Marshal.ReadInt16(screen.Data, 20);
            rootHeight = (ushort)Marshal.ReadInt16(screen.Data, 22);
            visual = U32(screen.Data, 32);
            depth = Marshal.ReadByte(screen.Data, 38);
            screensaverCheckedUntil = 0;
            SupportsPixels = CheckVisual(screen.Data);
        }
        catch { Dispose(); throw; }
    }

    /// <summary>切换 DISPLAY 后重建 XCB 连接并清空旧原子与窗口代次缓存。</summary>
    internal void Reconnect()
    {
        lock (windowGate)
        {
            if (connection != 0)
            {
                xcb_disconnect(connection);
                connection = 0;
            }
            atoms.Clear();
            generations.Clear();
            ConnectCurrent();
        }
    }

    internal bool SupportsPixels { get; private set; }
    private static uint U32(nint data, int offset = 0) => unchecked((uint)Marshal.ReadInt32(data, offset));
    private void Check()
    {
        if (connection == 0 || xcb_connection_has_error(connection) != 0) throw new IOException("x11_unavailable");
    }

    // 插件输入和窗口枚举共享此 XCB 连接。每次注入前先问当前屏保状态，
    // 避免让远程首个按键在办公画面已失效时意外唤醒桌面。
    internal void RequireInputDesktop()
    {
        lock (windowGate) RequireDesktop();
    }

    /// <summary>在已有 XCB 长连接上读取 CLIPBOARD 持有者 XID，避免剪贴板轮询每 300ms 新建/断开 X11 连接与重读 Xauthority。</summary>
    internal uint ReadClipboardOwner()
    {
        lock (windowGate)
        {
            try
            {
                Check();
                uint atom = Key("CLIPBOARD");
                if (atom == 0) return 0;
                nint reply = xcb_get_selection_owner_reply(connection, xcb_get_selection_owner(connection, atom), 0);
                if (reply == 0) return 0;
                try { return U32(reply, 8); }
                finally { free(reply); }
            }
            catch (Exception) { return 0; }
        }
    }

    /// <summary>在已有 XCB 连接上直接读取当前显示器边界，避免每帧新建/销毁 X11 连接与重读 Xauthority。</summary>
    internal DesktopScreen ReadActiveScreen(int index)
    {
        Check();
        List<DesktopScreen> list = [];
        nint reply = 0;
        try
        {
            reply = xcb_randr_get_monitors_reply(connection, xcb_randr_get_monitors(connection, root, 1), 0);
            if (reply != 0)
            {
                Iterator monitors = xcb_randr_get_monitors_monitors_iterator(reply);
                while (monitors.Count > 0 && list.Count < 64)
                {
                    RandrMonitor m = Marshal.PtrToStructure<RandrMonitor>(monitors.Data);
                    if (m.Left >= 0 && m.Top >= 0 && m.Width >= 16 && m.Height >= 16)
                        list.Add(new(m.Left, m.Top, m.Width, m.Height, m.Primary != 0));
                    xcb_randr_monitor_info_next(ref monitors);
                }
            }
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { }
        finally { if (reply != 0) free(reply); }
        DesktopScreen[] screens = list.Count == 0 ? [new(0, 0, rootWidth, rootHeight, true)] : list.ToArray();
        if ((uint)index >= screens.Length) throw new IOException("monitor_removed");
        desktop.UpdateLatest(screens[index]);
        return screens[index];
    }

    internal void RequireDesktop(bool fresh = false)
    {
        Check();
        desktop.RequireLogin(fresh);
        // 发包循环每分片均会调用 RequireDesktop(false)；对 XScreenSaver 查询做 200ms 短期缓存，
        // 避免每秒数百次同步 X11 往返；窗口操作等显式 fresh=true 路径仍实时核验。
        if (!fresh && Environment.TickCount64 < screensaverCheckedUntil) return;
        // 私有显示器也要检查 XScreenSaver。若服务器拒绝查询则停止采集和窗口操作。
        nint result = xcb_screensaver_query_info_reply(connection, xcb_screensaver_query_info(connection, root), 0);
        if (result == 0) { screensaverCheckedUntil = 0; throw new UnauthorizedAccessException(); }
        byte state, kind;
        try
        {
            state = Marshal.ReadByte(result, 1);
            kind = Marshal.ReadByte(result, 24);
        }
        finally { free(result); }
        if (state is 0 or 3)
        {
            screensaverCheckedUntil = Environment.TickCount64 + 200;
            return;
        }
        // 已由 systemd-logind 追踪且未锁屏（LockedHint=no, Active=yes）时，
        // Xorg/Xvnc 默认的 5~10 分钟空闲黑屏（state=1, kind=0 BLANKED）并非锁屏，
        // 实时复核未锁屏后自动复位空闲黑屏，避免远控办公与输入被永久阻断。
        if (desktop.HasLogin && state == 1 && kind == 0)
        {
            if (!fresh) desktop.RequireLogin(fresh: true);
            xcb_force_screen_saver(connection, 0); // XCB_SCREEN_SAVER_RESET
            xcb_flush(connection);
            screensaverCheckedUntil = Environment.TickCount64 + 200;
            return;
        }
        screensaverCheckedUntil = 0;
        throw new UnauthorizedAccessException();
    }

    public void Dispose()
    {
        lock (windowGate)
        {
            nint prior = Interlocked.Exchange(ref connection, 0);
            if (prior != 0) xcb_disconnect(prior);
        }
    }
}
