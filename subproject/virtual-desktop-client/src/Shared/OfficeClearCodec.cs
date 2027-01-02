using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
#if NET8_0_OR_GREATER
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
#endif

namespace VirtualDesktopClient.Shared
{
    /// <summary>
    /// 参考 FreeRDP ClearCodec (MS-RDPEGFX) 的纯 C# 办公画面无损编解码器。
    /// 按 128×128 区域内的 32×32 小块掩码工作，组合短程图元缓存（Glyph/Tile Cache）、
    /// 主导色背景条带（Band）、前景 RLEX 游程与 Deflate 无损兜底。兼容 net471、net10 与 Android。
    /// </summary>
    internal static class OfficeClearCodec
    {
        internal const int MaxSlots = 1024;
        private const byte FlagResetCache = 1;
        private const byte FlagKeepAlpha = 2;
        private const byte FlagConstAlpha = 4;
        private const byte FlagDeflated = 8;
        private const byte FlagReservedMask = unchecked((byte)~15);

        private const byte TileModeMask = 7;
        private const byte TileStoreFlag = 8;
        private const byte TileReservedMask = unchecked((byte)~15);

        private const byte ModeCacheHit = 0;
        private const byte ModeSolid = 1;
        private const byte ModeBandRlex = 2;
        private const byte ModeSubDeflate = 3;
        private const byte ModeRaw = 4;
        private const byte ModeBandPacked = 5;

        /// <summary>
        /// 按流独立的确定性环形缓存。编码端与解码端按完全一致的写入游标推进，
        /// 每次 Reset（首帧、切屏、office.sync 重建）两端同步清空，不依赖额外淘汰信令。
        /// </summary>
        internal sealed class State
        {
            private readonly byte[]?[] slots = new byte[MaxSlots][];
            private readonly byte[] widths = new byte[MaxSlots];
            private readonly byte[] heights = new byte[MaxSlots];
            private readonly byte[] bpps = new byte[MaxSlots];
            private readonly ulong[] hashes = new ulong[MaxSlots];
            private readonly Dictionary<ulong, int>? lookup;
            private int cursor;
            private int populated;

            internal State(bool encoder)
            {
                if (encoder) lookup = new Dictionary<ulong, int>(MaxSlots);
            }

            internal int Populated => populated;
            internal int Cursor => cursor;

            internal static ulong ComputeHash(byte[] data, int length, int width, int height, int bpp) => Hash(data, length, width, height, bpp);

            internal void Reset()
            {
                Array.Clear(slots, 0, MaxSlots);
                Array.Clear(widths, 0, MaxSlots);
                Array.Clear(heights, 0, MaxSlots);
                Array.Clear(bpps, 0, MaxSlots);
                Array.Clear(hashes, 0, MaxSlots);
                lookup?.Clear();
                cursor = 0;
                populated = 0;
            }

            internal int FindExact(byte[] data, int length, int width, int height, int bpp, ulong hash)
            {
                if (lookup == null || populated == 0) return -1;
                if (!lookup.TryGetValue(hash, out int slot)) return -1;
                if (slot < 0 || slot >= populated) return -1;
                byte[]? cached = slots[slot];
                if (cached == null || cached.Length != length || widths[slot] != width || heights[slot] != height || bpps[slot] != bpp)
                    return -1;
#if NET8_0_OR_GREATER
                if (!cached.AsSpan(0, length).SequenceEqual(data.AsSpan(0, length))) return -1;
#else
                for (int i = 0; i < length; i++)
                    if (cached[i] != data[i]) return -1;
#endif
                return slot;
            }

            internal void Put(byte[] data, int length, int width, int height, int bpp) =>
                Put(data, length, width, height, bpp, lookup != null ? Hash(data, length, width, height, bpp) : 0UL);

            internal void Put(byte[] data, int length, int width, int height, int bpp, ulong precomputedHash)
            {
                int slot = cursor;
                if (lookup != null && slots[slot] != null)
                {
                    ulong oldHash = hashes[slot];
                    if (lookup.TryGetValue(oldHash, out int mapped) && mapped == slot)
                        lookup.Remove(oldHash);
                }
                byte[] copy = new byte[length];
                Buffer.BlockCopy(data, 0, copy, 0, length);
                slots[slot] = copy;
                widths[slot] = (byte)width;
                heights[slot] = (byte)height;
                bpps[slot] = (byte)bpp;
                if (lookup != null)
                {
                    hashes[slot] = precomputedHash;
                    lookup[precomputedHash] = slot;
                }
                cursor = (cursor + 1) % MaxSlots;
                if (populated < MaxSlots) populated++;
            }

            internal byte[] Get(int slot, int width, int height, int bpp)
            {
                if (slot < 0 || slot >= populated)
                    throw new InvalidDataException("ClearCodec 缓存槽位越界");
                byte[]? cached = slots[slot];
                if (cached == null || widths[slot] != width || heights[slot] != height || bpps[slot] != bpp)
                    throw new InvalidDataException("ClearCodec 缓存槽位尺寸或格式不匹配");
                return cached;
            }

            private static ulong Hash(byte[] data, int length, int width, int height, int bpp)
            {
                ulong h = 14695981039346656037UL;
                h = (h ^ (ulong)width) * 1099511628211UL;
                h = (h ^ (ulong)height) * 1099511628211UL;
                h = (h ^ (ulong)bpp) * 1099511628211UL;
#if NET8_0_OR_GREATER
                // 仅用于编码端本地查表（不写入线协议，命中后仍经 SequenceEqual 逐字节校验），8 字节步长将查重耗时降为 1/8。
                ref byte start = ref MemoryMarshal.GetArrayDataReference(data);
                int i = 0;
                for (; i + 8 <= length; i += 8)
                {
                    ulong chunk = Unsafe.ReadUnaligned<ulong>(ref Unsafe.Add(ref start, i));
                    h = (h ^ chunk) * 1099511628211UL;
                    h ^= h >> 33;
                }
                for (; i < length; i++)
                    h = (h ^ Unsafe.Add(ref start, i)) * 1099511628211UL;
#else
                for (int i = 0; i < length; i++)
                    h = (h ^ data[i]) * 1099511628211UL;
#endif
                return h;
            }
        }

