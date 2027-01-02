using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>原协议信令共用升级和分片边界。独立宿主还固定各入口实际允许的 Host。</summary>
internal static class OriginalWebSocket
{
    private static readonly UTF8Encoding Utf8=new(false,true);
    private static bool ValidHost(string host,IPAddress address,int port,X509Certificate2 certificate)
    {
        string literal=address.AddressFamily==AddressFamily.InterNetworkV6?"["+address+"]":address.ToString();
        if(string.Equals(host,literal+":"+port,StringComparison.OrdinalIgnoreCase))return true;
        // 反向信令可以使用证书 SAN 中的 DNS 名称，但不能放宽到任意 Host、通配符或 CN。
        if(!Uri.TryCreate("wss://"+host+"/",UriKind.Absolute,out var uri) || uri.HostNameType!=UriHostNameType.Dns || uri.Port!=port ||
           !string.Equals(host,uri.Host+":"+port,StringComparison.OrdinalIgnoreCase))return false;
        return certificate.MatchesHostname(uri.Host,allowWildcards:false,allowCommonName:false);
    }

    internal static Task Upgrade(SslStream stream,IPAddress address,int port,X509Certificate2 certificate,string allowedOrigin,CancellationToken cancel,string? expectedHost=null,Action? native=null)
        => UpgradeCore(stream,"GET /original HTTP/1.1",host=>ValidHost(host,address,port,certificate)&&
            (expectedHost==null||string.Equals(host,expectedHost,StringComparison.OrdinalIgnoreCase)),allowedOrigin,false,cancel,native);

#if VD_SERVER
    // 孤立的手机分享端口只接受 /session，不会进入原协议或桌面鉴权。
    internal static Task UpgradeMobile(NetworkStream stream,IPEndPoint endpoint,bool viewer,CancellationToken cancel)
        => UpgradeCore(stream,"GET /session HTTP/1.1",host=>string.Equals(host,endpoint.ToString(),StringComparison.OrdinalIgnoreCase),
            viewer?"null":"-",viewer,cancel);
    internal static Task UpgradePanel(NetworkStream stream,IPEndPoint endpoint,CancellationToken cancel)
        => UpgradeCore(stream,"GET /panel HTTP/1.1",host=>string.Equals(host,endpoint.ToString(),StringComparison.Ordinal),
            "null",true,cancel);
#endif
    private static async Task UpgradeCore(Stream stream,string request,Func<string,bool> validHost,string allowedOrigin,bool requireOrigin,CancellationToken cancel,Action? native=null)
    {
        var bytes=new List<byte>(1024);var one=new byte[1];
        while(bytes.Count<8192) {
            if(await stream.ReadAsync(one,cancel)==0)throw new IOException("incomplete_upgrade");bytes.Add(one[0]);
            int n=bytes.Count;if(n>=4 && bytes[n-4]==13 && bytes[n-3]==10 && bytes[n-2]==13 && bytes[n-1]==10)break;
        }
        if(bytes.Count>=8192)throw new InvalidDataException("invalid_upgrade");
        for(int i=0;i<bytes.Count;i++) {
            byte value=bytes[i];
            if(value>126 || (value<32 && value!=9 && value!=10 && value!=13) || (value==13 && (i+1>=bytes.Count || bytes[i+1]!=10)) || (value==10 && (i==0 || bytes[i-1]!=13)))throw new InvalidDataException("invalid_upgrade");
        }
        string[] lines=Encoding.ASCII.GetString(bytes.ToArray()).Split(new[]{"\r\n"},StringSplitOptions.None);
        if(lines.Length<3)throw new InvalidDataException("invalid_upgrade");
        if(native!=null && lines[0]=="GET /native HTTP/1.1")native();
        else if(lines[0]!=request)throw new InvalidDataException("invalid_upgrade");
        var headers=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(string line in lines.Skip(1)){
            if(line.Length==0)continue;int colon=line.IndexOf(':');
            if(colon<1 || !line.Substring(0,colon).All(c=>char.IsAsciiLetterOrDigit(c) || c=='-') || !headers.TryAdd(line.Substring(0,colon),line.Substring(colon+1).Trim()))throw new InvalidDataException("invalid_upgrade");
        }
        if(!headers.TryGetValue("Host",out var host) || !validHost(host) ||
           !headers.TryGetValue("Connection",out var connection) || !connection.Split(',').Any(v=>string.Equals(v.Trim(),"upgrade",StringComparison.OrdinalIgnoreCase)) ||
           !headers.TryGetValue("Upgrade",out var upgrade) || !string.Equals(upgrade,"websocket",StringComparison.OrdinalIgnoreCase) ||
           !headers.TryGetValue("Sec-WebSocket-Version",out var version) || version!="13" || !headers.TryGetValue("Sec-WebSocket-Key",out var key) ||
           headers.ContainsKey("Transfer-Encoding") || (headers.TryGetValue("Content-Length",out var length) && length!="0"))throw new InvalidDataException("invalid_upgrade");
        if(headers.TryGetValue("Origin",out var origin) ? allowedOrigin=="-" || origin!=allowedOrigin : requireOrigin)
            throw new InvalidDataException("origin_rejected");
        byte[] keyBytes=Convert.FromBase64String(key);if(keyBytes.Length!=16 || Convert.ToBase64String(keyBytes)!=key)throw new InvalidDataException("invalid_upgrade");
        string accept=Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
        byte[] response=Encoding.ASCII.GetBytes("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n");
        await stream.WriteAsync(response,cancel);await stream.FlushAsync(cancel);
    }

    internal static async Task<string> Receive(WebSocket socket,CancellationToken cancel)
    {
        using var stream=new MemoryStream();var bytes=new byte[8192];ValueWebSocketReceiveResult part;
        do {part=await socket.ReceiveAsync(bytes.AsMemory(),cancel);if(part.MessageType!=WebSocketMessageType.Text)throw new InvalidDataException("text_required");stream.Write(bytes,0,part.Count);if(stream.Length>131072)throw new InvalidDataException("message_too_large");}while(!part.EndOfMessage);
        return Utf8.GetString(stream.ToArray());
    }
    internal static Task Send(WebSocket socket,object message,SemaphoreSlim? gate,CancellationToken cancel)=>SendText(socket,JsonSerializer.Serialize(message),gate,cancel);
    internal static async Task SendText(WebSocket socket,string text,SemaphoreSlim? gate,CancellationToken cancel)
    {
        byte[] data=Encoding.UTF8.GetBytes(text);if(gate!=null)await gate.WaitAsync(cancel);
        try {await socket.SendAsync(data.AsMemory(),WebSocketMessageType.Text,true,cancel);}finally {gate?.Release();}
    }
}
