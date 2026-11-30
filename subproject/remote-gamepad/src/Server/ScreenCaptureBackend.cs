using System.Buffers.Binary;
using System.Diagnostics;
using System.Text.Json;

namespace RemoteGamepad;

public sealed record ScreenOptions(string Capture = "bitblt", string Encoder = "cpu");

// 原有 BitBlt/CPU 不依赖新组件；其他路径由 Windows 独立进程隔离图形和 CUDA 资源。
internal static class ScreenCaptureBackend
{
    internal sealed record Capabilities(string[] Captures, string[] Encoders);
    internal sealed record Frame(byte[] Data, int Width, int Height);
    private static string WorkerPath => Path.Combine(AppContext.BaseDirectory, "screen-worker", "RemoteGamepad.ScreenWorker.exe");
    public static async Task<Capabilities> ProbeAsync(CancellationToken stop)
    {
        if (!OperatingSystem.IsWindows() || !File.Exists(WorkerPath)) return new(new[] { "bitblt" }, new[] { "cpu" });
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            using var process = Start("probe");
            try
            {
                var output = process.StandardOutput.ReadToEndAsync(); var errors = process.StandardError.ReadToEndAsync();
                await process.WaitForExitAsync(timeout.Token);
                var json = await output; await errors;
                if (process.ExitCode != 0 || json.Length > 4096) throw new InvalidOperationException("采集组件检测失败");
                using var document = JsonDocument.Parse(json);
                string[] captures = document.RootElement.GetProperty("captures").EnumerateArray().Select(x => x.GetString()).Where(x => x is "bitblt" or "dxgi" or "wgc").Cast<string>().Distinct().ToArray();
                string[] encoders = document.RootElement.GetProperty("encoders").EnumerateArray().Select(x => x.GetString()).Where(x => x is "cpu" or "gpu").Cast<string>().Distinct().ToArray();
                return new(captures.Contains("bitblt") ? captures : captures.Append("bitblt").ToArray(), encoders.Contains("cpu") ? encoders : encoders.Append("cpu").ToArray());
            }
            finally { if (!process.HasExited) process.Kill(true); }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { throw; }
        catch (Exception ex) when (ex is IOException or InvalidOperationException or JsonException or System.ComponentModel.Win32Exception or OperationCanceledException)
        { Console.WriteLine($"采集组件检测失败，仅提供 BitBlt/CPU：{ex.Message}"); return new(new[] { "bitblt" }, new[] { "cpu" }); }
    }
    public static async Task<Frame> CaptureAsync(string capture, string encoder, int quality, CancellationToken stop)
    {
        if (capture == "bitblt" && encoder == "cpu")
        {
            var frame = GdiCapture.Capture(quality);
            return new(frame.Data, frame.Width, frame.Height);
        }
        if (!File.Exists(WorkerPath)) throw new InvalidOperationException("采集组件未安装，无法使用该方式");
        using var process = Start(capture, encoder, quality.ToString(System.Globalization.CultureInfo.InvariantCulture));
        try
        {
            var errors = process.StandardError.ReadToEndAsync();
            var output = process.StandardOutput.BaseStream;
            var header = new byte[12];
            try { await output.ReadFrameExactlyAsync(header, stop); }
            catch (EndOfStreamException) { await process.WaitForExitAsync(stop); throw new InvalidOperationException($"采集组件失败：{await errors}"); }
            int width = BinaryPrimitives.ReadInt32LittleEndian(header), height = BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(4));
            int length = BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(8));
            if (width <= 0 || height <= 0 || (long)width * height > 100_000_000 || length is < 4 or > 32 * 1024 * 1024)
                throw new InvalidDataException("采集组件响应无效");
            var jpeg = new byte[length]; await output.ReadFrameExactlyAsync(jpeg, stop);
            await process.WaitForExitAsync(stop);
            if (process.ExitCode != 0) throw new InvalidOperationException($"采集组件失败：{await errors}");
            if (jpeg[0] != 0xff || jpeg[1] != 0xd8 || jpeg[^2] != 0xff || jpeg[^1] != 0xd9) throw new InvalidDataException("采集组件未返回完整 JPEG");
            return new(jpeg, width, height);
        }
        finally { if (!process.HasExited) process.Kill(true); }
    }
    private static Process Start(params string[] args)
    {
        var info = new ProcessStartInfo(WorkerPath) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
        foreach (string arg in args) info.ArgumentList.Add(arg);
        return Process.Start(info) ?? throw new InvalidOperationException("采集组件无法启动");
    }
}
