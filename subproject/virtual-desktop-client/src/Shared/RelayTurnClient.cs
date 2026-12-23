using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

/// <summary>只向已固定证书的信令服务申请当前配对所需的临时 TURN 凭证。</summary>
internal static class RelayTurnClient
{
    internal static async Task<RTCIceServer> RequestAsync(Uri relay,string fingerprint,X509Certificate2 certificate,string peer,CancellationToken cancel,bool tcp=false,Action<bool>? fallback=null)
    {
        if(!RelayDirectoryClient.TryExtractBasePath(relay,"/devices",out string basePath)&&
            !RelayDirectoryClient.TryExtractBasePath(relay,"/rendezvous/host",out basePath))
            throw new ArgumentException("中转目录地址无效");
        var builder=new UriBuilder(relay){Path=basePath+"/rendezvous/ice"};
        if(relay.IsDefaultPort)builder.Port=-1;
        var target=builder.Uri;
        using var socket=RelayDirectoryClient.CreateSocket(target,"/rendezvous/ice",fingerprint,certificate);
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromSeconds(6));
        await socket.ConnectAsync(target,deadline.Token);
        await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="turn.request",peer,tcp}).AsMemory(),WebSocketMessageType.Text,true,deadline.Token);
        var buffer=new byte[2048];
        int length=0;
        ValueWebSocketReceiveResult part;
        do {
            if(length==buffer.Length)throw new IOException("中转服务响应过长");
            part=await socket.ReceiveAsync(buffer.AsMemory(length),deadline.Token);
            if(part.MessageType!=WebSocketMessageType.Text)throw new IOException("中转服务未授权");
            length+=part.Count;
        } while(!part.EndOfMessage);
        return Parse(buffer.AsMemory(0,length),tcp,fallback);
    }

    internal static RTCIceServer Parse(ReadOnlyMemory<byte> bytes,bool tcp=false,Action<bool>? fallback=null)
    {
        using var doc=JsonDocument.Parse(bytes);
        var root=doc.RootElement;
        if(root.GetProperty("type").GetString()!="turn.ready")throw new IOException("当前配对没有可用中转授权");
        var url=root.GetProperty("url").GetString()??"";
        var user=root.GetProperty("username").GetString()??"";
        var password=root.GetProperty("credential").GetString()??"";
        long expiry=root.GetProperty("expiresAt").GetInt64();
        long remaining=expiry-DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        if(!url.StartsWith("turn:",StringComparison.Ordinal)||!Uri.TryCreate("http://"+url[5..],UriKind.Absolute,out var parsed)||
            parsed.UserInfo.Length!=0||parsed.AbsolutePath!="/"||parsed.Port<1||parsed.Fragment.Length!=0||
            parsed.Query is not ("?transport=tcp" or "?transport=udp")||remaining is <30 or >3660||
            !user.StartsWith(expiry.ToString(System.Globalization.CultureInfo.InvariantCulture)+":",StringComparison.Ordinal)||
            user.Length>100||password.Length is <16 or >128)throw new IOException("中转凭证格式或有效期异常");
        if(tcp && parsed.Query!="?transport=tcp")throw new IOException("中转方式与请求不符");
        fallback?.Invoke(parsed.Query=="?transport=udp"&&root.TryGetProperty("tcpFallback",out var enabled)&&enabled.ValueKind==JsonValueKind.True);
        return new RTCIceServer{urls=url,username=user,credential=password};
    }
}
