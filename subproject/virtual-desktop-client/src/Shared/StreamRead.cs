using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace VirtualDesktopClient.Shared;

/// <summary>.NET 6 的精确读取：网络和管道可能短读，只有收齐数据才交给包解析。</summary>
public static class StreamRead
{
    public static void Exactly(Stream stream, byte[] buffer)
    {
        int offset = 0;
        while (offset < buffer.Length)
        {
            int count = stream.Read(buffer, offset, buffer.Length - offset);
            if (count == 0) throw new EndOfStreamException("数据包未接收完整");
            offset += count;
        }
    }

    public static async Task ExactlyAsync(Stream stream, byte[] buffer, CancellationToken cancel)
    {
        int offset = 0;
        while (offset < buffer.Length)
        {
            int count = await stream.ReadAsync(buffer.AsMemory(offset), cancel).ConfigureAwait(false);
            if (count == 0) throw new EndOfStreamException("数据包未接收完整");
            offset += count;
        }
    }
}
