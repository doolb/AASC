using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Sdk;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class MediaChecks
{
    // 仅隔离命名空间内的合成图和正弦波，完全不打开宿主桌面或音频设备。
    private sealed class RtcFixture(byte[] key,string address,IHostMediaServices? tablet):IHostMediaServices,IHostDesktopVideoServices
    {
        // Linux 托管 HttpListener 仅使用私有 IPv4 测试端口。启动后单独指定实际媒体使用的网卡地址。
        internal volatile bool Ready;
        public HostMediaCapabilities GetCapabilities()=>new(){Audio=true,Input=tablet!=null,ListenAddress=Ready?address:"10.254.8.2"};
        public bool Authenticate(string authorization)=>false;
        public IHostMediaSession OpenSession()=>new Tone(tablet?.OpenSession());
        public bool DesktopVideoAvailable=>true;
        public IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration options)=>new Pattern(key,options.FrameRate);
        private sealed class Pattern(byte[] frame,int fps):IDesktopVideoSession
        {
            private long pts;
            private readonly long duration=10000000/Math.Clamp(fps,1,60);
            public DesktopVideoFrame ReadFrame()=>new(){AnnexB=frame,Width=320,Height=180,KeyFrame=true,
                Timestamp100ns=pts+=duration,Duration100ns=duration,Generation=1};
            public void Configure(int targetBitrate,bool forceKeyFrame){}
            public void Dispose(){}
        }
        private sealed class Tone(IHostMediaSession? owner):IHostMediaSession,IHostTabletSession
        {
            public bool TabletAvailable=>owner is IHostTabletSession {TabletAvailable:true};
            public void SendTablet(string phase,int[] points)=>((IHostTabletSession)owner!).SendTablet(phase,points);
            private int index;
            private volatile bool live;
            public HostAudioFormat StartAudio(){live=true;return new HostAudioFormat();}
            public byte[]? ReadAudio(int timeoutMilliseconds)
            {
                Thread.Sleep(20);
                if(!live)return null;
                var bytes=new byte[3840];
                for(int n=0;n<960;n++){
                    short value=(short)(5000*Math.Sin(2*Math.PI*440*index/48000));
                    index=(index+1)%48000;
                    bytes[n*4]=bytes[n*4+2]=(byte)value;
                    bytes[n*4+1]=bytes[n*4+3]=(byte)(value>>8);
                }
                return bytes;
            }
            public void StopAudio()=>live=false;
            public void SendInput(HostInputCommand command)=>throw new InvalidOperationException("仅测试媒体");
            public void ReleaseInput()=>owner?.ReleaseInput();
            public void Close(){StopAudio();owner?.Close();}
        }
    }
    internal static async Task ServeRtc(string root)
    {
        if(!OperatingSystem.IsLinux()||!File.ReadAllLines("/proc/net/dev").Any(line=>line.TrimStart().StartsWith("vdmedia:",StringComparison.Ordinal))||
            System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces().Any(n=>n.Name!="lo"&&n.Name!="vdmedia"))
            throw new InvalidOperationException("需要隔离媒体测试命名空间");
        var worker=Path.GetFullPath("tools/BrowserMedia/bin/Release/net10.0/BrowserMedia");
        if(!File.Exists(worker))throw new InvalidOperationException("请构建媒体工作组件");
        using var input=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
        var key=Convert.FromBase64String(input.RootElement.GetProperty("frame").GetString()!);
        var secret=input.RootElement.GetProperty("secret").GetString();
        bool tablet=input.RootElement.TryGetProperty("tablet",out var t)&&t.GetBoolean();
        using var backend=new FakeBackend();
        var recorder=new TabletRecorder();
        using var hub=new HostMediaHub(backend,new HostConfig(),recorder);
        using var services=hub.CreateServices();
        string token="vda1."+Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
        string digest=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));
        string address=input.RootElement.TryGetProperty("ipv6",out var ipv6)&&ipv6.GetBoolean()?"fd42:254:8::2":"10.254.8.2";
        using var reserved=new TcpListener(IPAddress.Parse("10.254.8.2"),0);reserved.Start();
        int port=((IPEndPoint)reserved.LocalEndpoint).Port;reserved.Stop();
        File.WriteAllText(Path.Combine(root,"remote-gamepad.json"),JsonSerializer.Serialize(new{port,browserMediaPath=worker}));
        File.WriteAllText(Path.Combine(root,"media-turn.json"),JsonSerializer.Serialize(new {version=1,server="turn:10.254.8.1:3479",tcp=true,lifetime=600,secret}));
        File.WriteAllText(Path.Combine(root,"remote-access.json"),JsonSerializer.Serialize(new {version=1,profiles=new[]{
            new{id="route",tokenSha256=digest,expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+900,allow=tablet?new[]{"media","media.turn","input","input.touch"}:new[]{"media","media.turn"}}}}));
        var plugin=new RemoteGamepadPlugin();
        try{
            var fixture=new RtcFixture(key,address,tablet?services:null);
            plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=root,HostMedia=fixture});
            fixture.Ready=true;
            Console.WriteLine("VD_RTC_FIXTURE "+JsonSerializer.Serialize(new{port,token}));
            await Console.Out.FlushAsync();
            string? done=await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromMinutes(12));
            if(tablet&&done=="verify"){
                // 只读取本轮替身帧。共享原生客户端和浏览器各完成一次双指、一次正常结束和一次取消。
                lock(recorder.Log){
                    if(recorder.Log.Count(row=>row.Length==2&&row.Any(p=>p.Pointer.Flags==0x10006))<2||
                       recorder.Log.Count(row=>row.Length==1&&row[0].Pointer.Flags==0x40000)<2||
                       recorder.Log.Count(row=>row.Any(p=>p.Pointer.Flags==0x48000))<2)
                        throw new InvalidDataException("触点帧未到达宿主或释放不足");
                }
            }
        }finally{plugin.Stop();}
    }
}
