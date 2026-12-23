using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;

internal static partial class VirtualMonitorChecks
{
    public static async Task RunAsync(string root, Action<bool,string> check)
    {
        await CheckConcurrency(check);
        await CheckTemporary(check);
        var backend = new FakeDisplays();
        var controller = new HostVirtualMonitors(backend, _ => { });
        foreach (string screen in new[] { "physical", "GameViewer", "Oray" })
        {
            backend.Outputs = new[] { Output(screen) };
            check(controller.EnsureVirtualMonitor(1920,1080).Error == null && backend.Adds == 0, "已有有效屏幕直接复用：" + screen);
        }
        backend.Outputs = new[] { Output("forced", valid:false) };
        var created = controller.EnsureVirtualMonitor(1920,1080);
        check(created.Outputs.Single(o => o.Owned).Width == 1920 && backend.Adds == 1, "强制无显示器路径不阻止1080p兜底");
        await Task.WhenAll(Enumerable.Range(0,8).Select(_ => Task.Run(() => controller.EnsureVirtualMonitor(1920,1080))));
        check(backend.Adds == 1, "并发ensure不重复创建");
        check(controller.AddVirtualMonitor(1920,1080).Error == "vendor_monitor_exists", "手动重复添加拒绝");
        check(controller.RemoveVirtualMonitor("other").Error == "monitor_ownership_conflict" && backend.Removes == 0, "不能删除不属于控制器的目标");
        backend.Outputs = backend.Outputs.Concat(new[] { Output("GameViewer") }).ToArray();
        check(controller.EnsureVirtualMonitor(1920,1080).Outputs.All(o => !o.VendorMonitor) && backend.Removes == 1, "另一有效虚拟屏出现后回收自建兜底屏");
        var manual = controller.AddVirtualMonitor(1280,720);
        string target = manual.Outputs.Single(o => o.Owned).Target;
        check(controller.EnsureVirtualMonitor(1920,1080).Outputs.Any(o => o.Owned) && backend.Removes == 1, "自动检查不删除手动添加的屏幕");
        check(controller.SetVirtualMonitorMode(target,1920,1080).Outputs.Single(o => o.Owned).Height == 1080, "模式修改回读实际物理尺寸");
        backend.IgnoreMode = true;
        check(controller.SetVirtualMonitorMode(target,1280,720).Error == "monitor_mode_unconfirmed", "驱动未实际切换时不报告成功");
        backend.IgnoreMode = false;
        backend.Outputs = backend.Outputs.Concat(new[] { Output("foreign-vd", vendor:true) }).ToArray();
        check(controller.RemoveVirtualMonitor(target).Error == "monitor_ownership_conflict", "多原厂屏拒绝无目标ID的Remove");
        backend.Outputs = backend.Outputs.Where(o => o.Target != "foreign-vd").ToArray();
        check(controller.RemoveVirtualMonitor(target).Error == null, "唯一自建屏可明确移除");
        backend.FailRead = true;
        int additions = backend.Adds;
        check(controller.EnsureVirtualMonitor(1920,1080).Error == "topology_unknown" && backend.Adds == additions, "拓扑未知不当作无屏");
        backend.FailRead = false;
        backend.Outputs = Array.Empty<VirtualMonitorOutput>();
        backend.FailService = true;
        check(controller.EnsureVirtualMonitor(1920,1080).Error == "service_failed" && backend.Adds == additions, "原厂服务失败明确返回且不调用Add");
        backend.FailService = false; backend.ServiceCreates = true;
        var serviceCreated = controller.EnsureVirtualMonitor(1920,1080);
        check(serviceCreated.Outputs.Single().Owned && serviceCreated.Outputs.Single().Width == 1920 && backend.Adds == additions, "Server自建屏应用默认尺寸且不重复Add");
        backend.ServiceCreates = false;
        check(controller.EnsureVirtualMonitor(0,1080).Error == "invalid_monitor_size", "非法尺寸拒绝");
        backend.Supported = false;
        check(controller.GetVirtualMonitorState().Error == "unsupported", "不支持平台明确返回");
        backend.Supported = true;
        var changing = new HostVirtualMonitors(backend, _ => backend.Outputs = new[] { Output(Guid.NewGuid().ToString()) });
        check(changing.EnsureVirtualMonitor(1920,1080).Error == "display_topology_changing", "热插拔未稳定时不修改显示");

        var empty = new FakeDisplays();
        using(var control = new VirtualMonitorControl(new HostVirtualMonitors(empty,_=>{}), () => new VirtualMonitorOptions { Mode="manual" }, _ => Task.CompletedTask))
        {
            await control.ExecuteAsync("monitor.auto",null,0,0,CancellationToken.None);
            check(empty.Adds == 0, "排队自动操作执行时重新检查manual模式");
        }
        string data = Path.Combine(root,"virtual-monitor"); Directory.CreateDirectory(data);
        var store = new OptionStore(data);
        check(store.Read().VirtualMonitor!.Mode == "auto" && store.Read().VirtualMonitor!.Width == 1920, "无配置默认auto与1080p");
        store.SetVirtualMonitor("manual",1280,720); store.Set(true); store.SetBrowserBandwidth("standard");
        check(new OptionStore(data).Read().VirtualMonitor!.Width == 1280 && store.Read().AutoSleep, "显示配置持久化且其他配置更新不覆盖");
        bool rejected = false; try { store.SetVirtualMonitor("invalid",1920,1080); } catch(ArgumentException) { rejected = true; }
        check(rejected && store.Read().VirtualMonitor!.Mode == "manual", "非法配置不覆盖权威值");
        await NetworkAsync(data, check);
    }
    private static VirtualMonitorOutput Output(string target, bool vendor=false, bool valid=true) => new VirtualMonitorOutput {
        Target=target,Source=target,Name=target,VendorMonitor=vendor,Valid=valid,Width=2560,Height=1440,RefreshRate=60
    };
    private sealed class FakeDisplays : IVirtualMonitorBackend
    {
        public bool Supported { get; set; } = true;
        public bool ServiceReady => true;
        public VirtualMonitorOutput[] Outputs = Array.Empty<VirtualMonitorOutput>();
        public bool FailRead,FailService,ServiceCreates,IgnoreMode;
        public int Adds,Removes,DropExternalIn;
        public VirtualMonitorOutput[] Read()
        {
            if(FailRead)throw new InvalidOperationException("topology_unknown");
            if(DropExternalIn>0&&--DropExternalIn==0)Outputs=Outputs.Where(o=>o.VendorMonitor).ToArray();
            return Outputs.Select(o => new VirtualMonitorOutput { Target=o.Target,Source=o.Source,Name=o.Name,VendorMonitor=o.VendorMonitor,Valid=o.Valid,Width=o.Width,Height=o.Height,RefreshRate=60 }).ToArray();
        }
        public void EnsureService() { if(FailService)throw new InvalidOperationException("service_failed"); if(ServiceCreates)Outputs=new[]{Output("service-vd",true)}; }
        public void Add() { Adds++;Outputs=Outputs.Concat(new[]{Output("owned-"+Adds,true)}).ToArray(); }
        public void Remove() { Removes++;Outputs=Outputs.Where(o => !o.VendorMonitor).ToArray(); }
        public void SetMode(VirtualMonitorOutput output,int width,int height) { if(IgnoreMode)return;var current=Outputs.Single(o=>o.Target==output.Target);current.Width=width;current.Height=height; }
    }
    private static async Task CheckConcurrency(Action<bool,string> check)
    {
        using var entered=new ManualResetEventSlim();using var release=new ManualResetEventSlim();
        var displays=new FakeDisplays{Outputs=new[]{Output("physical")}};
        var controller=new HostVirtualMonitors(displays,_=>{entered.Set();release.Wait(TimeSpan.FromSeconds(10));});
        using var hub=new HostMediaHub(new MediaBackend(),new HostConfig(),monitors:controller);
        using var services=hub.CreateServices();
        Task monitor=Task.Run(()=>services.EnsureVirtualMonitor(1920,1080));
        try{
            check(entered.Wait(TimeSpan.FromSeconds(3)),"虚拟屏稳定性检查已进入慢调用");
            Task fast=Task.Run(()=>services.GetCapabilities());
            check(await Task.WhenAny(fast,Task.Delay(300))==fast,"显示检查不占用媒体/桌面共用代理锁");
            Task close=Task.Run(services.Dispose);
            await Task.Delay(80);check(!close.IsCompleted,"插件停用等待已受理的显示调用结束");
            release.Set();await Task.WhenAll(monitor,close).WaitAsync(TimeSpan.FromSeconds(3));
            bool rejected=false;try{services.GetVirtualMonitorState();}catch(ObjectDisposedException){rejected=true;}
            check(rejected,"停用后拒绝新的显示操作");
        }finally{release.Set();await monitor;}
    }
    private sealed class MediaBackend : IHostMediaBackend
    {
        public event Action? Revoked { add {} remove {} }
        public HostMediaCapabilities GetCapabilities() => new HostMediaCapabilities { Audio=true,Input=true };
        public void StartAudio(Action<byte[],int,int> publish) { }
        public void StopAudio() { }
        public void SendInput(HostInputCommand command) { }
        public void ReleaseInput() { }
        public void Dispose() { }
    }
    private static async Task NetworkAsync(string data,Action<bool,string> check)
    {
        var reservation=new TcpListener(IPAddress.Loopback,0);reservation.Start();int port=((IPEndPoint)reservation.LocalEndpoint).Port;reservation.Stop();
        File.WriteAllText(Path.Combine(data,"remote-gamepad.json"),JsonSerializer.Serialize(new{port}));
        var displays=new FakeDisplays { Outputs=new[]{Output("GameViewer")} };
        var controller=new HostVirtualMonitors(displays,_=>{});
        string secret="virtual-monitor-test-token";
        using var hub=new HostMediaHub(new MediaBackend(),new HostConfig{TokenSha256=Storage.Hash(Encoding.UTF8.GetBytes(secret))},monitors:controller);
        using var services=hub.CreateServices();
        var plugin=new RemoteGamepadPlugin();plugin.Start(new PluginContext{DataDirectory=data,HostMedia=services});
        using var timeout=new CancellationTokenSource(15000);
        try
        {
            using(var denied=new ClientWebSocket()) {
                denied.Options.SetRequestHeader("Origin","http://outside.example");
                await denied.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/session"),timeout.Token);
                await Send(denied,new{type="monitor.add",width=1920,height=1080},timeout.Token);
                check((await Read(denied,timeout.Token)).GetProperty("error").GetString()=="unauthorized" && displays.Adds==0,"未认证不能使用显示控制");
            }
            using var peer=new ClientWebSocket();using var observer=new ClientWebSocket();
            foreach(var socket in new[]{peer,observer}) {
                socket.Options.SetRequestHeader("Origin","http://outside.example");
                await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/session"),timeout.Token);
                await Send(socket,new{type="session.authenticate",token=secret,protocol=2},timeout.Token);
                await Read(socket,timeout.Token);
                var current=await Read(socket,timeout.Token);
                using var options=JsonDocument.Parse(current.GetProperty("data").GetString()!);
                check(options.RootElement.GetProperty("virtualMonitor").GetProperty("mode").GetString()=="manual","连接补发完整权威显示配置");
            }
            await Send(peer,new{type="monitor.ensure",id="ensure"},timeout.Token);
            var ensured=await Until(peer,"ensure",timeout.Token);
            check(ensured.GetProperty("type").GetString()=="monitor.current" && displays.Adds==0,"认证WS复用GameViewer不添加原厂屏");
            await Send(peer,new{type="config.set",scope="display.virtual",id="config",monitorMode="manual",width=1920,height=1080},timeout.Token);
            var own=await Until(peer,"config",timeout.Token);var broadcast=await Until(observer,"config",timeout.Token);
            check(own.GetProperty("data").GetString()==broadcast.GetProperty("data").GetString() && new OptionStore(data).Read().VirtualMonitor!.Width==1920,"两个控制端收到同一持久化权威配置");
            await Send(peer,new{type="monitor.add",id="add"},timeout.Token);
            var added=await Until(peer,"add",timeout.Token);
            using var state=JsonDocument.Parse(added.GetProperty("data").GetString()!);
            string target=state.RootElement.GetProperty("outputs").EnumerateArray().Single(o=>o.GetProperty("owned").GetBoolean()).GetProperty("target").GetString()!;
            await Send(peer,new{type="monitor.mode",id="mode",target,width=1280,height=720},timeout.Token);
            check((await Until(peer,"mode",timeout.Token)).GetProperty("type").GetString()=="monitor.current","WS模式控制成功");
            await Send(peer,new{type="monitor.remove",id="remove",target},timeout.Token);
            check((await Until(peer,"remove",timeout.Token)).GetProperty("type").GetString()=="monitor.current" && displays.Removes==1,"WS仅删除明确归属的原厂屏");
            peer.Abort();observer.Abort();
        }
        finally { plugin.Stop(); }
        services.Dispose();
        bool closed=false;try { services.GetVirtualMonitorState(); } catch(ObjectDisposedException) { closed=true; }
        check(closed,"插件代理撤销后不可继续控制显示");
    }
    private static Task Send(ClientWebSocket socket,object value,CancellationToken token) => socket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(value)),WebSocketMessageType.Text,true,token);
    private static async Task<JsonElement> Read(ClientWebSocket socket,CancellationToken token)
    {
        using var buffer=new MemoryStream();byte[] chunk=new byte[4096];WebSocketReceiveResult part;
        do { part=await socket.ReceiveAsync(new ArraySegment<byte>(chunk),token);buffer.Write(chunk,0,part.Count); } while(!part.EndOfMessage);
        using var document=JsonDocument.Parse(buffer.ToArray());return document.RootElement.Clone();
    }
    private static async Task<JsonElement> Until(ClientWebSocket socket,string id,CancellationToken token)
    {
        for(int i=0;i<30;i++){var result=await Read(socket,token);if(result.TryGetProperty("id",out var value)&&value.GetString()==id)return result;}
        throw new Exception("missing response: "+id);
    }
}
