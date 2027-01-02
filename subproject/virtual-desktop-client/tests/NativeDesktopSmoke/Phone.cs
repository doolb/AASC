using System.Diagnostics;
using VirtualDesktopClient.Native;

internal static class Phone
{
    // 帧只通过内存管道交给本地解码器。控制和状态测试只运行于合成设备。
    private static async Task CheckFrame(PhoneSample frame,CancellationToken token)
    {
        var info=new ProcessStartInfo("ffmpeg"){UseShellExecute=false,RedirectStandardInput=true,
            RedirectStandardOutput=true,RedirectStandardError=true};
        foreach(string arg in new[]{"-hide_banner","-loglevel","error","-nostdin","-xerror","-threads","1",
            "-f","h264","-i","pipe:0","-frames:v","1","-f","rawvideo","-pix_fmt","yuv420p","-threads","1","pipe:1"})
            info.ArgumentList.Add(arg);
        using var ff=Process.Start(info)!;
        try
        {
            var drain=ff.StandardError.BaseStream.CopyToAsync(Stream.Null,token);
            var source=ff.StandardInput.BaseStream;
            await source.WriteAsync(frame.Data,token);
            source.Close();
            var output=ff.StandardOutput.BaseStream;
            byte[] buffer=new byte[16384];
            int total=0;
            while(true)
            {
                int n=await output.ReadAsync(buffer,token);
                if(n==0)break;
                total+=n;
            }
            await ff.WaitForExitAsync(token);await drain;
            if(ff.ExitCode!=0 || total!=frame.Width*frame.Height*3/2)throw new Exception("H.264 decode");
            Console.WriteLine($"decoded {(frame.Preview?"preview":"main")} {frame.Width}x{frame.Height}");
        }
        finally{if(!ff.HasExited)ff.Kill();}
    }

    // 仅用没有任何物理网卡的隔离测试网络。手机端只编码专用测试页自己绘制的颜色。
    internal static async Task Cross(string root)
    {
        string code=Environment.GetEnvironmentVariable("VD_TEST_PHONE_CODE")??"";
        string port=Environment.GetEnvironmentVariable("VD_TEST_PHONE_PORT")??"";
        var adapters=System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces();
        if(!OperatingSystem.IsLinux() || adapters.Length!=1 ||
            adapters[0].NetworkInterfaceType!=System.Net.NetworkInformation.NetworkInterfaceType.Loopback ||
            code.Length!=32 || !code.All(char.IsAsciiHexDigitLower))throw new InvalidOperationException("需要专用测试通道");
        using var timer=new CancellationTokenSource(85000);
        var token=timer.Token;
        var profiles=new NativeProfiles(root);
        using var login=MobileLogin.Viewer("  验收🌏 "+code+"  ");
        var p=new NativeProfile{Protocol="scrcpy",Route=NativeRoute.Mobile,Gateway="192.168.226.10",
            GatewayPort=NativeProfile.ParsePort(port),PhoneLogin=login};
        using(var wrong=MobileLogin.Viewer("previous"))
        {
            try
            {
                await profiles.DiscoverPhone(p with{PhoneLogin=wrong},_=>{},token);
                throw new InvalidOperationException("旧令牌仍然有效");
            }
            catch(System.Security.Authentication.AuthenticationException){}
        }
        var (target,topology)=await profiles.DiscoverPhone(p,Console.WriteLine,token);
        if(target.Name!="VD fixture" || topology.Screens is not [{Width:384,Height:216,Modes:["view"]}])
            throw new InvalidOperationException("专用屏幕不匹配");
        p=p with{TargetId=target.Id,TargetName=target.Name};
        p.Validate();
        var ready=new TaskCompletionSource<PhoneSample>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var viewer=new NativeSession(profiles,p,Console.WriteLine,(_,_,_)=>throw new NotSupportedException());
        viewer.Video+=frame=>{if(frame.KeyFrame)ready.TrySetResult(frame);};
        var play=viewer.RunAsync("",NativeChoices.Phone(topology.Screens[0],null,"view",false,0),topology.Revision);
        await await Task.WhenAny(play,ready.Task).WaitAsync(token);
        if(!ready.Task.IsCompletedSuccessfully || viewer.Phone==null || viewer.Phone.Enabled)
            throw new IOException("未收到预期的只读画面");
        var first=await ready.Task;
        await CheckFrame(first,token);
        var channel=viewer.Phone;
        channel.Presented(first.Generation);
        profiles.Save(p);
        if(profiles.Load().Single().PhoneLogin!=null || File.ReadAllText(Path.Combine(root,"native-desktops.json")).Contains(code))
            throw new InvalidOperationException("历史不应保留令牌");
        viewer.Dispose();
        await play.WaitAsync(token);
        if(!channel.ClosedByGateway)throw new IOException("缺少停止回执");
        Console.WriteLine("PASS Android Keystore rotated token, desktop discovery, AVC decode, history and closed");
    }