        /// <summary>
        /// 编码端工作区，按流复用所有临时数组避免高频 GC。
        /// </summary>
        internal sealed class Encoder
        {
            private readonly State state = new State(true);
            private readonly byte[] tileBuf = new byte[OfficeWire.Tile * OfficeWire.Tile * 4];
            private readonly byte[] diffBuf = new byte[OfficeWire.Tile * OfficeWire.Tile * 4];
            private readonly int[] tileColors = new int[OfficeWire.Tile * OfficeWire.Tile];
            private readonly byte[] tileColorIndices = new byte[OfficeWire.Tile * OfficeWire.Tile];
            private readonly byte[] paletteIndex = new byte[OfficeWire.Tile * OfficeWire.Tile];
            private readonly int[] palette = new int[128];
            private readonly int[] colorCounts = new int[128];
            private readonly Dictionary<int, int> colorMap = new Dictionary<int, int>(256);
            private readonly MemoryStream regionOut = new MemoryStream(8192);
            private readonly MemoryStream regionZip = new MemoryStream(4096);
            private readonly MemoryStream bandOut = new MemoryStream(4096);
            private readonly MemoryStream packedOut = new MemoryStream(4096);
            private readonly MemoryStream zipOut = new MemoryStream(4096);
            // 暂存本区域试编码时新产生的图元，只有确认发出本 ClearCodec 块后才正式提交到环形缓存，
            // 避免被 RemoteFX / Yuv444 择优替代时造成编解码两端缓存游标漂移。
            private readonly List<(byte[] Data, int Width, int Height, int Bpp, ulong Hash)> staged = new List<(byte[], int, int, int, ulong)>(16);
            private readonly Dictionary<ulong, int> stagedLookup = new Dictionary<ulong, int>(16);
            private bool stagedReset;

            internal void Reset()
            {
                DiscardStaged();
                state.Reset();
            }

            internal void CommitStaged()
            {
                if (stagedReset) state.Reset();
                for (int i = 0; i < staged.Count; i++)
                {
                    var item = staged[i];
                    state.Put(item.Data, item.Data.Length, item.Width, item.Height, item.Bpp, item.Hash);
                }
                staged.Clear();
                stagedLookup.Clear();
                stagedReset = false;
            }

            internal void DiscardStaged()
            {
                staged.Clear();
                stagedLookup.Clear();
                stagedReset = false;
            }

