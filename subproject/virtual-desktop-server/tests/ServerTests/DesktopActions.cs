using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    // 只通过内存平台记录是否执行过，不触及开发机的锁屏、电源、音频、应用程序或广播地址。
    private sealed class ActionProbe : ISessionSecurityPlatform
    {
        internal int Sleeping, Locks, Changes, Launches, Wakes;
        internal bool Muted;
        public bool Available => true;
        public bool? Locked() => Locks > 0;
        public bool RequestLock() { Locks++; return true; }
        public OutputMute? ReadOutput(string? id) => id == null || id == "test" ? new("test", Muted) : null;
        public bool SetMuted(string id, bool muted)
        {
            if (id != "test" || Muted == muted) return false;
            Muted = muted;
            Changes++;
            return true;
        }
        internal Task Sleep() { Sleeping++; return Task.CompletedTask; }
        internal void Launch(ShortcutTarget item)
        {
            if (item.Kind == "wake") Wakes++;
            if (item.Kind == "app") Launches++;
        }
    }

    private static async Task DesktopActionsAsync(string root, CancellationToken cancel)
    {
        Reject(() => new DesktopOptions { Scopes = ["media", "workstation.lock"] }.Validate(), "锁屏需要本地明确确认");
        Reject(() => new DesktopOptions { Scopes = ["media", "audio.mute"] }.Validate(), "静音需要本地明确确认");
        string path = Path.Combine(root, "approval");
        int port = FreeTcpPort();
        await CliAsync(path, ["setup", "--lan-address", Lan.ToString(), "--lan-port", port.ToString(),
            "--desktop", "true", "--audio", "false", "--require-consent", "true", "--desktop-scopes",
            "media,workstation.lock,audio.mute,power,apps,wake"], cancel);
        using PrivateDirectory dir = new(path);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        ForwardOnlyRequest request = ForwardOnlyRequest.Lan(Lan.ToString(), port.ToString(), Identities.Fingerprint(gateway),
            new(Path.Combine(root, "approvals")), new(Path.Combine(root, "empty")), false, "");
        string pin = request.ControllerId.ToLowerInvariant();
        await CliAsync(path, ["desktop-trust", "add", "--pin", pin], cancel);
        string profile = "vd-" + pin[..40];
        object[] targets = [
            new { id = "open", kind = "app", title = "模拟启动", profiles = new[] { profile }, executable = "/test/not-an-application", sha256 = new string('a', 64) },
            new { id = "other", kind = "wake", title = "隐藏目标", profiles = new[] { "another" }, mac = "02:11:22:33:44:55" },
            new { id = "lan", kind = "wake", title = "模拟唤醒", profiles = new[] { profile }, mac = "02:22:33:44:55:66" }
        ];
        dir.Write("remote-shortcuts.json", JsonSerializer.SerializeToUtf8Bytes(new { version = 1, items = targets }));
        ServerConfig cfg = ServerConfig.Load(dir);
        ActionProbe actions = new();
        DesktopHost host = new(dir, cfg.Desktop, security: actions, suspend: actions.Sleep, shortcut: actions.Launch);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token, host);

        async Task<string> TicketAsync()
        {
            await UntilAsync(() => dir.TryRead("desktop-consent.json") is byte[] data &&
                JsonSerializer.Deserialize<JsonElement>(data).GetProperty("state").GetString() == "pending", cancel, 20);
            string output = await CliAsync(path, ["consent", "list"], cancel);
            JsonElement ticket = JsonSerializer.Deserialize<JsonElement>(output);
            Check(ticket.GetProperty("controller").GetString() == pin && ticket.GetProperty("state").GetString() == "pending",
                "审批应显示申请方");
            return ticket.GetProperty("id").GetString()!;
        }
        static async Task ExpectDeniedAsync(Task pending, string message)
        {
            try { await pending; }
            catch (IOException ex) when (ex.Message.Contains(message, StringComparison.Ordinal)) { return; }
            throw new InvalidOperationException("未拒绝不允许的审批申请");
        }
        try
        {
            if (service.IsCompleted) await service;
            string old;
            await using (LegacyDesktopClient refused = new())
            {
                Task start = refused.ConnectDesktopAsync(request, cancel);
                old = await TicketAsync();
                await CliAsync(path, ["consent", "allow", "--id", new string('0', 32)], cancel, fail: true);
                Check(!start.IsCompleted && actions.Changes == 0, "错误编号不能放行");
                await CliAsync(path, ["consent", "deny", "--id", old], cancel);
                await ExpectDeniedAsync(start, "拒绝");
            }
            await UntilAsync(() => host.Count == 0, cancel);
            DesktopProbe probe = new();
            await using (LegacyDesktopClient session = probe.Session)
            {
                Task start = session.ConnectDesktopAsync(request, cancel);
                string id = await TicketAsync();
                Check(id != old, "审批 ID 不得复用");
                await CliAsync(path, ["consent", "allow", "--id", old], cancel, fail: true);
                await CliAsync(path, ["consent", "allow", "--id", id], cancel);
                await start;
                foreach (string cap in new[] { "workstationLock", "endpointMute", "power", "shortcuts", "assisted" })
                    Check(ClientUi.Capability(session.Capabilities, cap), "缺少授权能力 " + cap);
                await using (LegacyDesktopClient second = new())
                    await ExpectDeniedAsync(second.ConnectDesktopAsync(request, cancel), "其他协助");
                await UntilAsync(() => host.Count == 1, cancel);
                await DesktopShortcutsAsync(probe, actions, cancel);
                await session.SendAsync(new { type = "config.set", autoSleep = true, id = "sleep-on" });
                await probe.ExpectAsync("config.current", "sleep-on", cancel);
                Check(host.Read().AutoSleep, "断开后休眠设置未持久化");
                await session.SendAsync(new { type = "config.set", autoSleep = false, id = "sleep-off" });
                await probe.ExpectAsync("config.current", "sleep-off", cancel);
                Check(!host.Read().AutoSleep, "断开后休眠仍启用");
                await session.SendAsync(new { type = "power.sleep", id = "suspend" });
                await probe.ExpectAsync("power.accepted", "suspend", cancel);
                await UntilAsync(() => actions.Sleeping == 1, cancel);
                await session.SendAsync(new { type = "security.mute", id = "mute" });
                await probe.ExpectAsync("security.current", "mute", cancel);
                Check(actions.Changes == 1 && actions.Muted, "没有接管临时静音");
                await session.SendAsync(new { type = "security.arm", id = "arm" });
                await probe.ExpectAsync("security.current", "arm", cancel);
                await CliAsync(path, ["consent", "end", "--id", id], cancel);
                await probe.Failure.WaitAsync(TimeSpan.FromSeconds(4), cancel);
                await UntilAsync(() => host.Count == 0, cancel);
                Check(!actions.Muted && actions.Changes == 2 && actions.Locks == 0, "本机结束后应还原静音且不再执行锁屏");
                Check((await CliAsync(path, ["consent", "list"], cancel)).Trim() == "{}", "已结束的审批不应残留");
            }
            DesktopProbe revoked = new();
            await using (LegacyDesktopClient connection = revoked.Session)
            {
                Task start = connection.ConnectDesktopAsync(request, cancel);
                await CliAsync(path, ["consent", "allow", "--id", await TicketAsync()], cancel);
                await start;
                await connection.SendAsync(new { type = "security.arm", id = "arm-revoked" });
                await revoked.ExpectAsync("security.current", "arm-revoked", cancel);
                await CliAsync(path, ["desktop-trust", "remove", "--pin", pin], cancel);
                await revoked.Failure.WaitAsync(TimeSpan.FromSeconds(8), cancel);
                await UntilAsync(() => host.Count == 0, cancel);
                Check(actions.Locks == 0, "已撤权连接不可触发退出锁屏");
                await CliAsync(path, ["desktop-trust", "add", "--pin", pin], cancel);
            }
            actions.Muted = true;
            await using (LegacyDesktopClient last = new())
            {
                Task start = last.ConnectDesktopAsync(request, cancel);
                await CliAsync(path, ["consent", "allow", "--id", await TicketAsync()], cancel);
                await start;
                await last.SendAsync(new { type = "security.mute", id = "again" });
                TaskCompletionSource armed = new(TaskCreationOptions.RunContinuationsAsynchronously);
                last.Message = msg =>
                {
                    if (msg.TryGetProperty("id", out JsonElement key) && key.GetString() == "arm-exit")
                        armed.TrySetResult();
                };
                await last.SendAsync(new { type = "security.arm", id = "arm-exit" });
                await armed.Task.WaitAsync(TimeSpan.FromSeconds(4), cancel);
            }
            await UntilAsync(() => host.Count == 0, cancel);
            Check(actions.Muted && actions.Changes == 2 && actions.Locks == 1, "断开锁屏与既有静音隔离");
            Console.WriteLine("通过  D13 真实审批 CLI 拒绝、过期编号、并发、批准及主动结束，模拟断开锁屏、静音恢复和电源");
        }
        finally
        {
            running.Cancel();
            await service.WaitAsync(TimeSpan.FromSeconds(12));
        }
    }

    private static async Task DesktopShortcutsAsync(DesktopProbe probe, ActionProbe actions, CancellationToken cancel)
    {
        LegacyDesktopClient session = probe.Session;
        await session.SendAsync(new { type = "shortcut.list", id = "quick-list" });
        string view = (await probe.ExpectAsync("shortcut.current", "quick-list", cancel)).GetProperty("data").GetString()!;
        JsonElement state = JsonSerializer.Deserialize<JsonElement>(view);
        Check(state.GetProperty("items").GetArrayLength() == 2 && !view.Contains("other") && !view.Contains("02:") &&
            !view.Contains("executable") && !view.Contains("/test"), "快捷入口泄露了宿主信息");
        string old = state.GetProperty("revision").GetString()!;
        await session.SendAsync(new { type = "config.set", id = "quick-save", scope = "access.shortcuts", revision = old, data = "[\"open\",\"lan\"]" });
        string saved = (await probe.ExpectAsync("config.current", "quick-save", cancel)).GetProperty("data").GetString()!;
        string revision = JsonSerializer.Deserialize<JsonElement>(saved).GetProperty("revision").GetString()!;
        Check(old != revision, "目录版本未更新");
        await session.SendAsync(new { type = "shortcut.wake", id = "quick-old", target = "lan", revision = old });
        Check((await probe.ExpectAsync("operation.error", "quick-old", cancel)).GetProperty("error").GetString() == "shortcut_stale", "拒绝过期操作");
        await session.SendAsync(new { type = "shortcut.wake", id = "quick-other", target = "other", revision });
        await probe.ExpectAsync("operation.error", "quick-other", cancel);
        Check(actions.Wakes == 0 && actions.Launches == 0, "执行了无权操作");
        await session.SendAsync(new { type = "shortcut.wake", id = "quick-wake", target = "lan", revision });
        await probe.ExpectAsync("shortcut.current", "quick-wake", cancel);
        await session.SendAsync(new { type = "shortcut.launch", id = "quick-open", target = "open", revision });
        await probe.ExpectAsync("shortcut.current", "quick-open", cancel);
        await session.SendAsync(new { type = "shortcut.launch", id = "quick-repeat", target = "open", revision });
        await probe.ExpectAsync("operation.error", "quick-repeat", cancel);
        Check(actions.Wakes == 1 && actions.Launches == 1, "模拟快捷入口次数错误");
        Console.WriteLine("通过  D12 快捷列表脱敏、版本隔离、选择顺序、拒绝越权和重复操作，模拟启动和唤醒");
    }
}
