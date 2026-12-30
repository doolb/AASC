using System;
using System.IO;
using Codec = VirtualDesktopClient.Shared.OfficeWire.Codec;

namespace VirtualDesktopClient.Shared
{
    /// <summary>
    /// VDF1 色度块的布局。每个 32×32 小块按 Y、U、V 顺序写入，边缘不补零；
    /// 每个 128×128 区域共享压缩头。偏移完全由掩码和真实几何计算，不从网络读取数组长度。
    /// </summary>
    internal static class OfficeYuv
    {
        internal const int Capacity = OfficeWire.Region * OfficeWire.Region * 17 / 4;
        internal const int Raw = 0, Deflate = 1, Sub = 2, Solid = 3, Storage = 3, VaryingX = 32;

        internal static Codec ForTier(string tier) => tier switch
        {
            "economy" => Codec.Yuv420,
            "balanced" => Codec.Yuv422,
            "lossless" => Codec.Yuv444,
            _ => throw new InvalidDataException("未知办公色度档位")
        };

        internal static string Sampling(Codec codec) => codec switch
        {
            Codec.Yuv420 => "4:2:0",
            Codec.Yuv422 => "4:2:2",
            Codec.Yuv444 => "4:4:4",
            _ => throw new InvalidDataException("无效办公色度格式")
        };

        internal static bool CanCopy(Codec codec, OfficeWire.Area area, int x, int y, int width, int height)
        {
            if (codec == Codec.Yuv444) return true;
            // 奇数宽高时，末格只包含一个样本。不能把完整格的平均色差复制到半格。
            if ((x & 1) != 0 || ((area.Width & 1) != 0 && x + area.Width != width)) return false;
            return codec == Codec.Yuv422 || ((y & 1) == 0 && ((area.Height & 1) == 0 || y + area.Height == height));
        }

        internal readonly struct Layout
        {
            internal readonly Codec Format;
            internal readonly bool ExtraX;
            internal readonly int Preview, Offset, Mode;

            internal Layout(Codec format, int flags)
            {
                Format = format;
                Mode = flags & Storage;
                Preview = (flags >> 2) & 7;
                ExtraX = (flags & VaryingX) != 0;
                bool full = format == Codec.Yuv444;
                if ((flags & ~63) != 0 || Preview > 6 || (Mode == Sub && Preview != 0) || (full && Preview != 0) || (!full && ExtraX) ||
                    (Mode == Solid && (Preview != 0 || ExtraX)))
                    throw new InvalidDataException("无效办公色度块标志");
                // BGRX 的 X 在有损档显示时固定不透明。可逆档把常量 X 放在头内，否则逐块保留 X 平面。
                Offset = full && !ExtraX ? 2 : 1;
            }

            internal int Bytes(OfficeWire.Area area, int mask)
            {
                if (Mode == Solid) return Format == Codec.Yuv444 ? 4 : 3;
                int count = 0;
                for (int i = 0; i < 16; i++)
                {
                    if ((mask & (1 << i)) == 0) continue;
                    count += new Tile(area, i, this).Length;
                }
                return count;
            }
        }

        internal readonly struct Tile
        {
            internal readonly int Width, Height, Pixels, Cw, Ch, Chroma, Length;
            internal Tile(OfficeWire.Area area, int index, Layout layout)
            {
                Width = Math.Min(OfficeWire.Tile, area.Width - (index % 4) * OfficeWire.Tile);
                Height = Math.Min(OfficeWire.Tile, area.Height - (index / 4) * OfficeWire.Tile);
                bool full = layout.Format == Codec.Yuv444;
                Pixels = Width * Height;
                Cw = full ? Width : (Width + 1) / 2;
                Ch = layout.Format == Codec.Yuv420 ? (Height + 1) / 2 : Height;
                Chroma = Cw * Ch;
                Length = Pixels + 2 * Chroma + (full ? (Pixels + 3) / 4 : 0) + (layout.ExtraX ? Pixels : 0);
            }
        }

        internal static byte Clamp(int value) => (byte)(value < 0 ? 0 : value > 255 ? 255 : value);

        // 原始 4:4:4 使用可逆整数色彩变换。色差为有符号 9 位，每四个像素共用一个符号字节。
        // 避免先取整为 8 位 Cb/Cr，后者即使保留全部采样点也无法保证 RGB 无损。
        internal static void Restore444(byte[] input, int src, int pixels, bool extraX, byte constant,
                                        byte[] output, int dest)
        {
            int u = src + pixels, v = u + pixels, signs = v + pixels, x = signs + (pixels + 3) / 4;
            for (int i = 0; i < pixels; i++, dest += 4)
            {
                int sign = input[signs + (i >> 2)] >> ((i & 3) * 2);
                int cb = input[u + i] - ((sign & 1) << 8);
                int cr = input[v + i] - ((sign & 2) << 7);
                int g = input[src + i] - ((cb + cr) >> 2);
                int b = g + cb, r = g + cr;
                if ((uint)(r | g | b) > 255) throw new InvalidDataException("办公可逆色差越界");
                output[dest] = (byte)b;
                output[dest + 1] = (byte)g;
                output[dest + 2] = (byte)r;
                output[dest + 3] = extraX ? input[x + i] : constant;
            }
        }

