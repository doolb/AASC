using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;
using static Aasc.Streamer.BrowserMedia.OriginalWebSocket;

namespace VirtualDesktop.Server.Gateway;

/// <summary>本机接待页仅能查看和终止指定的桌面连接。配置、信任和桌面控制都不经过此入口。</summary>
internal static class PanelGateway
{
    internal const string Page = "desktop-panel.html";
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase, AllowDuplicateProperties = false,
        MaxDepth = 4, UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
    private sealed record Request(string Type, string? Id = null, string? Replace = null, string? Access = null);

    internal static async Task RunAsync(PrivateDirectory dir, DesktopPanel panel, ServerConfig config, string pin,
        Func<bool> online, CancellationToken cancel)
    {
        using Stream asset = typeof(PanelGateway).Assembly.GetManifestResourceStream("LocalPanel.html")
            ?? throw new InvalidDataException("panel_missing");
        using StreamReader reader = new(asset, Encoding.UTF8);
        using TcpListener listener = new(IPAddress.Loopback, 0);
        listener.Start(4);
        IPEndPoint local = (IPEndPoint)listener.LocalEndpoint;
        string template = reader.ReadToEnd().Replace("{{PORT}}", local.Port.ToString());
        Console.WriteLine("请在本机浏览器打开管理页  " + Path.Combine(dir.FullPath, Page));
        try
        {
            while (!cancel.IsCancellationRequested)
            {
                // 旧页面一经使用即失效。连接关闭后再签发新页面，原凭据不能用于下次接待。
                byte[] key = RandomNumberGenerator.GetBytes(32);
                string html = template.Replace("{{NONCE}}", Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)))
                    .Replace("{{ACCESS}}", Convert.ToHexStringLower(key));
                dir.Write(Page, Encoding.UTF8.GetBytes(html));
                try
                {
                    using CancellationTokenSource opening = CancellationTokenSource.CreateLinkedTokenSource(cancel);
                    opening.CancelAfter(TimeSpan.FromMinutes(2));
                    bool consumed = false;
                    while (!consumed && !opening.IsCancellationRequested)
                    {
                        using TcpClient client = await listener.AcceptTcpClientAsync(opening.Token);
                        try
                        {
                            if (client.Client.RemoteEndPoint is not IPEndPoint source || !IPAddress.IsLoopback(source.Address)) continue;
                            using CancellationTokenSource handshake = CancellationTokenSource.CreateLinkedTokenSource(opening.Token);
                            handshake.CancelAfter(TimeSpan.FromSeconds(4));
                            using NetworkStream stream = client.GetStream();
                            await UpgradePanel(stream, local, handshake.Token);
                            using WebSocket socket = WebSocket.CreateFromStream(stream, true, null, Timeout.InfiniteTimeSpan);
                            using CancellationTokenRegistration close = cancel.Register(socket.Abort);
                            Request first = await ReadAsync(socket, handshake.Token);
                            if (first.Type != "panel.authenticate" || first.Access?.Length != 64 ||
                                !CryptographicOperations.FixedTimeEquals(key, Convert.FromHexString(first.Access))) continue;
                            consumed = true;
                            CryptographicOperations.ZeroMemory(key);
                            dir.DeleteTemporaryFile(Page);
                            await ControlAsync(panel, socket, config, pin, online, cancel);
                        }
                        catch (Exception) when (!cancel.IsCancellationRequested) { /* 拒绝非本机页面、重放或无效消息，不回显原文。 */ }
                        finally { if (consumed) panel.Stop(); }
                    }
                }
                catch (OperationCanceledException) when (!cancel.IsCancellationRequested) { }
                finally { CryptographicOperations.ZeroMemory(key); }
            }
        }
        finally
        {
            panel.Stop();
            dir.DeleteTemporaryFile(Page);
        }
    }

    private static async Task<Request> ReadAsync(WebSocket socket, CancellationToken cancel)
    {
        string data = await Receive(socket, cancel);
        if (data.Length is < 1 or > 1024) throw new InvalidDataException("invalid_panel_message");
        return JsonSerializer.Deserialize<Request>(data, Json) ?? throw new InvalidDataException("invalid_panel_message");
    }

    private static async Task ControlAsync(DesktopPanel panel, WebSocket socket, ServerConfig config, string pin,
        Func<bool> online, CancellationToken cancel)
    {
        string? error = null;
        while (!cancel.IsCancellationRequested)
        {
            using CancellationTokenSource beat = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            beat.CancelAfter(TimeSpan.FromSeconds(6));
            await Send(socket, new
            {
                type = "panel.current", platform = OperatingSystem.IsWindows() ? "Windows" : "Linux · X11",
                lan = config.Lan.Enabled ? new IPEndPoint(IPAddress.Parse(config.Lan.Address), config.Lan.Port).ToString() : null,
                relay = config.Relay.Enabled, connected = online(), pin, limit = config.MaxSessions,
                desktop = config.Desktop.Enabled, consent = config.Desktop.RequireConsent, encoder = config.Desktop.Encoder,
                state = panel.Snapshot(), error
            }, null, beat.Token);
            Request message = await ReadAsync(socket, beat.Token);
            error = null;
            try
            {
                string id = message.Id ?? "";
                switch (message.Type)
                {
                    case "panel.ping": break;
                    case "panel.start" when config.Desktop.Enabled: panel.Start(); break;
                    case "panel.stop": panel.Stop(); break;
                    case "panel.allow": panel.Decide(id, message.Replace, true); break;
                    case "panel.deny": panel.Decide(id, null, false); break;
                    case "panel.end": panel.End(id); break;
                    default: throw new InvalidDataException("unsupported_command");
                }
            }
            catch (InvalidDataException ex) { error = ex.Message; }
        }
    }
}
