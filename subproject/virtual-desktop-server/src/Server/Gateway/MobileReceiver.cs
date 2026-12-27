using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using Aasc.Streamer.BrowserMedia;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Config;

namespace VirtualDesktop.Server.Gateway;

/// <summary>手机分享由宿主用户主动启动，与桌面及转发入口完全隔离。临时本机网页只在第一次认证前存在。</summary>
internal static class MobileReceiver
{
    internal const string Page = "mobile-receiver.html";

    private static string Resource(string name)
    {
        using Stream data = typeof(MobileReceiver).Assembly.GetManifestResourceStream(name) ??
            throw new InvalidOperationException("viewer_missing");
        using StreamReader reader = new(data, Encoding.UTF8);
        return reader.ReadToEnd();
    }

    internal static async Task RunAsync(PrivateDirectory dir, Arguments options, CancellationToken cancel)
    {
        if (!IPAddress.TryParse(options.Get("lan-address"), out IPAddress? address) || !ServerConfig.Local(address) ||
            !OriginalNetwork.Assigned(address)) throw new InvalidDataException("private_address_required");
        int port = options.Number("lan-port", 38962);
        if (port is < 1024 or > 65535) throw new InvalidDataException("invalid_port");
        using var guard = dir.Lock("mobile.lock");
        using TcpListener local = new(IPAddress.Loopback, 0);
        using TcpListener lan = new(address, port);
        local.Start(4);
        lan.Start(8);
        byte[] access = RandomNumberGenerator.GetBytes(32);
        string html = Resource("MobileViewer.html").Replace("{{SHARING}}", Resource("MobileSharing.js"))
            .Replace("{{PORT}}", ((IPEndPoint)local.LocalEndpoint).Port.ToString())
            .Replace("{{NONCE}}", Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)))
            .Replace("{{ACCESS}}", Convert.ToHexStringLower(access))
            .Replace("{{ADDRESS}}", WebUtility.HtmlEncode(address.ToString())).Replace("{{LANPORT}}", port.ToString());
        dir.Write(Page, Encoding.UTF8.GetBytes(html));
        using CancellationTokenSource lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        lifetime.CancelAfter(TimeSpan.FromMinutes(2));
        int claimed = 0;
        bool Authorize(byte[] presented)
        {
            if (Volatile.Read(ref claimed) != 0 || !CryptographicOperations.FixedTimeEquals(presented, access) ||
                Interlocked.CompareExchange(ref claimed, 1, 0) != 0) return false;
            try
            {
                CryptographicOperations.ZeroMemory(access);
                dir.DeleteTemporaryFile(Page);
                lifetime.CancelAfter(Timeout.InfiniteTimeSpan);
                return true;
            }
            catch { lifetime.Cancel(); throw; }
        }

        try
        {
            Console.WriteLine("请在两分钟内用本机浏览器打开  " + Path.Combine(dir.FullPath, Page));
            Console.WriteLine("手机接收地址  " + lan.LocalEndpoint + "  仅本次有效，关闭接收页或按 Ctrl+C 停止。");
            MobileShareRoom room = new(Authorize, lifetime.Cancel);
            Task viewer = ListenAsync(local, true, room, lifetime.Token);
            Task sender = ListenAsync(lan, false, room, lifetime.Token);
            await Task.WhenAny(viewer, sender);
            lifetime.Cancel();
            await Task.WhenAll(viewer, sender);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(access);
            if (Volatile.Read(ref claimed) == 0) dir.DeleteTemporaryFile(Page);
        }
    }

    private static async Task ListenAsync(TcpListener listener, bool viewer, MobileShareRoom room, CancellationToken cancel)
    {
        List<Task> clients = [];
        try
        {
            while (!cancel.IsCancellationRequested)
            {
                TcpClient tcp = await listener.AcceptTcpClientAsync(cancel);
                clients.RemoveAll(t => t.IsCompleted);
                if (clients.Count >= 8) { tcp.Dispose(); continue; }
                clients.Add(ServeAsync(tcp, viewer, room, cancel));
            }
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        finally { await Task.WhenAll(clients); }
    }

    private static async Task ServeAsync(TcpClient tcp, bool viewer, MobileShareRoom room, CancellationToken cancel)
    {
        using (tcp)
        try
        {
            if (tcp.Client.RemoteEndPoint is not IPEndPoint remote || !ServerConfig.Local(remote.Address) ||
                viewer && !IPAddress.IsLoopback(remote.Address) || tcp.Client.LocalEndPoint is not IPEndPoint endpoint) return;
            tcp.NoDelay = true;
            using NetworkStream stream = tcp.GetStream();
            using CancellationTokenSource upgrade = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            upgrade.CancelAfter(TimeSpan.FromSeconds(5));
            await OriginalWebSocket.UpgradeMobile(stream, endpoint, viewer, upgrade.Token);
            using WebSocket socket = WebSocket.CreateFromStream(stream, true, null, Timeout.InfiniteTimeSpan);
            using CancellationTokenRegistration close = cancel.Register(socket.Abort);
            await room.ServeAsync(socket, viewer, cancel);
        }
        catch (Exception) { /* 邀请、口令和屏幕内容都不进入日志。单个连接错误不影响其他握手。 */ }
    }
}
