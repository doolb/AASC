using System.Globalization;
using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;

namespace Aasc.LinuxUnifiedHost;

/// <summary>窗口管理器负责激活、最大化与单窗口边界。即使多个控制者同时查询，XCB 事件队列也只由一个调用者消费。</summary>
internal sealed partial class XcbDesktop : IMoveAwareAppWindows
{
    private readonly object windowGate = new();
    private const int ClientLimit = 512;
    private const string Active = "_NET_ACTIVE_WINDOW";
    private const string State = "_NET_WM_STATE";
    private const string Horizontal = "_NET_WM_STATE_MAXIMIZED_HORZ";
    private const string Vertical = "_NET_WM_STATE_MAXIMIZED_VERT";
    private const ushort ConfigWidth = 0x04;
    private const ushort ConfigHeight = 0x08;
    private const ushort Button1Mask = 0x0100;

    [DllImport(Xcb)] private static extern uint xcb_configure_window(nint c, uint window, ushort mask, uint[] values);
    [DllImport(Xcb)] private static extern int xcb_flush(nint c);
    [DllImport(Xcb)] private static extern uint xcb_query_pointer(nint c, uint window);
    [DllImport(Xcb)] private static extern nint xcb_query_pointer_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern uint xcb_query_tree(nint c, uint window);
    [DllImport(Xcb)] private static extern nint xcb_query_tree_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern int xcb_query_tree_children_length(nint reply);
    [DllImport(Xcb)] private static extern nint xcb_query_tree_children(nint reply);
    [DllImport(Xcb)] private static extern uint xcb_get_window_attributes(nint c, uint window);
    [DllImport(Xcb)] private static extern nint xcb_get_window_attributes_reply(nint c, uint cookie, nint error);

    private static long ReadProcessStartOrder(uint pid)
    {
        if (pid == 0) return 0;
        try
        {
            string stat = File.ReadAllText($"/proc/{pid}/stat");
            int rparen = stat.LastIndexOf(')');
            if (rparen < 0 || rparen + 2 >= stat.Length) return 0;
            string[] fields = stat[(rparen + 2)..].Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (fields.Length > 19 && long.TryParse(fields[19], NumberStyles.None, CultureInfo.InvariantCulture, out long ticks))
                return ticks;
        }
        catch (Exception) { }
        return 0;
    }

    // 登录后窗口管理器可能晚于宿主启动或重新启动。每个获准的新连接重新检测一次，
    // 不因能力探测失败中断已经可用的办公采集与原协议连接。
    internal bool SupportsWindows()
    {
        lock (windowGate)
        {
            try { return CheckManager(); }
            catch (IOException) { return false; }
        }
    }

    private bool CheckManager()
    {
        uint wm = Number(root, "_NET_SUPPORTING_WM_CHECK", Window) ?? 0;
        if (wm == 0 || Number(wm, "_NET_SUPPORTING_WM_CHECK", Window) != wm) return false;
        uint[] supported = Numbers(root, "_NET_SUPPORTED", Atom, 2048);
        return supported.Contains(Key(Active)) && supported.Contains(Key("_NET_CLIENT_LIST"));
    }

    private void Guard(bool fresh = false)
    {
        try
        {
            RequireDesktop(fresh);
            if (!CheckManager()) throw new WindowFailure("window_desktop");
            Drain();
        }
        catch (UnauthorizedAccessException) { throw new WindowFailure("window_desktop"); }
    }

    private uint[] Clients() => Numbers(root, "_NET_CLIENT_LIST", Window, ClientLimit, true);
    private bool OnWorkspace(uint id)
    {
        uint? workspace = Number(id, "_NET_WM_DESKTOP");
        return workspace == null || workspace == uint.MaxValue || workspace == Number(root, "_NET_CURRENT_DESKTOP");
    }

