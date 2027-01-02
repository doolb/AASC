namespace VirtualDesktop.Server.Config;

/// <summary>只链接原协议宿主需要的采集参数。独立服务端仍在原记录内完成校验与权限决策。</summary>
internal sealed partial record DesktopOptions
{
    public string Ffmpeg { get; init; } = "";
    public string Encoder { get; init; } = "libx264";
    public int Fps { get; init; } = 30;
    public int BitrateKbps { get; init; } = 6000;
    public int MaxWidth { get; init; } = 1920;
    // 只供链接该平台实现的原协议宿主缩短关键帧等待，默认沿用旧服务端的一秒间隔。
    internal int KeyFrameInterval { get; init; }
    // 透传采集时间戳，避免慢设备在编码阶段补出重复画面。只在调用方显式要求时启用。
    internal bool SourceTimestamps { get; init; }
    // Linux VAAPI 优先使用 GPU scale_vaapi 完成 bgr0->nv12 色彩转换与缩放，显著降低 CPU 占用。
    internal bool VaapiGpuScale { get; init; } = true;
    internal string EncoderPath => Ffmpeg != "" ? Ffmpeg : OperatingSystem.IsWindows()
        ? Path.Combine(AppContext.BaseDirectory, "ffmpeg.exe") : "/usr/bin/ffmpeg";
}