            /// <summary>
            /// 将按小块紧凑排列的 BGRX 数据试编码为 ClearCodec 块（不立即提交缓存，调用方确认发送后需调用 CommitStaged）。
            /// lossless=true 时完整保留 X 通道（常量 X 放块头，变化 X 逐像素编码）。
            /// </summary>
            internal byte[] Encode(OfficeWire.Area area, int mask, byte[] compact, int totalBytes, bool lossless, bool resetCache)
            {
                DiscardStaged();
                stagedReset = resetCache;
                int baseCursor = resetCache ? 0 : state.Cursor;
                int basePopulated = resetCache ? 0 : state.Populated;

                bool keepAlpha = false;
                byte constantX = 0xFF;
                if (lossless)
                {
                    constantX = compact[3];
                    for (int i = 7; i < totalBytes; i += 4)
                    {
                        if (compact[i] != constantX) { keepAlpha = true; break; }
                    }
                }
                int bpp = keepAlpha ? 4 : 3;
                byte flags = 0;
                if (resetCache) flags |= FlagResetCache;
                if (keepAlpha) flags |= FlagKeepAlpha;
                else if (lossless) flags |= FlagConstAlpha;

                regionOut.SetLength(0);
                regionOut.WriteByte(flags);
                if (lossless && !keepAlpha) regionOut.WriteByte(constantX);

                int srcOffset = 0;
                for (int i = 0; i < 16; i++)
                {
                    if ((mask & (1 << i)) == 0) continue;
                    int tw = Math.Min(OfficeWire.Tile, area.Width - (i % 4) * OfficeWire.Tile);
                    int th = Math.Min(OfficeWire.Tile, area.Height - (i / 4) * OfficeWire.Tile);
                    int pixels = tw * th;
                    int tileLen = pixels * bpp;

                    PackTile(compact, srcOffset, pixels, keepAlpha, tileBuf);
                    srcOffset += pixels * 4;

                    // 1. 优先查短程图元缓存（全流程只算一次哈希，避免重复 4 次哈希同一小块），命中仅占 3 字节。
                    ulong tileHash = State.ComputeHash(tileBuf, tileLen, tw, th, bpp);
                    int hit = FindVirtualSlot(tileBuf, tileLen, tw, th, bpp, tileHash, resetCache, baseCursor);
                    if (hit >= 0)
                    {
                        regionOut.WriteByte(ModeCacheHit);
                        regionOut.WriteByte((byte)hit);
                        regionOut.WriteByte((byte)(hit >> 8));
                        continue;
                    }

                    // 2. 纯色小块直接输出单像素，不占用缓存槽位。
                    if (IsSolidTile(tileBuf, pixels, bpp))
                    {
                        regionOut.WriteByte(ModeSolid);
                        regionOut.Write(tileBuf, 0, bpp);
                        continue;
                    }

                    // 3. 构造 ClearCodec 色带层（Band）+ 前景 RLEX / 紧凑位打包编码。
                    int bandLen = EncodeBandRlex(tileBuf, tw, th, bpp, out bool usePacked, out int packedLen);
                    byte bestMode = usePacked ? ModeBandPacked : ModeBandRlex;
                    int bestLen = usePacked ? packedLen : bandLen;
                    byte[]? subDeflate = null;

                    // 4. 若色带编码压缩比未超过 50%，尝试水平差分+Deflate 兜底择优。
                    if (bestLen * 2 > tileLen && tileLen >= 64)
                    {
                        subDeflate = EncodeSubDeflate(tileBuf, tw, th, bpp, bestLen);
                        if (subDeflate != null && subDeflate.Length < bestLen)
                        {
                            bestMode = ModeSubDeflate;
                            bestLen = subDeflate.Length;
                        }
                    }

                    // 5. 最坏情况绝不大于原始字节，回退 Raw。
                    if (bestLen >= tileLen)
                    {
                        regionOut.WriteByte((byte)(ModeRaw | TileStoreFlag));
                        regionOut.Write(tileBuf, 0, tileLen);
                    }
                    else if (bestMode == ModeSubDeflate && subDeflate != null)
                    {
                        regionOut.WriteByte((byte)(ModeSubDeflate | TileStoreFlag));
                        WriteUInt16(regionOut, subDeflate.Length);
                        regionOut.Write(subDeflate, 0, subDeflate.Length);
                    }
                    else if (bestMode == ModeBandPacked)
                    {
                        regionOut.WriteByte((byte)(ModeBandPacked | TileStoreFlag));
                        WriteUInt16(regionOut, packedLen);
                        regionOut.Write(packedOut.GetBuffer(), 0, packedLen);
                    }
                    else
                    {
                        regionOut.WriteByte((byte)(ModeBandRlex | TileStoreFlag));
                        WriteUInt16(regionOut, bandLen);
                        regionOut.Write(bandOut.GetBuffer(), 0, bandLen);
                    }

                    // 将非纯色新图元暂存到本区域提交队列，复用已计算的 tileHash。
                    byte[] copy = new byte[tileLen];
                    Buffer.BlockCopy(tileBuf, 0, copy, 0, tileLen);
                    staged.Add((copy, tw, th, bpp, tileHash));
                    stagedLookup[tileHash] = staged.Count - 1;
                    _ = basePopulated;
                }
                int headerLen = lossless && !keepAlpha ? 2 : 1;
                int rawBodyLen = (int)regionOut.Length - headerLen;
                // 区域级可选 Deflate：消除同区域多个 32×32 小块间重复的调色板、笔画和游程头。
                if (rawBodyLen >= 48)
                {
                    regionZip.SetLength(0);
                    regionZip.WriteByte((byte)(flags | FlagDeflated));
                    if (headerLen == 2) regionZip.WriteByte(constantX);
                    WriteUInt16(regionZip, rawBodyLen);
                    using (var deflate = new DeflateStream(regionZip, CompressionLevel.Fastest, true))
                        deflate.Write(regionOut.GetBuffer(), headerLen, rawBodyLen);
                    if (regionZip.Length < regionOut.Length)
                        return regionZip.ToArray();
                }
                return regionOut.ToArray();
            }

            private int FindVirtualSlot(byte[] data, int length, int width, int height, int bpp, ulong hash, bool resetCache, int baseCursor)
            {
                if (stagedLookup.TryGetValue(hash, out int stagedIdx))
                {
                    var item = staged[stagedIdx];
                    if (item.Data.Length == length && item.Width == width && item.Height == height && item.Bpp == bpp)
                    {
#if NET8_0_OR_GREATER
                        if (item.Data.AsSpan(0, length).SequenceEqual(data.AsSpan(0, length)))
                            return (baseCursor + stagedIdx) % MaxSlots;
#else
                        bool equal = true;
                        for (int k = 0; k < length; k++)
                            if (item.Data[k] != data[k]) { equal = false; break; }
                        if (equal) return (baseCursor + stagedIdx) % MaxSlots;
#endif
                    }
                }
                if (resetCache) return -1;
                int existing = state.FindExact(data, length, width, height, bpp, hash);
                if (existing < 0) return -1;
                // 若该既有槽位已在本区域暂存期间被环形覆写，则不可命中旧内容。
                for (int s = 0; s < staged.Count; s++)
                    if ((baseCursor + s) % MaxSlots == existing) return -1;
                return existing;
            }

