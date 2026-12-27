using System.Buffers.Binary;
using System.Runtime.InteropServices;
using NAudio.Wave;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Platform;

namespace ServerTests;

internal static partial class Suite
{
    // 用物理像素样例验证换算，不依赖当前测试机的分辨率，也不调用任何系统输入接口。
    private static void VirtualCoordinates()
    {
        int checkedPixels = 0;
        foreach ((int start, int width) in new[] { (-2560, 4480), (-1080, 3240), (0, 3840), (-3440, 8560), (-7680, 15360) })
        {
            Check(DesktopScreen.VirtualAxis(start - 1, start, width) == 0 &&
                DesktopScreen.VirtualAxis(start + width, start, width) == 65535, "虚拟桌面边界");
            for (int at = 0; at < width; at++)
            {
                int position = DesktopScreen.VirtualAxis(start + at, start, width);
                Check((long)position * width / 65536 == at, "逐像素回算");
                checkedPixels++;
            }
        }
        DesktopScreen left = new(-2560, -360, 2560, 1440, false);
        Check(left.Point(0, 0) == (-2560, -360) && left.Point(1, 1) == (-1, 1079), "负原点副屏两角");
        Check(DesktopScreen.VirtualAxis(-1, -2560, 4480) < DesktopScreen.VirtualAxis(0, -2560, 4480), "跨屏相邻像素");
        Console.WriteLine($"通过  D27 虚拟桌面坐标、负原点、跨屏边界及 {checkedPixels} 个像素");
    }

    private static async Task ConversionTestsAsync()
    {
        VirtualCoordinates();
        PlaybackConverter stereo = new(new WaveFormat(48000, 16, 2));
        byte[] original = [0, 128, 255, 127, 0, 0, 1, 0];
        Check(stereo.ConvertFrame(original).SequenceEqual(original), "原生双声道透传");
        Reject(() => stereo.ConvertFrame([1]), "截断音频帧");
        Reject(() => new PlaybackConverter(new WaveFormat(48000, 8, 2)), "未支持的低位深");
        PlaybackConverter mono = new(new WaveFormat(48000, 24, 1));
        Check(mono.ConvertFrame([0, 0, 128, 255, 255, 127]).SequenceEqual(
            new byte[] { 0, 128, 0, 128, 255, 127, 255, 127 }), "单声道 24 位符号扩展及左右声道");
        PlaybackConverter high = new(new WaveFormat(48000, 32, 2));
        Check(high.ConvertFrame([0, 0, 0, 128, 255, 255, 255, 127]).SequenceEqual(original.Take(4)), "32 位 PCM");
        PlaybackConverter floating = new(WaveFormat.CreateIeeeFloatWaveFormat(48000, 2));
        byte[] invalid = new byte[16];
        BinaryPrimitives.WriteSingleLittleEndian(invalid, float.NaN);
        BinaryPrimitives.WriteSingleLittleEndian(invalid.AsSpan(4), float.PositiveInfinity);
        BinaryPrimitives.WriteSingleLittleEndian(invalid.AsSpan(8), -2f);
        BinaryPrimitives.WriteSingleLittleEndian(invalid.AsSpan(12), 2f);
        Check(floating.ConvertFrame(invalid).SequenceEqual(new byte[] { 0, 0, 0, 0, 0, 128, 255, 127 }), "浮点非数与过载削峰");
        PlaybackConverter surround = new(new WaveFormatExtensible(48000, 32, 6));
        byte[] center = new byte[24];
        BinaryPrimitives.WriteSingleLittleEndian(center.AsSpan(8), 1f);
        byte[] mix = surround.ConvertFrame(center);
        Check(BinaryPrimitives.ReadInt16LittleEndian(mix) is > 1000 and < 20000 &&
            mix.AsSpan(0, 2).SequenceEqual(mix.AsSpan(2)), "5.1 中置人声混入前方双声道");

        foreach (int rate in new[] { 44100, 96000, 192000 })
        {
            WaveFormat format = WaveFormat.CreateIeeeFloatWaveFormat(rate, 2);
            int size = rate / 50 * format.BlockAlign;
            byte[] input = new byte[size * 10];
            // 连续锯齿测试信号覆盖正负采样，完全在内存处理，不请求真实设备。
            for (int i = 0; i < input.Length; i += 4)
                BinaryPrimitives.WriteSingleLittleEndian(input.AsSpan(i), (i % 1024 - 512) / 600f);
            PlaybackConverter chunks = new(format);
            byte[] expected = new PlaybackConverter(format).ConvertFrame(input);
            byte[] output = input.Chunk(size).SelectMany(chunks.ConvertFrame).ToArray();
            Check(output.Length == expected.Length && output.Length is >= 38380 and <= 38420, "重采样时长 " + rate);
            short[] left = MemoryMarshal.Cast<byte, short>(expected).ToArray();
            short[] right = MemoryMarshal.Cast<byte, short>(output).ToArray();
            Check(right.Any(n => n > 1000) && left.Zip(right).All(p => Math.Abs(p.First - p.Second) <= 2),
                "重采样分块边界应连续 " + rate);
        }
        Console.WriteLine("通过  D19 回环音频 16/24/32 位、浮点、单声道、5.1 与 44.1/48/96/192 kHz 分块转换");

        new DesktopOptions { Encoder = "auto" }.Validate();
        List<string> received = [];
        await DesktopCapture.ChooseAsync(["h264_nvenc", "libx264"], async (backend, emit) =>
        {
            await emit([1], false);
            if (backend == "h264_nvenc") throw new IOException("simulated_encoder_unavailable");
            await emit([2], true);
            await emit([3], true);
        }, (backend, data, frame) =>
        {
            received.Add(backend + "-" + data[0]);
            return Task.CompletedTask;
        }, CancellationToken.None);
        Check(received.SequenceEqual(["libx264-1", "libx264-2", "libx264-3"]), "硬编码不可用时初始化片段不能进入后续流");
        int attempts = 0;
        bool failed = false;
        try
        {
            await DesktopCapture.ChooseAsync(["h264_nvenc", "libx264"], async (_, emit) =>
            {
                attempts++;
                await emit([1], true);
                throw new IOException("simulated_capture_lost");
            }, (_, _, _) => Task.CompletedTask, CancellationToken.None);
        }
        catch (IOException) { failed = true; }
        Check(failed && attempts == 1, "首帧之后禁止跨编码器拼流");
        Console.WriteLine("通过  D20 自动编码回退、首帧提交边界与中途故障隔离");
        await DoctorRetryAsync();
        if (OperatingSystem.IsLinux()) await LocalPipesAsync();
    }

