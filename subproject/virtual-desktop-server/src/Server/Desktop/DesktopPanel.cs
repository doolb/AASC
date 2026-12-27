namespace VirtualDesktop.Server.Desktop;

internal sealed partial class DesktopSession
{
    private readonly TaskCompletionSource<bool> closed = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private bool finishedCleanup;
    private readonly long created = Environment.TickCount64;
    internal Task<bool> Closed => closed.Task;
    internal string LocalId { get; } = Guid.NewGuid().ToString("N");
    internal bool Visible => ready && !Cancel.IsCancellationRequested;

    internal object Summary() => new
    {
        id = LocalId, controller = Controller, scopes = grant.Profile!.Allow, assisted = grant.Assisted,
        seconds = Math.Max(0, (Environment.TickCount64 - created) / 1000),
        video = videoTask is { IsCompleted: false }, audio = audioTask is { IsCompleted: false }
    };

    internal void EndLocally()
    {
        try { lifetime.Cancel(); } catch (ObjectDisposedException) { }
    }

    private void CloseResource(IDisposable? resource)
    {
        try { resource?.Dispose(); }
        catch (Exception)
        {
            released = false;
            Console.Error.WriteLine("桌面会话资源未能确认释放，本次交接不会放行。");
        }
    }

    internal void MarkClosed() => closed.TrySetResult(finishedCleanup && released && !temporary.Active && !ready);
}

/// <summary>
/// 本机接待页的短期授权，只允许在场的操作者逐一放行。等待旧连接退出期间，
/// 新请求仍为 pending，接待页可以随时取消，原有 30 秒时限不会延长。
/// </summary>
internal sealed class DesktopPanel(DesktopHost host)
{
    private readonly object gate = new();
    private bool receiving;
    private Ticket? pending, active;
    private bool handoff;
    internal bool Accepting { get { lock (gate) return receiving; } }

    private sealed class Ticket(DesktopPanel panel, DesktopSession peer) : IDesktopApproval
    {
        internal DesktopSession Peer => peer;
        internal readonly long Deadline = Environment.TickCount64 + 30000;
        internal string Status = "pending";
        public string Id => peer.LocalId;
        public string State()
        {
            lock (panel.gate)
            {
                if (Status == "pending" && Environment.TickCount64 >= Deadline) return "timeout";
                return Status;
            }
        }

        public void Dispose()
        {
            lock (panel.gate)
            {
                Status = "closed";
                if (panel.pending == this) panel.pending = null;
                if (panel.active == this) panel.active = null;
            }
        }
    }

    internal IDesktopApproval? Request(DesktopSession peer)
    {
        lock (gate)
        {
            if (!receiving || pending != null || handoff || !host.Options.RequireConsent) return null;
            return pending = new(this, peer);
        }
    }

    internal object Snapshot()
    {
        lock (gate)
        {
            return new
            {
                accepting = receiving, replacing = handoff, active = active?.Id,
                clients = host.Controllers.Select(p => p.Summary()).ToArray(),
                pending = pending?.State() == "pending" ? new
                {
                    applicant = pending.Peer.Summary(),
                    seconds = Math.Clamp((pending.Deadline - Environment.TickCount64 + 999) / 1000, 0, 30)
                } : null
            };
        }
    }

    internal void Start()
    {
        if (!host.Options.RequireConsent || host.Stopped) throw new InvalidDataException("assistance_disabled");
        lock (gate) receiving = true;
    }

    internal void Stop()
    {
        DesktopSession? previous;
        lock (gate)
        {
            receiving = false;
            if (pending != null) pending.Status = "denied";
            if (active != null) active.Status = "ended";
            previous = active?.Peer;
        }
        previous?.EndLocally();
    }

    internal void End(string id)
    {
        DesktopSession? target;
        lock (gate)
        {
            target = host.Controllers.SingleOrDefault(peer => peer.LocalId == id);
            if (target == null) throw new InvalidDataException("session_changed");
            if (active?.Peer == target) active.Status = "ended";
        }
        target.EndLocally();
    }

    internal void Decide(string id, string? replace, bool allow)
    {
        Ticket previous, next;
        lock (gate)
        {
            if (!receiving || pending == null || pending.Id != id || pending.State() != "pending" || handoff)
                throw new InvalidDataException("request_changed");
            next = pending;
            if (!allow) { next.Status = "denied"; return; }
            // 客户端必须同时确认页面上看到的旧会话，拒绝将过期的确认误用于后来连接的人。
            if (replace != active?.Id) throw new InvalidDataException("session_changed");
            if (active == null) { Admit(next); return; }
            if (!active.Peer.Visible || active.Status != "active") throw new InvalidDataException("session_changed");
            previous = active;
            previous.Status = "ended";
            handoff = true;
        }
        previous.Peer.EndLocally();
        _ = CompleteAsync(previous, next);
    }

    private void Admit(Ticket next)
    {
        pending = null;
        active = next;
        next.Status = "active";
    }

    private async Task CompleteAsync(Ticket previous, Ticket next)
    {
        bool released;
        try { released = await previous.Peer.Closed.WaitAsync(TimeSpan.FromSeconds(8)); }
        catch (Exception) { released = false; }
        lock (gate)
        {
            handoff = false;
            if (host.Stopped || !receiving || pending != next || next.State() != "pending") return;
            if (!released || active != null) { next.Status = "release_failed"; return; }
            Admit(next);
        }
    }
}
