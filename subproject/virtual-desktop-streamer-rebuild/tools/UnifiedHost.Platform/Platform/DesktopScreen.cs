using System.Runtime.InteropServices;

namespace VirtualDesktop.Server.Platform;

/// <summary>同一快照驱动画面裁剪和鼠标映射。序号 0 是主屏，其他屏按位置排序。</summary>
internal sealed record DesktopScreen(int Left, int Top, int Width, int Height, bool Primary)
{
    internal (int X, int Y) Point(float x, float y) =>
        (Left + (int)Math.Round((Width - 1) * x), Top + (int)Math.Round((Height - 1) * y));

    // SendInput 的绝对坐标覆盖完整虚拟桌面。使用像素中心可消除大屏相邻像素因截断产生的一格偏移。
    internal static int VirtualAxis(int pixel, int origin, int size)
    {
        long offset = (long)pixel - origin;
        if (size <= 1 || offset <= 0) return 0;
        if (offset >= size - 1) return 65535;
        return (int)((2 * offset + 1) * 32768 / size);
    }

    internal static DesktopScreen[] List()
    {
        try
        {
            IEnumerable<DesktopScreen> screens = OperatingSystem.IsWindows() ? WindowsScreens() : X11Connection.Screens();
            return screens.Where(s => s.Width is >= 16 and <= 16384 && s.Height is >= 16 and <= 16384)
                .OrderByDescending(s => s.Primary).ThenBy(s => s.Left).ThenBy(s => s.Top).Take(64).ToArray();
        }
        catch (Exception e) when (e is IOException or DllNotFoundException or EntryPointNotFoundException or InvalidOperationException)
        { return []; }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { internal int Left, Top, Right, Bottom; }
    private delegate bool MonitorCallback(nint monitor, nint dc, ref Rect bounds, nint data);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(nint dc, nint clip, MonitorCallback callback, nint data);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", SetLastError = true)] private static extern bool SetProcessDpiAwarenessContext(nint context);
    internal static void Initialize()
    {
        if (!OperatingSystem.IsWindows()) return;
        // 发布的 EXE 使用清单。通过 dotnet vd-server.dll 运行时，主程序未必已声明 DPI 模式。
        // ERROR_ACCESS_DENIED 表示进程已有 DPI 设置，不能重复覆盖。
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 15063) &&
            (SetProcessDpiAwarenessContext(-4) || Marshal.GetLastPInvokeError() == 5)) return;
        SetProcessDPIAware();
    }

    private static DesktopScreen[] WindowsScreens()
    {
        if (!Environment.UserInteractive) return [];
        List<DesktopScreen> result = [];
        bool Add(nint monitor, nint dc, ref Rect r, nint data)
        {
            result.Add(new(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, r.Left == 0 && r.Top == 0));
            return true;
        }
        return EnumDisplayMonitors(0, 0, Add, 0) ? result.ToArray() : [];
    }
}
