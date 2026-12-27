using System.Text.Json;
using Microsoft.Win32.SafeHandles;
using VirtualDesktop.Server.Config;

namespace VirtualDesktop.Server.Desktop;

internal interface IDesktopApproval : IDisposable
{
    string Id { get; }
    string State();
}

/// <summary>审批只经宿主私有目录进行。锁跟随连接，崩溃留下的记录既不能批准也不能恢复。</summary>
internal sealed class DesktopConsent : IDesktopApproval
{
    private const string FileName = "desktop-consent.json";
    private const string SessionLock = "consent-session.lock";
    private sealed record Ticket(string Id, string Controller, string[] Scopes, long Until, string State);
    private readonly PrivateDirectory dir;
    private readonly SafeFileHandle lease;
    public string Id { get; } = Guid.NewGuid().ToString("N");

    private DesktopConsent(PrivateDirectory directory, SafeFileHandle handle)
    {
        dir = directory;
        lease = handle;
    }

    private static Ticket? Read(PrivateDirectory dir) => dir.TryRead(FileName) is { } bytes
        ? JsonSerializer.Deserialize<Ticket>(bytes, ServerConfig.Json) : null;
    private static void Save(PrivateDirectory dir, Ticket value) =>
        dir.Write(FileName, JsonSerializer.SerializeToUtf8Bytes(value, ServerConfig.Json));
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    private static SafeFileHandle UpdateLock(PrivateDirectory dir)
    {
        // CLI 与会话跨进程，申请、批准、退出必须使用同一把锁。仅遇到短期并发时等待。
        for (int attempt = 0; attempt < 40; attempt++)
        {
            SafeFileHandle? update = dir.TryLock("consent-update.lock");
            if (update != null) return update;
            Thread.Sleep(10);
        }
        return dir.Lock("consent-update.lock");
    }

    internal static DesktopConsent? Begin(PrivateDirectory dir, string controller, string[] scopes)
    {
        using SafeFileHandle exclusive = UpdateLock(dir);
        SafeFileHandle? handle = dir.TryLock(SessionLock);
        if (handle == null) return null;
        try
        {
            DesktopConsent approval = new(dir, handle);
            Save(dir, new(approval.Id, controller, scopes, Now + 30000, "pending"));
            Console.WriteLine("有新的桌面协助申请，请在本机运行 vd-server consent list 核对设备与权限。");
            return approval;
        }
        catch { handle.Dispose(); throw; }
    }

    internal static void Command(PrivateDirectory dir, Arguments args)
    {
        using SafeFileHandle exclusive = UpdateLock(dir);
        using SafeFileHandle? stopped = dir.TryLock("run.lock");
        using SafeFileHandle? idle = dir.TryLock(SessionLock);
        Ticket? ticket = stopped == null && idle == null ? Read(dir) : null;
        bool live = ticket != null && (ticket.State == "active" || ticket.State == "pending" && ticket.Until > Now);
        if (args.Action == "list")
        {
            Console.WriteLine(live ? JsonSerializer.Serialize(ticket, ServerConfig.Json) : "{}");
            return;
        }
        if (!live || ticket == null || args.Get("id") != ticket.Id) throw new InvalidDataException("no_matching_request");
        string state = (args.Action, ticket.State) switch
        {
            ("allow", "pending") => "active",
            ("deny", "pending") => "denied",
            ("end", "active") => "ended",
            _ => throw new InvalidDataException("invalid_consent_state")
        };
        Save(dir, ticket with { State = state });
        Console.WriteLine("协助状态  " + state);
    }

    public string State()
    {
        Ticket? ticket = Read(dir);
        if (ticket?.Id != Id) return "ended";
        if (ticket.State == "pending" && ticket.Until <= Now) return "timeout";
        return ticket.State;
    }

    public void Dispose()
    {
        try
        {
            using SafeFileHandle exclusive = UpdateLock(dir);
            if (Read(dir)?.Id == Id) Save(dir, new("", "", [], 0, "closed"));
        }
        finally { lease.Dispose(); }
    }
}
