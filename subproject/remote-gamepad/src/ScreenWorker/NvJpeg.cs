using System.Runtime.InteropServices;

internal static class NvJpeg
{
    // 此路径执行 CUDA 编码；BGRA 转 BGR 并上传显存，不声称零拷贝或专用 JPEG 硬件编码。
    public static bool Probe()
    {
        try
        {
            // 实际编码一张小图，避免仅因 DLL 存在就把 GPU 声明为可用。
            byte[] jpeg = Encode(new byte[16 * 16 * 4], 16, 16, 75);
            return jpeg.Length >= 4 && jpeg[0] == 0xff && jpeg[1] == 0xd8 && jpeg[^2] == 0xff && jpeg[^1] == 0xd9;
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException or BadImageFormatException or InvalidOperationException) { return false; }
    }
    public static byte[] Encode(byte[] bgra, int width, int height, int quality)
    {
        IntPtr handle=IntPtr.Zero, state=IntPtr.Zero, parameters=IntPtr.Zero, device=IntPtr.Zero, output=IntPtr.Zero;
        try
        {
            var pixels = new byte[checked(width * height * 3)];
            for (int i=0, j=0; i<bgra.Length; i+=4) { pixels[j++]=bgra[i]; pixels[j++]=bgra[i+1]; pixels[j++]=bgra[i+2]; }
            Check(cudaGetDeviceCount(out int count), "CUDA 设备检测"); if (count < 1) throw new InvalidOperationException("没有可用 NVIDIA CUDA 设备");
            Check(nvjpegCreateSimple(out handle), "nvJPEG 初始化");
            Check(nvjpegEncoderStateCreate(handle, out state, IntPtr.Zero), "编码器状态");
            Check(nvjpegEncoderParamsCreate(handle, out parameters, IntPtr.Zero), "编码器参数");
            Check(nvjpegEncoderParamsSetQuality(parameters, quality, IntPtr.Zero), "设置画质");
            Check(cudaMalloc(out device, (nuint)pixels.Length), "分配显存");
            Check(cudaMemcpy(device, pixels, (nuint)pixels.Length, 1), "上传图像");
            var image = new NvImage { C0=device, P0=(nuint)(width*3) };
            Check(nvjpegEncodeImage(handle, state, parameters, ref image, 6, width, height, IntPtr.Zero), "GPU JPEG 编码");
            nuint length=0; Check(nvjpegEncodeRetrieveBitstream(handle, state, IntPtr.Zero, ref length, IntPtr.Zero), "获取 JPEG 长度");
            Check(cudaDeviceSynchronize(), "等待 GPU 编码");
            if (length < 4 || length > 32*1024*1024) throw new InvalidOperationException("GPU JPEG 长度无效");
            output=Marshal.AllocHGlobal((int)length);
            Check(nvjpegEncodeRetrieveBitstream(handle, state, output, ref length, IntPtr.Zero), "读取 JPEG");
            Check(cudaDeviceSynchronize(), "等待读取 JPEG");
            var bytes=new byte[(int)length]; Marshal.Copy(output,bytes,0,bytes.Length); return bytes;
        }
        catch (DllNotFoundException ex) { throw new InvalidOperationException("缺少 NVIDIA CUDA 12 或 nvJPEG 运行库", ex); }
        catch (EntryPointNotFoundException ex) { throw new InvalidOperationException("NVIDIA CUDA 或 nvJPEG 版本不兼容", ex); }
        finally
        {
            if (output != IntPtr.Zero) Marshal.FreeHGlobal(output);
            if (device != IntPtr.Zero) cudaFree(device);
            if (parameters != IntPtr.Zero) nvjpegEncoderParamsDestroy(parameters);
            if (state != IntPtr.Zero) nvjpegEncoderStateDestroy(state);
            if (handle != IntPtr.Zero) nvjpegDestroy(handle);
        }
    }
    private static void Check(int status, string operation) { if (status != 0) throw new InvalidOperationException($"{operation}失败，状态 {status}"); }
    [StructLayout(LayoutKind.Sequential)] private struct NvImage { public IntPtr C0,C1,C2,C3; public nuint P0,P1,P2,P3; }
    [DllImport("cudart64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int cudaGetDeviceCount(out int count);
    [DllImport("cudart64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int cudaMalloc(out IntPtr device, nuint size);
    [DllImport("cudart64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int cudaMemcpy(IntPtr dst, byte[] src, nuint size, int kind);
    [DllImport("cudart64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int cudaFree(IntPtr device);
    [DllImport("cudart64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int cudaDeviceSynchronize();
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegCreateSimple(out IntPtr handle);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegDestroy(IntPtr handle);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegEncoderStateCreate(IntPtr handle, out IntPtr state, IntPtr stream);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegEncoderStateDestroy(IntPtr state);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegEncoderParamsCreate(IntPtr handle, out IntPtr parameters, IntPtr stream);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegEncoderParamsDestroy(IntPtr parameters);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegEncoderParamsSetQuality(IntPtr parameters, int quality, IntPtr stream);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegEncodeImage(IntPtr handle, IntPtr state, IntPtr parameters, ref NvImage image, int format, int width, int height, IntPtr stream);
    [DllImport("nvjpeg64_12.dll", CallingConvention=CallingConvention.Cdecl)] private static extern int nvjpegEncodeRetrieveBitstream(IntPtr handle, IntPtr state, IntPtr data, ref nuint length, IntPtr stream);
}
