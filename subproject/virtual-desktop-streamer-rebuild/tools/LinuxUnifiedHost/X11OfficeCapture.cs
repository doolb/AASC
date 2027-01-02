using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace Aasc.LinuxUnifiedHost;

internal sealed partial class XcbDesktop
{
    private const string Shm = "libxcb-shm.so.0", Damage = "libxcb-damage.so.0";
    private const int IpcPrivate = 0, IpcCreat0600 = 0x200 | 0x180, IpcRmid = 0;
    private const byte DamageReportBoundingBox = 2;
    private const ushort RandrNotifyMaskScreenChange = 1;

    private bool shmSupported;
    private uint shmSeg;
    private nint shmAddr;
    private int shmSize;

    private bool damageActive;
    private byte damageEventBase;
    private uint damageId;

    private bool randrActive;
    private byte randrEventBase;

    [DllImport(Xcb)] private static extern int xcb_get_file_descriptor(nint c);
    [DllImport(Xcb)] private static extern nint xcb_poll_for_queued_event(nint c);
    [DllImport(Xcb)] private static extern Iterator xcb_screen_allowed_depths_iterator(nint screen);
    [DllImport(Xcb)] private static extern void xcb_depth_next(ref Iterator depth);
    [DllImport(Xcb)] private static extern Iterator xcb_depth_visuals_iterator(nint depth);
    [DllImport(Xcb)] private static extern void xcb_visualtype_next(ref Iterator visual);
    [DllImport(Xcb)] private static extern uint xcb_generate_id(nint c);
    [DllImport(Xcb)] private static extern uint xcb_query_extension(nint c, ushort nameLen, string name);
    [DllImport(Xcb)] private static extern nint xcb_query_extension_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern uint xcb_get_image(nint c, byte format, uint drawable, short x, short y,
        ushort width, ushort height, uint mask);
    [DllImport(Xcb)] private static extern nint xcb_get_image_reply(nint c, uint cookie, nint error);
    [DllImport(Xcb)] private static extern int xcb_get_image_data_length(nint reply);
    [DllImport(Xcb)] private static extern nint xcb_get_image_data(nint reply);

    [DllImport(Randr)] private static extern uint xcb_randr_select_input(nint c, uint window, ushort enable);

    [DllImport(Shm)] private static extern uint xcb_shm_query_version(nint c);
    [DllImport(Shm)] private static extern nint xcb_shm_query_version_reply(nint c, uint cookie, nint error);
    [DllImport(Shm)] private static extern uint xcb_shm_attach_checked(nint c, uint shmseg, uint shmid, byte readOnly);
    [DllImport(Shm)] private static extern uint xcb_shm_detach(nint c, uint shmseg);
    [DllImport(Shm)] private static extern uint xcb_shm_get_image(nint c, uint drawable, short x, short y,
        ushort width, ushort height, uint planeMask, byte format, uint shmseg, uint offset);
    [DllImport(Shm)] private static extern nint xcb_shm_get_image_reply(nint c, uint cookie, nint error);

    [DllImport(Damage)] private static extern uint xcb_damage_query_version(nint c, uint clientMajor, uint clientMinor);
    [DllImport(Damage)] private static extern nint xcb_damage_query_version_reply(nint c, uint cookie, nint error);
    [DllImport(Damage)] private static extern uint xcb_damage_create_checked(nint c, uint damage, uint drawable, byte level);
    [DllImport(Damage)] private static extern uint xcb_damage_subtract(nint c, uint damage, uint repair, uint parts);
    [DllImport(Damage)] private static extern uint xcb_damage_destroy(nint c, uint damage);

    private const short PollIn = 0x0001;
    private const int Eintr = 4;

    [StructLayout(LayoutKind.Sequential)]
    private struct XcbPollFd
    {
        public int Fd;
        public short Events;
        public short Revents;
    }

    [DllImport("libc", EntryPoint = "poll", SetLastError = true)]
    private static extern int LibcPoll(ref XcbPollFd fds, nuint nfds, int timeoutMs);
    [DllImport("libc")] private static extern int shmget(int key, nuint size, int shmflg);
    [DllImport("libc")] private static extern nint shmat(int shmid, nint shmaddr, int shmflg);
    [DllImport("libc")] private static extern int shmdt(nint shmaddr);
    [DllImport("libc")] private static extern int shmctl(int shmid, int cmd, nint buf);

    internal bool DamageActive => damageActive;

