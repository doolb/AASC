using System.Runtime.InteropServices;
using Concentus;
using Concentus.Enums;

namespace VirtualDesktop.Server.Platform;

/// <summary>WASAPI 回调块长度不固定，先按 48 kHz 双声道拼成完整的 20 ms 帧。每会话独立编解码状态。</summary>
internal sealed class DesktopAudioEncoder : IDisposable
{
    private readonly IOpusEncoder encoder;
    private readonly byte[] pcm = new byte[3840], encoded = new byte[1275];
    private int used;
    internal DesktopAudioEncoder(int bitrate)
    {
        OpusCodecFactory.AttemptToUseNativeLibrary = false;
        encoder = OpusCodecFactory.CreateEncoder(48000, 2, OpusApplication.OPUS_APPLICATION_RESTRICTED_LOWDELAY);
        encoder.Bitrate = Math.Clamp(bitrate, 32000, 128000);
        encoder.Complexity = 5;
        encoder.UseVBR = true;
    }

    internal async Task WriteAsync(byte[] bytes, Func<byte[], Task> deliver)
    {
        int offset = 0;
        while (offset < bytes.Length)
        {
            int count = Math.Min(pcm.Length - used, bytes.Length - offset);
            bytes.AsSpan(offset, count).CopyTo(pcm.AsSpan(used));
            offset += count;
            used += count;
            if (used != pcm.Length) continue;
            int n = encoder.Encode(MemoryMarshal.Cast<byte, short>(pcm), 960, encoded, encoded.Length);
            if (n < 1 || n > encoded.Length) throw new IOException("audio_encode_failed");
            used = 0;
            await deliver(encoded[..n]);
        }
    }

    public void Dispose() => (encoder as IDisposable)?.Dispose();
}
