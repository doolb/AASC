using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal sealed partial class DirectScreenCapture
    {
        private const int DxgiErrorNotFound = unchecked((int)0x887A0002);

        /// <summary>主显示器及当前模式组成缓存代次；不依赖可能缓存旧结果的 DXGI 工厂。</summary>
        private static string ReadDisplayTopology()
        {
            string inputDesktop = InputDesktop.ReadName();
            InputDesktop.EnsureThreadOnInputDesktop(inputDesktop);
            IntPtr monitor = MonitorFromPoint(new NativePoint(), 1);
            MonitorInfo info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            if (!GetMonitorInfo(monitor, ref info)) throw new Win32Exception(Marshal.GetLastWin32Error());
            DisplayMode mode = new DisplayMode { Size = (ushort)Marshal.SizeOf(typeof(DisplayMode)) };
            if (!EnumDisplaySettingsEx(info.DeviceName, -1, ref mode, 0))
                throw new InvalidOperationException("无法查询主显示器当前模式");
            return string.Join("/", monitor.ToInt64(), info.DeviceName, info.Monitor.Left, info.Monitor.Top,
                info.Monitor.Right, info.Monitor.Bottom, mode.Width, mode.Height, mode.Orientation,
                mode.BitsPerPixel, mode.Frequency, inputDesktop);
        }

        /// <summary>只在截图请求中访问，持有设备/复制会话/staging；帧引用仍逐次归还。</summary>
        private sealed class DxgiSession : IDesktopFrameSource
        {
            private IntPtr device, context, duplication, staging;
            private D3d11Texture2DDesc stagingDesc;
            private int rotation;
            // 保留最近一次成功采集的类别，供实机诊断区分鼠标更新与桌面内容更新。
            internal bool LastFramePointerOnly { get; private set; }

            public DxgiSession()
            {
                IntPtr factory = IntPtr.Zero, adapter = IntPtr.Zero, output = IntPtr.Zero, output1 = IntPtr.Zero;
                try
                {
                    Guid iid = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
                    ThrowOnHr(CreateDXGIFactory1(ref iid, out factory), "创建 DXGI 工厂");
                    IntPtr primary = MonitorFromPoint(new NativePoint(), 1);
                    bool found = false;
                    for (uint adapterIndex = 0; !found; adapterIndex++)
                    {
                        int hr = GetComSlot<DxgiEnumOutputsDelegate>(factory, 12)(factory, adapterIndex, out adapter);
                        if (hr == DxgiErrorNotFound) break;
                        ThrowOnHr(hr, "枚举 DXGI 适配器");
                        for (uint outputIndex = 0; ; outputIndex++)
                        {
                            hr = GetComSlot<DxgiEnumOutputsDelegate>(adapter, 7)(adapter, outputIndex, out output);
                            if (hr == DxgiErrorNotFound) break;
                            ThrowOnHr(hr, "枚举显示输出");
                            ThrowOnHr(GetComSlot<DxgiOutputGetDescDelegate>(output, 7)(output, out OutputDesc description), "读取显示输出");
                            found = description.AttachedToDesktop != 0 && description.Monitor == primary;
                            if (found) break;
                            ReleaseCom(ref output);
                        }
                        if (!found) ReleaseCom(ref adapter);
                    }
                    if (!found) throw new InvalidOperationException("DXGI 未找到当前主显示器");
                    // 显式适配器要求 UNKNOWN 驱动类型，避免默认设备属于另一块 GPU。
                    ThrowOnHr(D3D11CreateDevice(adapter, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, D3d11SdkVersion, out device, out _, out context), "创建 D3D11 设备");
                    Guid iidOutput = IidDxgiOutput1;
                    ThrowOnHr(ComQueryInterface(output, ref iidOutput, out output1), "获取 IDXGIOutput1");
                    ThrowOnHr(GetComSlot<DxgiDuplicateOutputDelegate>(output1, 22)(output1, device, out duplication), "创建桌面复制会话");
                    GetComSlot<DxgiGetDuplicationDescDelegate>(duplication, 7)(duplication, out DxgiOutduplDesc desc);
                    rotation = desc.Rotation;
                }
                catch { Dispose(); throw; }
                finally
                {
                    ReleaseCom(ref output1);
                    ReleaseCom(ref output);
                    ReleaseCom(ref adapter);
                    ReleaseCom(ref factory);
                }
            }

            public DesktopFrameUpdate Acquire(uint timeoutMilliseconds)
            {
                IntPtr resource = IntPtr.Zero, texture = IntPtr.Zero;
                bool acquired = false;
                try
                {
                    int hr = GetComSlot<DxgiAcquireNextFrameDelegate>(duplication, 8)(duplication, timeoutMilliseconds, out DxgiOutduplFrameInfo info, out resource);
                    if (hr == DxgiErrorWaitTimeout) return new DesktopFrameUpdate(null, true);
                    ThrowOnHr(hr, "获取 DXGI 桌面帧");
                    acquired = true;
                    LastFramePointerOnly = info.LastPresentTime == 0 && info.LastMouseUpdateTime != 0;
                    // 鼠标事件不能直接代表桌面像素已经初始化。新会话在 61 上会先返回仅鼠标
                    // 事件和全黑纹理；按元数据区分更新类别，不通过黑色像素猜测画面是否有效。
                    if (info.LastPresentTime == 0 && info.AccumulatedFrames == 0 && info.TotalMetadataBufferSize == 0)
                        return new DesktopFrameUpdate(null);
                    if (resource == IntPtr.Zero) throw new InvalidOperationException("DXGI 返回空桌面资源");
                    Guid iid = IidD3d11Texture2D;
                    ThrowOnHr(ComQueryInterface(resource, ref iid, out texture), "获取桌面纹理");
                    GetComSlot<D3d11TextureGetDescDelegate>(texture, 10)(texture, out D3d11Texture2DDesc desc);
                    if (desc.Width == 0 || desc.Height == 0 || (long)desc.Width * desc.Height > MaxPixels)
                        throw new InvalidOperationException("DXGI 桌面纹理尺寸无效");
                    if (desc.Format != DxgiFormatB8G8R8A8Unorm && desc.Format != DxgiFormatB8G8R8X8Unorm)
                        throw new NotSupportedException("不支持的 DXGI 像素格式：" + desc.Format);
                    EnsureStaging(desc);
                    GetComSlot<D3d11CopyResourceDelegate>(context, 47)(context, staging, texture);
                    int width = checked((int)desc.Width), height = checked((int)desc.Height), stride = checked(width * 4);
                    byte[] pixels = new byte[checked(stride * height)];
                    ThrowOnHr(GetComSlot<D3d11MapDelegate>(context, 14)(context, staging, 0, D3d11MapRead, 0, out D3d11MappedSubresource mapped), "映射 Staging 纹理");
                    try
                    {
                        if (mapped.pData == IntPtr.Zero || mapped.RowPitch < (uint)stride)
                            throw new InvalidOperationException("DXGI 映射数据无效");
                        for (int row = 0; row < height; row++)
                            Marshal.Copy(new IntPtr(mapped.pData.ToInt64() + (long)row * mapped.RowPitch), pixels, row * stride, stride);
                    }
                    finally { GetComSlot<D3d11UnmapDelegate>(context, 15)(context, staging, 0); }
                    pixels = RotateDesktopPixels(pixels, width, height, rotation, out width, out height);
                    return new DesktopFrameUpdate(new DesktopPixels(pixels, width, height));
                }
                finally
                {
                    ReleaseCom(ref texture);
                    ReleaseCom(ref resource);
                    // ReleaseFrame 失败也表示会话不再可信，必须让上层废弃缓存并重建。
                    if (acquired) ThrowOnHr(GetComSlot<DxgiReleaseFrameDelegate>(duplication, 14)(duplication), "归还 DXGI 桌面帧");
                }
            }

            private void EnsureStaging(D3d11Texture2DDesc desc)
            {
                if (staging != IntPtr.Zero && stagingDesc.Width == desc.Width && stagingDesc.Height == desc.Height && stagingDesc.Format == desc.Format) return;
                ReleaseCom(ref staging);
                stagingDesc = new D3d11Texture2DDesc
                {
                    Width = desc.Width, Height = desc.Height, MipLevels = 1, ArraySize = 1,
                    Format = desc.Format, SampleCount = 1, Usage = D3d11UsageStaging, CpuAccessFlags = D3d11CpuAccessRead
                };
                ThrowOnHr(GetComSlot<D3d11CreateTexture2DDelegate>(device, 5)(device, ref stagingDesc, IntPtr.Zero, out staging), "创建 Staging 纹理");
            }

            public void Dispose()
            {
                ReleaseCom(ref staging);
                ReleaseCom(ref duplication);
                ReleaseCom(ref context);
                ReleaseCom(ref device);
            }
        }

        [StructLayout(LayoutKind.Sequential)] private struct NativePoint { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct MonitorInfo
        {
            public int Size;
            public NativeRect Monitor, Work;
            public uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct OutputDesc
        {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
            public NativeRect Coordinates;
            public int AttachedToDesktop, Rotation;
            public IntPtr Monitor;
        }
        // DEVMODEW 为固定 220 字节，仅声明显示指纹所需字段，避免打印机联合体的布局干扰。
        [StructLayout(LayoutKind.Explicit, Size = 220)]
        private struct DisplayMode
        {
            [FieldOffset(68)] public ushort Size;
            [FieldOffset(84)] public uint Orientation;
            [FieldOffset(168)] public uint BitsPerPixel;
            [FieldOffset(172)] public uint Width;
            [FieldOffset(176)] public uint Height;
            [FieldOffset(184)] public uint Frequency;
        }
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] private delegate int DxgiOutputGetDescDelegate(IntPtr self, out OutputDesc desc);
        [DllImport("dxgi.dll")] private static extern int CreateDXGIFactory1(ref Guid iid, out IntPtr factory);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(NativePoint point, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool EnumDisplaySettingsEx(string deviceName, int modeNumber, ref DisplayMode mode, uint flags);
    }
}
