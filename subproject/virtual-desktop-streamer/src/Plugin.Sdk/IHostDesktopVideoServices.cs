using System;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>可选的直接桌面接口；会话属于调用插件，撤销插件时同步关闭。</summary>
    public interface IHostDesktopVideoServices
    {
        bool DesktopVideoAvailable { get; }
        IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration configuration);
    }
    /// <summary>可选平台采集入口。与全帧内 GPU 插件分开声明，避免依赖帧被当成可任意丢弃的帧。</summary>
    public interface IHostPlatformVideoServices
    {
        bool PlatformVideoAvailable { get; }
        IDesktopVideoSession OpenPlatformVideo(DesktopVideoConfiguration configuration);
    }
    public interface IPluginDesktopVideoEncoder
    {
        IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration configuration);
    }
    public interface IDesktopVideoSession : IDisposable
    {
        DesktopVideoFrame? ReadFrame();
        void Configure(int targetBitrate, bool forceKeyFrame);
    }
    [Serializable]
    public sealed class DesktopVideoConfiguration
    {
        public int FrameRate { get; set; } = 30;
        public int TargetBitrate { get; set; } = 1500000;
        public int Qp { get; set; } = 26;
        // 两边为0表示原尺寸；预设可随桌面方向交换边界，自定义边界保持用户指定方向。
        public int MaxWidth { get; set; }
        public int MaxHeight { get; set; }
        public bool OrientBounds { get; set; }
    }
    [Serializable]
    public sealed class DesktopVideoFrame
    {
        public byte[] AnnexB { get; set; } = Array.Empty<byte>();
        public int Width { get; set; }
        public int Height { get; set; }
        public long Timestamp100ns { get; set; }
        public long Duration100ns { get; set; }
        public bool KeyFrame { get; set; }
        public int Generation { get; set; }
        public int Qp { get; set; }
        public double ActualBitrate { get; set; }
        public bool BudgetExceeded { get; set; }
        public double EncodeMilliseconds { get; set; }
    }
}
