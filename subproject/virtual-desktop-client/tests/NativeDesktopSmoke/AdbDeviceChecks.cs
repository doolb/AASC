using System.Diagnostics;
using VirtualDesktopClient.Native;

// 真机独立验收。默认仅请求显示器能力，不读屏、不注入、不扫描。DeX 专用测试必须由脚本逐步确认。
internal static class AdbDeviceChecks
{
    internal static async Task Inspect(string address,string channel)
    {
        var (host,port)=NativeProfile.PhoneEndpoint(NativeRoute.Adb,address,"");
        var profile=new NativeProfile{Protocol="scrcpy",Route=NativeRoute.Adb,Gateway=host,GatewayPort=port};
        using var end=new CancellationTokenSource(TimeSpan.FromMinutes(2));
        var token=end.Token;
        if(channel=="direct")
        {
            // 仅在机主能亲自核对本轮调试指纹时选择。测试密钥为进程内临时身份。
            var profiles=new NativeProfiles(Path.GetTempPath());
            try
            {
                var result=await profiles.DiscoverPhone(profile,Console.WriteLine,token);
                Print(result.Topology);
            }
            finally{profiles.ReleaseAdb();}
            return;
        }
        bool dedicated=channel=="dedicated-dex" && Environment.GetEnvironmentVariable("VD_DEDICATED_DEX_PAGE")=="1";
        if(!dedicated && channel!="authorized-cli")throw new ArgumentException("指定 direct 或 authorized-cli");
        int[]? bounds=dedicated?await Page("page",token):null;
        // 使用已经获得授权的官方工具单独验收屏幕组件，不读取电脑密钥，不代替客户端的独立授权。
        string entry=AdbScreenBundle.Command();
        var process=new ProcessStartInfo("adb"){RedirectStandardInput=true,RedirectStandardOutput=true,
            RedirectStandardError=true,UseShellExecute=false,ArgumentList={"-s",host+":"+port,"shell","-T",entry}};
        using var child=Process.Start(process)??throw new InvalidOperationException();
        try
        {
            using var wire=new Duplex(child.StandardOutput.BaseStream,child.StandardInput.BaseStream);
            await AdbScreenBundle.Start(wire,token);
            var grant=new PhoneGrant(port,true,true,true,true,true,true);
            await using(var agent=new PhoneAgentWire(grant,wire))
            {
                for(int round=0;round<2;round++)
                {
                    bool kept=false;
                    var screen=new AdbScreenSession(agent,grant,_=>{},_=>kept=true);
                    await using(var gateway=await NativeGatewaySession.DirectAdb(screen,token))
                    {
                        using var phone=new ScrcpyClient(gateway,gateway.Targets.Single(),_=>{});
                        var topology=await phone.InspectAsync(token);
                        Print(topology);
                        if(bounds!=null && round==1)
                        {
                            await CheckDex(phone,topology,bounds,token);
                            break;
                        }
                        await gateway.Link.SendAsync(new("stop"),token);
                        gateway.CompletedListing();
                    }
                    if(!kept)throw new IOException("查屏后没有复用调试通道");
                }
            }
            await child.WaitForExitAsync(token);
            if(child.ExitCode!=0)throw new IOException("手机端屏幕组件没有正常退出");
            Console.WriteLine("PASS real device helper startup, display enumeration twice, cleanup via authorized CLI");
        }
        finally{if(!child.HasExited)child.Kill();}
    }
    private static async Task<int[]> Page(string step,CancellationToken token)
    {
        Console.WriteLine("probe "+step);
        string text=await Console.In.ReadLineAsync(token)??throw new EndOfStreamException();
        if(text.Length>56 || text.Any(c=>c!=' ' && !char.IsAsciiDigit(c)))throw new InvalidDataException();
        int[] bounds=text.Split(' ').Select(int.Parse).ToArray();
        if(bounds.Length!=4 || bounds.Any(x=>x is <1 or >16384) || bounds[0]>=bounds[2] || bounds[1]>=bounds[3])
            throw new InvalidDataException();
        return bounds;
    }
    // 只校验独立色块页的三个采样点，帧只在进程管道中流过，不落盘。
    private static async Task Color(PhoneSample sample,int x,int y,CancellationToken token)
    {
        var start=new ProcessStartInfo("ffmpeg"){RedirectStandardInput=true,RedirectStandardOutput=true,
            RedirectStandardError=true,UseShellExecute=false,ArgumentList={"-nostdin","-v","error","-threads","1",
                "-f","h264","-i","pipe:0","-frames:v","1","-pix_fmt","yuv420p","-f","rawvideo","pipe:1"}};
        using var decoder=Process.Start(start)??throw new IOException();
        try
        {
            int area=checked(sample.Width*sample.Height);
            if(area>1100000 || x<6 || y<6 || x>=sample.Width-6 || y>=sample.Height-6)throw new InvalidDataException();
            var frame=new byte[area*3/2];
            var read=decoder.StandardOutput.BaseStream.ReadExactlyAsync(frame,token);
            await decoder.StandardInput.BaseStream.WriteAsync(sample.Data,token);
            decoder.StandardInput.Close();
            await read;
            await decoder.WaitForExitAsync(token);
            if(decoder.ExitCode!=0)throw new InvalidDataException();
            foreach(int dx in new[]{-4,0,4})
            {
                int i=(x+dx)/2+y/2*(sample.Width/2);
                if(frame[x+dx+y*sample.Width] is <130 or >185 || frame[area+i] is <100 or >160 ||
                    frame[area+area/4+i] is <20 or >98)throw new InvalidDataException("不是专用测试页的颜色");
            }
        }
        finally{if(!decoder.HasExited)decoder.Kill();}
    }
    private static async Task CheckDex(ScrcpyClient phone,NativeNotice list,int[] pos,CancellationToken token)
    {
        async Task Verify(string step)
        {
            if(!(await Page(step,token)).SequenceEqual(pos))throw new InvalidOperationException("测试页发生变化");
        }
        var screen=list.Screens!.Single(s=>s.Role=="dex" && s.Available && s.Modes.Contains("dex-keys"));
        if(screen.Width!=pos[2] || screen.Height!=pos[3])throw new InvalidDataException();
        var ready=new TaskCompletionSource<PhoneSample>(TaskCreationOptions.RunContinuationsAsynchronously);
        phone.Video+=f=>{if(f.KeyFrame && !f.Preview)ready.TrySetResult(f);};
        await Verify("focus");
        var play=phone.RunAsync(NativeChoices.Phone(screen,null,"dex-keys",false,0),token);
        try
        {
            if(await Task.WhenAny(ready.Task,play).WaitAsync(token)==play){await play;throw new IOException();}
            var frame=await ready.Task;
            int x=(int)Math.Round(pos[0]*(double)(frame.Width-1)/(screen.Width-1));
            int y=(int)Math.Round(pos[1]*(double)(frame.Height-1)/(screen.Height-1));
            await Color(frame,x,y,token);
            phone.Presented(frame.Generation);
            long end=Environment.TickCount64+6000;
            while(!phone.Enabled && Environment.TickCount64<end)await Task.Delay(60,token);
            if(!phone.Enabled)throw new InvalidOperationException("未启用专用页输入");
            await Verify("before-tap");
            phone.Pointer(x,y,1,0);phone.Pointer(x,y,0,0);
            await Verify("tapped");
            await Verify("before-key");
            if(!phone.Keyboard)throw new InvalidOperationException("焦点未授权键盘");
            phone.Key(29,true);phone.Key(29,false);
            await Verify("typed");
            Console.WriteLine($"PASS real DeX dedicated test page {frame.Width}x{frame.Height}, color, tap and key");
        }
        finally
        {
            phone.Dispose();
            try{await play;}catch(OperationCanceledException){}
        }
        if(!phone.ClosedByGateway)throw new IOException("移动会话未正常释放");
    }
    private static void Print(NativeNotice topology)
    {
        if(topology.Screens is not {Length:>0} screens)throw new InvalidDataException();
        foreach(var item in screens)Console.WriteLine($"display {item.Role} {item.Width}x{item.Height} available={item.Available} modes={string.Join(',',item.Modes)}");
    }
    private sealed class Duplex(Stream source,Stream sink):Stream
    {
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> b,CancellationToken token=default)=>sink.WriteAsync(b,token);
        public override ValueTask<int> ReadAsync(Memory<byte> b,CancellationToken token=default)=>source.ReadAsync(b,token);
        public override bool CanSeek=>false;
        public override bool CanWrite=>true;
        public override bool CanRead=>true;
        public override long Length=>throw new NotSupportedException();
        public override long Position{get=>throw new NotSupportedException();set=>throw new NotSupportedException();}
        public override long Seek(long offset,SeekOrigin origin)=>throw new NotSupportedException();
        public override void SetLength(long length)=>throw new NotSupportedException();
        public override int Read(byte[] b,int offset,int count)=>throw new NotSupportedException();
        public override void Write(byte[] b,int offset,int count)=>throw new NotSupportedException();
        public override void Flush()=>sink.Flush();
        protected override void Dispose(bool disposing)
        {
            if(disposing){sink.Dispose();source.Dispose();}
            base.Dispose(disposing);
        }
    }
}
