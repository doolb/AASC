using System.IO;
using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>直接使用插件 v2 会话；不加载原厂客户端程序集，也不启动外部解码进程。</summary>
internal partial class PluginSessionClient : IAsyncDisposable
{
    private WebSocket socket = new ClientWebSocket();
    private readonly SemaphoreSlim send = new(1,1);
    private readonly CancellationTokenSource stop = new();
    private readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource waiting=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<string> challengeReady=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private string? approvalId;
    private int approvalPolls;
    private Task? pump, heartbeat;
    internal Func<byte,ReadOnlyMemory<byte>,Task>? ExtraBinary { get; set; }
    public Action<ReadOnlyMemory<byte>>? Video { get; set; }
    public Action<ReadOnlyMemory<byte>>? Audio { get; set; }
    public Action<ReadOnlyMemory<byte>>? Snapshot { get; set; }
    public Action<ReadOnlyMemory<byte>>? ClipboardImage { get; set; }
    public Action<JsonElement>? Message { get; set; }
    public Action<float,float>? Feedback { get; set; }
    public Action<string>? Status { get; set; }
    public Action<Exception>? Failed { get; set; }
    // 握手成功不会因收到关闭帧而撤销。连接已关闭时，旧界面只能清理本地控件。
    internal bool Ready=>ready.Task.IsCompletedSuccessfully&&!stop.IsCancellationRequested&&socket.State==WebSocketState.Open;
    private long bytesReceived;
    public long BytesReceived => Interlocked.Read(ref bytesReceived);
    internal FileTransferClient? Files {get;private set;}
    private int disposing;
    private readonly ConcurrentDictionary<string,TaskCompletionSource> barriers=new();
    public JsonElement Capabilities { get; private set; }
    public string StunServer { get; private set; }="";

    // 明确输入的局域网地址和本机隧道端口必须连到同一宿主。Windows 系统代理可能没有
    // 配置内网例外，不能把明文插件凭据交给代理。公网办公的 mTLS / QUIC 另有独立连接。
    internal static bool LocalPluginTarget(string address)
    {
        if (!System.Net.IPAddress.TryParse(address, out System.Net.IPAddress? ip)) return false;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (System.Net.IPAddress.IsLoopback(ip) || ip.IsIPv6LinkLocal || ip.IsIPv6UniqueLocal) return true;
        return ip.GetAddressBytes() switch
        {
            [10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _] or [169, 254, _, _] => true,
            _ => false
        };
    }

    private Task ConnectSocketAsync(string address, int port, CancellationToken token)
    {
        ClientWebSocket client = (ClientWebSocket)socket;
        if (OperatingSystem.IsWindows() && LocalPluginTarget(address)) client.Options.Proxy = null;
        return client.ConnectAsync(new UriBuilder("ws", address, port, "session").Uri, token);
    }

