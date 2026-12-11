using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>将 Relay 认证路由作为有界字节流；流内仍由调用方建立独立 TLS。</summary>
internal sealed class RelayWebSocketStream : Stream
{
    private readonly ClientWebSocket socket;
    private readonly SemaphoreSlim reading=new(1,1),writing=new(1,1);
    private int disposed;
    private RelayWebSocketStream(ClientWebSocket socket){this.socket=socket;}
    public override bool CanRead=>Volatile.Read(ref disposed)==0;
    public override bool CanWrite=>Volatile.Read(ref disposed)==0;
    public override bool CanSeek=>false;
    public override long Length=>throw new NotSupportedException();
    public override long Position {get=>throw new NotSupportedException();set=>throw new NotSupportedException();}

    internal static async Task<RelayWebSocketStream> ConnectAsync(Uri directory,string relayFingerprint,X509Certificate2 certificate,string host,CancellationToken cancel)
    {
        host=host.Replace(":","",StringComparison.Ordinal).ToLowerInvariant();
        if(host.Length!=64 || !host.All(Uri.IsHexDigit))throw new ArgumentException("宿主设备证书指纹无效");
        if(directory.Scheme!="wss" || directory.AbsolutePath!="/devices" || directory.Query.Length!=0 || directory.Fragment.Length!=0 || directory.UserInfo.Length!=0)throw new ArgumentException("Relay 目录地址无效");
        Uri target=new UriBuilder(directory){Path="/rendezvous/controller"}.Uri;
        var socket=RelayDirectoryClient.CreateSocket(target,"/rendezvous/controller",relayFingerprint,certificate);
        try {
            await socket.ConnectAsync(target,cancel);
            await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="route.open",host}).AsMemory(),WebSocketMessageType.Text,true,cancel);
            using var message=await ReceiveHandshake(socket,cancel);
            if(message.RootElement.GetProperty("type").GetString()!="route.ready")throw new IOException("Relay 拒绝反向信令路由");
            return new RelayWebSocketStream(socket);
        } catch {socket.Abort();socket.Dispose();throw;}
    }

    private static async Task<JsonDocument> ReceiveHandshake(WebSocket socket,CancellationToken cancel)
    {
        using var data=new MemoryStream();var bytes=new byte[1024];ValueWebSocketReceiveResult part;
        do {part=await socket.ReceiveAsync(bytes.AsMemory(),cancel);if(part.MessageType!=WebSocketMessageType.Text || data.Length+part.Count>2048)throw new IOException("Relay 路由响应无效");data.Write(bytes,0,part.Count);}while(!part.EndOfMessage);
        return JsonDocument.Parse(data.ToArray());
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer,CancellationToken cancel=default)
    {
        if(buffer.Length==0)return 0;await reading.WaitAsync(cancel);
        try {
            while(true){var part=await socket.ReceiveAsync(buffer,cancel);if(part.MessageType==WebSocketMessageType.Close)return 0;if(part.MessageType!=WebSocketMessageType.Binary)throw new IOException("Relay 路由收到非二进制数据");if(part.Count>0)return part.Count;}
        } finally {reading.Release();}
    }
    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer,CancellationToken cancel=default)
    {
        await writing.WaitAsync(cancel);
        try {for(int offset=0;offset<buffer.Length;offset+=16384)await socket.SendAsync(buffer.Slice(offset,Math.Min(16384,buffer.Length-offset)),WebSocketMessageType.Binary,true,cancel);}
        finally {writing.Release();}
    }
    public override int Read(byte[] buffer,int offset,int count)=>ReadAsync(buffer.AsMemory(offset,count)).AsTask().GetAwaiter().GetResult();
    public override void Write(byte[] buffer,int offset,int count)=>WriteAsync(buffer.AsMemory(offset,count)).AsTask().GetAwaiter().GetResult();
    public override Task FlushAsync(CancellationToken cancel)=>Task.CompletedTask;
    public override void Flush(){}
    public override long Seek(long offset,SeekOrigin origin)=>throw new NotSupportedException();
    public override void SetLength(long value)=>throw new NotSupportedException();
    protected override void Dispose(bool disposing){if(disposing && Interlocked.Exchange(ref disposed,1)==0){socket.Abort();socket.Dispose();}base.Dispose(disposing);}
    public override ValueTask DisposeAsync(){Dispose();GC.SuppressFinalize(this);return ValueTask.CompletedTask;}
}
