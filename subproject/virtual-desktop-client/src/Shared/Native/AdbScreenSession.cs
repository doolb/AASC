using System.IO;
using System.Net;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Native;

// 查询和开流使用同一条已获授权的调试连接，避免只同意本次的用户在一次操作里看到两次调试弹窗。
// 只有枚举完成或主动切屏才可暂存空闲助手。取消、改地址、离开连接页和普通断开均回收。
internal sealed class AdbScreenPool
{
    private readonly object gate=new();
    private sealed record Idle(string Key,PhoneAgentWire Agent,AdbRelayClientBridge? Bridge,CancellationTokenSource Timer);
    private Idle? idle;
    internal async Task<AdbScreenSession> Open(NativeProfile profile,Action<string> report,CancellationToken token,
        RelayAccountStore? directory=null)
    {
        bool relayed=profile.Route==NativeRoute.AdbRelay;
        string key=profile.Id+"|"+profile.RouteKey;
        Idle? previous;
        lock(gate){previous=idle;idle=null;}
        PhoneAgentWire? device=null;
        AdbRelayClientBridge? bridge=null;
        if(previous!=null)
        {
            previous.Timer.Cancel();
            if(previous.Key==key && !previous.Agent.Lost.IsCancellationRequested)
            {
                device=previous.Agent;
                bridge=previous.Bridge;
            }
            else
            {
                await previous.Agent.DisposeAsync().ConfigureAwait(false);
                if(previous.Bridge!=null)await previous.Bridge.DisposeAsync().ConfigureAwait(false);
            }
        }
        int adbPort=relayed?(profile.GatewayPort is >=1 and <=65535?profile.GatewayPort:5555):profile.MobileAddress().Port;
        var grant=new PhoneGrant(adbPort,true,true,true,true,true,true);
        try
        {
            if(device==null)
            {
                IPEndPoint endpoint;
                if(relayed)
                {
                    if(directory==null)throw new InvalidOperationException("缺少公网账号存储，无法建立公网 UDP 转发");
                    bridge=await AdbRelayClientBridge.OpenAsync(profile,directory,report,token).ConfigureAwait(false);
                    endpoint=bridge.LocalEndpoint;
                }
                else
                {
                    endpoint=profile.MobileAddress();
                }
                // CNG 或手机系统密钥可能要首次生成，不能在界面线程执行。
                using var identity=await Task.Run(()=>new AdbIdentity(),token).ConfigureAwait(false);
                var wire=await AdbScreenStream.Start(endpoint,identity,report,token,allowLoopback:relayed).ConfigureAwait(false);
                device=new PhoneAgentWire(grant,wire);
            }
            token.ThrowIfCancellationRequested();
            return new AdbScreenSession(device,grant,report,(agent,b)=>Store(key,agent,b),bridge);
        }
        catch
        {
            if(device!=null)await device.DisposeAsync().ConfigureAwait(false);
            if(bridge!=null)await bridge.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }
    private void Store(string key,PhoneAgentWire agent,AdbRelayClientBridge? bridge)
    {
        var slot=new Idle(key,agent,bridge,new CancellationTokenSource());
        Idle? previous;
        lock(gate){previous=idle;idle=slot;}
        if(previous!=null)Close(previous);
        _=Expire(slot);
    }
    private async Task Expire(Idle slot)
    {
        try{await Task.Delay(TimeSpan.FromMinutes(2),slot.Timer.Token).ConfigureAwait(false);}
        catch(OperationCanceledException){return;}
        lock(gate)
        {
            if(idle!=slot)return;
            idle=null;
        }
        Close(slot);
    }
    private static void Close(Idle slot)
    {
        slot.Timer.Cancel();
        _=Task.Run(async()=>{
            try{await slot.Agent.DisposeAsync().ConfigureAwait(false);}catch{}
            if(slot.Bridge!=null)try{await slot.Bridge.DisposeAsync().ConfigureAwait(false);}catch{}
        });
    }
    internal void Reset()
    {
        Idle? slot;
        lock(gate){slot=idle;idle=null;}
        if(slot!=null)Close(slot);
    }
}

// 客户端和会话路由器同进程，以有界内存管道对接。不会开放本机 TCP 端口或安装被控端应用。
internal sealed class AdbScreenSession : IAsyncDisposable
{
    private readonly PhoneAgentWire device;
    private readonly AdbRelayClientBridge? bridge;
    private readonly Action<PhoneAgentWire,AdbRelayClientBridge?> keep;
    private readonly NativeLink server=new();
    private readonly Task<bool> running;
    private int disposed;
    internal NativeLink Client {get;}=new();
    internal bool Listed {get;set;}
    internal string PathLabel=>bridge?.PathLabel??"ADB 直连 · 传统 TCP";
    internal string IcePathCode=>bridge?.IcePathCode??"adb";
    internal long? Rtt=>bridge?.Rtt;
    internal AdbScreenSession(PhoneAgentWire device,PhoneGrant grant,Action<string> report,Action<PhoneAgentWire> keep)
        : this(device,grant,report,(a,_)=>keep(a),null){}
    internal AdbScreenSession(PhoneAgentWire device,PhoneGrant grant,Action<string> report,
        Action<PhoneAgentWire,AdbRelayClientBridge?> keep,AdbRelayClientBridge? bridge=null)
    {
        this.device=device;
        this.bridge=bridge;
        this.keep=keep;
        static ValueTask Send(NativeLink target,int channel,ReadOnlyMemory<byte> bytes,CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            target.Token.ThrowIfCancellationRequested();
            target.ReceiveMobile(channel,bytes.ToArray());
            return ValueTask.CompletedTask;
        }
        Client.BindMobile((lane,data,ct)=>Send(server,lane,data,ct));
        server.BindMobile((lane,data,ct)=>Send(Client,lane,data,ct));
        async Task<bool> Serve()
        {
            try
            {
                var session=new PhoneScreenSession(grant,device,report,bridge!=null?"公网 UDP 转发":"ADB 直连");
                return await session.Serve(server,()=>{},device.Lost).ConfigureAwait(false);
            }
            finally{Client.Dispose();}
        }
        running=Task.Run(Serve);
    }
    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        bool reuse=false;
        try
        {
            if(!Listed && !running.IsCompleted)server.Dispose();
            bool switching=await running.WaitAsync(TimeSpan.FromSeconds(10)).ConfigureAwait(false);
            reuse=(Listed || switching) && !device.Lost.IsCancellationRequested;
        }
        catch(Exception){ /* 中断时不能复用可能仍有编码或按键的旧通道。 */ }
        finally
        {
            Client.Dispose();
            server.Dispose();
            if(reuse)keep(device,bridge);
            else
            {
                await device.DisposeAsync().ConfigureAwait(false);
                if(bridge!=null)await bridge.DisposeAsync().ConfigureAwait(false);
            }
        }
    }
}
