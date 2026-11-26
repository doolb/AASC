using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;

namespace VirtualDesktopClient.Shared;

// 使用单调时钟统计提交显示的帧，ICMP 延迟与视频端到端延迟是不同指标。
internal sealed class PerformanceMonitor : IDisposable
{
    private readonly CancellationTokenSource stop = new();
    private readonly Action<double, long?, double?, double> report;
    private readonly IPAddress address;
    private long frames;
    private long payloadBytes;
    private readonly object decodeGate = new();
    private long decodeTotalUs;
    private long decodeSamples;
    private long latency = -1;

    public PerformanceMonitor(IPAddress address, Action<double, long?, double?, double> report)
    {
        this.address = address; this.report = report;
        _ = ProbeAsync(); _ = ReportAsync();
    }

    public void FramePresented(long? decodeUs = null)
    {
        Interlocked.Increment(ref frames);
        if (decodeUs is >= 0 and < 10_000_000)
        { lock (decodeGate) { decodeTotalUs += decodeUs.Value; decodeSamples++; } }
    }
    public void AddPayload(long bytes) { if (bytes > 0) Interlocked.Add(ref payloadBytes, bytes); }

    private async Task ProbeAsync()
    {
        try
        {
            using var ping = new Ping();
            while (!stop.IsCancellationRequested)
            {
                long measured = -1;
                try
                {
                    var reply = await ping.SendPingAsync(address, 1000).WaitAsync(stop.Token);
                    if (reply.Status == IPStatus.Success) measured = reply.RoundtripTime;
                }
                catch (OperationCanceledException) { break; }
                catch (Exception ex) when (ex is PingException or PlatformNotSupportedException or System.Net.Sockets.SocketException or UnauthorizedAccessException) { }
                Interlocked.Exchange(ref latency, measured);
                await Task.Delay(TimeSpan.FromSeconds(2), stop.Token);
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
    }

    private async Task ReportAsync()
    {
        var watch = Stopwatch.StartNew(); var last = 0L; var elapsed = TimeSpan.Zero;
        try
        {
            while (!stop.IsCancellationRequested)
            {
                await Task.Delay(1000, stop.Token);
                var now = watch.Elapsed; var current = Interlocked.Read(ref frames);
                var seconds = (now - elapsed).TotalSeconds;
                var fps = (current - last) / seconds;
                last = current; elapsed = now;
                var value = Interlocked.Read(ref latency);
                long total, samples;
                lock (decodeGate) { total = decodeTotalUs; samples = decodeSamples; decodeTotalUs = 0; decodeSamples = 0; }
                var mbps = Interlocked.Exchange(ref payloadBytes, 0) * 8d / seconds / 1_000_000;
                if (!stop.IsCancellationRequested) report(fps, value >= 0 ? value : null, samples > 0 ? total / (double)samples / 1000 : null, mbps);
            }
        }
        catch (OperationCanceledException) { }
    }

    public void Dispose() => stop.Cancel();
}
