using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;

namespace VirtualDesktopClient.Shared;

// 使用单调时钟统计提交显示的帧，ICMP 延迟与视频端到端延迟是不同指标。
internal sealed class PerformanceMonitor : IDisposable
{
    private readonly CancellationTokenSource stop = new();
    private readonly Action<double, long?, double?, double> report;
    private readonly IPAddress? address;
    private readonly Func<long?>? rttProvider;
    private long frames;
    private long payloadBytes;
    private readonly object decodeGate = new();
    private long decodeTotalUs;
    private long decodeSamples;
    private double encodeTotalMs;
    private long encodeSamples;
    private double? lastEncodeMs;
    private long latency = -1;

    /// <summary>最近一个统计窗口的宿主单帧编码耗时均值（ms），原协议未上报时为空。</summary>
    public double? LastEncodeMs => lastEncodeMs;

    public PerformanceMonitor(IPAddress? address, Action<double, long?, double?, double> report, Func<long?>? rttProvider = null)
    {
        this.address = address; this.report = report; this.rttProvider = rttProvider;
        // 反向路由没有宿主 IP，回环 RTT 不能代表真实网络时延；若无外部隧道测速再退回 ICMP。
        if(address!=null)_ = ProbeAsync();
        _ = ReportAsync();
    }

    public void FramePresented(long? decodeUs = null)
    {
        Interlocked.Increment(ref frames);
        if (decodeUs is >= 0 and < 10_000_000)
        { lock (decodeGate) { decodeTotalUs += decodeUs.Value; decodeSamples++; } }
    }
    public void AddEncodeTime(double encodeMs)
    {
        if (double.IsFinite(encodeMs) && encodeMs is > 0 and < 500)
        { lock (decodeGate) { encodeTotalMs += encodeMs; encodeSamples++; } }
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
                    var reply = await ping.SendPingAsync(address!, 1000).WaitAsync(stop.Token);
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
                var externalRtt = rttProvider?.Invoke();
                var value = externalRtt ?? (Interlocked.Read(ref latency) is >= 0 and var icmp ? icmp : (long?)null);
                long total, samples, encSamples;
                double encTotal;
                lock (decodeGate)
                {
                    total = decodeTotalUs; samples = decodeSamples; decodeTotalUs = 0; decodeSamples = 0;
                    encTotal = encodeTotalMs; encSamples = encodeSamples; encodeTotalMs = 0; encodeSamples = 0;
                }
                lastEncodeMs = encSamples > 0 ? encTotal / encSamples : null;
                var mbps = Interlocked.Exchange(ref payloadBytes, 0) * 8d / seconds / 1_000_000;
                if (!stop.IsCancellationRequested) report(fps, value, samples > 0 ? total / (double)samples / 1000 : null, mbps);
            }
        }
        catch (OperationCanceledException) { }
    }

    public void Dispose() => stop.Cancel();
}
