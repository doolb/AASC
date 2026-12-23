using System.IO;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Sessions;

// 只在当前授权插件会话中保留一次待决申请。回执在此消费，避免票据进入通用 UI、诊断与历史记录。
internal sealed class MediaRouteClient(PluginSessionClient client)
{
    private sealed class Request
    {
        internal readonly string Id="relay-"+Guid.NewGuid().ToString("N");
        internal readonly TaskCompletionSource<MediaRelayInfo> Reply=new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
    private Request? pending;
    internal string[] Modes(string requested)
    {
        if(requested=="direct")return ["direct"];
        if(!client.Ready||!ClientUi.Capability(client.Capabilities,"mediaTurn"))
            throw new InvalidOperationException("当前宿主没有授权 WebRTC 中转");
        bool tcp=ClientUi.Capability(client.Capabilities,"mediaTurnTcp");
        return requested switch{
            "auto" when tcp=>["direct","udp","tcp"],
            "auto"=>["direct","udp"],
            "udp"=>["udp"],
            "tcp" when tcp=>["tcp"],
            _=>throw new InvalidOperationException("不可用的中转方式")
        };
    }
    internal async Task<MediaRelayInfo> ReserveAsync(string kind,CancellationToken cancel)
    {
        var request=new Request();
        if(Interlocked.CompareExchange(ref pending,request,null)!=null)throw new InvalidOperationException("正在申请中转");
        try{
            cancel.ThrowIfCancellationRequested();
            await client.SendAsync(new{type="rtc.turn",id=request.Id,kind});
            var result=await request.Reply.Task.WaitAsync(TimeSpan.FromSeconds(8),cancel);
            return result.Valid(kind)?result:throw new IOException("宿主返回的中转信息无效或已过期");
        }catch(TimeoutException){throw new TimeoutException("申请媒体中转超时");}
        finally{Interlocked.CompareExchange(ref pending,null,request);}
    }
    internal bool Receive(JsonElement message)
    {
        if(!message.TryGetProperty("id",out var value)||value.ValueKind!=JsonValueKind.String||
            value.GetString() is not {} id||!id.StartsWith("relay-",StringComparison.Ordinal))return false;
        var request=Volatile.Read(ref pending);
        if(request==null||request.Id!=id)return true;
        try{
            if(message.GetProperty("type").GetString()=="rtc.turn.ready"&&message.TryGetProperty("data",out var data)
               &&data.ValueKind==JsonValueKind.String&&data.GetString() is {Length:<2048} json&&JsonSerializer.Deserialize<MediaRelayInfo>(json) is {} result)
                request.Reply.TrySetResult(result);
            else{
                bool frequent=message.TryGetProperty("error",out var key)&&key.ValueKind==JsonValueKind.String&&key.GetString()=="turn_frequent";
                request.Reply.TrySetException(new IOException(frequent?"同一路径至少间隔 10 秒再申请":"宿主拒绝媒体中转，请检查配置和授权"));
            }
        }catch(JsonException){request.Reply.TrySetException(new IOException("宿主返回的中转信息格式无效"));}
        return true;
    }
}
