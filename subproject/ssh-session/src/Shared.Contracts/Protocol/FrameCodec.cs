using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;

namespace SshSession.Shared.Protocol
{
    /// <summary>
    /// 控制协议长度前缀帧编解码器。
    /// 帧结构：[4 字节大端序 / 网络字节序长度前缀] + [UTF-8 JSON 正文]。
    /// 在分配正文缓冲前先验证长度合法性，防止超大帧内存耗尽攻击。
    /// </summary>
    public static class FrameCodec
    {
        private static readonly UTF8Encoding StrictUtf8 = new UTF8Encoding(false, true);

        /// <summary>将消息信封编码为带 4 字节网络字节序长度前缀的字节数组。</summary>
        public static byte[] EncodeFrame(ControlEnvelope envelope, int maxFrameBytes)
        {
            int limit = maxFrameBytes > 0 ? maxFrameBytes : ProtocolConstants.DefaultMaxFrameBytes;
            string json = StrictJsonCodec.SerializeEnvelope(envelope);
            byte[] body = StrictUtf8.GetBytes(json);

            if (body.Length <= 0 || body.Length > limit)
            {
                throw new ProtocolException(
                    ErrorCodes.FrameTooLarge,
                    "待发送帧大小超出上限: " + body.Length + " > " + limit,
                    false);
            }

            byte[] frame = new byte[ProtocolConstants.FrameHeaderBytes + body.Length];
            WriteBigEndianInt32(frame, 0, body.Length);
            Buffer.BlockCopy(body, 0, frame, ProtocolConstants.FrameHeaderBytes, body.Length);
            return frame;
        }

        /// <summary>向流写入单个完整帧并立即刷出。</summary>
        public static void WriteFrame(Stream stream, ControlEnvelope envelope, int maxFrameBytes)
        {
            if (stream == null)
            {
                throw new ArgumentNullException("stream");
            }

            byte[] frame = EncodeFrame(envelope, maxFrameBytes);
            stream.Write(frame, 0, frame.Length);
            stream.Flush();
        }

        /// <summary>
        /// 从流读取并校验单个控制帧。
        /// 仅在帧边界干净到达 EOF 时返回 null；半包截断或非法长度将抛出 ProtocolException。
        /// </summary>
        public static ControlEnvelope ReadFrame(
            Stream stream,
            int maxFrameBytes,
            bool validateTimestampWindow,
            int maxSkewSeconds,
            CancellationToken cancellationToken)
        {
            return ReadFrame(stream, maxFrameBytes, validateTimestampWindow, maxSkewSeconds, DateTime.UtcNow, cancellationToken);
        }

        /// <summary>带可注入当前 UTC 时间的帧读取重载（便于防重放时间窗单元测试）。</summary>
        public static ControlEnvelope ReadFrame(
            Stream stream,
            int maxFrameBytes,
            bool validateTimestampWindow,
            int maxSkewSeconds,
            DateTime utcNow,
            CancellationToken cancellationToken)
        {
            if (stream == null)
            {
                throw new ArgumentNullException("stream");
            }

            int limit = maxFrameBytes > 0 ? maxFrameBytes : ProtocolConstants.DefaultMaxFrameBytes;
            byte[] header = new byte[ProtocolConstants.FrameHeaderBytes];
            int headerRead = ReadExactOrEof(stream, header, 0, header.Length, true, cancellationToken);
            if (headerRead == 0)
            {
                return null;
            }

            if (headerRead < header.Length)
            {
                throw new ProtocolException(ErrorCodes.InvalidFrame, "帧长度头被截断", false);
            }

            int bodyLength = ReadBigEndianInt32(header, 0);
            if (bodyLength <= 0 || bodyLength > limit)
            {
                throw new ProtocolException(
                    ErrorCodes.FrameTooLarge,
                    "帧长度非法或超出上限: " + bodyLength + "（上限 " + limit + "）",
                    false);
            }

            byte[] body = new byte[bodyLength];
            int bodyRead = ReadExactOrEof(stream, body, 0, bodyLength, false, cancellationToken);
            if (bodyRead < bodyLength)
            {
                throw new ProtocolException(ErrorCodes.InvalidFrame, "帧正文被截断", false);
            }

            string json;
            try
            {
                json = StrictUtf8.GetString(body, 0, body.Length);
            }
            catch (DecoderFallbackException ex)
            {
                throw new ProtocolException(ErrorCodes.InvalidFrame, "帧正文不是合法 UTF-8 编码", false, ex);
            }

            return StrictJsonCodec.DeserializeAndValidateEnvelope(
                json,
                limit * 2,
                ProtocolConstants.DefaultMaxJsonDepth,
                validateTimestampWindow,
                utcNow,
                maxSkewSeconds);
        }

        /// <summary>
        /// 将 UTF-8 字符串按最大字节数切分为若干安全分块，确保不截断多字节 UTF-8 字符（例如中文）或 UTF-16 代理对。
        /// </summary>
        public static List<string> SplitUtf8SafeChunks(string text, int maxChunkBytes)
        {
            List<string> chunks = new List<string>();
            if (string.IsNullOrEmpty(text))
            {
                return chunks;
            }

            int limit = maxChunkBytes >= 4 ? maxChunkBytes : 4;
            int index = 0;
            while (index < text.Length)
            {
                int start = index;
                int bytesUsed = 0;
                while (index < text.Length)
                {
                    int charStep = 1;
                    if (char.IsHighSurrogate(text[index]) && index + 1 < text.Length && char.IsLowSurrogate(text[index + 1]))
                    {
                        charStep = 2;
                    }

                    int charBytes = Encoding.UTF8.GetByteCount(text.ToCharArray(index, charStep));
                    if (bytesUsed > 0 && bytesUsed + charBytes > limit)
                    {
                        break;
                    }

                    bytesUsed += charBytes;
                    index += charStep;
                }

                chunks.Add(text.Substring(start, index - start));
            }

            return chunks;
        }

        /// <summary>写入 4 字节大端序（网络字节序）整数。</summary>
        public static void WriteBigEndianInt32(byte[] buffer, int offset, int value)
        {
            buffer[offset] = (byte)((value >> 24) & 0xFF);
            buffer[offset + 1] = (byte)((value >> 16) & 0xFF);
            buffer[offset + 2] = (byte)((value >> 8) & 0xFF);
            buffer[offset + 3] = (byte)(value & 0xFF);
        }

        /// <summary>读取 4 字节大端序（网络字节序）整数。</summary>
        public static int ReadBigEndianInt32(byte[] buffer, int offset)
        {
            return (buffer[offset] << 24) |
                   (buffer[offset + 1] << 16) |
                   (buffer[offset + 2] << 8) |
                   buffer[offset + 3];
        }

        private static int ReadExactOrEof(
            Stream stream,
            byte[] buffer,
            int offset,
            int count,
            bool allowCleanEofAtZero,
            CancellationToken cancellationToken)
        {
            int totalRead = 0;
            while (totalRead < count)
            {
                cancellationToken.ThrowIfCancellationRequested();
                int read = stream.Read(buffer, offset + totalRead, count - totalRead);
                if (read == 0)
                {
                    if (totalRead == 0 && allowCleanEofAtZero)
                    {
                        return 0;
                    }
                    return totalRead;
                }
                totalRead += read;
            }
            return totalRead;
        }
    }
}
