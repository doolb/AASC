using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using VirtualDesktopClient.Native;

namespace Aasc.Streamer.BrowserMedia;

internal sealed class ScrcpyDevice(NativeConfig config,NativeEndpoint endpoint):IPhoneSource
{
    internal const string Version="4.1";
    private const string DexDigest="1db6a86686f798c951e5f40d41a253264ce4969dee2b809932a3ff6af1bd3abf";
    internal NativeEndpoint Endpoint=>endpoint;
    public string TargetId=>endpoint.Id;
    public IPhoneKeys CreateKeys(int display)=>new DexKeyboard(this,display);
    private readonly SemaphoreSlim mappings=new(1,1);
    private int incomplete;
    internal bool CleanupIncomplete=>Volatile.Read(ref incomplete)!=0;
    internal void Incomplete()
    {
        if(Interlocked.Exchange(ref incomplete,1)==0)
            Console.Error.WriteLine("手机本轮清理未完成。请核对设备连接和本轮映射，不要批量移除其他设备的转发。");
    }
    // 一次 ADB 查询超时不能阻断其他资源的回收。只重试幂等操作，每次移除前再次核对归属。
    private async Task<bool> Retry(Func<CancellationToken,Task> action)
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(6));
        for(int i=0;i<3 && !deadline.IsCancellationRequested;i++)
        {
            using var attempt=CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
            attempt.CancelAfter(2500);
            try{await action(attempt.Token);return true;}
            catch(Exception e)when(e is IOException or OperationCanceledException or InvalidOperationException)
            {
                if(i<2 && !deadline.IsCancellationRequested)await Task.Delay(75*(i+1));
            }
        }
        Incomplete();
        return false;
    }
    internal Task<bool> RemoveFile(string path)
    {
        if(!System.Text.RegularExpressions.Regex.IsMatch(path,
            @"\A/data/local/tmp/vd-(?:scrcpy-[0-9a-f]{8}\.jar|dex-key-[0-9a-f]{32}\.dex)\z"))
            throw new UnauthorizedAccessException();
        return Retry(ct=>Run(ct,"shell","rm","-f",path,path+".arm64.flock",path+".arm.flock",
            path+".x86.flock",path+".x86_64.flock"));
    }
    internal async Task<bool> RemoveForward(string binding,string name)
    {
        // 两个画面共享同一个设备对象。在同一手机上串行核对映射，避免预览与主屏交错使用旧快照。
        await mappings.WaitAsync();
        try
        {
            return await Retry(async ct=>{
                string text=await Run(ct,"forward","--list");
                if(text.Split('\n').Any(row=>row.Split(' ',StringSplitOptions.RemoveEmptyEntries)
                    .SequenceEqual(new[]{endpoint.Serial,binding,"localabstract:"+name})))
                    await Run(ct,"forward","--remove",binding);
            });
        }
        finally{mappings.Release();}
    }
    private const string SnapshotCommand=
        "getprop ro.serialno; getprop ro.build.version.sdk; if test -w /dev/uhid; then echo yes; else echo no; fi; "+
        "echo --VD-DISPLAY--; dumpsys display | grep -E 'DisplayDeviceInfo|mCurrentLayerStack=|mDisplayId=|mLayerStack=|mHasContent=|mPrimaryDisplayDevice=|mBaseDisplayInfo=|mOverrideDisplayInfo=|mIsEnabled='; "+
        "echo --VD-DEX--; dumpsys desktopmode 2>/dev/null | grep -E '^ *m(DesktopDisplayId|ConnectedDisplay)='; "+
        "echo --VD-INPUT--; dumpsys input | grep -E 'ViewportExternal:|Viewport: displayId=|FocusedDisplayId|Focused display id'; "+
        "dumpsys window displays | grep -E 'mTopFocusedDisplayId=|mFocusedDisplayId=|^  Display: mDisplayId=|^    mCurrentFocus=' | "+
        "sed -E 's/(Window\\{[0-9a-fA-F]+).*/\\1}/'; "+
        "dumpsys window windows | grep '^  mCurrentFocus=Window' | cut -d' ' -f3 | sed 's/mCurrentFocus=/vdGlobalFocus=/'; true";
    private Process Start(params string[] args)
    {
        var info=new ProcessStartInfo(config.Adb!){UseShellExecute=false,RedirectStandardOutput=true,
            RedirectStandardError=true,RedirectStandardInput=true,CreateNoWindow=true,StandardOutputEncoding=Encoding.UTF8};
        info.ArgumentList.Add("-s");info.ArgumentList.Add(endpoint.Serial!);
        foreach(string arg in args)info.ArgumentList.Add(arg);
        try{return Process.Start(info)??throw new NativeFailure("offline");}
        catch(System.ComponentModel.Win32Exception){throw new NativeFailure("offline");}
    }

    internal Process StartDexKeyboard(string path,int display,string digest)
    {
        if(!endpoint.DexKeyboard || display<=0 || !NativeConfig.Hash(digest) ||
            !System.Text.RegularExpressions.Regex.IsMatch(path,@"\A/data/local/tmp/vd-dex-key-[0-9a-f]{32}\.dex\z"))
            throw new UnauthorizedAccessException();
        return Start("shell","-T",$"f={path}; test \"$(sha256sum $f | cut -d' ' -f1)\" = {digest} && "+
            $"CLASSPATH=$f exec app_process / com.aasc.vd.dex.DexKeyboard {display}");
    }

    // 诊断信息只在内存内判定离线、待用户确认等情况，不传至信令对端或写入日志。
    private static async Task<string> Limited(StreamReader reader,CancellationToken token)
    {
        StringBuilder output=new();
        var buffer=new char[4096];
        while(await reader.ReadAsync(buffer.AsMemory(),token) is int n && n>0)
        {
            if(output.Length+n>1024*1024)throw new InvalidDataException();
            output.Append(buffer,0,n);
        }
        return output.ToString();
    }
    internal async Task<string> Run(CancellationToken token,params string[] args)
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(8));
        using var p=Start(args);
        try
        {
            var stdout=Limited(p.StandardOutput,deadline.Token);
            var stderr=Limited(p.StandardError,deadline.Token);
            await Task.WhenAll(stdout,stderr,p.WaitForExitAsync(deadline.Token));
            if(p.ExitCode!=0)
                throw new NativeFailure((await stderr).Contains("unauthorized",StringComparison.OrdinalIgnoreCase)?"unauthorized":"offline");
            return (await stdout).Replace("\r","").Trim();
        }
        finally{if(!p.HasExited)try{p.Kill();}catch(InvalidOperationException){}}
    }
    public async Task<ScrcpyDisplays> Inspect(CancellationToken token)
    {
        string[] groups=(await Run(token,"shell",SnapshotCommand)).Split(
            ["--VD-DISPLAY--","--VD-DEX--","--VD-INPUT--"],StringSplitOptions.None);
        string[] props=groups[0].Trim().Split('\n',StringSplitOptions.TrimEntries);
        if(groups.Length!=4 || props.Length!=3 || !int.TryParse(props[1],out int sdk) || sdk<21)
            throw new NativeFailure("unsupported");
        string hash=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(props[0])));
        if(props[0] is "" or "unknown" || !hash.Equals(endpoint.DeviceSha256,StringComparison.OrdinalIgnoreCase))
            throw new NativeFailure("identity");
        return ScrcpyDisplays.Parse(groups[1],groups[2],groups[3],sdk,props[2]=="yes",
            new PhonePolicy(endpoint.Id,endpoint.Screens!,endpoint.Sdk,endpoint.Mouse,endpoint.DexMouse,
                endpoint.Keyboard,endpoint.UhidKeyboard,endpoint.DexKeyboard && DexKeyboard.Installed));
    }
    internal async Task<ScrcpyDisplays> Stable(CancellationToken token)
    {
        var a=await Inspect(token);
        await Task.Delay(130,token);
        var b=await Inspect(token);
        if(a.Revision!=b.Revision)throw new NativeFailure("topology");
        return b;
    }
    public async Task Dex(int display,bool tap,int x,int y,CancellationToken token)
    {
        // 仅兼容已核对摘要的 Note 8 本地适配器。不存在或不匹配时不下载、不替换。
        if(!endpoint.DexMouse || display<=0 || x<0 || y<0)throw new UnauthorizedAccessException();
        string action=tap?"tap":"move";
        string result=await Run(token,"shell",
            $"f=/data/local/tmp/dex-mouse.dex; test \"$(sha256sum $f | cut -d' ' -f1)\" = {DexDigest} && "+
            $"CLASSPATH=$f app_process / DexMouse {display} {action} {x} {y}");
        if(!result.StartsWith($"OK display={display} {action} ",StringComparison.Ordinal))throw new NativeFailure("unsupported");
    }

    public async Task<IPhoneMedia> StartServer(CaptureDisplay display,bool preview,bool audio,string mode,
        int maxSize,int fps,int bitrate,CancellationToken token)
    {
        string server=config.Server!;
        if(new FileInfo(server) is not {Exists:true,Length:>0 and <=16777216})throw new NativeFailure("version");
        using(var file=File.OpenRead(server))
        {
            string digest=Convert.ToHexString(await SHA256.HashDataAsync(file,token));
            if(!digest.Equals(config.ServerSha256,StringComparison.OrdinalIgnoreCase))throw new NativeFailure("version");
        }
        config.Check();
        var upstream=new ScrcpyServer(this);
        try
        {
            using var startup=CancellationTokenSource.CreateLinkedTokenSource(token);
            startup.CancelAfter(TimeSpan.FromSeconds(15));
            var ct=startup.Token;
            await Run(ct,"push",server,upstream.Path);
            string remoteDigest=await Run(ct,"shell","sha256sum",upstream.Path);
            if(!remoteDigest.StartsWith(config.ServerSha256+" ",StringComparison.OrdinalIgnoreCase))
                throw new NativeFailure("version");
            await upstream.Forward(ct);
            bool control=mode=="sdk" || PhoneModes.Relative(mode);
            // Note 8 的 Android 9 在携带全部冗余选项时，两个编码器都会在首帧前退出。
            // 固定 4.1 默认 H.264 / Opus 以及四种元数据开关。只传非默认项，控制时显式禁止唤醒和剪贴板同步。
            string input=control?"clipboard_autosync=false power_on=false":"control=false";
            string command=$"CLASSPATH={upstream.Path} exec app_process / com.genymobile.scrcpy.Server {Version} "+
                $"scid={upstream.Id} tunnel_forward=true "+(audio?"":"audio=false ")+input+
                $" display_id={display.DisplayId} max_size={maxSize} max_fps={fps} video_bit_rate={bitrate} cleanup=false";
            // PID 由本轮专用 shell 回报，清理时须再匹配同一 scid。
            upstream.Launch(Start("shell","echo $$; "+command));
            await upstream.Connect(audio,control,ct);
            return upstream;
        }
        catch
        {
            await upstream.DisposeAsync();
            throw;
        }
    }
}

