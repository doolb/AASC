using System;

namespace VirtualDesktopClient.Shared
{
    /// <summary>
    /// 单窗口独立显示（RemoteApp 模式）在采集桌面物理像素坐标系下的裁剪矩形。
    /// 供宿主裁剪编码与客户端独立窗口渲染、坐标换算共用。兼容 net471、net10 与 Android。
    /// </summary>
    internal readonly struct OfficeCropRect : IEquatable<OfficeCropRect>
    {
        internal readonly int X, Y, Width, Height;
        internal int Right => X + Width;
        internal int Bottom => Y + Height;
        internal bool Empty => Width <= 0 || Height <= 0;

        internal OfficeCropRect(int x, int y, int width, int height)
        {
            X = x;
            Y = y;
            Width = width;
            Height = height;
        }

        internal static OfficeCropRect? Clamp(int x, int y, int width, int height, int desktopWidth, int desktopHeight)
        {
            if (desktopWidth <= 0 || desktopHeight <= 0 || width <= 0 || height <= 0) return null;
            int left = Math.Max(0, Math.Min(desktopWidth, x));
            int top = Math.Max(0, Math.Min(desktopHeight, y));
            int right = Math.Max(left, Math.Min(desktopWidth, x + width));
            int bottom = Math.Max(top, Math.Min(desktopHeight, y + height));
            if (right <= left || bottom <= top) return null;
            return new OfficeCropRect(left, top, right - left, bottom - top);
        }

        internal OfficeCropRect Expand(int margin, int desktopWidth, int desktopHeight)
        {
            int m = Math.Max(0, margin);
            return Clamp(X - m, Y - m, Width + m * 2, Height + m * 2, desktopWidth, desktopHeight) ?? this;
        }

        internal bool Intersects(OfficeWire.Area area) =>
            !Empty && X < area.X + area.Width && Right > area.X && Y < area.Y + area.Height && Bottom > area.Y;

        public bool Equals(OfficeCropRect other) =>
            X == other.X && Y == other.Y && Width == other.Width && Height == other.Height;

        public override bool Equals(object? obj) => obj is OfficeCropRect other && Equals(other);
        public override int GetHashCode() => ((X * 397 ^ Y) * 397 ^ Width) * 397 ^ Height;
        public static bool operator ==(OfficeCropRect a, OfficeCropRect b) => a.Equals(b);
        public static bool operator !=(OfficeCropRect a, OfficeCropRect b) => !a.Equals(b);
    }

    /// <summary>
    /// 单窗口独立显示模式的纯坐标换算与安全限幅工具。
    /// </summary>
    internal static class SingleWindowGeometry
    {
        internal const int MinWindowWidth = 160;
        internal const int MinWindowHeight = 120;
        internal const int TitleBarTopInset = 6;
        internal const int TitleBarBottom = 38;
        internal const int TitleBarLeftInset = 6;
        internal const int TitleBarButtonsRightWidth = 144;
        internal const int TitleBarDragThreshold = 6;

        /// <summary>将远端窗口目标尺寸限幅在合理区间与宿主屏幕边界内。</summary>
        internal static void ClampResize(int width, int height, int desktopWidth, int desktopHeight,
                                         out int clampedWidth, out int clampedHeight)
        {
            int maxW = Math.Max(MinWindowWidth, desktopWidth);
            int maxH = Math.Max(MinWindowHeight, desktopHeight);
            clampedWidth = Math.Max(MinWindowWidth, Math.Min(maxW, width));
            clampedHeight = Math.Max(MinWindowHeight, Math.Min(maxH, height));
        }

