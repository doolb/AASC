using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Native;

// 每次 ICE 重试都重新创建通道计划，成功后才把最后一次的通道交给界面。
internal sealed record NativeGatewayOptions(TunnelSettings Settings,X509Certificate2 Identity)
    :OriginalTunnelOptions(new Uri(Settings.Gateway,"/native"),Settings.GatewayPin,Identity,
        Settings.Directory,Settings.DirectoryPin,Settings.HostId,Settings.Stun,Settings.Reverse)
{
    internal override TunnelChannelPlan CreatePlan()=>new NativeChannels(this);
}

internal sealed class NativeChannels(NativeGatewayOptions options):TunnelChannelPlan(options)
{
    internal NativeLink Link {get;}=new();
    internal override bool ProxyOriginal=>false;
    internal override bool SupportsQuic=>false;
    internal override string GatewayPath=>"/native";
    internal override string SessionName=>"原生设备";
    internal override void Validate(JsonElement gateway,bool relayed)
    {
        if(!gateway.TryGetProperty("nativeVersion",out var version) || version.GetInt32()!=NativeLink.Version)
            throw new NotSupportedException("网关未开启原生设备接入，请检查网关版本与配置");
        if(!gateway.GetProperty("authorized").GetBoolean())throw new UnauthorizedAccessException("机主尚未向本机证书授权任何目标");
    }
    internal override object Offer(string id,string data,bool allowTurn,bool enablePlugin)=>
        new{type="rtc.original.offer",id,data,allowTurn,nativeVersion=NativeLink.Version};
    internal override bool Register(RTCDataChannel channel)=>Link.Register(channel);
    internal override Task WaitReadyAsync(Action<string> report,CancellationToken token)
    {
        report("等待原生设备通道");
        return Link.ReadyAsync(token);
    }
    public override void Dispose(){Link.Dispose();base.Dispose();}
}

internal sealed class NativeGatewaySession : IAsyncDisposable
{
    private readonly OriginalTunnelClient? tunnel;
    private readonly IAsyncDisposable transport;
    private readonly X509Certificate2? certificate;
    private int disposed;
    internal NativeLink Link {get;}
    internal NativeTarget[] Targets {get; private set;}=[];
    internal bool IsPhoneGateway=>transport is MobileLanTransport{Gateway:true} or AdbScreenSession;
    internal string PathLabel=>transport is AdbScreenSession adb?adb.PathLabel:tunnel?.PathLabel??(IsPhoneGateway?"手机自带网关 · 令牌 + TLS":"手机直连 · 令牌 + TLS");
    internal string IcePathCode=>transport is AdbScreenSession adb?adb.IcePathCode:tunnel?.IcePathCode??"mobile";
    internal long? Rtt=>transport is AdbScreenSession adb?adb.Rtt:tunnel?.TunnelRttMs;

