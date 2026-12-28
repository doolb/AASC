using System.Runtime.InteropServices;

namespace Aasc.WindowsUnifiedHost;

/// <summary>
/// 在采集线程长期持有内存 DC 和一块顶向下 DIB。对显示设备做缩放的 StretchBlt
/// 在部分驱动上要数百毫秒，因此先按屏幕原尺寸一次复制，再在内存里缩放。
/// </summary>
internal sealed class GdiDesktopBuffer : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfo
    {
        public uint Size;
        public int Width, Height;
        public ushort Planes, Depth;
        public uint Compression, ImageSize;
        public int PelsX, PelsY;
        public uint UsedColors, ImportantColors, Color;
    }

    [DllImport("user32.dll")] private static extern nint GetDC(nint window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint window, nint dc);
    [DllImport("gdi32.dll")] private static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(nint dc);
    [DllImport("gdi32.dll")] private static extern nint SelectObject(nint dc, nint value);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(nint value);
    [DllImport("gdi32.dll")] private static extern bool GdiFlush();
    [DllImport("gdi32.dll")] private static extern nint CreateDIBSection(nint dc, ref BitmapInfo info,
        uint usage, out nint pixels, nint section, uint offset);
    [DllImport("gdi32.dll")] private static extern bool BitBlt(nint dc, int x, int y, int width, int height,
        nint source, int left, int top, uint operation);

    private readonly DisplayDescriptor display;
    private readonly nint pixels;
    private readonly int[] xMap, yMap;
    private readonly int[]? desktop, scaled;
    private nint memory, dib, previous;

    public GdiDesktopBuffer(DisplayDescriptor display, int width, int height)
    {
        this.display = display;
        if (display.Width <= 0 || display.Height <= 0 || (long)display.Width * display.Height > 33554432)
            throw new ArgumentException("invalid_desktop_size");
        xMap = new int[width];
        yMap = new int[height];
        if (display.Width != width || display.Height != height)
        {
            desktop = new int[checked(display.Width * display.Height)];
            // 数组仅分配一次。上传纹理为同步调用，调用方在使用完成前不允许销毁本缓冲。
            scaled = GC.AllocateArray<int>(checked(width * height), pinned: true);
            for (int x = 0; x < width; x++) xMap[x] = (int)((2L * x + 1) * display.Width / (2 * width));
            for (int y = 0; y < height; y++) yMap[y] = (int)((2L * y + 1) * display.Height / (2 * height)) * display.Width;
        }
        BitmapInfo info = new() { Size = 40, Width = display.Width, Height = -display.Height, Planes = 1, Depth = 32 };
        try
        {
            memory = CreateCompatibleDC(0);
            if (memory == 0) throw new IOException("capture_dc_unavailable");
            dib = CreateDIBSection(memory, ref info, 0, out pixels, 0, 0);
            if (dib == 0 || pixels == 0) throw new IOException("capture_dib_unavailable");
            previous = SelectObject(memory, dib);
            if (previous == 0 || previous == -1) throw new IOException("capture_select_failed");
        }
        catch { Dispose(); throw; }
    }

    public nint Read()
    {
        ObjectDisposedException.ThrowIf(memory == 0, this);
        nint source = GetDC(0);
        if (source == 0) throw new IOException("desktop_unavailable");
        try
        {
            // SRCCOPY | CAPTUREBLT 包含分层窗口。DIBSection 与 CPU 访问前显式刷新 GDI 批处理。
            if (!BitBlt(memory, 0, 0, display.Width, display.Height, source, display.Left, display.Top, 0x40CC0020) ||
                !GdiFlush()) throw new IOException("desktop_read_failed");
        }
        finally { ReleaseDC(0, source); }
        if (scaled == null || desktop == null) return pixels;
        Marshal.Copy(pixels, desktop, 0, desktop.Length);
        int index = 0;
        foreach (int row in yMap)
            foreach (int column in xMap) scaled[index++] = desktop[row + column];
        return Marshal.UnsafeAddrOfPinnedArrayElement(scaled, 0);
    }

    public void Dispose()
    {
        if (previous != 0 && previous != -1) SelectObject(memory, previous);
        if (dib != 0) DeleteObject(dib);
        if (memory != 0) DeleteDC(memory);
        previous = dib = memory = 0;
    }
}
