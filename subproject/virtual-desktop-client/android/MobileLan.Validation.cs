#if VD_TEST_PROFILE
using Android.Opengl;
using Android.Views;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

// 全部颜色由本进程绘制，只把 Surface 交给编码器，不申请手机屏幕采集。
public sealed partial class NativeDesktopActivity
{
    private static void SyntheticSurface(Surface surface)
    {
        const int none=0x3038;
        int[] attrs=[0x3024,8,0x3023,8,0x3022,8,0x3040,4,0x3142,1,none];
        var display=EGL14.EglGetDisplay(EGL14.EglDefaultDisplay);
        if(!EGL14.EglInitialize(display,new int[1],0,new int[1],0))throw new IOException("egl");
        try
        {
            var config=new EGLConfig[1];
            var n=new int[1];
            if(!EGL14.EglChooseConfig(display,attrs,0,config,0,1,n,0) || n[0]!=1)throw new IOException("config");
            var context=EGL14.EglCreateContext(display,config[0],EGL14.EglNoContext,[0x3098,2,none],0);
            var output=EGL14.EglCreateWindowSurface(display,config[0],surface,[none],0);
            try
            {
                if(!EGL14.EglMakeCurrent(display,output,output,context))throw new IOException("current");
                for(int i=0;i<3;i++)
                {
                    GLES20.GlClearColor(.20f,.45f+.1f*i,.82f,1);
                    GLES20.GlClear(GLES20.GlColorBufferBit);
                    EGLExt.EglPresentationTimeANDROID(display,output,(i+1)*33000000L);
                    if(!EGL14.EglSwapBuffers(display,output))throw new IOException("swap");
                }
            }
            finally
            {
                EGL14.EglMakeCurrent(display,EGL14.EglNoSurface,EGL14.EglNoSurface,EGL14.EglNoContext);
                EGL14.EglDestroySurface(display,output);
                EGL14.EglDestroyContext(display,context);
            }
        }
        finally{EGL14.EglTerminate(display);}
    }
    private static bool KeyReady(MemoryStream stream)
    {
        var bytes=stream.GetBuffer().AsSpan(0,(int)stream.Length);
        for(int at=4;at+12<=bytes.Length;)
        {
            var part=ScrcpyWire.Header(bytes.Slice(at,12),false);
            at+=12+part.Length;
            if(at<=bytes.Length && part.KeyFrame)return true;
        }
        return false;
    }
    private static async Task<string> TestEncode(int w,int h,CancellationToken token)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(12000);
        using var output=new MemoryStream();
        var writer=new MobileAvcWriter(output);
        await MobileLanCapture.Encode(writer,w,h,30,1000000,SyntheticSurface,()=>!KeyReady(output),()=>{},timeout.Token);
        output.Position=0;
        if(await ScrcpyWire.ReadCodec(output,null,token)!=ScrcpyWire.VideoCodec)throw new InvalidDataException();
        var header=new byte[12];
        byte[] config=[];
        while(output.Position<output.Length)
        {
            output.ReadExactly(header);
            var frame=ScrcpyWire.Header(header,false);
            if(frame.Session && (frame.Width!=w || frame.Height!=h))throw new InvalidDataException();
            byte[] data=new byte[frame.Length];
            output.ReadExactly(data);
            if(frame.Config)config=data;
            if(frame.KeyFrame && config.Length>0)return Convert.ToBase64String([..config,..data]);
        }
        throw new InvalidDataException();
    }
    // 只编入专用验收包。使用本机编码器处理自行绘制的颜色，绝不构造虚拟显示或读取设备画面。
    private async Task TestPhoneToken(Func<string,Task> report,string code,CancellationToken token)
    {
        using var limit=CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(150));
        try
        {
            MobileTokenStore.Save(this,"previous");
            MobileTokenStore.Save(this,"  验收🌏 "+code+"  ");
            using var login=MobileTokenStore.Load(this)??throw new InvalidOperationException();
            using var own=MobileLanService.Store(this).EnsureCertificate("vd-mobile").Certificate;
            using var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);
            listener.Start(2);
            int port=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
            var host=new MobileLanHost(own,login,"VD fixture",()=>(384,216),
                (output,_,cancel)=>MobileLanCapture.Encode(new MobileAvcWriter(output),384,216,30,1000000,
                    SyntheticSurface,()=>true,()=>{},cancel),_=>limit.Cancel());
            await report("phone ready "+port);
            try{await host.Run(listener,limit.Token);}
            catch(OperationCanceledException)when(host.Started && !token.IsCancellationRequested){}
            // 首次观看必须实际启动，停止回执后必须已释放对接收端临时证书的绑定。
            if(login.Bound || !host.Started)throw new InvalidOperationException();
        }
        finally{MobileTokenStore.Save(this,null);}
    }

    private async Task TestEncoder(CancellationToken token)
    {
        var a=await Task.Run(()=>TestEncode(384,216,token),token);
        var b=await Task.Run(()=>TestEncode(216,384,token),token);
        await ProbeVideo(a,b,token,216,384);
    }
    private async Task TestLocalShell(string code,Func<Task> ready,CancellationToken token)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(55000);
        using var output=new MemoryStream();
        nativeError="connect";
        using var own=MobileLanService.Store(this).EnsureCertificate("vd-mobile").Certificate;
        await using var shell=await MobileLanShell.Wait(code,own,ready,timeout.Token);
        nativeError="video";
        try
        {
            await shell.Video(output,new("open",MaxSize:1024),timeout.Token);
        }
        catch(EndOfStreamException){}
        if(!output.ToArray().AsSpan().SequenceEqual(Convert.FromHexString("683236348000000000000140000000F040000000000000000000000401020304")))
            throw new InvalidDataException("验证包没有收到约定的测试数据");
    }
}
#endif
