using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Aasc.VirtualDesktop.Host;
using VirtualDesktop.Server.Platform;

namespace Aasc.LinuxUnifiedHost;

/// <summary>每轮由本机 XRandR 清单确定范围，不信任网络端提交的像素坐标或显示器名称。</summary>
internal sealed class X11Desktop(int monitor)
{
    private readonly string display = X11Connection.Display;
    private readonly string? login = FindLogin(X11Connection.Display);
    private readonly object gate = new();
    private long checkedUntil;
    private int active = monitor;
    private DesktopScreen? latest;
    internal DesktopScreen InputScreen() => Volatile.Read(ref latest) ?? Screen();
    internal void Select(DisplayDescriptor item)
    {
        if (int.TryParse(item.Id, NumberStyles.None, CultureInfo.InvariantCulture, out int index) && index >= 0)
        {
            Volatile.Write(ref active, index);
            Volatile.Write(ref latest, new DesktopScreen(item.Left, item.Top, item.Width, item.Height, item.IsPrimary));
        }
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
        if (X11Connection.Display != display) throw new UnauthorizedAccessException();
        if (login == null) return;
        lock (gate)
        {
            // 操作窗口前强制重新查询。对同一批画面块短暂复用系统总线的结果，
            // 防止高分辨率整屏分片时每一块都启动一次 loginctl。
            if (!fresh && Environment.TickCount64 < checkedUntil) return;
            string[] state = Encoding.UTF8.GetString(LocalProcess.ReadAsync("/usr/bin/loginctl",
                ["show-session", login, "--no-pager", "-p", "LockedHint", "-p", "Active", "-p", "Type", "-p", "Display"],
                4096, CancellationToken.None, 2).GetAwaiter().GetResult()).Split('\n');
            if (!state.Contains("LockedHint=no") || !state.Contains("Active=yes") ||
                !state.Contains("Type=x11") || !state.Contains("Display=" + display.Split('.')[0]))
                throw new UnauthorizedAccessException();
            checkedUntil = Environment.TickCount64 + 400;
        }
    }
}

/// <summary>
/// 窗口与像素分别使用独立 XCB 队列，避免采集大图阻塞窗口回执。连接失败或窗口消失
/// 都转为当前请求的错误，不触发 Xlib 默认的全进程退出处理。
/// </summary>
internal sealed partial class XcbDesktop : IDisposable
{
    private const string Xcb = "libxcb.so.1";
    private readonly X11Desktop desktop;
    private nint connection;
    private readonly uint root;
    private readonly uint visual;
    private readonly byte depth;
    [StructLayout(LayoutKind.Sequential)]
    private struct Iterator { internal nint Data; internal int Count, Offset; }
    [DllImport(Xcb)] private static extern nint xcb_connect(string name, out int index);
    [DllImport(Xcb)] private static extern int xcb_connection_has_error(nint connection);
    [DllImport(Xcb)] private static extern nint xcb_get_setup(nint connection);
    [DllImport(Xcb)] private static extern Iterator xcb_setup_roots_iterator(nint setup);
    [DllImport(Xcb)] private static extern void xcb_screen_next(ref Iterator screen);
    [DllImport(Xcb)] private static extern void xcb_disconnect(nint connection);
    [DllImport("libc")] private static extern void free(nint memory);
    [DllImport("libxcb-screensaver.so.0")] private static extern uint xcb_screensaver_query_info(nint connection, uint root);
    [DllImport("libxcb-screensaver.so.0")] private static extern nint xcb_screensaver_query_info_reply(nint connection, uint cookie, nint error);

    internal XcbDesktop(X11Desktop desktop)
    {
        this.desktop = desktop;
        connection = xcb_connect(X11Connection.Display, out int index);
        try
        {
            Check();
            Iterator screen = xcb_setup_roots_iterator(xcb_get_setup(connection));
            for (int i = 0; i < index && screen.Count > 0; i++) xcb_screen_next(ref screen);
            if (screen.Count <= 0 || screen.Data == 0) throw new IOException("x11_screen_missing");
            root = U32(screen.Data);
            visual = U32(screen.Data, 32);
            depth = Marshal.ReadByte(screen.Data, 38);
            SupportsPixels = CheckVisual(screen.Data);
        }
        catch { Dispose(); throw; }
    }

    internal bool SupportsPixels { get; }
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

    internal void RequireDesktop(bool fresh = false)
    {
        Check();
        desktop.RequireLogin(fresh);
        // 私有显示器也要检查 XScreenSaver。若服务器拒绝查询则停止采集和窗口操作。
        nint result = xcb_screensaver_query_info_reply(connection, xcb_screensaver_query_info(connection, root), 0);
        if (result == 0) throw new UnauthorizedAccessException();
        try
        {
            if (Marshal.ReadByte(result, 1) is not (0 or 3)) throw new UnauthorizedAccessException();
        }
        finally { free(result); }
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
