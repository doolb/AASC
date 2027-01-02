using System;
using System.IO;
using System.IO.Compression;
#if NET8_0_OR_GREATER
using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
#endif

namespace VirtualDesktopClient.Shared
{
    /// <summary>
    /// 参考 FreeRDP RemoteFX (MS-RDPRFX) 的纯 C# 64×64 瓦片编解码器。
    /// 采用定点 YCbCr / 可逆 RCT、3 级 5/3 整数提升小波（Lifting DWT/IDWT）、
    /// 10 子带移位量化、LL3 差分以及 RLGR1/RLGR3 自适应熵编码。兼容 net471、net10 与 Android。
    /// </summary>
    internal static class OfficeRemoteFx
    {
        internal const int TileSize = 64;
        internal const int TilePixels = TileSize * TileSize;
        internal const int PresetLossless = 0;
        internal const int PresetBalancedClear = 1;
        internal const int PresetEconomyClear = 2;
        internal const int MaxPreset = 7;

        private const byte FlagPresetMask = 7;
        private const byte FlagPreview = 8;
        private const byte FlagRlgr3 = 16;
        private const byte FlagKeepAlpha = 32;
        private const byte FlagReservedMask = unchecked((byte)~63);

        // 128×128 区域内的 4 个 64×64 象限对应的 4×4 32×32 小块掩码。
        private static readonly int[] QuadMasks = { 0x0033, 0x00CC, 0x3300, 0xCC00 };

        // 10 个子带在线性 4096 系数缓冲中的起止偏移：HL1, LH1, HH1, HL2, LH2, HH2, HL3, LH3, HH3, LL3。
        private static readonly int[] SubbandOffsets = { 0, 1024, 2048, 3072, 3328, 3584, 3840, 3904, 3968, 4032, 4096 };

        // 8 档亮度（Y）与色度（Cb/Cr）10 子带移位量化表。
        // 0 档用于可逆 RCT 逐像素无损（全 0 移位）；1..7 档在 Q4 定点域内做向零移位量化。
        private static readonly int[][] LumaQuants =
        {
            new[] { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 },       // 0: 无损 RCT
            new[] { 5, 5, 6, 4, 4, 5, 4, 4, 4, 4 },       // 1: balanced 清晰/补清
            new[] { 6, 6, 7, 5, 5, 6, 4, 4, 5, 4 },       // 2: economy 清晰/补清
            new[] { 7, 7, 8, 6, 6, 7, 5, 5, 6, 4 },       // 3: balanced 预览
            new[] { 8, 8, 9, 6, 6, 7, 5, 5, 6, 4 },       // 4: economy 预览 / balanced 压降
            new[] { 9, 9, 10, 7, 7, 8, 5, 5, 6, 5 },      // 5: 中压预览
            new[] { 10, 10, 11, 8, 8, 9, 6, 6, 7, 5 },    // 6: 高压预览
            new[] { 11, 11, 12, 8, 8, 9, 6, 6, 7, 5 }     // 7: 极限拥塞预览
        };

        private static readonly int[][] ChromaQuants =
        {
            new[] { 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 },       // 0: 无损 RCT
            new[] { 6, 6, 7, 5, 5, 6, 4, 4, 5, 4 },       // 1: balanced 清晰/补清
            new[] { 7, 7, 8, 6, 6, 7, 5, 5, 6, 4 },       // 2: economy 清晰/补清
            new[] { 8, 8, 9, 7, 7, 8, 6, 6, 7, 5 },       // 3: balanced 预览
            new[] { 9, 9, 10, 7, 7, 8, 6, 6, 7, 5 },      // 4: economy 预览 / balanced 压降
            new[] { 10, 10, 11, 8, 8, 9, 6, 6, 7, 5 },    // 5: 中压预览
            new[] { 11, 11, 12, 9, 9, 10, 7, 7, 8, 5 },   // 6: 高压预览
            new[] { 12, 12, 12, 9, 9, 10, 7, 7, 8, 6 }    // 7: 极限拥塞预览
        };

        // MS-RDPRFX 3.1.8.1.7.1 RLGR 自适应常量。
        private const int KPMAX = 80;
        private const int LSGR = 3;
        private const int UP_GR = 4;
        private const int DN_GR = 6;
        private const int UQ_GR = 3;
        private const int DQ_GR = 3;

        /// <summary>计算区域掩码所覆盖的 64×64 象限位图（低 4 位有效）。</summary>
        internal static int ExpectedQuadMask(OfficeWire.Area area, int mask)
        {
            int quads = 0;
            for (int q = 0; q < 4; q++)
            {
                if ((mask & QuadMasks[q]) == 0) continue;
                int qx = (q & 1) * TileSize;
                int qy = (q >> 1) * TileSize;
                if (qx < area.Width && qy < area.Height) quads |= 1 << q;
            }
            return quads;
        }

        /// <summary>根据档位、是否预览和当前网络压力选择量化预设索引。</summary>
        internal static int SelectPreset(string tier, bool preview, int pressure)
        {
            if (tier == "lossless") return PresetLossless;
            if (!preview) return tier == "balanced" ? PresetBalancedClear : PresetEconomyClear;
            int basePreset = tier == "balanced" ? 3 : 4;
            return Math.Min(MaxPreset, basePreset + Math.Max(0, pressure));
        }

        /// <summary>按流复用所有小波与 RLGR 工作缓冲，避免高频编码分配。</summary>
        internal sealed class Workspace
        {
            private readonly int[] yPlane = new int[TilePixels];
            private readonly int[] cbPlane = new int[TilePixels];
            private readonly int[] crPlane = new int[TilePixels];
            private readonly int[] dwtTemp = new int[TilePixels];
            private readonly int[] coeffsY = new int[TilePixels];
            private readonly int[] coeffsCb = new int[TilePixels];
            private readonly int[] coeffsCr = new int[TilePixels];
            private readonly byte[] alphaPlane = new byte[TilePixels];
            private readonly byte[] rlgrY = new byte[TilePixels * 4];
            private readonly byte[] rlgrCb = new byte[TilePixels * 4];
            private readonly byte[] rlgrCr = new byte[TilePixels * 4];
            private readonly MemoryStream packetOut = new MemoryStream(16384);
            private readonly MemoryStream alphaZip = new MemoryStream(4096);

