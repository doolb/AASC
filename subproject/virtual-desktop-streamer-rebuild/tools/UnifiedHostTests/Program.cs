using System.Buffers.Binary;
using System.IO.Hashing;
using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.VirtualDesktop.Host;
using K4os.Compression.LZ4;
using ObfN_1C02;
using ObfN_C28B;
using VirtualDesktop.Net;
using VirtualDesktop.Server.Platform;

internal static class Program
{
    private static int passed;

    internal static void Check(bool ok, string description)
    {
        if (!ok) throw new InvalidOperationException(description);
        Console.WriteLine("PASS " + description);
        passed++;
    }

    private static async Task Reject<T>(Func<Task> action, string description) where T : Exception
    {
        try { await action(); }
        catch (T) { Check(true, description); return; }
        throw new InvalidOperationException("未拒绝 " + description);
    }

    private sealed class ShortStream(byte[] source) : MemoryStream(source)
    {
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancel = default) =>
            base.ReadAsync(buffer[..Math.Min(2, buffer.Length)], cancel);
        public override int Read(Span<byte> buffer) => base.Read(buffer[..Math.Min(3, buffer.Length)]);
    }

    private static async Task TestMessage()
    {
        // 连续消息之间没有额外填充。刻意让长度、正文和下一条消息都跨多次读取。
        byte[] wire = [(byte)MessageType.ClipboardText, 0, 0, 0, 3, 42, 0, 180, (byte)MessageType.ForceKeyFrame, 0, 0, 0, 0];
        using ShortStream stream = new(wire);
        using NetMessage a = await OriginalWire.ReadControlAsync(stream, default);
        using NetMessage b = await OriginalWire.ReadControlAsync(stream, default);
        Check(a.ObfM_21470() == MessageType.ClipboardText && a.ObfM_2147A().SequenceEqual(wire.AsSpan(5, 3)),
            "控制头与正文支持短读");
        Check(b.ObfM_21470() == MessageType.ForceKeyFrame && b.ObfM_2147A().Length == 0, "下一条空正文不串包");
        await Reject<EndOfStreamException>(() => OriginalWire.ReadControlAsync(new ShortStream(wire[..3]), default), "截断控制头");
        await Reject<EndOfStreamException>(() => OriginalWire.ReadControlAsync(new ShortStream(wire[..7]), default), "截断控制正文");
        foreach (int length in new[] { -1, OriginalWire.MaximumControlPayload + 1, int.MaxValue })
        {
            BinaryPrimitives.WriteInt32BigEndian(wire.AsSpan(1), length);
            await Reject<InvalidDataException>(() => OriginalWire.ReadControlAsync(new ShortStream(wire), default), $"越界控制长度 {length}");
        }
    }

    private static byte[] Frame(int size)
    {
        byte[] payload = new byte[size];
        payload[0] = 73;
        byte[] result = new byte[12 + LZ4Codec.MaximumOutputSize(size)];
        BinaryPrimitives.WriteUInt64LittleEndian(result.AsSpan(4), XxHash3.HashToUInt64(payload));
        int length = LZ4Codec.Encode(payload, result.AsSpan(12));
        BinaryPrimitives.WriteInt32LittleEndian(result, length);
        return result[..(12 + length)];
    }

    private static async Task TestInput()
    {
        OriginalInputReader reader = new();
        foreach (int size in new[] { 4992, 4700, 4632, 3344, 312, 120 })
            Check(reader.Read(new ShortStream(Frame(size))).ObfF_14B40 == 73, $"原版 FrameData 长度 {size}");
        byte[] packet = Frame(312);
        packet[4] ^= 1;
        Task Read(byte[] data) => Task.FromResult(reader.Read(new ShortStream(data)));
        await Reject<InvalidDataException>(() => Read(packet), "拒绝错误输入校验值");
        await Reject<InvalidDataException>(() => Read(Frame(311)), "拒绝跨字段截短");
        await Reject<EndOfStreamException>(() => Read(packet[..^1]), "拒绝未读满输入帧");
        await Reject<InvalidDataException>(() => Read(new byte[12]), "拒绝空压缩帧");

        List<RemoteRequest> events = [];
        OriginalInputState decode = new(events.Add);
        DesktopScreen screen = new(-1920, 0, 1920, 1080, false);
        ObfT_3DA1 state = default;
        Span<byte> data = MemoryMarshal.AsBytes(MemoryMarshal.CreateSpan(ref state, 1));
        data[0] = 1;
        data[2] = 1;
        state.ObfF_14AC6.ObfF_14AE6 = -1920;
        state.ObfF_14AC6.ObfF_14AE7 = 1079;
        BinaryPrimitives.WriteUInt16LittleEndian(data[20..], 0xe04d);
        data[22] = 3;
        state.ObfF_14ACA.ObfF_14ABF = 213;
        state.ObfF_14ACA.ObfF_14AC4 = -1234;
        decode.Apply(state, screen);
        Check(events.Exists(item => item is { Kind: "MouseMove", X: 0, Y: 1 }) &&
            events.Exists(item => item is { Kind: "MouseDown", Code: 1 }), "负原点显示器映射与触摸按钮");
        Check(events.Exists(item => item is { Kind: "KeyDown", Code: 39 }), "扩展方向键保留 E0");
        Check(events.Exists(item => item is { Kind: "Gamepad", LeftTrigger: 213, RightY: -1234 }), "手柄扳机与有符号摇杆");
        events.Clear();
        data[22] = 1;
        decode.Apply(state, screen);
        Check(events.Count == 0, "持有状态不重复注入");
        data[22] = 3;
        decode.Apply(state, screen);
        Check(events.Count == 1 && events[0].Kind == "KeyDown", "长按重复按键");
        events.Clear();
        data.Clear();
        data[48] = data[50] = data[53] = 1;
        state.ObfF_14AC9.ObfF_14ADD = 67;
        state.ObfF_14AC9.ObfF_14AE0 = -127;
        decode.Apply(state, screen);
        Check(events.Exists(item => item is { Kind: "KeyUp", Code: 39 }) &&
            events.Exists(item => item is { Kind: "MouseUp", Code: 1 }), "消失的键鼠状态被松开");
        Check(events.Exists(item => item is { Kind: "MouseDown", Code: 3 }) &&
            events.Exists(item => item is { Kind: "MouseDown", Code: 5 }), "中键与第二侧键");
        Check(events.Exists(item => item is { Kind: "MouseRelative", X: 67 }) &&
            events.Exists(item => item is { Kind: "Scroll", Y: -120 }), "相对指针与滚轮限幅");
    }

    private static async Task TestMedia()
    {
        byte[] frame = [0,0,0,1,0x67,0x2a,0,0,0,1,0x68,0,0,0,1,0x65,0xea];
        Check(PlatformDesktopCaptureBackend.FormatNals([.. frame], true).SequenceEqual(
            new byte[] {0,0,1,0x67,0x2a,0,0,1,0x68,0,0,1,0x65,0xea}), "SPS/PPS/IDR 三字节 Annex-B");
        Check(PlatformDesktopCaptureBackend.FormatNals([.. frame], false).SequenceEqual(
            new byte[] {0,0,0,2,0x67,0x2a,0,0,0,1,0x68,0,0,0,2,0x65,0xea}), "多 NAL 的 AVCC 大端长度");
        await Reject<InvalidDataException>(() => Task.FromResult(PlatformDesktopCaptureBackend.FormatNals([0,0,0,1], true)), "拒绝空 NAL");
        await Reject<InvalidDataException>(() => Task.FromResult(PlatformDesktopCaptureBackend.FormatNals([2,0,1], true)), "拒绝无参数起始码");
        await Reject<ArgumentException>(() => Task.FromResult(UnifiedDesktopService.CreateIdentity([" "])), "无授权账号");
        Check(UnifiedDesktopService.CreateIdentity([" LAN ", "lan"]).Accounts.Count == 1, "白名单去重");
        await Reject<ArgumentException>(() => { new PlatformOptions(Encoder: "-i").Validate(); return Task.CompletedTask; }, "编码器白名单");
        await Reject<ArgumentException>(() => { new PlatformOptions(Fps: 0).Validate(); return Task.CompletedTask; }, "帧率范围");
        Check(DesktopCapture.Scale(new(0, 0, 1920, 1080, true), 1280, 720) == (1280, 720), "采集坐标与缩放分离");
        await using PlatformAudioCaptureBackend audio = new(Console.WriteLine);
        Check(audio.Format is { SampleRate: 48000, Channels: 2, BitsPerSample: 16 }, "PCM 48000 Hz 双声道 16 位");
    }

    private static async Task<int> Main(string[] args)
    {
        try
        {
            await TestMessage();
            await TestInput();
            await TestMedia();
            await VendorInterop.RunAsync(args.Contains("--live"), args.Contains("--isolated"));
            Console.WriteLine($"PASSED {passed}/{passed}");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error);
            return 1;
        }
    }
}
