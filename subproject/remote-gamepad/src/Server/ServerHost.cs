using System.Net;
using Nefarius.ViGEm.Client;

namespace RemoteGamepad;

// 命令行和窗口共用同一生命周期，任一监听器意外退出时统一关闭其余监听器。
public static class ServerHost
{
    public static async Task RunAsync(IPAddress address, int port, CancellationToken cancellation, Action? started = null, ScreenOptions? screenOptions = null)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("需要 Windows 和 ViGEmBus。");
        if (port is < 1 or > 65535) throw new ArgumentOutOfRangeException(nameof(port));
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        using var vigem = new ViGEmClient();
        var listeners = new List<Task>();
        try
        {
            if (port < 65535) listeners.Add(AudioServer.RunAsync(address, port + 1, stop.Token));
            else Console.WriteLine("端口过大，音频不可用。");
            if (port < 65534) listeners.Add(AggregateServer.RunAsync(address, port + 2, port, stop.Token));
            else Console.WriteLine("端口过大，聚合端口不可用。");
            if (port <= 65532) listeners.Add(ScreenServer.RunAsync(address, port + 3, stop.Token, screenOptions));
            else Console.WriteLine("端口过大，画面端口不可用。");
            listeners.Add(ControlServer.RunAsync(address, port, vigem, stop.Token));
            if (!listeners.Any(task => task.IsCompleted)) started?.Invoke();
            var first = await Task.WhenAny(listeners);
            await first;
            if (!stop.IsCancellationRequested) throw new IOException("服务监听意外结束，请检查端口和日志。");
        }
        finally
        {
            stop.Cancel();
            try { await Task.WhenAll(listeners); }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        }
    }
}
