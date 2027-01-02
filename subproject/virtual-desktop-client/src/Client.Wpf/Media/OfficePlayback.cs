using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Channels;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Media;

internal sealed partial class NativePlayback
{
    private readonly OfficeCanvas? canvas;
    private readonly Channel<byte[]>? parts;
    private readonly object cropGate = new();
    private OfficeCropRect? officeCrop;
    private int cropDesktopWidth, cropDesktopHeight;
    private int repaint;
    private long packets, officeBytes;
    internal string? OfficeTier { get; }
    internal string? OfficeSampling => canvas?.Sampling;
    internal bool IsOffice => canvas != null;
    internal long OfficeBytes => Interlocked.Read(ref officeBytes);
    internal object? OfficeReport => canvas == null ? null : new {
        tier = OfficeTier, canvas.Sampling, canvas.ClearBlocks, canvas.RfxBlocks, canvas.RfxPreviews,
        canvas.YuvBlocks, canvas.YuvPreviews, packets, bytes = OfficeBytes, canvas.Resets, canvas.Syncs,
        canvas.JpegBlocks, canvas.ExactBlocks, canvas.Copies, canvas.Palettes, canvas.Filters, canvas.PalettePreviews
    };

    internal NativePlayback(nint window, Guid id, string tier, Func<object,Task> send, bool yuv = false)
        : this(window, id, tier, send, yuv ? OfficeWire.OfficeMode.Yuv : OfficeWire.OfficeMode.Legacy) { }

    internal NativePlayback(nint window, Guid id, string tier, Func<object,Task> send, OfficeWire.OfficeMode mode)
    {
        this.window = window;
        OfficeTier = tier;
        canvas = new OfficeCanvas(id, tier == "lossless", DecodePreview, mode == OfficeWire.OfficeMode.Yuv ? tier : null, mode);
        // 增量之间存在依赖，绝不能按视频帧队列策略淘汰旧分片。队列满时暂停读取。
        parts = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(8) {
            SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.Wait
        });
        thread = new Thread(() => RunOffice(id,send)) { IsBackground = true, Name = "AASC Office" };
        thread.SetApartmentState(ApartmentState.MTA);
        thread.Start();
    }

    internal void RequestRepaint() => Interlocked.Exchange(ref repaint, 1);

    internal OfficeCropRect? OfficeCrop
    {
        get { lock (cropGate) return officeCrop; }
    }

    internal int CropDesktopWidth
    {
        get { lock (cropGate) return cropDesktopWidth; }
    }

    internal int CropDesktopHeight
    {
        get { lock (cropGate) return cropDesktopHeight; }
    }

    internal void GetWindowCrop(out OfficeCropRect? crop, out int desktopWidth, out int desktopHeight)
    {
        lock (cropGate)
        {
            crop = officeCrop;
            desktopWidth = cropDesktopWidth;
            desktopHeight = cropDesktopHeight;
        }
    }

    internal void SetOfficeCrop(OfficeCropRect? crop, int desktopWidth = 0, int desktopHeight = 0)
    {
        bool changed;
        lock (cropGate)
        {
            int nextW = crop.HasValue ? (desktopWidth > 0 ? desktopWidth : cropDesktopWidth) : 0;
            int nextH = crop.HasValue ? (desktopHeight > 0 ? desktopHeight : cropDesktopHeight) : 0;
            changed = officeCrop != crop || cropDesktopWidth != nextW || cropDesktopHeight != nextH;
            officeCrop = crop;
            cropDesktopWidth = nextW;
            cropDesktopHeight = nextH;
        }
        if (changed) RequestRepaint();
    }

    internal async Task FeedOfficeAsync(ReadOnlyMemory<byte> payload)
    {
        if (parts == null || stop.IsCancellationRequested) return;
        if (payload.Length > OfficeWire.MaxPacket) throw new InvalidDataException("办公分片过大");
        try { await parts.Writer.WriteAsync(payload.ToArray(), stop.Token).ConfigureAwait(false); }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        catch (ObjectDisposedException) when (stop.IsCancellationRequested) { }
    }

    private static void DecodePreview(OfficeWire.Area area, byte[] data, byte[] target)
    {
        using var input = new MemoryStream(data, false);
        var decoder = new JpegBitmapDecoder(input, BitmapCreateOptions.IgnoreColorProfile, BitmapCacheOption.OnLoad);
        BitmapSource frame = decoder.Frames[0];
        if (frame.PixelWidth != area.Width || frame.PixelHeight != area.Height)
            throw new InvalidDataException("办公图片解码尺寸不符");
        if (frame.Format != PixelFormats.Bgr32)
            frame = new FormatConvertedBitmap(frame, PixelFormats.Bgr32, null, 0);
        frame.CopyPixels(target, area.Width * 4, 0);
    }

    private void RunOffice(Guid id, Func<object,Task> send)
    {
        int initialized = CoInitializeEx(0,0);
        try
        {
            Marshal.ThrowExceptionForHR(initialized);
            var output = new OfficeDisplay(window);
            var reader = parts!.Reader;
            var desktop = canvas!;
            var token = stop.Token;
            long received = 0;
            while (!token.IsCancellationRequested)
            {
                var available = reader.WaitToReadAsync(token);
                if (!available.IsCompletedSuccessfully)
                {
                    Task<bool> wait = available.AsTask();
                    while (!wait.Wait(60, token))
                    {
                        if (desktop.CanRepaint && (Interlocked.Exchange(ref repaint,0) != 0 || output.LastZoom != Zoom))
                            output.Draw(desktop, Zoom, OfficeCrop);
                    }
                    if (!wait.GetAwaiter().GetResult()) break;
                }
                if (!reader.TryRead(out byte[]? data)) continue;
                long start = Stopwatch.GetTimestamp();
                OfficeResult result = desktop.Apply(data);
                if (result == OfficeResult.Ignore) continue;
                if (received == 0) { received = start; Received.Tick(); Startup.Data(); }
                Interlocked.Increment(ref packets);
                Interlocked.Add(ref officeBytes, data.Length + 1);
                if (result == OfficeResult.Pending) continue;
                if (result == OfficeResult.Present)
                {
                    DecodeTime.Add(Stopwatch.GetElapsedTime(start).TotalMilliseconds);
                    Interlocked.Increment(ref decodedCount);
                    Width = desktop.Width;
                    Height = desktop.Height;
                    LayoutDescription = $"BGR32 · {Width}×{Height}";
                    if (output.Draw(desktop, Zoom, OfficeCrop))
                    {
                        Startup.Frame();
                        Interlocked.Increment(ref Frames);
                        Presented.Tick();
                        OutputPresented.Tick();
                        FrameLatency.Add(Stopwatch.GetElapsedTime(received).TotalMilliseconds);
                    }
                }
                received = 0;
                token.ThrowIfCancellationRequested();
                string type = result == OfficeResult.Present ? "office.ack" : "office.sync";
                send(new { type, id = id.ToString("N"), data = desktop.Sequence.ToString(CultureInfo.InvariantCulture) })
                    .WaitAsync(token).GetAwaiter().GetResult();
            }
        }
        catch (Exception) when (stop.IsCancellationRequested) { }
        catch (Exception error) { Failed?.Invoke(error.GetBaseException()); }
        finally
        {
            stop.Cancel();
            decodedFrames.Dispose();
            if (initialized >= 0) CoUninitialize();
        }
    }
}