    private DesktopWindow? Inspect(uint id, DesktopScreen screen, uint activeWindow = 0)
    {
        if (id == 0 || id == root || !OnWorkspace(id)) return null;
        uint? parent = Number(id, "WM_TRANSIENT_FOR", Window);
        if (parent is > 0 && parent != root) return null;
        uint[] types = Numbers(id, "_NET_WM_WINDOW_TYPE");
        if (types.Length != 0 && types[0] != Key("_NET_WM_WINDOW_TYPE_NORMAL") &&
            types[0] != Key("_NET_WM_WINDOW_TYPE_DIALOG")) return null;
        uint[] states = Numbers(id, State);
        if (states.Contains(Key("_NET_WM_STATE_SKIP_TASKBAR"))) return null;
        uint[] life = Numbers(id, "WM_STATE", Key("WM_STATE"), 2);
        // 保留最小化窗口。它们未映射到屏幕，但应当可以从任务栏恢复。
        if (life.Length == 0 || life[0] is not (1 or 3) || !Inside(id, screen)) return null;
        uint pid = Number(id, "_NET_WM_PID") ?? 0;
        if (pid == Environment.ProcessId) return null;
        string title = Text(id, "_NET_WM_NAME", true);
        if (string.IsNullOrWhiteSpace(title)) title = Text(id, "WM_NAME");
        if (string.IsNullOrWhiteSpace(title)) return null;
        string name = Text(id, "WM_CLASS");
        uint generation = Watch(id);
        return generation == 0 ? null : new DesktopWindow((nint)id, pid, generation, name, title,
            active: activeWindow != 0 && id == activeWindow, createdOrder: ReadProcessStartOrder(pid));
    }

    public IReadOnlyList<DesktopWindow> List()
    {
        lock (windowGate)
        {
            Guard();
            DesktopScreen screen = desktop.Screen();
            uint activeWindow = Number(root, Active, Window) ?? 0;
            List<DesktopWindow> result = [];
            foreach (uint id in Clients())
            {
                if (Inspect(id, screen, activeWindow) is { } item) result.Add(item);
                if (result.Count == WindowCatalog.Limit) break;
            }
            Drain();
            result.RemoveAll(item => !generations.TryGetValue((uint)item.Handle, out uint gen) || gen != item.Thread);
            return result;
        }
    }

    public string? Icon(DesktopWindow item)
    {
        lock (windowGate)
        {
            uint id = (uint)item.Handle;
            Drain();
            if (!generations.TryGetValue(id, out uint gen) || gen != item.Thread) return null;
            // 只读定长的 EWMH ARGB 属性，不解析图标名或应用路径。最多复制 512 KiB。
            return ConvertIcon(Numbers(id, "_NET_WM_ICON", Cardinal, 128 * 1024, true));
        }
    }

    internal static string? ConvertIcon(ReadOnlySpan<uint> data)
    {
        const int size = WindowCatalog.IconSize;
        int best = int.MaxValue, start = 0, width = 0, height = 0;
        for (int i = 0; i + 2 <= data.Length;)
        {
            uint w = data[i++], h = data[i++];
            if (w is 0 or > 1024 || h is 0 or > 1024 || w * h > data.Length - i) break;
            int diff = Math.Abs((int)w - size) + Math.Abs((int)h - size);
            if (diff < best) { best = diff; start = i; width = (int)w; height = (int)h; }
            i += (int)(w * h);
        }
        if (width == 0) return null;
        byte[] result = new byte[size * size * 4];
        for (int y = 0; y < size; y++)
        for (int x = 0; x < size; x++)
        {
            uint argb = data[start + y * height / size * width + x * width / size];
            uint alpha = argb >> 24;
            int offset = (y * size + x) * 4;
            for (int channel = 0; channel < 3; channel++)
                result[offset + channel] = (byte)((((argb >> (8 * channel)) & 255) * alpha + 127) / 255);
            result[offset + 3] = (byte)alpha;
        }
        return Convert.ToBase64String(result);
    }

    private uint CheckTarget(DesktopWindow window)
    {
        uint id = (uint)window.Handle;
        if (!Clients().Contains(id) || !window.SameWindow(Inspect(id, desktop.Screen())))
            throw new WindowFailure("window_gone");
        return id;
    }

    private uint Modal(uint id)
    {
        // 按从顶到底的堆叠顺序选择当前应用的模态框。只跟随同一工作区的已登记客户窗口。
        uint[] stack = Numbers(root, "_NET_CLIENT_LIST_STACKING", Window, ClientLimit, true);
        uint target = id;
        for (int layer = 0; layer < 6; layer++)
        {
            uint next = 0;
            for (int i = stack.Length - 1; i >= 0; i--)
            {
                uint candidate = stack[i];
                if (candidate == target || Number(candidate, "WM_TRANSIENT_FOR", Window) != target) continue;
                if (!OnWorkspace(candidate) || !Numbers(candidate, State).Contains(Key("_NET_WM_STATE_MODAL"))) continue;
                next = candidate;
                break;
            }
            if (next == 0) break;
            target = next;
        }
        return target;
    }

