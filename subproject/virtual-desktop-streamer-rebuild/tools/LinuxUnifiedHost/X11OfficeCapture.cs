using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace Aasc.LinuxUnifiedHost;

internal sealed partial class XcbDesktop
{
    [DllImport(Xcb)] private static extern Iterator xcb_screen_allowed_depths_iterator(nint screen);
    [DllImport(Xcb)] private static extern void xcb_depth_next(ref Iterator depth);
    [DllImport(Xcb)] private static extern Iterator xcb_depth_visuals_iterator(nint depth);
    [DllImport(Xcb)] private static extern void xcb_visualtype_next(ref Iterator visual);
    [DllImport(Xcb)] private static extern uint xcb_get_image(nint c, byte format, uint drawable, short x, short y,
        ushort width, ushort height, uint mask);
    [DllImport(Xcb)] private static extern nint xcb_get_image_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern int xcb_get_image_data_length(nint reply);
    [DllImport(Xcb)] private static extern nint xcb_get_image_data(nint reply);

    private bool CheckVisual(nint screen)
    {
        // ZPixmap 按 X 服务器的字节序和根窗口 visual 存储。拒绝把 RGB565、30 位画面
        // 或服务端不同的通道掩码误读为 BGRX，实际缓冲区长度还需逐帧复核。
        if (depth is not (24 or 32) || !BitConverter.IsLittleEndian ||
            Marshal.ReadByte(xcb_get_setup(connection), 30) != 0) return false;
        for (Iterator d = xcb_screen_allowed_depths_iterator(screen); d.Count > 0; xcb_depth_next(ref d))
        {
            if (Marshal.ReadByte(d.Data) != depth) continue;
            for (Iterator v = xcb_depth_visuals_iterator(d.Data); v.Count > 0; xcb_visualtype_next(ref v))
            {
                if (U32(v.Data) != visual) continue;
                return Marshal.ReadByte(v.Data, 4) == 4 && U32(v.Data, 8) == 0xff0000 &&
                    U32(v.Data, 12) == 0x00ff00 && U32(v.Data, 16) == 0x0000ff;
            }
        }
        return false;
    }

    internal DesktopPixels Pixels(DesktopScreen area)
    {
        RequireDesktop();
        if (!SupportsPixels) throw new NotSupportedException("x11_visual");
        OfficeWire.Regions(area.Width, area.Height);
        uint cookie = xcb_get_image(connection, 2, root, checked((short)area.Left), checked((short)area.Top),
            checked((ushort)area.Width), checked((ushort)area.Height), uint.MaxValue);
        nint reply = xcb_get_image_reply(connection, cookie, 0);
        if (reply == 0) throw new OfficeDisplayChangedException();
        try
        {
            int bytes = checked(area.Width * area.Height * 4);
            if (Marshal.ReadByte(reply, 1) != depth || U32(reply, 8) != visual || xcb_get_image_data_length(reply) != bytes)
                throw new InvalidDataException("x11_pixel_format");
            byte[] pixels = GC.AllocateUninitializedArray<byte>(bytes);
            Marshal.Copy(xcb_get_image_data(reply), pixels, 0, bytes);
            // X11 的填充字节不代表透明度，统一写成不透明，避免传递未定义数据或错误判脏。
            Span<uint> colors = MemoryMarshal.Cast<byte, uint>(pixels.AsSpan());
            for (int i = 0; i < colors.Length; i++) colors[i] |= 0xff000000u;
            return new(pixels, area.Width, area.Height);
        }
        finally { free(reply); }
    }
}

/// <summary>保留原有块编码和确认机制。只有变化大、预览确实更省时才采用 TurboJPEG。</summary>
internal sealed class X11OfficeCapture(X11Desktop desktop) : IOfficeCapture
{
    private readonly XcbDesktop x = new(desktop);
    private DesktopScreen? previous;
    private nint jpeg;
    private bool missing;
    private const string Turbo = "libturbojpeg.so.0";
    [DllImport(Turbo)] private static extern nint tjInitCompress();
    [DllImport(Turbo)] private static extern int tjCompress2(nint handle, nint source, int width, int pitch,
        int height, int pixelFormat, ref nint result, ref nuint size, int subsampling, int quality, int flags);
    [DllImport(Turbo)] private static extern void tjFree(nint bytes);
    [DllImport(Turbo)] private static extern int tjDestroy(nint handle);

    public void RequireDesktop() => x.RequireDesktop();

    public DesktopPixels ReadOffice(out bool reset)
    {
        DesktopScreen area = desktop.Screen();
        DesktopPixels frame = x.Pixels(area);
        if (area != desktop.Screen()) throw new OfficeDisplayChangedException();
        reset = area != previous;
        previous = area;
        return frame;
    }

    public byte[] Preview(DesktopPixels frame, OfficeWire.Area area, int quality)
    {
        if (missing) return [];
        if (jpeg == 0)
        {
            try { jpeg = tjInitCompress(); }
            catch (Exception error) when (error is DllNotFoundException or EntryPointNotFoundException)
            {
                // 可选图像库缺失时保留无损块，不能导致远程连接中断。
                missing = true;
                return [];
            }
            if (jpeg == 0) return [];
        }
        int pitch = checked(frame.Width * 4);
        if (area.Width <= 0 || area.Height <= 0 || area.X < 0 || area.Y < 0 ||
            area.X > frame.Width - area.Width || area.Y > frame.Height - area.Height ||
            frame.Pixels.Length != checked(pitch * frame.Height)) throw new InvalidDataException("x11_region");
        GCHandle pinned = GCHandle.Alloc(frame.Pixels, GCHandleType.Pinned);
        nint result = 0;
        nuint count = 0;
        try
        {
            nint start = pinned.AddrOfPinnedObject() + checked(area.Y * pitch + area.X * 4);
            // TJPF_BGRX 与当前 X11 根窗口布局一致。4:4:4 避免彩色细字边缘串色。
            if (tjCompress2(jpeg, start, area.Width, pitch, area.Height, 3, ref result, ref count, 0, quality, 0) != 0 ||
                result == 0 || count is 0 or > OfficeWire.MaxBlock) return [];
            byte[] bytes = new byte[(int)count];
            Marshal.Copy(result, bytes, 0, bytes.Length);
            return bytes;
        }
        finally
        {
            pinned.Free();
            if (result != 0) tjFree(result);
        }
    }

    public void Dispose()
    {
        if (jpeg != 0) { tjDestroy(jpeg); jpeg = 0; }
        x.Dispose();
    }
}