    /// <summary>在 XDamage 启用时通过 poll(xcb_fd) 阻塞等待新屏幕事件（按 50ms 切片检查取消），事件到达立即返回。</summary>
    internal bool WaitForOfficeEvent(int maxDelayMs, CancellationToken stop)
    {
        if (!damageActive || connection == 0 || maxDelayMs <= 0) return false;
        int fd = xcb_get_file_descriptor(connection);
        if (fd < 0) return false;
        long deadline = Environment.TickCount64 + maxDelayMs;
        while (!stop.IsCancellationRequested)
        {
            long left = deadline - Environment.TickCount64;
            if (left <= 0) return false;
            int step = (int)Math.Min(left, 50);
            XcbPollFd pfd = new() { Fd = fd, Events = PollIn };
            int rc = LibcPoll(ref pfd, 1, step);
            if (rc > 0) return true;
            if (rc < 0 && Marshal.GetLastPInvokeError() != Eintr) return false;
        }
        return false;
    }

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

    /// <summary>启用办公采集加速路径：XDamage 脏区事件、RandR 拓扑事件与 MIT-SHM 零套接字抓屏，缺失扩展自动回退。</summary>
    internal void EnableOfficeFastPath()
    {
        Check();
        // 1. 订阅 RandR 屏幕变化事件，避免每帧重复轮询显示器列表。
        nint randrExt = xcb_query_extension_reply(connection, xcb_query_extension(connection, 5, "RANDR"), 0);
        if (randrExt != 0)
        {
            try
            {
                if (Marshal.ReadByte(randrExt, 8) != 0)
                {
                    randrEventBase = Marshal.ReadByte(randrExt, 10);
                    try
                    {
                        xcb_randr_select_input(connection, root, RandrNotifyMaskScreenChange);
                        randrActive = true;
                    }
                    catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { }
                }
            }
            finally { free(randrExt); }
        }

        // 2. 启用 XDamage 根窗口脏边界追踪，静止时零抓屏零比对，局部变化时只抓取脏矩形。
        nint dmgExt = xcb_query_extension_reply(connection, xcb_query_extension(connection, 6, "DAMAGE"), 0);
        if (dmgExt != 0)
        {
            bool present = false;
            try
            {
                present = Marshal.ReadByte(dmgExt, 8) != 0;
                damageEventBase = Marshal.ReadByte(dmgExt, 10);
            }
            finally { free(dmgExt); }

            if (present)
            {
                try
                {
                    nint ver = xcb_damage_query_version_reply(connection, xcb_damage_query_version(connection, 1, 1), 0);
                    if (ver != 0)
                    {
                        free(ver);
                        uint id = xcb_generate_id(connection);
                        nint err = xcb_request_check(connection, xcb_damage_create_checked(connection, id, root, DamageReportBoundingBox));
                        if (err != 0) free(err);
                        else { damageId = id; damageActive = true; }
                    }
                }
                catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { }
            }
        }

        // 3. 检测 MIT-SHM 支持；共享内存段按实际采集尺寸惰性创建并复用。
        try
        {
            nint shmVer = xcb_shm_query_version_reply(connection, xcb_shm_query_version(connection), 0);
            if (shmVer != 0)
            {
                free(shmVer);
                shmSupported = true;
            }
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { }

        xcb_flush(connection);
    }

    /// <summary>非阻塞排空当前 XCB 事件队列，汇总 XDamage 脏边界并检测 RandR 分辨率变化。</summary>
    internal void DrainOfficeEvents(out bool screenChanged, out bool hasDamage,
        out int dirtyLeft, out int dirtyTop, out int dirtyRight, out int dirtyBottom)
    {
        screenChanged = false;
        hasDamage = false;
        dirtyLeft = int.MaxValue;
        dirtyTop = int.MaxValue;
        dirtyRight = int.MinValue;
        dirtyBottom = int.MinValue;
        nint ev;
        while ((ev = xcb_poll_for_event(connection)) != 0)
        {
            try
            {
                byte type = (byte)(Marshal.ReadByte(ev, 0) & 0x7f);
                if (damageActive && type == damageEventBase)
                {
                    int ax = Marshal.ReadInt16(ev, 16);
                    int ay = Marshal.ReadInt16(ev, 18);
                    int aw = (ushort)Marshal.ReadInt16(ev, 20);
                    int ah = (ushort)Marshal.ReadInt16(ev, 22);
                    if (aw > 0 && ah > 0)
                    {
                        if (ax < dirtyLeft) dirtyLeft = ax;
                        if (ay < dirtyTop) dirtyTop = ay;
                        if (ax + aw > dirtyRight) dirtyRight = ax + aw;
                        if (ay + ah > dirtyBottom) dirtyBottom = ay + ah;
                        hasDamage = true;
                    }
                }
                else if (randrActive && (type == randrEventBase || type == (byte)(randrEventBase + 1)))
                {
                    screenChanged = true;
                }
            }
            finally { free(ev); }
        }
    }

    /// <summary>在抓取像素前清空已累计的 XDamage 区域，确保抓取期间发生的新绘制不会丢失通知。</summary>
    internal void ClearDamage()
    {
        if (!damageActive || damageId == 0) return;
        xcb_damage_subtract(connection, damageId, 0, 0);
        xcb_flush(connection);
    }

    private bool EnsureShm(int requiredBytes)
    {
        if (!shmSupported) return false;
        if (shmAddr != 0 && shmSize >= requiredBytes) return true;
        ReleaseShm();
        int shmid = shmget(IpcPrivate, (nuint)requiredBytes, IpcCreat0600);
        if (shmid < 0)
        {
            shmSupported = false;
            return false;
        }
        nint addr = shmat(shmid, 0, 0);
        if (addr == -1 || addr == 0)
        {
            shmctl(shmid, IpcRmid, 0);
            shmSupported = false;
            return false;
        }
        uint seg = xcb_generate_id(connection);
        nint err = xcb_request_check(connection, xcb_shm_attach_checked(connection, seg, (uint)shmid, 0));
        // 挂载完成后立即标记 IPC_RMID，确保进程异常终止时内核自动回收共享内存段，不留孤立 IPC 资源。
        shmctl(shmid, IpcRmid, 0);
        if (err != 0)
        {
            free(err);
            shmdt(addr);
            shmSupported = false;
            return false;
        }
        shmSeg = seg;
        shmAddr = addr;
        shmSize = requiredBytes;
        return true;
    }

    private void ReleaseShm()
    {
        if (shmSeg != 0 && connection != 0)
        {
            try { xcb_shm_detach(connection, shmSeg); xcb_flush(connection); } catch (Exception) { }
            shmSeg = 0;
        }
        if (shmAddr != 0)
        {
            shmdt(shmAddr);
            shmAddr = 0;
        }
        shmSize = 0;
    }

    internal void DisposeOfficeFastPath()
    {
        ReleaseShm();
        if (damageId != 0 && connection != 0)
        {
            try { xcb_damage_destroy(connection, damageId); xcb_flush(connection); } catch (Exception) { }
            damageId = 0;
            damageActive = false;
        }
    }

    /// <summary>单遍 SSE4.2/Vector128 拷贝源像素并统一填充不透明 Alpha（0xff000000），避免二次遍历整屏内存。</summary>
    private static unsafe void CopyBgrxOpaque(nint srcPtr, int srcStride, byte[] dst, int dstStride,
        int dstX, int dstY, int width, int height)
    {
        int rowBytes = width * 4;
        Vector128<uint> alpha = Vector128.Create(0xff000000u);
        fixed (byte* dstBase = dst)
        {
            for (int y = 0; y < height; y++)
            {
                byte* s = (byte*)srcPtr + (nint)y * srcStride;
                byte* d = dstBase + (nint)(dstY + y) * dstStride + (nint)dstX * 4;
                int x = 0;
                if (Vector128.IsHardwareAccelerated)
                {
                    for (; x + 16 <= rowBytes; x += 16)
                    {
                        Vector128<uint> v = Vector128.Load((uint*)(s + x));
                        Vector128.Store(v | alpha, (uint*)(d + x));
                    }
                }
                for (; x < rowBytes; x += 4)
                {
                    *(uint*)(d + x) = *(uint*)(s + x) | 0xff000000u;
                }
            }
        }
    }

    /// <summary>优先通过 MIT-SHM 抓取指定矩形并直接单遍写入复用缓冲，不可用时回退常规 xcb_get_image。</summary>
    internal void GrabRectInto(DesktopScreen area, int relX, int relY, int width, int height, byte[] dst)
    {
        if (!SupportsPixels) throw new NotSupportedException("x11_visual");
        int bytes = checked(width * height * 4);
        int dstStride = checked(area.Width * 4);
        short srcX = checked((short)(area.Left + relX));
        short srcY = checked((short)(area.Top + relY));
        ushort srcW = checked((ushort)width);
        ushort srcH = checked((ushort)height);

        if (shmSupported && EnsureShm(bytes))
        {
            uint cookie = xcb_shm_get_image(connection, root, srcX, srcY, srcW, srcH, uint.MaxValue, 2, shmSeg, 0);
            nint reply = xcb_shm_get_image_reply(connection, cookie, 0);
            if (reply == 0) throw new OfficeDisplayChangedException();
            try
            {
                if (Marshal.ReadByte(reply, 1) != depth || U32(reply, 8) != visual || U32(reply, 12) != (uint)bytes)
                    throw new InvalidDataException("x11_pixel_format");
            }
            finally { free(reply); }
            CopyBgrxOpaque(shmAddr, width * 4, dst, dstStride, relX, relY, width, height);
            return;
        }

        uint fallbackCookie = xcb_get_image(connection, 2, root, srcX, srcY, srcW, srcH, uint.MaxValue);
        nint fallbackReply = xcb_get_image_reply(connection, fallbackCookie, 0);
        if (fallbackReply == 0) throw new OfficeDisplayChangedException();
        try
        {
            if (Marshal.ReadByte(fallbackReply, 1) != depth || U32(fallbackReply, 8) != visual ||
                xcb_get_image_data_length(fallbackReply) != bytes)
                throw new InvalidDataException("x11_pixel_format");
            CopyBgrxOpaque(xcb_get_image_data(fallbackReply), width * 4, dst, dstStride, relX, relY, width, height);
        }
        finally { free(fallbackReply); }
    }
}

/// <summary>
/// 高性能 Linux X11 办公采集器：复用长连接查询 XRandR + XDamage 脏区事件驱动 + MIT-SHM 共享内存抓屏
/// + 双缓冲复用 byte[] + SSE4.2 单遍 Alpha 填充。静止画面零抓屏零分配，局部变化仅读取并比对脏矩形。
/// </summary>
internal sealed class X11OfficeCapture : IOfficeCapture, IOfficeDirtyHint, IOfficeWaitable
{
    private readonly X11Desktop desktop;
    private readonly XcbDesktop x;
    private readonly IDisposable? keepaliveLease;
    private readonly byte[][] buffers = new byte[2][];
    private int activeSlot;
    private DesktopScreen? previousArea;
    private DesktopPixels? lastFrame;
    private OfficeCropRect? prevDirty;
    private int lastMonitorIndex = -1;
    private long screenCheckedUntil;
    private nint jpeg;
    private bool missing;
    private const string Turbo = "libturbojpeg.so.0";
    [DllImport(Turbo)] private static extern nint tjInitCompress();
    [DllImport(Turbo)] private static extern int tjCompress2(nint handle, nint source, int width, int pitch,
        int height, int pixelFormat, ref nint result, ref nuint size, int subsampling, int quality, int flags);
    [DllImport(Turbo)] private static extern void tjFree(nint bytes);
    [DllImport(Turbo)] private static extern int tjDestroy(nint handle);

