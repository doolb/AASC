using System.Net;
using VirtualDesktop.Interfaces;

namespace Aasc.VirtualDesktop.Host;

/// <summary>Linux 入口和 Windows 壳只管理配置和生命周期。两端按同一顺序创建单次会话并回收资源。</summary>
public sealed class UnifiedDesktopService(HostIdentity identity, PlatformOptions options, Action<string> report,
    bool preflight = false, Func<bool>? canSwitchX11Display = null, Func<bool>? cycleX11Display = null,
    Func<IDisposable?>? onSessionActive = null)
{
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private OriginalControlSessionHandler? activeSession;
    public Task Ready => ready.Task;

    /// <summary>外部切换 X11 DISPLAY 后通知当前活动原协议会话无断线热重启视频与输入。</summary>
    public void NotifyDisplaySwitched() => Volatile.Read(ref activeSession)?.RequestDisplayReload();

    public static HostIdentity CreateIdentity(IEnumerable<string> accounts, bool encrypted = true)
    {
        string[] names = accounts.Select(value => value.Trim()).Where(value => value.Length != 0)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (names.Length is 0 or > 64 || names.Any(name => name.Length > 128 || name.Any(char.IsControl)))
            throw new ArgumentException("需要有效的本机授权账号");
        return new()
        {
            Description = OperatingSystem.IsWindows() ? "Windows" : "Linux X11",
            Accounts = names.Select(name => new PlatformAccessToken(Platform.OculusQuest, name)).ToList(),
            EncryptLocalTraffic = encrypted
        };
    }

    public async Task RunAsync(CancellationToken cancel)
    {
        try
        {
            options.Validate();
            if (identity.Accounts.Count == 0) throw new ArgumentException("需要至少一个授权账号");
            while (!cancel.IsCancellationRequested)
            {
                try { await ServeOneAsync(cancel).ConfigureAwait(false); }
                catch (Exception) when (cancel.IsCancellationRequested) { break; }
                catch (Exception error) when (ready.Task.IsCompletedSuccessfully)
                {
                    // 同一局域网可能出现断网、睡眠或客户端被结束。丢弃旧凭据并重新发现，不沿用故障通道。
                    Exception cause = error.GetBaseException();
                    report($"session ended {cause.GetType().Name} {cause.Message}");
                    await Task.Delay(300, cancel).ConfigureAwait(false);
                }
            }
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        catch (Exception error)
        {
            ready.TrySetException(error);
            throw;
        }
        finally { ready.TrySetCanceled(cancel); }
    }

    private async Task ServeOneAsync(CancellationToken cancel)
    {
        bool windows = OperatingSystem.IsWindows();
        await using PlatformDesktopCaptureBackend video = windows ? new WindowsDesktopCaptureBackend(options, report)
            : new LinuxX11DesktopCaptureBackend(options, report);
        await using PlatformAudioCaptureBackend audio = windows ? new WindowsAudioCaptureBackend(report)
            : new LinuxAudioCaptureBackend(report);
        await using PlatformInputInjectionBackend input = windows ? new WindowsInputInjectionBackend(options, report)
            : new LinuxInputInjectionBackend(options, report);
        UnifiedHostOptions endpoints = preflight
            ? new() { Identity = identity, DiscoveryPort = 39850, ControlPort = 39810, InputPort = 39820, VideoPort = 39830, AudioPort = 39840 }
            : new() { Identity = identity };
        await using UnifiedProtocolHost host = new(endpoints, inputBackend: input);
        OriginalControlSessionHandler handler = new(host, video, audio, input, report,
            options.Monitor, options.Fps, options.Kbps, options.Clipboard, options.Measure,
            canSwitchX11Display, cycleX11Display);
        TaskCompletionSource<IPAddress> knocked = new(TaskCreationOptions.RunContinuationsAsynchronously);
        host.DiscoveryClientKnockReceived += (_, args) => knocked.TrySetResult(args.PeerAddress);
        await host.StartAsync(cancel).ConfigureAwait(false);
        ready.TrySetResult();
        report($"discovery ready udp={endpoints.DiscoveryPort} encrypted={identity.EncryptLocalTraffic} displays={video.EnumerateDisplays().Count}");
        await host.DiscoveryCompletion.WaitAsync(cancel).ConfigureAwait(false);
        if (!knocked.Task.IsCompletedSuccessfully) throw new IOException("discovery_interrupted");
        IPAddress peer = await knocked.Task.ConfigureAwait(false);
        report($"knock peer={peer}");
        using IDisposable? activeLease = onSessionActive?.Invoke();
        Volatile.Write(ref activeSession, handler);
        try { await handler.RunAsync(peer, cancel).ConfigureAwait(false); }
        finally { Interlocked.CompareExchange(ref activeSession, null, handler); }
    }
}
