using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktop.Server.Platform;

namespace VirtualDesktop.Server.Desktop;

internal sealed partial class DesktopHost
{
    private readonly object displayGate = new();
    private DesktopSession? displayOwner;
    private VirtualMonitorControl? monitors;

    private void Register(DesktopSession peer)
    {
        lock (displayGate) active.TryAdd(peer, 0);
    }

    internal bool AvailableFor(DesktopSession peer)
    {
        lock (displayGate) return displayOwner == null || displayOwner == peer;
    }

    internal bool ReserveDisplay(DesktopSession peer)
    {
        lock (displayGate)
        {
            if (displayOwner != null) return displayOwner == peer;
            if (stopped || active.Count != 1 || !active.ContainsKey(peer)) return false;
            displayOwner = peer;
            return true;
        }
    }

    internal void ReleaseDisplay(DesktopSession peer)
    {
        lock (displayGate) if (displayOwner == peer) displayOwner = null;
    }

    internal VirtualMonitorControl? DisplayControl()
    {
        if (!Options.SessionDisplay || !Options.Scopes.Contains("display")) return null;
        lock (displayGate)
        {
            if (monitors != null) return monitors;
            try
            {
                IHostVirtualMonitorServices system = OperatingSystem.IsLinux()
                    ? new X11SessionDisplay(Options.VirtualOutput) : new HostVirtualMonitors();
                if (system.GetVirtualMonitorState() is not { Supported: true, ServiceReady: true, Error: null }) return null;
                // 只按本次授权的显式请求工作，不能启动原插件的常驻自动添屏任务。
                return monitors = new(system, () => new() { Mode = "manual" }, _ => Task.CompletedTask);
            }
            catch (Exception) { return null; }
        }
    }
}

internal sealed partial class DesktopSession
{
    private readonly object topologyGate = new();
    private readonly SessionDisplay temporary = new();
    private VirtualMonitorControl? monitors;
    private bool changingDisplays;
    private int? temporaryChoice;
    private string? publicDisplay;

    private void SelectViewport(int index)
    {
        lock (inputGate)
        {
            ReleaseInput(true);
            selected = index;
            input?.SelectScreen(screens[index]);
        }
    }

    private async Task PublishTopologyAsync()
    {
        DesktopScreen[] next = DesktopScreen.List();
        if (next.Length == 0) throw new InvalidDataException("display_unavailable");
        DesktopPreferences config = host.Read();
        if (!temporary.Active) temporaryChoice = null;
        if ((uint)(temporaryChoice ?? config.Monitor) >= next.Length) temporaryChoice = null;
        int index = temporaryChoice ?? config.Monitor;
        if ((uint)index >= next.Length) throw new InvalidDataException("display_unavailable");
        lock (topologyGate) screens = next;
        lock (inputGate)
        {
            SelectViewport(index);
            if (screens.Length > 1) { tablet?.Dispose(); tablet = null; }
            if (screens.Length == 1 && input != null && grant.HasTablet) tablet ??= DesktopTablet.Open();
        }
        await ReplyAsync(new
        {
            type = "desktop.displays", desktop = true, monitor = selected, access = grant.Profile!.Allow,
            pointerTouch = tablet != null,
            screens = screens.Select((s, index) => new { index, s.Width, s.Height, s.Primary })
        });
        await ConfigAsync(config, "desktop.monitor", null);
    }

    private async Task SessionDisplayAsync(RemoteRequest request)
    {
        if (monitors == null || request.Id is not {Length: > 0 and < 97})
            throw new InvalidDataException("unsupported");
        bool change = request.Type != "monitor.session.status";
        if (change && (videoTask is { IsCompleted: false } || audioTask is { IsCompleted: false }))
            throw new InvalidDataException("media_busy");
        if (change && files?.Running == true) throw new InvalidDataException("transfer_busy");
        if (!AccessActive()) throw new InvalidDataException("access_denied");
        if (request.Type is "monitor.session.end" or "monitor.session.mode")
        {
            // 线上只传一次性别名，不公开 Windows 显示设备路径，也不接受控制端指定其他本机设备。
            if (publicDisplay == null || request.Target != publicDisplay || !temporary.Active)
                throw new InvalidDataException("monitor_ownership_conflict");
            request.Target = temporary.Target;
        }
        lock (topologyGate)
        {
            if (!SameScreens()) throw new InvalidDataException("display_topology_changing");
            if (change && !host.ReserveDisplay(this)) throw new InvalidDataException("monitor_busy");
            changingDisplays = change;
        }
        try
        {
            if (change) ReleaseInput(true);
            VirtualMonitorState result = await monitors.ExecuteSessionAsync(temporary, request, Cancel);
            if (result.Error != null) throw new InvalidDataException(result.Error);
            if (temporary.Active) publicDisplay ??= Guid.NewGuid().ToString("N");
            else publicDisplay = null;
            if (change) await PublishTopologyAsync();
            object state = new
            {
                supported = true, serviceReady = result.ServiceReady,
                outputs = result.Outputs.Select((item, index) =>
                {
                    bool own = item.Owned && temporary.Active && item.Target == temporary.Target;
                    return new
                    {
                        target = own ? publicDisplay : "display-" + index, name = own ? "本次副屏" : "屏幕 " + (index + 1),
                        item.VendorMonitor, owned = own, temporary = own, item.Valid, item.Width, item.Height, item.RefreshRate
                    };
                })
            };
            await ReplyAsync(new
            {
                type = "monitor.session.current", id = request.Id, data = JsonSerializer.Serialize(state, Json),
                displayTarget = publicDisplay, displayBusy = monitors.Occupied && !temporary.Active
            });
        }
        finally
        {
            lock (topologyGate) changingDisplays = false;
            if (!temporary.Active) host.ReleaseDisplay(this);
        }
    }

    private async Task RestoreDisplaysAsync()
    {
        try
        {
            if (monitors != null && temporary.Active)
            {
                await monitors.ReleaseSessionAsync(temporary);
                if (temporary.Active)
                {
                    released = false;
                    Console.Error.WriteLine("临时副屏归属或布局变化，请在本机核对屏幕。");
                }
            }
        }
        catch (Exception) { released = false; Console.Error.WriteLine("临时副屏恢复未能确认。"); }
        finally { host.ReleaseDisplay(this); }
    }
}
