using System.Diagnostics;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;
using Codec = VirtualDesktopClient.Shared.OfficeWire.Codec;
using OfficeMode = VirtualDesktopClient.Shared.OfficeWire.OfficeMode;

internal static class OfficeClearRfxChecks
{
    private static readonly Guid Id = Guid.NewGuid();

    private static OfficeEncoder Encoder(string tier) => new(OfficeProfile.Find(tier)!,
        (_, _, _) => throw new Exception("ClearCodec+RemoteFX 流不得调用旧 JPEG 编码器"), true, OfficeMode.ClearRfx);

    private static OfficeCanvas Canvas(string tier, OfficeMode mode = OfficeMode.ClearRfx) => new(Id, tier == "lossless",
        (_, _, _) => throw new Exception("ClearCodec+RemoteFX 流不得调用旧 JPEG 解码器"),
        mode == OfficeMode.Yuv ? tier : null, mode);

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

    private static bool Reject(Action action)
    {
        try { action(); return false; }
        catch (Exception e) when (e is InvalidDataException or EndOfStreamException) { return true; }
    }

    private static DesktopPixels RandomFrame(int w, int h, int seed)
    {
        var bytes = new byte[w * h * 4];
        new Random(seed).NextBytes(bytes);
        return new DesktopPixels(bytes, w, h);
    }

    /// <summary>生成典型办公文档/表格画面：白底、浅灰表头、深色细线、规律文字笔画与重复图标。</summary>
    private static DesktopPixels MakeOfficeDocumentFrame(int w, int h)
    {
        byte[] buf = new byte[w * h * 4];
        // 白底填充
        for (int i = 0; i < buf.Length; i += 4)
        {
            buf[i] = 250; buf[i + 1] = 250; buf[i + 2] = 250; buf[i + 3] = 255;
        }
        // 顶部浅灰工具栏 + 重复小图标（验证 ClearCodec 短程缓存命中）
        for (int y = 0; y < Math.Min(32, h); y++)
        {
            for (int x = 0; x < w; x++)
            {
                int p = (y * w + x) * 4;
                bool icon = (x % 32) is >= 6 and < 26 && y is >= 6 and < 26 && ((x + y) % 5 == 0 || (x % 32 == 6) || (y == 6));
                buf[p] = icon ? (byte)180 : (byte)236;
                buf[p + 1] = icon ? (byte)110 : (byte)236;
                buf[p + 2] = icon ? (byte)40 : (byte)236;
                buf[p + 3] = 255;
            }
        }
        // 表格横竖线与模拟文字行
        for (int y = 32; y < h; y++)
        {
            bool hLine = (y - 32) % 24 == 0;
            bool textBand = (y - 32) % 24 is >= 7 and <= 15;
            for (int x = 0; x < w; x++)
            {
                int p = (y * w + x) * 4;
                bool vLine = x % 128 == 0;
                if (hLine || vLine)
                {
                    buf[p] = 205; buf[p + 1] = 205; buf[p + 2] = 205;
                }
                else if (textBand && (x % 128) is >= 10 and <= 96)
                {
                    int glyph = ((x / 6) * 13 + (y / 24) * 7) % 11;
                    bool ink = ((x % 6) is 1 or 4 && glyph > 2) || ((y % 24) is 8 or 13 && (x % 6) is >= 1 and <= 4 && glyph % 2 == 0);
                    if (ink) { buf[p] = 32; buf[p + 1] = 32; buf[p + 2] = 36; }
                }
            }
        }
        return new DesktopPixels(buf, w, h);
    }

    /// <summary>生成平滑渐变 + 纹理照片区域。</summary>
    private static void PaintPhotoRegion(byte[] buf, int w, int h, int rx, int ry, int rw, int rh, int seed)
    {
        var rng = new Random(seed);
        int xEnd = Math.Min(w, rx + rw), yEnd = Math.Min(h, ry + rh);
        for (int y = ry; y < yEnd; y++)
        {
            double fy = (y - ry) / Math.Max(1.0, rh - 1);
            for (int x = rx; x < xEnd; x++)
            {
                double fx = (x - rx) / Math.Max(1.0, rw - 1);
                double wave = Math.Sin(fx * 18.0 + seed) * Math.Cos(fy * 14.0) * 35.0;
                int noise = rng.Next(-6, 7);
                int r = (int)Math.Clamp(40 + fx * 190 + wave + noise, 0, 255);
                int g = (int)Math.Clamp(30 + fy * 170 - wave * 0.6 + noise, 0, 255);
                int b = (int)Math.Clamp(210 - fx * 120 + fy * 50 + noise, 0, 255);
                int p = (y * w + x) * 4;
                buf[p] = (byte)b; buf[p + 1] = (byte)g; buf[p + 2] = (byte)r; buf[p + 3] = 255;
            }
        }
    }