            /// <summary>
            /// 将整帧中选中区域的 64×64 变化象限编码为 RemoteFX 块。
            /// </summary>
            internal byte[] Encode(byte[] framePixels, int stride, OfficeWire.Area area, int mask,
                                   int quantPreset, bool isPreview, bool rlgr3, bool lossless)
            {
                if (quantPreset < 0 || quantPreset > MaxPreset) throw new ArgumentOutOfRangeException(nameof(quantPreset));
                if (lossless && (quantPreset != PresetLossless || isPreview))
                    throw new InvalidOperationException("无损档禁止使用有损 RemoteFX 预设");

                int quadMask = ExpectedQuadMask(area, mask);
                if (quadMask == 0) throw new InvalidDataException("RemoteFX 无有效象限");

                bool keepAlpha = false;
                byte constantX = 0xFF;
                if (quantPreset == PresetLossless)
                {
                    bool firstSet = false;
                    for (int q = 0; q < 4 && !keepAlpha; q++)
                    {
                        if ((quadMask & (1 << q)) == 0) continue;
                        int qx = (q & 1) * TileSize, qy = (q >> 1) * TileSize;
                        int tw = Math.Min(TileSize, area.Width - qx), th = Math.Min(TileSize, area.Height - qy);
                        for (int y = 0; y < th && !keepAlpha; y++)
                        {
                            int row = (area.Y + qy + y) * stride + (area.X + qx) * 4;
                            for (int x = 0; x < tw; x++)
                            {
                                byte a = framePixels[row + x * 4 + 3];
                                if (!firstSet) { constantX = a; firstSet = true; }
                                else if (a != constantX) { keepAlpha = true; break; }
                            }
                        }
                    }
                }

                byte flags = (byte)(quantPreset & FlagPresetMask);
                if (isPreview) flags |= FlagPreview;
                if (rlgr3) flags |= FlagRlgr3;
                if (keepAlpha) flags |= FlagKeepAlpha;

                packetOut.SetLength(0);
                packetOut.WriteByte(flags);
                if (quantPreset == PresetLossless && !keepAlpha) packetOut.WriteByte(constantX);
                packetOut.WriteByte((byte)quadMask);

                int[] yQuant = LumaQuants[quantPreset];
                int[] cQuant = ChromaQuants[quantPreset];

                for (int q = 0; q < 4; q++)
                {
                    if ((quadMask & (1 << q)) == 0) continue;
                    int qx = (q & 1) * TileSize, qy = (q >> 1) * TileSize;
                    int tw = Math.Min(TileSize, area.Width - qx), th = Math.Min(TileSize, area.Height - qy);

                    ExtractTile(framePixels, stride, area.X + qx, area.Y + qy, tw, th, quantPreset == PresetLossless, keepAlpha);

                    Dwt2DForward(yPlane, dwtTemp, coeffsY);
                    Dwt2DForward(cbPlane, dwtTemp, coeffsCb);
                    Dwt2DForward(crPlane, dwtTemp, coeffsCr);

                    if (quantPreset != PresetLossless)
                    {
                        Quantize(coeffsY, yQuant);
                        Quantize(coeffsCb, cQuant);
                        Quantize(coeffsCr, cQuant);
                    }

                    DpcmForward(coeffsY);
                    DpcmForward(coeffsCb);
                    DpcmForward(coeffsCr);

                    int yLen = RlgrEncode(coeffsY, rlgrY, rlgr3);
                    int cbLen = RlgrEncode(coeffsCb, rlgrCb, rlgr3);
                    int crLen = RlgrEncode(coeffsCr, rlgrCr, rlgr3);

                    WriteUInt16(packetOut, yLen);
                    WriteUInt16(packetOut, cbLen);
                    WriteUInt16(packetOut, crLen);
                    packetOut.Write(rlgrY, 0, yLen);
                    packetOut.Write(rlgrCb, 0, cbLen);
                    packetOut.Write(rlgrCr, 0, crLen);

                    if (keepAlpha)
                    {
                        int alphaCount = tw * th;
                        alphaZip.SetLength(0);
                        using (var zip = new DeflateStream(alphaZip, CompressionLevel.Fastest, true))
                            zip.Write(alphaPlane, 0, alphaCount);
                        if (alphaZip.Length < alphaCount)
                        {
                            packetOut.WriteByte(1);
                            WriteUInt16(packetOut, (int)alphaZip.Length);
                            packetOut.Write(alphaZip.GetBuffer(), 0, (int)alphaZip.Length);
                        }
                        else
                        {
                            packetOut.WriteByte(0);
                            WriteUInt16(packetOut, alphaCount);
                            packetOut.Write(alphaPlane, 0, alphaCount);
                        }
                    }
                }
                return packetOut.ToArray();
            }

