using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task PanelTestsAsync(string root, CancellationToken cancel)
    {
        if (!IPAddress.IsLoopback(Lan)) throw new InvalidOperationException("管理页仅在回环地址自测");
        Environment.SetEnvironmentVariable("DISPLAY", null);
        Environment.SetEnvironmentVariable("WAYLAND_DISPLAY", null);
        string path = Path.Combine(root, "panel");
        int port = FreeTcpPort();
        await CliAsync(path, ["setup", "--lan-address", Lan.ToString(), "--lan-port", port.ToString(),
            "--desktop", "true", "--audio", "false", "--require-consent", "true", "--desktop-scopes", "media"], cancel);
        using PrivateDirectory dir = new(path);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        ForwardOnlyRequest Controller(string name) => ForwardOnlyRequest.Lan(Lan.ToString(), port.ToString(),
            Identities.Fingerprint(gateway), new(Path.Combine(root, name)), new(Path.Combine(root, "empty")), false, "");
        ForwardOnlyRequest first = Controller("first"), second = Controller("second");
        Check(first.ControllerId != second.ControllerId, "应使用两个身份");
        foreach (ForwardOnlyRequest peer in new[] { first, second })
            await CliAsync(path, ["desktop-trust", "add", "--pin", peer.ControllerId], cancel);
        ServerConfig cfg = ServerConfig.Load(dir);
        DesktopHost host = new(dir, cfg.Desktop);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token, host, panel: true);
        if (service.IsCompleted) await service;
        string page = Path.Combine(path, PanelGateway.Page);
        string original = Encoding.UTF8.GetString(dir.Read(PanelGateway.Page));
        Uri endpoint = new(Regex.Match(original, @"ws://127\.0\.0\.1:\d+/panel").Value);
        string access = Regex.Match(original, @"access:'([0-9a-f]{64})'").Groups[1].Value;
        Check(access.Length == 64, "管理页应使用一次性随机凭据");
        await RejectPanelAsync(endpoint, null, access, cancel);
        await RejectPanelAsync(endpoint, "https://invalid.example", access, cancel);
        await RejectPanelAsync(endpoint, "null", new string('0', 64), cancel);
        Check(File.Exists(page) && host.Panel?.Accepting == false, "无效接入不应消耗管理页");
        string script = Path.GetFullPath("../../../panel-viewer.cjs", AppContext.BaseDirectory);
        Process viewer = Child("node", root, script, page, Path.Combine(root, "panel-chromium"));
        Task<string> errors = viewer.StandardError.ReadToEndAsync(cancel);
        async Task CommandAsync(string command)
        {
            await viewer.StandardInput.WriteLineAsync(command);
            await viewer.StandardInput.FlushAsync(cancel);
            string? result = await viewer.StandardOutput.ReadLineAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(40), cancel);
            Check(result == "ok", "管理页指令 " + command);
        }
        async Task DeniedAsync(bool online)
        {
            await using LegacyDesktopClient session = new();
            Task start = session.ConnectDesktopAsync(first, cancel);
            if (online) await CommandAsync("deny");
            try { await start; }
            catch (IOException ex) when (ex.Message.Contains(online ? "拒绝" : "接待", StringComparison.Ordinal))
            {
                await UntilAsync(() => host.Count == 0, cancel);
                return;
            }
            throw new InvalidOperationException("不应进入会话");
        }
        async Task AdmitAsync(DesktopProbe probe, ForwardOnlyRequest request, string command)
        {
            Task start = probe.Session.ConnectDesktopAsync(request, cancel);
            await CommandAsync(command);
            await start;
            Check(host.Controllers.Length == 1 && host.Controllers[0].Controller.Equals(request.ControllerId, StringComparison.OrdinalIgnoreCase),
                "只允许已核对的申请者操作");
        }
        try
        {
            Check(await viewer.StandardOutput.ReadLineAsync(cancel) == "ready" && !File.Exists(page), "管理页认证和文件回收");
            await DeniedAsync(false);
            await CommandAsync("start");
            await DeniedAsync(true);
            DesktopProbe one = new(), two = new();
            await using (one.Session)
            await using (two.Session)
            {
                await AdmitAsync(one, first, "allow");
                await AdmitAsync(two, second, "replace");
                await one.Failure.WaitAsync(TimeSpan.FromSeconds(8), cancel);
                await CommandAsync("end");
                await two.Failure.WaitAsync(TimeSpan.FromSeconds(8), cancel);
            }
            await UntilAsync(() => host.Count == 0, cancel);
            Check(host.Panel?.Accepting == true && dir.TryRead("desktop-consent.json") == null, "接待期间禁用 CLI 备用审批");
            DesktopProbe three = new();
            await using (three.Session)
            {
                await AdmitAsync(three, first, "allow");
                await CommandAsync("hide");
                await three.Failure.WaitAsync(TimeSpan.FromSeconds(8), cancel);
            }
            await UntilAsync(() => host.Count == 0 && host.Panel?.Accepting == false, cancel);
            await CommandAsync("start");
            await CommandAsync("close");
            await UntilAsync(() => File.Exists(page) && host.Panel?.Accepting == false, cancel);
            Check(!Encoding.UTF8.GetString(dir.Read(PanelGateway.Page)).Contains(access, StringComparison.Ordinal), "关闭后签发新凭据");
            await RejectPanelAsync(endpoint, "null", access, cancel);
            await CommandAsync("reopen");
            await viewer.StandardInput.WriteLineAsync("finish");
            viewer.StandardInput.Close();
            await viewer.WaitForExitAsync(cancel).WaitAsync(TimeSpan.FromSeconds(20), cancel);
            Check(viewer.ExitCode == 0, "管理页正常退出");
            await UntilAsync(() => File.Exists(page), cancel);
            running.Cancel();
            await service.WaitAsync(TimeSpan.FromSeconds(10), cancel);
            Check(!File.Exists(page), "宿主停止后回收管理页");
            Console.WriteLine("通过  D21 本机管理页来源与一次性登录、申请拒绝、二次确认、双端交接、结束指定会话、隐藏停止和重放拒绝");
        }
        finally
        {
            running.Cancel();
            await StopAsync(viewer);
            await service.WaitAsync(TimeSpan.FromSeconds(10));
            string failure = await errors;
            if (failure.Length != 0) Console.Error.WriteLine(failure);
        }
    }

    private static async Task RejectPanelAsync(Uri endpoint, string? origin, string access, CancellationToken cancel)
    {
        using ClientWebSocket socket = new();
        socket.Options.Proxy = null;
        if (origin != null) socket.Options.SetRequestHeader("Origin", origin);
        using CancellationTokenSource deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromSeconds(8));
        try { await socket.ConnectAsync(endpoint, deadline.Token); }
        catch (WebSocketException) when (origin != "null") { return; }
        Check(origin == "null", "拒绝非本机文件页面");
        byte[] data = JsonSerializer.SerializeToUtf8Bytes(new { type = "panel.authenticate", access });
        await socket.SendAsync(data, WebSocketMessageType.Text, true, deadline.Token);
        try
        {
            WebSocketReceiveResult reply = await socket.ReceiveAsync(new ArraySegment<byte>(new byte[1024]), deadline.Token);
            Check(reply.MessageType == WebSocketMessageType.Close, "错误凭据不能查看状态");
        }
        catch (WebSocketException) { }
    }
}