    public async Task<bool> ActivateAsync(DesktopWindow window, Func<bool> authorized, CancellationToken token)
    {
        var (maximized, _) = await ActivateWindowAsync(window, noMaximize: false, authorized, token).ConfigureAwait(false);
        return maximized;
    }

    public RemoteWindowBounds? Bounds(DesktopWindow window)
    {
        lock (windowGate)
        {
            try
            {
                Guard();
                return ReadBoundsLocked(window);
            }
            catch (Exception) { return null; }
        }
    }

    private RemoteWindowBounds? ReadBoundsLocked(DesktopWindow window)
    {
        DesktopScreen screen = desktop.Screen();
        if (screen.Width <= 0 || screen.Height <= 0) return null;
        uint id = (uint)window.Handle;
        if (!generations.TryGetValue(id, out uint gen) || gen != window.Thread) return null;

        uint[] states = Numbers(id, State);
        nint attr = xcb_get_window_attributes_reply(connection, xcb_get_window_attributes(connection, id), 0);
        if (attr == 0) return null;
        byte mapState;
        try { mapState = Marshal.ReadByte(attr, 26); }
        finally { free(attr); }
        bool minimized = mapState != 2 || states.Contains(Key("_NET_WM_STATE_HIDDEN"));
        if (minimized)
        {
            return new RemoteWindowBounds { Minimized = true, DesktopWidth = screen.Width, DesktopHeight = screen.Height };
        }

        if (!TryGetRootRectLocked(id, out int gx, out int gy, out int gw, out int gh)) return null;
        uint[] extents = Numbers(id, "_NET_FRAME_EXTENTS", Cardinal, 4);
        int left = extents.Length >= 4 ? (int)Math.Min(extents[0], 128) : 0;
        int right = extents.Length >= 4 ? (int)Math.Min(extents[1], 128) : 0;
        int top = extents.Length >= 4 ? (int)Math.Min(extents[2], 128) : 0;
        int bottom = extents.Length >= 4 ? (int)Math.Min(extents[3], 128) : 0;

        int mainL = Math.Clamp(gx - left - screen.Left, 0, screen.Width);
        int mainT = Math.Clamp(gy - top - screen.Top, 0, screen.Height);
        int mainR = Math.Clamp(gx + gw + right - screen.Left, 0, screen.Width);
        int mainB = Math.Clamp(gy + gh + bottom - screen.Top, 0, screen.Height);
        if (mainR <= mainL || mainB <= mainT) return null;

        int unionL = mainL, unionT = mainT, unionR = mainR, unionB = mainB;
        if (window.Process != 0)
        {
            nint tree = xcb_query_tree_reply(connection, xcb_query_tree(connection, root), 0);
            if (tree != 0)
            {
                try
                {
                    int len = xcb_query_tree_children_length(tree);
                    nint ptr = xcb_query_tree_children(tree);
                    for (int i = 0; i < len; i++)
                    {
                        uint child = (uint)Marshal.ReadInt32(ptr, i * 4);
                        if (child == id) continue;
                        nint cAttr = xcb_get_window_attributes_reply(connection, xcb_get_window_attributes(connection, child), 0);
                        if (cAttr == 0) continue;
                        byte cMap; bool cOr;
                        try { cMap = Marshal.ReadByte(cAttr, 26); cOr = Marshal.ReadByte(cAttr, 27) != 0; }
                        finally { free(cAttr); }
                        if (cMap != 2) continue;
                        uint transient = Number(child, "WM_TRANSIENT_FOR", Window) ?? 0;
                        uint cPid = Number(child, "_NET_WM_PID") ?? 0;
                        if (transient != id && !(cOr && cPid == window.Process)) continue;
                        if (!TryGetRootRectLocked(child, out int cx, out int cy, out int cw, out int ch)) continue;
                        int cl = Math.Clamp(cx - screen.Left, 0, screen.Width);
                        int ct = Math.Clamp(cy - screen.Top, 0, screen.Height);
                        int cr = Math.Clamp(cx + cw - screen.Left, 0, screen.Width);
                        int cb = Math.Clamp(cy + ch - screen.Top, 0, screen.Height);
                        if (cr <= cl || cb <= ct) continue;
                        unionL = Math.Min(unionL, cl); unionT = Math.Min(unionT, ct);
                        unionR = Math.Max(unionR, cr); unionB = Math.Max(unionB, cb);
                    }
                }
                finally { free(tree); }
            }
        }

        return new RemoteWindowBounds
        {
            X = unionL, Y = unionT, Width = unionR - unionL, Height = unionB - unionT,
            MainX = mainL, MainY = mainT, MainWidth = mainR - mainL, MainHeight = mainB - mainT,
            Minimized = false, DesktopWidth = screen.Width, DesktopHeight = screen.Height
        };
    }

