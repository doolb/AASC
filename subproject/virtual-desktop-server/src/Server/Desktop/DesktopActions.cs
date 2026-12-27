using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;

namespace VirtualDesktop.Server.Desktop;

internal sealed partial class DesktopHost
{
    private readonly object actionGate = new();
    private readonly ISessionSecurityPlatform platform = security ??
        (OperatingSystem.IsLinux() ? new LinuxDesktopActions() : new WindowsSessionSecurity());
    private readonly ShortcutCatalog catalog = new(dir.FullPath, shortcut);
    private readonly SemaphoreSlim directoryGate = new(1, 1);
    private SessionSecurity? workstation;
    private SleepCoordinator? power;
    private volatile bool stopped;
    private int connections;
    internal bool Stopped => stopped;
    internal int Sessions => Math.Max(Count, sessions?.Invoke() ?? 0);

    // 不自动探测或启动电源、音频、桌面服务。只在权限明确、实际有桌面连接时检查。
    internal bool CanSuspend()
    {
        try
        {
            return !stopped && (suspend != null || OperatingSystem.IsWindows() && Environment.UserInteractive ||
                OperatingSystem.IsLinux() && LinuxDesktopActions.CanSleep && platform.Locked() != null);
        }
        catch (Exception) { return false; }
    }

    internal void Connected(bool allowed)
    {
        lock (actionGate)
        {
            if (stopped) throw new OperationCanceledException();
            if (allowed && power == null)
            {
                bool enabled = Read().AutoSleep;
                power = new(SuspendWhenIdleAsync);
                power.Configure(enabled);
                for (int i = 0; i < connections; i++) power.Connect();
            }
            connections++;
            power?.Connect();
        }
    }

    internal void Disconnected()
    {
        lock (actionGate)
        {
            connections--;
            power?.Disconnect();
        }
    }

    private void ConfigureSleep(bool enabled)
    {
        lock (actionGate) power?.Configure(enabled);
    }

    private async Task SuspendWhenIdleAsync()
    {
        try
        {
            if (!stopped && Sessions == 0 && Read().AutoSleep && CanSuspend() && Sessions == 0)
                await SuspendAsync();
        }
        catch (Exception) { Console.Error.WriteLine("自动睡眠未执行或未确认。"); }
    }

    internal Task SuspendAsync()
    {
        if (stopped) throw new InvalidDataException("power_unavailable");
        if (suspend != null) return suspend();
        return OperatingSystem.IsLinux() ? LinuxDesktopActions.SleepAsync() : PowerControl.SleepAsync();
    }

    internal SessionSecurity Workstation
    {
        get { lock (actionGate) return workstation ??= new(platform); }
    }

    internal SecurityPeer? OpenSecurity(RemoteAccess grant, Func<bool> current)
    {
        if (!grant.HasSecurity || !platform.Available) return null;
        bool mayLock = false, mayMute = false;
        try { mayLock = grant.Has("workstation.lock") && platform.Locked() != null; }
        catch (Exception) { }
        try { mayMute = grant.Has("audio.mute") && platform.ReadOutput(null) != null; }
        catch (Exception) { }
        return mayLock || mayMute ? new(mayLock, mayMute, current) : null;
    }

    internal async Task ShortcutsAsync(DesktopSession origin, RemoteRequest? request, CancellationToken cancel)
    {
        await directoryGate.WaitAsync(cancel);
        try
        {
            await origin.SendShortcutsAsync(catalog, request);
            if (request?.Type != "config.set") return;
            // 仅同步当前控制端身份。即使证书相同，会话权限也可能不同，分别生成投影。
            foreach (DesktopSession peer in active.Keys)
                if (peer != origin && peer.CanSyncShortcuts(origin))
                    try { await peer.SendShortcutsAsync(catalog, null); }
                    catch (Exception) { /* 对端已离线或失权，不能让已经持久化的保存误报失败。 */ }
        }
        finally { directoryGate.Release(); }
    }

    internal void Stopping()
    {
        stopped = true;
        lock (actionGate) power?.Dispose();
    }

    public void Dispose()
    {
        Stopping();
        monitors?.Dispose();
        workstation?.Stop();
    }
}

