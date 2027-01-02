using System.IO;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using Aasc.Streamer.BrowserMedia;

namespace VirtualDesktopClient.Native;

// 仅由发送手机产生，授权随本轮前台服务消失。ADB 端口只供本机启动器使用，绝不交给接收端。
internal sealed record PhoneGrant(int AdbPort,bool Phone,bool Dex,bool External,
    bool Control,bool Preview,bool Audio)
{
    internal const string Id="mobile-gateway";
    internal string[] Roles=>new[]{Phone?"phone":"",Dex?"dex":"",External?"external":""}
        .Where(s=>s.Length>0).ToArray();
    internal void Check()
    {
        if(!Phone && !Dex && !External)throw new ArgumentException("请至少选择一种要共享的屏幕");
        if(AdbPort is <1 or >65535)throw new ArgumentException("请填写本机 ADB 端口");
    }
    internal PhonePolicy Policy(bool mouse)=>new(Id,Roles,Control,Control,Control && Dex && mouse,
        Control,Control,Control && Dex);
}

// 首次认证、选屏和正常重连均使用同一局域网监听器，服务停止才释放地址。
internal sealed class PhoneGatewayHost(X509Certificate2 certificate,MobileLogin login,PhoneGrant grant,
    IPhoneSource device,Action<string> report)
{
    internal bool Started {get;private set;}
    internal Task Run(TcpListener listener,CancellationToken token)
    {
        var session=new PhoneScreenSession(grant,device,report);
        return MobileLanListener.Run(listener,certificate,login,true,(link,opened,ct)=>
            session.Serve(link,()=>{Started=true;opened();},ct),report,token);
    }
}

// 机主的本地助手和显式 ADB 直连共用选屏、拓扑复核和输入权限检查。后者的两端通道只在本进程中配对。
internal sealed class PhoneScreenSession(PhoneGrant grant,IPhoneSource device,Action<string> report,string title="手机自带网关")
{
    private async Task<ScrcpyDisplays> Stable(CancellationToken token)
    {
        var first=await device.Inspect(token);
        await Task.Delay(130,token);
        var second=await device.Inspect(token);
        if(first.Revision!=second.Revision)throw new NativeFailure("topology");
        if(second.Displays.Any(d=>!grant.Roles.Contains(d.Screen.Role) ||
           (!grant.Control && d.Screen.Modes is not ["view"])))throw new NativeFailure("permission");
        return second;
    }
    internal async Task<bool> Serve(NativeLink link,Action opened,CancellationToken lifetime)
    {
        grant.Check();
        if(device.TargetId!=PhoneGrant.Id)throw new UnauthorizedAccessException();
        bool streaming=false;
        using var setup=CancellationTokenSource.CreateLinkedTokenSource(lifetime,link.Token);
        setup.CancelAfter(TimeSpan.FromSeconds(35));
        var target=new NativeTarget(PhoneGrant.Id,title,"scrcpy",Control:grant.Control,
            Preview:grant.Preview,Audio:grant.Audio);
        await link.SendAsync(new("targets",Targets:[target]),setup.Token);
        var inspect=await link.ReadAsync(setup.Token);
        if(inspect!=new NativeNotice("displays",target.Id,target.Protocol))throw new UnauthorizedAccessException();
        try
        {
            var topology=await Stable(setup.Token);
            bool audio=grant.Audio && topology.Api>=30;
            await link.SendAsync(new("displays",target.Id,target.Protocol,Screens:topology.Displays.Select(d=>d.Screen).ToArray(),
                Revision:topology.Revision,Audio:audio,Preview:grant.Preview?"available":null),setup.Token);
            var request=await link.ReadAsync(setup.Token);
            if(request==new NativeNotice("stop"))return false;
            if(request.Revision!=topology.Revision)throw new NativeFailure("topology");
            var valid=new NativeNotice("open",target.Id,target.Protocol,Revision:topology.Revision,
                Screen:request.Screen,Preview:request.Preview,Mode:request.Mode,Audio:request.Audio,
                MaxSize:request.MaxSize,Fps:request.Fps,Bitrate:request.Bitrate);
            if(request!=valid || (request.Mode!="view" && !grant.Control) || (request.Audio && !audio) ||
               (request.Preview!=null && (!grant.Preview || request.Preview==request.Screen)) ||
               (request.MaxSize,request.Fps,request.Bitrate) is not
                  ((1024,30,3000000) or (1600,60,8000000) or (2560,60,16000000)))
                throw new NativeFailure("permission");
            var fresh=await Stable(setup.Token);
            if(fresh.Revision!=topology.Revision)throw new NativeFailure("topology");
            var main=fresh.Find(request.Screen,request.Mode);
            var second=request.Preview==null?null:fresh.Find(request.Preview,"view");
            var id=Guid.NewGuid();
            using var live=CancellationTokenSource.CreateLinkedTokenSource(lifetime,link.Token);
            streaming=true;
            opened();
            report("正在共享 "+main.Screen.Name+" · "+NativeChoices.ModeName(request.Mode!)+
                (second==null?"":" · 预览 "+second.Screen.Name)+(request.Audio?" · 含音频":""));
            bool again=await ScrcpySession.Run(device,link,request,fresh,main,second,id,live.Token);
            using var closing=CancellationTokenSource.CreateLinkedTokenSource(lifetime,link.Token);
            closing.CancelAfter(TimeSpan.FromSeconds(3));
            string stream=id.ToString("N");
            await link.SendAsync(new("closed",Stream:stream),closing.Token);
            if(await link.ReadAsync(closing.Token)!=new NativeNotice("ack",Stream:stream))
                throw new InvalidDataException("手机停止确认无效");
            return again;
        }
        catch(Exception error)when(!lifetime.IsCancellationRequested && !link.Token.IsCancellationRequested)
        {
            using var timeout=CancellationTokenSource.CreateLinkedTokenSource(lifetime,link.Token);
            timeout.CancelAfter(1500);
            string code=error switch{NativeFailure f=>f.Code,UnauthorizedAccessException=>"permission",
                OperationCanceledException=>"timeout",_=>"upstream"};
            try
            {
                await link.SendAsync(new("error",Code:code),timeout.Token);
                await link.ReadAsync(timeout.Token);
            }
            catch(Exception){}
            if(streaming)throw;
            return false;
        }
    }
}
