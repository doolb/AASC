using System.IO.Compression;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;
using Codec = VirtualDesktopClient.Shared.OfficeWire.Codec;

internal static class OfficeYuvChecks
{
    private static readonly Guid Id = Guid.NewGuid();

    private static OfficeEncoder Encoder(string tier) => new(OfficeProfile.Find(tier)!,
        (_,_,_) => throw new Exception("色度流不得调用旧 JPEG 编码器"), true, true);

    private static OfficeCanvas Canvas(string? tier) => new(Id, tier == "lossless",
        (_,_,_) => throw new Exception("色度流不得调用旧 JPEG 解码器"), tier);

    private static byte[][] Pack(OfficeEncoder encoder, DesktopPixels pixels, int seq, long now = 0, int pressure = 0) =>
        OfficeWire.Pack(Id, seq, pixels.Width, pixels.Height, encoder.NeedsReset(pixels),
            encoder.Encode(pixels, now, default, pressure)).ToArray();

    private static void Receive(OfficeCanvas canvas, byte[][] packets)
    {
        for (int i = 0; i < packets.Length; i++)
        {
            var expected = i == packets.Length - 1 ? OfficeResult.Present : OfficeResult.Pending;
            if (canvas.Apply(packets[i]) != expected) throw new InvalidDataException("完整序列不应触发重建");
        }
    }

    private static bool Reject(Action read)
    {
        try { read(); return false; }
        catch (Exception e) when (e is InvalidDataException or EndOfStreamException) { return true; }
    }

    private static DesktopPixels RandomFrame(int w, int h, int seed)
    {
        var bytes = new byte[w * h * 4];
        new Random(seed).NextBytes(bytes);
        return new DesktopPixels(bytes, w, h);
    }

    private static void CheckEdges(Action<bool, string> check, string tier)
    {
        Codec codec = OfficeYuv.ForTier(tier);
        foreach ((int w, int h) in new[] { (1, 1), (1, 15), (31, 1), (33, 35), (128, 128), (259, 159) })
        {
            var encoder = Encoder(tier);
            var canvas = Canvas(tier);
            var frame = RandomFrame(w, h, 317);
            byte[][] first = Pack(encoder, frame, 1);
            Receive(canvas, first);
            int seq = 2;
            for (; seq < 12; seq++)
            {
                var data = Pack(encoder, frame, seq, 3000);
                if (data.Length == 0) break;
                Receive(canvas, data);
            }
            check(first.All(p => p.Length <= OfficeWire.MaxPacket && OfficeWire.Unpack(p).Blocks.All(b => b.Format == codec))
                && canvas.Sampling == OfficeYuv.Sampling(codec) && seq < 12 && canvas.Syncs == 0,
                $"{tier} {w}×{h} 逐块采样并停止补清");
            if (codec == Codec.Yuv444)
                check(canvas.YuvPreviews == 0 && canvas.Pixels.AsSpan().SequenceEqual(frame.Pixels),
                    $"可逆 4:4:4 包含变化的 X 通道 {w}×{h}");
            if (w <= 128) continue;

            // 同一个分片中选中内部和边缘两个不相邻的块，中间区域不应受写入影响。
            var update = new DesktopPixels(frame.Pixels.ToArray(), w, h);
            update.Pixels[0] ^= 255;
            update.Pixels[(74 * w + 96) * 4 + 2] ^= 255;
            update.Pixels[^3] ^= 255;
            byte[][] sparse = Pack(encoder, update, seq, 3100);
            Receive(canvas, sparse);
            var reference = Canvas(tier);
            var direct = Encoder(tier);
            Receive(reference, Pack(direct, update, 1));
            for (int retry = 2; retry < 12; retry++)
            {
                var data = Pack(direct, update, retry, 3000);
                if (data.Length == 0) break;
                Receive(reference, data);
            }
            check(OfficeWire.Unpack(sparse[0]).Blocks[0].Mask == (1 | (1 << 11)) &&
                canvas.Pixels.AsSpan().SequenceEqual(reference.Pixels), tier + " 稀疏更新等价于完整重建");
            check(Reject(() => Receive(Canvas(null), first)), tier + " 未协商不能接收新块");
            check(Reject(() => Receive(Canvas(tier == "economy" ? "balanced" : "economy"), first)), tier + " 拒绝跨档帧");
        }
    }

