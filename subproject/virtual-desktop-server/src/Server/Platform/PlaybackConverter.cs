using System.Buffers.Binary;
using NAudio.Dsp;
using NAudio.Wave;

namespace VirtualDesktop.Server.Platform;

/// <summary>WASAPI 回环保持播放设备自己的格式。软件转换不更改声卡的混音配置，也不打开录音设备。</summary>
internal sealed class PlaybackConverter
{
    private const int TargetRate = 48000;
    private readonly int rate, channels, bytesPerSample, stride;
    private readonly bool floating;
    private readonly WdlResampler? resampler;
    private float[] scratch = [];

    internal PlaybackConverter(WaveFormat format)
    {
        rate = format.SampleRate;
        channels = format.Channels;
        bytesPerSample = format.BitsPerSample / 8;
        stride = format.BlockAlign;
        WaveFormatEncoding encoding = format is WaveFormatExtensible extended
            ? extended.ToStandardWaveFormat().Encoding : format.Encoding;
        floating = encoding == WaveFormatEncoding.IeeeFloat;
        if (channels is < 1 or > 8 || rate is < 8000 or > 192000 || stride != channels * bytesPerSample ||
            encoding is not (WaveFormatEncoding.IeeeFloat or WaveFormatEncoding.Pcm) ||
            format.BitsPerSample is not (16 or 24 or 32) || floating && bytesPerSample != 4)
            throw new InvalidDataException("unsupported_playback_format");
        if (rate == TargetRate) return;
        resampler = new();
        resampler.SetMode(true, 2, false, 64, 32);
        resampler.SetFilterParms(0.693f, 0.707f);
        resampler.SetFeedMode(true);
        resampler.SetRates(rate, TargetRate);
    }

    private float Read(ReadOnlySpan<byte> sample)
    {
        if (floating)
        {
            float value = BinaryPrimitives.ReadSingleLittleEndian(sample);
            return float.IsFinite(value) ? Math.Clamp(value, -1f, 1f) : 0;
        }
        return bytesPerSample switch
        {
            2 => BinaryPrimitives.ReadInt16LittleEndian(sample) / 32768f,
            3 => ((sample[0] << 8) | (sample[1] << 16) | (sample[2] << 24)) / 2147483648f,
            _ => BinaryPrimitives.ReadInt32LittleEndian(sample) / 2147483648f
        };
    }

    private void Stereo(ReadOnlySpan<byte> data, Span<float> output)
    {
        // Windows 常用混音顺序为前左、前右、中置、低频、后左、后右、侧左、侧右。
        // 四声道没有中置和低频。避免将低频效果直接叠加到手机扬声器。
        for (int i = 0; i < output.Length; i += 2, data = data[stride..])
        {
            float left = Read(data);
            float right = channels == 1 ? left : Read(data[bytesPerSample..]);
            float gain = 1;
            if (channels is 3 or >= 5)
            {
                float center = Read(data[(2 * bytesPerSample)..]) * 0.707f;
                left += center;
                right += center;
                gain += 0.707f;
            }
            for (int channel = channels == 4 ? 2 : 4; channel < channels; channel += 2)
            {
                int other = Math.Min(channel + 1, channels - 1);
                left += Read(data[(channel * bytesPerSample)..]) * 0.5f;
                right += Read(data[(other * bytesPerSample)..]) * 0.5f;
                gain += 0.5f;
            }
            output[i] = left / gain;
            output[i + 1] = right / gain;
        }
    }

    internal byte[] ConvertFrame(byte[] data)
    {
        if (data.Length % stride != 0 || data.Length > stride * rate * 2)
            throw new InvalidDataException("invalid_playback_size");
        if (data.Length == 0 || rate == TargetRate && channels == 2 && bytesPerSample == 2) return data;
        int frames = data.Length / stride;
        int maximum = checked((int)Math.Ceiling((double)frames * TargetRate / rate)) + 128;
        if (scratch.Length < maximum * 2) scratch = new float[maximum * 2];
        if (resampler == null) Stereo(data, scratch.AsSpan(0, frames * 2));
        else
        {
            int available = resampler.ResamplePrepare(frames, 2, out float[] samples, out int offset);
            if (available < frames) throw new InvalidDataException("invalid_resampler_size");
            Stereo(data, samples.AsSpan(offset, frames * 2));
            frames = resampler.ResampleOut(scratch, 0, frames, maximum, 2);
        }
        byte[] bytes = new byte[frames * 4];
        for (int i = 0; i < frames * 2; i++)
        {
            short sample = (short)Math.Clamp(MathF.Round(scratch[i] * 32768), short.MinValue, short.MaxValue);
            BinaryPrimitives.WriteInt16LittleEndian(bytes.AsSpan(i * 2), sample);
        }
        return bytes;
    }
}
