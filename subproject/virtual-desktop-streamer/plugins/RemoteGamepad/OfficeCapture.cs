using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal sealed class OfficeDisplayChangedException : IOException { }

    // 每个办公流拥有一个采集器。编码、补清、拥塞控制和授权在两端完全共用，
    // 平台只负责可交互桌面的检查、原始 BGRA 和可选的区域 JPEG。
    internal interface IOfficeCapture : IDisposable
    {
        void RequireDesktop();
        DesktopPixels ReadOffice(out bool reset);
        byte[] Preview(DesktopPixels frame, OfficeWire.Area area, int quality);
    }

    /// <summary>可选脏区提示接口（如 Linux XDamage）；提供本帧变化边界时编码器可跳过明确未变区域的像素比对。</summary>
    internal interface IOfficeDirtyHint
    {
        OfficeCropRect? LastDirtyBounds { get; }
    }

    /// <summary>可选事件驱动等待接口（如 Linux XDamage poll）；静止无待补清时阻塞等待屏幕事件，降低空转并实现亚毫秒首帧响应。</summary>
    internal interface IOfficeWaitable
    {
        Task WaitForEventAsync(int maxDelayMs, CancellationToken stop);
    }

#if !VD_SERVER
    internal sealed partial class DirectScreenCapture : IOfficeCapture
    {
        void IOfficeCapture.RequireDesktop() => RequireOfficeDesktop();
        DesktopPixels IOfficeCapture.ReadOffice(out bool reset) => ReadOffice(out reset);
        byte[] IOfficeCapture.Preview(DesktopPixels frame, OfficeWire.Area area, int quality) =>
            EncodeArea(frame, area.X, area.Y, area.Width, area.Height, quality).Data;

        [StructLayout(LayoutKind.Sequential)]
        private struct OfficeBitmapInfo
        {
            public uint Size;
            public int Width, Height;
            public ushort Planes, Bits;
            public uint Compression, ImageSize;
            public int XPerMeter, YPerMeter;
            public uint Used, Important;
        }

        [DllImport("gdi32.dll", SetLastError = true)]
        private static extern int GetDIBits(IntPtr dc, IntPtr bitmap, uint start, uint lines,
            [Out] byte[] bits, ref OfficeBitmapInfo info, uint usage);

        // 每条流独立持有 DXGI 缓存和显示模式。禁止在办公会话内切到安全桌面截图服务。
        private string? lastOfficeDisplay;
        private int gdiRetry;

        internal static void RequireOfficeDesktop()
        {
            if (!IsSupported || !Environment.UserInteractive ||
                !string.Equals(InputDesktop.ReadName(), "Default", StringComparison.OrdinalIgnoreCase))
                throw new UnauthorizedAccessException("办公采集仅支持普通 Windows 桌面");
            InputDesktop.EnsureThreadOnInputDesktop("Default");
        }

        internal DesktopPixels ReadOffice(out bool reset)
        {
            lock (captureGate)
            {
                if (disposed) throw new ObjectDisposedException(nameof(DirectScreenCapture));
                RequireOfficeDesktop();
                string topology = ReadDisplayTopology();
                reset = lastOfficeDisplay != topology;
                if (reset) gdiRetry = 0;
                DesktopPixels? result = null;
                if (gdiRetry == 0)
                {
                    try { result = dxgi.Read(); }
                    catch (Exception error) when (error is COMException || error is Win32Exception ||
                        error is InvalidOperationException || error is TimeoutException ||
                        error is DllNotFoundException || error is EntryPointNotFoundException ||
                        error is NotSupportedException)
                    {
                        // 暂时退回 GDI。每隔一段时间重试 DXGI，避免不支持的设备每帧都重新创建设备。
                        gdiRetry = 100;
                    }
                }
                if (result == null)
                {
                    gdiRetry--;
                    RequireOfficeDesktop();
                    result = ReadGdi((dc, bitmap, width, height) =>
                    {
                        OfficeWire.Regions(width, height);
                        var info = new OfficeBitmapInfo {
                            Size = (uint)Marshal.SizeOf(typeof(OfficeBitmapInfo)), Width = width, Height = -height,
                            Planes = 1, Bits = 32
                        };
                        byte[] pixels = new byte[checked(width * height * 4)];
                        if (GetDIBits(dc, bitmap, 0, (uint)height, pixels, ref info, 0) != height)
                            throw new Win32Exception(Marshal.GetLastWin32Error(), "办公采集失败");
                        return new DesktopPixels(pixels, width, height);
                    });
                }
                RequireOfficeDesktop();
                if (ReadDisplayTopology() != topology)
                {
                    lastOfficeDisplay = null;
                    throw new OfficeDisplayChangedException();
                }
                lastOfficeDisplay = topology;
                return result;
            }
        }
    }
#endif
}
