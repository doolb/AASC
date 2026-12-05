using System.Runtime.InteropServices;
using Vortice.Direct3D11;
using Vortice.DXGI;

namespace VirtualDesktopClient.Media;

/// <summary>由界面线程提交、播放线程消费的不可变配置。</summary>
internal sealed record FrameGenerationRequest(string? Directory, bool FrameGeneration, bool Ls1, int TargetFps, bool FixedX2, Action<string>? Status);

/// <summary>原生帧生成器和它返回的纹理都由播放线程持有。</summary>
internal sealed class NativeFrameGeneration : IDisposable
{
    private nint instance;

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode)]
    private static extern int aasc_fg_create(nint device, nint context, string directory,
        uint width, uint height, int format, int performance, out nint result);

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int aasc_fg_advance(nint generator, nint input);

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int aasc_fg_interpolate(nint generator, float timestamp, out nint output);

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern nint aasc_fg_current(nint generator);

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void aasc_fg_destroy(nint generator);

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void aasc_fg_reset(nint generator);

    public NativeFrameGeneration(ID3D11Device device, ID3D11DeviceContext context, string directory,
        int width, int height, Format format)
    {
        for (int id = 255; id <= 302; id++)
        {
            if (!File.Exists(Path.Combine(directory, $"{id}.dxbc")))
                throw new InvalidOperationException($"缺少帧生成资源 {id}.dxbc");
        }
        int result = aasc_fg_create(device.NativePointer, context.NativePointer, directory,
            checked((uint)width), checked((uint)height), (int)format, 0, out instance);
        if (result != 0 || instance == 0) throw new InvalidOperationException($"帧生成初始化失败（{result}）");
    }

    public bool TryAdvance(ID3D11Texture2D input, out ID3D11Texture2D? current)
    {
        current = null;
        int result = aasc_fg_advance(instance, input.NativePointer);
        if (result < 0) throw new InvalidOperationException($"帧生成预处理失败（{result}）");
        if (result == 0) return false;
        nint original = aasc_fg_current(instance);
        if (original == 0) throw new InvalidOperationException("帧生成返回了无效源纹理");
        current = Retain(original);
        return true;
    }

    public ID3D11Texture2D Interpolate(float timestamp)
    {
        int result=aasc_fg_interpolate(instance,timestamp,out nint output);
        if(result!=1||output==0)throw new InvalidOperationException($"帧生成插值失败（{result}）");
        return Retain(output);
    }

    internal static ID3D11Texture2D Retain(nint texture)
    {
        Marshal.AddRef(texture);
        try { return new ID3D11Texture2D(texture); }
        catch { Marshal.Release(texture); throw; }
    }

    public void Reset() => aasc_fg_reset(instance);

    public void Dispose()
    {
        nint old = instance;
        instance = 0;
        if (old != 0) aasc_fg_destroy(old);
    }
}