        /// <summary>
        /// 将宿主桌面物理像素坐标系下的裁剪矩形按比例换算到视频编码帧坐标系（兼容原协议缩放编码）。
        /// </summary>
        internal static OfficeCropRect? ScaleCropToFrame(OfficeCropRect desktopCrop, int desktopWidth, int desktopHeight,
                                                         int frameWidth, int frameHeight)
        {
            if (desktopCrop.Empty || frameWidth <= 0 || frameHeight <= 0) return null;
            if (desktopWidth <= 0 || desktopHeight <= 0 || (desktopWidth == frameWidth && desktopHeight == frameHeight))
                return OfficeCropRect.Clamp(desktopCrop.X, desktopCrop.Y, desktopCrop.Width, desktopCrop.Height, frameWidth, frameHeight);
            int left = (int)Math.Floor(desktopCrop.X * (double)frameWidth / desktopWidth);
            int top = (int)Math.Floor(desktopCrop.Y * (double)frameHeight / desktopHeight);
            int right = (int)Math.Ceiling(desktopCrop.Right * (double)frameWidth / desktopWidth);
            int bottom = (int)Math.Ceiling(desktopCrop.Bottom * (double)frameHeight / desktopHeight);
            return OfficeCropRect.Clamp(left, top, Math.Max(1, right - left), Math.Max(1, bottom - top), frameWidth, frameHeight);
        }

        /// <summary>
        /// 按远程窗口物理像素尺寸与本机显示器 DPI 换算本机小窗 DIP 宽高，并限制在本机工作区内。
        /// pixelExact 为 true 时按 1:1 本机物理像素显示（高 DPI 下最锐利）；为 false 时按逻辑像素等比放大便于阅读。
        /// </summary>
        internal static void FitLocalWindowSize(int remotePhysW, int remotePhysH, double dpiX, double dpiY,
                                                double workAreaWidth, double workAreaHeight,
                                                out double dipWidth, out double dipHeight, bool pixelExact = true)
        {
            double sx = pixelExact && dpiX > 0 ? dpiX : 1d;
            double sy = pixelExact && dpiY > 0 ? dpiY : 1d;
            double minW = MinWindowWidth / Math.Max(1d, dpiX);
            double minH = MinWindowHeight / Math.Max(1d, dpiY);
            double targetW = Math.Max(minW, remotePhysW / sx);
            double targetH = Math.Max(minH, remotePhysH / sy);
            if (workAreaWidth > 0) targetW = Math.Min(targetW, Math.Max(minW, workAreaWidth));
            if (workAreaHeight > 0) targetH = Math.Min(targetH, Math.Max(minH, workAreaHeight));
            dipWidth = Math.Round(targetW);
            dipHeight = Math.Round(targetH);
        }

        /// <summary>
        /// 当远端主窗口原地未动、仅因右键菜单或下拉框向边缘外扩/收起时，同步反向补偿本机窗口 Left/Top，
        /// 使主应用画面在屏幕上像素纹丝不动。
        /// </summary>
        internal static void AnchorExpandedWindow(double currentLeft, double currentTop,
                                                  OfficeCropRect prevUnion, OfficeCropRect prevMain,
                                                  OfficeCropRect nextUnion, OfficeCropRect nextMain,
                                                  double dpiX, double dpiY, bool pixelExact,
                                                  double workLeft, double workTop, double workRight, double workBottom,
                                                  double nextDipW, double nextDipH,
                                                  out double newLeft, out double newTop)
        {
            newLeft = currentLeft;
            newTop = currentTop;
            bool mainStationary =
                !prevMain.Empty && !nextMain.Empty &&
                Math.Abs(nextMain.X - prevMain.X) <= 2 &&
                Math.Abs(nextMain.Y - prevMain.Y) <= 2 &&
                Math.Abs(nextMain.Width - prevMain.Width) <= 2 &&
                Math.Abs(nextMain.Height - prevMain.Height) <= 2;
            if (mainStationary)
            {
                double sx = pixelExact && dpiX > 0 ? dpiX : 1d;
                double sy = pixelExact && dpiY > 0 ? dpiY : 1d;
                newLeft += (nextUnion.X - prevUnion.X) / sx;
                newTop += (nextUnion.Y - prevUnion.Y) / sy;
            }
            if (workRight > workLeft && newLeft + nextDipW > workRight) newLeft = Math.Max(workLeft, workRight - nextDipW);
            if (workBottom > workTop && newTop + nextDipH > workBottom) newTop = Math.Max(workTop, workBottom - nextDipH);
            if (workRight > workLeft && newLeft < workLeft) newLeft = workLeft;
            if (workBottom > workTop && newTop < workTop) newTop = workTop;
        }