            private static void PackTile(byte[] compact, int srcOffset, int pixels, bool keepAlpha, byte[] dst)
            {
                if (keepAlpha)
                {
                    Buffer.BlockCopy(compact, srcOffset, dst, 0, pixels * 4);
                    return;
                }
#if NET8_0_OR_GREATER
                ref byte srcRef = ref Unsafe.Add(ref MemoryMarshal.GetArrayDataReference(compact), srcOffset);
                ref byte dstRef = ref MemoryMarshal.GetArrayDataReference(dst);
                int i = 0, s = 0, d = 0;
                for (; i + 4 <= pixels; i += 4, s += 16, d += 12)
                {
                    Unsafe.Add(ref dstRef, d) = Unsafe.Add(ref srcRef, s);
                    Unsafe.Add(ref dstRef, d + 1) = Unsafe.Add(ref srcRef, s + 1);
                    Unsafe.Add(ref dstRef, d + 2) = Unsafe.Add(ref srcRef, s + 2);
                    Unsafe.Add(ref dstRef, d + 3) = Unsafe.Add(ref srcRef, s + 4);
                    Unsafe.Add(ref dstRef, d + 4) = Unsafe.Add(ref srcRef, s + 5);
                    Unsafe.Add(ref dstRef, d + 5) = Unsafe.Add(ref srcRef, s + 6);
                    Unsafe.Add(ref dstRef, d + 6) = Unsafe.Add(ref srcRef, s + 8);
                    Unsafe.Add(ref dstRef, d + 7) = Unsafe.Add(ref srcRef, s + 9);
                    Unsafe.Add(ref dstRef, d + 8) = Unsafe.Add(ref srcRef, s + 10);
                    Unsafe.Add(ref dstRef, d + 9) = Unsafe.Add(ref srcRef, s + 12);
                    Unsafe.Add(ref dstRef, d + 10) = Unsafe.Add(ref srcRef, s + 13);
                    Unsafe.Add(ref dstRef, d + 11) = Unsafe.Add(ref srcRef, s + 14);
                }
                for (; i < pixels; i++, s += 4, d += 3)
                {
                    Unsafe.Add(ref dstRef, d) = Unsafe.Add(ref srcRef, s);
                    Unsafe.Add(ref dstRef, d + 1) = Unsafe.Add(ref srcRef, s + 1);
                    Unsafe.Add(ref dstRef, d + 2) = Unsafe.Add(ref srcRef, s + 2);
                }
#else
                int s = srcOffset, d = 0;
                for (int i = 0; i < pixels; i++, s += 4, d += 3)
                {
                    dst[d] = compact[s];
                    dst[d + 1] = compact[s + 1];
                    dst[d + 2] = compact[s + 2];
                }
#endif
            }

            private static bool IsSolidTile(byte[] buf, int pixels, int bpp)
            {
                int total = pixels * bpp;
                if (total <= bpp) return true;
#if NET8_0_OR_GREATER
                return buf.AsSpan(0, total - bpp).SequenceEqual(buf.AsSpan(bpp, total - bpp));
#else
                byte b0 = buf[0], b1 = buf[1], b2 = buf[2], b3 = bpp == 4 ? buf[3] : (byte)0;
                for (int i = bpp; i < total; i += bpp)
                {
                    if (buf[i] != b0 || buf[i + 1] != b1 || buf[i + 2] != b2 || (bpp == 4 && buf[i + 3] != b3))
                        return false;
                }
                return true;
#endif
            }

            /// <summary>
            /// ClearCodec 核心层：
            /// - 先识别主导背景色与纯背景行掩码（Band），跳过整行空白背景；
            /// - 颜色数不超过 127 时用局部调色板 + RLEX 游程编码；不超过 16 色时同时比对 1/2/4-bit 位打包取较小者；
            /// - 颜色数超过 127 时用背景游程 + 任意色游程 + 原色段直出编码。
            /// </summary>
            private int EncodeBandRlex(byte[] buf, int w, int h, int bpp, out bool usePacked, out int packedLen)
            {
                usePacked = false;
                packedLen = int.MaxValue;
                int pixels = w * h;
                colorMap.Clear();
                int unique = 0;
                bool overflowPalette = false;
                int bgColor = 0, bgCount = -1;

                // 扫描全块构建颜色频次，找出主导背景色和是否可建 <=127 局部调色板。
                for (int i = 0, pos = 0; i < pixels; i++, pos += bpp)
                {
                    int c = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16) | (bpp == 4 ? (buf[pos + 3] << 24) : 0);
                    tileColors[i] = c;
                    if (!overflowPalette)
                    {
                        if (colorMap.TryGetValue(c, out int idx))
                        {
                            tileColorIndices[i] = (byte)idx;
                            int cnt = ++colorCounts[idx];
                            if (cnt > bgCount) { bgCount = cnt; bgColor = c; }
                        }
                        else if (unique < 127)
                        {
                            palette[unique] = c;
                            colorCounts[unique] = 1;
                            colorMap.Add(c, unique);
                            tileColorIndices[i] = (byte)unique;
                            if (1 > bgCount) { bgCount = 1; bgColor = c; }
                            unique++;
                        }
                        else
                        {
                            overflowPalette = true;
                        }
                    }
                }

                // 若颜色数超过 127，用第一行首尾和中点像素作快速背景色估计。
                if (overflowPalette)
                {
                    bgColor = EstimateBackground(tileColors, pixels);
                }

                // 构建行级 Band 掩码：0 表示整行都是背景色，1 表示该行包含前景内容。
                uint rowMask = 0;
                for (int y = 0; y < h; y++)
                {
                    int rowStart = y * w;
                    for (int x = 0; x < w; x++)
                    {
                        if (tileColors[rowStart + x] != bgColor)
                        {
                            rowMask |= 1u << y;
                            break;
                        }
                    }
                }

                bandOut.SetLength(0);
                int maskBytes = (h + 7) >> 3;
                for (int m = 0; m < maskBytes; m++)
                    bandOut.WriteByte((byte)(rowMask >> (m * 8)));

