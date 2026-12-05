using System.Runtime.InteropServices;

namespace VirtualDesktopClient.Enhancement;

/// <summary>对应用户本机固定摘要 DLL 的 33 参数 Cdecl ABI；不调用驱动或系统设置接口。</summary>
internal sealed class LosslessNative : IDisposable
{
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    internal delegate void StatusCallback(int status, nint hwnd, int iw, int ih, int ow, int oh,
        [MarshalAs(UnmanagedType.I1)] bool resized, float scale, int error);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    [return: MarshalAs(UnmanagedType.I1)]
    private delegate bool InitFunction([MarshalAs(UnmanagedType.FunctionPtr)] StatusCallback callback);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    [return: MarshalAs(UnmanagedType.I1)]
    private delegate bool ActivateFunction(nint hwnd);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void UnInitFunction();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void SettingsFunction(int mode, int fit, int type, int subtype, float factor,
        [MarshalAs(UnmanagedType.I1)] bool resize, int sharpness, [MarshalAs(UnmanagedType.I1)] bool vrs,
        int fg, int size, int fgMode, float multiplier, float target, int flow,
        [MarshalAs(UnmanagedType.I1)] bool clip, [MarshalAs(UnmanagedType.I1)] bool sensitivity,
        [MarshalAs(UnmanagedType.I1)] bool hide, [MarshalAs(UnmanagedType.I1)] bool cursor,
        int sync, int latency, [MarshalAs(UnmanagedType.I1)] bool gsync, [MarshalAs(UnmanagedType.I1)] bool hdr,
        int capture, int queue, [MarshalAs(UnmanagedType.I1)] bool fps, int gpu, int display,
        int left, int top, int right, int bottom, [MarshalAs(UnmanagedType.I1)] bool multi, int setup);
    private readonly nint library;
    private readonly StatusCallback callback;
    private readonly UnInitFunction uninit;
    private readonly ActivateFunction activate;
    private readonly SettingsFunction settings;
    private bool initialized;

    public LosslessNative(string path, StatusCallback callback)
    {
        this.callback = callback;
        library = NativeLibrary.Load(path);
        try
        {
            uninit = Export<UnInitFunction>("UnInit");
            activate = Export<ActivateFunction>("Activate");
            settings = Export<SettingsFunction>("ApplySettings");
            initialized = Export<InitFunction>("Init")(this.callback);
            if (!initialized) throw new InvalidOperationException("Lossless Init 返回失败");
        }
        catch { NativeLibrary.Free(library); throw; }
    }
    private T Export<T>(string name) where T : Delegate => Marshal.GetDelegateForFunctionPointer<T>(NativeLibrary.GetExport(library, name));

    public void Start(nint window, EnhancementOptions options)
    {
        int scaling = options.Upscale switch { "ls1" => 1, "fsr" => 2, _ => 0 };
        settings(0, 0, scaling, 0, 1.5f, false, scaling == 1 ? 1 : 5, false,
            options.FrameGeneration ? 1 : 0, 0, 0, 2, 0, 100,
            options.ClipCursor, false, false, false, 1, 3, false, false,
            options.Capture == "wgc" ? 1 : 0, 1, options.DrawFps, 0, 0,
            options.Left, options.Top, options.Right, options.Bottom, false, 0);
        if (!activate(window)) throw new InvalidOperationException("Lossless Activate 返回失败");
    }
    public void Dispose()
    {
        if (!initialized) return;
        initialized = false;
        uninit();
        GC.KeepAlive(callback);
        NativeLibrary.Free(library);
    }
}