    private static async Task DoctorRetryAsync()
    {
        List<string> flags = [];
        DesktopDoctor.ToolProbe probe = new((flag, token) =>
        {
            flags.Add(flag);
            return flags.Count == 2 ? Task.FromResult<byte[]>([1]) :
                Task.FromException<byte[]>(new LocalProcess.ToolTimeoutException());
        });
        Check((await probe.QueryAsync("-devices", default)).Single() == 1, "冷启动超时后补查");
        try
        {
            await probe.QueryAsync("-encoders", default);
            throw new Exception("未报告再次超时");
        }
        catch (LocalProcess.ToolTimeoutException) { }
        Check(flags.SequenceEqual(["-devices", "-devices", "-encoders"]), "所有列表只能共用一次重试");
        using CancellationTokenSource cancel = new();
        int attempts = 0;
        DesktopDoctor.ToolProbe stopped = new((flag, token) =>
        {
            attempts++;
            cancel.Cancel();
            throw new LocalProcess.ToolTimeoutException();
        });
        try
        {
            await stopped.QueryAsync("-muxers", cancel.Token);
            throw new Exception("忽略了调用者取消");
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        Check(attempts == 1, "用户取消后不得重试");
        Console.WriteLine("通过  D25 本机工具冷启动超时、重试上限与主动取消");
    }

    private static async Task LocalPipesAsync()
    {
        byte[] data = new byte[2 * 1024 * 1024];
        new Random(7).NextBytes(data);
        byte[] copy = await LocalProcess.ReadAsync("/usr/bin/cat", [], data.Length, CancellationToken.None, input: data);
        Check(copy.SequenceEqual(data), "双向大块管道未能完整回读");
        try
        {
            await LocalProcess.ReadAsync("/usr/bin/cat", [], 1024, CancellationToken.None, input: data);
            throw new Exception("未拒绝超量输出");
        }
        catch (InvalidDataException ex) when (ex.Message == "tool_output_limit") { }
        using CancellationTokenSource cancel = new(TimeSpan.FromMilliseconds(200));
        try
        {
            await LocalProcess.ReadAsync("/usr/bin/sleep", ["30"], 4096, cancel.Token);
            throw new Exception("未停止子进程");
        }
        catch (Exception ex) when (cancel.IsCancellationRequested && ex is not LocalProcess.ToolTimeoutException &&
            ex is OperationCanceledException or IOException) { }
        try
        {
            await LocalProcess.ReadAsync("/usr/bin/sleep", ["30"], 4096, default, 1);
            throw new Exception("未报告工具内部超时");
        }
        catch (LocalProcess.ToolTimeoutException) { }
        Console.WriteLine("通过  D22 采集工具双向大块管道、输出上限、超时与取消");
    }
}
