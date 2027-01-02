using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using VirtualDesktopClient.Shared;
using CodecKind = VirtualDesktopClient.Shared.OfficeWire.Codec;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal sealed partial class OfficeEncoder
    {
        private readonly ClearRfxEncoder? clearRfx;

        /// <summary>
        /// 参考 FreeRDP 的 ClearCodec + RemoteFX 区域路由编码器。
        /// - 文字/表格/扁平界面走无损 ClearCodec（短程图元缓存 + 主导色带 + RLEX）；
        /// - 照片/渐变/高熵复杂区域走 64×64 RemoteFX（5/3 整数小波 + 10 子带量化 + RLGR）；
        /// - 无损档严禁有损量化，在无损 ClearCodec、无损 5/3 RCT RemoteFX 与可逆 Yuv444 中择优；
        /// - 带宽、预览阈值与静止补清预算严格沿用既有 OfficeProfile 与 OfficePacing 策略。
        /// </summary>
        private sealed class ClearRfxEncoder
        {
            internal readonly struct ParallelRfxResult
            {
                internal readonly bool HasResult;
                internal readonly byte[]? Data;
                internal readonly bool Preview;
                internal readonly int EffectivePressure;
                internal ParallelRfxResult(byte[]? data, bool preview, int effectivePressure)
                {
                    HasResult = true;
                    Data = data;
                    Preview = preview;
                    EffectivePressure = effectivePressure;
                }
            }

            internal readonly struct ParallelRfxJob
            {
                internal readonly int Index;
                internal readonly OfficeWire.Area Area;
                internal readonly int Mask;
                internal readonly int Size;
                internal readonly bool Fixing;
                internal ParallelRfxJob(int index, OfficeWire.Area area, int mask, int size, bool fixing)
                {
                    Index = index;
                    Area = area;
                    Mask = mask;
                    Size = size;
                    Fixing = fixing;
                }
            }

            private readonly OfficeProfile profile;
            private readonly bool lossless;
            private readonly OfficeClearCodec.Encoder clear = new OfficeClearCodec.Encoder();
            private readonly OfficeRemoteFx.Workspace rfx = new OfficeRemoteFx.Workspace();
            private readonly ThreadLocal<OfficeRemoteFx.Workspace> parallelRfx = new ThreadLocal<OfficeRemoteFx.Workspace>(() => new OfficeRemoteFx.Workspace());
            private readonly YuvEncoder? losslessYuv;
            private readonly HashSet<int> sampleColors = new HashSet<int>();
            private bool pendingCacheReset;

            internal ClearRfxEncoder(OfficeProfile profile)
            {
                this.profile = profile;
                lossless = profile.Name == "lossless";
                if (lossless) losslessYuv = new YuvEncoder(CodecKind.Yuv444);
            }

            internal void Reset()
            {
                clear.Reset();
                pendingCacheReset = true;
            }

            internal OfficeWire.Block Encode(DesktopPixels frame, OfficeWire.Area area, int mask, byte[] compact, int size,
                                             bool reset, bool fixing, bool scrolling, int pressure, out bool preview,
                                             ParallelRfxResult precomputed = default, sbyte uiLikeHint = -1)
            {
                preview = false;
                bool resetCache = reset && pendingCacheReset;
                int stride = frame.Width * 4;

                if (lossless)
                {
                    return EncodeLossless(frame, stride, area, mask, compact, size, resetCache, precomputed, uiLikeHint);
                }

                // 若并行预编码已判定本区域为非文字/UI 且编码条件未变，直接复用并行 RemoteFX 结果避免重复计算。
                int effectivePressure = reset || scrolling ? 0 : pressure;
                if (precomputed.HasResult && precomputed.EffectivePressure == effectivePressure)
                {
                    byte[]? preData = precomputed.Data;
                    byte[]? fallbackClear = null;
                    if (preData == null || preData.Length > size / 2)
                        fallbackClear = clear.Encode(area, mask, compact, size, false, resetCache);
                    if (fallbackClear != null && (preData == null || fallbackClear.Length <= preData.Length))
                    {
                        CommitClear();
                        return new OfficeWire.Block(area.Index, mask, CodecKind.ClearCodec, fallbackClear);
                    }
                    clear.DiscardStaged();
                    preview = precomputed.Preview;
                    return new OfficeWire.Block(area.Index, mask, CodecKind.RemoteFx, preData!);
                }

                // 稀疏采样估算区域内容特征（若预扫已判定则直接复用，避免二次采样）：低色数或高零差分判定为文字/UI，优先走无损 ClearCodec。
                bool uiLike = uiLikeHint >= 0 ? uiLikeHint != 0 : LooksLikeTextOrUi(compact, size);
                byte[]? clearData = null;

                if (uiLike)
                {
                    clearData = clear.Encode(area, mask, compact, size, false, resetCache);
                    // 文字/UI 在 ClearCodec 下足够紧凑时直接无损发出，无需 RemoteFX 量化与后续补清。
                    if (clearData.Length < profile.MinBytes || clearData.Length * 100 <= size * 35)
                    {
                        CommitClear();
                        return new OfficeWire.Block(area.Index, mask, CodecKind.ClearCodec, clearData);
                    }
                }

                // 判断是否进入大变化预览层，完全复用 OfficeProfile.ChangedPercent / MinBytes 与 OfficePacing.Pressure。
                int total = area.Width * area.Height * 4;
                bool largeChange = !fixing && profile.Quality > 0 && size * 100 >= total * profile.ChangedPercent;
                bool usePreview = largeChange && (!uiLike || (clearData != null && clearData.Length >= profile.MinBytes));
                int quantPreset = OfficeRemoteFx.SelectPreset(profile.Name, usePreview, effectivePressure);

                byte[]? rfxData = TryEncodeRemoteFx(rfx, frame.Pixels, stride, area, mask, quantPreset, usePreview, true, false);

                // 如果 RemoteFX 无法编码或比无损 ClearCodec 更大，优先发出无损 ClearCodec。
                if (clearData == null && (rfxData == null || rfxData.Length > size / 2))
                {
                    clearData = clear.Encode(area, mask, compact, size, false, resetCache);
                }

                if (clearData != null && (rfxData == null || clearData.Length <= rfxData.Length))
                {
                    CommitClear();
                    return new OfficeWire.Block(area.Index, mask, CodecKind.ClearCodec, clearData);
                }

                clear.DiscardStaged();
                preview = usePreview;
                return new OfficeWire.Block(area.Index, mask, CodecKind.RemoteFx, rfxData!);
            }

            private OfficeWire.Block EncodeLossless(DesktopPixels frame, int stride, OfficeWire.Area area, int mask,
                                                    byte[] compact, int size, bool resetCache, ParallelRfxResult precomputed, sbyte uiLikeHint)
            {
                // 高熵照片区直接走无损 5/3 RCT RemoteFX 与可逆 Yuv444 择优，省去无效 ClearCodec 计算耗时。
                bool isPhoto = precomputed.HasResult || (uiLikeHint >= 0 ? uiLikeHint == 0 : !LooksLikeTextOrUi(compact, size));
                if (isPhoto)
                {
                    byte[]? photoRfx = precomputed.HasResult
                        ? precomputed.Data
                        : TryEncodeRemoteFx(rfx, frame.Pixels, stride, area, mask, OfficeRemoteFx.PresetLossless, false, false, true);
                    if (photoRfx != null && photoRfx.Length * 100 <= size * 55)
                        return new OfficeWire.Block(area.Index, mask, CodecKind.RemoteFx, photoRfx);
                    if (losslessYuv != null)
                    {
                        OfficeWire.Block yuvBlock = losslessYuv.Encode(area, mask, compact, size, int.MaxValue, 0, out _);
                        if (photoRfx == null || yuvBlock.Data.Length <= photoRfx.Length) return yuvBlock;
                    }
                    if (photoRfx != null) return new OfficeWire.Block(area.Index, mask, CodecKind.RemoteFx, photoRfx);
                }

                byte[] clearData = clear.Encode(area, mask, compact, size, true, resetCache);
                // 低熵文字/UI 块压缩率极佳，直接返回无损 ClearCodec，免去多余小波/Yuv444 计算。
                if (clearData.Length * 100 <= size * 35)
                {
                    CommitClear();
                    return new OfficeWire.Block(area.Index, mask, CodecKind.ClearCodec, clearData);
                }

                OfficeWire.Block? bestAlt = null;
                byte[]? rfxData = TryEncodeRemoteFx(rfx, frame.Pixels, stride, area, mask,
                    OfficeRemoteFx.PresetLossless, false, false, true);
                if (rfxData != null && rfxData.Length < clearData.Length)
                {
                    bestAlt = new OfficeWire.Block(area.Index, mask, CodecKind.RemoteFx, rfxData);
                }

                if (losslessYuv != null)
                {
                    OfficeWire.Block yuvBlock = losslessYuv.Encode(area, mask, compact, size, int.MaxValue, 0, out _);
                    int bestLen = bestAlt != null ? bestAlt.Data.Length : clearData.Length;
                    if (yuvBlock.Data.Length < bestLen)
                    {
                        bestAlt = yuvBlock;
                    }
                }

                if (bestAlt != null)
                {
                    clear.DiscardStaged();
                    return bestAlt;
                }

                CommitClear();
                return new OfficeWire.Block(area.Index, mask, CodecKind.ClearCodec, clearData);
            }

            /// <summary>
            /// 多核并行预编码本帧中多个无缓存依赖的纯 RemoteFX 照片/视频区域；ClearCodec 仍按严格顺序维护环形图元缓存。
            /// </summary>
            internal void PreEncodeParallelRfx(DesktopPixels frame, List<ParallelRfxJob> jobs, ParallelRfxResult[] results,
                                               bool reset, int pressure, CancellationToken token)
            {
                if (jobs.Count < 4) return;
                int stride = frame.Width * 4;
                int effPressure = reset ? 0 : pressure;
                var opts = new ParallelOptions
                {
                    CancellationToken = token,
                    MaxDegreeOfParallelism = Math.Min(Environment.ProcessorCount, 8)
                };
                Parallel.For(0, jobs.Count, opts, j =>
                {
                    ParallelRfxJob job = jobs[j];
                    OfficeRemoteFx.Workspace ws = parallelRfx.Value!;
                    if (lossless)
                    {
                        byte[]? data = TryEncodeRemoteFx(ws, frame.Pixels, stride, job.Area, job.Mask,
                            OfficeRemoteFx.PresetLossless, false, false, true);
                        results[job.Index] = new ParallelRfxResult(data, false, effPressure);
                    }
                    else
                    {
                        int total = job.Area.Width * job.Area.Height * 4;
                        bool usePreview = !job.Fixing && profile.Quality > 0 && job.Size * 100 >= total * profile.ChangedPercent;
                        int quantPreset = OfficeRemoteFx.SelectPreset(profile.Name, usePreview, effPressure);
                        byte[]? data = TryEncodeRemoteFx(ws, frame.Pixels, stride, job.Area, job.Mask,
                            quantPreset, usePreview, true, false);
                        results[job.Index] = new ParallelRfxResult(data, usePreview, effPressure);
                    }
                });
            }

            /// <summary>直接在原帧内存上稀疏采样判断区域是否偏向文字/UI（无除法定步采样），供并行 RemoteFX 分流阶段免拷贝快速筛选。</summary>
            internal bool LooksLikeTextOrUiArea(byte[] framePixels, int stride, OfficeWire.Area area, int mask)
            {
                if (mask == area.Mask)
                {
                    int w = area.Width, h = area.Height;
                    if (w * h <= 64) return true;
                    sampleColors.Clear();
                    int samples = 0, flatPairs = 0;
                    // 整区固定 8×8 网格均匀采样 256 点（无除法，纯位移与步进），耗时 <1us。
                    int yStep = Math.Max(1, h >> 4);
                    int xStep = Math.Max(1, w >> 4);
                    for (int y = 0; y < h; y += yStep)
                    {
                        int row = (area.Y + y) * stride + area.X * 4;
                        for (int x = 0; x < w; x += xStep)
                        {
                            int off = row + (x << 2);
                            int c = framePixels[off] | (framePixels[off + 1] << 8) | (framePixels[off + 2] << 16);
                            sampleColors.Add(c);
                            if (x + 1 < w)
                            {
                                int n = off + 4;
                                if (framePixels[off] == framePixels[n] && framePixels[off + 1] == framePixels[n + 1] && framePixels[off + 2] == framePixels[n + 2])
                                    flatPairs++;
                            }
                            samples++;
                        }
                    }
                    return sampleColors.Count <= 40 || flatPairs * 100 >= samples * 55;
                }
                int totalPixels = area.Bytes(mask) >> 2;
                if (totalPixels <= 64) return true;
                sampleColors.Clear();
                int step = Math.Max(1, totalPixels / 256);
                int s2 = 0, fp2 = 0;
                int seen = 0, nextTarget = 0;
                for (int t = 0; t < 16; t++)
                {
                    if ((mask & (1 << t)) == 0) continue;
                    int tx = (t & 3) * OfficeWire.Tile;
                    int ty = (t >> 2) * OfficeWire.Tile;
                    int tw = Math.Min(OfficeWire.Tile, area.Width - tx);
                    int th = Math.Min(OfficeWire.Tile, area.Height - ty);
                    int tilePixels = tw * th;
                    while (nextTarget < seen + tilePixels)
                    {
                        int local = nextTarget - seen;
                        int ly = local / tw;
                        int lx = local - ly * tw;
                        int off = (area.Y + ty + ly) * stride + (area.X + tx + lx) * 4;
                        int c = framePixels[off] | (framePixels[off + 1] << 8) | (framePixels[off + 2] << 16);
                        sampleColors.Add(c);
                        if (lx + 1 < tw)
                        {
                            int n = off + 4;
                            if (framePixels[off] == framePixels[n] && framePixels[off + 1] == framePixels[n + 1] && framePixels[off + 2] == framePixels[n + 2])
                                fp2++;
                        }
                        s2++;
                        nextTarget += step;
                    }
                    seen += tilePixels;
                }
                return sampleColors.Count <= 40 || fp2 * 100 >= s2 * 55;
            }

            private static byte[]? TryEncodeRemoteFx(OfficeRemoteFx.Workspace ws, byte[] pixels, int stride, OfficeWire.Area area, int mask,
                                              int quantPreset, bool isPreview, bool rlgr3, bool isLossless)
            {
                try
                {
                    byte[] data = ws.Encode(pixels, stride, area, mask, quantPreset, isPreview, rlgr3, isLossless);
                    return data.Length <= OfficeWire.MaxBlock ? data : null;
                }
                catch (System.IO.InvalidDataException)
                {
                    return null;
                }
            }

            private void CommitClear()
            {
                clear.CommitStaged();
                pendingCacheReset = false;
            }

            /// <summary>
            /// 稀疏采样判断区域更接近“文字/表格/扁平 UI”还是“照片/渐变/视频”。
            /// 仅采样约 256 个像素，耗时极低，避免对纯照片区域做无谓的 ClearCodec 尝试。
            /// </summary>
            private bool LooksLikeTextOrUi(byte[] compact, int size)
            {
                int pixels = size >> 2;
                if (pixels <= 64) return true;
                sampleColors.Clear();
                int step = Math.Max(1, pixels / 256);
                int samples = 0, flatPairs = 0;
                for (int i = 0; i < pixels; i += step)
                {
                    int off = i << 2;
                    int c = compact[off] | (compact[off + 1] << 8) | (compact[off + 2] << 16);
                    sampleColors.Add(c);
                    if (i + 1 < pixels)
                    {
                        int next = off + 4;
                        if (compact[off] == compact[next] && compact[off + 1] == compact[next + 1] && compact[off + 2] == compact[next + 2])
                            flatPairs++;
                    }
                    samples++;
                }
                // 采样色数 <= 40 或相邻完全相同像素占比 >= 55%，典型为文档、表格、代码或 UI 控件。
                return sampleColors.Count <= 40 || flatPairs * 100 >= samples * 55;
            }
        }
    }
}