        /// <summary>
        /// 判断客户区像素点是否落在远程窗口顶部标题栏可拖动带内（避开边缘缩放区与右上角控制按钮区）。
        /// </summary>
        internal static bool IsRemoteTitleBarDragZone(int px, int py, int clientWidth, int clientHeight, OfficeCropRect crop)
        {
            if (crop.Empty || clientWidth <= 0 || clientHeight <= 0) return false;
            FitViewport(clientWidth, clientHeight, crop.Width, crop.Height, out int left, out int top, out int w, out int h);
            if (w <= 0 || h <= 0 || px < left || py < top || px >= left + w || py >= top + h) return false;

            double rx = w <= 1 ? 0d : (px - left) * (double)(crop.Width - 1) / (w - 1);
            double ry = h <= 1 ? 0d : (py - top) * (double)(crop.Height - 1) / (h - 1);
            double buttonMargin = Math.Min(TitleBarButtonsRightWidth, Math.Max(96d, crop.Width * 0.45));
            double rightLimit = crop.Width - buttonMargin;
            return ry >= TitleBarTopInset && ry <= TitleBarBottom && rx >= TitleBarLeftInset && rx < rightLimit;
        }

        /// <summary>判断鼠标相对按下起点是否达到标题栏拖拽启动阈值。</summary>
        internal static bool ExceedsDragThreshold(int startX, int startY, int currentX, int currentY) =>
            Math.Abs(currentX - startX) >= TitleBarDragThreshold || Math.Abs(currentY - startY) >= TitleBarDragThreshold;

        /// <summary>计算将源裁剪矩形等比放入客户区后的绘制目标矩形。</summary>
        internal static void FitViewport(int clientWidth, int clientHeight, int sourceWidth, int sourceHeight,
                                         out int left, out int top, out int width, out int height)
        {
            if (clientWidth <= 0 || clientHeight <= 0 || sourceWidth <= 0 || sourceHeight <= 0)
            {
                left = top = width = height = 0;
                return;
            }
            if ((long)clientWidth * sourceHeight >= (long)clientHeight * sourceWidth)
            {
                height = clientHeight;
                width = Math.Max(1, (int)((long)clientHeight * sourceWidth / sourceHeight));
            }
            else
            {
                width = clientWidth;
                height = Math.Max(1, (int)((long)clientWidth * sourceHeight / sourceWidth));
            }
            left = (clientWidth - width) / 2;
            top = (clientHeight - height) / 2;
        }

        /// <summary>
        /// 将本地单窗口客户区像素坐标 (px, py) 精确换算为远端桌面归一化坐标 [0, 1]。
        /// </summary>
        internal static bool MapClientToDesktop(int px, int py, int clientWidth, int clientHeight,
                                                OfficeCropRect crop, int desktopWidth, int desktopHeight,
                                                bool clamp, out float normX, out float normY)
        {
            normX = normY = 0;
            if (crop.Empty || desktopWidth <= 0 || desktopHeight <= 0) return false;
            FitViewport(clientWidth, clientHeight, crop.Width, crop.Height, out int left, out int top, out int w, out int h);
            if (w <= 0 || h <= 0) return false;
            if (!clamp && (px < left || py < top || px >= left + w || py >= top + h)) return false;

            float lx = w <= 1 ? 0f : (px - left) / (float)(w - 1);
            float ly = h <= 1 ? 0f : (py - top) / (float)(h - 1);
            if (lx < 0f) lx = 0f; else if (lx > 1f) lx = 1f;
            if (ly < 0f) ly = 0f; else if (ly > 1f) ly = 1f;

            float desktopPx = crop.X + lx * Math.Max(0, crop.Width - 1);
            float desktopPy = crop.Y + ly * Math.Max(0, crop.Height - 1);
            normX = desktopWidth <= 1 ? 0f : desktopPx / (desktopWidth - 1);
            normY = desktopHeight <= 1 ? 0f : desktopPy / (desktopHeight - 1);
            if (normX < 0f) normX = 0f; else if (normX > 1f) normX = 1f;
            if (normY < 0f) normY = 0f; else if (normY > 1f) normY = 1f;
            return true;
        }
    }
}
