using System;
using System.Runtime.Serialization;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>原协议编码器的可选配置能力；仅影响之后创建的主桌面会话。</summary>
    public interface IHostNativeEncoderSettings
    {
        NativeEncoderState GetNativeEncoderState();
        NativeEncoderState SetNativeComputeEnabled(bool enabled);
    }
    [Serializable, DataContract]
    public sealed class NativeEncoderState
    {
        [DataMember(Name="supported")] public bool Supported { get; set; }
        [DataMember(Name="nativeComputeEnabled")] public bool Enabled { get; set; } = false;
        [DataMember(Name="computeAvailable")] public bool Available { get; set; }
        [DataMember(Name="lastEncoder")] public string LastEncoder { get; set; } = "unknown";
        [DataMember(Name="frames")] public long Frames { get; set; }
        [DataMember(Name="meanEncodeMs")] public double MeanEncodeMs { get; set; }
        [DataMember(Name="maxEncodeMs")] public double MaxEncodeMs { get; set; }
        [DataMember(Name="fallbackReason")] public string FallbackReason { get; set; } = "";
    }
}