                if (!overflowPalette)
                {
                    // 将主导背景色交换到 palette[0]，便于统一游程表示。
                    int bgIdx = colorMap[bgColor];
                    if (bgIdx != 0)
                    {
                        int first = palette[0];
                        palette[0] = bgColor;
                        palette[bgIdx] = first;
                        colorMap[bgColor] = 0;
                        colorMap[first] = bgIdx;
                    }

                    bandOut.WriteByte((byte)unique);
                    for (int p = 0; p < unique; p++) WriteColor(bandOut, palette[p], bpp);

                    int fgPixels = 0;
                    if (bgIdx == 0)
                    {
                        for (int y = 0; y < h; y++)
                        {
                            if ((rowMask & (1u << y)) == 0) continue;
                            int rowStart = y * w;
                            Buffer.BlockCopy(tileColorIndices, rowStart, paletteIndex, fgPixels, w);
                            fgPixels += w;
                        }
                    }
                    else
                    {
                        byte swapBg = (byte)bgIdx;
                        for (int y = 0; y < h; y++)
                        {
                            if ((rowMask & (1u << y)) == 0) continue;
                            int rowStart = y * w;
                            for (int x = 0; x < w; x++)
                            {
                                byte raw = tileColorIndices[rowStart + x];
                                paletteIndex[fgPixels++] = raw == swapBg ? (byte)0 : raw == 0 ? swapBg : raw;
                            }
                        }
                    }

                    // RLEX 游程编码：bit7=0 表示单像素索引；bit7=1 表示重复游程。
                    for (int i = 0; i < fgPixels;)
                    {
                        byte idx = paletteIndex[i];
                        int run = 1;
                        while (i + run < fgPixels && paletteIndex[i + run] == idx) run++;
                        if (run == 1)
                        {
                            bandOut.WriteByte(idx);
                        }
                        else if (run == 2)
                        {
                            bandOut.WriteByte(idx);
                            bandOut.WriteByte(idx);
                        }
                        else
                        {
                            bandOut.WriteByte((byte)(0x80 | idx));
                            if (run <= 254)
                            {
                                bandOut.WriteByte((byte)run);
                            }
                            else
                            {
                                bandOut.WriteByte(255);
                                WriteUInt16(bandOut, run);
                            }
                        }
                        i += run;
                    }

                    // 2~16 色典型文字/表格：1/2/4-bit 紧凑位打包常常比单字节 RLEX 更短。
                    if (unique <= 16 && fgPixels > 0)
                    {
                        int bits = unique <= 2 ? 1 : unique <= 4 ? 2 : 4;
                        int bitBytes = (fgPixels * bits + 7) >> 3;
                        int candidateLen = maskBytes + 1 + unique * bpp + bitBytes;
                        if (candidateLen < (int)bandOut.Length)
                        {
                            packedOut.SetLength(0);
                            for (int m = 0; m < maskBytes; m++)
                                packedOut.WriteByte((byte)(rowMask >> (m * 8)));
                            packedOut.WriteByte((byte)unique);
                            for (int p = 0; p < unique; p++) WriteColor(packedOut, palette[p], bpp);
                            for (int i = 0; i < fgPixels;)
                            {
                                int packedByte = 0;
                                for (int shift = 0; shift < 8 && i < fgPixels; shift += bits)
                                    packedByte |= paletteIndex[i++] << shift;
                                packedOut.WriteByte((byte)packedByte);
                            }
                            usePacked = true;
                            packedLen = (int)packedOut.Length;
                        }
                    }
                }
                else
                {
                    // 高色数直出 RLE 模式（paletteCount = 0）。
                    bandOut.WriteByte(0);
                    WriteColor(bandOut, bgColor, bpp);

                    int fgPixels = 0;
                    for (int y = 0; y < h; y++)
                    {
                        if ((rowMask & (1u << y)) == 0) continue;
                        int rowStart = y * w;
                        for (int x = 0; x < w; x++)
                            tileColors[fgPixels++] = tileColors[rowStart + x];
                    }

                    for (int i = 0; i < fgPixels;)
                    {
                        int cur = tileColors[i];
                        if (cur == bgColor)
                        {
                            int run = 1;
                            while (i + run < fgPixels && run < 128 && tileColors[i + run] == bgColor) run++;
                            bandOut.WriteByte((byte)(run - 1));
                            i += run;
                            continue;
                        }
                        int same = 1;
                        while (i + same < fgPixels && same < 65 && tileColors[i + same] == cur) same++;
                        if (same >= 2)
                        {
                            bandOut.WriteByte((byte)(0x80 | (same - 2)));
                            WriteColor(bandOut, cur, bpp);
                            i += same;
                            continue;
                        }
                        int litStart = i;
                        i++;
                        while (i < fgPixels && i - litStart < 64)
                        {
                            int c = tileColors[i];
                            if (c == bgColor) break;
                            if (i + 1 < fgPixels && tileColors[i + 1] == c) break;
                            i++;
                        }
                        int litLen = i - litStart;
                        bandOut.WriteByte((byte)(0xC0 | (litLen - 1)));
                        for (int j = 0; j < litLen; j++) WriteColor(bandOut, tileColors[litStart + j], bpp);
                    }
                }
                return (int)bandOut.Length;
            }

            private static int EstimateBackground(int[] colors, int pixels)
            {
                int c0 = colors[0], c1 = colors[pixels - 1], c2 = colors[pixels >> 1];
                if (c0 == c1 || c0 == c2) return c0;
                if (c1 == c2) return c1;
                return c0;
            }

            private byte[]? EncodeSubDeflate(byte[] buf, int w, int h, int bpp, int limit)
            {
                int stride = w * bpp;
                for (int y = 0; y < h; y++)
                {
                    int row = y * stride;
                    for (int k = 0; k < bpp; k++) diffBuf[row + k] = buf[row + k];
                    for (int i = bpp; i < stride; i++)
                        diffBuf[row + i] = unchecked((byte)(buf[row + i] - buf[row + i - bpp]));
                }
                zipOut.SetLength(0);
                using (var deflate = new DeflateStream(zipOut, CompressionLevel.Fastest, true))
                    deflate.Write(diffBuf, 0, h * stride);
                if (zipOut.Length >= limit) return null;
                return zipOut.ToArray();
            }

            private static void WriteColor(Stream stream, int color, int bpp)
            {
                stream.WriteByte((byte)color);
                stream.WriteByte((byte)(color >> 8));
                stream.WriteByte((byte)(color >> 16));
                if (bpp == 4) stream.WriteByte((byte)(color >> 24));
            }

