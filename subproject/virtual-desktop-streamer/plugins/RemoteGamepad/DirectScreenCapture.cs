using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal sealed class CapturedFrame
    {
        public CapturedFrame(byte[] data, int width, int height, string capture)
        {
            Data = data;
            Width = width;
            Height = height;
            Capture = capture;
        }

        public byte[] Data { get; }
        public int Width { get; }
        public int Height { get; }
        public string Capture { get; }
    }

    /// <summary>插件内直接抓屏实现（支持 DXGI 与 GDI，不依赖宿主或外部子进程）。</summary>
    internal sealed partial class DirectScreenCapture : IDisposable
    {
        public const int DefaultQuality = 85;
        private const int MaxPixels = 100_000_000;
        private const int PixelFormat32bppRgb = 0x00022009;
        private const int SourceCopy = 0x00CC0020;
        private const uint D3d11SdkVersion = 7;
        private const uint D3d11UsageStaging = 3;
        private const uint D3d11CpuAccessRead = 0x20000;
        private const uint D3d11MapRead = 1;
        private const int DxgiErrorWaitTimeout = unchecked((int)0x887A0027);
        private const uint DxgiFormatB8G8R8A8Unorm = 87;
        private const uint DxgiFormatB8G8R8X8Unorm = 88;
        private static readonly Guid JpegEncoder = new Guid("557cf401-1a04-11d3-9a73-0000f81ef32e");
        private static readonly Guid QualityGuid = new Guid("1d5be4b5-fa4a-452d-9cdd-5db35105e7eb");
        private static readonly Guid IidDxgiOutput1 = new Guid("00cddea8-939b-4b83-a340-a685226666cc");
        private static readonly Guid IidD3d11Texture2D = new Guid("6f15aaf2-d208-4e89-9ab4-489535d34f9c");

        private static readonly Dictionary<string, string> CaptureAliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["auto"] = "auto",
            ["dxgi"] = "dxgi",
            ["gdi"] = "gdi",
            ["bitblt"] = "gdi"
        };

        private readonly Func<int>? selectMonitorIndex;
        private readonly DesktopFrameCache dxgi;
        private readonly object captureGate = new object();
        private bool disposed;

        public DirectScreenCapture() : this(null) { }

        internal DirectScreenCapture(Func<int>? selectMonitorIndex)
        {
            this.selectMonitorIndex = selectMonitorIndex;
            dxgi = new DesktopFrameCache(ReadDisplayTopology, () => new DxgiSession(ResolveTargetMonitorHandle()));
        }

        public void Dispose()
        {
            lock (captureGate)
            {
                disposed = true;
                dxgi.Dispose();
            }
        }

        public static bool IsSupported => RuntimeInformation.IsOSPlatform(OSPlatform.Windows);

        public static string[] SupportedCaptures => IsSupported ? new[] { "dxgi", "gdi" } : Array.Empty<string>();

        public static string NormalizeMode(string? capture)
        {
            string raw = string.IsNullOrWhiteSpace(capture) ? "auto" : capture!.Trim();
            if (!CaptureAliases.TryGetValue(raw, out string? normalized))
                throw new ArgumentException("不支持的抓屏方式：" + raw);
            return normalized;
        }

        public static int NormalizeQuality(int quality)
        {
            int effective = quality == 0 ? DefaultQuality : quality;
            if (effective < 1 || effective > 100)
                throw new ArgumentException("JPEG 画质必须为 1–100");
            return effective;
        }

        public CapturedFrame Capture(string? capture, int quality)
        {
            lock (captureGate)
            {
                if (disposed) throw new ObjectDisposedException(nameof(DirectScreenCapture));
#if !SECURE_CAPTURE_WORKER
                string mode = NormalizeMode(capture);
                int effectiveQuality = NormalizeQuality(quality);
                if (IsSupported && NeedsSecureCapture()) return SecureCaptureClient.Capture(mode, effectiveQuality);
                try { return CaptureDirect(mode, effectiveQuality); }
                catch (Exception) when (IsSupported && NeedsSecureCapture()) { return SecureCaptureClient.Capture(mode, effectiveQuality); }
#else
                return CaptureDirect(capture, quality);
#endif
            }
        }

        private CapturedFrame CaptureDirect(string? capture, int quality)
        {
                return CaptureWith(capture, quality, new Dictionary<string, Func<int, CapturedFrame>>
                {
                    ["dxgi"] = CaptureDxgi,
                    ["gdi"] = CaptureGdi
                }, IsSupported);
        }

