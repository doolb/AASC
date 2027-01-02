using System;
using System.Collections.Generic;
using System.IO;

namespace VirtualDesktopClient.Shared
{
    /// <summary>
    /// 插件 v2 的办公增量格式。每个区域最多 4×4 个小块，边缘按屏幕真实大小裁切。
    /// 编号固定按行从左到右，既能直接定位，又能在接收时拒绝重复、越界和重排。
    /// </summary>
    internal static class OfficeWire
    {
        internal const byte Kind = 5;
        // 只在本流的 office.start 主动声明解码能力。旧宿主忽略 data 字段，旧客户端不会收到新格式。
        internal const string Extensions = "vdf1.copy-palette-filter.2";
        // 双方按流选择色度扩展。拒绝将客户端的一次协商沿用到下次连接或重选的档位。
        internal const string YuvExtensions = "vdf1.copy-yuv.3";
        // 双方按流选择 ClearCodec + RemoteFX 混合扩展（参考 FreeRDP），旧端自动回退 Yuv 或基础 VDF1。
        internal const string ClearRfxExtensions = "vdf1.clear-rfx.4";
        internal enum OfficeMode : byte { Legacy, Yuv, ClearRfx }
        internal const int Tile = 32, Region = Tile * 4;
        internal const int MaxPixels = 16 * 1024 * 1024;
        internal const int MaxPacket = 96 * 1024;
        internal const int MaxBlock = Region * Region * 4 + 1024;
        private const int Magic = 0x31464456; // VDF1，小端
        private const int Header = 36, Prefix = 9;

        internal static int Columns(int width) => (width + Region - 1) / Region;
        internal static int Regions(int width, int height)
        {
            if (width <= 0 || height <= 0 || width > 8192 || height > 8192 || (long)width * height > MaxPixels)
                throw new InvalidDataException("办公画面尺寸超出限制");
            return Columns(width) * Columns(height);
        }

        internal readonly struct Area
        {
            internal readonly int X, Y, Width, Height, Index, Mask;
            internal Area(int index, int width, int height)
            {
                if ((uint)index >= (uint)Regions(width, height)) throw new InvalidDataException("办公画面区域越界");
                Index = index;
                int cols = Columns(width);
                X = index % cols * Region;
                Y = index / cols * Region;
                Width = Math.Min(Region, width - X);
                Height = Math.Min(Region, height - Y);
                int rowBits = (1 << ((Width + Tile - 1) / Tile)) - 1;
                Mask = 0;
                for (int row = 0; row < Height; row += Tile) Mask |= rowBits << (row / Tile * 4);
            }

            internal int Bytes(int mask)
            {
                if (mask == 0 || (mask & ~Mask) != 0) throw new InvalidDataException("无效办公块掩码");
                int size = 0;
                for (int i = 0; i < 16; i++)
                    if ((mask & (1 << i)) != 0)
                        size += Math.Min(Tile, Width - i % 4 * Tile) * Math.Min(Tile, Height - i / 4 * Tile) * 4;
                return size;
            }

            // 无损数据按小块连续排列；JPEG 解码后为整块扫描行。两种布局不能混用。
            internal void CopyTiles(int mask, byte[] desktop, int stride, byte[] compact, bool writing)
            {
                int offset = 0;
                for (int i = 0; i < 16; i++)
                {
                    if ((mask & (1 << i)) == 0) continue;
                    int left = i % 4 * Tile, top = i / 4 * Tile;
                    int length = Math.Min(Tile, Width - left) * 4;
                    int pos = (Y + top) * stride + (X + left) * 4;
                    for (int y = top; y < Math.Min(top + Tile, Height); y++, pos += stride)
                    {
                        if (writing) Buffer.BlockCopy(compact, offset, desktop, pos, length);
                        else Buffer.BlockCopy(desktop, pos, compact, offset, length);
                        offset += length;
                    }
                }
            }
        }

        // VDF1 旧编号不可排序或复用。Copy 引用上一个已确认的完整画布，不依赖本帧块的发送顺序。
        internal enum Codec : byte { Deflate, Jpeg, Solid, Copy, Palette, Sub, Up, PalettePreview, Yuv420, Yuv422, Yuv444, ClearCodec, RemoteFx }

        // 可逆 4:4:4 每像素最多需要 8+9+9+8 位。只放宽对应块，旧格式和整包限额不变。
        private static int Limit(Codec codec) => codec == Codec.Yuv444 ? Region * Region * 17 / 4 + 1 : MaxBlock;

        internal static int IndexBits(int colors)
        {
            if (colors < 2 || colors > 256) throw new InvalidDataException("无效索引色数量");
            return colors <= 2 ? 1 : colors <= 4 ? 2 : colors <= 16 ? 4 : 8;
        }

