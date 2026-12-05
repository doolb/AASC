using System.Security.Cryptography;

namespace VirtualDesktopClient.Enhancement;

/// <summary>仅接入已核对 ABI 的本地版本；增强必须由用户显式启动。</summary>
public sealed record EnhancementOptions
{
    public string DllPath { get; init; } = "";
    public string Upscale { get; init; } = "off";
    public bool FrameGeneration { get; init; }
    public string Capture { get; init; } = "dxgi";
    public bool DrawFps { get; init; } = true;
    public bool ClipCursor { get; init; } = true;
    public int Left { get; init; }
    public int Top { get; init; }
    public int Right { get; init; }
    public int Bottom { get; init; }
    public const string SupportedSha256 = "fe0faeb147accab84539ac2bdcaa4eb3dec850752a336e710b85fc87477004e4";

    public void Validate()
    {
        if (Upscale is not ("off" or "ls1" or "fsr")) throw new ArgumentException("上采样只支持 off、ls1、fsr");
        if (Capture is not ("dxgi" or "wgc")) throw new ArgumentException("捕获只支持 dxgi、wgc");
        if (Upscale == "off" && !FrameGeneration) throw new ArgumentException("请至少开启一项增强");
        if (new[] { Left, Top, Right, Bottom }.Any(value => value is < 0 or > 16384)) throw new ArgumentException("裁剪范围无效");
        if (!Path.IsPathFullyQualified(DllPath) || !File.Exists(DllPath)) throw new FileNotFoundException("请选择本机 Lossless.dll", DllPath);
        using var stream = File.OpenRead(DllPath);
        if (!Convert.ToHexStringLower(SHA256.HashData(stream)).Equals(SupportedSha256, StringComparison.Ordinal))
            throw new InvalidDataException("Lossless.dll 版本未核对，已拒绝加载");
    }
}

public sealed record BridgeEvent(string Type, long Generation, string State = "", string? Error = null,
    int InputWidth = 0, int InputHeight = 0, int OutputWidth = 0, int OutputHeight = 0,
    int NativeStatus = -1, int ErrorCode = 0, float Scale = 0, long OutputWindow = 0, uint CaptureAffinity = 0);

public sealed record BridgeCommand(string Type, long Generation, string Window = "", EnhancementOptions? Options = null);
