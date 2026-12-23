using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class MediaChecks
{
    private static async Task CheckDelegation(string data,int port,Action<bool,string> check)
    {
        // 只对测试宿主的私有临时目录写入一次性授权摘要，不使用本机配置或真实用户令牌。
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(14));
        var cancel=deadline.Token;
        var url=new Uri("ws://127.0.0.1:"+port+"/session");
        string file=Path.Combine(data,"remote-access.json");
        string ticket="vda1."+Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
        string digest=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(ticket))).ToLowerInvariant();
        void Write(long expiresAt,params string[] allow)
        {
            File.WriteAllText(file,JsonSerializer.Serialize(new {version=1,allowLegacy=false,profiles=new[]{new{id="sample",tokenSha256=digest,expiresAt,allow}}}));
        }
        long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        async Task Refuse(string supplied,int protocol=2)
        {
            using var socket=new ClientWebSocket();await socket.ConnectAsync(url,cancel);
            await Send(socket,new {type="session.authenticate",token=supplied,protocol},cancel);
            var response=await Receive(socket,cancel);
            check(response.GetProperty("type").GetString()=="session.error"&&!response.ToString().Contains(ticket),"拒绝过期、不匹配、未配置或不允许的兼容凭证");
        }
        try {
            await Refuse(ticket);
            Write(now-1,"media");await Refuse(ticket);
            Write(now+120,"unknown");await Refuse(ticket);
            Write(now+120,"media");
            await Refuse("");await Refuse(ticket,1);await Refuse("vda1."+new string('b',43));
            using var viewer=new ClientWebSocket();
            await viewer.ConnectAsync(url,cancel);
            await Send(viewer,new {type="session.authenticate",protocol=2,token=ticket},cancel);
            var ready=await Receive(viewer,cancel);
            check(ready.GetProperty("type").GetString()=="session.ready"&&ready.GetProperty("access")[0].GetString()=="media"&&
                !ready.GetProperty("input").GetBoolean()&&!ready.GetProperty("clipboard").GetBoolean()&&!ready.GetProperty("power").GetBoolean()&&
                !ready.ToString().Contains(digest)&&!ready.ToString().Contains(ticket),"仅媒体委派不含控制能力和令牌");
            await Receive(viewer,cancel);await Receive(viewer,cancel);
            foreach(string type in new[]{"input.send","input.touch","config.set","clipboard.get","clipboard.subscribe","power.sleep","monitor.status","monitor.session.add","monitor.session.status","telemetry.start","rtc.original.offer","file.list"}){
                await Send(viewer,new{type,kind="KeyDown",code=65,scope="host.auth",id="denied"},cancel);
                var response=await Receive(viewer,cancel);
                check(response.GetProperty("error").GetString()=="access_denied"&&response.GetProperty("id").GetString()=="denied","仅媒体委派拒绝 "+type);
            }
            await viewer.SendAsync(new byte[]{4,0,1,2},WebSocketMessageType.Binary,true,cancel);
            check((await Receive(viewer,cancel)).GetProperty("error").GetString()=="access_denied","二进制消息不能绕过权限");
            await Send(viewer,new{type="session.ping"},cancel);
            check((await Receive(viewer,cancel)).GetProperty("type").GetString()=="session.pong","越权请求未破坏现有允许操作");
            Write(now+120,"clipboard");
            bool revoked=false;
            try {var result=await viewer.ReceiveAsync(new byte[2048],cancel);revoked=result.MessageType==WebSocketMessageType.Close;}
            catch(WebSocketException){revoked=true;}
            check(revoked,"权限改变主动断开旧会话");
            using var clipboard=new ClientWebSocket();
            await clipboard.ConnectAsync(url,cancel);
            await Send(clipboard,new {type="session.authenticate",protocol=2,token=ticket},cancel);
            var clipReady=await Receive(clipboard,cancel);
            check(clipReady.GetProperty("clipboard").GetBoolean()&&!clipReady.GetProperty("input").GetBoolean(),"剪贴板独立授权");
            await Send(clipboard,new{type="clipboard.get",id="clip-only"},cancel);
            check((await Receive(clipboard,cancel)).GetProperty("type").GetString()=="clipboard.text","允许的剪贴板读取成功");
            clipboard.Abort();
        } finally {File.Delete(file);}
    }
}
