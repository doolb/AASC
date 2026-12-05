using System.Runtime.InteropServices;
using Vortice.Direct3D11;

namespace VirtualDesktopClient.Media;

/// <summary>LS1 的原始画面和重建纹理均属于播放器的 D3D11 设备。</summary>
internal sealed class NativeLs1Scaling : IDisposable
{
    private nint instance;

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl, CharSet = CharSet.Unicode)]
    private static extern int aasc_ls1_create(nint device, nint context, string directory, nint source,
        uint width, uint height, uint variant, int performance, out nint result);

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int aasc_ls1_process(nint scaler, out nint output);

    [DllImport("aasc-lsfg-native.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern void aasc_ls1_destroy(nint scaler);

    public NativeLs1Scaling(ID3D11Device device, ID3D11DeviceContext context, string directory,
        ID3D11Texture2D source, int width, int height)
    {
        // 标准模式使用默认档位；资源清单可提前从用户文件中提取。
        foreach (int id in new[] { 146, 147, 148, 149 })
        {
            if (!File.Exists(Path.Combine(directory, $"{id}.dxbc")))
                throw new InvalidOperationException($"缺少 LS1 资源 {id}.dxbc");
        }
        int result = aasc_ls1_create(device.NativePointer, context.NativePointer, directory, source.NativePointer,
            checked((uint)width), checked((uint)height), 0, 0, out instance);
        if (result != 0 || instance == 0) throw new InvalidOperationException($"LS1 初始化失败（{result}）");
    }

    public ID3D11Texture2D Process()
    {
        int result = aasc_ls1_process(instance, out nint output);
        if (result != 0 || output == 0) throw new InvalidOperationException($"LS1 计算失败（{result}）");
        return NativeFrameGeneration.Retain(output);
    }

    public void Dispose()
    {
        nint old = instance;
        instance = 0;
        if (old != 0) aasc_ls1_destroy(old);
    }
}