            private static void WriteUInt16(Stream stream, int value)
            {
                stream.WriteByte((byte)value);
                stream.WriteByte((byte)(value >> 8));
            }
        }

        /// <summary>
        /// 解码端工作区，严格校验长度、保留位、槽位和像素数边界，防止畸形包越界。
        /// </summary>
        internal sealed class Decoder
        {
            private readonly State state = new State(false);
            private readonly byte[] tileBuf = new byte[OfficeWire.Tile * OfficeWire.Tile * 4];
            private readonly byte[] diffBuf = new byte[OfficeWire.Tile * OfficeWire.Tile * 4];
            private readonly byte[] bodyBuf = new byte[OfficeWire.MaxBlock];
            private readonly int[] palette = new int[128];

            internal void Reset() => state.Reset();

            internal void Decode(byte[] data, OfficeWire.Area area, int mask, bool lossless, bool frameReset, byte[] compactOut)
            {
                if (data.Length < 2) throw new InvalidDataException("ClearCodec 块过短");
                byte flags = data[0];
                if ((flags & FlagReservedMask) != 0) throw new InvalidDataException("ClearCodec 标志保留位非零");
                bool resetCache = (flags & FlagResetCache) != 0;
                bool keepAlpha = (flags & FlagKeepAlpha) != 0;
                bool constAlpha = (flags & FlagConstAlpha) != 0;
                bool deflated = (flags & FlagDeflated) != 0;
                if (resetCache && !frameReset) throw new InvalidDataException("非重建帧禁止 ClearCodec 重置缓存");
                if (keepAlpha && constAlpha) throw new InvalidDataException("ClearCodec 通道标志冲突");
                if ((keepAlpha || constAlpha) && !lossless) throw new InvalidDataException("非无损档不允许携带 X 通道标志");
                if (lossless && !keepAlpha && !constAlpha) throw new InvalidDataException("无损档缺少 X 通道声明");

                if (resetCache) state.Reset();

                int pos = 1;
                byte fillX = 0xFF;
                if (constAlpha)
                {
                    if (pos >= data.Length) throw new InvalidDataException("ClearCodec 缺少常量 X 字节");
                    fillX = data[pos++];
                }
                byte[] src = data;
                int endPos = data.Length;
                if (deflated)
                {
                    int rawLen = ReadUInt16(data, ref pos);
                    if (rawLen <= 0 || rawLen > bodyBuf.Length || pos >= data.Length)
                        throw new InvalidDataException("ClearCodec 区域压缩头无效");
                    using (var ms = new MemoryStream(data, pos, data.Length - pos, false))
                    using (var inflate = new DeflateStream(ms, CompressionMode.Decompress))
                    {
                        int read = 0;
                        while (read < rawLen)
                        {
                            int n = inflate.Read(bodyBuf, read, rawLen - read);
                            if (n <= 0) throw new InvalidDataException("ClearCodec 区域解压截断");
                            read += n;
                        }
                        if (inflate.ReadByte() != -1) throw new InvalidDataException("ClearCodec 区域解压超长");
                    }
                    src = bodyBuf;
                    pos = 0;
                    endPos = rawLen;
                }
                int bpp = keepAlpha ? 4 : 3;
                int dstOffset = 0;

                for (int i = 0; i < 16; i++)
                {
                    if ((mask & (1 << i)) == 0) continue;
                    if (pos >= endPos) throw new InvalidDataException("ClearCodec 小块数据截断");
                    int tw = Math.Min(OfficeWire.Tile, area.Width - (i % 4) * OfficeWire.Tile);
                    int th = Math.Min(OfficeWire.Tile, area.Height - (i / 4) * OfficeWire.Tile);
                    int pixels = tw * th;
                    int tileLen = pixels * bpp;

                    byte header = src[pos++];
                    if ((header & TileReservedMask) != 0) throw new InvalidDataException("ClearCodec 小块头保留位非零");
                    byte mode = (byte)(header & TileModeMask);
                    bool store = (header & TileStoreFlag) != 0;

                    switch (mode)
                    {
                        case ModeCacheHit:
                            if (store) throw new InvalidDataException("ClearCodec 缓存命中不得重复入库");
                            int slot = ReadUInt16(src, ref pos, endPos);
                            byte[] cached = state.Get(slot, tw, th, bpp);
                            Buffer.BlockCopy(cached, 0, tileBuf, 0, tileLen);
                            break;
                        case ModeSolid:
                            if (store) throw new InvalidDataException("ClearCodec 纯色块不得入库");
                            if (pos + bpp > endPos) throw new InvalidDataException("ClearCodec 纯色块截断");
                            FillSolid(tileBuf, pixels, bpp, src, pos);
                            pos += bpp;
                            break;
                        case ModeBandRlex:
                            int bandLen = ReadUInt16(src, ref pos, endPos);
                            if (bandLen == 0 || pos + bandLen > endPos) throw new InvalidDataException("ClearCodec 色带长度越界");
                            DecodeBandRlex(src, pos, bandLen, tw, th, bpp, tileBuf);
                            pos += bandLen;
                            break;
                        case ModeBandPacked:
                            int packLen = ReadUInt16(src, ref pos, endPos);
                            if (packLen == 0 || pos + packLen > endPos) throw new InvalidDataException("ClearCodec 位打包长度越界");
                            DecodeBandPacked(src, pos, packLen, tw, th, bpp, tileBuf);
                            pos += packLen;
                            break;
                        case ModeSubDeflate:
                            int zipLen = ReadUInt16(src, ref pos, endPos);
                            if (zipLen == 0 || pos + zipLen > endPos) throw new InvalidDataException("ClearCodec 压缩长度越界");
                            DecodeSubDeflate(src, pos, zipLen, tw, th, bpp, tileBuf);
                            pos += zipLen;
                            break;
                        case ModeRaw:
                            if (pos + tileLen > endPos) throw new InvalidDataException("ClearCodec 原始块截断");
                            Buffer.BlockCopy(src, pos, tileBuf, 0, tileLen);
                            pos += tileLen;
                            break;
                        default:
                            throw new InvalidDataException("未知 ClearCodec 小块模式");
                    }

                    if (store) state.Put(tileBuf, tileLen, tw, th, bpp);
                    UnpackTile(tileBuf, pixels, keepAlpha, fillX, compactOut, dstOffset);
                    dstOffset += pixels * 4;
                }

                if (pos != endPos) throw new InvalidDataException("ClearCodec 块存在尾随多余数据");
            }

