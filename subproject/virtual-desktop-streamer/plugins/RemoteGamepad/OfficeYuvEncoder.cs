using System;
using VirtualDesktopClient.Shared;
using CodecKind = VirtualDesktopClient.Shared.OfficeWire.Codec;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal sealed partial class OfficeEncoder
    {
        private readonly YuvEncoder? planes;

        /// <summary>
        /// 单个发送流复用两个区域缓冲。色度转换发生在变化检测和整区复制之后，
        /// 静止桌面不重复转换，预览也不会反写用于比较的原始桌面。
        /// </summary>
        private sealed class YuvEncoder
        {
            internal readonly CodecKind Codec;
            private readonly byte[] planes = new byte[OfficeYuv.Capacity];
            private readonly byte[] work = new byte[OfficeYuv.Capacity];
            internal YuvEncoder(CodecKind codec) { Codec = codec; }

            internal OfficeWire.Block Encode(OfficeWire.Area area, int mask, byte[] pixels, int bytes,
                                              int threshold, int pressure, out bool preview)
            {
                preview = false;
                bool full = Codec == CodecKind.Yuv444;
                byte constant = pixels[3];
                if (Solid(pixels, bytes))
                {
                    if (full) Reversible(pixels, 0, 1, 0, false);
                    else Subsample(pixels, 0, 1, 1, 0, true);
                    return Block(OfficeYuv.Solid, planes, full ? 4 : 3);
                }

                int flags = 0;
                if (full)
                {
                    for (int i = 7; i < bytes; i += 4)
                    {
                        if (pixels[i] == constant) continue;
                        flags = OfficeYuv.VaryingX;
                        break;
                    }
                }
                var layout = new OfficeYuv.Layout(Codec, flags);
                int size = 0, src = 0;
                for (int i = 0; i < 16; i++)
                {
                    if ((mask & (1 << i)) == 0) continue;
                    var tile = new OfficeYuv.Tile(area, i, layout);
                    if (full) Reversible(pixels, src, tile.Pixels, size, layout.ExtraX);
                    else Subsample(pixels, src, tile.Width, tile.Height, size, Codec == CodecKind.Yuv420);
                    size += tile.Length;
                    src += tile.Pixels * 4;
                }

                byte[] encoded = Compress(planes, size);
                int best = Math.Min(size, encoded.Length);
                int mode = OfficeYuv.Deflate;
                // 比较在同一采样精度下的实际字节数。渐变色先差分通常能用极小的游程表示。
                // 随机噪声略过第二次完整压缩，避免把省流的收益消耗在编码等待上。
                if (best >= 300 && best * 8 < size * 7)
                {
                    Buffer.BlockCopy(planes, 0, work, 0, size);
                    OfficeYuv.VisitPlanes(new OfficeYuv.Layout(Codec, flags | OfficeYuv.Sub), area, mask, work, false);
                    byte[] candidate = Compress(work, size);
                    if (candidate.Length < best)
                    {
                        mode = OfficeYuv.Sub;
                        encoded = candidate;
                        best = candidate.Length;
                    }
                }

                // 大面积变化时，优先消除高频残差。静态补清和可逆档从不进入此分支。
                // 保留每个档位的采样网格，小变化及压缩收益不足的区域直接送完整精度。
                if (!full && best >= threshold)
                {
                    int quality = Math.Min(6, (Codec == CodecKind.Yuv420 ? 3 : 2) + Math.Max(0, pressure));
                    int header = OfficeYuv.Deflate | (quality << 2);
                    Buffer.BlockCopy(planes, 0, work, 0, size);
                    OfficeYuv.VisitPlanes(new OfficeYuv.Layout(Codec, header), area, mask, work, false);
                    byte[] candidate = Compress(work, size);
                    if (candidate.Length * 10 < best * 9)
                    {
                        preview = true;
                        return Block(header, candidate, candidate.Length);
                    }
                }
                return best == size ? Block(flags, planes, size) : Block(flags | mode, encoded, best);

                OfficeWire.Block Block(int header, byte[] data, int length)
                {
                    int offset = full && (header & OfficeYuv.VaryingX) == 0 ? 2 : 1;
                    var result = new byte[offset + length];
                    result[0] = (byte)header;
                    if (offset == 2) result[1] = constant;
                    Buffer.BlockCopy(data, 0, result, offset, length);
                    return new OfficeWire.Block(area.Index, mask, Codec, result);
                }
            }

            private void Reversible(byte[] pixels, int src, int count, int dest, bool extraX)
            {
                int u = dest + count, v = u + count, signs = v + count, x = signs + (count + 3) / 4;
                Array.Clear(planes, signs, x - signs);
                for (int i = 0; i < count; i++, src += 4)
                {
                    int g = pixels[src + 1], cb = pixels[src] - g, cr = pixels[src + 2] - g;
                    planes[dest + i] = (byte)(g + ((cb + cr) >> 2));
                    planes[u + i] = unchecked((byte)cb);
                    planes[v + i] = unchecked((byte)cr);
                    int sign = (cb < 0 ? 1 : 0) | (cr < 0 ? 2 : 0);
                    planes[signs + (i >> 2)] |= (byte)(sign << (2 * (i & 3)));
                    if (extraX) planes[x + i] = pixels[src + 3];
                }
            }

            // 全范围亮度采用 77/150/29 整数权重。先对有效像素求和，再一次性计算并取整色差；
            // 不能先把单个像素截断为 8 位再平均，否则细小彩色文字会产生额外色偏。
            private void Subsample(byte[] pixels, int src, int width, int height, int dest, bool halfHeight)
            {
                int u = dest + width * height;
                int v = u + ((width + 1) / 2) * (halfHeight ? (height + 1) / 2 : height);
                int rows = halfHeight ? 2 : 1;
                for (int y = 0; y < height; y += rows)
                {
                    int end = Math.Min(height, y + rows);
                    for (int x = 0; x < width; x += 2)
                    {
                        int sb = 0, sg = 0, sr = 0;
                        int limit = Math.Min(width, x + 2);
                        for (int row = y; row < end; row++)
                        {
                            int p = row * width + x;
                            for (int col = x; col < limit; col++, p++)
                            {
                                int pos = src + p * 4;
                                int b = pixels[pos], g = pixels[pos + 1], r = pixels[pos + 2];
                                planes[dest + p] = (byte)((77 * r + 150 * g + 29 * b + 128) >> 8);
                                sb += b;
                                sg += g;
                                sr += r;
                            }
                        }
                        int divisor = (end - y) * (limit - x) * 256;
                        int center = 128 * divisor + divisor / 2;
                        planes[u++] = OfficeYuv.Clamp((center - 43 * sr - 85 * sg + 128 * sb) / divisor);
                        planes[v++] = OfficeYuv.Clamp((center + 128 * sr - 107 * sg - 21 * sb) / divisor);
                    }
                }
            }
        }
    }
}
