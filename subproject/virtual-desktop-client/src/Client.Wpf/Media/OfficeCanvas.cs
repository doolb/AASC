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
internal sealed class OfficeCanvas
{
    private readonly Guid id;
    private readonly bool lossless;
    private readonly Action<OfficeWire.Area,byte[],byte[]> decodeJpeg;
    private readonly OfficeWire.OfficeMode mode;
    private readonly OfficeClearCodec.Decoder? clearDecoder;
    private readonly OfficeRemoteFx.Workspace? rfxWorkspace;
    private readonly byte[] scratch = new byte[OfficeWire.Region * OfficeWire.Region * 4];
    // 只有完整增量到达后才修改画布。含复制时只做一次快照，向上、向下或多块交错都读取上一帧。
    private readonly System.Collections.Generic.List<OfficeWire.Block> pending = new();
    private byte[] sourcePixels = [];
    private readonly byte[] packed = new byte[OfficeYuv.Capacity];
    private readonly OfficeWire.Codec? negotiated;
    internal long YuvBlocks, YuvPreviews, ClearBlocks, RfxBlocks, RfxPreviews;
    internal string? Sampling { get; private set; }
    private int expected = 1, number, last = -1;
    private bool reset, gap, needReset = true;
    internal int Width { get; private set; }
    internal int Height { get; private set; }
    internal int Sequence { get; private set; }
    internal byte[] Pixels { get; private set; } = [];
    internal bool CanRepaint => number == 0 && !needReset && !gap;
    internal long JpegBlocks, ExactBlocks, Resets, Syncs, Copies, Palettes, Filters, PalettePreviews;

    internal OfficeCanvas(Guid id, bool lossless, Action<OfficeWire.Area,byte[],byte[]> decodeJpeg, string? yuvTier = null, OfficeWire.OfficeMode? negotiatedMode = null)
    {
        this.id = id;
        this.lossless = lossless;
        this.decodeJpeg = decodeJpeg;
        mode = negotiatedMode ?? (yuvTier != null ? OfficeWire.OfficeMode.Yuv : OfficeWire.OfficeMode.Legacy);
        negotiated = mode == OfficeWire.OfficeMode.Yuv ? OfficeYuv.ForTier(yuvTier ?? (lossless ? "lossless" : "economy")) : null;
        if (mode == OfficeWire.OfficeMode.ClearRfx)
        {
            clearDecoder = new OfficeClearCodec.Decoder();
            rfxWorkspace = new OfficeRemoteFx.Workspace();
        }
    }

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
                clearDecoder?.Reset();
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
                if (reset) Render(area, block);
                else pending.Add(block);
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
        if (needReset) { pending.Clear(); Syncs++; return OfficeResult.Sync; }
        if (pending.Exists(static block => block.Format == OfficeWire.Codec.Copy))
        {
            if (sourcePixels.Length != Pixels.Length) sourcePixels = new byte[Pixels.Length];
            Buffer.BlockCopy(Pixels, 0, sourcePixels, 0, Pixels.Length);
        }
        foreach (OfficeWire.Block block in pending)
            Render(new OfficeWire.Area(block.Index, Width, Height), block);
        pending.Clear();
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

    private void Render(OfficeWire.Area area, OfficeWire.Block block)
    {
        // 每条流只允许协商模式下的合法块格式，禁止用未协商扩展或旧格式绕过无损档约束。
        if (mode == OfficeWire.OfficeMode.ClearRfx)
        {
            bool allowed = block.Format is OfficeWire.Codec.Solid or OfficeWire.Codec.Copy or OfficeWire.Codec.ClearCodec or OfficeWire.Codec.RemoteFx
                || (lossless && block.Format == OfficeWire.Codec.Yuv444);
            if (!allowed) throw new InvalidDataException("办公画面与协商的 ClearCodec+RemoteFX 模式不一致");
        }
        else if (block.Format != OfficeWire.Codec.Copy &&
            (negotiated.HasValue ? block.Format != negotiated.Value : block.Format >= OfficeWire.Codec.Yuv420))
        {
            throw new InvalidDataException("办公画面与协商的色度档位不一致");
        }
        switch (block.Format)
        {
            case OfficeWire.Codec.ClearCodec:
                clearDecoder!.Decode(block.Data, area, block.Mask, lossless, reset, scratch);
                area.CopyTiles(block.Mask, Pixels, Width * 4, scratch, true);
                Sampling ??= ClearRfxLabel();
                ClearBlocks++;
                ExactBlocks++;
                break;
            case OfficeWire.Codec.RemoteFx:
                rfxWorkspace!.Decode(block.Data, area, block.Mask, lossless, Pixels, Width * 4, out bool rfxPreview);
                Sampling ??= ClearRfxLabel();
                RfxBlocks++;
                if (rfxPreview) RfxPreviews++;
                else if (lossless) ExactBlocks++;
                break;
            case OfficeWire.Codec.Yuv420:
            case OfficeWire.Codec.Yuv422:
            case OfficeWire.Codec.Yuv444:
                RenderYuv(area, block);
                break;
            case OfficeWire.Codec.Jpeg:
                Preview(area, block.Data);
                break;
            case OfficeWire.Codec.PalettePreview:
                if (lossless) throw new InvalidDataException("无损高清收到减色预览");
                Palette(block.Data, area.Bytes(block.Mask));
                area.CopyTiles(block.Mask, Pixels, Width * 4, scratch, true);
                PalettePreviews++;
                break;
            case OfficeWire.Codec.Copy:
                int x = BinaryPrimitives.ReadUInt16LittleEndian(block.Data);
                int y = BinaryPrimitives.ReadUInt16LittleEndian(block.Data.AsSpan(2));
                if (x > Width - area.Width || y > Height - area.Height ||
                    (negotiated.HasValue && !OfficeYuv.CanCopy(negotiated.Value, area, x, y, Width, Height)))
                    throw new InvalidDataException("办公复制来源超出上一帧画布");
                for (int row = 0; row < area.Height; row++)
                    Buffer.BlockCopy(sourcePixels, ((y + row) * Width + x) * 4,
                        Pixels, ((area.Y + row) * Width + area.X) * 4, area.Width * 4);
                if (mode == OfficeWire.OfficeMode.ClearRfx) Sampling ??= ClearRfxLabel();
                ExactBlocks++;
                Copies++;
                break;
            default:
                Exact(area, block);
                if (mode == OfficeWire.OfficeMode.ClearRfx) Sampling ??= ClearRfxLabel();
                break;
        }
    }