            /// <summary>
            /// 将 RemoteFX 块解码并直接写入目标桌面画布（自动按有效边缘裁切）。
            /// </summary>
            internal void Decode(byte[] data, OfficeWire.Area area, int mask, bool lossless,
                                 byte[] desktopPixels, int stride, out bool isPreview)
            {
                if (data.Length < 3) throw new InvalidDataException("RemoteFX 块过短");
                byte flags = data[0];
                if ((flags & FlagReservedMask) != 0) throw new InvalidDataException("RemoteFX 保留位非零");

                int quantPreset = flags & FlagPresetMask;
                isPreview = (flags & FlagPreview) != 0;
                bool rlgr3 = (flags & FlagRlgr3) != 0;
                bool keepAlpha = (flags & FlagKeepAlpha) != 0;

                if (lossless && (quantPreset != PresetLossless || isPreview))
                    throw new InvalidDataException("无损档拒绝有损或预览 RemoteFX 块");
                if (quantPreset == PresetLossless && isPreview)
                    throw new InvalidDataException("无损 RemoteFX 预设禁止标记预览");
                if (keepAlpha && quantPreset != PresetLossless)
                    throw new InvalidDataException("仅无损 RemoteFX 允许携带 X 通道");

                int pos = 1;
                byte fillX = 0xFF;
                if (quantPreset == PresetLossless && !keepAlpha)
                {
                    if (pos >= data.Length) throw new InvalidDataException("RemoteFX 缺少常量 X 字节");
                    fillX = data[pos++];
                }
                if (pos >= data.Length) throw new InvalidDataException("RemoteFX 缺少象限掩码");
                int quadMask = data[pos++];
                int expectedQuads = ExpectedQuadMask(area, mask);
                if (quadMask == 0 || quadMask != expectedQuads)
                    throw new InvalidDataException("RemoteFX 象限掩码与区域掩码不符");

                int[] yQuant = LumaQuants[quantPreset];
                int[] cQuant = ChromaQuants[quantPreset];

                for (int q = 0; q < 4; q++)
                {
                    if ((quadMask & (1 << q)) == 0) continue;
                    int yLen = ReadUInt16(data, ref pos);
                    int cbLen = ReadUInt16(data, ref pos);
                    int crLen = ReadUInt16(data, ref pos);
                    long total = (long)yLen + cbLen + crLen;
                    if (total > data.Length - pos) throw new InvalidDataException("RemoteFX 通道长度越界");

                    RlgrDecode(data, pos, yLen, coeffsY, rlgr3); pos += yLen;
                    RlgrDecode(data, pos, cbLen, coeffsCb, rlgr3); pos += cbLen;
                    RlgrDecode(data, pos, crLen, coeffsCr, rlgr3); pos += crLen;

                    DpcmInverse(coeffsY);
                    DpcmInverse(coeffsCb);
                    DpcmInverse(coeffsCr);

                    if (quantPreset != PresetLossless)
                    {
                        Dequantize(coeffsY, yQuant);
                        Dequantize(coeffsCb, cQuant);
                        Dequantize(coeffsCr, cQuant);
                    }

                    Dwt2DInverse(coeffsY, dwtTemp, yPlane);
                    Dwt2DInverse(coeffsCb, dwtTemp, cbPlane);
                    Dwt2DInverse(coeffsCr, dwtTemp, crPlane);

                    int qx = (q & 1) * TileSize, qy = (q >> 1) * TileSize;
                    int tw = Math.Min(TileSize, area.Width - qx), th = Math.Min(TileSize, area.Height - qy);
                    int alphaCount = tw * th;

                    if (keepAlpha)
                    {
                        if (pos + 3 > data.Length) throw new InvalidDataException("RemoteFX X 通道头截断");
                        byte mode = data[pos++];
                        int aLen = ReadUInt16(data, ref pos);
                        if (aLen == 0 || pos + aLen > data.Length) throw new InvalidDataException("RemoteFX X 通道长度越界");
                        if (mode == 0)
                        {
                            if (aLen != alphaCount) throw new InvalidDataException("RemoteFX 原始 X 通道长度不符");
                            Buffer.BlockCopy(data, pos, alphaPlane, 0, alphaCount);
                        }
                        else if (mode == 1)
                        {
                            using (var ms = new MemoryStream(data, pos, aLen, false))
                            using (var zip = new DeflateStream(ms, CompressionMode.Decompress))
                            {
                                int read = 0;
                                while (read < alphaCount)
                                {
                                    int n = zip.Read(alphaPlane, read, alphaCount - read);
                                    if (n <= 0) throw new InvalidDataException("RemoteFX X 通道解压截断");
                                    read += n;
                                }
                                if (zip.ReadByte() != -1) throw new InvalidDataException("RemoteFX X 通道解压超长");
                            }
                        }
                        else
                        {
                            throw new InvalidDataException("RemoteFX 未知 X 通道压缩模式");
                        }
                        pos += aLen;
                    }

                    WriteTile(desktopPixels, stride, area.X + qx, area.Y + qy, tw, th, quantPreset == PresetLossless, keepAlpha, fillX);
                }

                if (pos != data.Length) throw new InvalidDataException("RemoteFX 块存在尾随多余字节");
            }

            /// <summary>提取 64×64 象限像素并执行正向色彩变换；边缘不足 64 时复制末行/末列防小波振铃。</summary>
            private void ExtractTile(byte[] pixels, int stride, int ox, int oy, int tw, int th, bool reversible, bool keepAlpha)
            {
                int aPos = 0;
                for (int y = 0; y < TileSize; y++)
                {
                    int sy = oy + (y < th ? y : th - 1);
                    int row = sy * stride;
                    int dstRow = y * TileSize;
                    for (int x = 0; x < TileSize; x++)
                    {
                        int sx = ox + (x < tw ? x : tw - 1);
                        int p = row + sx * 4;
                        int b = pixels[p], g = pixels[p + 1], r = pixels[p + 2];
                        if (keepAlpha && y < th && x < tw) alphaPlane[aPos++] = pixels[p + 3];

                        if (reversible)
                        {
                            int cb = b - g;
                            int cr = r - g;
                            yPlane[dstRow + x] = g + ((cb + cr) >> 2) - 128;
                            cbPlane[dstRow + x] = cb;
                            crPlane[dstRow + x] = cr;
                        }
                        else
                        {
                            // 定点全范围 YCbCr，转 Q4（<< 4）以防 3 级 DWT 截断误差。
                            int yy = ((77 * r + 150 * g + 29 * b + 128) >> 8) - 128;
                            int cb = (-43 * r - 85 * g + 128 * b + 128) >> 8;
                            int cr = (128 * r - 107 * g - 21 * b + 128) >> 8;
                            yPlane[dstRow + x] = yy << 4;
                            cbPlane[dstRow + x] = cb << 4;
                            crPlane[dstRow + x] = cr << 4;
                        }
                    }
                }
            }

