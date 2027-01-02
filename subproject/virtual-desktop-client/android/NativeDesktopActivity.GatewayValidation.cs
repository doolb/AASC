#if VD_TEST_PROFILE
using Android.Media;
using Android.Views;
using Android.Widget;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;
using Path=System.IO.Path;

namespace VirtualDesktopClient.Android;

public sealed partial class NativeDesktopActivity
{
    // 仅限机主明确授权的 DeX 测试页。本轮视频只留在本机，每个输入动作前重新核对窗口和焦点。
    private async Task TestGateway(Func<string,Task> report,StreamReader reader,CancellationToken token)
    {
        nativeError="page";
        if(global::Android.OS.Build.Model!="SM-N9500" || Window==null)throw new InvalidOperationException();
        Window.AddFlags(WindowManagerFlags.Secure);
        var page=new TextView(this){Gravity=GravityFlags.Top|GravityFlags.CenterHorizontal,
            TextSize=16,Focusable=true,FocusableInTouchMode=true,Clickable=true,Text="VD 本机 ADB 专用测试页"};
        page.SetBackgroundColor(global::Android.Graphics.Color.Rgb(38,213,156));
        SetContentView(page);
        page.RequestFocus();
        bool Focused()=>resumed && HasWindowFocus && page.IsShown && page.HasFocus && page.Display?.DisplayId==0;
        async Task WaitUntil(Func<bool> valid,int seconds)
        {
            long deadline=Environment.TickCount64+seconds*1000;
            while(!valid() && Environment.TickCount64<deadline)await Task.Delay(40,token);
            if(!valid())throw new TimeoutException();
        }
        await WaitUntil(Focused,8);
        nativeError="identity";
        var store=MobileLanService.Store(this);
        var receiver=new RelayAccountStore(Path.Combine(CacheDir!.AbsolutePath,"vd-gateway-viewer"));
        using var own=await Task.Run(()=>store.EnsureCertificate("vd-mobile").Certificate,token);
        string localToken=Guid.NewGuid().ToString("N");
        using var serverLogin=MobileLogin.Host(MobileLogin.Setting(localToken));
        using var viewer=MobileLogin.Viewer(localToken);
        string pin=own.GetCertHashString(HashAlgorithmName.SHA256);
        int port;
        using(var probe=new TcpListener(IPAddress.Loopback,0))
        {
            probe.Start(1);port=((IPEndPoint)probe.LocalEndpoint).Port;
        }
        var request=new MobileLanService.Request(IPAddress.Loopback,port,serverLogin,pin,null)
            {Gateway=new PhoneGrant(5555,false,true,false,true,false,false)};
        nativeError="fingerprint";
        string fingerprint=await Task.Run(()=>PhoneLocalGateway.AdbFingerprint(this),token);
        page.Text="VD 本机 ADB 专用测试页\n请仅在系统弹窗指纹一致时允许一次\n"+fingerprint;
        await report("gateway fingerprint "+fingerprint);
        await Task.Delay(2500,token);
        if(!Focused())throw new InvalidOperationException();
        nativeError="authorize";
        using var live=CancellationTokenSource.CreateLinkedTokenSource(token);
        var ready=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var serve=Task.Run(()=>PhoneLocalGateway.Run(this,request,own,message=>{
            if(message.StartsWith("手机自带网关已就绪",StringComparison.Ordinal))ready.TrySetResult();
        },live.Token),token);
        try
        {
            await await Task.WhenAny(serve,ready.Task).WaitAsync(token);
            if(!ready.Task.IsCompletedSuccessfully)throw new IOException();
            await report("gateway authorized");
            nativeError="focus";
            page.Text="已通过本机 ADB 授权\n正在验证 DeX 专用测试页，手机内屏不会被采集";
            page.RequestFocus();
            await WaitUntil(Focused,20);
            // 由已认证的夹具读第二个无网络权限的 DeX 测试页，只接收固定格式的位置和计数。
            // 不移动系统授权窗口。内屏始终保持防截屏，外屏的内容必须实测匹配已知的专用色块。
            async Task<int[]> WindowState(string step)
            {
                await report("gateway request "+step);
                var reply=await reader.ReadLineAsync(token);
                if(reply==null || reply.Length>56 || reply.Any(c=>c!=' ' && !char.IsAsciiDigit(c)))
                    throw new InvalidDataException();
                var values=reply.Split(' ').Select(int.Parse).ToArray();
                if(values.Length!=4 || values.Any(n=>n is <1 or >16384) ||
                   values[0]>=values[2] || values[1]>=values[3])throw new InvalidDataException();
                return values;
            }
            nativeError="external";
            int[] pos=await WindowState("page");
            async Task CheckWindow(string step)
            {
                if(!(await WindowState(step)).SequenceEqual(pos))throw new InvalidOperationException();
            }
            nativeError="viewer";
            await using var link=await NativeGatewaySession.ConnectMobile(new IPEndPoint(IPAddress.Loopback,port),
                viewer,receiver.EnsureCertificate("aasc-vd-lan").Certificate,_=>{},token,true);
            using var phone=new ScrcpyClient(link,link.Targets.Single(),_=>{});
            nativeError="list";
            var list=await phone.InspectAsync(token);
            var screen=list.Screens!.Single(s=>s.Role=="dex" && s.Available);
            if(list.Screens!.Length!=1 || list.Preview!=null || list.Audio)throw new InvalidDataException();
            string mode=screen.Modes.Contains("dex-keys")?"dex-keys":screen.Modes.Contains("dex")?"dex":"view";
            await report("gateway mode "+mode);
            var frameReady=new TaskCompletionSource<PhoneSample>(TaskCreationOptions.RunContinuationsAsynchronously);
            phone.Video+=f=>{if(f.KeyFrame && !f.Preview)frameReady.TrySetResult(f);};
            nativeError="frame";
            await CheckWindow("focus");
            if(screen.Width!=pos[2] || screen.Height!=pos[3])throw new InvalidDataException();
            var play=phone.RunAsync(NativeChoices.Phone(screen,null,mode,false,0),token);
            try
            {
                await await Task.WhenAny(frameReady.Task,play,serve).WaitAsync(token);
                if(!frameReady.Task.IsCompletedSuccessfully)throw new IOException();
                var sample=await frameReady.Task;
                int x=(int)Math.Round(pos[0]*(double)(sample.Width-1)/(screen.Width-1));
                int y=(int)Math.Round(pos[1]*(double)(sample.Height-1)/(screen.Height-1));
                if(x<4 || y<4 || x>=sample.Width-4 || y>=sample.Height-4)throw new InvalidDataException();
                nativeError="decode";
                int luma=await Task.Run(()=>GatewayLuma(sample,x,y),token);
                await report("gateway frame "+sample.Width+"x"+sample.Height+" Y="+luma);
                phone.Presented(sample.Generation);
                nativeError="enable";
                if(mode=="view")throw new InvalidOperationException();
                await WaitUntil(()=>phone.Enabled,6);
                nativeError="tap";
                await CheckWindow("before-tap");
                phone.Pointer(x,y,1,0);phone.Pointer(x,y,0,0);
                await CheckWindow("tapped");
                await report("gateway tap");
                nativeError="key";
                await CheckWindow("before-key");
                if(!phone.Keyboard)throw new InvalidOperationException();
                phone.Key(29,true);phone.Key(29,false);
                await CheckWindow("typed");
                await report("gateway key");
                nativeError="release";
            }
            finally
            {
                phone.Dispose();
                try{await play;}catch(OperationCanceledException){}
            }
            if(!phone.ClosedByGateway)throw new IOException();
            if(serve.IsCompleted)throw new IOException("网关提前停止");
            live.Cancel();
            try{await serve.WaitAsync(TimeSpan.FromSeconds(15),token);}catch(OperationCanceledException)when(!token.IsCancellationRequested){}
        }
        catch(PhoneGatewayProblem error)
        {
            nativeError+=error.Message.StartsWith("无法连接本机")?" adb":
                error.Message.StartsWith("ADB 已连接")?" exec":error.Message.Contains("屏幕")?" display":" helper";
            throw;
        }
        finally
        {
            live.Cancel();
            try{await serve;}catch{}
            Window.AddFlags(WindowManagerFlags.Secure);
            SetContentView(form);
        }
    }
    // 不保存帧、不回传整图，比对专用页中央已知纯色的亮度与色度。
    private static int GatewayLuma(PhoneSample key,int x,int y)
    {
        using var format=MediaFormat.CreateVideoFormat("video/avc",key.Width,key.Height)!;
        format.SetInteger("color-format",0x7f420888);
        using var decoder=MediaCodec.CreateDecoderByType("video/avc")!;
        decoder.Configure(format,null,null,0);
        decoder.Start();
        try
        {
            int input=decoder.DequeueInputBuffer(3000000);
            if(input<0)throw new TimeoutException();
            decoder.GetInputBuffer(input)!.Put(key.Data);
            decoder.QueueInputBuffer(input,0,key.Data.Length,1000,MediaCodecBufferFlags.EndOfStream);
            using var info=new MediaCodec.BufferInfo();
            for(int i=0;i<40;i++)
            {
                int id=decoder.DequeueOutputBuffer(info,200000);
                if(id<0)continue;
                try
                {
                    using var image=decoder.GetOutputImage(id)??throw new InvalidDataException();
                    var planes=image.GetPlanes()!;
                    if(planes.Length!=3)throw new InvalidDataException();
                    int Value(int n,int dx=0)
                    {
                        int step=n==0?1:2;
                        var plane=planes[n];
                        int offset=y/step*plane.RowStride+(x+dx)/step*plane.PixelStride;
                        return plane.Buffer!.Get(offset)&255;
                    }
                    foreach(int dx in new[]{-4,0,4})
                        if(Value(0,dx) is <130 or >185 || Value(1,dx) is <100 or >160 || Value(2,dx) is <20 or >98)
                            throw new InvalidDataException();
                    return Value(0);
                }
                finally{decoder.ReleaseOutputBuffer(id,false);}
            }
            throw new TimeoutException();
        }
        finally{decoder.Stop();}
    }
}
#endif
