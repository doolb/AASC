using System;
using System.IO;
using System.Text;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>固定长度请求和有上限的响应；不允许传入进程名、命令或文件路径。</summary>
    internal static class SecureCaptureWire
    {
        internal const string PipeName = "aasc-secure-capture-v1";
        private const int MaxFrame = 64 * 1024 * 1024;
        private const int MaxError = 4096;

        internal static void WriteRequest(Stream stream, string mode, int quality)
        {
            using (BinaryWriter writer = new BinaryWriter(stream, Encoding.UTF8, true))
            {
                byte kind = mode == "gdi" ? (byte)1 : mode == "dxgi" ? (byte)2 : mode == "auto" ? (byte)0 : throw new ArgumentException("无效截图方式");
                if (quality < 1 || quality > 100) throw new ArgumentOutOfRangeException(nameof(quality));
                writer.Write((byte)1); writer.Write(kind); writer.Write((byte)quality); writer.Flush();
            }
        }

        internal static (string mode, int quality) ReadRequest(Stream stream)
        {
            using (BinaryReader reader = new BinaryReader(stream, Encoding.UTF8, true))
            {
                int version = reader.ReadByte(), mode = reader.ReadByte(), quality = reader.ReadByte();
                if (version != 1 || mode > 2 || quality < 1 || quality > 100) throw new InvalidDataException("无效安全截图请求");
                return (mode == 1 ? "gdi" : mode == 2 ? "dxgi" : "auto", quality);
            }
        }

        internal static void WriteFrame(Stream stream, CapturedFrame frame)
        {
            if (frame.Data.Length == 0 || frame.Data.Length > MaxFrame || frame.Width <= 0 || frame.Height <= 0)
                throw new InvalidDataException("安全截图结果无效");
            using (BinaryWriter writer = new BinaryWriter(stream, Encoding.UTF8, true))
            {
                writer.Write((byte)0); writer.Write(frame.Width); writer.Write(frame.Height);
                writer.Write(frame.Capture == "gdi" ? (byte)1 : (byte)2); writer.Write(frame.Data.Length); writer.Write(frame.Data); writer.Flush();
            }
        }

        internal static void WriteError(Stream stream, string message)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(message);
            if (bytes.Length > MaxError) bytes = Encoding.UTF8.GetBytes("安全截图失败（错误信息过长）");
            using (BinaryWriter writer = new BinaryWriter(stream, Encoding.UTF8, true))
            { writer.Write((byte)1); writer.Write(bytes.Length); writer.Write(bytes); writer.Flush(); }
        }

        internal static CapturedFrame ReadFrame(Stream stream)
        {
            using (BinaryReader reader = new BinaryReader(stream, Encoding.UTF8, true))
            {
                byte status = reader.ReadByte();
                if (status == 1)
                {
                    int length = reader.ReadInt32();
                    if (length < 0 || length > MaxError) throw new InvalidDataException("安全截图错误信息过长");
                    byte[] error = reader.ReadBytes(length);
                    if (error.Length != length) throw new EndOfStreamException();
                    throw new InvalidOperationException(Encoding.UTF8.GetString(error));
                }
                if (status != 0) throw new InvalidDataException("安全截图响应状态无效");
                int width = reader.ReadInt32(), height = reader.ReadInt32(), mode = reader.ReadByte(), size = reader.ReadInt32();
                if (width <= 0 || height <= 0 || (long)width * height > 100_000_000 || (mode != 1 && mode != 2) || size <= 0 || size > MaxFrame)
                    throw new InvalidDataException("安全截图响应无效");
                byte[] data = reader.ReadBytes(size);
                if (data.Length != size) throw new EndOfStreamException();
                return new CapturedFrame(data, width, height, mode == 1 ? "gdi" : "dxgi");
            }
        }
    }
}