            private static void FillSolid(byte[] dst, int pixels, int bpp, byte[] src, int offset)
            {
                byte b0 = src[offset], b1 = src[offset + 1], b2 = src[offset + 2], b3 = bpp == 4 ? src[offset + 3] : (byte)0;
                for (int i = 0, d = 0; i < pixels; i++, d += bpp)
                {
                    dst[d] = b0;
                    dst[d + 1] = b1;
                    dst[d + 2] = b2;
                    if (bpp == 4) dst[d + 3] = b3;
                }
            }

            private void DecodeBandRlex(byte[] data, int offset, int length, int w, int h, int bpp, byte[] dst)
            {
                int pos = offset, end = offset + length;
                int maskBytes = (h + 7) >> 3;
                if (pos + maskBytes + 1 > end) throw new InvalidDataException("ClearCodec 色带头截断");
                uint rowMask = 0;
                for (int m = 0; m < maskBytes; m++) rowMask |= (uint)data[pos++] << (m * 8);
                if (h < 32 && (rowMask >> h) != 0) throw new InvalidDataException("ClearCodec 色带掩码越界");

                int paletteCount = data[pos++];
                if (paletteCount > 127) throw new InvalidDataException("ClearCodec 调色板数量越界");

                int bgColor;
                if (paletteCount > 0)
                {
                    if (pos + paletteCount * bpp > end) throw new InvalidDataException("ClearCodec 调色板截断");
                    for (int p = 0; p < paletteCount; p++)
                    {
                        palette[p] = ReadColor(data, pos, bpp);
                        pos += bpp;
                    }
                    bgColor = palette[0];
                }
                else
                {
                    if (pos + bpp > end) throw new InvalidDataException("ClearCodec 背景色截断");
                    bgColor = ReadColor(data, pos, bpp);
                    pos += bpp;
                }

                // 先按行掩码定位所有前景行并填充纯背景行。
                int fgPixels = 0;
                for (int y = 0; y < h; y++)
                {
                    if ((rowMask & (1u << y)) != 0)
                    {
                        fgPixels += w;
                    }
                    else
                    {
                        int rowDst = y * w * bpp;
                        for (int x = 0; x < w; x++, rowDst += bpp) WriteColorToArray(dst, rowDst, bgColor, bpp);
                    }
                }

                int rowY = 0, rowX = 0;
                AdvanceToActiveRow(rowMask, h, ref rowY);
                int written = 0;

                if (paletteCount > 0)
                {
                    while (written < fgPixels)
                    {
                        if (pos >= end) throw new InvalidDataException("ClearCodec RLEX 数据截断");
                        byte token = data[pos++];
                        int idx = token & 0x7F;
                        if (idx >= paletteCount) throw new InvalidDataException("ClearCodec 调色板索引越界");
                        int run = 1;
                        if ((token & 0x80) != 0)
                        {
                            if (pos >= end) throw new InvalidDataException("ClearCodec 游程长度截断");
                            int r = data[pos++];
                            if (r == 255)
                            {
                                if (pos + 2 > end) throw new InvalidDataException("ClearCodec 扩展游程截断");
                                r = data[pos] | (data[pos + 1] << 8);
                                pos += 2;
                            }
                            if (r < 2) throw new InvalidDataException("ClearCodec 无效游程长度");
                            run = r;
                        }
                        if (written + run > fgPixels) throw new InvalidDataException("ClearCodec 游程像素溢出");
                        EmitPixels(dst, w, h, bpp, rowMask, palette[idx], run, ref rowY, ref rowX);
                        written += run;
                    }
                }
                else
                {
                    while (written < fgPixels)
                    {
                        if (pos >= end) throw new InvalidDataException("ClearCodec 直出 RLE 截断");
                        byte token = data[pos++];
                        if (token < 0x80)
                        {
                            int run = token + 1;
                            if (written + run > fgPixels) throw new InvalidDataException("ClearCodec 背景游程溢出");
                            EmitPixels(dst, w, h, bpp, rowMask, bgColor, run, ref rowY, ref rowX);
                            written += run;
                        }
                        else if (token < 0xC0)
                        {
                            int run = (token & 0x3F) + 2;
                            if (pos + bpp > end || written + run > fgPixels) throw new InvalidDataException("ClearCodec 重复色游程越界");
                            int color = ReadColor(data, pos, bpp);
                            pos += bpp;
                            EmitPixels(dst, w, h, bpp, rowMask, color, run, ref rowY, ref rowX);
                            written += run;
                        }
                        else
                        {
                            int count = (token & 0x3F) + 1;
                            if (pos + count * bpp > end || written + count > fgPixels) throw new InvalidDataException("ClearCodec 原色段越界");
                            for (int k = 0; k < count; k++)
                            {
                                int color = ReadColor(data, pos, bpp);
                                pos += bpp;
                                EmitPixels(dst, w, h, bpp, rowMask, color, 1, ref rowY, ref rowX);
                            }
                            written += count;
                        }
                    }
                }

                if (pos != end) throw new InvalidDataException("ClearCodec 色带存在尾随多余字节");
            }