            /// <summary>逆色彩变换并裁切写回目标画布。</summary>
            private void WriteTile(byte[] pixels, int stride, int ox, int oy, int tw, int th, bool reversible, bool keepAlpha, byte fillX)
            {
                int aPos = 0;
                for (int y = 0; y < th; y++)
                {
                    int dstRow = (oy + y) * stride + ox * 4;
                    int srcRow = y * TileSize;
                    for (int x = 0; x < tw; x++)
                    {
                        int p = dstRow + x * 4;
                        int idx = srcRow + x;
                        if (reversible)
                        {
                            int cb = cbPlane[idx], cr = crPlane[idx];
                            int g = (yPlane[idx] + 128) - ((cb + cr) >> 2);
                            int b = g + cb, r = g + cr;
                            if ((uint)(r | g | b) > 255) throw new InvalidDataException("无损 RemoteFX 像素还原越界");
                            pixels[p] = (byte)b;
                            pixels[p + 1] = (byte)g;
                            pixels[p + 2] = (byte)r;
                            pixels[p + 3] = keepAlpha ? alphaPlane[aPos++] : fillX;
                        }
                        else
                        {
                            int yy = ((yPlane[idx] + 8) >> 4) + 128;
                            int cb = (cbPlane[idx] + 8) >> 4;
                            int cr = (crPlane[idx] + 8) >> 4;
                            int r = yy + ((359 * cr + 128) >> 8);
                            int g = yy - ((88 * cb + 183 * cr + 128) >> 8);
                            int b = yy + ((454 * cb + 128) >> 8);
                            pixels[p] = OfficeYuv.Clamp(b);
                            pixels[p + 1] = OfficeYuv.Clamp(g);
                            pixels[p + 2] = OfficeYuv.Clamp(r);
                            pixels[p + 3] = 0xFF;
                        }
                    }
                }
            }
        }

        // =================== 3 级 2D 5/3 整数提升小波（Lifting Scheme） ===================

        internal static void Dwt2DForward(int[] input, int[] temp, int[] output)
        {
            // Level 1: 64×64 -> HL1(0), LH1(1024), HH1(2048), LL1(3072..4095)
            Dwt2DBlockForward(input, temp, 32, output, 0, 1024, 2048, output, 3072);
            // Level 2: 32×32 (in output[3072..4095]) -> HL2(3072), LH2(3328), HH2(3584), LL2(3840..4095)
            Array.Copy(output, 3072, input, 0, 1024);
            Dwt2DBlockForward(input, temp, 16, output, 3072, 3328, 3584, output, 3840);
            // Level 3: 16×16 (in output[3840..4095]) -> HL3(3840), LH3(3904), HH3(3968), LL3(4032..4095)
            Array.Copy(output, 3840, input, 0, 256);
            Dwt2DBlockForward(input, temp, 8, output, 3840, 3904, 3968, output, 4032);
        }

        internal static void Dwt2DInverse(int[] input, int[] temp, int[] output)
        {
            // Level 3: LL3 + HL3/LH3/HH3 -> LL2 (16×16 写入 output[0..255])
            Dwt2DBlockInverse(input, 4032, input, 3840, 3904, 3968, temp, output, 8);
            // Level 2: LL2(output[0..255]) + HL2/LH2/HH2 -> LL1 (32×32 写入 output[0..1023])
            Array.Copy(output, 0, temp, 2048, 256);
            Dwt2DBlockInverse(temp, 2048, input, 3072, 3328, 3584, temp, output, 16);
            // Level 1: LL1(output[0..1023]) + HL1/LH1/HH1 -> 64×64 (写入 output[0..4095])
            Array.Copy(output, 0, temp, 2048, 1024);
            Dwt2DBlockInverse(temp, 2048, input, 0, 1024, 2048, temp, output, 32);
        }

