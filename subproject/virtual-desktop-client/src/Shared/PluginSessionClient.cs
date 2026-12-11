using System.IO;
using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>直接使用插件 v2 会话；不加载原厂客户端程序集，也不启动外部解码进程。</summary>
internal sealed class PluginSessionClient : IAsyncDisposable
{
    private readonly ClientWebSocket socket = new();
    private readonly SemaphoreSlim send = new(1,1);
    private readonly CancellationTokenSource stop = new();
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Task? pump, heartbeat;
    public Action<ReadOnlyMemory<byte>>? Video { get; set; }
    public Action<ReadOnlyMemory<byte>>? Audio { get; set; }
    public Action<ReadOnlyMemory<byte>>? Snapshot { get; set; }
    public Action<ReadOnlyMemory<byte>>? ClipboardImage { get; set; }
    public Action<JsonElement>? Message { get; set; }
    public Action<float,float>? Feedback { get; set; }
    public Action<string>? Status { get; set; }
    public Action<Exception>? Failed { get; set; }
    public long BytesReceived { get; private set; }
    private int disposing;
    private readonly ConcurrentDictionary<string,TaskCompletionSource> barriers=new();
    public JsonElement Capabilities { get; private set; }
    public string StunServer { get; private set; }="";

    public async Task ConnectAsync(string address,int port,string token,bool startVideo=true)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        await socket.ConnectAsync(new UriBuilder("ws",address,port,"session").Uri,timeout.Token);
        pump=ReceiveAsync();
        await SendAsync(new { type="session.authenticate",protocol=2,token });
        await ready.Task.WaitAsync(TimeSpan.FromSeconds(8),stop.Token);
        if(startVideo)await SendAsync(new { type="video.start" });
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

    public async Task SendBinaryAsync(byte kind,ReadOnlyMemory<byte> payload)
    {
        var framed=new byte[payload.Length+1];
        framed[0]=kind;
        payload.Span.CopyTo(framed.AsSpan(1));
        await send.WaitAsync(stop.Token);
        try { await socket.SendAsync(framed,WebSocketMessageType.Binary,true,stop.Token); }
        finally { send.Release(); }
    }

    public async Task StopMediaAsync()
    {
        // 服务端串行处理停止与心跳；回执到达后，前序媒体租约已经释放。
        await SendAsync(new{type="video.stop"});await SendAsync(new{type="audio.stop"});
        string id="native-sync-"+Guid.NewGuid().ToString("N");var barrier=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);barriers[id]=barrier;
        try{await SendAsync(new{type="session.ping",id});await barrier.Task.WaitAsync(TimeSpan.FromSeconds(12),stop.Token);}
        finally{barriers.TryRemove(id,out _);}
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
                    switch(bytes[0]) { case 1:Audio?.Invoke(payload);break;case 2:Video?.Invoke(payload);break;case 3:Snapshot?.Invoke(payload);break;case 4:ClipboardImage?.Invoke(payload);break; }
                    continue;
                }
                using var json=JsonDocument.Parse(bytes);var root=json.RootElement;
                if(root.TryGetProperty("type",out var kind)&&kind.GetString()=="config.current" &&
                    (!root.TryGetProperty("scope",out var scope)||scope.ValueKind==JsonValueKind.Null||scope.GetString()=="network.ice") &&
                    root.TryGetProperty("data",out var configData)&&configData.ValueKind==JsonValueKind.String) {
                    using var config=JsonDocument.Parse(configData.GetString()??"{}");
                    if(config.RootElement.TryGetProperty("stunServer",out var stun)&&stun.ValueKind==JsonValueKind.String)StunServer=stun.GetString()??"";
                }
                // JsonDocument离开本次循环即释放；界面回调可异步切回主线程，必须传递独立快照。
                Message?.Invoke(root.Clone());
                switch(root.GetProperty("type").GetString()) {
                    case "session.pong":if(root.TryGetProperty("id",out var id)&&id.GetString() is {} key&&barriers.TryRemove(key,out var barrier))barrier.TrySetResult();break;
                    case "session.ready":Capabilities=root.Clone();ready.TrySetResult();break;
                    case "session.error":throw new IOException("插件返回："+root.GetProperty("error").GetString());
                    case "operation.error":Status?.Invoke("操作失败："+root.GetProperty("error").GetString());break;
                    case "video.pending":Status?.Invoke("正在连接宿主视频…");break;
                    case "video.ready":Status?.Invoke("宿主视频已连接，使用原生播放");break;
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
        if(Interlocked.Exchange(ref disposing,1)!=0)return;
        try {
            using var timeout=new CancellationTokenSource(1500);
            if(socket.State==WebSocketState.Open) {
                await SendAsync(new{type="input.release"}).WaitAsync(timeout.Token);
                await SendAsync(new{type="video.stop"}).WaitAsync(timeout.Token);
                await SendAsync(new{type="audio.stop"}).WaitAsync(timeout.Token);
            }
        }catch(Exception) { }
        stop.Cancel();socket.Abort();
        if(pump!=null)try{await pump;}catch(Exception){}
        if(heartbeat!=null)try{await heartbeat;}catch(Exception){}
        socket.Dispose();send.Dispose();stop.Dispose();
    }
}
