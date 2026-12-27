using Aasc.Streamer.Plugin.RemoteGamepad;

namespace VirtualDesktop.Server.Desktop;

internal sealed partial class DesktopSession
{
    private IDesktopApproval? approval;

    private async Task<bool> AuthorizeDesktopAsync()
    {
        if (!grant.Assisted) return true;
        approval = host.RequestConsent(this, grant);
        if (approval == null) return await DeclineAsync(host.Panel?.Accepting == false ? "assistance_offline" : "assistance_busy");
        long end = Environment.TickCount64 + 30000;
        while (Environment.TickCount64 < end)
        {
            await ReplyAsync(new { type = "session.pending", id = approval.Id });
            RemoteRequest response = await ReceiveAsync(4);
            if (response.Type != "assist.wait" || response.Id != approval.Id) return await DeclineAsync("assistance_cancelled");
            await Task.Delay(450, Cancel);
            switch (approval.State())
            {
                case "active" when Environment.TickCount64 < end:
                    background.Add(WatchApprovalAsync(approval));
                    return true;
                case "pending": continue;
                case "release_failed": return await DeclineAsync("assistance_release_failed");
                case "timeout": return await DeclineAsync("assistance_timeout");
                default: return await DeclineAsync("assistance_denied");
            }
        }
        return await DeclineAsync("assistance_timeout");
    }

    private async Task<bool> DeclineAsync(string error)
    {
        await ReplyAsync(new { type = "session.error", error });
        // 等客户端处理错误或短暂等待，让已经排队的 SCTP 数据有机会发出。
        try { await ReceiveAsync(1); } catch (Exception) { }
        return false;
    }

    private async Task WatchApprovalAsync(IDesktopApproval owner)
    {
        try
        {
            while (!Cancel.IsCancellationRequested && owner.State() == "active")
                await Task.Delay(250, Cancel);
        }
        finally { if (!Cancel.IsCancellationRequested) lifetime.Cancel(); }
    }
}