        /// <summary>单级 2D LeGall 5/3 正变换：先水平 1D 拆分 L/H，再垂直 1D 拆分 LL/LH/HL/HH。</summary>
        private static void Dwt2DBlockForward(int[] src, int[] temp, int half,
            int[] dst, int hlOff, int lhOff, int hhOff, int[] llDst, int llOff)
        {
            int size = half * 2;
            // 1. 水平方向：每行拆分为左半 L[0..half-1] 和右半 H[half..size-1]，存入 temp。
            for (int y = 0; y < size; y++)
            {
                int sRow = y * size;
                int tRow = y * size;
                for (int n = 0; n < half - 1; n++)
                    temp[tRow + half + n] = src[sRow + 2 * n + 1] - ((src[sRow + 2 * n] + src[sRow + 2 * n + 2]) >> 1);
                temp[tRow + size - 1] = src[sRow + size - 1] - src[sRow + size - 2];

                temp[tRow] = src[sRow] + ((temp[tRow + half] + 1) >> 1);
                for (int n = 1; n < half; n++)
                    temp[tRow + n] = src[sRow + 2 * n] + ((temp[tRow + half + n - 1] + temp[tRow + half + n] + 2) >> 2);
            }

            // 2. 垂直方向：左半列拆为 LL / LH，右半列拆为 HL / HH。
#if NET8_0_OR_GREATER
            if (Vector128.IsHardwareAccelerated && (half & 3) == 0)
            {
                // 行优先 + SSE4.2 Vector128<int> 每次并行算 4 列，彻底消除列跨步缓存未命中，结果与标量逐位一致。
                ref int tRef = ref MemoryMarshal.GetArrayDataReference(temp);
                ref int dRef = ref MemoryMarshal.GetArrayDataReference(dst);
                ref int llRef = ref MemoryMarshal.GetArrayDataReference(llDst);
                Vector128<int> vOne = Vector128.Create(1);
                Vector128<int> vTwo = Vector128.Create(2);

                // 2a. 预测步（高通 LH & HH）
                for (int n = 0; n < half - 1; n++)
                {
                    int r0 = (2 * n) * size;
                    int r1 = (2 * n + 1) * size;
                    int r2 = (2 * n + 2) * size;
                    int oRow = n * half;
                    for (int x = 0; x < half; x += 4)
                    {
                        Vector128<int> e0 = Vector128.LoadUnsafe(ref tRef, (nuint)(r0 + x));
                        Vector128<int> o = Vector128.LoadUnsafe(ref tRef, (nuint)(r1 + x));
                        Vector128<int> e2 = Vector128.LoadUnsafe(ref tRef, (nuint)(r2 + x));
                        Vector128.StoreUnsafe(o - Vector128.ShiftRightArithmetic(e0 + e2, 1), ref dRef, (nuint)(lhOff + oRow + x));

                        Vector128<int> re0 = Vector128.LoadUnsafe(ref tRef, (nuint)(r0 + half + x));
                        Vector128<int> ro = Vector128.LoadUnsafe(ref tRef, (nuint)(r1 + half + x));
                        Vector128<int> re2 = Vector128.LoadUnsafe(ref tRef, (nuint)(r2 + half + x));
                        Vector128.StoreUnsafe(ro - Vector128.ShiftRightArithmetic(re0 + re2, 1), ref dRef, (nuint)(hhOff + oRow + x));
                    }
                }
                {
                    int rLast = (size - 1) * size;
                    int rPrev = (size - 2) * size;
                    int oLast = (half - 1) * half;
                    for (int x = 0; x < half; x += 4)
                    {
                        Vector128<int> o = Vector128.LoadUnsafe(ref tRef, (nuint)(rLast + x));
                        Vector128<int> p = Vector128.LoadUnsafe(ref tRef, (nuint)(rPrev + x));
                        Vector128.StoreUnsafe(o - p, ref dRef, (nuint)(lhOff + oLast + x));

                        Vector128<int> ro = Vector128.LoadUnsafe(ref tRef, (nuint)(rLast + half + x));
                        Vector128<int> rp = Vector128.LoadUnsafe(ref tRef, (nuint)(rPrev + half + x));
                        Vector128.StoreUnsafe(ro - rp, ref dRef, (nuint)(hhOff + oLast + x));
                    }
                }

                // 2b. 更新步（低通 LL & HL）
                for (int x = 0; x < half; x += 4)
                {
                    Vector128<int> t0 = Vector128.LoadUnsafe(ref tRef, (nuint)x);
                    Vector128<int> h0 = Vector128.LoadUnsafe(ref dRef, (nuint)(lhOff + x));
                    Vector128.StoreUnsafe(t0 + Vector128.ShiftRightArithmetic(h0 + vOne, 1), ref llRef, (nuint)(llOff + x));

                    Vector128<int> rt0 = Vector128.LoadUnsafe(ref tRef, (nuint)(half + x));
                    Vector128<int> rh0 = Vector128.LoadUnsafe(ref dRef, (nuint)(hhOff + x));
                    Vector128.StoreUnsafe(rt0 + Vector128.ShiftRightArithmetic(rh0 + vOne, 1), ref dRef, (nuint)(hlOff + x));
                }
                for (int n = 1; n < half; n++)
                {
                    int rEven = (2 * n) * size;
                    int hPrev = (n - 1) * half;
                    int hCur = n * half;
                    for (int x = 0; x < half; x += 4)
                    {
                        Vector128<int> ev = Vector128.LoadUnsafe(ref tRef, (nuint)(rEven + x));
                        Vector128<int> hp = Vector128.LoadUnsafe(ref dRef, (nuint)(lhOff + hPrev + x));
                        Vector128<int> hc = Vector128.LoadUnsafe(ref dRef, (nuint)(lhOff + hCur + x));
                        Vector128.StoreUnsafe(ev + Vector128.ShiftRightArithmetic(hp + hc + vTwo, 2), ref llRef, (nuint)(llOff + hCur + x));

                        Vector128<int> rev = Vector128.LoadUnsafe(ref tRef, (nuint)(rEven + half + x));
                        Vector128<int> rhp = Vector128.LoadUnsafe(ref dRef, (nuint)(hhOff + hPrev + x));
                        Vector128<int> rhc = Vector128.LoadUnsafe(ref dRef, (nuint)(hhOff + hCur + x));
                        Vector128.StoreUnsafe(rev + Vector128.ShiftRightArithmetic(rhp + rhc + vTwo, 2), ref dRef, (nuint)(hlOff + hCur + x));
                    }
                }
                return;
            }
#endif
            for (int x = 0; x < half; x++)
            {
                // 左半列 -> LL & LH
                for (int n = 0; n < half - 1; n++)
                    dst[lhOff + n * half + x] = temp[(2 * n + 1) * size + x] - ((temp[(2 * n) * size + x] + temp[(2 * n + 2) * size + x]) >> 1);
                dst[lhOff + (half - 1) * half + x] = temp[(size - 1) * size + x] - temp[(size - 2) * size + x];

                llDst[llOff + x] = temp[x] + ((dst[lhOff + x] + 1) >> 1);
                for (int n = 1; n < half; n++)
                    llDst[llOff + n * half + x] = temp[(2 * n) * size + x] + ((dst[lhOff + (n - 1) * half + x] + dst[lhOff + n * half + x] + 2) >> 2);

                // 右半列 -> HL & HH
                int rx = x + half;
                for (int n = 0; n < half - 1; n++)
                    dst[hhOff + n * half + x] = temp[(2 * n + 1) * size + rx] - ((temp[(2 * n) * size + rx] + temp[(2 * n + 2) * size + rx]) >> 1);
                dst[hhOff + (half - 1) * half + x] = temp[(size - 1) * size + rx] - temp[(size - 2) * size + rx];

                dst[hlOff + x] = temp[rx] + ((dst[hhOff + x] + 1) >> 1);
                for (int n = 1; n < half; n++)
                    dst[hlOff + n * half + x] = temp[(2 * n) * size + rx] + ((dst[hhOff + (n - 1) * half + x] + dst[hhOff + n * half + x] + 2) >> 2);
            }
        }

