using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    // 在签发凭证和提交认证之间撤权，此时服务端仍阻塞在读取 gateway.authenticate。
    // 只有先订阅再发出 challenge 才能在不等客户端回包的情况下立即结束等待。
    private static async Task RevokeDuringAuthAsync(Fixture relay, OriginalTunnelOptions lan, CancellationToken cancel)
    {
        using ClientWebSocket socket = await OpenAsync(lan, cancel);
        using JsonDocument challenge = JsonDocument.Parse(await OriginalWebSocket.Receive(socket, cancel));
        JsonElement root = challenge.RootElement;
        _ = await RelayDirectoryClient.GrantAsync(relay.Devices, relay.Pin, relay.Controller,
            lan.HostId, root.GetProperty("challenge").GetString()!, cancel);
        _ = await RelayDirectoryClient.GrantPluginAsync(relay.Devices, relay.Pin, relay.Controller,
            lan.HostId, root.GetProperty("forwardChallenge").GetString()!, cancel);
        await relay.PermissionAsync(lan.HostId, ["media"], cancel);
        try
        {
            WebSocketReceiveResult result = await socket.ReceiveAsync(new ArraySegment<byte>(new byte[4096]), cancel)
                .WaitAsync(TimeSpan.FromSeconds(4), cancel);
            Check(result.MessageType == WebSocketMessageType.Close, "鉴权期间撤权后不得继续协商");
        }
        catch (WebSocketException) { /* 撤权会使服务端直接中断读取和底层连接。 */ }
        await relay.PermissionAsync(lan.HostId, ["port.forward"], cancel);
        Console.WriteLine("通过  R4 签发后、认证前撤权会中止等待中的 WSS");
    }

    // 第二台临时宿主使用静态 LAN 和反向入口。故意让同一控制端只有 LAN 的转发权限，
    // 确认一个入口的白名单不能作用于另一个入口，目录停止和重连也不影响离线连接。
    private static async Task StaticAlongsideRelayAsync(Fixture relay, string folder, CancellationToken cancel)
    {
        using PrivateDirectory dir = new(folder);
        ServerConfig saved = ServerConfig.Load(dir);
        int gatewayPort = FreeTcpPort();
        int lanPort = gatewayPort;
        while (IPAddress.IsLoopback(Lan) && lanPort == gatewayPort) lanPort = FreeTcpPort();
        ServerConfig config = saved with
        {
            GatewayPort = gatewayPort,
            Lan = new() { Enabled = true, Address = Lan.ToString(), Port = lanPort, AllowedControllerPins = [relay.ControllerId] }
        };
        config.Save(dir);
        using X509Certificate2 gateway = new Identities(dir).Gateway(config.GatewayName);
        string id = config.Relay.HostId, pin = Identities.Fingerprint(gateway);
        await relay.PermissionAsync(id, ["media"], cancel);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token);
        try
        {
            if (service.IsCompleted) await service;
            RelayDevice online = await relay.OnlineAsync(id, cancel);
            OriginalTunnelOptions lan = new(new UriBuilder("wss", Lan.ToString(), lanPort, "/original").Uri,
                pin, relay.Controller, null, "", "", "") { ForwardOnly = true };
            OriginalTunnelOptions reverse = new(new UriBuilder("wss", config.GatewayName, gatewayPort, "/original").Uri,
                pin, relay.Controller, relay.Devices, relay.Pin, id, "", true) { ForwardOnly = true };
            // 控制端显式选择了目录模式时，即使同一张证书也在静态名单上，仍不能接受免挑战首帧。
            try
            {
                await using OriginalTunnelClient mismatch = await OriginalTunnelClient.ConnectAsync(
                    lan with { Relay = relay.Devices, RelayFingerprint = relay.Pin, HostId = id }, _ => { }, cancel);
                throw new InvalidOperationException("使用目录授权的连接降级为静态信任");
            }
            catch (IOException error) when (error.Message.Contains("目录授权")) { }
            await using OriginalTunnelClient tunnel = await OriginalTunnelClient.ConnectAsync(lan, _ => { }, cancel);
            using LivePair live = new();
            await live.OpenAsync(tunnel, cancel);
            await live.PingAsync(cancel);
            await DenyScopeAsync(reverse, cancel);
            Check((await relay.CommandAsync("offline", cancel)).GetProperty("ok").GetBoolean(), "停止测试目录");
            await live.PingAsync(cancel);
            await using (OriginalTunnelClient offline = await OriginalTunnelClient.ConnectAsync(lan, _ => { }, cancel))
                await EchoAsync(offline, cancel);
            Check((await relay.CommandAsync("online", cancel)).GetProperty("ok").GetBoolean(), "重新启动测试目录");
            Check((await relay.OnlineAsync(id, cancel)).Gateway == online.Gateway, "反向重连时身份不变");
            await live.PingAsync(cancel);
            Console.WriteLine("通过  L3 入口授权隔离，Relay 停机期间静态 LAN 可保留现有连接、建立新连接");
        }
        finally { running.Cancel(); await service.WaitAsync(TimeSpan.FromSeconds(15)); }
    }
}
