using System.Runtime.InteropServices;
using VirtualDesktopClient;

internal static class SmallWindowChecks
{
    private static void Require(bool valid, string reason)
    {
        if (!valid) throw new InvalidOperationException(reason);
    }

    internal static void Run()
    {
        Require(Marshal.SizeOf<SmallWindowRect>() == 16, "Win32 RECT 必须是四个有符号 32 位坐标");
        // 让窗口完整位于主屏左上方。父窗口和视频子窗口使用相同的屏幕坐标。
        SmallWindowRect bounds = new(-1700, -1050, -790, -510);
        foreach (double dpi in new[] { 1, 1.25, 1.5, 2, 2.5 })
        {
            HitZones(bounds, dpi);
            foreach (double ratio in new[] { 16d / 9, 4d / 3, 21d / 9, 32d / 9, 1, 9d / 16 })
            {
                SmallWindowGeometry geometry = new(ratio);
                (double width, double height) = geometry.Fit(496, 500);
                Require(Math.Abs(width / height - ratio) < 1e-8, "初始画幅错误");
                Require(width <= 496 && height <= 500, "小窗初始尺寸越界");
                (double minWidth, double minHeight) = geometry.Fit(0, 0);
                Require(minWidth >= 220 && minHeight >= 128, "未保留最小尺寸");
                Require(geometry.Resize(bounds, 0, dpi, 0, 0) == bounds, "无关消息改动了窗口");
                for (int edge = 1; edge <= 8; edge++)
                {
                    CheckDrag(geometry, bounds, edge, dpi, 0, 0);
                    CheckDrag(geometry, bounds, edge, dpi, 16, 8);
                }
            }
        }
        Console.WriteLine("WPF 小窗命中、负屏幕坐标、5 种 DPI、6 种画幅、八方向等比缩放和连续拖动通过");
    }

    private static void HitZones(SmallWindowRect bounds, double dpi)
    {
        int Hit(int x, int y) => SmallWindowGeometry.HitTest(bounds, bounds.Left + x, bounds.Top + y, dpi);
        int w = bounds.Width, h = bounds.Height, grip = (int)Math.Ceiling(6 * dpi);
        Require(Hit(w / 2, h / 2) == 1 && Hit(w / 2, grip) == 1 && Hit(grip, grip) == 1, "视频区被拖动区截获");
        Require(Hit(w / 2, grip - 1) == 2 && Hit(w / 2 + (int)Math.Ceiling(42 * dpi), 0) == 12, "上沿把手宽度错误");
        Require(Hit(grip - 1, 0) == 13 && Hit(w - grip, 0) == 14, "上方两个角命中错误");
        Require(Hit(0, h - grip) == 16 && Hit(w - 1, h - grip) == 17, "下方两个角命中错误");
        Require(Hit(0, h / 2) == 10 && Hit(w - 1, h / 2) == 11 && Hit(w / 2, h - 1) == 15, "边缘命中错误");
        Require(Hit(-1, 0) == 0 && Hit(w, 0) == 0 && Hit(0, h) == 0, "窗口外不应命中");
    }

    private static void CheckDrag(SmallWindowGeometry geometry, SmallWindowRect start, int edge, double dpi,
        int trimX, int trimY)
    {
        // 上一次的矩形用于模拟系统连续发来的尺寸建议，每次只在拖动方向做增量修改。
        SmallWindowRect last = start;
        for (int i = 0; i <= 160; i++)
        {
            int delta = i == 0 ? -1200 : 7;
            SmallWindowRect proposed = new(
                last.Left - (edge is 1 or 4 or 7 ? delta : 0),
                last.Top - (edge is 3 or 4 or 5 ? delta : 0),
                last.Right + (edge is 2 or 5 or 8 ? delta : 0),
                last.Bottom + (edge is 6 or 7 or 8 ? delta : 0));
            SmallWindowRect result = geometry.Resize(proposed, edge, dpi, trimX, trimY, start);
            int width = result.Width - trimX, height = result.Height - trimY;
            Require(width >= 220 * dpi && height >= 128 * dpi, "客户区小于缩放后的下限");
            Require(Math.Abs(width - height * geometry.Aspect) <= (1 + geometry.Aspect) / 2 + 1e-8, "画幅误差超过像素取整范围");
            Require(edge switch
            {
                1 or 4 or 7 => result.Right == start.Right,
                2 or 5 or 8 => result.Left == start.Left,
                _ => Math.Abs(result.Right + result.Left - start.Left - start.Right) <= 1
            }, "横向锚点漂移");
            Require(edge switch
            {
                3 or 4 or 5 => result.Bottom == start.Bottom,
                6 or 7 or 8 => result.Top == start.Top,
                _ => Math.Abs(result.Bottom + result.Top - start.Top - start.Bottom) <= 1
            }, "纵向锚点漂移");
            if (i > 0) Require(result.Width > last.Width && result.Height > last.Height, "放大时大小没有跟随鼠标");
            last = result;
        }
    }
}