    private static void CheckChroma(Action<bool, string> check)
    {
        // 红蓝两条水平线恰好能区分 420 和 422，竖线恰好能区分 422 和 444。
        byte[] red = [0, 0, 255, 255], blue = [255, 0, 0, 255];
        var rows = new DesktopPixels([..red, ..red, ..blue, ..blue], 2, 2);
        var cols = new DesktopPixels([..red, ..blue, ..red, ..blue], 2, 2);
        static byte[] Draw(string tier, DesktopPixels image)
        {
            var canvas = Canvas(tier);
            Receive(canvas, Pack(Encoder(tier), image, 1));
            return canvas.Pixels;
        }
        byte[] a = Draw("economy", rows), b = Draw("balanced", rows), c = Draw("balanced", cols);
        check(a[0] > 100 && a[2] < 190 && a[8] < 190 && a[10] > 75, "4:2:0 共享相邻两行的色差");
        check(b[0] <= 2 && b[2] >= 253 && b[8] >= 253 && b[10] <= 2, "4:2:2 分别保留每一行色差");
        check(c[0] > 100 && c[2] < 190 && c[4] < 190, "4:2:2 同行每两个像素共享色差");
        check(Draw("lossless", cols).SequenceEqual(cols.Pixels), "4:4:4 保留每个像素的颜色");
        foreach (string tier in new[] { "economy", "balanced", "lossless" })
        {
            var odd = RandomFrame(65, 39, 84);
            for (int i = 0; i < odd.Pixels.Length; i += 4)
            {
                byte value = (byte)(i / 4 % 256);
                Array.Fill(odd.Pixels, value, i, 3);
                odd.Pixels[i + 3] = 255;
            }
            check(Draw(tier, odd).AsSpan().SequenceEqual(odd.Pixels), tier + " 灰阶文字没有色差");
            var area = new OfficeWire.Area(0, 33, 35);
            int size = new OfficeYuv.Layout(OfficeYuv.ForTier(tier), 0).Bytes(area, area.Mask);
            check(size == (tier switch { "economy" => 33*35 + 2*17*18, "balanced" => 33*35 + 2*17*35,
                _ => 33*35*3 + 256 + 8 + 24 + 1 }), tier + " 奇数平面长度按有效采样计算");
        }
    }

    private static void CheckMotion(Action<bool, string> check, string tier)
    {
        var canvas = Canvas(tier);
        var encoder = Encoder(tier);
        var first = RandomFrame(256, 128, 45);
        var second = RandomFrame(256, 128, 48);
        var a = Pack(encoder, first, 1);
        Receive(canvas, a);
        var b = Pack(encoder, second, 2, 100, 5);
        Receive(canvas, b);
        bool reversible = tier == "lossless";
        Console.WriteLine($"办公高熵样本 {tier} 首帧 {a.Sum(p => p.Length)} B，压力帧 {b.Sum(p => p.Length)} B，预览 {canvas.YuvPreviews} 块");
        check(reversible ? canvas.YuvPreviews == 0 && canvas.Pixels.SequenceEqual(second.Pixels) :
            canvas.YuvPreviews == 4 && b.Sum(p => p.Length) < a.Sum(p => p.Length),
            tier + " 连续高熵变化时按档位调整精度");
        check(Pack(encoder, second, 3, 120).Length == 0, tier + " 静止初期无冗余帧");
        int seq = 3;
        while (seq < 9)
        {
            var repair = Pack(encoder, second, seq, 1800);
            if (repair.Length == 0) break;
            Receive(canvas, repair);
            seq++;
        }
        check(seq < 9 && (reversible ? seq == 3 : seq > 3), tier + " 补清按预算完成并停止发帧");
        var moved = new DesktopPixels(second.Pixels.ToArray(), 256, 128);
        for (int y = 0; y < 128; y++)
            Buffer.BlockCopy(second.Pixels, 4 * (y * 256 + 2), moved.Pixels, 4 * y * 256, 128 * 4);
        byte[] stable = canvas.Pixels.ToArray();
        Receive(canvas, Pack(encoder, moved, seq, 2000));
        check(canvas.Copies > 0 && canvas.Pixels.AsSpan(0, 128 * 4).SequenceEqual(stable.AsSpan(8, 128 * 4)),
            tier + " 对齐滚动复用确认画面");
        var origin = new OfficeWire.Area(0, 330, 330);
        Codec codec = OfficeYuv.ForTier(tier);
        check(OfficeYuv.CanCopy(codec, origin, 1, 0, 330, 330) == reversible &&
            OfficeYuv.CanCopy(codec, origin, 0, 1, 330, 330) == (tier != "economy"), tier + " 限制错位色度复制");
    }

    private static void CheckBadInput(Action<bool, string> check)
    {
        static bool Bad(string tier, Codec format, byte[] data) => Reject(() =>
            Receive(Canvas(tier), OfficeWire.Pack(Id, 1, 1, 1, true, [new OfficeWire.Block(0, 1, format, data)]).ToArray()));
        check(Bad("lossless", Codec.Yuv444, [4, 255, 9, 0, 0, 0]), "无损拒绝色度预览");
        check(Bad("economy", Codec.Yuv420, [32, 0, 0, 0]) && Bad("balanced", Codec.Yuv422, [128, 0]), "色度块保留位拒绝");
        check(Bad("lossless", Codec.Yuv444, [0, 0, 0, 255, 255, 0]), "色度溢出不得绕回另一个颜色");
        check(Bad("economy", Codec.Yuv420, [0, 0, 0]) && Bad("balanced", Codec.Yuv422, [0, 0, 0, 0, 0]), "色度平面缺失与尾随字节拒绝");
        using var output = new MemoryStream();
        using (var zip = new DeflateStream(output, CompressionLevel.Fastest, true)) zip.Write(new byte[4096]);
        check(Bad("economy", Codec.Yuv420, [1, ..output.ToArray()]) && Bad("economy", Codec.Yuv420, [1, 0]),
            "按小块几何限制解压并拒绝截断");
        check(Bad("economy", Codec.Solid, [0, 0, 0, 0]), "已约定色度时不接受旧格式");
    }

    internal static void Run(Action<bool, string> check)
    {
        CheckChroma(check);
        foreach (string tier in new[] { "economy", "balanced", "lossless" })
        {
            CheckEdges(check, tier);
            CheckMotion(check, tier);
        }
        CheckBadInput(check);
    }
}
