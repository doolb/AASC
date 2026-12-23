using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class SessionSecurityChecks
{
    private static void Require(bool value){if(!value)throw new InvalidOperationException("会话安全工具检查未通过");}
    internal static async Task Run()
    {
        JsonElement sent=default;
        // 重负载下 JIT 和首次 JSON 初始化可能长于 90ms。正常应答留足时间，丢包则等真实超时通知。
        var expired=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        bool watching=false;
        SessionSecurityClient? client=null;
        client=new SessionSecurityClient(o=>{sent=JsonSerializer.SerializeToElement(o);return Task.CompletedTask;},
            ()=>{if(watching&&client?.Busy==false)expired.TrySetResult();},2000);
        var caps=JsonSerializer.SerializeToElement(new{assisted=true,workstationLock=true,endpointMute=true});
        client.Bind(JsonSerializer.SerializeToElement(new{assisted=false,workstationLock=true,endpointMute=true}));
        Require(!client.Enabled);
        client.Bind(caps);
        await client.RunAsync("lock",_=>Task.FromResult(true));
        Require(sent.ValueKind==JsonValueKind.Undefined&&!client.AllowLock);
        string state=JsonSerializer.Serialize(new{outcome="current",armed=false,locked=false,muted=false,owned=false,busy=false});
        await client.RunAsync("status",_=>Task.FromResult(true));
        var reply=JsonSerializer.SerializeToElement(new{type="security.current",id=sent.GetProperty("id").GetString(),data=state});
        Require(client.Receive(reply)&&client.AllowLock&&client.AllowMute);
        await client.RunAsync("lock",_=>Task.FromResult(false));
        Require(!client.Busy&&sent.GetProperty("type").GetString()=="security.status");
        watching=true;
        await client.RunAsync("mute",_=>Task.FromResult(true));
        Require(sent.GetProperty("type").GetString()=="security.mute");
        await expired.Task.WaitAsync(TimeSpan.FromSeconds(10));
        watching=false;
        Require(!client.AllowMute&&!client.AllowArm&&client.Note.Contains("刷新"));
        client.Bind(default);client.Bind(caps);
        Require(client.Receive(reply)&&!client.AllowLock&&!client.AllowMute&&!client.ArmOn);
        // 传输层的发送任务完成可以晚于应答，上一请求的异常不能清除同一连接内下一次查询。
        var delayed=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int sequence=0;
        var late=new SessionSecurityClient(o=>{
            sent=JsonSerializer.SerializeToElement(o);return ++sequence==1?delayed.Task:Task.CompletedTask;
        },()=>{},3000);
        late.Bind(caps);
        var first=late.RunAsync("status",_=>Task.FromResult(true));
        JsonElement Current()=>JsonSerializer.SerializeToElement(new{type="security.current",id=sent.GetProperty("id").GetString(),data=reply.GetProperty("data").GetString()});
        Require(late.Receive(Current())&&!late.Busy);
        await late.RunAsync("status",_=>Task.FromResult(true));
        delayed.SetException(new IOException());await first;
        Require(late.Busy&&late.Receive(Current())&&late.AllowMute&&!late.Busy);
        Console.WriteLine("工作站工具无许可、取消、超时重查及换端回执隔离通过");
    }
    internal static async Task Interop()
    {
        using var doc=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
        var data=doc.RootElement;
        using var limit=new CancellationTokenSource(35000);
        var inbox=System.Threading.Channels.Channel.CreateUnbounded<JsonElement>();
        await using var session=new PluginSessionClient();
        session.Message=e=>inbox.Writer.TryWrite(e);
        await session.ConnectAsync("127.0.0.1",data.GetProperty("port").GetInt32(),data.GetProperty("ticket").GetString()!,false);
        var client=new SessionSecurityClient(session.SendAsync,()=>{});
        client.Bind(session.Capabilities);
        async Task Command(string key){
            await client.RunAsync(key,_=>Task.FromResult(true));
            while(client.Busy)client.Receive(await inbox.Reader.ReadAsync(limit.Token));
        }
        await Command("status");Require(client.AllowLock&&client.AllowMute&&!client.ArmOn&&!client.OwnMute);
        await Command("arm");Require(client.ArmOn);
        await Command("arm");Require(!client.ArmOn);
        await Command("mute");Require(client.OwnMute);
        await Command("mute");Require(!client.OwnMute&&client.AllowMute);
        await Command("mute");Require(client.OwnMute);
        // 不主动恢复，下一条连接需读到服务端已恢复。
        Console.WriteLine("VD_SECURITY_NATIVE OK");
    }
}