    private string ClearRfxLabel() => lossless ? "Clear+RFX 无损" : "Clear+RFX";

    private void RenderYuv(OfficeWire.Area area, OfficeWire.Block block)
    {
        byte[] data = block.Data;
        var layout = new OfficeYuv.Layout(block.Format, data[0]);
        int count = layout.Bytes(area, block.Mask);
        bool full = block.Format == OfficeWire.Codec.Yuv444;
        if (data.Length <= layout.Offset || count > packed.Length || full != lossless)
            throw new InvalidDataException("办公色度块与播放档位不符");
        if (layout.Mode is OfficeYuv.Raw or OfficeYuv.Solid)
        {
            if (data.Length != count + layout.Offset) throw new InvalidDataException("办公色度平面长度错误");
            Buffer.BlockCopy(data, layout.Offset, packed, 0, count);
        }
        else Inflate(data, layout.Offset, packed, count);
        if (layout.Mode == OfficeYuv.Sub || layout.Preview != 0)
            OfficeYuv.VisitPlanes(layout, area, block.Mask, packed, true);
        if (layout.Mode == OfficeYuv.Solid)
        {
            if (full) OfficeYuv.Restore444(packed, 0, 1, false, data[1], scratch, 0);
            else OfficeYuv.RestoreSubsampled(packed, 0, 1, 1, true, scratch, 0);
            MemoryMarshal.Cast<byte,int>(scratch.AsSpan(0, area.Bytes(block.Mask))).Fill(BitConverter.ToInt32(scratch, 0));
        }
        else
        {
            int src = 0, dest = 0;
            for (int i = 0; i < 16; i++)
            {
                if ((block.Mask & (1 << i)) == 0) continue;
                var tile = new OfficeYuv.Tile(area, i, layout);
                if (full) OfficeYuv.Restore444(packed, src, tile.Pixels, layout.ExtraX, data[1], scratch, dest);
                else OfficeYuv.RestoreSubsampled(packed, src, tile.Width, tile.Height,
                    block.Format == OfficeWire.Codec.Yuv420, scratch, dest);
                src += tile.Length;
                dest += tile.Pixels * 4;
            }
        }
        area.CopyTiles(block.Mask, Pixels, Width * 4, scratch, true);
        Sampling ??= mode == OfficeWire.OfficeMode.ClearRfx ? ClearRfxLabel() : OfficeYuv.Sampling(block.Format);
        YuvBlocks++;
        if (layout.Preview != 0) YuvPreviews++;
        else if (full) ExactBlocks++;
    }

    private static void Inflate(byte[] data, int offset, byte[] target, int count)
    {
        using var input = new BlockStream(data) { Position = offset };
        using var inflate = new DeflateStream(input, CompressionMode.Decompress);
        inflate.ReadExactly(target, 0, count);
        if (inflate.ReadByte() != -1) throw new InvalidDataException("办公解压长度超限");
    }

    private void Palette(byte[] data, int size)
    {
        int colors = data[0] + 1;
        int bits = OfficeWire.IndexBits(colors);
        int start = 1 + colors * 4;
        if (data.Length <= start) throw new InvalidDataException("办公调色板截断");
        int pixels = size / 4;
        int length = (pixels * bits + 7) / 8;
        Inflate(data, start, packed, length);
        int mask = (1 << bits) - 1;
        // 用 little-endian 顺序读入一个颜色。允许边缘小块最后一个字节只用了部分位。
        var palette = MemoryMarshal.Cast<byte, int>(data.AsSpan(1, colors * 4));
        var output = MemoryMarshal.Cast<byte, int>(scratch.AsSpan(0, size));
        for (int i = 0; i < pixels; i++)
        {
            int pos = i * bits;
            int index = (packed[pos >> 3] >> (pos & 7)) & mask;
            if (index >= colors) throw new InvalidDataException("办公调色板索引越界");
            output[i] = palette[index];
        }
    }

    private void Exact(OfficeWire.Area area, OfficeWire.Block block)
    {
        int size = area.Bytes(block.Mask);
        switch (block.Format)
        {
            case OfficeWire.Codec.Solid:
                MemoryMarshal.Cast<byte,int>(scratch.AsSpan(0,size)).Fill(BitConverter.ToInt32(block.Data,0));
                break;
            case OfficeWire.Codec.Palette:
                Palette(block.Data, size);
                Palettes++;
                break;
            case OfficeWire.Codec.Sub:
            case OfficeWire.Codec.Up:
                Inflate(block.Data, 0, packed, size);
                OfficeWire.Filter(area, block.Mask, packed, scratch, block.Format == OfficeWire.Codec.Up, true);
                Filters++;
                break;
            case OfficeWire.Codec.Deflate:
                Inflate(block.Data, 0, scratch, size);
                break;
            default:
                throw new InvalidDataException("不支持的办公压缩格式");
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