internal sealed class ScrcpyServer(ScrcpyDevice device):IPhoneMedia
{
    internal string Id {get;}=RandomNumberGenerator.GetInt32(1,int.MaxValue).ToString("x8");
    internal string Path=>"/data/local/tmp/vd-scrcpy-"+Id+".jar";
    internal string SocketName=>"scrcpy_"+Id;
    private EndPoint local=null!;
    private string? binding;
    private DirectoryInfo? folder;
    private readonly List<NetworkStream> clients=[];
    private Process? server;
    private Task? output,errors;
    private int disposed,pid;
    public Stream Video {get;private set;}=null!;
    public Stream? Audio {get;private set;}
    public Stream? Control {get;private set;}
    internal void Launch(Process process)
    {
        server=process;
        output=Discard();
        errors=server.StandardError.BaseStream.CopyToAsync(Stream.Null);
        async Task Discard()
        {
            string? first=await process.StandardOutput.ReadLineAsync();
            if(int.TryParse(first,out int value) && value>1)Volatile.Write(ref pid,value);
            await process.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
        }
    }
    internal async Task Forward(CancellationToken token)
    {
        if(OperatingSystem.IsLinux())
        {
            // 本机 Unix 套接字位于当前用户独占的目录，既不占 TCP 端口，也不能经通用端口转发访问。
            folder=Directory.CreateTempSubdirectory("vd-sc-");
            string name=System.IO.Path.Combine(folder.FullName,"socket");
            if(name.Any(char.IsWhiteSpace) || Encoding.UTF8.GetByteCount(name)>104)
                throw new NativeFailure("unsupported");
            local=new UnixDomainSocketEndPoint(name);
            binding="localfilesystem:"+name;
            await device.Run(token,"forward","--no-rebind",binding,"localabstract:"+SocketName);
            return;
        }
        string result=await device.Run(token,"forward","tcp:0","localabstract:"+SocketName);
        if(!int.TryParse(result,out int port) || port is <1024 or >65535)throw new NativeFailure("offline");
        binding="tcp:"+port;
        local=new IPEndPoint(IPAddress.Loopback,port);
        NativeConfig.Protect(port);
    }
    private async Task<NetworkStream> Open(CancellationToken token)
    {
        var socket=new Socket(local.AddressFamily,SocketType.Stream,ProtocolType.Unspecified);
        try
        {
            if(local is IPEndPoint)socket.NoDelay=true;
            await socket.ConnectAsync(local,token);
            return new NetworkStream(socket,ownsSocket:true);
        }
        catch {socket.Dispose();throw;}
    }
    internal async Task Connect(bool audio,bool control,CancellationToken token)
    {
        // 正向映射能早于服务端开始监听。探测字节只在第一条流出现一次。
        byte[] dummy=new byte[1];
        while(true)
        {
            if(server!.HasExited)throw new NativeFailure("version");
            token.ThrowIfCancellationRequested();
            NetworkStream? socket=null;
            try
            {
                socket=await Open(token);
                await socket.ReadExactlyAsync(dummy,token);
                if(dummy[0]!=0)throw new NativeFailure("version");
                clients.Add(socket);Video=socket;
                break;
            }
            catch(Exception e)when(e is SocketException or IOException && e is not NativeFailure)
            {
                socket?.Dispose();await Task.Delay(80,token);
            }
            catch{socket?.Dispose();throw;}
        }
        if(audio){var c=await Open(token);clients.Add(c);Audio=c;}
        if(control){var c=await Open(token);clients.Add(c);Control=c;}
        // 设备名不是标识，不对外公开。其余头部和压缩码流由原流转发器处理。
        await Video.ReadExactlyAsync(new byte[64],token);
        // 视频、音频和控制连接均由上游接受后，ADB 监听器已无用途。与 scrcpy 4.1 一样，
        // 立即移除这一路的监听，已连接的流保持可用。避免两路序列化重试耗尽切屏关闭期限。
        if(!await ReleaseForward())throw new NativeFailure("cleanup");
        token.ThrowIfCancellationRequested();
    }

