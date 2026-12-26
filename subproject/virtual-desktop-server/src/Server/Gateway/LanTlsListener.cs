using System.Net;
using System.Net.Sockets;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Config;

namespace VirtualDesktop.Server.Gateway;

internal enum Entry { Pins, RelayGrant, Reverse }

/// <summary>入口模式由本机监听器固定，不能由回环来源、HTTP 头或控制端声明选择。</summary>
internal sealed class LanTlsListener : IDisposable
{
    private readonly TcpListener listener;
    internal Entry Mode { get; }
    internal IPEndPoint Endpoint { get; }
    internal string Authority { get; }

    internal LanTlsListener(ServerConfig config, bool reverse)
    {
        Mode = reverse ? Entry.Reverse : config.Lan.Auth == "pins" ? Entry.Pins : Entry.RelayGrant;
        IPAddress ip = reverse ? IPAddress.Loopback : IPAddress.Parse(config.Lan.Address);
        if (!ServerConfig.Local(ip) || !OriginalNetwork.Assigned(ip)) throw new InvalidDataException("unassigned_address");
        Endpoint = new(ip, reverse ? config.GatewayPort : config.Lan.Port);
        Authority = reverse ? $"{config.GatewayName}:{Endpoint.Port}" : Endpoint.ToString();
        listener = new TcpListener(Endpoint);
        try { listener.Start(16); }
        catch { listener.Dispose(); throw; }
    }

    internal async Task AcceptAsync(Func<LanTlsListener, TcpClient, CancellationToken, Task> serve, CancellationToken cancel)
    {
        // 每个入口至多同时持有 8 条连接（包括已认证的最多 4 个会话）。
        // 慢握手既不能无限堆积，也不能耗尽独立反向入口的握手名额。
        using CancellationTokenSource lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        List<Task> connections = [];
        try
        {
            while (!cancel.IsCancellationRequested)
            {
                TcpClient? tcp = null;
                try
                {
                    tcp = await listener.AcceptTcpClientAsync(cancel);
                    connections.RemoveAll(task => task.IsCompleted);
                    if (connections.Count >= 8 || tcp.Client.RemoteEndPoint is not IPEndPoint remote ||
                        !ServerConfig.Local(remote.Address) || (Mode == Entry.Reverse && !IPAddress.IsLoopback(remote.Address)))
                        continue;
                    connections.Add(serve(this, tcp, lifetime.Token));
                    tcp = null; // 已移交给会话，连接结束时由 ServeAsync 释放。
                }
                catch (SocketException error) when (error.SocketErrorCode is SocketError.ConnectionAborted
                    or SocketError.ConnectionReset or SocketError.NotConnected)
                {
                    // 对端可能在进入系统队列后、读取地址前断开，仅回收这一条连接。
                }
                finally { tcp?.Dispose(); }
            }
        }
        finally
        {
            listener.Stop();
            lifetime.Cancel();
            await Task.WhenAll(connections);
        }
    }

    public void Dispose() => listener.Dispose();
}