    private NativeGatewaySession(AdbScreenSession session)
    {
        transport=session;
        Link=session.Client;
    }
    internal void CompletedListing()
    {
        if(transport is AdbScreenSession session)session.Listed=true;
    }
    internal static async Task<NativeGatewaySession> DirectAdb(AdbScreenPool pool,NativeProfile profile,
        Action<string> report,CancellationToken token,RelayAccountStore? directory=null)
        =>await DirectAdb(await pool.Open(profile,report,token,directory).ConfigureAwait(false),token).ConfigureAwait(false);
    internal static async Task<NativeGatewaySession> DirectAdb(AdbScreenSession screen,CancellationToken token)
    {
        var session=new NativeGatewaySession(screen);
        try
        {
            var hello=await session.ExpectAsync("targets",token).ConfigureAwait(false);
            if(hello.Targets is not [{Id:PhoneGrant.Id,Protocol:"scrcpy"}])throw new InvalidDataException("ADB 目标无效");
            session.Targets=hello.Targets;
            return session;
        }
        catch
        {
            await session.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }
    private NativeGatewaySession(OriginalTunnelClient tunnel,X509Certificate2 certificate)
    {
        this.tunnel=tunnel;
        transport=tunnel;
        this.certificate=certificate;
        Link=((NativeChannels)tunnel.ChannelPlan).Link;
    }
    private NativeGatewaySession(MobileLanTransport connection,X509Certificate2? certificate)
    {
        transport=connection;
        this.certificate=certificate;
        Link=connection.Link;
    }
    internal static Task<NativeGatewaySession> ConnectMobile(IPEndPoint address,MobileLogin login,
        X509Certificate2 certificate,Action<string> report,CancellationToken token,bool gateway=false)
        =>ConnectMobile(address,gateway,(socket,cancel)=>MobileLanTransport.Authenticate(
            socket,false,certificate,login,cancel,gateway),report,token,certificate);

    internal static async Task<NativeGatewaySession> ConnectMobile(IPEndPoint address,bool gateway,
        Func<TcpClient,CancellationToken,Task<MobileLanTransport>> connect,Action<string> report,CancellationToken token,
        X509Certificate2? certificate=null)
    {
        MobileLanTransport? transport=null;
        var socket=new TcpClient(AddressFamily.InterNetwork);
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        try
        {
            report("正在验证手机与连接令牌");
            timeout.CancelAfter(TimeSpan.FromSeconds(35));
            await socket.ConnectAsync(address.Address,address.Port,timeout.Token).ConfigureAwait(false);
            transport=await connect(socket,timeout.Token).ConfigureAwait(false);
            var session=new NativeGatewaySession(transport,certificate);
            var hello=await session.ExpectAsync("targets",timeout.Token).ConfigureAwait(false);
            if(hello.Targets is not [{Protocol:"scrcpy",Loopback:false} target] ||
               target.Id!=(gateway?"mobile-gateway":"mobile") ||
               (!gateway && (target.Control || target.Preview || target.Audio)) ||
               target.Name is not {Length:>=1 and <=64} || target.Name.Any(char.IsControl))
                throw new InvalidDataException("手机目标或授权范围与所选线路不符");
            session.Targets=[target];
            return session;
        }
        catch(Exception error)
        {
            if(transport!=null)await transport.DisposeAsync().ConfigureAwait(false);
            socket.Dispose();
            certificate?.Dispose();
            if(timeout.IsCancellationRequested && !token.IsCancellationRequested)
                throw new IOException("连接手机超时，请检查网络和手机上的共享状态",error);
            throw;
        }
    }
    internal bool IsMobile=>tunnel==null;
    internal static async Task<NativeGatewaySession> ConnectAsync(ForwardOnlyRequest request,
        Action<string> report,Action<Exception> fail,CancellationToken token)
    {
        var (certificate,id)=request.Identity.EnsureCertificate();
        if(!string.Equals(id,request.ControllerId,StringComparison.OrdinalIgnoreCase))
        {
            certificate.Dispose();
            throw new UnauthorizedAccessException("本机证书已变更，请重新核对授权");
        }
        return await ConnectAsync(request.Settings,certificate,request.AllowTurn,report,fail,token).ConfigureAwait(false);
    }
    // 此方法接管证书所有权，销毁顺序为隧道、证书。
    internal static async Task<NativeGatewaySession> ConnectAsync(TunnelSettings settings,X509Certificate2 certificate,
        bool allowTurn,Action<string> report,Action<Exception> fail,CancellationToken token)
    {
        OriginalTunnelClient? tunnel=null;
        try
        {
            var options=new NativeGatewayOptions(settings,certificate){
                AllowTurn=allowTurn && settings.Reverse,EnableForward=false,Progress=report};
            tunnel=await OriginalTunnelClient.ConnectAsync(options,fail,token).ConfigureAwait(false);
            var session=new NativeGatewaySession(tunnel,certificate);
            var hello=await session.ExpectAsync("targets",token).ConfigureAwait(false);
            if(hello.Targets is not {Length:>=1 and <=64} ||
                hello.Targets.Any(x=>x==null || string.IsNullOrWhiteSpace(x.Id) ||
                    x.Name is not {Length:>=1 and <=64} || x.Name.Any(char.IsControl) ||
                    x.Protocol is not ("rdp" or "vnc" or "scrcpy")))
                throw new InvalidDataException("网关返回的目标列表无效");
            session.Targets=hello.Targets;
            return session;
        }
        catch
        {
            if(tunnel!=null)await tunnel.DisposeAsync().ConfigureAwait(false);
            certificate.Dispose();
            throw;
        }
    }
    internal async Task<NativeNotice> ExpectAsync(string type,CancellationToken token)
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(24));
        var result=await Link.ReadAsync(deadline.Token).ConfigureAwait(false);
        if(result.Type=="error")throw Error(result.Code);
        if(result.Type!=type)throw new InvalidDataException("网关消息次序异常");
        return result;
    }
    internal async Task OpenDesktopAsync(NativeTarget target,CancellationToken token)
    {
        if(!Targets.Contains(target) || target.Protocol is not ("vnc" or "rdp"))throw new UnauthorizedAccessException();
        await Link.SendAsync(new("open",target.Id,target.Protocol),token).ConfigureAwait(false);
        var reply=await ExpectAsync("opened",token).ConfigureAwait(false);
        if(reply.Target!=target.Id || reply.Protocol!=target.Protocol)throw new InvalidDataException("网关确认的目标不匹配");
    }
    internal static IOException Error(string? code)=>new(code switch{
        "permission"=>"目标或所选操作未经机主授权","unreachable"=>"网关无法连接目标服务",
        "timeout"=>"设备连接超时","busy"=>"手机已被占用，请先结束旧会话",
        "unauthorized"=>"请在手机上确认已授权此网关","offline"=>"网关上的手机已离线",
        "identity"=>"手机身份发生变化，请机主在网关重新确认","version"=>"请机主在网关核对 scrcpy-server 4.1 及其摘要",
        "topology"=>"显示器已变化，请重新读取屏幕列表","unsupported"=>"此设备不支持所选模式，请改为仅观看",
        "audio"=>"手机音频不可用，请关闭音频后重连","format"=>"上游格式或协议版本不受支持",
        "focus"=>"输入目标不确定，控制已锁定","congestion"=>"网络阻塞，请降低画质后重连",
        "cleanup"=>"未确认手机通道已释放，请机主在网关核对连接后再试",
        "screen"=>"当前显示器不可采集或已断开","upstream"=>"目标编码器停止输出，请降低分辨率或关闭预览后重试",_=>"设备连接已结束"});
    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        try{await transport.DisposeAsync().ConfigureAwait(false);}
        finally{certificate?.Dispose();}
    }
}