        /// <summary>单级 2D LeGall 5/3 逆变换（与正变换逐位精确互逆）。</summary>
        private static void Dwt2DBlockInverse(int[] llSrc, int llOff, int[] bands, int hlOff, int lhOff, int hhOff,
            int[] temp, int[] dst, int half)
        {
            int size = half * 2;
            // 注意 temp[0..size*size-1] 当 half=32 时会覆盖到 4096，因此在逆变换时不能和 llSrc 冲突；
            // 为彻底避免冲突，垂直逆变换直接写入 dst（作为行缓冲），水平逆变换用 temp[0..size-1] 作单行暂存。
            for (int x = 0; x < half; x++)
            {
                // 还原左半列（LL + LH -> dst 偶/奇行左半）
                dst[x] = llSrc[llOff + x] - ((bands[lhOff + x] + 1) >> 1);
                for (int n = 1; n < half; n++)
                    dst[(2 * n) * size + x] = llSrc[llOff + n * half + x] - ((bands[lhOff + (n - 1) * half + x] + bands[lhOff + n * half + x] + 2) >> 2);
                for (int n = 0; n < half - 1; n++)
                    dst[(2 * n + 1) * size + x] = bands[lhOff + n * half + x] + ((dst[(2 * n) * size + x] + dst[(2 * n + 2) * size + x]) >> 1);
                dst[(size - 1) * size + x] = bands[lhOff + (half - 1) * half + x] + dst[(size - 2) * size + x];

                // 还原右半列（HL + HH -> dst 偶/奇行右半）
                int rx = x + half;
                dst[rx] = bands[hlOff + x] - ((bands[hhOff + x] + 1) >> 1);
                for (int n = 1; n < half; n++)
                    dst[(2 * n) * size + rx] = bands[hlOff + n * half + x] - ((bands[hhOff + (n - 1) * half + x] + bands[hhOff + n * half + x] + 2) >> 2);
                for (int n = 0; n < half - 1; n++)
                    dst[(2 * n + 1) * size + rx] = bands[hhOff + n * half + x] + ((dst[(2 * n) * size + rx] + dst[(2 * n + 2) * size + rx]) >> 1);
                dst[(size - 1) * size + rx] = bands[hhOff + (half - 1) * half + x] + dst[(size - 2) * size + rx];
            }

            // 水平方向逆变换：逐行在 temp[0..size-1] 中还原再回写 dst。
            for (int y = 0; y < size; y++)
            {
                int row = y * size;
                temp[0] = dst[row] - ((dst[row + half] + 1) >> 1);
                for (int n = 1; n < half; n++)
                    temp[2 * n] = dst[row + n] - ((dst[row + half + n - 1] + dst[row + half + n] + 2) >> 2);
                for (int n = 0; n < half - 1; n++)
                    temp[2 * n + 1] = dst[row + half + n] + ((temp[2 * n] + temp[2 * n + 2]) >> 1);
                temp[size - 1] = dst[row + size - 1] + temp[size - 2];
                Array.Copy(temp, 0, dst, row, size);
            }
        }

        // =================== 子带移位量化与 LL3 DPCM ===================

        private static void Quantize(int[] coeffs, int[] shifts)
        {
#if NET8_0_OR_GREATER
            if (Vector128.IsHardwareAccelerated)
            {
                ref int cRef = ref MemoryMarshal.GetArrayDataReference(coeffs);
                for (int band = 0; band < 10; band++)
                {
                    int s = shifts[band];
                    if (s == 0) continue;
                    int start = SubbandOffsets[band], end = SubbandOffsets[band + 1];
                    for (int i = start; i < end; i += 4)
                    {
                        Vector128<int> v = Vector128.LoadUnsafe(ref cRef, (nuint)i);
                        // 二补码无分支向零移位：v >= 0 ? (v >> s) : -((-v) >> s)，与标量逐位等价。
                        Vector128<int> mask = Vector128.ShiftRightArithmetic(v, 31);
                        Vector128<int> abs = (v ^ mask) - mask;
                        Vector128<int> q = Vector128.ShiftRightArithmetic(abs, s);
                        Vector128.StoreUnsafe((q ^ mask) - mask, ref cRef, (nuint)i);
                    }
                }
                return;
            }
#endif
            for (int band = 0; band < 10; band++)
            {
                int s = shifts[band];
                if (s == 0) continue;
                int start = SubbandOffsets[band], end = SubbandOffsets[band + 1];
                for (int i = start; i < end; i++)
                {
                    int v = coeffs[i];
                    coeffs[i] = v >= 0 ? (v >> s) : -((-v) >> s);
                }
            }
        }

        private static void Dequantize(int[] coeffs, int[] shifts)
        {
            for (int band = 0; band < 10; band++)
            {
                int s = shifts[band];
                if (s == 0) continue;
                int start = SubbandOffsets[band], end = SubbandOffsets[band + 1];
                for (int i = start; i < end; i++)
                    coeffs[i] <<= s;
            }
        }

        private static void DpcmForward(int[] coeffs)
        {
            for (int i = 4095; i > 4032; i--) coeffs[i] -= coeffs[i - 1];
        }

        private static void DpcmInverse(int[] coeffs)
        {
            for (int i = 4033; i < 4096; i++) coeffs[i] += coeffs[i - 1];
        }

        // =================== RLGR1 / RLGR3 位流编解码（MS-RDPRFX） ===================