            private static void AdvanceToActiveRow(uint rowMask, int h, ref int rowY)
            {
                while (rowY < h && (rowMask & (1u << rowY)) == 0) rowY++;
            }

            private static void EmitPixels(byte[] dst, int w, int h, int bpp, uint rowMask, int color, int count, ref int rowY, ref int rowX)
            {
                while (count > 0)
                {
                    int take = Math.Min(count, w - rowX);
                    int p = (rowY * w + rowX) * bpp;
                    for (int i = 0; i < take; i++, p += bpp) WriteColorToArray(dst, p, color, bpp);
                    rowX += take;
                    count -= take;
                    if (rowX == w)
                    {
                        rowX = 0;
                        rowY++;
                        AdvanceToActiveRow(rowMask, h, ref rowY);
                    }
                }
            }

            private void DecodeSubDeflate(byte[] data, int offset, int length, int w, int h, int bpp, byte[] dst)
            {
                int expected = w * h * bpp;
                using (var ms = new MemoryStream(data, offset, length, false))
                using (var inflate = new DeflateStream(ms, CompressionMode.Decompress))
                {
                    int read = 0;
                    while (read < expected)
                    {
                        int n = inflate.Read(diffBuf, read, expected - read);
                        if (n <= 0) throw new InvalidDataException("ClearCodec Deflate 小块截断");
                        read += n;
                    }
                    if (inflate.ReadByte() != -1) throw new InvalidDataException("ClearCodec Deflate 小块超长");
                }
                int stride = w * bpp;
                for (int y = 0; y < h; y++)
                {
                    int row = y * stride;
                    for (int k = 0; k < bpp; k++) dst[row + k] = diffBuf[row + k];
                    for (int i = bpp; i < stride; i++)
                        dst[row + i] = unchecked((byte)(diffBuf[row + i] + dst[row + i - bpp]));
                }
            }

            private static void UnpackTile(byte[] tile, int pixels, bool keepAlpha, byte fillX, byte[] dst, int dstOffset)
            {
                if (keepAlpha)
                {
                    Buffer.BlockCopy(tile, 0, dst, dstOffset, pixels * 4);
                    return;
                }
                int s = 0, d = dstOffset;
                for (int i = 0; i < pixels; i++, s += 3, d += 4)
                {
                    dst[d] = tile[s];
                    dst[d + 1] = tile[s + 1];
                    dst[d + 2] = tile[s + 2];
                    dst[d + 3] = fillX;
                }
            }

            private void DecodeBandPacked(byte[] data, int offset, int length, int w, int h, int bpp, byte[] dst)
            {
                int pos = offset, end = offset + length;
                int maskBytes = (h + 7) >> 3;
                if (pos + maskBytes + 1 > end) throw new InvalidDataException("ClearCodec 位打包头截断");
                uint rowMask = 0;
                for (int m = 0; m < maskBytes; m++) rowMask |= (uint)data[pos++] << (m * 8);
                if (h < 32 && (rowMask >> h) != 0) throw new InvalidDataException("ClearCodec 位打包行掩码越界");

                int paletteCount = data[pos++];
                if (paletteCount < 1 || paletteCount > 16) throw new InvalidDataException("ClearCodec 位打包色数越界");
                if (pos + paletteCount * bpp > end) throw new InvalidDataException("ClearCodec 位打包调色板截断");
                for (int p = 0; p < paletteCount; p++)
                {
                    palette[p] = ReadColor(data, pos, bpp);
                    pos += bpp;
                }
                int bgColor = palette[0];
                int fgPixels = 0;
                for (int y = 0; y < h; y++)
                {
                    if ((rowMask & (1u << y)) != 0) fgPixels += w;
                    else
                    {
                        int rowDst = y * w * bpp;
                        for (int x = 0; x < w; x++, rowDst += bpp) WriteColorToArray(dst, rowDst, bgColor, bpp);
                    }
                }
                int bits = paletteCount <= 2 ? 1 : paletteCount <= 4 ? 2 : 4;
                int expectedBytes = (fgPixels * bits + 7) >> 3;
                if (pos + expectedBytes != end) throw new InvalidDataException("ClearCodec 位打包字节长度不符");
                int bitMask = (1 << bits) - 1;
                int bitOffset = 0;
                for (int y = 0; y < h; y++)
                {
                    if ((rowMask & (1u << y)) == 0) continue;
                    int rowDst = y * w * bpp;
                    for (int x = 0; x < w; x++, rowDst += bpp)
                    {
                        int idx = (data[pos + (bitOffset >> 3)] >> (bitOffset & 7)) & bitMask;
                        if (idx >= paletteCount) throw new InvalidDataException("ClearCodec 位打包索引越界");
                        WriteColorToArray(dst, rowDst, palette[idx], bpp);
                        bitOffset += bits;
                    }
                }
            }

            private static int ReadUInt16(byte[] data, ref int pos) => ReadUInt16(data, ref pos, data.Length);

            private static int ReadUInt16(byte[] data, ref int pos, int limit)
            {
                if (pos + 2 > limit) throw new InvalidDataException("ClearCodec 长度字段截断");
                int v = data[pos] | (data[pos + 1] << 8);
                pos += 2;
                return v;
            }

            private static int ReadColor(byte[] data, int pos, int bpp) =>
                data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16) | (bpp == 4 ? (data[pos + 3] << 24) : 0);

            private static void WriteColorToArray(byte[] dst, int pos, int color, int bpp)
            {
                dst[pos] = (byte)color;
                dst[pos + 1] = (byte)(color >> 8);
                dst[pos + 2] = (byte)(color >> 16);
                if (bpp == 4) dst[pos + 3] = (byte)(color >> 24);
            }
        }
    }
}