    /// <summary>生成左半办公文字表格 + 右半自然图像的混合办公桌面。</summary>
    private static DesktopPixels MakeMixedOfficeFrame(int w, int h, int seed = 11)
    {
        var doc = MakeOfficeDocumentFrame(w, h);
        PaintPhotoRegion(doc.Pixels, w, h, w / 2, 32, w - w / 2, h - 32, seed);
        return doc;
    }

    private static void CheckDwtAndRlgr(Action<bool, string> check)
    {
        var rng = new Random(2026);
        int[] src = new int[OfficeRemoteFx.TilePixels];
        int[] orig = new int[OfficeRemoteFx.TilePixels];
        int[] temp = new int[OfficeRemoteFx.TilePixels];
        int[] coeffs = new int[OfficeRemoteFx.TilePixels];
        int[] restored = new int[OfficeRemoteFx.TilePixels];

        for (int i = 0; i < src.Length; i++) orig[i] = src[i] = rng.Next(-2048, 2048);
        OfficeRemoteFx.Dwt2DForward(src, temp, coeffs);
        OfficeRemoteFx.Dwt2DInverse(coeffs, temp, restored);
        check(orig.AsSpan().SequenceEqual(restored), "RemoteFX 3 级 5/3 整数小波完全可逆");

        // 测试 RLGR1 与 RLGR3：全零、稀疏、稠密、极值四种分布
        byte[] encoded = new byte[OfficeRemoteFx.TilePixels * 4];
        int[] decoded = new int[OfficeRemoteFx.TilePixels];
        int[][] cases =
        [
            new int[OfficeRemoteFx.TilePixels],
            Enumerable.Range(0, OfficeRemoteFx.TilePixels).Select(i => i % 37 == 0 ? (i % 2 == 0 ? 19 : -27) : 0).ToArray(),
            Enumerable.Range(0, OfficeRemoteFx.TilePixels).Select(_ => rng.Next(-60, 61)).ToArray(),
            Enumerable.Range(0, OfficeRemoteFx.TilePixels).Select(i => i == 0 ? 4095 : i == 4095 ? -4095 : (i % 5 == 0 ? rng.Next(-500, 500) : 0)).ToArray()
        ];
        foreach (bool rlgr3 in new[] { false, true })
        {
            for (int c = 0; c < cases.Length; c++)
            {
                int len = OfficeRemoteFx.RlgrEncode(cases[c], encoded, rlgr3);
                OfficeRemoteFx.RlgrDecode(encoded, 0, len, decoded, rlgr3);
                check(cases[c].AsSpan().SequenceEqual(decoded), $"RLGR{(rlgr3 ? 3 : 1)} 样本 {c} 精确还原 ({len} B)");
            }
        }
    }