        // PNG 的 Sub / Up 在这里用于 VDF1 的像素数据。每个小块独立从零预测，
        // 每行使用实际边缘宽度，掩码有空洞时绝不借用相邻小块的像素。
        internal static void Filter(Area area, int mask, byte[] source, byte[] output, bool up, bool restore)
        {
            int offset = 0;
            for (int i = 0; i < 16; i++)
            {
                if ((mask & (1 << i)) == 0) continue;
                int stride = Math.Min(Tile, area.Width - (i % 4) * Tile) * 4;
                int rows = Math.Min(Tile, area.Height - (i / 4) * Tile);
                for (int row = 0; row < rows; row++, offset += stride)
                {
                    int start = up ? (row == 0 ? stride : 0) : 4;
                    if (start != 0) Buffer.BlockCopy(source, offset, output, offset, start);
                    int delta = up ? stride : 4;
                    if (restore)
                    {
                        for (int j = offset + start; j < offset + stride; j++)
                            output[j] = unchecked((byte)(source[j] + output[j - delta]));
                    }
                    else
                    {
                        for (int j = offset + start; j < offset + stride; j++)
                            output[j] = unchecked((byte)(source[j] - source[j - delta]));
                    }
                }
            }
        }

        internal sealed class Block
        {
            internal readonly int Index, Mask;
            internal readonly Codec Format;
            internal bool Jpeg => Format == Codec.Jpeg;
            internal readonly byte[] Data;
            internal Block(int index, int mask, Codec format, byte[] data)
            { Index = index; Mask = mask; Format = format; Data = data; }
        }

        internal sealed class Part
        {
            internal Guid Stream;
            internal int Sequence, Width, Height, Number;
            internal bool Reset, Final;
            internal readonly List<Block> Blocks = new List<Block>();
        }

        // 每个 WebSocket 消息独立封装。边生成边发送，等待下一条前释放共享发送锁。
        internal static IEnumerable<byte[]> Pack(Guid id, int sequence, int width, int height, bool reset, IEnumerable<Block> input)
        {
            int count = Regions(width, height);
            using var it = input.GetEnumerator();
            bool more = it.MoveNext();
            int number = 0, previous = -1;
            while (more)
            {
                using var bytes = new MemoryStream();
                using var writer = new BinaryWriter(bytes);
                bytes.Position = Header;
                int records = 0;
                while (more)
                {
                    Block b = it.Current;
                    if (b.Data.Length < 1 || b.Data.Length > Limit(b.Format) || b.Index <= previous || b.Index >= count)
                        throw new InvalidDataException($"无效办公区域 {b.Index}/{count}，前序 {previous}，长度 {b.Data.Length}");
                    if (bytes.Position + Prefix + b.Data.Length > MaxPacket) break;
                    writer.Write((ushort)b.Index);
                    writer.Write((ushort)b.Mask);
                    writer.Write((byte)b.Format);
                    writer.Write(b.Data.Length);
                    writer.Write(b.Data);
                    previous = b.Index;
                    records++;
                    more = it.MoveNext();
                }
                bytes.Position = 0;
                writer.Write(Magic);
                writer.Write(id.ToByteArray());
                writer.Write(sequence);
                writer.Write((ushort)width);
                writer.Write((ushort)height);
                writer.Write(number++);
                writer.Write(reset);
                writer.Write(!more);
                writer.Write((ushort)records);
                yield return bytes.ToArray();
            }
        }

        internal static Part Unpack(byte[] bytes)
        {
            if (bytes.Length <= Header || bytes.Length > MaxPacket) throw new InvalidDataException("办公分片长度无效");
            using var stream = new MemoryStream(bytes, false);
            using var reader = new BinaryReader(stream);
            if (reader.ReadInt32() != Magic) throw new InvalidDataException("未知办公协议");
            var part = new Part {
                Stream = new Guid(reader.ReadBytes(16)), Sequence = reader.ReadInt32(),
                Width = reader.ReadUInt16(), Height = reader.ReadUInt16(), Number = reader.ReadInt32()
            };
            int reset = reader.ReadByte(), final = reader.ReadByte(), records = reader.ReadUInt16();
            int count = Regions(part.Width, part.Height);
            if (reset > 1 || final > 1 || part.Stream == Guid.Empty || part.Sequence <= 0 ||
                (uint)part.Number >= count || records < 1 || records > count)
                throw new InvalidDataException("办公分片头无效");
            part.Reset = reset == 1;
            part.Final = final == 1;
            for (int i = 0; i < records; i++)
            {
                var area = new Area(reader.ReadUInt16(), part.Width, part.Height);
                int mask = reader.ReadUInt16(), codec = reader.ReadByte(), length = reader.ReadInt32();
                area.Bytes(mask);
                if (codec > (int)Codec.RemoteFx || (codec >= (int)Codec.Yuv420 && codec <= (int)Codec.Yuv444 && length < 2) ||
                    (codec == (int)Codec.ClearCodec && length < 2) || (codec == (int)Codec.RemoteFx && length < 3) ||
                    (codec == (int)Codec.Solid && length != 4) ||
                    (codec == (int)Codec.Copy && (reset != 0 || mask != area.Mask || length != 4)) ||
                    (codec == (int)Codec.Palette && length < 10) ||
                    (codec == (int)Codec.PalettePreview && (length < 10 || reset != 0)) ||
                    (codec == (int)Codec.Jpeg && mask != area.Mask) || length < 1 ||
                    length > Limit((Codec)codec) || length > stream.Length - stream.Position)
                    throw new InvalidDataException("办公画面块格式错误");
                part.Blocks.Add(new Block(area.Index, mask, (Codec)codec, reader.ReadBytes(length)));
            }
            if (stream.Position != stream.Length) throw new InvalidDataException("办公分片尾部有多余数据");
            return part;
        }
    }
}