#if !SECURE_CAPTURE_WORKER
        private static bool NeedsSecureCapture()
        {
            try { string name = InputDesktop.ReadName(); InputDesktop.EnsureThreadOnInputDesktop(name); return false; }
            catch (Win32Exception) { return true; }
            catch (InvalidOperationException) { return true; }
        }
#endif

        internal static CapturedFrame CaptureWith(string? capture, int quality, IReadOnlyDictionary<string, Func<int, CapturedFrame>> backends, bool windowsPlatform)
        {
            string mode = NormalizeMode(capture);
            int normalizedQuality = NormalizeQuality(quality);
            if (!windowsPlatform)
                throw new PlatformNotSupportedException("直接抓屏仅支持 Windows 交互桌面");
            if (mode != "auto")
            {
                if (!backends.TryGetValue(mode, out Func<int, CapturedFrame>? handler))
                    throw new InvalidOperationException("未找到抓屏实现：" + mode);
                return handler(normalizedQuality);
            }

            Exception? lastError = null;
            foreach (string candidate in new[] { "dxgi", "gdi" })
            {
                if (!backends.TryGetValue(candidate, out Func<int, CapturedFrame>? handler)) continue;
                try { return handler(normalizedQuality); }
                catch (Exception ex) { lastError = ex; }
            }
            throw new InvalidOperationException("直接抓屏失败：" + (lastError?.Message ?? "无可用采集方式"), lastError);
        }

        private CapturedFrame CaptureGdi(int quality) =>
            ReadGdi((dc, bitmap, width, height) => EncodeGdiPlusBitmap(quality, width, height, "gdi", () =>
            {
                CheckGdiPlus(GdipCreateBitmapFromHBITMAP(bitmap, IntPtr.Zero, out IntPtr image), "转换位图");
                return image;
            }));

        // 截图与办公模式共用同一次 BitBlt 和资源释放逻辑。像素读取前须把位图从 DC 中选出。
        private T ReadGdi<T>(Func<IntPtr,IntPtr,int,int,T> read)
        {
            string inputDesktop = InputDesktop.ReadName();
            InputDesktop.EnsureThreadOnInputDesktop(inputDesktop);
            MonitorDescriptor monitor = ResolveMonitor(SelectedMonitorIndex());
            int left = monitor.Left, top = monitor.Top, width = monitor.Width, height = monitor.Height;
            if (width <= 0 || height <= 0 || (long)width * height > MaxPixels)
                throw new InvalidOperationException("目标显示器尺寸无效");
            IntPtr screen = IntPtr.Zero, memory = IntPtr.Zero, bitmap = IntPtr.Zero, previous = IntPtr.Zero;
            try
            {
                screen = GetDC(IntPtr.Zero);
                if (screen == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                memory = CreateCompatibleDC(screen);
                if (memory == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                bitmap = CreateCompatibleBitmap(screen, width, height);
                if (bitmap == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                previous = SelectObject(memory, bitmap);
                if (previous == IntPtr.Zero || previous == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
                if (!BitBlt(memory, 0, 0, width, height, screen, left, top, SourceCopy))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                if (SelectObject(memory, previous) != bitmap) throw new Win32Exception(Marshal.GetLastWin32Error());
                previous = IntPtr.Zero;
                T frame = read(screen, bitmap, width, height);
                if (!string.Equals(inputDesktop, InputDesktop.ReadName(), StringComparison.Ordinal))
                    throw new InvalidOperationException("截图期间输入桌面已切换，请重试");
                return frame;
            }
            finally
            {
                if (previous != IntPtr.Zero && previous != new IntPtr(-1)) SelectObject(memory, previous);
                if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
                if (memory != IntPtr.Zero) DeleteDC(memory);
                if (screen != IntPtr.Zero) ReleaseDC(IntPtr.Zero, screen);
            }
        }

        private CapturedFrame CaptureDxgi(int quality)
        {
            DesktopPixels frame = dxgi.Read();
            return EncodeArea(frame, 0, 0, frame.Width, frame.Height, quality);
        }

        internal static CapturedFrame EncodeArea(DesktopPixels frame, int x, int y, int width, int height, int quality)
        {
            if (width <= 0 || height <= 0 || x < 0 || y < 0 || x > frame.Width - width || y > frame.Height - height ||
                frame.Pixels.LongLength != (long)frame.Width * frame.Height * 4)
                throw new ArgumentException("JPEG 区域越界");
            GCHandle pinned = GCHandle.Alloc(frame.Pixels, GCHandleType.Pinned);
            try
            {
                return EncodeGdiPlusBitmap(quality, width, height, "dxgi", () =>
                {
                    CheckGdiPlus(GdipCreateBitmapFromScan0(width, height, checked(frame.Width * 4), PixelFormat32bppRgb,
                        IntPtr.Add(pinned.AddrOfPinnedObject(), checked((y * frame.Width + x) * 4)), out IntPtr bitmap), "创建 DXGI 位图");
                    return bitmap;
                });
            }
            finally { pinned.Free(); }
        }

        internal static byte[] RotateDesktopPixels(byte[] pixels, int width, int height, int rotation, out int outputWidth, out int outputHeight)
        {
            if (width <= 0 || height <= 0 || (long)width * height > MaxPixels || pixels == null || pixels.Length != (long)width * height * 4)
                throw new ArgumentException("桌面像素尺寸无效");
            if (rotation < 1 || rotation > 4)
                throw new NotSupportedException("不支持的 DXGI 桌面旋转：" + rotation);
            bool swap = rotation == 2 || rotation == 4;
            outputWidth = swap ? height : width;
            outputHeight = swap ? width : height;
            if (rotation == 1) return pixels;

            byte[] result = new byte[pixels.Length];
            for (int y = 0; y < height; y++)
            {
                for (int x = 0; x < width; x++)
                {
                    int targetX, targetY;
                    switch (rotation)
                    {
                        case 2: targetX = height - 1 - y; targetY = x; break;
                        case 3: targetX = width - 1 - x; targetY = height - 1 - y; break;
                        default: targetX = y; targetY = width - 1 - x; break;
                    }
                    int src = (y * width + x) * 4;
                    int dst = (targetY * outputWidth + targetX) * 4;
                    result[dst] = pixels[src];
                    result[dst + 1] = pixels[src + 1];
                    result[dst + 2] = pixels[src + 2];
                    result[dst + 3] = pixels[src + 3];
                }
            }
            return result;
        }

        private static CapturedFrame EncodeGdiPlusBitmap(int quality, int width, int height, string captureName, Func<IntPtr> createBitmap)
        {
            IntPtr token = IntPtr.Zero, image = IntPtr.Zero, qualityMemory = IntPtr.Zero, parameterMemory = IntPtr.Zero, streamPtr = IntPtr.Zero, hGlobal = IntPtr.Zero;
            try
            {
                var input = new StartupInput { Version = 1 };
                CheckGdiPlus(GdiplusStartup(out token, ref input, IntPtr.Zero), "GDI+ 初始化");
                image = createBitmap();
                qualityMemory = Marshal.AllocHGlobal(sizeof(int));
                Marshal.WriteInt32(qualityMemory, quality);
                var parameters = new EncoderParameters
                {
                    Count = 1,
                    Parameter = new EncoderParameter { Guid = QualityGuid, NumberOfValues = 1, Type = 4, Value = qualityMemory }
                };
                parameterMemory = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(EncoderParameters)));
                Marshal.StructureToPtr(parameters, parameterMemory, false);
                ThrowOnHr(CreateStreamOnHGlobal(IntPtr.Zero, true, out streamPtr), "创建内存流");
                Guid encoder = JpegEncoder;
                CheckGdiPlus(GdipSaveImageToStream(image, streamPtr, ref encoder, parameterMemory), "编码 JPEG");
                ThrowOnHr(GetHGlobalFromStream(streamPtr, out hGlobal), "读取内存流句柄");
                ulong rawSize = GlobalSize(hGlobal).ToUInt64();
                if (rawSize == 0 || rawSize > 32 * 1024 * 1024)
                    throw new InvalidDataException("JPEG 输出大小超出限制");
                int length = (int)rawSize;
                byte[] jpeg = new byte[length];
                IntPtr locked = GlobalLock(hGlobal);
                if (locked == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                try { Marshal.Copy(locked, jpeg, 0, length); }
                finally { GlobalUnlock(hGlobal); }
                return new CapturedFrame(jpeg, width, height, captureName);
            }
            finally
            {
                if (image != IntPtr.Zero) GdipDisposeImage(image);
                if (token != IntPtr.Zero) GdiplusShutdown(token);
                if (parameterMemory != IntPtr.Zero) Marshal.FreeHGlobal(parameterMemory);
                if (qualityMemory != IntPtr.Zero) Marshal.FreeHGlobal(qualityMemory);
                ReleaseCom(ref streamPtr);
            }
        }

        private static TDelegate GetComSlot<TDelegate>(IntPtr comPtr, int slot) where TDelegate : class
        {
            IntPtr vtable = Marshal.ReadIntPtr(comPtr);
            IntPtr method = Marshal.ReadIntPtr(vtable, slot * IntPtr.Size);
            return Marshal.GetDelegateForFunctionPointer<TDelegate>(method);
        }

        private static int ComQueryInterface(IntPtr comPtr, ref Guid iid, out IntPtr result)
        {
            return GetComSlot<ComQueryInterfaceDelegate>(comPtr, 0)(comPtr, ref iid, out result);
        }

        private static void ReleaseCom(ref IntPtr comPtr)
        {
            if (comPtr == IntPtr.Zero) return;
            IntPtr current = comPtr;
            comPtr = IntPtr.Zero;
            try { GetComSlot<ComReleaseDelegate>(current, 2)(current); } catch { }
        }

        private static void ThrowOnHr(int hr, string operation)
        {
            if (hr < 0)
                throw new COMException(operation + "失败：0x" + hr.ToString("X8"), hr);
        }

        private static void CheckGdiPlus(int status, string operation)
        {
            if (status != 0)
                throw new InvalidOperationException(operation + "失败，GDI+ 状态 " + status);
        }

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int ComQueryInterfaceDelegate(IntPtr self, ref Guid riid, out IntPtr ppvObject);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate uint ComReleaseDelegate(IntPtr self);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int DxgiGetAdapterDelegate(IntPtr self, out IntPtr adapter);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int DxgiEnumOutputsDelegate(IntPtr self, uint index, out IntPtr output);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int DxgiDuplicateOutputDelegate(IntPtr self, IntPtr device, out IntPtr duplication);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate void DxgiGetDuplicationDescDelegate(IntPtr self, out DxgiOutduplDesc desc);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int DxgiAcquireNextFrameDelegate(IntPtr self, uint timeoutMs, out DxgiOutduplFrameInfo frameInfo, out IntPtr desktopResource);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int DxgiReleaseFrameDelegate(IntPtr self);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate void D3d11TextureGetDescDelegate(IntPtr self, out D3d11Texture2DDesc desc);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int D3d11CreateTexture2DDelegate(IntPtr self, ref D3d11Texture2DDesc desc, IntPtr initialData, out IntPtr texture);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate void D3d11CopyResourceDelegate(IntPtr self, IntPtr dstResource, IntPtr srcResource);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate int D3d11MapDelegate(IntPtr self, IntPtr resource, uint subresource, uint mapType, uint mapFlags, out D3d11MappedSubresource mapped);

        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        private delegate void D3d11UnmapDelegate(IntPtr self, IntPtr resource, uint subresource);

        [StructLayout(LayoutKind.Sequential)]
        private struct StartupInput { public uint Version; public IntPtr Callback; public int SuppressBackgroundThread; public int SuppressExternalCodecs; }

        [StructLayout(LayoutKind.Sequential)]
        private struct EncoderParameter { public Guid Guid; public uint NumberOfValues; public uint Type; public IntPtr Value; }

        [StructLayout(LayoutKind.Sequential)]
        private struct EncoderParameters { public uint Count; public EncoderParameter Parameter; }

        [StructLayout(LayoutKind.Sequential)]
        private struct DxgiOutduplFrameInfo
        {
            public long LastPresentTime;
            public long LastMouseUpdateTime;
            public uint AccumulatedFrames;
            public int RectsCoalesced;
            public int ProtectedContentMaskedOut;
            public int PointerX;
            public int PointerY;
            public int PointerVisible;
            public uint TotalMetadataBufferSize;
            public uint PointerShapeBufferSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct DxgiOutduplDesc
        {
            public uint Width, Height, RefreshNumerator, RefreshDenominator, Format, ScanlineOrdering, Scaling;
            public int Rotation;
            public int DesktopImageInSystemMemory;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct D3d11Texture2DDesc
        {
            public uint Width;
            public uint Height;
            public uint MipLevels;
            public uint ArraySize;
            public uint Format;
            public uint SampleCount;
            public uint SampleQuality;
            public uint Usage;
            public uint BindFlags;
            public uint CpuAccessFlags;
            public uint MiscFlags;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct D3d11MappedSubresource
        {
            public IntPtr pData;
            public uint RowPitch;
            public uint DepthPitch;
        }

        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr GetDC(IntPtr window);
        [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int width, int height);
        [DllImport("gdi32.dll", SetLastError = true)] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool BitBlt(IntPtr dest, int x, int y, int width, int height, IntPtr source, int sourceX, int sourceY, int operation);
        [DllImport("gdi32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdiplus.dll")] private static extern int GdiplusStartup(out IntPtr token, ref StartupInput input, IntPtr output);
        [DllImport("gdiplus.dll")] private static extern void GdiplusShutdown(IntPtr token);
        [DllImport("gdiplus.dll")] private static extern int GdipCreateBitmapFromHBITMAP(IntPtr bitmap, IntPtr palette, out IntPtr image);
        [DllImport("gdiplus.dll")] private static extern int GdipCreateBitmapFromScan0(int width, int height, int stride, int format, IntPtr scan0, out IntPtr bitmap);
        [DllImport("gdiplus.dll")] private static extern int GdipSaveImageToStream(IntPtr image, IntPtr stream, ref Guid encoder, IntPtr parameters);
        [DllImport("gdiplus.dll")] private static extern int GdipDisposeImage(IntPtr image);
        [DllImport("ole32.dll")] private static extern int CreateStreamOnHGlobal(IntPtr hGlobal, [MarshalAs(UnmanagedType.Bool)] bool fDeleteOnRelease, out IntPtr ppstm);
        [DllImport("ole32.dll")] private static extern int GetHGlobalFromStream(IntPtr pstm, out IntPtr phglobal);
        [DllImport("kernel32.dll")] private static extern UIntPtr GlobalSize(IntPtr hMem);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr GlobalLock(IntPtr hMem);
        [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GlobalUnlock(IntPtr hMem);
        [DllImport("d3d11.dll")] private static extern int D3D11CreateDevice(IntPtr adapter, uint driverType, IntPtr software, uint flags, IntPtr featureLevels, uint featureLevelCount, uint sdkVersion, out IntPtr device, out uint featureLevel, out IntPtr immediateContext);
    }
}
