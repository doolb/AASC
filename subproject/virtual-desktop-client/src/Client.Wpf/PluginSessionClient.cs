using System.IO;
using System.Net.WebSockets;
using System.Text.Json;

namespace VirtualDesktopClient;

/// <summary>直接使用插件 v2 会话；不加载原厂客户端程序集，也不启动外部解码进程。</summary>
internal sealed class PluginSessionClient : IAsyncDisposable
{
    private readonly ClientWebSocket socket = new();
    private readonly SemaphoreSlim send = new(1,1);
    private readonly CancellationTokenSource stop = new();
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Task? pump, heartbeat;
    public Action<ReadOnlyMemory<byte>>? Video;
    public Action<ReadOnlyMemory<byte>>? Audio;
    public Action<float,float>? Feedback;
    public Action<string>? Status;
    public Action<Exception>? Failed;
    public long BytesReceived { get; private set; }

    public async Task ConnectAsync(string address,int port,string token)
    {
        await socket.ConnectAsync(new UriBuilder("ws",address,port,"session").Uri,stop.Token);
        pump=ReceiveAsync();
        await SendAsync(new { type="session.authenticate",protocol=2,token });
        await ready.Task.WaitAsync(TimeSpan.FromSeconds(8),stop.Token);
        await SendAsync(new { type="video.start" });
        heartbeat=Task.Run(async()=>{
            try { while(!stop.IsCancellationRequested){await Task.Delay(5000,stop.Token);await SendAsync(new{type="session.ping"});} }
            catch(OperationCanceledException) { }
            catch(Exception ex) { if(!stop.IsCancellationRequested)Failed?.Invoke(ex); }
        });
    }

    public async Task SendAsync(object value)
    {
        var data=JsonSerializer.SerializeToUtf8Bytes(value);
        await send.WaitAsync(stop.Token);
        try { await socket.SendAsync(data,WebSocketMessageType.Text,true,stop.Token); }
        finally { send.Release(); }
    }

    private async Task ReceiveAsync()
    {
        var buffer=new byte[65536];
        try {
            while(!stop.IsCancellationRequested) {
                using var message=new MemoryStream();WebSocketReceiveResult part;
                do {
                    part=await socket.ReceiveAsync(new ArraySegment<byte>(buffer),stop.Token);
                    if(part.MessageType==WebSocketMessageType.Close)throw new IOException("插件连接已关闭");
                    if(message.Length+part.Count>32*1024*1024)throw new InvalidDataException("插件消息过大");
                    message.Write(buffer,0,part.Count);
                }while(!part.EndOfMessage);
                var bytes=message.ToArray();BytesReceived+=bytes.Length;
                if(part.MessageType==WebSocketMessageType.Binary) {
                    if(bytes.Length<1)continue;
                    var payload=bytes.AsMemory(1);
                    switch(bytes[0]) { case 1:Audio?.Invoke(payload);break;case 2:Video?.Invoke(payload);break; }
                    continue;
                }
                using var json=JsonDocument.Parse(bytes);var root=json.RootElement;
                switch(root.GetProperty("type").GetString()) {
                    case "session.ready":ready.TrySetResult();break;
                    case "session.error":case "operation.error":throw new IOException("插件返回："+root.GetProperty("error").GetString());
                    case "video.pending":Status?.Invoke("正在连接宿主视频…");break;
                    case "video.ready":Status?.Invoke("宿主视频已连接，使用 Windows 原生播放");break;
                    case "input.feedback":
                        var motors=root.GetProperty("data").GetString()!.Split(',');
                        if(motors.Length==2 && float.TryParse(motors[0],System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out float left)
                            && float.TryParse(motors[1],System.Globalization.NumberStyles.Float,System.Globalization.CultureInfo.InvariantCulture,out float right)
                            && float.IsFinite(left)&&float.IsFinite(right)&&left>=0&&left<=1&&right>=0&&right<=1)Feedback?.Invoke(left,right);
                        break;
                }
            }
        }catch(Exception ex) {
            ready.TrySetException(ex);
            if(!stop.IsCancellationRequested)Failed?.Invoke(ex);
        }
    }

    public async ValueTask DisposeAsync()
    {
        if(stop.IsCancellationRequested)return;
        try {
            using var timeout=new CancellationTokenSource(1500);
            if(socket.State==WebSocketState.Open) {
                await SendAsync(new{type="input.release"}).WaitAsync(timeout.Token);
                await SendAsync(new{type="video.stop"}).WaitAsync(timeout.Token);
            }
        }catch(Exception) { }
        stop.Cancel();socket.Abort();
        if(pump!=null)try{await pump;}catch(Exception){}
        if(heartbeat!=null)try{await heartbeat;}catch(Exception){}
        socket.Dispose();send.Dispose();stop.Dispose();
    }
}
