using System;
using System.IO;
using Org.BouncyCastle.Utilities.Zlib;

namespace VirtualDesktopClient.VncLite
{
    // 兼容 .NET Framework 4.7.1 的连续 RFB zlib 解压与剪贴板压缩（支持 Z_SYNC_FLUSH 跨矩形保留字典）。
    internal sealed class LiteZlibInflater : IDisposable
    {
        private readonly ZStream zs = new ZStream();
        private bool initialized;
        private byte[] inBuf = new byte[16384];

        private void EnsureInit()
        {
            if (initialized) return;
            if (zs.inflateInit() != JZlib.Z_OK) throw new InvalidDataException("zlib 初始化失败");
            initialized = true;
        }

        internal void Reset()
        {
            if (!initialized) return;
            zs.inflateEnd();
            initialized = false;
        }

        // 将本矩形压缩负载完整解压到临时缓冲（保持连续字典状态），返回可读流。
        internal MemoryStream Feed(Stream input, int length)
        {
            if (length < 1 || length > 16777216) throw new InvalidDataException("压缩块长度无效");
            EnsureInit();
            if (inBuf.Length < length) inBuf = new byte[Math.Max(length, inBuf.Length * 2)];
            LiteWire.ReadFully(input, inBuf, 0, length);

            zs.next_in = inBuf;
            zs.next_in_index = 0;
            zs.avail_in = length;

            var output = new MemoryStream(Math.Min(length * 4, 262144));
            byte[] chunk = new byte[16384];
            while (zs.avail_in > 0)
            {
                zs.next_out = chunk;
                zs.next_out_index = 0;
                zs.avail_out = chunk.Length;
                int ret = zs.inflate(JZlib.Z_SYNC_FLUSH);
                int produced = chunk.Length - zs.avail_out;
                if (produced > 0) output.Write(chunk, 0, produced);
                if (ret == JZlib.Z_STREAM_END) break;
                if (ret != JZlib.Z_OK && ret != JZlib.Z_BUF_ERROR)
                    throw new InvalidDataException("RFB zlib 数据损坏");
                if (produced == 0 && zs.avail_in > 0)
                {
                    if (ret == JZlib.Z_BUF_ERROR) break;
                    throw new InvalidDataException("RFB zlib 无法继续解压");
                }
            }
            output.Position = 0;
            return output;
        }

        internal static byte[] Compress(byte[] plain)
        {
            using var ms = new MemoryStream();
            using (var z = new ZOutputStream(ms, JZlib.Z_BEST_SPEED))
            {
                z.Write(plain, 0, plain.Length);
                z.Flush();
            }
            return ms.ToArray();
        }

        internal static byte[] DecompressClipboard(byte[] body, int offset, int length, int maxOutput)
        {
            bool flushed = length >= 4 &&
                body[offset + length - 4] == 0 && body[offset + length - 3] == 0 &&
                body[offset + length - 2] == 255 && body[offset + length - 1] == 255;
            var z = new ZStream();
            if (z.inflateInit() != JZlib.Z_OK) throw new InvalidDataException("剪贴板 zlib 初始化失败");
            try
            {
                z.next_in = body;
                z.next_in_index = offset;
                z.avail_in = length;
                var ms = new MemoryStream();
                byte[] chunk = new byte[8192];
                bool ended = false;
                while (true)
                {
                    z.next_out = chunk;
                    z.next_out_index = 0;
                    z.avail_out = chunk.Length;
                    int ret = z.inflate(JZlib.Z_SYNC_FLUSH);
                    int produced = chunk.Length - z.avail_out;
                    if (produced > 0)
                    {
                        if (ms.Length + produced > maxOutput + 8) throw new InvalidDataException("剪贴板解压超限");
                        ms.Write(chunk, 0, produced);
                    }
                    if (ret == JZlib.Z_STREAM_END) { ended = true; break; }
                    if (ret == JZlib.Z_BUF_ERROR && z.avail_in == 0) break;
                    if (ret != JZlib.Z_OK) throw new InvalidDataException("远端剪贴板压缩数据损坏");
                    if (z.avail_in == 0 && produced == 0) break;
                }
                if (!ended && !flushed) throw new EndOfStreamException("远端剪贴板压缩流未完整结束");
                return ms.ToArray();
            }
            finally { z.inflateEnd(); }
        }

        public void Dispose() => Reset();
    }
}
