using System.Diagnostics;

namespace VirtualDesktop.Server.Platform;

/// <summary>只由平台代码选择受信任的程序和参数。采集器不继承远程控制台，不输出可能含桌面信息的错误正文。</summary>
internal static class LocalProcess
{
    // 保留工具读写失败的 IOException 语义，便于本机诊断单独识别超时。
    internal sealed class ToolTimeoutException() : IOException("tool_timeout") { }

    internal static Process Start(string file, IEnumerable<string> arguments, bool input = false)
    {
        if (!Path.IsPathFullyQualified(file) || !File.Exists(file)) throw new IOException("tool_missing");
        ProcessStartInfo start = new(file)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
            RedirectStandardInput = input, RedirectStandardError = true
        };
        foreach (string argument in arguments) start.ArgumentList.Add(argument);
        start.Environment.Remove("FFREPORT");
        if (file == "/usr/bin/xrandr") start.Environment["LC_ALL"] = "C";
        Process child = Process.Start(start) ?? throw new IOException("tool_start_failed");
        _ = DrainAsync(child.StandardError.BaseStream);
        return child;
    }

    private static async Task DrainAsync(Stream stream)
    {
        try { await stream.CopyToAsync(Stream.Null); }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
    }

    internal static void Kill(Process child)
    {
        try { if (!child.HasExited) child.Kill(entireProcessTree: true); }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception or NotSupportedException)
        {
            try { if (!child.HasExited) child.Kill(); } catch (Exception) { }
        }
    }

    internal static async Task<byte[]> ReadAsync(string file, string[] args, int maxBytes, CancellationToken cancel,
        int seconds = 5, ReadOnlyMemory<byte>? input = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxBytes);
        cancel.ThrowIfCancellationRequested();
        using CancellationTokenSource limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(TimeSpan.FromSeconds(seconds));
        using Process child = Start(file, args, input.HasValue);
        using CancellationTokenRegistration terminate = limit.Token.Register(() => Kill(child));
        // 部分工具在读完标准输入之前就会写出结果。两个管道都填满时串行处理会一直等到超时。
        Task writer = input is { } body ? WriteInputAsync(child, body, limit.Token) : Task.CompletedTask;
        try
        {
            using MemoryStream result = new();
            byte[] buffer = new byte[Math.Min(maxBytes, 65536)];
            while (true)
            {
                int length = await child.StandardOutput.BaseStream.ReadAsync(buffer, limit.Token);
                if (length == 0) break;
                if (result.Length + length > maxBytes) throw new InvalidDataException("tool_output_limit");
                result.Write(buffer, 0, length);
            }
            await writer;
            await child.WaitForExitAsync(limit.Token);
            if (child.ExitCode != 0) throw new IOException("tool_failed");
            return result.ToArray();
        }
        catch (Exception error) when (limit.IsCancellationRequested && !cancel.IsCancellationRequested &&
            error is OperationCanceledException or IOException)
        {
            // 终止进程时，平台可能先报告管道已关闭或进程异常退出，再收到等候取消的通知。
            throw new ToolTimeoutException();
        }
        finally
        {
            Kill(child);
            // 输出越界或等待取消时，先关闭子进程再回收未写完的输入，不掩盖原来的读取异常。
            try { await writer; } catch (Exception) { }
        }
    }

    private static async Task WriteInputAsync(Process child, ReadOnlyMemory<byte> body, CancellationToken cancel)
    {
        try { await child.StandardInput.BaseStream.WriteAsync(body, cancel); }
        finally { child.StandardInput.Close(); }
    }
}
