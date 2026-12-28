#nullable enable
using System;
using System.Buffers;
using System.Buffers.Binary;
using System.IO;
using System.IO.Hashing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using K4os.Compression.LZ4;
using ObfN_1C02;
using VirtualDesktop.Net;

namespace Aasc.VirtualDesktop.Host;

/// <summary>继续使用原版的消息池、AES 流与输入结构。流读写没有报文边界，须读满头和正文。</summary>
internal static class OriginalWire
{
    internal const int MaximumControlPayload = 8 * 1024 * 1024;

    internal static async Task<NetMessage> ReadControlAsync(Stream source, CancellationToken cancellationToken)
    {
        byte[] header = new byte[5];
        await source.ReadExactlyAsync(header, cancellationToken).ConfigureAwait(false);
        int length = BinaryPrimitives.ReadInt32BigEndian(header.AsSpan(1));
        if (length is < 0 or > MaximumControlPayload) throw new InvalidDataException("control_length");
        NetMessage packet = NetMessage.ObfM_21481((MessageType)header[0], length);
        if (length == 0) return packet;
        byte[] bytes = ArrayPool<byte>.Shared.Rent(length);
        try
        {
            await source.ReadExactlyAsync(bytes.AsMemory(0, length), cancellationToken).ConfigureAwait(false);
            bytes.AsSpan(0, length).CopyTo(packet.ObfM_2147C());
            // 扩充可读长度但保留正文的初始位置，供设置同步的 StreamReader 读取。
            packet.ObfM_21477(5 + length);
            return packet;
        }
        catch
        {
            packet.Dispose();
            throw;
        }
        finally { ArrayPool<byte>.Shared.Return(bytes, clearArray: true); }
    }
}

/// <summary>原版按启用的追踪能力截短帧尾。只接受明确的六种结构长度，不读取上一包的残留字段。</summary>
internal sealed class OriginalInputReader
{
    private readonly byte[] header = new byte[12];
    private readonly byte[] raw = new byte[ObfT_3DB4.ObfF_14B3A];
    private readonly byte[] compressed = new byte[LZ4Codec.MaximumOutputSize(ObfT_3DB4.ObfF_14B3A)];

    public ObfT_3DB4 Read(Stream source)
    {
        source.ReadExactly(header);
        int length = BinaryPrimitives.ReadInt32LittleEndian(header);
        if (length <= 0 || length > compressed.Length) throw new InvalidDataException($"input_length:{length}");
        source.ReadExactly(compressed.AsSpan(0, length));
        int size = LZ4Codec.Decode(compressed, 0, length, raw, 0, raw.Length);
        if (size != ObfT_3DB4.ObfF_14B3F && size != ObfT_3DB4.ObfF_14B3E &&
            size != ObfT_3DB4.ObfF_14B3D && size != ObfT_3DB4.ObfF_14B3C &&
            size != ObfT_3DB4.ObfF_14B3B && size != ObfT_3DB4.ObfF_14B3A)
            throw new InvalidDataException($"input_frame_size:{size}");
        if (XxHash3.HashToUInt64(raw.AsSpan(0, size)) != BinaryPrimitives.ReadUInt64LittleEndian(header.AsSpan(4)))
            throw new InvalidDataException("input_checksum");
        raw.AsSpan(size).Clear();
        return MemoryMarshal.Read<ObfT_3DB4>(raw);
    }
}