    private bool TryGetRootRectLocked(uint id, out int x, out int y, out int w, out int h)
    {
        x = y = w = h = 0;
        uint geo = xcb_get_geometry(connection, id);
        uint pos = xcb_translate_coordinates(connection, id, root, 0, 0);
        nint size = xcb_get_geometry_reply(connection, geo, 0);
        nint point = xcb_translate_coordinates_reply(connection, pos, 0);
        try
        {
            if (size == 0 || point == 0 || Marshal.ReadByte(point, 1) == 0) return false;
            w = (ushort)Marshal.ReadInt16(size, 16);
            h = (ushort)Marshal.ReadInt16(size, 18);
            x = Marshal.ReadInt16(point, 12);
            y = Marshal.ReadInt16(point, 14);
            return w > 0 && h > 0;
        }
        finally { free(point); free(size); }
    }

    public async Task<(bool Maximized, RemoteWindowBounds? Bounds)> ActivateWindowAsync(
        DesktopWindow window, bool noMaximize, Func<bool> authorized, CancellationToken token)
    {
        bool maximize;
        lock (windowGate)
        {
            Guard(true);
            uint id = CheckTarget(window);
            uint target = Modal(id);
            uint[] allowed = Numbers(id, "_NET_WM_ALLOWED_ACTIONS");
            maximize = !noMaximize && target == id && (allowed.Length == 0 ||
                (allowed.Contains(Key("_NET_WM_ACTION_MAXIMIZE_HORZ")) && allowed.Contains(Key("_NET_WM_ACTION_MAXIMIZE_VERT"))));
            token.ThrowIfCancellationRequested();
            if (!authorized()) throw new WindowFailure("access_denied");
            Message(target, Active, 2, 0, Number(root, Active, Window) ?? 0);
            if (maximize) Message(id, State, 1, Key(Horizontal), Key(Vertical), 2);
            else if (noMaximize) Message(id, State, 0, Key(Horizontal), Key(Vertical), 2);
        }

        // 合成器可能延迟数个刷新周期才更新活动属性。只等待结果，不重发抢占前台的消息。
        long start = Environment.TickCount64;
        bool visible = false;
        do
        {
            await Task.Delay(30, token).ConfigureAwait(false);
            lock (windowGate)
            {
                Guard();
                uint id = (uint)window.Handle;
                if (!authorized()) throw new WindowFailure("access_denied");
                if (!generations.TryGetValue(id, out uint generation) || generation != window.Thread)
                    throw new WindowFailure("window_gone");
                DesktopWindow? actual = Clients().Contains(id) ? Inspect(id, desktop.Screen()) : null;
                visible = actual != null;
                if (actual == null) continue;
                if (!window.SameWindow(actual)) throw new WindowFailure("window_gone");
                uint current = Number(root, Active, Window) ?? 0;
                if (current != Modal(id)) continue;
                uint[] states = Numbers(id, State);
                if (states.Contains(Key("_NET_WM_STATE_HIDDEN"))) continue;
                bool expanded = current == id && states.Contains(Key(Horizontal)) && states.Contains(Key(Vertical));
                if (current == id && maximize && !expanded && Environment.TickCount64 - start < 550) continue;
                if (!authorized()) throw new WindowFailure("access_denied");
                return (expanded, ReadBoundsLocked(window));
            }
        } while (Environment.TickCount64 - start < 1500);
        throw new WindowFailure(visible ? "window_focus" : "window_gone");
    }