    internal X11OfficeCapture(X11Desktop desktop, XvncRefreshKeepalive? keepalive = null)
    {
        this.desktop = desktop;
        x = new XcbDesktop(desktop);
        try
        {
            x.EnableOfficeFastPath();
            keepaliveLease = keepalive?.Acquire();
        }
        catch
        {
            keepaliveLease?.Dispose();
            x.DisposeOfficeFastPath();
            x.Dispose();
            throw;
        }
    }

    public OfficeCropRect? LastDirtyBounds { get; private set; }

    public Task WaitForEventAsync(int maxDelayMs, CancellationToken stop) =>
        x.DamageActive
            ? Task.Run(() => x.WaitForOfficeEvent(maxDelayMs, stop), stop)
            : Task.Delay(Math.Min(maxDelayMs, 25), stop);

    public void RequireDesktop() => x.RequireDesktop();

    private void EnsureBuffers(int bytes)
    {
        if (buffers[0] == null || buffers[0].Length != bytes)
        {
            buffers[0] = GC.AllocateUninitializedArray<byte>(bytes);
            buffers[1] = GC.AllocateUninitializedArray<byte>(bytes);
        }
    }

    private static void CopyRect(byte[] src, byte[] dst, int stride, OfficeCropRect rect)
    {
        int rowBytes = rect.Width * 4;
        for (int y = 0; y < rect.Height; y++)
        {
            int pos = (rect.Y + y) * stride + rect.X * 4;
            Buffer.BlockCopy(src, pos, dst, pos, rowBytes);
        }
    }