    private async Task<bool> ReleaseForward()
    {
        if(binding==null)return true;
        if(!await device.RemoveForward(binding,SocketName))return false;
        if(local is IPEndPoint ep)NativeConfig.Unprotect(ep.Port);
        binding=null;
        return true;
    }

    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        foreach(var c in clients)c.Dispose();
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(6));
        async Task<string> BestEffort(params string[] args)
        {
            try{return await device.Run(deadline.Token,args);}catch(Exception){return "";}
        }
        if(server!=null)
        {
            try{await server.WaitForExitAsync().WaitAsync(TimeSpan.FromMilliseconds(800));}
            catch(TimeoutException)
            {
                int owned=Volatile.Read(ref pid);
                if(owned>1)await BestEffort("shell",$"tr '\\0' '\\n' </proc/{owned}/cmdline | grep -qx scid={Id} && kill {owned}");
                if(!server.HasExited)try{server.Kill();}catch(InvalidOperationException){}
            }
            try{await Task.WhenAll(output!,errors!).WaitAsync(deadline.Token);}catch(Exception){}
            server.Dispose();
        }
        // 旧版 ART 可能产生本轮文件的 .flock。只删除本轮完整名称，文件和端口回收各自限时。
        var files=device.RemoveFile(Path);
        // 启动中途取消或上次解除失败时，仍按设备、绑定和本次 scid 再核对归属。
        await ReleaseForward();
        if(folder!=null)
        {
            try
            {
                File.Delete(System.IO.Path.Combine(folder.FullName,"socket"));
                folder.Delete();
            }
            catch(Exception e)when(e is IOException or UnauthorizedAccessException){device.Incomplete();}
        }
        await files;
    }
}
