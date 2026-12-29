using System;
using System.Collections.Generic;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>
    /// 同一掩码的无损表示直接比字节数。统计按流复用内存，避免滚动时每个区域都申请大数组。
    /// 颜色保留全部四个字节，不把桌面的第四通道固定成某个值。
    /// </summary>
    internal sealed partial class OfficeEncoder
    {
        private readonly Dictionary<int,byte> indexes = new Dictionary<int,byte>(256);
        private readonly int[] colors = new int[256];
        private readonly byte[] compact = new byte[OfficeWire.Region * OfficeWire.Region];
        private readonly byte[] filtered = new byte[OfficeWire.Region * OfficeWire.Region * 4];

        // 每个分量取最接近的等级。保留 0 和 255，颜色查表只用于标记为预览的表示。
        private static readonly byte[] BalancedLevels = Levels(32), EconomyLevels = Levels(16);
        private static byte[] Levels(int levels)
        {
            byte[] table = new byte[256];
            int max = levels - 1;
            for (int channel = 0; channel < table.Length; channel++)
            {
                int rounded = (channel * max + 127) / 255;
                table[channel] = (byte)((rounded * 255 + max / 2) / max);
            }
            return table;
        }

        private byte[]? TryPalette(int size, int limit, byte[]? levels = null)
        {
            indexes.Clear();
            int pixels = size >> 2;
            for (int i = 0; i < pixels; i++)
            {
                int offsetIn = i * 4;
                int rgba = levels == null ? BitConverter.ToInt32(scratch, offsetIn) :
                    levels[scratch[offsetIn]] | (levels[scratch[offsetIn+1]] << 8) |
                    (levels[scratch[offsetIn+2]] << 16) | (scratch[offsetIn+3] << 24);
                if (!indexes.TryGetValue(rgba, out byte color))
                {
                    if (indexes.Count >= 256 || (indexes.Count + 1) * 4 + 1 >= limit) return null;
                    color = (byte)indexes.Count;
                    colors[color] = rgba;
                    indexes.Add(rgba, color);
                }
                compact[i] = color;
            }
            if (indexes.Count < 2) return null;
            int bits = OfficeWire.IndexBits(indexes.Count);
            int length = (pixels * bits + 7) / 8;
            // 按像素低位在前打包，最后一个字节未用位保持为零。
            if (bits < 8)
            {
                int output = 0;
                for (int i = 0; i < pixels;)
                {
                    int value = 0;
                    for (int shift = 0; shift < 8 && i < pixels; shift += bits)
                        value |= compact[i++] << shift;
                    compact[output++] = (byte)value;
                }
            }
            byte[] compressed = Compress(compact, length, levels != null);
            int offset = indexes.Count * 4 + 1;
            if (offset + compressed.Length >= limit) return null;
            var result = new byte[offset + compressed.Length];
            result[0] = (byte)(indexes.Count - 1);
            Buffer.BlockCopy(colors, 0, result, 1, offset - 1);
            Buffer.BlockCopy(compressed, 0, result, offset, compressed.Length);
            return result;
        }

        private byte[] Lossless(OfficeWire.Area area, int mask, int size, out OfficeWire.Codec codec)
        {
            byte[] best = Compress(scratch, size);
            codec = OfficeWire.Codec.Deflate;
            if (!extended || best.Length < 36) return best;
            byte[]? palette = TryPalette(size, best.Length);
            if (palette != null)
            {
                codec = OfficeWire.Codec.Palette;
                best = palette;
            }
            // 量化前的调色板已经足够紧凑时结束。其余内容稀疏比较水平/垂直相邻像素，
            // 对高熵图片跳过额外压缩，避免每个采样周期重复压缩难以缩小的照片。
            if (best.Length * 16 < size || size < 512) return best;
            int horizontal = 0, vertical = 0, count = 0;
            int step = Math.Min(OfficeWire.Tile, area.Width) * 4;
            for (int i = step; i + 3 < size; i += 68)
            {
                horizontal += Distance(i, i - 4);
                vertical += Distance(i, i - step);
                count++;
            }
            if (Math.Min(horizontal,vertical) > count * 80) return best;
            bool up = vertical < horizontal;
            OfficeWire.Filter(area, mask, scratch, filtered, up, false);
            byte[] candidate = Compress(filtered, size);
            if (candidate.Length >= best.Length) return best;
            codec = up ? OfficeWire.Codec.Up : OfficeWire.Codec.Sub;
            return candidate;
        }

        private int Distance(int a, int b) => Math.Abs(scratch[a] - scratch[b]) +
            Math.Abs(scratch[a+1] - scratch[b+1]) + Math.Abs(scratch[a+2] - scratch[b+2]);
    }
}
