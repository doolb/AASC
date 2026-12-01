using System;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>可选的插件到宿主能力。仅交换配置、共享句柄和有码流上限的数据，不传厂商对象。</summary>
    public interface IPluginVideoEncoder
    {
        VideoEncoderCapabilities GetEncoderCapabilities();
        IPluginVideoEncoderSession CreateEncoder(VideoEncoderConfiguration configuration);
    }
    public interface IPluginVideoEncoderSession : IDisposable
    {
        VideoEncoderPacket Encode(VideoEncoderInput input);
    }
    [Serializable]
    public sealed class VideoEncoderCapabilities
    {
        public int Version { get; set; } = 1;
        public string Name { get; set; } = "";
        public string Backend { get; set; } = "";
        public bool H264 { get; set; }
        public bool AllIntra { get; set; }
        public bool RateControl { get; set; }
        public int MaxPixels { get; set; }
    }
    [Serializable]
    public sealed class VideoEncoderConfiguration
    {
        public int Width { get; set; }
        public int Height { get; set; }
        public long AdapterLuid { get; set; }
        public int Qp { get; set; } = 26;
    }
    [Serializable]
    public sealed class VideoEncoderInput
    {
        /// <summary>同进程D3D11共享BGRA纹理句柄；生产者完成后ReleaseSync(0)，插件AcquireSync(0)。宿主保持纹理存活至Encode返回。</summary>
        public long SharedTextureHandle { get; set; }
        public long Timestamp { get; set; }
        public bool ForceKeyFrame { get; set; }
    }
    [Serializable]
    public sealed class VideoEncoderPacket
    {
        public byte[] AnnexB { get; set; } = Array.Empty<byte>();
        public long Timestamp { get; set; }
        public bool KeyFrame { get; set; }
        public double EncodeMilliseconds { get; set; }
    }
}
