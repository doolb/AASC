using System.Runtime.InteropServices;

namespace VirtualDesktopClient;

// 与 Win32 RECT 使用相同的有符号物理像素坐标。副屏位于主屏左侧或上方时坐标可以为负数。
[StructLayout(LayoutKind.Sequential)]
internal readonly record struct SmallWindowRect(int Left, int Top, int Right, int Bottom)
{
    internal int Width => Right - Left;
    internal int Height => Bottom - Top;
}

/// <summary>小窗的命中和尺寸约束。视频子窗口与顶层窗口共用边界，避免出现既不能操作又不能缩放的区域。</summary>
internal readonly record struct SmallWindowGeometry(double Aspect)
{
    internal const int Client = 1, Caption = 2; // HTCLIENT、HTCAPTION
    internal const int Grip = 6;
    private const int MoveWidth = 84, MinWidth = 220, MinHeight = 128;
    internal double MinimumWidth => Math.Max(MinWidth, MinHeight * Aspect);
    internal double MinimumHeight => Math.Max(MinHeight, MinWidth / Aspect);

    internal (double Width, double Height) Fit(double availableWidth, double availableHeight)
    {
        double width = Math.Max(MinimumWidth, Math.Min(availableWidth, availableHeight * Aspect));
        return (width, width / Aspect);
    }

    // WM_NCHITTEST 的四边和四角依次使用 HTLEFT 到 HTBOTTOMRIGHT。上沿仅在 allowTopCaption 为真时留出拖动段。
    internal static int HitTest(SmallWindowRect bounds, int screenX, int screenY, double dpi, bool allowTopCaption = true)
    {
        int x = screenX - bounds.Left, y = screenY - bounds.Top;
        if (x < 0 || x >= bounds.Width || y < 0 || y >= bounds.Height) return 0;
        int border = (int)Math.Ceiling(Grip * dpi);
        int side = x < border ? -1 : x >= bounds.Width - border ? 1 : 0;
        if (y < border)
        {
            if (allowTopCaption)
            {
                int span = (int)Math.Ceiling(MoveWidth * dpi);
                if (side == 0 && x >= (bounds.Width - span) / 2 && x < (bounds.Width + span) / 2) return Caption;
            }
            return side switch { -1 => 13, 1 => 14, _ => 12 };
        }
        if (y >= bounds.Height - border)
            return side switch { -1 => 16, 1 => 17, _ => 15 };
        return side switch { -1 => 10, 1 => 11, _ => Client };
    }

    // WM_SIZING 使用 WMSZ_* 方向。四边保留对边和另一轴中心，四角保留对角。
    // 在窗口客户区计算比例，最后才加回系统可能保留的非客户区。全程只做一次像素取整。
    internal SmallWindowRect Resize(SmallWindowRect proposed, int edge, double dpi, int trimX, int trimY,
        SmallWindowRect? start = null)
    {
        if (edge is < 1 or > 8) return proposed;
        // 连续拖边时，不能用上一次舍入后的半像素偏差反复移动中心。
        SmallWindowRect anchor = start ?? proposed;
        double width = Math.Max(1, proposed.Width - trimX);
        double height = Math.Max(1, proposed.Height - trimY);
        double targetWidth = edge switch
        {
            1 or 2 => width,
            3 or 6 => height * Aspect,
            // 将鼠标建议的尺寸投影到 (宽高比, 1) 方向，横拖、竖拖及斜拖都能平滑改变大小。
            _ => (width * Aspect + height) * Aspect / (Aspect * Aspect + 1)
        };
        targetWidth = Math.Max(targetWidth, Math.Max(Math.Ceiling(MinWidth * dpi), Math.Ceiling(MinHeight * dpi) * Aspect));
        int w = (int)Math.Round(targetWidth) + trimX;
        int h = (int)Math.Round(targetWidth / Aspect) + trimY;
        int left = edge switch
        {
            1 or 4 or 7 => anchor.Right - w,
            2 or 5 or 8 => anchor.Left,
            _ => anchor.Left + (anchor.Width - w) / 2
        };
        int top = edge switch
        {
            3 or 4 or 5 => anchor.Bottom - h,
            6 or 7 or 8 => anchor.Top,
            _ => anchor.Top + (anchor.Height - h) / 2
        };
        return new(left, top, left + w, top + h);
    }
}
