using System;
using System.IO;
using System.IO.Compression;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>无第三方依赖的 PNG 与 Windows CF_DIB(24/32-bit) 双向编解码器，兼容 net471 与 net10.0。</summary>
    internal static class ClipboardImageCodec
    {
        internal const int MaxImageBytes = 8 * 1024 * 1024;
        internal const int MaxDimension = 8192;
        internal const long MaxPixels = 64L * 1024 * 1024;
        private static readonly byte[] PngSignature = { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };
        private static readonly uint[] CrcTable = BuildCrcTable();

        internal static bool IsValidPng(byte[]? data)
        {
            if (data == null || data.Length < 33 || data.Length > MaxImageBytes) return false;
            for (int i = 0; i < PngSignature.Length; i++)
                if (data[i] != PngSignature[i]) return false;
            // 在任何平台的解码和本地分配之前校验 IHDR 与有效像素边界。
            if(ReadUInt32BE(data,8)!=13||ReadUInt32BE(data,12)!=0x49484452)return false;
            uint w=ReadUInt32BE(data,16),h=ReadUInt32BE(data,20);
            return w>0&&w<=MaxDimension&&h>0&&h<=MaxDimension&&(long)w*h<=MaxPixels;
        }

        /// <summary>将 Windows CF_DIB / CF_DIBV5 字节流编码为无损 32-bit RGBA PNG。</summary>
        internal static byte[] EncodeDibToPng(byte[] dib)
        {
            if (dib == null || dib.Length < 40) throw new InvalidDataException("DIB 数据长度无效");
            int headerSize = ReadInt32LE(dib, 0);
            if (headerSize < 40 || headerSize > dib.Length) throw new InvalidDataException("DIB 头部大小无效");
            int width = ReadInt32LE(dib, 4);
            int rawHeight = ReadInt32LE(dib, 8);
            int planes = ReadUInt16LE(dib, 12);
            int bitCount = ReadUInt16LE(dib, 14);
            int compression = ReadInt32LE(dib, 16);
            int clrUsed = ReadInt32LE(dib, 32);

            if (planes != 1 || width <= 0 || rawHeight == 0) throw new InvalidDataException("DIB 尺寸或平面数无效");
            bool topDown = rawHeight < 0;
            int height = Math.Abs(rawHeight);
            if (width > MaxDimension || height > MaxDimension || (long)width * height > MaxPixels)
                throw new InvalidDataException("DIB 图片分辨率超出限制");
            if (bitCount != 24 && bitCount != 32)
                throw new InvalidDataException($"暂不支持 {bitCount} 位 DIB 图片");
            // 仅支持 BI_RGB(0) 与 32-bit BI_BITFIELDS(3)
            if (compression != 0 && !(compression == 3 && bitCount == 32))
                throw new InvalidDataException($"暂不支持压缩类型 {compression} 的 DIB 图片");

            int pixelOffset = headerSize;
            if (compression == 3 && headerSize == 40) pixelOffset += 12;
            else if (clrUsed > 0 && headerSize == 40) pixelOffset += clrUsed * 4;

            int bytesPerPixel = bitCount / 8;
            int stride = ((width * bytesPerPixel + 3) / 4) * 4;
            long needed = pixelOffset + (long)stride * height;
            if (needed > dib.Length) throw new InvalidDataException("DIB 像素数据不完整");

            // 识别 32-bit 是否存在非零 Alpha；若全为 0（如旧版 GDI 截图未填 Alpha）则视为不透明 255。
            bool hasAlpha = false;
            if (bitCount == 32)
            {
                for (int y = 0; y < height && !hasAlpha; y++)
                {
                    int rowStart = pixelOffset + y * stride;
                    for (int x = 0; x < width; x++)
                    {
                        if (dib[rowStart + x * 4 + 3] != 0) { hasAlpha = true; break; }
                    }
                }
            }

            byte[] rawScanlines = new byte[height * (1 + width * 4)];
            int dst = 0;
            for (int y = 0; y < height; y++)
            {
                rawScanlines[dst++] = 0; // Filter None
                int srcRow = topDown ? y : (height - 1 - y);
                int src = pixelOffset + srcRow * stride;
                if (bitCount == 32)
                {
                    for (int x = 0; x < width; x++)
                    {
                        byte b = dib[src++];
                        byte g = dib[src++];
                        byte r = dib[src++];
                        byte a = dib[src++];
                        rawScanlines[dst++] = r;
                        rawScanlines[dst++] = g;
                        rawScanlines[dst++] = b;
                        rawScanlines[dst++] = hasAlpha ? a : (byte)255;
                    }
                }
                else
                {
                    for (int x = 0; x < width; x++)
                    {
                        byte b = dib[src++];
                        byte g = dib[src++];
                        byte r = dib[src++];
                        rawScanlines[dst++] = r;
                        rawScanlines[dst++] = g;
                        rawScanlines[dst++] = b;
                        rawScanlines[dst++] = 255;
                    }
                }
            }

            byte[] png = EncodeRgbaScanlinesToPng(width, height, rawScanlines);
            if (png.Length > MaxImageBytes) throw new InvalidDataException("编码后的 PNG 超出 8 MiB 上限");
            return png;
        }

        /// <summary>将标准 8-bit 非隔行 PNG 解码为 32-bit BGRA 自底向上 CF_DIB 字节流。</summary>
        internal static byte[] DecodePngToDib(byte[] png)
        {
            if (!IsValidPng(png)) throw new InvalidDataException("PNG 签名或大小无效");
            int pos = 8;
            int width = 0, height = 0;
            byte bitDepth = 0, colorType = 0, interlace = 0;
            bool seenIhdr = false, seenIend = false;
            byte[]? palette = null;
            byte[]? trns = null;

            using (var idat = new MemoryStream())
            {
                while (pos + 12 <= png.Length)
                {
                    uint chunkLen = ReadUInt32BE(png, pos);
                    if (chunkLen > MaxImageBytes || pos + 12L + chunkLen > png.Length)
                        throw new InvalidDataException("PNG 块长度越界");
                    string type = "" + (char)png[pos + 4] + (char)png[pos + 5] + (char)png[pos + 6] + (char)png[pos + 7];
                    int dataPos = pos + 8;

                    if (type == "IHDR")
                    {
                        if (chunkLen != 13 || seenIhdr) throw new InvalidDataException("PNG IHDR 无效");
                        width = (int)ReadUInt32BE(png, dataPos);
                        height = (int)ReadUInt32BE(png, dataPos + 4);
                        bitDepth = png[dataPos + 8];
                        colorType = png[dataPos + 9];
                        byte compression = png[dataPos + 10];
                        byte filter = png[dataPos + 11];
                        interlace = png[dataPos + 12];
                        if (width <= 0 || height <= 0 || width > MaxDimension || height > MaxDimension || (long)width * height > MaxPixels)
                            throw new InvalidDataException("PNG 分辨率超出限制");
                        if (bitDepth != 8 || compression != 0 || filter != 0 || interlace != 0)
                            throw new InvalidDataException("暂不支持该 PNG 位深或隔行格式");
                        if (colorType != 0 && colorType != 2 && colorType != 3 && colorType != 4 && colorType != 6)
                            throw new InvalidDataException("不支持的 PNG 颜色类型");
                        seenIhdr = true;
                    }
                    else if (type == "PLTE")
                    {
                        if (chunkLen % 3 != 0 || chunkLen == 0) throw new InvalidDataException("PNG PLTE 无效");
                        palette = new byte[chunkLen];
                        Buffer.BlockCopy(png, dataPos, palette, 0, (int)chunkLen);
                    }
                    else if (type == "tRNS")
                    {
                        trns = new byte[chunkLen];
                        Buffer.BlockCopy(png, dataPos, trns, 0, (int)chunkLen);
                    }
                    else if (type == "IDAT")
                    {
                        if (!seenIhdr) throw new InvalidDataException("IDAT 出现在 IHDR 之前");
                        if (idat.Length + chunkLen > MaxImageBytes) throw new InvalidDataException("PNG IDAT 数据过大");
                        idat.Write(png, dataPos, (int)chunkLen);
                    }
                    else if (type == "IEND")
                    {
                        seenIend = true;
                        break;
                    }

                    pos = dataPos + (int)chunkLen + 4;
                }

                if (!seenIhdr || !seenIend || idat.Length < 6)
                    throw new InvalidDataException("PNG 结构不完整");

                int bpp = colorType switch { 0 => 1, 2 => 3, 3 => 1, 4 => 2, 6 => 4, _ => throw new InvalidDataException("不支持的 PNG 颜色类型") };
                if (colorType == 3 && palette == null) throw new InvalidDataException("索引色 PNG 缺少调色板");
                int rowBytes = checked(width * bpp);
                int expectedBytes = checked(height * (1 + rowBytes));
                byte[] zlibData = idat.ToArray();
                byte[] inflated = DecompressZlib(zlibData, expectedBytes);

                byte[] prev = new byte[rowBytes];
                byte[] curr = new byte[rowBytes];
                int dibStride = checked(width * 4);
                byte[] dib = new byte[checked(40 + dibStride * height)];
                // 写入标准 40 字节 BITMAPINFOHEADER（32-bit BI_RGB 自底向上）
                WriteInt32LE(dib, 0, 40);
                WriteInt32LE(dib, 4, width);
                WriteInt32LE(dib, 8, height);
                WriteUInt16LE(dib, 12, 1);
                WriteUInt16LE(dib, 14, 32);
                WriteInt32LE(dib, 16, 0);
                WriteInt32LE(dib, 20, dibStride * height);

                int srcOffset = 0;
                for (int y = 0; y < height; y++)
                {
                    byte filterType = inflated[srcOffset++];
                    UnfilterRow(filterType, inflated, srcOffset, prev, curr, rowBytes, bpp);
                    srcOffset += rowBytes;

                    int dst = 40 + (height - 1 - y) * dibStride;
                    for (int x = 0; x < width; x++)
                    {
                        byte r, g, b, a;
                        switch (colorType)
                        {
                            case 6:
                                r = curr[x * 4]; g = curr[x * 4 + 1]; b = curr[x * 4 + 2]; a = curr[x * 4 + 3];
                                break;
                            case 2:
                                r = curr[x * 3]; g = curr[x * 3 + 1]; b = curr[x * 3 + 2]; a = 255;
                                break;
                            case 0:
                                r = g = b = curr[x]; a = 255;
                                break;
                            case 4:
                                r = g = b = curr[x * 2]; a = curr[x * 2 + 1];
                                break;
                            case 3:
                                int idx = curr[x];
                                if (idx * 3 + 2 >= palette!.Length) throw new InvalidDataException("PNG 调色板索引越界");
                                r = palette[idx * 3]; g = palette[idx * 3 + 1]; b = palette[idx * 3 + 2];
                                a = (trns != null && idx < trns.Length) ? trns[idx] : (byte)255;
                                break;
                            default:
                                throw new InvalidDataException("不支持的 PNG 颜色类型");
                        }
                        dib[dst++] = b;
                        dib[dst++] = g;
                        dib[dst++] = r;
                        dib[dst++] = a;
                    }
                    Buffer.BlockCopy(curr, 0, prev, 0, rowBytes);
                }
                return dib;
            }
        }

        private static byte[] EncodeRgbaScanlinesToPng(int width, int height, byte[] rawScanlines)
        {
            byte[] zlib;
            using (var ms = new MemoryStream())
            {
                ms.WriteByte(0x78);
                ms.WriteByte(0x9C);
                using (var deflate = new DeflateStream(ms, CompressionLevel.Fastest, leaveOpen: true))
                {
                    deflate.Write(rawScanlines, 0, rawScanlines.Length);
                }
                uint adler = ComputeAdler32(rawScanlines);
                WriteUInt32BE(ms, adler);
                zlib = ms.ToArray();
            }

            using (var output = new MemoryStream(zlib.Length + 64))
            {
                output.Write(PngSignature, 0, PngSignature.Length);
                byte[] ihdr = new byte[13];
                WriteUInt32BE(ihdr, 0, (uint)width);
                WriteUInt32BE(ihdr, 4, (uint)height);
                ihdr[8] = 8; // bit depth
                ihdr[9] = 6; // RGBA
                WriteChunk(output, "IHDR", ihdr);
                WriteChunk(output, "IDAT", zlib);
                WriteChunk(output, "IEND", Array.Empty<byte>());
                return output.ToArray();
            }
        }

        private static byte[] DecompressZlib(byte[] zlib, int expectedBytes)
        {
            if (zlib.Length < 6) throw new InvalidDataException("PNG zlib 数据过短");
            if ((zlib[0] & 0x0F) != 8) throw new InvalidDataException("PNG zlib 压缩头无效");
            if (((zlib[0] << 8) + zlib[1]) % 31 != 0) throw new InvalidDataException("PNG zlib 校验失败");
            int headerLen = (zlib[1] & 0x20) != 0 ? 6 : 2;
            if (zlib.Length <= headerLen + 4) throw new InvalidDataException("PNG zlib 载荷为空");

            byte[] output = new byte[expectedBytes];
            using (var src = new MemoryStream(zlib, headerLen, zlib.Length - headerLen - 4))
            using (var deflate = new DeflateStream(src, CompressionMode.Decompress))
            {
                int total = 0;
                while (total < expectedBytes)
                {
                    int read = deflate.Read(output, total, expectedBytes - total);
                    if (read == 0) break;
                    total += read;
                }
                if (total != expectedBytes) throw new InvalidDataException("PNG 解压字节数不匹配");
            }
            return output;
        }

        private static void UnfilterRow(byte filterType, byte[] src, int offset, byte[] prev, byte[] curr, int rowBytes, int bpp)
        {
            switch (filterType)
            {
                case 0:
                    Buffer.BlockCopy(src, offset, curr, 0, rowBytes);
                    break;
                case 1:
                    for (int i = 0; i < rowBytes; i++)
                        curr[i] = (byte)(src[offset + i] + (i >= bpp ? curr[i - bpp] : 0));
                    break;
                case 2:
                    for (int i = 0; i < rowBytes; i++)
                        curr[i] = (byte)(src[offset + i] + prev[i]);
                    break;
                case 3:
                    for (int i = 0; i < rowBytes; i++)
                    {
                        int left = i >= bpp ? curr[i - bpp] : 0;
                        curr[i] = (byte)(src[offset + i] + ((left + prev[i]) >> 1));
                    }
                    break;
                case 4:
                    for (int i = 0; i < rowBytes; i++)
                    {
                        int a = i >= bpp ? curr[i - bpp] : 0;
                        int b = prev[i];
                        int c = i >= bpp ? prev[i - bpp] : 0;
                        curr[i] = (byte)(src[offset + i] + Paeth(a, b, c));
                    }
                    break;
                default:
                    throw new InvalidDataException($"未知的 PNG 行滤波类型 {filterType}");
            }
        }

        private static int Paeth(int a, int b, int c)
        {
            int p = a + b - c;
            int pa = Math.Abs(p - a);
            int pb = Math.Abs(p - b);
            int pc = Math.Abs(p - c);
            if (pa <= pb && pa <= pc) return a;
            return pb <= pc ? b : c;
        }

        private static void WriteChunk(Stream output, string type, byte[] data)
        {
            WriteUInt32BE(output, (uint)data.Length);
            byte[] header = { (byte)type[0], (byte)type[1], (byte)type[2], (byte)type[3] };
            output.Write(header, 0, 4);
            if (data.Length > 0) output.Write(data, 0, data.Length);
            uint crc = ComputeCrc32(header, data);
            WriteUInt32BE(output, crc);
        }

        private static uint[] BuildCrcTable()
        {
            uint[] table = new uint[256];
            for (uint n = 0; n < 256; n++)
            {
                uint c = n;
                for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
                table[n] = c;
            }
            return table;
        }

        private static uint ComputeCrc32(byte[] type, byte[] data)
        {
            uint crc = 0xFFFFFFFFu;
            for (int i = 0; i < type.Length; i++) crc = CrcTable[(crc ^ type[i]) & 0xFF] ^ (crc >> 8);
            for (int i = 0; i < data.Length; i++) crc = CrcTable[(crc ^ data[i]) & 0xFF] ^ (crc >> 8);
            return crc ^ 0xFFFFFFFFu;
        }

        private static uint ComputeAdler32(byte[] data)
        {
            const uint mod = 65521;
            uint s1 = 1, s2 = 0;
            for (int i = 0; i < data.Length; i++)
            {
                s1 = (s1 + data[i]) % mod;
                s2 = (s2 + s1) % mod;
            }
            return (s2 << 16) | s1;
        }

        private static int ReadInt32LE(byte[] b, int o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
        private static ushort ReadUInt16LE(byte[] b, int o) => (ushort)(b[o] | (b[o + 1] << 8));
        private static uint ReadUInt32BE(byte[] b, int o) => ((uint)b[o] << 24) | ((uint)b[o + 1] << 16) | ((uint)b[o + 2] << 8) | b[o + 3];
        private static void WriteInt32LE(byte[] b, int o, int v) { b[o] = (byte)v; b[o + 1] = (byte)(v >> 8); b[o + 2] = (byte)(v >> 16); b[o + 3] = (byte)(v >> 24); }
        private static void WriteUInt16LE(byte[] b, int o, ushort v) { b[o] = (byte)v; b[o + 1] = (byte)(v >> 8); }
        private static void WriteUInt32BE(byte[] b, int o, uint v) { b[o] = (byte)(v >> 24); b[o + 1] = (byte)(v >> 16); b[o + 2] = (byte)(v >> 8); b[o + 3] = (byte)v; }
        private static void WriteUInt32BE(Stream s, uint v) { s.WriteByte((byte)(v >> 24)); s.WriteByte((byte)(v >> 16)); s.WriteByte((byte)(v >> 8)); s.WriteByte((byte)v); }
    }
}
