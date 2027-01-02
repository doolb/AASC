using System;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>
    /// Windows 宿主全链路纯 Wintab 后端：将远程笔帧写入会话级定长共享内存环形队列（Local\AascWintabBridgeV1_Shm），
    /// 供同会话中绘图软件加载的原生虚拟 wintab32.dll（x64 / x86）零驱动消费。
    /// 严禁提权、不修改系统目录、不向锁屏/UAC 安全桌面写入。
    /// </summary>
    public sealed class WindowsPenOutput : IPenOutput
    {
        public const string SharedMemoryName = "Local\\AascWintabBridgeV1_Shm";
        public const string EventName = "Local\\AascWintabBridgeV1_Evt";
        public const uint ShmMagic = 0x57544141; // "AAWT" 小端
        public const uint ShmVersion = 1;
        public const int HeaderSize = 64;
        public const int SlotSize = 32;
        public const int RingCapacity = 256;
        public const int TotalBytes = HeaderSize + SlotSize * RingCapacity; // 8256 字节

        // 与 native/wintab-bridge/wintab_shm.h 严格逐字节对齐的跨 32/64 位定长 ABI（64B Header + 256×32B Slot）。
        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        public struct ShmHeader
        {
            public uint Magic;
            public uint Version;
            public uint HostPid;
            public uint Active;
            public int DesktopLeft;
            public int DesktopTop;
            public int DesktopWidth;
            public int DesktopHeight;
            public int MonitorLeft;
            public int MonitorTop;
            public int MonitorWidth;
            public int MonitorHeight;
            public ulong LastUpdateTickMs;
            public ulong WriteSeq;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        public struct ShmSlot
        {
            public uint Seq;
            public uint TimestampMs;
            public int ScreenX;
            public int ScreenY;
            public ushort NormX;
            public ushort NormY;
            public ushort Pressure;
            public ushort Twist;
            public short TiltX;
            public short TiltY;
            public ushort Flags;
            public byte Distance;
            public byte Buttons;
        }

        private readonly Func<(int Left, int Top, int Width, int Height)>? activeMonitorProvider;
        private readonly bool moveSystemCursor;
        private readonly object sync = new object();
        private MemoryMappedFile? shm;
        private MemoryMappedViewAccessor? view;
        private EventWaitHandle? notifyEvent;
        private ulong writeSeq;
        private int lastCursorX = int.MinValue, lastCursorY = int.MinValue;
        private bool disposed;

        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, int bytes, out int needed);
        [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
        [DllImport("kernel32.dll")] private static extern ulong GetTickCount64();

        public WindowsPenOutput(Func<(int Left, int Top, int Width, int Height)>? activeMonitorProvider = null, bool moveSystemCursor = true)
        {
            this.activeMonitorProvider = activeMonitorProvider;
            this.moveSystemCursor = moveSystemCursor;
        }

        public string BackendName => "wintab-bridge";

        public bool Available
        {
            get
            {
                if (disposed || Environment.OSVersion.Platform != PlatformID.Win32NT || !Environment.UserInteractive)
                    return false;
                IntPtr desktop = OpenInputDesktop(0, false, 1);
                if (desktop == IntPtr.Zero) return false;
                try
                {
                    var name = new StringBuilder(128);
                    return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out _) &&
                           string.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
                }
                finally { CloseDesktop(desktop); }
            }
        }

        private static (int Left, int Top, int Width, int Height) QueryVirtualDesktop()
        {
            int left = GetSystemMetrics(76);   // SM_XVIRTUALSCREEN
            int top = GetSystemMetrics(77);    // SM_YVIRTUALSCREEN
            int width = GetSystemMetrics(78);  // SM_CXVIRTUALSCREEN
            int height = GetSystemMetrics(79); // SM_CYVIRTUALSCREEN
            if (width <= 0 || height <= 0)
            {
                left = 0; top = 0;
                width = Math.Max(1, GetSystemMetrics(0));
                height = Math.Max(1, GetSystemMetrics(1));
            }
            return (left, top, width, height);
        }

        private (int Left, int Top, int Width, int Height) QueryActiveMonitor((int Left, int Top, int Width, int Height) fallback)
        {
            if (activeMonitorProvider != null)
            {
                try
                {
                    var bounds = activeMonitorProvider();
                    if (bounds.Width > 0 && bounds.Height > 0) return bounds;
                }
                catch (Exception) { }
            }
            // 原版插件宿主默认面向主显示器（DisplayTopology.Mode 读取当前主屏尺寸）。
            byte[]? mode = DisplayTopology.Mode(null, -1);
            if (mode != null && mode.Length >= 180)
            {
                int w = BitConverter.ToInt32(mode, 172);
                int h = BitConverter.ToInt32(mode, 176);
                if (w > 0 && h > 0) return (0, 0, w, h);
            }
            return fallback;
        }

        private void EnsureOpen()
        {
            if (view != null) return;
#if NET5_0_OR_GREATER
            if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("windows_required");
#endif
            shm = MemoryMappedFile.CreateOrOpen(SharedMemoryName, TotalBytes, MemoryMappedFileAccess.ReadWrite);
            view = shm.CreateViewAccessor(0, TotalBytes, MemoryMappedFileAccess.ReadWrite);
            notifyEvent = new EventWaitHandle(false, EventResetMode.ManualReset, EventName);
            var desk = QueryVirtualDesktop();
            var mon = QueryActiveMonitor(desk);
            ShmHeader init = new ShmHeader
            {
                Magic = ShmMagic,
                Version = ShmVersion,
                HostPid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id,
                Active = 0,
                DesktopLeft = desk.Left,
                DesktopTop = desk.Top,
                DesktopWidth = desk.Width,
                DesktopHeight = desk.Height,
                MonitorLeft = mon.Left,
                MonitorTop = mon.Top,
                MonitorWidth = mon.Width,
                MonitorHeight = mon.Height,
                LastUpdateTickMs = GetTickCount64(),
                WriteSeq = 0
            };
            view.Write(0, ref init);
            writeSeq = 0;
        }

        public static ShmSlot BuildSlot(HostPenFrame frame, uint hostWriteSeq, uint timestampMs,
            int monitorLeft, int monitorTop, int monitorWidth, int monitorHeight)
        {
            int w = Math.Max(1, monitorWidth);
            int h = Math.Max(1, monitorHeight);
            int screenX = monitorLeft + (int)(((long)frame.X * (w - 1) + 32767) / 65535);
            int screenY = monitorTop + (int)(((long)frame.Y * (h - 1) + 32767) / 65535);
            byte buttons = 0;
            if ((frame.Flags & HostPenFrame.FlagTipDown) != 0) buttons |= 1;
            if ((frame.Flags & HostPenFrame.FlagBarrel1) != 0) buttons |= 2;
            if ((frame.Flags & HostPenFrame.FlagBarrel2) != 0) buttons |= 4;
            return new ShmSlot
            {
                Seq = hostWriteSeq,
                TimestampMs = timestampMs,
                ScreenX = screenX,
                ScreenY = screenY,
                NormX = frame.X,
                NormY = frame.Y,
                Pressure = frame.Pressure,
                Twist = frame.Twist,
                TiltX = frame.TiltX,
                TiltY = frame.TiltY,
                Flags = frame.Flags,
                Distance = (byte)Math.Min((int)frame.Distance, 255),
                Buttons = buttons
            };
        }

        public void Send(HostPenFrame frame)
        {
            if (!Available) throw new InvalidOperationException("pen_desktop_unavailable");
            lock (sync)
            {
                if (disposed) throw new ObjectDisposedException(nameof(WindowsPenOutput));
                EnsureOpen();
                var desk = QueryVirtualDesktop();
                var mon = QueryActiveMonitor(desk);
                ulong nowMs = GetTickCount64();
                ulong nextSeq = writeSeq + 1;
                ShmSlot slot = BuildSlot(frame, unchecked((uint)nextSeq), unchecked((uint)nowMs),
                    mon.Left, mon.Top, mon.Width, mon.Height);

                int slotOffset = HeaderSize + (int)(nextSeq % RingCapacity) * SlotSize;
                view!.Write(slotOffset, ref slot);
                Thread.MemoryBarrier();

                ShmHeader header = new ShmHeader
                {
                    Magic = ShmMagic,
                    Version = ShmVersion,
                    HostPid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id,
                    Active = (frame.Flags & HostPenFrame.FlagInRange) != 0 ? 1u : 0u,
                    DesktopLeft = desk.Left,
                    DesktopTop = desk.Top,
                    DesktopWidth = desk.Width,
                    DesktopHeight = desk.Height,
                    MonitorLeft = mon.Left,
                    MonitorTop = mon.Top,
                    MonitorWidth = mon.Width,
                    MonitorHeight = mon.Height,
                    LastUpdateTickMs = nowMs,
                    WriteSeq = nextSeq
                };
                view.Write(0, ref header);
                writeSeq = nextSeq;
                notifyEvent?.Set();

                // 仅定位系统光标，绝不注入鼠标按键，以免与 Wintab PK_BUTTONS 形成双点击。
                if (moveSystemCursor && (frame.Flags & HostPenFrame.FlagInRange) != 0 &&
                    (slot.ScreenX != lastCursorX || slot.ScreenY != lastCursorY))
                {
                    lastCursorX = slot.ScreenX;
                    lastCursorY = slot.ScreenY;
                    SetCursorPos(slot.ScreenX, slot.ScreenY);
                }
            }
        }

        public void Cancel()
        {
            lock (sync)
            {
                lastCursorX = int.MinValue;
                lastCursorY = int.MinValue;
                if (view == null || disposed) return;
                try
                {
                    ulong nowMs = Environment.OSVersion.Platform == PlatformID.Win32NT ? GetTickCount64() : 0;
                    ulong nextSeq = writeSeq + 1;
                    ShmSlot clear = new ShmSlot
                    {
                        Seq = unchecked((uint)nextSeq),
                        TimestampMs = unchecked((uint)nowMs),
                        Flags = HostPenFrame.FlagCancel
                    };
                    int slotOffset = HeaderSize + (int)(nextSeq % RingCapacity) * SlotSize;
                    view.Write(slotOffset, ref clear);
                    Thread.MemoryBarrier();
                    view.Write(12, 0u); // Active = 0
                    view.Write(48, nowMs); // LastUpdateTickMs
                    view.Write(56, nextSeq); // WriteSeq
                    writeSeq = nextSeq;
                    notifyEvent?.Set();
                }
                catch (Exception) { }
            }
        }

        public void Dispose()
        {
            lock (sync)
            {
                if (disposed) return;
                Cancel();
                disposed = true;
                try { notifyEvent?.Dispose(); } catch (Exception) { }
                try { view?.Dispose(); } catch (Exception) { }
                try { shm?.Dispose(); } catch (Exception) { }
                notifyEvent = null;
                view = null;
                shm = null;
            }
        }
    }
}