        internal static int RlgrEncode(int[] coeffs, byte[] output, bool rlgr3)
        {
            var writer = new BitWriter(output);
            int kp = 1 << LSGR;
            int krp = 1 << LSGR;
            int idx = 0;
            const int total = TilePixels;

            while (idx < total)
            {
                int k = kp >> LSGR;
                int kr = krp >> LSGR;

                if (k != 0)
                {
                    // RL 模式：SIMD 快速跳过大片高频零系数。
#if NET8_0_OR_GREATER
                    int zeros = coeffs.AsSpan(idx, total - idx).IndexOfAnyExcept(0);
                    if (zeros < 0) break;
                    idx += zeros;
#else
                    int zeros = 0;
                    while (idx < total && coeffs[idx] == 0) { zeros++; idx++; }
#endif

                    int runMax = 1 << k;
                    while (zeros >= runMax)
                    {
                        writer.WriteBit(0);
                        zeros -= runMax;
                        kp = Math.Min(kp + UP_GR, KPMAX);
                        k = kp >> LSGR;
                        runMax = 1 << k;
                    }

                    // 尾部全零直接截断，解码端读到流尾自动补零。
                    if (idx >= total) break;

                    writer.WriteBit(1);
                    writer.WriteBits((uint)zeros, k);

                    int val = coeffs[idx++];
                    int sign = val < 0 ? 1 : 0;
                    uint mag = (uint)(val < 0 ? -val : val) - 1u;
                    writer.WriteBit(sign);
                    WriteGolombRice(ref writer, mag, ref krp);
                    kp = Math.Max(0, kp - DN_GR);
                }
                else
                {
                    // GR 模式：密集非零值直接编码。
                    if (!rlgr3)
                    {
                        int v = coeffs[idx++];
                        uint u = v < 0 ? (uint)(-2 * v - 1) : (uint)(2 * v);
                        WriteGolombRice(ref writer, u, ref krp);
                        kp = u == 0 ? Math.Min(KPMAX, kp + UQ_GR) : Math.Max(0, kp - DQ_GR);
                    }
                    else
                    {
                        int v1 = coeffs[idx++];
                        int v2 = idx < total ? coeffs[idx++] : 0;
                        uint u1 = v1 < 0 ? (uint)(-2 * v1 - 1) : (uint)(2 * v1);
                        uint u2 = v2 < 0 ? (uint)(-2 * v2 - 1) : (uint)(2 * v2);
                        uint sum = u1 + u2;
                        WriteGolombRice(ref writer, sum, ref krp);
                        if (sum > 0)
                        {
                            int bits = BitsNeeded(sum);
                            writer.WriteBits(u1, bits);
                        }
                        if (u1 == 0 && u2 == 0) kp = Math.Min(KPMAX, kp + UQ_GR);
                        else kp = Math.Max(0, kp - DQ_GR);
                    }
                }
            }
            return writer.Flush();
        }

        internal static void RlgrDecode(byte[] input, int offset, int length, int[] coeffs, bool rlgr3)
        {
            Array.Clear(coeffs, 0, TilePixels);
            if (length == 0) return;

            var reader = new BitReader(input, offset, length);
            int kp = 1 << LSGR;
            int krp = 1 << LSGR;
            int idx = 0;
            const int total = TilePixels;

            while (idx < total && reader.HasBits)
            {
                int k = kp >> LSGR;

                if (k != 0)
                {
                    int zeros = 0;
                    bool hitOne = false;
                    while (reader.HasBits)
                    {
                        if (reader.ReadBit() == 0)
                        {
                            zeros += 1 << k;
                            if (idx + zeros > total)
                            {
                                // 末尾纯零填充比特（padding 0）不应溢出到下一块，若流内仍有非零位则报错。
                                if (reader.HasRemainingNonZero())
                                    throw new InvalidDataException("RLGR 零游程超出瓦片边界");
                                return;
                            }
                            kp = Math.Min(kp + UP_GR, KPMAX);
                            k = kp >> LSGR;
                        }
                        else
                        {
                            hitOne = true;
                            break;
                        }
                    }
                    if (!hitOne) return;

                    if (k > 0) zeros += (int)reader.ReadBits(k);
                    idx += zeros;
                    if (idx >= total) throw new InvalidDataException("RLGR 非零索引越界");

                    int sign = reader.ReadBit();
                    uint mag = ReadGolombRice(ref reader, ref krp) + 1u;
                    if (mag > 65536u) throw new InvalidDataException("RLGR 系数幅值异常");
                    coeffs[idx++] = sign != 0 ? -(int)mag : (int)mag;
                    kp = Math.Max(0, kp - DN_GR);
                }
                else
                {
                    if (!rlgr3)
                    {
                        uint u = ReadGolombRice(ref reader, ref krp);
                        if (u > 131072u) throw new InvalidDataException("RLGR1 系数幅值异常");
                        coeffs[idx++] = (u & 1u) != 0 ? -(int)((u + 1u) >> 1) : (int)(u >> 1);
                        kp = u == 0 ? Math.Min(KPMAX, kp + UQ_GR) : Math.Max(0, kp - DQ_GR);
                    }
                    else
                    {
                        uint sum = ReadGolombRice(ref reader, ref krp);
                        if (sum > 262144u) throw new InvalidDataException("RLGR3 系数和异常");
                        uint u1 = 0;
                        if (sum > 0)
                        {
                            int bits = BitsNeeded(sum);
                            u1 = reader.ReadBits(bits);
                            if (u1 > sum) throw new InvalidDataException("RLGR3 分量超过总和");
                        }
                        uint u2 = sum - u1;
                        coeffs[idx++] = (u1 & 1u) != 0 ? -(int)((u1 + 1u) >> 1) : (int)(u1 >> 1);
                        if (idx < total)
                            coeffs[idx++] = (u2 & 1u) != 0 ? -(int)((u2 + 1u) >> 1) : (int)(u2 >> 1);
                        else if (u2 != 0)
                            throw new InvalidDataException("RLGR3 末尾奇数对存在非零值");
                        if (u1 == 0 && u2 == 0) kp = Math.Min(KPMAX, kp + UQ_GR);
                        else kp = Math.Max(0, kp - DQ_GR);
                    }
                }
            }

            if (reader.RemainingBits >= 8 || reader.HasRemainingNonZero())
                throw new InvalidDataException("RLGR 位流尾部存在多余数据");
        }

