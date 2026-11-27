using System.Buffers.Binary;
using Concentus;
using Concentus.Enums;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>按 20ms 对齐宿主 48kHz 双声道 PCM；输入块不必恰好是一帧。</summary>
internal sealed class OpusAudio : IDisposable
{
    private readonly IOpusEncoder encoder;
    private readonly byte[] pending = new byte[3840];
    private readonly short[] samples = new short[1920];
    private readonly byte[] encoded = new byte[4000];
    private int count;
    public OpusAudio(int bitrate = 128000)
    {
        // 固定受管编码，发布包不依赖机器上偶然存在的原生 Opus 库。
        OpusCodecFactory.AttemptToUseNativeLibrary = false;
        encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_RESTRICTED_LOWDELAY);
        if(bitrate<16000||bitrate>128000)throw new ArgumentOutOfRangeException(nameof(bitrate));
        encoder.Bitrate = bitrate; encoder.Complexity = 5;encoder.UseVBR=false;
    }
    public void Reset() => count = 0;
    public void Feed(ReadOnlySpan<byte> bytes, Action<byte[]> packet)
    {
        if ((bytes.Length & 3) != 0) throw new InvalidDataException("PCM 双声道样本未对齐");
        while (!bytes.IsEmpty)
        {
            int copy = Math.Min(bytes.Length, pending.Length - count);
            bytes[..copy].CopyTo(pending.AsSpan(count)); count += copy; bytes = bytes[copy..];
            if (count != pending.Length) continue;
            for (int i = 0; i < samples.Length; i++) samples[i] = BinaryPrimitives.ReadInt16LittleEndian(pending.AsSpan(i * 2));
            int length = encoder.Encode(samples, 960, encoded, encoded.Length);
            packet(encoded.AsSpan(0, length).ToArray()); count = 0;
        }
    }
    public void Dispose() => (encoder as IDisposable)?.Dispose();
}