    public DesktopPixels ReadOffice(out bool reset)
    {
        x.RequireDesktop();
        x.DrainOfficeEvents(out bool screenChanged, out bool hasDamage,
            out int dLeft, out int dTop, out int dRight, out int dBottom);

        int monitorIndex = desktop.ActiveMonitor;
        long now = Environment.TickCount64;
        DesktopScreen area;
        if (previousArea == null || screenChanged || monitorIndex != lastMonitorIndex || now >= screenCheckedUntil)
        {
            area = x.ReadActiveScreen(monitorIndex);
            lastMonitorIndex = monitorIndex;
            screenCheckedUntil = now + 1000;
        }
        else
        {
            area = previousArea;
        }

        try
        {
            // 首帧或显示器几何变化：整屏抓入双缓冲并同步两份基线，确保后续局部增量精确一致。
            if (previousArea == null || area != previousArea || lastFrame == null)
            {
                OfficeWire.Regions(area.Width, area.Height);
                int bytes = checked(area.Width * area.Height * 4);
                EnsureBuffers(bytes);
                x.ClearDamage();
                x.GrabRectInto(area, 0, 0, area.Width, area.Height, buffers[0]);
                Buffer.BlockCopy(buffers[0], 0, buffers[1], 0, bytes);
                activeSlot = 0;
                prevDirty = null;
                previousArea = area;
                lastFrame = new DesktopPixels(buffers[0], area.Width, area.Height);
                LastDirtyBounds = null;
                reset = true;
                return lastFrame;
            }

            if (x.DamageActive)
            {
                if (!hasDamage)
                {
                    // 画面完全静止：零抓屏、零拷贝、零分配，直接复用引用命中 OfficeEncoder 快路径。
                    LastDirtyBounds = null;
                    reset = false;
                    return lastFrame;
                }

                // 将根窗口脏区裁剪至当前采集显示器坐标。
                int clipLeft = Math.Max(area.Left, dLeft);
                int clipTop = Math.Max(area.Top, dTop);
                int clipRight = Math.Min(area.Left + area.Width, dRight);
                int clipBottom = Math.Min(area.Top + area.Height, dBottom);
                if (clipLeft >= clipRight || clipTop >= clipBottom)
                {
                    // 仅副屏或当前采集区域外有变化：清空已消耗的 damage，当前画面无需抓屏。
                    x.ClearDamage();
                    LastDirtyBounds = null;
                    reset = false;
                    return lastFrame;
                }

                var curDirty = new OfficeCropRect(clipLeft - area.Left, clipTop - area.Top,
                    clipRight - clipLeft, clipBottom - clipTop);
                int nextSlot = 1 - activeSlot;
                if (prevDirty.HasValue)
                    CopyRect(buffers[activeSlot], buffers[nextSlot], area.Width * 4, prevDirty.Value);

                // 先清空 XDamage 再抓取脏矩形，防止抓取并发期间产生的新绘制丢失通知。
                x.ClearDamage();
                x.GrabRectInto(area, curDirty.X, curDirty.Y, curDirty.Width, curDirty.Height, buffers[nextSlot]);
                activeSlot = nextSlot;
                prevDirty = curDirty;
                lastFrame = new DesktopPixels(buffers[activeSlot], area.Width, area.Height);
                LastDirtyBounds = curDirty;
                reset = false;
                return lastFrame;
            }

            // 降级路径（无 XDamage 扩展）：仍复用 MIT-SHM 与双缓冲，避免 LOH 分配与 Socket 拷贝。
            int fallbackSlot = 1 - activeSlot;
            x.GrabRectInto(area, 0, 0, area.Width, area.Height, buffers[fallbackSlot]);
            activeSlot = fallbackSlot;
            prevDirty = null;
            lastFrame = new DesktopPixels(buffers[activeSlot], area.Width, area.Height);
            LastDirtyBounds = null;
            reset = false;
            return lastFrame;
        }
        catch (OfficeDisplayChangedException)
        {
            previousArea = null;
            lastFrame = null;
            prevDirty = null;
            LastDirtyBounds = null;
            screenCheckedUntil = 0;
            throw;
        }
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
        keepaliveLease?.Dispose();
        if (jpeg != 0) { tjDestroy(jpeg); jpeg = 0; }
        x.DisposeOfficeFastPath();
        x.Dispose();
    }
}
