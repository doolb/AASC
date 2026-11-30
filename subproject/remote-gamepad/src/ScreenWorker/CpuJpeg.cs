using System.Runtime.InteropServices;

internal static class CpuJpeg
{
    public static byte[] Encode(byte[] data, int width, int height, int quality)
    {
        var handle = GCHandle.Alloc(data, GCHandleType.Pinned);
        IntPtr token = IntPtr.Zero, image = IntPtr.Zero, qualityMemory = IntPtr.Zero, parameterMemory = IntPtr.Zero;
        string path = Path.Combine(Path.GetTempPath(), $"remote-gamepad-worker-{Guid.NewGuid():N}.jpg");
        try
        {
            var startup = new StartupInput { Version = 1 };
            Check(GdiplusStartup(out token, ref startup, IntPtr.Zero), "GDI+ 初始化");
            // 桌面采集缓冲的 alpha 不保证有效，按 32 位 RGB 处理并忽略 alpha。
            Check(GdipCreateBitmapFromScan0(width, height, checked(width * 4), 0x22009, handle.AddrOfPinnedObject(), out image), "建立位图");
            qualityMemory = Marshal.AllocHGlobal(4); Marshal.WriteInt32(qualityMemory, quality);
            var parameters = new EncoderParameters { Count = 1, Parameter = new EncoderParameter { Guid = new Guid("1d5be4b5-fa4a-452d-9cdd-5db35105e7eb"), NumberOfValues = 1, Type = 4, Value = qualityMemory } };
            parameterMemory = Marshal.AllocHGlobal(Marshal.SizeOf<EncoderParameters>()); Marshal.StructureToPtr(parameters, parameterMemory, false);
            var encoder = new Guid("557cf401-1a04-11d3-9a73-0000f81ef32e");
            Check(GdipSaveImageToFile(image, path, ref encoder, parameterMemory), "JPEG 编码");
            return File.ReadAllBytes(path);
        }
        finally
        {
            if (image != IntPtr.Zero) GdipDisposeImage(image);
            if (token != IntPtr.Zero) GdiplusShutdown(token);
            if (parameterMemory != IntPtr.Zero) Marshal.FreeHGlobal(parameterMemory);
            if (qualityMemory != IntPtr.Zero) Marshal.FreeHGlobal(qualityMemory);
            handle.Free();
            try { File.Delete(path); } catch (IOException) { }
        }
    }
    private static void Check(int status, string operation) { if (status != 0) throw new InvalidOperationException($"{operation}失败，GDI+ 状态 {status}"); }
    [StructLayout(LayoutKind.Sequential)] private struct StartupInput { public uint Version; public IntPtr Callback; public int SuppressBackgroundThread; public int SuppressExternalCodecs; }
    [StructLayout(LayoutKind.Sequential)] private struct EncoderParameter { public Guid Guid; public uint NumberOfValues, Type; public IntPtr Value; }
    [StructLayout(LayoutKind.Sequential)] private struct EncoderParameters { public uint Count; public EncoderParameter Parameter; }
    [DllImport("gdiplus.dll")] private static extern int GdiplusStartup(out IntPtr token, ref StartupInput input, IntPtr output);
    [DllImport("gdiplus.dll")] private static extern void GdiplusShutdown(IntPtr token);
    [DllImport("gdiplus.dll")] private static extern int GdipCreateBitmapFromScan0(int width, int height, int stride, int format, IntPtr scan0, out IntPtr bitmap);
    [DllImport("gdiplus.dll", CharSet=CharSet.Unicode)] private static extern int GdipSaveImageToFile(IntPtr image, string path, ref Guid encoder, IntPtr parameters);
    [DllImport("gdiplus.dll")] private static extern int GdipDisposeImage(IntPtr image);
}
