using System;
using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Media;

internal enum OfficeResult { Ignore, Pending, Sync, Present }

/// <summary>
/// 只有收到连续的最后一个分片才允许显示。部分画布不重绘，丢片后等宿主按下一序号完整覆盖。
/// 一个播放线程独占像素和解压缓冲，重新连接后不能沿用之前的基线。
/// </summary>
internal sealed class OfficeCanvas(Guid id, bool lossless, Action<OfficeWire.Area,byte[],byte[]> decodeJpeg)
{
    private readonly byte[] scratch = new byte[OfficeWire.Region * OfficeWire.Region * 4];
    private int expected = 1, number, last = -1;
    private bool reset, gap, needReset = true;
    internal int Width { get; private set; }
    internal int Height { get; private set; }
    internal int Sequence { get; private set; }
    internal byte[] Pixels { get; private set; } = [];
    internal bool CanRepaint => number == 0 && !needReset && !gap;
    internal long JpegBlocks, ExactBlocks, Resets, Syncs;

    internal OfficeResult Apply(byte[] message)
    {
        OfficeWire.Part part = OfficeWire.Unpack(message);
        if (part.Stream != id || part.Sequence < expected) return OfficeResult.Ignore;
        if (part.Sequence != expected || part.Number != number) gap = true;
        if (number == 0 && !gap)
        {
            reset = part.Reset;
            if (!reset && (needReset || Width != part.Width || Height != part.Height)) gap = true;
            if (reset)
            {
                Width = part.Width;
                Height = part.Height;
                if (Pixels.Length != Width * Height * 4) Pixels = new byte[Width * Height * 4];
            }
        }
        if (part.Reset != reset || Width != part.Width || Height != part.Height) gap = true;
        number++;
        if (!gap)
        {
            foreach (OfficeWire.Block block in part.Blocks)
            {
                var area = new OfficeWire.Area(block.Index, Width, Height);
                if (block.Index <= last || (reset && (block.Index != last + 1 || block.Mask != area.Mask)))
                {
                    gap = true;
                    break;
                }
                last = block.Index;
                if (block.Jpeg) Preview(area, block.Data);
                else Exact(area, block);
            }
        }
        if (!part.Final) return OfficeResult.Pending;
        if (reset && !gap && last + 1 != OfficeWire.Regions(Width, Height)) gap = true;
        Sequence = part.Sequence;
        expected = checked(Sequence + 1);
        number = 0;
        last = -1;
        needReset = gap;
        gap = false;
        if (needReset) { Syncs++; return OfficeResult.Sync; }
        if (reset) Resets++;
        return OfficeResult.Present;
    }

    // 部分运行库会把截断的 DEFLATE 流当成 EOF，明确区分压缩结尾和读取超界。
    private sealed class BlockStream(byte[] bytes) : MemoryStream(bytes, false)
    {
        public override int Read(byte[] buffer, int offset, int count)
        {
            if (count > 0 && Position >= Length) throw new InvalidDataException("办公压缩块被截断");
            return base.Read(buffer, offset, count);
        }
        public override int Read(Span<byte> buffer)
        {
            if (!buffer.IsEmpty && Position >= Length) throw new InvalidDataException("办公压缩块被截断");
            return base.Read(buffer);
        }
    }

    private void Exact(OfficeWire.Area area, OfficeWire.Block block)
    {
        int size = area.Bytes(block.Mask);
        if (block.Format == OfficeWire.Codec.Solid)
        {
            MemoryMarshal.Cast<byte,int>(scratch.AsSpan(0,size)).Fill(BitConverter.ToInt32(block.Data,0));
        }
        else
        {
            using var input = new BlockStream(block.Data);
            using var inflate = new DeflateStream(input, CompressionMode.Decompress);
            inflate.ReadExactly(scratch, 0, size);
            if (inflate.ReadByte() != -1) throw new InvalidDataException("办公解压长度超限");
        }
        area.CopyTiles(block.Mask, Pixels, Width * 4, scratch, true);
        ExactBlocks++;
    }

    private void Preview(OfficeWire.Area area, byte[] data)
    {
        if (lossless) throw new InvalidDataException("无损高清收到有损区域");
        // 只接受宿主发出的基线 JPEG，在交给系统图片解码器之前限制尺寸。
        if (!ValidJpeg(data, area.Width, area.Height)) throw new InvalidDataException("办公 JPEG 头部或尺寸错误");
        decodeJpeg(area, data, scratch);
        int stride = area.Width * 4;
        for (int y = 0; y < area.Height; y++)
            Buffer.BlockCopy(scratch, y * stride, Pixels, ((area.Y + y) * Width + area.X) * 4, stride);
        JpegBlocks++;
    }

    private static bool ValidJpeg(ReadOnlySpan<byte> data, int width, int height)
    {
        if (data.Length < 12 || data[0] != 255 || data[1] != 216) return false;
        int offset = 2;
        bool found = false;
        while (offset + 4 <= data.Length)
        {
            if (data[offset++] != 255) return false;
            int marker = data[offset++];
            int length = BinaryPrimitives.ReadUInt16BigEndian(data[offset..]);
            if (length < 2 || length > data.Length - offset) return false;
            if (marker == 0xda) return found;
            if (marker == 0xc0)
            {
                if (found || length < 8 || data[offset+2] != 8 ||
                    BinaryPrimitives.ReadUInt16BigEndian(data[(offset+3)..]) != height ||
                    BinaryPrimitives.ReadUInt16BigEndian(data[(offset+5)..]) != width) return false;
                found = true;
            }
            else if (marker is not (>= 0xe0 and <= 0xef or 0xfe or 0xdb or 0xc4 or 0xdd)) return false;
            offset += length;
        }
        return false;
    }
}