    public async Task ConnectAsync(string address,int port,string token,bool startVideo=true)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        Status?.Invoke("正在建立插件连接…");
        try{await ConnectSocketAsync(address, port, timeout.Token);}
        catch(OperationCanceledException)when(!stop.IsCancellationRequested){throw new TimeoutException("连接插件端口超时");}
        Status?.Invoke("已连接插件端口，正在等待认证…");
        pump=ReceiveAsync();
        await SendAsync(new { type="session.authenticate",protocol=2,token });
        try{
            await Task.WhenAny(ready.Task,waiting.Task).WaitAsync(TimeSpan.FromSeconds(8),stop.Token);
            await ready.Task.WaitAsync(TimeSpan.FromSeconds(35),stop.Token);
        }catch(TimeoutException){throw new TimeoutException(waiting.Task.IsCompleted?"宿主未及时确认，请重新申请":"等待插件认证结果超时");}
        if(startVideo)await SendAsync(new { type="video.start" });
        StartHeartbeat();
    }

    private void StartHeartbeat()
    {
        heartbeat=Task.Run(async()=>{
            try {
                while(Ready){
                    await Task.Delay(5000,stop.Token);
                    if(Ready)await SendAsync(new{type="session.ping"});
                }
            }
            catch(OperationCanceledException) { }
            catch(Exception ex) { if(!stop.IsCancellationRequested&&ready.Task.IsCompletedSuccessfully)Failed?.Invoke(ex); }
        });
    }

    /// <summary>使用 Relay 短期细粒度凭证建立插件 v2 会话，凭证由调用方按挑战动态签发、仅驻留内存不落盘。</summary>
    public async Task ConnectWithRelayGrantAsync(string address,int port,Func<string,CancellationToken,Task<string>> obtainGrant,bool startVideo=true)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        Status?.Invoke("正在建立插件连接并申请挑战…");
        try{await ConnectSocketAsync(address, port, timeout.Token);}
        catch(OperationCanceledException)when(!stop.IsCancellationRequested){throw new TimeoutException("连接插件端口超时");}
        pump=ReceiveAsync();
        await SendAsync(new{type="session.challenge",protocol=2});
        string challenge;
        try{challenge=await challengeReady.Task.WaitAsync(TimeSpan.FromSeconds(5),stop.Token);}
        catch(TimeoutException){throw new TimeoutException("等待宿主认证挑战超时");}
        string grantToken=await obtainGrant(challenge,stop.Token);
        await SendAsync(new{type="session.authenticate",protocol=2,kind="relay.grant",token=grantToken});
        try{
            await Task.WhenAny(ready.Task,waiting.Task).WaitAsync(TimeSpan.FromSeconds(8),stop.Token);
            await ready.Task.WaitAsync(TimeSpan.FromSeconds(35),stop.Token);
        }catch(TimeoutException){throw new TimeoutException(waiting.Task.IsCompleted?"宿主未及时确认，请重新申请":"等待插件认证结果超时");}
        if(startVideo)await SendAsync(new{type="video.start"});
        StartHeartbeat();
    }

    public async Task SendAsync(object value)
    {
        var data=JsonSerializer.SerializeToUtf8Bytes(value);
        await SendFrameAsync(data,WebSocketMessageType.Text);
    }

    public async Task SendBinaryAsync(byte kind,ReadOnlyMemory<byte> payload)
    {
        var framed=new byte[payload.Length+1];
        framed[0]=kind;
        payload.Span.CopyTo(framed.AsSpan(1));
        await SendFrameAsync(framed,WebSocketMessageType.Binary);
    }

    private async Task SendFrameAsync(ReadOnlyMemory<byte> frame,WebSocketMessageType type)
    {
        await send.WaitAsync(stop.Token);
        try {
            // 排队期间对端可能已请求关闭。握手也经过这里，须检查传输状态而不依赖业务就绪。
            if(socket.State!=WebSocketState.Open)throw new IOException("插件连接已关闭");
            await socket.SendAsync(frame,type,true,stop.Token);
        }
        finally { send.Release(); }
    }

    public virtual async Task StopMediaAsync()
    {
        // 服务端串行处理停止与心跳；回执到达后，前序媒体租约已经释放。
        await SendAsync(new{type="video.stop"});await SendAsync(new{type="audio.stop"});
        string id="native-sync-"+Guid.NewGuid().ToString("N");var barrier=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);barriers[id]=barrier;
        try{await SendAsync(new{type="session.ping",id});await barrier.Task.WaitAsync(TimeSpan.FromSeconds(12),stop.Token);}
        finally{barriers.TryRemove(id,out _);}
    }

    // 插件 v2 的媒体类型与四路原协议分开，未识别的数据不进入解码器。
    protected virtual void ReceiveBinary(byte kind, ReadOnlyMemory<byte> payload)
    {
        switch (kind)
        {
            case 1: Audio?.Invoke(payload); break;
            case 2: Video?.Invoke(payload); break;
            case 3: Snapshot?.Invoke(payload); break;
            case 4: ClipboardImage?.Invoke(payload); break;
        }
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
                var bytes=message.ToArray();Interlocked.Add(ref bytesReceived,bytes.Length);
                if(part.MessageType==WebSocketMessageType.Binary) {
                    if(bytes.Length<1||!ready.Task.IsCompletedSuccessfully)continue;
                    var payload=bytes.AsMemory(1);
                    if (bytes[0] > 4 && ExtraBinary is { } receive) await receive(bytes[0], payload).ConfigureAwait(false);
                    else ReceiveBinary(bytes[0], payload);
                    continue;
                }
                using var json=JsonDocument.Parse(bytes);var root=json.RootElement;
                if(!ready.Task.IsCompleted&&root.GetProperty("type").GetString()=="session.challenge.ready"){
                    string? challenge=root.TryGetProperty("data",out var challengeEl)&&challengeEl.ValueKind==JsonValueKind.String?challengeEl.GetString():null;
                    if(string.IsNullOrEmpty(challenge)||challenge!.Length!=43)throw new InvalidDataException("无效认证挑战");
                    challengeReady.TrySetResult(challenge);
                    continue;
                }
                if(!ready.Task.IsCompleted&&root.GetProperty("type").GetString()=="session.pending"){
                    string? id=root.GetProperty("id").GetString();
                    if(!Guid.TryParseExact(id,"N",out _)||approvalId!=null&&approvalId!=id||++approvalPolls>80)
                        throw new InvalidDataException("无效协助申请");
                    approvalId=id;
                    if(waiting.TrySetResult())Status?.Invoke("正在等待宿主同意，30 秒内可取消");
                    await SendAsync(new{type="assist.wait",id});
                    continue;
                }
                if(!ready.Task.IsCompletedSuccessfully&&root.GetProperty("type").GetString() is not ("session.ready" or "session.error"))continue;
                if(root.TryGetProperty("type",out var kind)&&kind.GetString()=="config.current" &&
                    (!root.TryGetProperty("scope",out var scope)||scope.ValueKind==JsonValueKind.Null||scope.GetString()=="network.ice") &&
                    root.TryGetProperty("data",out var configData)&&configData.ValueKind==JsonValueKind.String) {
                    using var config=JsonDocument.Parse(configData.GetString()??"{}");
                    if(config.RootElement.TryGetProperty("stunServer",out var stun)&&stun.ValueKind==JsonValueKind.String)StunServer=stun.GetString()??"";
                }
                if(Files?.Receive(root)==true)continue;
                if(kind.GetString()=="session.ready"){
                    if(ready.Task.IsCompleted)throw new InvalidDataException("重复的插件认证回执");
                    Capabilities=root.Clone();
                    Files=new FileTransferClient(Capabilities,SendAsync);
                }
                // JsonDocument离开本次循环即释放；界面回调可异步切回主线程，必须传递独立快照。
                Message?.Invoke(root.Clone());
                switch(root.GetProperty("type").GetString()) {
                    case "session.pong":if(root.TryGetProperty("id",out var id)&&id.GetString() is {} key&&barriers.TryRemove(key,out var barrier))barrier.TrySetResult();break;
                    case "session.ready":ready.TrySetResult();break;
                    case "session.error":throw new IOException(root.GetProperty("error").GetString() switch{
                        "monitor_busy"=>"宿主正在使用临时副屏，请在该会话结束后重试",
                        "assistance_release_failed"=>"旧连接未能释放操作，本次接管已拒绝",
                        "assistance_offline"=>"宿主未开启协助或接待页已离开前台",
                        "assistance_denied"=>"宿主拒绝了本次协助申请","assistance_timeout"=>"协助确认超时，请重新申请",
                        "assistance_cancelled"=>"协助已取消","assistance_busy"=>"宿主正在接受其他协助，请稍后重试",
                        "unauthorized"=>"认证未通过，请检查令牌和授权有效期",_=>"插件未能建立会话"
                    });
                    case "operation.error":if(root.TryGetProperty("id",out var operationId)&&operationId.GetString()?.StartsWith("quick-",StringComparison.Ordinal)==true)break;Status?.Invoke("操作失败："+root.GetProperty("error").GetString());break;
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
            Files?.Stop();
            ready.TrySetException(ex);
            // 对端关闭后不会再收到停止媒体的心跳回执，立即唤醒等待者，避免断线重连多等 12 秒。
            foreach(var barrier in barriers.Values)barrier.TrySetException(ex);
            if(!stop.IsCancellationRequested&&ready.Task.IsCompletedSuccessfully)Failed?.Invoke(ex);
        }
    }

    public virtual async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposing,1)!=0)return;
        Files?.Stop();
        try {
            using var timeout=new CancellationTokenSource(1500);
            if(Ready) {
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
