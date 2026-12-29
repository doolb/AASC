using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;

namespace Aasc.LinuxUnifiedHost;

/// <summary>窗口管理器负责激活与最大化。即使多个控制者同时查询，XCB 事件队列也只由一个调用者消费。</summary>
internal sealed partial class XcbDesktop : IAppWindows
{
    private readonly object windowGate = new();
    private const int ClientLimit = 512;
    private const string Active = "_NET_ACTIVE_WINDOW";
    private const string State = "_NET_WM_STATE";
    private const string Horizontal = "_NET_WM_STATE_MAXIMIZED_HORZ";
    private const string Vertical = "_NET_WM_STATE_MAXIMIZED_VERT";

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

    private DesktopWindow? Inspect(uint id, DesktopScreen screen)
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
        return generation == 0 ? null : new DesktopWindow((nint)id, pid, generation, name, title);
    }

    public IReadOnlyList<DesktopWindow> List()
    {
        lock (windowGate)
        {
            Guard();
            DesktopScreen screen = desktop.Screen();
            List<DesktopWindow> result = [];
            foreach (uint id in Clients())
            {
                if (Inspect(id, screen) is { } item) result.Add(item);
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
        bool maximize;
        lock (windowGate)
        {
            Guard(true);
            uint id = CheckTarget(window);
            uint target = Modal(id);
            uint[] allowed = Numbers(id, "_NET_WM_ALLOWED_ACTIONS");
            maximize = target == id && (allowed.Length == 0 ||
                (allowed.Contains(Key("_NET_WM_ACTION_MAXIMIZE_HORZ")) && allowed.Contains(Key("_NET_WM_ACTION_MAXIMIZE_VERT"))));
            token.ThrowIfCancellationRequested();
            if (!authorized()) throw new WindowFailure("access_denied");
            Message(target, Active, 2, 0, Number(root, Active, Window) ?? 0);
            if (maximize) Message(id, State, 1, Key(Horizontal), Key(Vertical), 2);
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
                // Openbox 还原时会临时将窗口放到采集区外。可见性短暂变化只影响回读，
                // 不重复激活。销毁通知、标识被复用或授权撤销则立即终止。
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
                return expanded;
            }
        } while (Environment.TickCount64 - start < 1500);
        throw new WindowFailure(visible ? "window_focus" : "window_gone");
    }
}