        private static void WriteGolombRice(ref BitWriter writer, uint value, ref int krp)
        {
            int kr = krp >> LSGR;
            uint vk = value >> kr;
            if (vk >= 31)
            {
                // 极大异常值逃逸：写 31 个 1 + 0 + 18 位完整值，避免一元码爆长。
                writer.WriteBits(0xFFFFFFFEu, 32);
                writer.WriteBits(value, 18);
                krp = Math.Min(KPMAX, krp + 16);
                return;
            }
            if (vk == 0)
            {
                writer.WriteBit(0);
            }
            else
            {
                writer.WriteBits(((1u << (int)vk) - 1u) << 1, (int)vk + 1);
            }
            if (kr > 0) writer.WriteBits(value & ((1u << kr) - 1u), kr);

            if (vk == 0) krp = Math.Max(0, krp - 2);
            else if (vk > 1) krp = Math.Min(KPMAX, krp + (int)vk);
        }

        private static uint ReadGolombRice(ref BitReader reader, ref int krp)
        {
            int kr = krp >> LSGR;
            uint vk = 0;
            while (reader.ReadBit() == 1)
            {
                vk++;
                if (vk > 31) throw new InvalidDataException("RLGR 一元前缀超长");
            }
            if (vk == 31)
            {
                uint escaped = reader.ReadBits(18);
                krp = Math.Min(KPMAX, krp + 16);
                return escaped;
            }
            uint rem = kr > 0 ? reader.ReadBits(kr) : 0u;
            if (vk == 0) krp = Math.Max(0, krp - 2);
            else if (vk > 1) krp = Math.Min(KPMAX, krp + (int)vk);
            return (vk << kr) | rem;
        }

        private static int BitsNeeded(uint value)
        {
#if NET8_0_OR_GREATER
            return value == 0 ? 0 : 32 - BitOperations.LeadingZeroCount(value);
#else
            int bits = 0;
            while (value > 0) { bits++; value >>= 1; }
            return bits;
#endif
        }

        private static void WriteUInt16(Stream stream, int value)
        {
            if ((uint)value > ushort.MaxValue) throw new InvalidDataException("RemoteFX 通道长度超出 16 位上限");
            stream.WriteByte((byte)value);
            stream.WriteByte((byte)(value >> 8));
        }

        private static int ReadUInt16(byte[] data, ref int pos)
        {
            if (pos + 2 > data.Length) throw new InvalidDataException("RemoteFX 通道长度截断");
            int v = data[pos] | (data[pos + 1] << 8);
            pos += 2;
            return v;
        }

        /// <summary>高位优先（MSB-first）的 64 位批量零分配位流写入器。</summary>
        private struct BitWriter
        {
            private readonly byte[] buffer;
            private int bytePos;
            private ulong accum;
            private int bitCount;

            internal BitWriter(byte[] buffer)
            {
                this.buffer = buffer;
                bytePos = 0;
                accum = 0;
                bitCount = 0;
            }

            internal void WriteBit(int bit)
            {
                accum = (accum << 1) | ((ulong)(uint)bit & 1UL);
                bitCount++;
                if (bitCount >= 32) FlushBytes();
            }

            internal void WriteBits(uint value, int count)
            {
                if (count <= 0) return;
                ulong masked = count >= 32 ? value : (value & ((1UL << count) - 1UL));
                accum = (accum << count) | masked;
                bitCount += count;
                if (bitCount >= 32) FlushBytes();
            }

            private void FlushBytes()
            {
                while (bitCount >= 8)
                {
                    bitCount -= 8;
                    if (bytePos >= buffer.Length) throw new InvalidDataException("RLGR 编码输出缓冲溢出");
                    buffer[bytePos++] = (byte)(accum >> bitCount);
                }
            }

            internal int Flush()
            {
                FlushBytes();
                if (bitCount > 0)
                {
                    if (bytePos >= buffer.Length) throw new InvalidDataException("RLGR 编码输出缓冲溢出");
                    buffer[bytePos++] = (byte)(accum << (8 - bitCount));
                    accum = 0;
                    bitCount = 0;
                }
                return bytePos;
            }
        }

        /// <summary>高位优先（MSB-first）的严格越界校验位流读取器。</summary>
        private struct BitReader
        {
            private readonly byte[] buffer;
            private readonly int endBit;
            private int bitPos;

            internal BitReader(byte[] buffer, int offset, int length)
            {
                this.buffer = buffer;
                bitPos = offset * 8;
                endBit = (offset + length) * 8;
            }

            internal bool HasBits => bitPos < endBit;
            internal int RemainingBits => endBit - bitPos;

            internal int ReadBit()
            {
                if (bitPos >= endBit) throw new InvalidDataException("RLGR 位流读取越界");
                int b = (buffer[bitPos >> 3] >> (7 - (bitPos & 7))) & 1;
                bitPos++;
                return b;
            }

            internal uint ReadBits(int count)
            {
                if (bitPos + count > endBit) throw new InvalidDataException("RLGR 位流字段截断");
                uint v = 0;
                for (int i = 0; i < count; i++)
                    v = (v << 1) | (uint)ReadBit();
                return v;
            }

            internal bool HasRemainingNonZero()
            {
                int p = bitPos;
                while (p < endBit)
                {
                    if (((buffer[p >> 3] >> (7 - (p & 7))) & 1) != 0) return true;
                    p++;
                }
                return false;
            }
        }
    }
}