    private static void CheckClearCodecCache(Action<bool, string> check)
    {
        var enc = new OfficeClearCodec.Encoder();
        var dec = new OfficeClearCodec.Decoder();
        var doc = MakeOfficeDocumentFrame(256, 128);
        var area0 = new OfficeWire.Area(0, 256, 128);
        var area1 = new OfficeWire.Area(1, 256, 128);
        byte[] c0 = new byte[area0.Bytes(area0.Mask)];
        byte[] c1 = new byte[area1.Bytes(area1.Mask)];
        area0.CopyTiles(area0.Mask, doc.Pixels, 256 * 4, c0, false);
        area1.CopyTiles(area1.Mask, doc.Pixels, 256 * 4, c1, false);

        // 首次编码并提交缓存
        byte[] first = enc.Encode(area0, area0.Mask, c0, c0.Length, true, true);
        enc.CommitStaged();
        byte[] out0 = new byte[c0.Length];
        dec.Decode(first, area0, area0.Mask, true, true, out0);
        check(out0.AsSpan().SequenceEqual(c0), "ClearCodec 首块无损还原");

        // 试编码但放弃（DiscardStaged），确认不破坏两端缓存同步
        _ = enc.Encode(area1, area1.Mask, c1, c1.Length, true, false);
        enc.DiscardStaged();

        // 再次编码与首块完全相同的内容，应全部命中缓存且大幅缩小
        byte[] second = enc.Encode(area0, area0.Mask, c0, c0.Length, true, false);
        enc.CommitStaged();
        byte[] out0Repeat = new byte[c0.Length];
        dec.Decode(second, area0, area0.Mask, true, false, out0Repeat);
        check(out0Repeat.AsSpan().SequenceEqual(c0) && second.Length < first.Length && second.Length <= 64,
            $"ClearCodec 图元缓存命中且 DiscardStaged 不破坏同步 ({first.Length} B -> {second.Length} B)");

        // 验证 >127 色的直出 RLE 与 Deflate 兜底路径严格无损
        var rich = RandomFrame(128, 128, 77);
        var areaRich = new OfficeWire.Area(0, 128, 128);
        byte[] cr = new byte[areaRich.Bytes(areaRich.Mask)];
        areaRich.CopyTiles(areaRich.Mask, rich.Pixels, 128 * 4, cr, false);
        byte[] richEnc = enc.Encode(areaRich, areaRich.Mask, cr, cr.Length, true, true);
        enc.CommitStaged();
        byte[] richDec = new byte[cr.Length];
        dec.Decode(richEnc, areaRich, areaRich.Mask, true, true, richDec);
        check(richDec.AsSpan().SequenceEqual(cr), "ClearCodec 高色数与变化 X 通道严格无损");
    }

