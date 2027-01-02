using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;
using SIPSorcery.Net;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;
using static Aasc.Streamer.BrowserMedia.OriginalWebSocket;

namespace Aasc.Streamer.BrowserMedia;

internal static class NativeGateway
{
    internal static async Task ServeAsync(WebSocket socket,IPAddress bind,string file,string controller,
        OriginalAuthorization? auth,string? watchFile,DateTime controllerEnd,DateTime hostEnd,CancellationToken token)
    {
        NativeConfig config=NativeConfig.Load(file);
        NativeEndpoint[] allowed=config.Targets.Where(x=>x.Allowed(controller)).ToArray();
        if(allowed.Length==0)
        {
            await Send(socket,new{type="gateway.ready",protocol=2,nativeVersion=1,authorized=false},null,token);
            return;
        }
        using var link=new NativeLink();
        using var stop=CancellationTokenSource.CreateLinkedTokenSource(token,link.Token);
        var remaining=(controllerEnd<hostEnd?controllerEnd:hostEnd)-DateTime.UtcNow;
        if(remaining<=TimeSpan.Zero)throw new UnauthorizedAccessException();
        stop.CancelAfter(remaining<TimeSpan.FromHours(24)?remaining:TimeSpan.FromHours(24));
        using var sending=new SemaphoreSlim(1,1);
        using var setup=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        setup.CancelAfter(TimeSpan.FromSeconds(40));
        await Send(socket,new{type="gateway.ready",protocol=2,rttProbe=true,
            nativeVersion=NativeLink.Version,authorized=true},sending,setup.Token);
        using var first=JsonDocument.Parse(await Receive(socket,setup.Token));
        var offer=first.RootElement;
        string id=offer.GetProperty("id").GetString()??"";
        if(id.Length is <1 or >128 || offer.GetProperty("type").GetString()!="rtc.original.offer" ||
           offer.GetProperty("nativeVersion").GetInt32()!=NativeLink.Version)
            throw new InvalidDataException("native_offer");
        bool useTurn=offer.GetProperty("allowTurn").GetBoolean();
        if(useTurn && watchFile==null)throw new UnauthorizedAccessException();
        RTCIceServer? turn=useTurn?await OriginalTunnelProgram.RequestTurn(watchFile!,controller,setup.Token):null;
        string stun=watchFile==null?"":await OfficeGateway.StunAsync(watchFile,setup.Token);
        if(IPAddress.IsLoopback(bind) && auth?.RelayUrl is {} relay)
        {
            var outbound=await MediaSourceAddress.ChooseAsync(relay.DnsSafeHost,relay.Port,setup.Token);
            if(Aasc.Streamer.Plugin.RemoteGamepad.OriginalNetwork.Local(outbound))bind=outbound;
        }
        var replies=Channel.CreateBounded<object>(128);
        void Reply(string type,object? data,string? error)
        {
            if(!stop.IsCancellationRequested && !replies.Writer.TryWrite(new{type,id,data,error}))stop.Cancel();
        }
        using var peer=new OriginalTunnelPeer(bind,0,stun,Reply,stop,turn,forwardOnly:true){NativeChannels=link.AttachAsync};
        async Task ReceiveSignals()
        {
            await peer.SignalAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="rtc.offer",data=offer.GetProperty("data").GetString()}));
            for(int count=0;count<512;count++)
            {
                using var doc=JsonDocument.Parse(await Receive(socket,stop.Token));
                var call=doc.RootElement;
                if(call.GetProperty("id").GetString()!=id)throw new InvalidDataException("native_id");
                switch(call.GetProperty("type").GetString())
                {
                    case "rtc.original.ice":
                        await peer.SignalAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="rtc.ice",data=call.GetProperty("data").GetString()}));
                        break;
                    case "rtc.original.stop":return;
                    case "gateway.renewed" when auth!=null: auth.Respond(call.GetProperty("token").GetString()??"");break;
                    default:throw new InvalidDataException("native_signal");
                }
            }
        }
        async Task SendSignals()
        {
            await foreach(object reply in replies.Reader.ReadAllAsync(stop.Token))
                await Send(socket,reply,sending,stop.Token);
        }
        async Task ServeLink()
        {
            await link.ReadyAsync(setup.Token);
            try
            {
                await link.SendAsync(new("targets",Targets:allowed.Select(x=>x.Public()).ToArray()),stop.Token);
                // 单轮 WebRTC 只允许打开一个目标。切换时彻底销毁该轮的字节流和输入许可。
                using var choice=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
                choice.CancelAfter(TimeSpan.FromMinutes(5));
                NativeNotice request=await link.ReadAsync(choice.Token);
                config.Check();
                var target=allowed.SingleOrDefault(x=>x.Id==request.Target && x.Protocol==request.Protocol)
                    ??throw new UnauthorizedAccessException();
                if(target.Protocol=="scrcpy")
                {
                    await ScrcpyGateway.ServeAsync(config,target,link,request,controller,stop.Token);
                    return;
                }
                if(request.Type!="open")throw new InvalidDataException();
                using var share=new NativeShare(config.Source,target,controller,stop.Token);
                await ServeDesktop(target,link,share.Token);
            }
            catch(Exception ex)when(!stop.IsCancellationRequested)
            {
                string error=ex switch{
                    NativeFailure f=>f.Code,UnauthorizedAccessException=>"permission",SocketException=>"unreachable",
                    OperationCanceledException or TimeoutException=>"timeout",InvalidDataException=>"format",EndOfStreamException=>"upstream",_=>"closed"};
                using var reply=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
                reply.CancelAfter(750);
                await link.SendAsync(new("error",Code:error),reply.Token);
                // 让尚未处理最后一条消息的对端确认或主动断开。
                await link.ReadAsync(reply.Token);
            }
        }
        Task[] tasks=[ReceiveSignals(),SendSignals(),ServeLink(),config.WatchAsync(stop.Token),
            auth?.MaintainAsync(()=>id,(key,challenge,ct)=>Send(socket,new{type="gateway.renew",id=key,challenge},sending,ct),stop.Token)
                ??Task.Delay(Timeout.Infinite,stop.Token)];
        try{await await Task.WhenAny(tasks);}
        finally
        {
            stop.Cancel();socket.Abort();
            try{await Task.WhenAll(tasks);}catch(Exception){}
        }
    }

    private static async Task ServeDesktop(NativeEndpoint target,NativeLink link,CancellationToken token)
    {
        if(NativeConfig.Protected(target.Port))throw new UnauthorizedAccessException();
        IPAddress address=IPAddress.Parse(target.Address!);
        using var tcp=new TcpClient(address.AddressFamily){NoDelay=true};
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(token);
        using(var deadline=CancellationTokenSource.CreateLinkedTokenSource(token))
        {
            deadline.CancelAfter(TimeSpan.FromSeconds(10));
            await tcp.ConnectAsync(address,target.Port,deadline.Token);
        }
        await link.SendAsync(new("opened",target.Id,target.Protocol),token);
        var local=tcp.GetStream();
        Task[] copy=[local.CopyToAsync(link.Desktop,16384,lifetime.Token),
            link.Desktop.CopyToAsync(local,16384,lifetime.Token),link.ReadAsync(lifetime.Token)];
        try{await await Task.WhenAny(copy);}
        finally
        {
            lifetime.Cancel();tcp.Dispose();
            try{await Task.WhenAll(copy);}catch(Exception){}
        }
    }
}
