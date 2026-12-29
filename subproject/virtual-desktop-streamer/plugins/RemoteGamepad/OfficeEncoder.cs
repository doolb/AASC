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

        internal static OfficeProfile? Find(string? value) =>
            All.TryGetValue(value ?? "balanced", out OfficeProfile? profile) ? profile : null;
    }

    /// <summary>
    /// 对比基线是上轮发送时的原始像素。对有损区域额外记录应修复的时间，
    /// 只有整块无损覆盖才能撤销该记录。未获确认前禁止推进到另一轮。
    /// </summary>
    internal sealed class OfficeEncoder
    {
        private readonly OfficeProfile profile;
        private readonly Func<DesktopPixels, OfficeWire.Area, int, byte[]> jpeg;
        private DesktopPixels? previous;
        private long[] repair = Array.Empty<long>();
        private readonly byte[] scratch = new byte[OfficeWire.Region * OfficeWire.Region * 4];

        internal OfficeEncoder(OfficeProfile profile, Func<DesktopPixels, OfficeWire.Area, int, byte[]>? encode = null)
        {
            this.profile = profile;
            jpeg = encode ?? ((f, a, q) => DirectScreenCapture.EncodeArea(f, a.X, a.Y, a.Width, a.Height, q).Data);
        }

        internal void Reset() { previous = null; repair = Array.Empty<long>(); }
        internal bool NeedsReset(DesktopPixels frame) =>
            previous == null || previous.Width != frame.Width || previous.Height != frame.Height;

        internal IEnumerable<OfficeWire.Block> Encode(DesktopPixels frame, long now, CancellationToken token)
        {
            int count = OfficeWire.Regions(frame.Width, frame.Height);
            if (frame.Pixels.Length != frame.Width * frame.Height * 4) throw new InvalidDataException("办公像素缓冲长度不符");
            bool reset = NeedsReset(frame);
            if (reset) repair = new long[count];
            int stride = frame.Width * 4;
            for (int index = 0; index < count; index++)
            {
                token.ThrowIfCancellationRequested();
                bool due = repair[index] > 0 && repair[index] <= now;
                if (!reset && !due && ReferenceEquals(frame, previous)) continue;
                var area = new OfficeWire.Area(index, frame.Width, frame.Height);
                int changed = reset ? area.Mask : Changed(area, stride, previous!.Pixels, frame.Pixels);
                if (changed == 0 && !due) continue;
                // 修复时把本轮新变化一起覆盖，文字插入光标闪烁不会让旧 JPEG 永久留存。
                bool fixing = due && (changed == 0 || area.Bytes(changed) * 2 < area.Width * area.Height * 4);
                int mask = fixing ? area.Mask : changed;
                int size = area.Bytes(mask);
                area.CopyTiles(mask, frame.Pixels, stride, scratch, false);
                // 办公软件常有大块空白和相同底色。选中像素完全一致时直接传一个像素。
                if (Solid(scratch, size))
                {
                    if (mask == area.Mask) repair[index] = 0;
                    yield return new OfficeWire.Block(index, mask, OfficeWire.Codec.Solid,
                        new byte[]{scratch[0],scratch[1],scratch[2],scratch[3]});
                    continue;
                }
                byte[] exact = Compress(scratch, size);
                int total = area.Width * area.Height * 4;
                // 小面积文字、纯色和简单线条优先无损。即使在省流档，JPEG 更大也不采用。
                if (!fixing && profile.Quality > 0 && exact.Length >= profile.MinBytes &&
                    size * 100 >= total * profile.ChangedPercent)
                {
                    byte[] preview = jpeg(frame, area, profile.Quality);
                    if (preview.Length > 0 && preview.Length * 10 < exact.Length * 9)
                    {
                        repair[index] = now + profile.Settle;
                        yield return new OfficeWire.Block(index, area.Mask, OfficeWire.Codec.Jpeg, preview);
                        continue;
                    }
                }
                if (mask == area.Mask) repair[index] = 0;
                yield return new OfficeWire.Block(index, mask, OfficeWire.Codec.Deflate, exact);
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

        private static byte[] Compress(byte[] bytes, int size)
        {
            using var output = new MemoryStream();
            using (var deflate = new DeflateStream(output, CompressionLevel.Fastest, true))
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
                    if (SameRow(before, current, pos, width)) continue;
                    mask |= 1 << i;
                    break;
                }
            }
            return mask;
        }

        private static bool SameRow(byte[] a, byte[] b, int offset, int count)
        {
#if NETFRAMEWORK
            // Framework 发行版不额外部署 System.Memory。每行是四字节像素的整数倍。
            int end = offset + count;
            for (; offset + 8 <= end; offset += 8)
                if (BitConverter.ToInt64(a, offset) != BitConverter.ToInt64(b, offset)) return false;
            return offset == end || BitConverter.ToInt32(a, offset) == BitConverter.ToInt32(b, offset);
#else
            return a.AsSpan(offset, count).SequenceEqual(b.AsSpan(offset, count));
#endif
        }
    }
}