        internal static void RestoreSubsampled(byte[] input, int src, int width, int height, bool halfHeight,
                                                 byte[] output, int dest)
        {
            int cw = (width + 1) / 2, u = src + width * height;
            int v = u + cw * (halfHeight ? (height + 1) / 2 : height);
            for (int y = 0; y < height; y++)
            {
                int row = (halfHeight ? y / 2 : y) * cw;
                for (int x = 0; x < width; x++, dest += 4)
                {
                    int index = row + x / 2;
                    int luma = input[src++], cb = input[u + index] - 128, cr = input[v + index] - 128;
                    output[dest] = Clamp(luma + ((454 * cb + 128) >> 8));
                    output[dest + 1] = Clamp(luma - ((88 * cb + 183 * cr + 128) >> 8));
                    output[dest + 2] = Clamp(luma + ((359 * cr + 128) >> 8));
                    output[dest + 3] = 255;
                }
            }
        }

        // 对相邻亮度或色差做逐级配对。每对保存均值与量化差，奇数末尾直接保留。
        // 最粗只到 8×8。大面积变化时先舍弃细节，静止后再次传输本档的完整平面。
        // 预览级别越高，细节阈值越大。每一级都在相同的采样平面内计算。
        internal static void PreviewPlane(byte[] data, int start, int width, int height, int quality, bool restore)
        {
            for (int step = restore ? 4 : 1; step is >= 1 and <= 4; step = restore ? step / 2 : step * 2)
            {
                // 高压力下最后两级只保留明显的对比边缘。细节的取值范围是 -255 至 255，
                // 位移达到 8 时仍能表示黑白边缘，解码后按通道饱和处理。
                int shift = Math.Max(2, Math.Min(8, quality + (quality >= 5 ? 2 : 1) +
                    (step == 1 ? 1 : step == 4 ? -1 : 0)));
                if (restore) Vertical();
                for (int y = 0; y < height; y += step)
                {
                    int p = start + y * width;
                    for (int x = 0; x + step < width; x += 2 * step)
                        Pair(data, p + x, p + x + step, shift, restore);
                }
                if (!restore) Vertical();

                void Vertical()
                {
                    for (int y = 0; y + step < height; y += 2 * step)
                    {
                        int p = start + y * width;
                        for (int x = 0; x < width; x += 2 * step)
                            Pair(data, p + x, p + x + step * width, shift, restore);
                    }
                }
            }
        }

        private static void Pair(byte[] data, int a, int b, int shift, bool restore)
        {
            int first = data[a], second = data[b];
            if (restore)
            {
                int delta = unchecked((sbyte)second) << shift;
                data[a] = Clamp(first + (delta >> 1));
                data[b] = Clamp(first - ((delta + 1) >> 1));
                return;
            }
            int diff = first - second;
            int magnitude = (Math.Abs(diff) + (1 << (shift - 2))) >> shift;
            data[a] = (byte)((first + second + 1) >> 1);
            data[b] = unchecked((byte)(diff < 0 ? -magnitude : magnitude));
        }

        internal static void VisitPlanes(Layout layout, OfficeWire.Area area, int mask, byte[] data, bool restore)
        {
            int pos = 0;
            for (int i = 0; i < 16; i++)
            {
                if ((mask & (1 << i)) == 0) continue;
                var tile = new Tile(area, i, layout);
                Plane(data, pos, tile.Width, tile.Height, layout, restore);
                Plane(data, pos + tile.Pixels, tile.Cw, tile.Ch, layout, restore);
                Plane(data, pos + tile.Pixels + tile.Chroma, tile.Cw, tile.Ch, layout, restore);
                pos += tile.Length;
            }
        }

        private static void Plane(byte[] data, int start, int width, int height, Layout layout, bool restore)
        {
            if (layout.Preview != 0) PreviewPlane(data, start, width, height, layout.Preview, restore);
            if (layout.Mode != Sub) return;
            // 仅对完整精度的平面使用行差分。编码反向走，解码正向走，跳过每行的第一个字节。
            for (int row = start; row < start + width * height; row += width)
            {
                if (restore)
                    for (int x = row + 1; x < row + width; x++) data[x] = unchecked((byte)(data[x] + data[x - 1]));
                else
                    for (int x = row + width - 1; x > row; x--) data[x] = unchecked((byte)(data[x] - data[x - 1]));
            }
        }
    }
}
