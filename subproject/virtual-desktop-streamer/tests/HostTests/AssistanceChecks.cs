using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class MediaChecks
{
    private static async Task CheckAssistance(string data,int port,string management,Action<bool,string> check)
    {
        // 可控单调时钟覆盖 30 秒超时与可见租约，不需要改变操作系统时间。
        check(RemoteGamepadPlugin.ShareableText("  vdm1."+new string('a',43)+"\n")==""&&
            RemoteGamepadPlugin.ShareableText("普通文本")=="普通文本","共享邀请不进入剪贴板回传");
        long clock=0;
        var test=new Assistance(()=>clock);
        var owner=new AssistedPeer(RemoteAccess.Administrator,true,()=>{});
        var observer=new AssistedPeer(RemoteAccess.Local,false,()=>{});
        bool stopped=false;
        var approved=new RemoteAccess(new RemoteAccessProfile{Id="guest",RequireConsent=true,Allow=new[]{"input"}});
        var participant=new AssistedPeer(approved,false,()=>stopped=true);
        test.Begin(owner);test.Begin(observer);
        check(test.Act(observer,"assist.open",null,out _)=="access_denied","回环免认证不能批准协助");
        test.Act(owner,"assist.open",null,out _);
        check(test.Begin(participant)=="waiting","协助等待现场确认");
        check(test.Act(owner,"assist.accept",participant.Id,out _)=="assistance_busy","其他控制者仍在线时拒绝抢占");
        test.Leave(observer);
        for(int i=0;i<6;i++){clock+=5000;test.Act(owner,"assist.poll",null,out _);}
        check(test.Check(participant)=="assistance_timeout","协助等待严格限时");
        test.Leave(participant);test.Begin(participant);
        test.Act(owner,"assist.accept",participant.Id,out _);
        check(test.Check(participant)==null&&test.Count==1,"批准后仅出现一个控制者");
        clock+=6000;test.Expire();test.Act(owner,"assist.poll",null,out var after);
        check(stopped&&after is {Enabled:false}&&after.Peers.Single().Closing,"本机接待租约丢失时停止共享");
        test.Leave(participant);
        check(test.Count==1,"关闭接待后仍保留本机普通管理员连接");

        // 同一申请只允许替换被明确列出的连接，且必须等每一个旧宿主会话实际释放。
        var takeover=new Assistance(()=>clock);
        int interrupted=0;
        var first=new AssistedPeer(RemoteAccess.Local,false,()=>interrupted++);
        var second=new AssistedPeer(RemoteAccess.Local,false,()=>interrupted++);
        var extra=new AssistedPeer(RemoteAccess.Local,false,()=>{});
        takeover.Begin(owner);takeover.Begin(first);
        takeover.Act(owner,"assist.open",null,out var before);
        var candidate=new AssistedPeer(approved,false,()=>{});
        takeover.Begin(candidate);takeover.Begin(second);
        check(takeover.Act(owner,"assist.takeover",candidate.Id,out _,before!.Revision)=="assistance_changed"&&interrupted==0,"接管旧快照不误伤新加入者");
        takeover.Act(owner,"assist.poll",null,out var current);
        check(takeover.Act(first,"assist.takeover",candidate.Id,out _,current!.Revision)=="access_denied","非接待者不可接管");
        check(takeover.Act(owner,"assist.takeover",candidate.Id,out _,current.Revision)==null&&interrupted==2,"同意接管后只中断旧集合");
        check(takeover.Check(candidate)=="waiting"&&takeover.Begin(extra)=="assistance_busy","未释放前保持待批且拒绝插入");
        takeover.Leave(first);
        check(takeover.Check(candidate)=="waiting","只归还一个连接时不可放行");
        takeover.Leave(second,false);
        check(takeover.Check(candidate)=="assistance_release_failed","回收异常拒绝本次接管");
        takeover.Leave(candidate);takeover.Begin(extra);takeover.Begin(candidate);
        takeover.Act(owner,"assist.poll",null,out current);
        takeover.Act(owner,"assist.takeover",candidate.Id,out _,current!.Revision);
        takeover.Leave(extra);
        check(takeover.Check(candidate)==null&&takeover.Begin(observer)=="assistance_busy","接管完成后新输入会话不可插入协助");
        takeover.Leave(candidate);
        check(takeover.Begin(observer)==null,"协助结束后恢复普通接入");
        takeover.Leave(observer);takeover.Leave(owner);

        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct=deadline.Token;
        string credential="vda1."+Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
        string digest=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(credential)));
        var access=Path.Combine(data,"remote-access.json");
        File.WriteAllText(access,JsonSerializer.Serialize(new{version=1,allowLegacy=false,profiles=new[]{
            new{id="visitor",tokenSha256=digest,requireConsent=true,expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+120,allow=new[]{"input","files.read"}}}}));
        var url=new Uri("ws://127.0.0.1:"+port+"/session");
        async Task<ClientWebSocket> Connect(string token,bool outside=false)
        {
            var socket=new ClientWebSocket();
            if(outside)socket.Options.SetRequestHeader("Origin","http://outside.example");
            await socket.ConnectAsync(url,ct);await Send(socket,new{type="session.authenticate",protocol=2,token},ct);
            return socket;
        }
        async Task<ClientWebSocket> Admin(bool outside=false)
        {
            var socket=await Connect(management,outside);
            var ready=await Receive(socket,ct);
            check(ready.GetProperty("type").GetString()=="session.ready"&&ready.TryGetProperty("assistanceHost",out _)==!outside,"只向本机管理会话开放批准权");
            await Receive(socket,ct);await Receive(socket,ct);
            return socket;
        }
        async Task<JsonElement> Act(ClientWebSocket socket,string type,string? target=null,string? error=null)
        {
            string id="assist-"+Guid.NewGuid().ToString("N");
            await Send(socket,new {type,id,target},ct);
            var reply=await Receive(socket,ct);
            check(reply.GetProperty("id").GetString()==id&&(error!=null?reply.GetProperty("error").GetString()==error:
                reply.GetProperty("type").GetString()=="assist.current"),"本机协助控制 "+type+" "+(error??"成功"));
            if(error!=null)return reply;
            using var payload=JsonDocument.Parse(reply.GetProperty("data").GetString()!);
            return payload.RootElement.Clone();
        }
        async Task<string> Pending(ClientWebSocket socket)
        {
            var message=await Receive(socket,ct);
            check(message.GetProperty("type").GetString()=="session.pending"&&!message.TryGetProperty("access",out _)&&
                !message.TryGetProperty("fileRead",out _),"未批准时不开放功能");
            return message.GetProperty("id").GetString()!;
        }
        async Task Closed(ClientWebSocket socket)
        {
            bool closed=false;
            try{var frame=await socket.ReceiveAsync(new byte[4096],ct);closed=frame.MessageType==WebSocketMessageType.Close;}
            catch(WebSocketException){closed=true;}
            check(closed,"宿主终止后旧连接不可再控制");
        }
        try{
            using(var offline=await Connect(credential))
                check((await Receive(offline,ct)).GetProperty("error").GetString()=="assistance_offline","被控端未开启时拒绝");
            using var host=await Admin();
            using var remote=await Admin(true);
            await Act(remote,"assist.open",error:"access_denied");
            var snapshot=await Act(host,"assist.open");
            check(snapshot.GetProperty("enabled").GetBoolean()&&snapshot.GetProperty("peers").GetArrayLength()==1,"列出其他已连接控制者");
            await Act(host,"assist.end",snapshot.GetProperty("peers")[0].GetProperty("id").GetString());
            await Closed(remote);
            using(var early=await Connect(credential)){
                await Pending(early);
                await Send(early,new{type="input.send",kind="KeyDown",code=65},ct);
                check((await Receive(early,ct)).GetProperty("error").GetString()=="assistance_cancelled","跳过协助批准直接输入被拒绝");
            }
            async Task WaitEmpty(){
                for(int i=0;i<50;i++){
                    var state=await Act(host,"assist.poll");
                    if(state.GetProperty("pending").GetArrayLength()==0&&state.GetProperty("peers").GetArrayLength()==0)return;
                    await Task.Delay(80,ct);
                }
                throw new TimeoutException("协助退出未回收");
            }
            await WaitEmpty();
            using(var reject=await Connect(credential)){
                string id=await Pending(reject);
                var state=await Act(host,"assist.poll");
                check(state.GetProperty("pending")[0].GetProperty("label").GetString()=="visitor"&&!state.ToString().Contains(digest),"提示对象与授权，不回显凭证");
                await Act(host,"assist.reject",id);
                await Send(reject,new{type="assist.wait",id},ct);
                check((await Receive(reject,ct)).GetProperty("error").GetString()=="assistance_denied","现场拒绝终止申请");
                await Act(host,"assist.accept",id,"assistance_cancelled");
            }
            await WaitEmpty();
            using(var cancel=await Connect(credential)){await Pending(cancel);cancel.Abort();}
            await WaitEmpty();
            using(var guest=await Connect(credential)){
                string id=await Pending(guest);
                await Act(host,"assist.accept",id);
                await Send(guest,new{type="assist.wait",id},ct);
                var ready=await Receive(guest,ct);
                check(ready.GetProperty("assisted").GetBoolean()&&ready.GetProperty("controllerCount").GetInt32()==1&&
                    ready.GetProperty("fileRead").GetBoolean()&&!ready.GetProperty("video").GetBoolean(),"批准后仍为原权限范围");
                await Act(guest,"assist.endAll",error:"access_denied");
                await Act(host,"assist.close");
                await Closed(guest);
            }
            await WaitEmpty();
            using var a=await Admin(true);
            using var b=await Admin(true);
            await Act(host,"assist.endAll");
            await Closed(a);await Closed(b);
            await WaitEmpty();
        }finally{File.Delete(access);}
    }
}