internal sealed partial class DesktopSession
{
    private SecurityPeer? security;
    private bool admitted, canSleep, closing;
    internal string Controller => grant.RelayControllerId!;
    // 原始网关授权和单个播放会话的取消原因不同。撤权及停服均不允许执行退出锁屏。
    private bool ApprovalActive() => !host.Stopped && !authorization.IsCancellationRequested && approval?.State() == "active" &&
        (closing ? host.Sessions <= 1 : !Cancel.IsCancellationRequested && grant.Current(host.DirectoryPath));
    private bool AccessActive() => !Cancel.IsCancellationRequested && !host.Stopped && !authorization.IsCancellationRequested &&
        (grant.Assisted ? ApprovalActive() : grant.Current(host.DirectoryPath));

    private void CheckActive()
    {
        if (AccessActive()) return;
        lifetime.Cancel();
        throw new OperationCanceledException(Cancel);
    }

    private async Task StartActionsAsync()
    {
        if (grant.Has("power")) canSleep = await Task.Run(host.CanSuspend, Cancel);
        if (grant.HasSecurity) security = await Task.Run(() => host.OpenSecurity(grant, ApprovalActive), Cancel);
        Cancel.ThrowIfCancellationRequested();
        host.Connected(canSleep);
        admitted = true;
    }

    private void EndActions()
    {
        if (!admitted) return;
        closing = true;
        try
        {
            if (security != null && !host.Workstation.Close(security, released && !host.Stopped && host.Sessions <= 1))
            {
                released = false;
                Console.Error.WriteLine("系统输出恢复或退出锁屏未获确认。");
            }
        }
        catch (Exception) { released = false; Console.Error.WriteLine("退出时未能确认系统状态。"); }
        finally { host.Disconnected(); }
    }

    private async Task SecurityAsync(RemoteRequest request)
    {
        if (security == null || request.Id is not { Length: > 0 and <= 96 })
            throw new InvalidDataException("access_denied");
        SecuritySnapshot result = await Task.Run(() => host.Workstation.Execute(security, request.Type,
            files?.Running == true || host.Sessions > 1), Cancel);
        if (result.Outcome == "denied") throw new InvalidDataException("access_denied");
        if (security.Finish) ReleaseInput(true);
        await ReplyAsync(new { type = "security.current", id = request.Id, data = JsonSerializer.Serialize(result, Json) });
        if (security.Finish)
        {
            await Task.Delay(120, Cancel);
            lifetime.Cancel();
        }
    }

    private async Task SleepAsync(RemoteRequest request)
    {
        if (!canSleep || host.Sessions > 1 || files?.Running == true || !AccessActive())
            throw new InvalidDataException("power_unavailable");
        ReleaseInput(true);
        await ReplyAsync(new { type = "power.accepted", id = request.Id });
        await Task.Delay(150, Cancel);
        if (!AccessActive() || host.Sessions > 1) throw new InvalidDataException("power_unavailable");
        try { await host.SuspendAsync(); }
        catch (Exception) { throw new InvalidDataException("power_unavailable"); }
    }

    internal bool CanSyncShortcuts(DesktopSession origin) =>
        ready && Controller == origin.Controller && grant.HasShortcuts && !Cancel.IsCancellationRequested;

    private async Task DeliverShortcutsAsync(RemoteRequest? request)
    {
        if (request != null && (request.Id is not {Length: > 6 and <= 80} || !request.Id.StartsWith("quick-", StringComparison.Ordinal)))
            throw new InvalidDataException("shortcut_invalid");
        try { await host.ShortcutsAsync(this, request, Cancel); }
        catch (ShortcutFailure ex) { await ErrorAsync(request?.Id, ex.Message); }
        catch (Exception) when (!Cancel.IsCancellationRequested) { await ErrorAsync(request?.Id, "shortcut_unavailable"); }
    }

    internal async Task SendShortcutsAsync(ShortcutCatalog catalog, RemoteRequest? request)
    {
        if (!AccessActive()) throw new ShortcutFailure("access_denied");
        bool Busy() => videoTask is { IsCompleted: false } || host.Sessions > 1;
        ShortcutState result = await Task.Run(() => catalog.Execute(grant, request ?? new() { Type = "shortcut.list" },
            Busy, Cancel), Cancel);
        string type = request == null || request.Type == "config.set" ? "config.current" : "shortcut.current";
        await ReplyAsync(new { type, scope = "access.shortcuts", id = request?.Id, data = JsonSerializer.Serialize(result, Json) });
    }
}
