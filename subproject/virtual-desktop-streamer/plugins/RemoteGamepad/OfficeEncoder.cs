using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Threading;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>刷新间隔为下限，网络拥塞时等显示确认后才采下一次最新画面。</summary>
    internal sealed class OfficeProfile
    {
        internal readonly string Name;
        internal readonly int Interval, Quality, Settle, ChangedPercent, MinBytes;
        private OfficeProfile(string name, int interval, int quality, int settle, int changedPercent, int minBytes)
        { Name = name; Interval = interval; Quality = quality; Settle = settle; ChangedPercent = changedPercent; MinBytes = minBytes; }

        private static readonly Dictionary<string, OfficeProfile> All = new Dictionary<string, OfficeProfile>(StringComparer.Ordinal)
        {
            ["economy"] = new OfficeProfile("economy", 125, 45, 1100, 35, 2200),
            ["balanced"] = new OfficeProfile("balanced", 60, 76, 480, 60, 5200),
            ["lossless"] = new OfficeProfile("lossless", 60, 0, 0, 100, int.MaxValue)
        };

        // 持续大变化按发送字节调整节奏。单独首屏和完全无损补清允许突发，不把目标当作硬上限。
        internal int BytesPerSecond => Name switch { "economy" => 84000, "balanced" => 168000, _ => 650000 };
        internal int RepairBytes => Name == "economy" ? 32000 : 64000;
        internal int MaxInterval => Name switch { "economy" => 430, "balanced" => 280, _ => 165 };
        internal int PreviewQuality(int pressure) => Quality == 0 ? 0 :
            Math.Max(Name == "economy" ? 27 : 47, Quality - Math.Max(0, pressure) * 6);

        internal static OfficeProfile? Find(string? value) =>
            All.TryGetValue(value ?? "economy", out OfficeProfile? profile) ? profile : null;
    }

    /// <summary>
    /// 对比基线是上轮发送时的原始像素。对有损区域额外记录应修复的时间，
    /// 只有整块无损覆盖才能撤销该记录。未获确认前禁止推进到另一轮。
    /// </summary>
    internal sealed partial class OfficeEncoder
    {
        private readonly OfficeProfile profile;
        private readonly Func<DesktopPixels, OfficeWire.Area, int, byte[]> jpeg;
        private DesktopPixels? previous;
        private long[] repair = Array.Empty<long>();
        private readonly byte[] scratch = new byte[OfficeWire.Region * OfficeWire.Region * 4];

        private readonly bool extended;
        internal OfficeEncoder(OfficeProfile profile, Func<DesktopPixels, OfficeWire.Area, int, byte[]>? encode = null, bool extended = false, bool yuv = false)
        {
            this.profile = profile;
            this.extended = extended || yuv;
            if (yuv) planes = new YuvEncoder(OfficeYuv.ForTier(profile.Name));
            jpeg = encode ?? ((f, a, q) => DirectScreenCapture.EncodeArea(f, a.X, a.Y, a.Width, a.Height, q).Data);
        }

        internal void Reset() { previous = null; repair = Array.Empty<long>(); }
        internal bool NeedsReset(DesktopPixels frame) =>
            previous == null || previous.Width != frame.Width || previous.Height != frame.Height;

        internal IEnumerable<OfficeWire.Block> Encode(DesktopPixels frame, long now, CancellationToken token, int pressure = 0)
        {
            int count = OfficeWire.Regions(frame.Width, frame.Height);
            if (frame.Pixels.Length != frame.Width * frame.Height * 4) throw new InvalidDataException("办公像素缓冲长度不符");
            bool reset = NeedsReset(frame);
            if (reset) repair = new long[count];
            BeginMotion(reset, count);
            // 预算只延后未变化的待补清区域，不丢弃本次采样的真实变化。
            int remaining = extended ? profile.RepairBytes : int.MaxValue;
            int quality = reset || !extended ? profile.Quality : profile.PreviewQuality(pressure);
            int stride = frame.Width * 4;
            for (int index = 0; index < count; index++)
            {
                token.ThrowIfCancellationRequested();
                bool due = repair[index] > 0 && repair[index] <= now;
                if (!reset && !due && ReferenceEquals(frame, previous)) continue;
                var area = new OfficeWire.Area(index, frame.Width, frame.Height);
                int changed = reset ? area.Mask : Changed(area, stride, previous!.Pixels, frame.Pixels);
                if (changed == 0 && (!due || remaining <= 0)) continue;
                // 修复时把本轮新变化一起覆盖，文字插入光标闪烁不会让旧 JPEG 永久留存。
                bool fixing = due && remaining > 0 && (changed == 0 || area.Bytes(changed) * 2 < area.Width * area.Height * 4);
                int mask = fixing ? area.Mask : changed;
                int size = area.Bytes(mask);
                area.CopyTiles(mask, frame.Pixels, stride, scratch, false);
                // 办公软件常有大块空白和相同底色。选中像素完全一致时直接传一个像素。
                if (planes == null && Solid(scratch, size))
                {
                    if (mask == area.Mask) repair[index] = 0;
                    yield return new OfficeWire.Block(index, mask, OfficeWire.Codec.Solid,
                        new byte[]{scratch[0],scratch[1],scratch[2],scratch[3]});
                    continue;
                }
                if (extended && !reset && changed != 0 && Copy(frame, area) is { } copy)
                {
                    repair[index] = 0;
                    yield return copy;
                    continue;
                }
                if (planes != null)
                {
                    bool active = !fixing && profile.Quality > 0 &&
                        size * 100 >= area.Width * area.Height * 4 * profile.ChangedPercent;
                    OfficeWire.Block result = planes.Encode(area, mask, scratch, size,
                        active ? profile.MinBytes : int.MaxValue, reset || scrolling ? 0 : pressure, out bool previewing);
                    if (fixing) remaining -= result.Data.Length;
                    if (previewing) repair[index] = now + profile.Settle;
                    else if (mask == area.Mask) repair[index] = 0;
                    yield return result;
                    continue;
                }
                byte[] exact = Lossless(area, mask, size, out OfficeWire.Codec codec);
                if (fixing) remaining -= exact.Length;
                int total = area.Width * area.Height * 4;
                // 只有明确处于大画面压力下才允许临时减色。恢复时整区重传，避免插入光标使预览常驻。
                if (!fixing && quality > 0 && size * 100 >= total * profile.ChangedPercent)
                {
                    OfficeWire.Block? preview = null;
                    bool busy = extended && !reset && pressure > 0 && !scrolling && size * 100 >= total * 65;
                    if (busy && exact.Length >= 416)
                    {
                        byte[] levels = profile.Name == "economy" ? EconomyLevels : BalancedLevels;
                        byte[]? compactPreview = TryPalette(size, exact.Length * 3 / 4, levels);
                        if (compactPreview != null)
                            preview = new OfficeWire.Block(index, mask, OfficeWire.Codec.PalettePreview, compactPreview);
                    }
                    // 高熵照片不适合调色板。预览应比整块无损明显更小，否则保留原始精度。
                    int limit = Math.Min((exact.Length * 9 + 9) / 10, preview?.Data.Length ?? int.MaxValue);
                    if (exact.Length >= profile.MinBytes && limit > 640)
                    {
                        byte[] image = jpeg(frame, area, quality);
                        if (image.Length > 0 && image.Length < limit)
                            preview = new OfficeWire.Block(index, area.Mask, OfficeWire.Codec.Jpeg, image);
                    }
                    if (preview != null)
                    {
                        repair[index] = now + profile.Settle;
                        yield return preview;
                        continue;
                    }
                }
                if (mask == area.Mask) repair[index] = 0;
                yield return new OfficeWire.Block(index, mask, codec, exact);
            }
            previous = frame;
        }

        private static bool Solid(byte[] bytes, int length)
        {
#if NETFRAMEWORK
            int pixel = BitConverter.ToInt32(bytes, 0);
            for (int i = 4; i < length; i += 4)
                if (BitConverter.ToInt32(bytes, i) != pixel) return false;
            return true;
#else
            return bytes.AsSpan(0, length-4).SequenceEqual(bytes.AsSpan(4, length-4));
#endif
        }

        private static byte[] Compress(byte[] bytes, int size, bool compactPreview = false)
        {
            using var output = new MemoryStream();
            using (var deflate = new DeflateStream(output, compactPreview ? CompressionLevel.Optimal : CompressionLevel.Fastest, true))
                deflate.Write(bytes, 0, size);
            // 有些快速 DEFLATE 实现处理噪点时反而膨胀超过 5%。改用相同格式的存储块，
            // 保住无损档位且把每个区域限制在原像素长度加少量块头之内。
            if (output.Length > size)
            {
                output.SetLength(0);
                using (var stored = new DeflateStream(output, CompressionLevel.NoCompression, true))
                    stored.Write(bytes, 0, size);
            }
            return output.ToArray();
        }

        private static int Changed(OfficeWire.Area area, int stride, byte[] before, byte[] current)
        {
            if (ReferenceEquals(before, current)) return 0;
            int mask = 0;
            for (int i = 0; i < 16; i++)
            {
                if ((area.Mask & (1 << i)) == 0) continue;
                int x = i % 4 * OfficeWire.Tile, y = i / 4 * OfficeWire.Tile;
                int pos = (area.Y + y) * stride + (area.X + x) * 4;
                int width = Math.Min(OfficeWire.Tile, area.Width - x) * 4;
                int end = Math.Min(y + OfficeWire.Tile, area.Height);
                for (int row = y; row < end; row++, pos += stride)
                {
                    if (SameRow(before, current, pos, pos, width)) continue;
                    mask |= 1 << i;
                    break;
                }
            }
            return mask;
        }

        private static bool SameRow(byte[] a, byte[] b, int offset, int other, int count)
        {
#if NETFRAMEWORK
            // Framework 发行版不额外部署 System.Memory。每行是四字节像素的整数倍。
            int end = offset + count;
            for (; offset + 8 <= end; offset += 8, other += 8)
                if (BitConverter.ToInt64(a, offset) != BitConverter.ToInt64(b, other)) return false;
            return offset == end || BitConverter.ToInt32(a, offset) == BitConverter.ToInt32(b, other);
#else
            return a.AsSpan(offset, count).SequenceEqual(b.AsSpan(other, count));
#endif
        }
    }
}