    internal static async Task Run(NativeGatewaySession gateway,NativeTarget target,string mode,CancellationToken token)
    {
        bool live=Environment.GetEnvironmentVariable("VD_TEST_READONLY")=="1";
        bool dedicated=Environment.GetEnvironmentVariable("VD_TEST_PROBE")=="1";
        if(dedicated && (live || mode is not ("sdk" or "dex" or "uhid" or "uhid-keyboard" or "dex-keys" or "uhid-dex")))throw new InvalidOperationException("invalid probe mode");
        if(live && mode!="view")throw new InvalidOperationException("only view test is permitted");
        using var phone=new ScrcpyClient(gateway,target,Console.WriteLine);
        var topology=await phone.InspectAsync(token);
        var main=topology.Screens!.Single(x=>x.Role==(mode=="sdk"?"phone":"dex"));
        Console.WriteLine("mode "+main.Role+" available="+main.Available+" options="+string.Join(",",main.Modes));
        var preview=dedicated?null:topology.Screens!.SingleOrDefault(x=>x.Id!=main.Id && x.Available);
        if(preview==null && !dedicated)throw new InvalidOperationException("没有可用预览");
        string? scenario=dedicated || live?null:Environment.GetEnvironmentVariable("VD_SC_CASE");
        string? fixture=Environment.GetEnvironmentVariable("VD_FAKE");
        void Signal(string name)
        {
            if(dedicated || live || fixture==null || !Path.GetFileName(fixture).StartsWith("vd-sc-"))
                throw new InvalidOperationException("非模拟环境");
            File.WriteAllText(Path.Combine(fixture,name),"1");
        }
        // 合成设备的 ADB 动作可能在本地排队。读取夹具收到的事件，避免固定等待先于实际投递结束。
        async Task Received(string entry)
        {
            if(dedicated || live || fixture==null || !Path.GetFileName(fixture).StartsWith("vd-sc-"))
                throw new InvalidOperationException("非模拟环境");
            long deadline=Environment.TickCount64+15000;
            while(!File.ReadAllLines(Path.Combine(fixture,"events")).Contains(entry))
            {
                if(Environment.TickCount64>deadline)throw new TimeoutException("模拟手机未收到 "+entry);
                await Task.Delay(50,token);
            }
        }
        var portrait=new TaskCompletionSource<PhoneSample>(TaskCreationOptions.RunContinuationsAsynchronously);
        var previewDone=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        phone.PreviewEnded+=()=>previewDone.TrySetResult();
        phone.Video+=f=>{if(!f.Preview && f.Generation==2 && f.KeyFrame)portrait.TrySetResult(f);};
        var first=new TaskCompletionSource<PhoneSample>(TaskCreationOptions.RunContinuationsAsynchronously);
        var second=new TaskCompletionSource<PhoneSample>(TaskCreationOptions.RunContinuationsAsynchronously);
        phone.Video+=f=>{if(f.KeyFrame)(f.Preview?second:first).TrySetResult(f);};
        var audio=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        phone.Audio+=data=>{if(data.SequenceEqual(new byte[]{0xf8,0xff,0xfe}))audio.TrySetResult();};
        using var liveToken=CancellationTokenSource.CreateLinkedTokenSource(token);
        var loop=phone.RunAsync(new(main.Id,preview?.Id,mode,!live && !dedicated && mode=="sdk" && topology.Audio,1280,25,2500000),liveToken.Token);
        async Task Verify()
        {
            var sample=await first.Task.WaitAsync(token);
            await CheckFrame(sample,token);
            phone.Presented(sample.Generation);
            if(preview!=null)await CheckFrame(await second.Task.WaitAsync(token),token);
            if(dedicated)
            {
                await InputProbe.Verify(phone,mode,sample,token);
                return;
            }
            if(scenario=="phone-preview-off")
            {
                Signal("preview-off");
                await previewDone.Task.WaitAsync(TimeSpan.FromSeconds(18),token);
                await Task.Delay(1300,token);
                return;
            }
            if(scenario=="phone-route")
            {
                Signal("route");
                await Task.Delay(18000,token);
                throw new Exception("镜像路由变化未锁定");
            }
            if(scenario=="phone-switch")return;
            if(live || mode=="view"){await Task.Delay(1300,token);return;}
            if(mode=="sdk" && topology.Audio)await audio.Task.WaitAsync(token);
            if(PhoneModes.Relative(mode))
            {
                while(!phone.Calibrating)await Task.Delay(20,token);
                phone.Relative(301,-130,1,1);
                phone.Calibrate();
            }
            while(!phone.Enabled)await Task.Delay(25,token);
            if(scenario=="phone-rotate")
            {
                phone.Pointer(20,50,1,0);
                await Task.Delay(200,token);
                Signal("rotate");
                var rotated=await portrait.Task.WaitAsync(TimeSpan.FromSeconds(15),token);
                await CheckFrame(rotated,token);
                if(phone.Enabled || rotated.Width!=216 || rotated.Height!=444)throw new Exception("换代未锁定触点");
                phone.Presented(sample.Generation);
                phone.Pointer(77,77,1,0);
                await Task.Delay(200,token);
                if(phone.Enabled)throw new Exception("旧帧恢复了输入");
                phone.Presented(rotated.Generation);
                while(!phone.Enabled)await Task.Delay(25,token);
                phone.Pointer(15,338,1,0);phone.Pointer(15,338,0,0);
                await Received("portrait 1 15 338");
                return;
            }
            if(scenario=="phone-lost-focus")
            {
                if(!phone.Keyboard)throw new Exception("未授权");
                phone.Key(29,true);
                await Received("keyboard 0 0 4 0 0 0 0 0");
                Signal("no-focus");
                phone.Key(30,true);
                while(phone.Keyboard)await Task.Delay(25,token);
                phone.Key(31,true);
                if(!phone.Enabled)throw new Exception("鼠标不可用");
                await Task.Delay(300,token);
                return;
            }
            if(PhoneModes.Relative(mode))
            {
                if(PhoneModes.Keys(mode))
                {
                    if(!phone.Keyboard)throw new Exception("keyboard locked");
                    phone.Key(59,true);phone.Key(29,true);phone.Key(29,false);phone.Key(59,false);
                }
                phone.Relative(0,0,4,1);
                phone.Relative(0,0,0,0);
            }
            else
            {
                phone.Pointer(20,50,1,0);
                phone.Pointer(30,50,1,0);
                phone.Pointer(30,50,0,0);
                phone.Pointer(60,80,0,1);
                phone.Key(29,true);phone.Key(29,false);
            }
            phone.Pause(true);
            phone.Pointer(180,180,1,0);
            phone.Relative(111,111,1,1);
            phone.Key(29,true);
            await Received(mode switch {
                "dex-keys"=>"samsung closed",
                "sdk"=>"key 1 29",
                "dex"=>"dex tap 100 250",
                _=>"mouse destroy"});
            await Task.Delay(180,token);
        }
        var verify=Verify();
        if(await Task.WhenAny(loop,verify)==loop)
        {
            try{await loop;}
            catch(IOException e)when(scenario=="phone-route" && e.Message==NativeGatewaySession.Error("topology").Message)
            {
                Console.WriteLine("PASS changed HDMI route rejected");
                return;
            }
        }
        await verify;
        if(loop.IsCompleted)await loop;
        long closing=Environment.TickCount64;
        liveToken.Cancel();
        try{await loop;}catch(OperationCanceledException){}
        if(!phone.ClosedByGateway)throw new InvalidOperationException("网关未确认释放手机");
        Console.WriteLine($"frames {phone.Frames} preview {phone.PreviewFrames} bytes {phone.Received} cleanupMs {Environment.TickCount64-closing}");
    }
}
