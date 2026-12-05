using System.Diagnostics;
using System.Text.Json;

namespace VirtualDesktopClient.Enhancement;

/// <summary>每次启动都创建一个桥接进程；失败仅结束自有进程，原播放器无需切换解码路径。</summary>
public sealed class BridgeSession : IAsyncDisposable
{
    private readonly Process process;
    private readonly long generation;
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource active = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Task read;
    private readonly Task errors;
    private bool stopping;
    public event Action<BridgeEvent>? Changed;
    public BridgeEvent? State { get; private set; }
    public int ProcessId => process.Id;

    private BridgeSession(string executable, EnhancementOptions options, long generation)
    {
        this.generation = generation;
        var start = new ProcessStartInfo(executable) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = Path.GetDirectoryName(options.DllPath)! };
        foreach (string value in new[] { "--lossless-bridge", options.DllPath, generation.ToString(), Environment.ProcessId.ToString() }) start.ArgumentList.Add(value);
        process = Process.Start(start) ?? throw new IOException("无法启动增强桥接");
        read = ReadAsync();
        errors = process.StandardError.ReadToEndAsync();
    }

    public static async Task<BridgeSession> StartAsync(string executable, nint target, EnhancementOptions options, long generation, Action<BridgeEvent>? changed = null, CancellationToken cancellation = default)
    {
        options.Validate();
        var session = new BridgeSession(executable, options, generation);
        session.Changed += changed;
        try
        {
            await session.ready.Task.WaitAsync(TimeSpan.FromSeconds(12), cancellation);
            await session.SendAsync(new("start", generation, ((long)target).ToString(), options));
            await session.active.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellation);
            return session;
        }
        catch { await session.DisposeAsync(); throw; }
    }

    private async Task SendAsync(BridgeCommand command)
    {
        await process.StandardInput.WriteLineAsync(JsonSerializer.Serialize(command, BridgeHost.Json));
        await process.StandardInput.FlushAsync();
    }
    private async Task ReadAsync()
    {
        try
        {
            while (await process.StandardOutput.ReadLineAsync() is { } line)
            {
                BridgeEvent? value;
                try { value = JsonSerializer.Deserialize<BridgeEvent>(line, BridgeHost.Json); }
                catch (JsonException) { continue; }
                if (value == null || value.Generation != generation) continue;
                if(value.Type is "state" or "error" or "stopped")State = value;
                if (value.Type == "ready") ready.TrySetResult();
                if (value.Type == "state" && value.State == "active") active.TrySetResult();
                if (value.State == "failed")
                {
                    var error = new InvalidOperationException(value.Error ?? "原生增强失败");
                    ready.TrySetException(error); active.TrySetException(error);
                }
                Changed?.Invoke(value);
            }
            await process.WaitForExitAsync();
            if (!stopping)
            {
                var error = new IOException($"增强桥接已退出（{process.ExitCode}）");
                ready.TrySetException(error); active.TrySetException(error);
                Changed?.Invoke(new("error", generation, "failed", error.Message));
            }
        }
        catch (Exception error) { ready.TrySetException(error); active.TrySetException(error); }
    }

    public async ValueTask DisposeAsync()
    {
        if (stopping) return;
        stopping = true;
        try
        {
            if (!process.HasExited)
            {
                await SendAsync(new("stop", generation));
                process.StandardInput.Close();
                await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3));
            }
        }
        catch (Exception) { if (!process.HasExited) process.Kill(entireProcessTree: true); }
        finally
        {
            await process.WaitForExitAsync();
            await read; await errors;
            process.Dispose();
        }
    }
}