    public async Task<RemoteWindowBounds> ResizeAsync(
        DesktopWindow window, int width, int height, Func<bool> authorized, CancellationToken token)
    {
        lock (windowGate)
        {
            Guard(true);
            uint id = CheckTarget(window);
            if (!authorized()) throw new WindowFailure("access_denied");
            Message(id, State, 0, Key(Horizontal), Key(Vertical), 2);
            uint[] extents = Numbers(id, "_NET_FRAME_EXTENTS", Cardinal, 4);
            int frameW = extents.Length >= 4 ? (int)(extents[0] + extents[1]) : 0;
            int frameH = extents.Length >= 4 ? (int)(extents[2] + extents[3]) : 0;
            uint clientW = (uint)Math.Max(64, width - frameW);
            uint clientH = (uint)Math.Max(64, height - frameH);
            xcb_configure_window(connection, id, (ushort)(ConfigWidth | ConfigHeight), [clientW, clientH]);
            xcb_flush(connection);
        }
        await Task.Delay(50, token).ConfigureAwait(false);
        lock (windowGate)
        {
            Guard();
            if (!authorized()) throw new WindowFailure("access_denied");
            return ReadBoundsLocked(window) ?? throw new WindowFailure("window_gone");
        }
    }

    public IDisposable WatchFocusedWindow(DesktopWindow window, Action onMoveStart,
        Action<RemoteWindowBounds, string>? onUpdated, Action<int>? onCursorChanged)
    {
        CancellationTokenSource stop = new();
        _ = Task.Run(async () =>
        {
            RemoteWindowBounds? lastBounds = null;
            string lastTitle = window.Title;
            bool dragging = false;
            try
            {
                while (!stop.Token.IsCancellationRequested)
                {
                    await Task.Delay(60, stop.Token).ConfigureAwait(false);
                    RemoteWindowBounds? current;
                    string title;
                    bool leftDown = false;
                    lock (windowGate)
                    {
                        try
                        {
                            Guard();
                            current = ReadBoundsLocked(window);
                            uint id = (uint)window.Handle;
                            title = current == null ? lastTitle : Text(id, "_NET_WM_NAME", true);
                            if (string.IsNullOrWhiteSpace(title) && current != null) title = Text(id, "WM_NAME");
                            nint ptr = xcb_query_pointer_reply(connection, xcb_query_pointer(connection, root), 0);
                            if (ptr != 0)
                            {
                                try { leftDown = ((ushort)Marshal.ReadInt16(ptr, 24) & Button1Mask) != 0; }
                                finally { free(ptr); }
                            }
                        }
                        catch (Exception) { return; }
                    }
                    if (current == null)
                    {
                        DesktopScreen scr = desktop.Screen();
                        onUpdated?.Invoke(new RemoteWindowBounds { Minimized = true, DesktopWidth = scr.Width, DesktopHeight = scr.Height }, lastTitle);
                        return;
                    }
                    bool movedOrigin = lastBounds != null && !current.Minimized && !lastBounds.Minimized &&
                        (current.MainX != lastBounds.MainX || current.MainY != lastBounds.MainY) &&
                        current.MainWidth == lastBounds.MainWidth && current.MainHeight == lastBounds.MainHeight;
                    if (leftDown && movedOrigin && !dragging) { dragging = true; onMoveStart(); }
                    else if (!leftDown) dragging = false;

                    bool changed = title != lastTitle || lastBounds == null ||
                        current.X != lastBounds.X || current.Y != lastBounds.Y ||
                        current.Width != lastBounds.Width || current.Height != lastBounds.Height ||
                        current.MainX != lastBounds.MainX || current.MainY != lastBounds.MainY ||
                        current.MainWidth != lastBounds.MainWidth || current.MainHeight != lastBounds.MainHeight ||
                        current.Minimized != lastBounds.Minimized;
                    if (changed)
                    {
                        lastBounds = current;
                        lastTitle = title;
                        onUpdated?.Invoke(current, title);
                    }
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception) { }
        });
        return new StopSubscription(stop);
    }

    private sealed class StopSubscription(CancellationTokenSource stop) : IDisposable
    {
        public void Dispose() { stop.Cancel(); stop.Dispose(); }
    }
}