/// <summary>在现有视频 HWND 中绘制自顶向下的 32 位屏幕。缩放、黑边与鼠标使用同一个物理像素坐标系。</summary>
internal sealed class OfficeDisplay(nint window)
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfo
    {
        public int Size, Width, Height;
        public short Planes, Bits;
        public int Compression, SizeImage, PelsX, PelsY, ColorsUsed, ColorsImportant;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ClientRect { public int Left,Top,Right,Bottom; }
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint hwnd, out ClientRect rect);
    [DllImport("user32.dll")] private static extern nint GetDC(nint hwnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("gdi32.dll")] private static extern int SetStretchBltMode(nint dc, int mode);
    [DllImport("gdi32.dll")] private static extern bool SetBrushOrgEx(nint dc, int x, int y, nint old);
    [DllImport("gdi32.dll")] private static extern bool PatBlt(nint dc, int x, int y, int w, int h, int op);
    [DllImport("gdi32.dll")] private static extern int StretchDIBits(nint dc,int x,int y,int w,int h,
        int sx,int sy,int sw,int sh,byte[] pixels,ref BitmapInfo info,uint usage,int op);

    internal float LastZoom { get; private set; }
    internal bool Draw(OfficeCanvas desktop, float zoom, OfficeCropRect? crop = null)
    {
        if (crop.HasValue && !crop.Value.Empty)
        {
            bool ok = DrawRegion(window, desktop, crop.Value);
            if (ok) LastZoom = zoom;
            return ok;
        }
        if (!GetClientRect(window, out var rect) || rect.Right <= 0 || rect.Bottom <= 0) return false;
        int width = desktop.Width, height = desktop.Height;
        var v = VideoViewport.Fit(rect.Right, rect.Bottom, width, height);
        int mx = VideoFrameLayout.ZoomMargin(width, zoom), my = VideoFrameLayout.ZoomMargin(height, zoom);
        var info = new BitmapInfo { Size = Marshal.SizeOf<BitmapInfo>(), Width = width, Height = -height, Planes = 1, Bits = 32 };
        nint dc = GetDC(window);
        if (dc == 0) throw new IOException("无法取得办公画面窗口");
        try
        {
            // 每次只清除边框，避免重绘文字时闪黑。缩小使用 HALFTONE，放大保持清晰的像素边缘。
            const int Black = 0x42, Copy = 0xcc0020;
            if (v.Top > 0) PatBlt(dc,0,0,rect.Right,v.Top,Black);
            if (v.Left > 0) PatBlt(dc,0,v.Top,v.Left,v.Height,Black);
            int right = v.Left + v.Width, bottom = v.Top + v.Height;
            if (right < rect.Right) PatBlt(dc,right,v.Top,rect.Right-right,v.Height,Black);
            if (bottom < rect.Bottom) PatBlt(dc,0,bottom,rect.Right,rect.Bottom-bottom,Black);
            SetStretchBltMode(dc,v.Width < width - 2*mx ? 4 : 3);
            SetBrushOrgEx(dc,0,0,0);
            int rows = StretchDIBits(dc,v.Left,v.Top,v.Width,v.Height,mx,my,width-2*mx,height-2*my,desktop.Pixels,ref info,0,Copy);
            if (rows == -1) throw new IOException("办公画面绘制失败");
            LastZoom = zoom;
            return rows != 0;
        }
        finally { ReleaseDC(window, dc); }
    }

    private static byte[] cropBuffer = [];

    internal static bool DrawRegion(nint targetWindow, OfficeCanvas desktop, OfficeCropRect rawCrop)
    {
        if (targetWindow == 0 || desktop.Width <= 0 || desktop.Height <= 0 || desktop.Pixels.Length == 0) return false;
        OfficeCropRect? clamped = OfficeCropRect.Clamp(rawCrop.X, rawCrop.Y, rawCrop.Width, rawCrop.Height, desktop.Width, desktop.Height);
        if (!clamped.HasValue) return false;
        OfficeCropRect crop = clamped.Value;
        if (!GetClientRect(targetWindow, out var rect) || rect.Right <= 0 || rect.Bottom <= 0) return false;
        SingleWindowGeometry.FitViewport(rect.Right, rect.Bottom, crop.Width, crop.Height, out int left, out int top, out int w, out int h);
        if (w <= 0 || h <= 0) return false;

        // 提取紧凑的子矩形缓冲并以 xSrc=0, ySrc=0, Height=-crop.Height 绘制，
        // 彻底避免不同 Windows GDI / WDDM 驱动对自顶向下 DIB 非零 ySrc 坐标原点的歧义。
        int rowBytes = crop.Width * 4;
        int needed = rowBytes * crop.Height;
        if (cropBuffer.Length < needed) cropBuffer = new byte[needed];
        int srcStride = desktop.Width * 4;
        for (int row = 0; row < crop.Height; row++)
        {
            Buffer.BlockCopy(desktop.Pixels, (crop.Y + row) * srcStride + crop.X * 4, cropBuffer, row * rowBytes, rowBytes);
        }

        var info = new BitmapInfo { Size = Marshal.SizeOf<BitmapInfo>(), Width = crop.Width, Height = -crop.Height, Planes = 1, Bits = 32 };
        nint dc = GetDC(targetWindow);
        if (dc == 0) return false;
        try
        {
            const int Black = 0x42, Copy = 0xcc0020;
            if (top > 0) PatBlt(dc, 0, 0, rect.Right, top, Black);
            if (left > 0) PatBlt(dc, 0, top, left, h, Black);
            int right = left + w, bottom = top + h;
            if (right < rect.Right) PatBlt(dc, right, top, rect.Right - right, h, Black);
            if (bottom < rect.Bottom) PatBlt(dc, 0, bottom, rect.Right, rect.Bottom - bottom, Black);
            SetStretchBltMode(dc, w < crop.Width ? 4 : 3);
            SetBrushOrgEx(dc, 0, 0, 0);
            int rows = StretchDIBits(dc, left, top, w, h, 0, 0, crop.Width, crop.Height, cropBuffer, ref info, 0, Copy);
            return rows > 0;
        }
        finally { ReleaseDC(targetWindow, dc); }
    }
}