    private static void CheckEdgesAndModes(Action<bool, string> check, string tier)
    {
        string expectedLabel = tier == "lossless" ? "Clear+RFX 无损" : "Clear+RFX";
        foreach ((int w, int h) in new[] { (1, 1), (1, 15), (31, 1), (33, 35), (65, 67), (128, 128), (259, 159) })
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
            check(first.All(p => p.Length <= OfficeWire.MaxPacket) &&
                canvas.Sampling == expectedLabel && seq < 12 && canvas.Syncs == 0,
                $"ClearRfx {tier} {w}×{h} 边界编码与停止补清");
            if (tier == "lossless")
                check(canvas.RfxPreviews == 0 && canvas.Pixels.AsSpan().SequenceEqual(frame.Pixels),
                    $"ClearRfx 无损含变化 X 通道 {w}×{h}");

            if (w <= 128) continue;
            // 稀疏块更新测试（验证掩码与边缘不越界、不污染未选小块）
            var update = new DesktopPixels(frame.Pixels.ToArray(), w, h);
            update.Pixels[0] ^= 255;
            update.Pixels[(74 * w + 96) * 4 + 2] ^= 255;
            update.Pixels[^3] ^= 255;
            byte[][] sparse = Pack(encoder, update, seq, 3100);
            Receive(canvas, sparse);
            if (tier == "lossless")
                check(canvas.Pixels.AsSpan().SequenceEqual(update.Pixels), $"ClearRfx 无损稀疏更新精确还原 {w}×{h}");

            bool hasNewCodec = first.Any(p => OfficeWire.Unpack(p).Blocks.Any(b => b.Format is Codec.ClearCodec or Codec.RemoteFx));
            if (hasNewCodec)
            {
                check(Reject(() => Receive(Canvas(tier, OfficeMode.Legacy), first)), $"{tier} 未协商禁止接收 ClearRfx");
                check(Reject(() => Receive(Canvas(tier, OfficeMode.Yuv), first)), $"{tier} Yuv 流禁止接收 ClearRfx");
            }
        }
    }

    private static void CheckMixedRoutingAndScroll(Action<bool, string> check, string tier)
    {
        var canvas = Canvas(tier);
        var encoder = Encoder(tier);
        var first = MakeMixedOfficeFrame(512, 256, 13);
        var a = Pack(encoder, first, 1);
        Receive(canvas, a);
        check(canvas.ClearBlocks > 0 && (tier == "lossless" || canvas.RfxBlocks > 0),
            $"混合办公屏 {tier} 同时路由 ClearCodec({canvas.ClearBlocks}) 与 RemoteFX({canvas.RfxBlocks})");

        // 左半纯文字区必须逐像素无损锐利（即使在 economy / balanced 档！）
        bool leftExact = true;
        for (int y = 0; y < 256 && leftExact; y++)
        {
            for (int x = 0; x < 256; x++)
            {
                int p = (y * 512 + x) * 4;
                if (canvas.Pixels[p] != first.Pixels[p] || canvas.Pixels[p + 1] != first.Pixels[p + 1] || canvas.Pixels[p + 2] != first.Pixels[p + 2])
                {
                    leftExact = false;
                    break;
                }
            }
        }
        check(leftExact, $"混合办公屏 {tier} 左侧文字表格区逐像素无损清晰");

        // 大面积复杂变化触发预览与静止后补清
        var second = MakeMixedOfficeFrame(512, 256, 29);
        PaintPhotoRegion(second.Pixels, 512, 256, 0, 0, 512, 256, 41);
        var b = Pack(encoder, second, 2, 100, 4);
        Receive(canvas, b);
        bool reversible = tier == "lossless";
        check(reversible ? canvas.RfxPreviews == 0 && canvas.Pixels.AsSpan().SequenceEqual(second.Pixels) :
            canvas.RfxPreviews > 0, $"{tier} 高熵大变化按档位触发预览 ({canvas.RfxPreviews})");
        check(Pack(encoder, second, 3, 120).Length == 0, $"{tier} 静止初期零冗余帧");

        int seq = 3;
        while (seq < 12)
        {
            var repair = Pack(encoder, second, seq, 2500);
            if (repair.Length == 0) break;
            Receive(canvas, repair);
            seq++;
        }
        check(seq < 12 && (reversible ? seq == 3 : seq > 3), $"{tier} 静止后按既有预算补清并停帧");

        // 奇数像素一维滚动（先垂直 dy=3，再水平 dx=1），验证 ClearRfx 不受 4:2:0 偶像素网格限制，可安全 Copy
        var scrolledY = new DesktopPixels(second.Pixels.ToArray(), 512, 256);
        for (int y = 0; y < 256 - 3; y++)
            Buffer.BlockCopy(second.Pixels, ((y + 3) * 512) * 4, scrolledY.Pixels, (y * 512) * 4, 512 * 4);
        byte[] stableY = canvas.Pixels.ToArray();
        Receive(canvas, Pack(encoder, scrolledY, seq++, 3000));
        check(canvas.Copies > 0 && canvas.Pixels.AsSpan(0, 128 * 4).SequenceEqual(stableY.AsSpan((3 * 512) * 4, 128 * 4)),
            $"{tier} 奇数垂直偏移滚动直接复用 Copy 确认画面");

        var scrolledX = new DesktopPixels(scrolledY.Pixels.ToArray(), 512, 256);
        for (int y = 0; y < 256; y++)
            Buffer.BlockCopy(scrolledY.Pixels, (y * 512 + 1) * 4, scrolledX.Pixels, (y * 512) * 4, (512 - 1) * 4);
        byte[] stableX = canvas.Pixels.ToArray();
        long prevCopies = canvas.Copies;
        Receive(canvas, Pack(encoder, scrolledX, seq++, 3200));
        check(canvas.Copies > prevCopies && canvas.Pixels.AsSpan(0, 128 * 4).SequenceEqual(stableX.AsSpan(4, 128 * 4)),
            $"{tier} 奇数水平偏移滚动直接复用 Copy 确认画面");
    }

    private static void CheckBadInput(Action<bool, string> check)
    {
        static bool Bad(string tier, Codec format, byte[] data, bool reset = true, int mask = 1) => Reject(() =>
            Receive(Canvas(tier), OfficeWire.Pack(Id, 1, 64, 64, reset, [new OfficeWire.Block(0, mask, format, data)]).ToArray()));

        check(Bad("economy", Codec.ClearCodec, [0x80, 0]), "ClearCodec 拒绝保留位非零");
        check(Bad("economy", Codec.ClearCodec, [0x01, 0x01, 0, 0, 0], reset: false), "ClearCodec 非重建帧拒绝重置缓存");
        check(Bad("economy", Codec.ClearCodec, [0x00, 0x00, 0, 0]), "ClearCodec 拒绝越界缓存槽位");
        check(Bad("economy", Codec.ClearCodec, [0x00, 0x01, 1, 2, 3, 99]), "ClearCodec 拒绝尾随多余字节");
        check(Bad("lossless", Codec.ClearCodec, [0x00, 0x01, 1, 2, 3]), "ClearCodec 无损档缺少 X 通道声明拒绝");
        check(Bad("economy", Codec.RemoteFx, [0x80, 0x01, 0, 0, 0, 0, 0, 0]), "RemoteFX 拒绝保留位非零");
        check(Bad("lossless", Codec.RemoteFx, [0x01, 0x01, 0, 0, 0, 0, 0, 0]), "RemoteFX 无损档拒绝有损预设");
        check(Bad("lossless", Codec.RemoteFx, [0x08, 0xFF, 0x01, 0, 0, 0, 0, 0, 0]), "RemoteFX 无损档拒绝预览标志");
        check(Bad("economy", Codec.RemoteFx, [0x02, 0x03, 0, 0, 0, 0, 0, 0]), "RemoteFX 拒绝象限与掩码不符");
        check(Bad("economy", Codec.Yuv420, [0, 0, 0]), "ClearRfx 流拒绝 Yuv420 混入");
        check(Bad("economy", Codec.Jpeg, [255, 216, 255, 217], mask: 0x0033), "ClearRfx 流拒绝旧 JPEG 混入");
        check(Reject(() => Receive(Canvas("lossless", OfficeMode.Yuv), OfficeWire.Pack(Id, 1, 64, 64, true, [new OfficeWire.Block(0, 1, Codec.ClearCodec, [4, 255, 1, 0, 0, 0])]).ToArray())),
            "Yuv 流明确拒绝 ClearCodec 块");
        check(Reject(() => Receive(Canvas("lossless", OfficeMode.Yuv), OfficeWire.Pack(Id, 1, 64, 64, true, [new OfficeWire.Block(0, 1, Codec.RemoteFx, [0, 255, 1, 0, 0, 0, 0, 0, 0])]).ToArray())),
            "Yuv 流明确拒绝 RemoteFX 块");
    }

    private static void BenchmarkVsYuv(Action<bool, string> check)
    {
        // 在 1280×720 典型办公场景下实测 ClearCodec+RemoteFX 与现有 vdf1.copy-yuv.3 的字节和耗时对照
        var doc = MakeOfficeDocumentFrame(1280, 720);
        var mixed = MakeMixedOfficeFrame(1280, 720, 5);
        var docEdit = new DesktopPixels(doc.Pixels.ToArray(), 1280, 720);
        // 模拟局部打字/选中一行变化（约 256×24 区域）
        for (int y = 80; y < 104; y++)
            for (int x = 140; x < 396; x++)
            {
                int p = (y * 1280 + x) * 4;
                docEdit.Pixels[p] = 240; docEdit.Pixels[p + 1] = 180; docEdit.Pixels[p + 2] = 120;
            }

        foreach (string tier in new[] { "economy", "balanced", "lossless" })
        {
            (long bytes, double encMs, double decMs) Run(DesktopPixels f1, DesktopPixels? f2, OfficeMode mode)
            {
                var enc = new OfficeEncoder(OfficeProfile.Find(tier)!, null, true, mode);
                var dec = Canvas(tier, mode);
                var swEnc = Stopwatch.StartNew();
                var p1 = Pack(enc, f1, 1);
                swEnc.Stop();
                var swDec = Stopwatch.StartNew();
                Receive(dec, p1);
                swDec.Stop();
                long totalBytes = p1.Sum(p => (long)p.Length);
                if (f2 != null)
                {
                    swEnc.Start();
                    var p2 = Pack(enc, f2, 2, 150, 0);
                    swEnc.Stop();
                    swDec.Start();
                    Receive(dec, p2);
                    swDec.Stop();
                    totalBytes = p2.Sum(p => (long)p.Length);
                }
                return (totalBytes, swEnc.Elapsed.TotalMilliseconds, swDec.Elapsed.TotalMilliseconds);
            }

            var yuvDoc = Run(doc, null, OfficeMode.Yuv);
            var rfxDoc = Run(doc, null, OfficeMode.ClearRfx);
            var yuvMix = Run(mixed, null, OfficeMode.Yuv);
            var rfxMix = Run(mixed, null, OfficeMode.ClearRfx);
            var yuvEdit = Run(doc, docEdit, OfficeMode.Yuv);
            var rfxEdit = Run(doc, docEdit, OfficeMode.ClearRfx);

            Console.WriteLine($"[基准 1280×720 {tier}] 文档首屏 YUV={yuvDoc.bytes} B ({yuvDoc.encMs:F1}/{yuvDoc.decMs:F1}ms) vs Clear+RFX={rfxDoc.bytes} B ({rfxDoc.encMs:F1}/{rfxDoc.decMs:F1}ms)");
            Console.WriteLine($"[基准 1280×720 {tier}] 混合首屏 YUV={yuvMix.bytes} B ({yuvMix.encMs:F1}/{yuvMix.decMs:F1}ms) vs Clear+RFX={rfxMix.bytes} B ({rfxMix.encMs:F1}/{rfxMix.decMs:F1}ms)");
            Console.WriteLine($"[基准 1280×720 {tier}] 局部编辑 YUV={yuvEdit.bytes} B vs Clear+RFX={rfxEdit.bytes} B");
            check(rfxDoc.bytes > 0 && rfxMix.bytes > 0 && rfxEdit.bytes > 0, $"1280×720 {tier} 基准对照完成");
        }
    }

    private static void CheckSingleWindowCropBaseline(Action<bool, string> check)
    {
        var encoder = Encoder("lossless");
        var canvas = Canvas("lossless");
        var baseFrame = MakeOfficeDocumentFrame(512, 256);
        Receive(canvas, Pack(encoder, baseFrame, 1));
        check(canvas.Pixels.AsSpan().SequenceEqual(baseFrame.Pixels), "单窗口裁剪基线首屏一致");

        // 同时改动左上角（目标窗口内）与右下角（背景桌面外）两个远端区域
        var changed = new DesktopPixels(baseFrame.Pixels.ToArray(), 512, 256);
        PaintPhotoRegion(changed.Pixels, 512, 256, 16, 16, 96, 96, 101);
        PaintPhotoRegion(changed.Pixels, 512, 256, 390, 140, 100, 100, 202);

        // 仅裁剪左上窗口 (0, 0, 128, 128)：应只编码区域 0，完全跳过背景右下区域
        var crop = new OfficeCropRect(0, 0, 128, 128);
        byte[][] croppedPackets = OfficeWire.Pack(Id, 2, 512, 256, false,
            encoder.Encode(changed, 100, default, 0, crop)).ToArray();
        var sentIndices = croppedPackets.SelectMany(p => OfficeWire.Unpack(p).Blocks).Select(b => b.Index).ToArray();
        Receive(canvas, croppedPackets);
        check(sentIndices.SequenceEqual([0]), "单窗口裁剪只编码相交区域，跳过背景桌面变化");

        // 确认左侧目标窗口已更新、右侧背景尚未更新
        int leftPos = (32 * 512 + 32) * 4;
        int rightPos = (180 * 512 + 420) * 4;
        check(canvas.Pixels[leftPos] == changed.Pixels[leftPos] &&
            canvas.Pixels[rightPos] == baseFrame.Pixels[rightPos],
            "单窗口裁剪期间仅更新目标窗口区域");

        // 退出单窗口（crop = null）后传入相同帧，编码器须自动补齐之前跳过的背景区域，零残影
        byte[][] restoredPackets = OfficeWire.Pack(Id, 3, 512, 256, false,
            encoder.Encode(changed, 200, default, 0, null)).ToArray();
        Receive(canvas, restoredPackets);
        check(restoredPackets.Length > 0 && canvas.Pixels.AsSpan().SequenceEqual(changed.Pixels),
            "退出单窗口裁剪后自动补齐跳过区域且逐像素零残影");
    }

    internal static void Run(Action<bool, string> check)
    {
        CheckDwtAndRlgr(check);
        CheckClearCodecCache(check);
        foreach (string tier in new[] { "economy", "balanced", "lossless" })
        {
            CheckEdgesAndModes(check, tier);
            CheckMixedRoutingAndScroll(check, tier);
        }
        CheckSingleWindowCropBaseline(check);
        CheckBadInput(check);
        BenchmarkVsYuv(check);
    }
}
