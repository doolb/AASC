using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using Concentus;

namespace VirtualDesktopClient.Native;

// 每次连接独占一个实例，界面按实例过滤退出后的延迟回调。
internal sealed class NativeSession(NativeProfiles profiles,NativeProfile profile,Action<string> status,
    Func<byte[],int,int,byte[]> jpeg):IDisposable
{
    private readonly CancellationTokenSource stop=new();
    private readonly HashSet<int> keys=[];
    private readonly object inputGate=new();
    private NativeGatewaySession? gateway;
    private IDesktop? desktop;
    private RfbClient? rfb;
    private RdpClient? rdp;
    private ScrcpyClient? phone;
    private int lastX,lastY,lastButtons;
    private volatile bool focused,paused;
    private bool receiveAuto,sendAuto;
    private long updates;
    private readonly long created=Environment.TickCount64;
    private long firstShown=-1,previousFrames,previousPreview;
    internal void Shown()=>Interlocked.CompareExchange(ref firstShown,Environment.TickCount64-created,-1);
    // 界面约每秒采样。主屏显示、主屏接收和预览接收是不同计数，网络 RTT 另列。
    internal string Rates(long interval,long displays,string queue)
    {
        if(interval<1)return "";
        long incoming=Frames,preview=phone?.PreviewFrames??0,first=Interlocked.Read(ref firstShown);
        var rates=$"收 {Math.Max(0,incoming-previousFrames)*1000d/interval:F1} · 显 {Math.Max(0,displays)*1000d/interval:F1} 次/秒";
        if(preview>0)rates+=$" · 预览收 {(preview-previousPreview)*1000d/interval:F1}";
        previousFrames=incoming;previousPreview=preview;
        if(first>=0)rates+=$" · 首帧 {first} ms";
        return rates+queue;
    }
    private int disposed;
    private Exception? failure;
    private readonly long recordRevision=profiles.Revision(profile.Id);
    private string? passwordToSave;
    internal bool SaveConnected()
    {
        if(!Connected)return false;
        return profiles.SaveIfCurrent(Profile,recordRevision,Interlocked.Exchange(ref passwordToSave,null));
    }
    internal PixelSurface Surface {get;}=new();
    internal NativeProfile Profile=>rdp?.RememberedPin is {Length:>0} pin?profile with{ServerPin=pin}:profile;
    internal Func<RdpCertificate,CancellationToken,Task<RdpDecision>>? ConfirmRdp {get;init;}
    internal RfbClipboard? Clipboard=>rfb?.Clipboard;
    internal string SecurityLabel=>NativeChoices.Security[(int)(rfb?.Negotiated??profile.Security)];
    internal ScrcpyClient? Phone=>phone;
    internal string Certificate=>rdp?.Fingerprint??"";
    internal bool Paused=>paused;
    internal string Route=>gateway?.PathLabel??"TCP 直连";
    internal long? Rtt=>gateway?.Rtt;
    internal long Bytes=>rfb?.Received??rdp?.Received??phone?.Received??0;
    internal long Frames=>phone?.Frames??Interlocked.Read(ref updates);
    internal bool Connected=>Frames!=0 && !stop.IsCancellationRequested;
    internal bool Active=>focused && !paused && !stop.IsCancellationRequested && Volatile.Read(ref disposed)==0;
    internal event Action<string>? ClipboardText;
    internal event Action<SensitiveClipboardRequest>? ClipboardSensitive;
    internal event Action<PhoneSample>? Video;
    internal event Action<byte[]>? Audio;
    internal event Action<bool,int,int,int>? Format;
    internal event Action? PreviewEnded;

    internal void Fail(Exception error)
    {
        if(stop.IsCancellationRequested)return;
        Interlocked.CompareExchange(ref failure,error,null);
        stop.Cancel();
    }
    internal async Task RunAsync(string password,PhoneRequest? choice,string? revision)
    {
        profile.Validate();
        if(profile.Protocol!="scrcpy")
        {
            password=profiles.Password(profile,password);
            if(profile.RememberPassword)passwordToSave=password;
        }
        using var tcp=new TcpClient(){NoDelay=true};
        var token=stop.Token;
        Surface.Changed+=()=>Interlocked.Increment(ref updates);
        try
        {
            Stream transport;
            var scope=VncRouteScope.Remote;
            if(profile.Route==NativeRoute.Direct)
            {
                status("正在连接 "+profile.ProtocolLabel);
                using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
                timeout.CancelAfter(TimeSpan.FromSeconds(14));
                await tcp.ConnectAsync(profile.Host,profile.Port,timeout.Token).ConfigureAwait(false);
                transport=tcp.GetStream();
                scope=VncNegotiation.Scope((tcp.Client.RemoteEndPoint as System.Net.IPEndPoint)?.Address);
            }
            else
            {
                gateway=await profiles.Open(profile,status,Fail,token).ConfigureAwait(false);
                var target=profile.Select(gateway);
                status(profile.Route==NativeRoute.Adb?"系统调试已授权 · "+gateway.PathLabel:"网关身份已验证 · "+gateway.PathLabel);
                if(profile.Protocol=="scrcpy")
                {
                    if(choice==null)throw new InvalidOperationException("请选择手机屏幕");
                    using var client=phone=new ScrcpyClient(gateway,target,status);
                    var current=await client.InspectAsync(token).ConfigureAwait(false);
                    if(current.Revision!=revision)
                    {
                        bool screenOk=current.Screens?.Any(s=>s.Id==choice.Screen && s.Available && s.Modes.Contains(choice.Mode))==true;
                        bool previewOk=choice.Preview==null || current.Screens?.Any(s=>s.Id==choice.Preview && s.Available)==true;
                        if(!screenOk || !previewOk)
                            throw new InvalidOperationException("所选屏幕当前已息屏或不可用，请点亮屏幕或重新读取屏幕列表");
                    }
                    client.Video+=sample=>Video?.Invoke(sample);
                    client.Format+=(preview,gen,w,h)=>Format?.Invoke(preview,gen,w,h);
                    client.PreviewEnded+=()=>PreviewEnded?.Invoke();
                    using var decoder=new PhoneAudio();
                    client.Audio+=packet=>Audio?.Invoke(decoder.Decode(packet));
                    client.Pause(!Active);
                    await client.RunAsync(choice,token).ConfigureAwait(false);
                    return;
                }
                await gateway.OpenDesktopAsync(target,token).ConfigureAwait(false);
                if(target.Loopback)scope=VncRouteScope.Loopback;
                transport=gateway.Link.Desktop;
            }
            if(profile.Protocol=="vnc")
            {
                rfb=new RfbClient(transport,Surface,status,jpeg);
                desktop=rfb;
                rfb.Clipboard.Received+=text=>ClipboardText?.Invoke(text);
                rfb.Clipboard.SensitiveRequested+=req=>ClipboardSensitive?.Invoke(req);
                UpdateClipboard();
                await rfb.RunAsync(profile.Host,password,profile.Security,token,scope).ConfigureAwait(false);
            }
            else
            {
                rdp=new RdpClient(transport,Surface,status){
                    Confirm=ConfirmRdp,RouteDescription=profile.Route==NativeRoute.Direct?"":profile.Gateway+" / "+profile.TargetName};
                desktop=rdp;
                await rdp.RunAsync(new(profile.Host,profile.Port,profile.User,profile.Domain,password,profile.Width,
                    profile.Height,profile.ServerPin,profile.Nla),token).ConfigureAwait(false);
            }
        }
        catch(Exception)when(Volatile.Read(ref disposed)!=0){}
        catch(Exception)when(failure!=null){throw failure;}
        catch(Exception)when(token.IsCancellationRequested){}
        catch(OperationCanceledException){throw new TimeoutException("连接已中断或等待超时");}
        finally
        {
            stop.Cancel();
            Interlocked.Exchange(ref passwordToSave,null);
            desktop?.Dispose();
            if(gateway!=null)await gateway.DisposeAsync().ConfigureAwait(false);
        }
    }

    internal void Focus(bool value)
    {
        lock(inputGate)
        {
            if(focused==value)return;
            if(!value)Release();
            focused=value;
            phone?.Pause(!Active);
            UpdateClipboard();
        }
    }
    internal void Pause(bool value)
    {
        lock(inputGate)
        {
            if(paused==value)return;
            if(value)Release();
            paused=value;
            phone?.Pause(!Active);
            UpdateClipboard();
        }
    }
    internal void ClipboardMode(bool send,bool receive)
    {
        sendAuto=send;receiveAuto=receive;UpdateClipboard();
    }
    private void UpdateClipboard()=>Clipboard?.Mode(Active,receiveAuto,!paused,sendAuto);
    internal void Pointer(int x,int y,int mask,int wheel=0)
    {
        lock(inputGate)
        {
            if(!Active || !Connected)return;
            lastX=x;lastY=y;lastButtons=mask;
            desktop?.Pointer(x,y,mask,wheel);
            phone?.Pointer(x,y,mask,wheel);
        }
    }
    internal void Relative(int dx,int dy,int mask,int wheel=0)
    {
        lock(inputGate)if(Active && Connected)phone?.Relative(dx,dy,mask,wheel);
    }
    internal void Key(int vk,bool down)
    {
        lock(inputGate)
        {
            if(!Active || !Connected)return;
            if(down)keys.Add(vk);
            else if(!keys.Remove(vk))return;
            Dispatch(vk,down);
        }
    }
    private void Dispatch(int vk,bool down)
    {
        var key=NativeKeys.FromVirtual(vk);
        if(key.Keysym!=0)desktop?.Key(key.Keysym,key.Scan,down);
        if(key.Android!=0)phone?.Key(key.Android,down);
    }
    internal void Chord(params int[] codes)
    {
        foreach(int vk in codes)Key(vk,true);
        for(int i=codes.Length-1;i>=0;i--)Key(codes[i],false);
    }
    internal void Text(string text)
    {
        lock(inputGate)
        {
            if(!Active || !Connected || string.IsNullOrEmpty(text))return;
            text=text.Replace("\r\n","\n").Replace('\r','\n');
            if(text.Length>4096 || text.Any(c=>char.IsControl(c) && c is not ('\b' or '\t' or '\n')))
            {status("输入内容过长或包含不支持的控制字符，未发送");return;}
            try{_ = new System.Text.UTF8Encoding(false,true).GetByteCount(text);}
            catch(System.Text.EncoderFallbackException){status("输入内容包含无效字符，未发送");return;}
            if(desktop!=null){desktop.Text(text);return;}
            if(phone?.Keyboard!=true)return;
            // 先校验整次输入，禁止只发送混合字符串的英文前缀。
            if(text.Length>32 || text.Any(c=>!char.IsAsciiLetterOrDigit(c) && c is not (' ' or '\b' or '\t' or '\n')))
            {status("手机只转发按键，每次最多 32 个英文字母或数字。中文请切换手机输入法");return;}
            foreach(char c in text)
            {
                int vk=c=='\n'?13:char.ToUpperInvariant(c);
                if(char.IsAsciiLetterUpper(c))Chord(16,vk);else Chord(vk);
            }
        }
    }
    internal void ReleaseInput()
    {
        lock(inputGate)
        {
            Release();
            if(phone!=null && Active){phone.Pause(true);phone.Pause(false);}
        }
    }
    internal void ReleaseKeys()
    {
        lock(inputGate)
        {
            foreach(int vk in keys)Dispatch(vk,false);
            keys.Clear();
        }
    }
    private void Release()
    {
        ReleaseKeys();
        if(lastButtons!=0)desktop?.Pointer(lastX,lastY,0,0);
        lastButtons=0;
    }
    public void Dispose()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0 || stop.IsCancellationRequested)return;
        Focus(false);
        if(phone!=null && phone.Frames!=0)
        {
            // 给旧轮留出归还输入与编码器租约的时间，超时后强制断开信令。
            stop.CancelAfter(10000);
            phone.Dispose();
        }
        else stop.Cancel();
    }
}

internal sealed class PhoneAudio : IDisposable
{
    private IOpusDecoder? codec;
    internal byte[] Decode(ReadOnlySpan<byte> data)
    {
        if(codec==null)
        {
            OpusCodecFactory.AttemptToUseNativeLibrary=false;
            codec=OpusCodecFactory.CreateDecoder(48000,2);
        }
        byte[] pcm=new byte[5760*4];
        int samples=codec.Decode(data,MemoryMarshal.Cast<byte,short>(pcm.AsSpan()),5760,false);
        if(samples<=0 || samples>5760)throw new InvalidDataException("手机 Opus 音频无效");
        return pcm[..(samples*4)];
    }
    public void Dispose()=>(codec as IDisposable)?.Dispose();
}

internal static class NativeKeys
{
    private static readonly int[] Letters=[30,48,46,32,18,33,34,35,23,36,37,38,50,49,24,25,16,19,31,20,22,47,17,45,21,44];
    internal static (int Keysym,int Scan,int Android) FromVirtual(int vk)=>vk switch{
        >=65 and <=90=>(vk+32,Letters[vk-65],29+vk-65),
        >=48 and <=57=>(vk,vk==48?11:vk-47,7+vk-48),
        >=112 and <=123=>(0xffbe+vk-112,vk<=121?vk-53:vk-35,0),
        8=>(0xff08,14,67),9=>(0xff09,15,61),13=>(0xff0d,28,66),
        16 or 160=>(0xffe1,42,59),161=>(0xffe2,54,60),17 or 162=>(0xffe3,29,113),
        163=>(0xffe4,0x11d,114),18 or 164=>(0xffe9,56,57),165=>(0xffea,0x138,58),
        20=>(0xffe5,58,0),27=>(0xff1b,1,111),32=>(32,57,62),
        33=>(0xff55,0x149,92),34=>(0xff56,0x151,93),35=>(0xff57,0x14f,123),
        36=>(0xff50,0x147,122),37=>(0xff51,0x14b,21),38=>(0xff52,0x148,19),
        39=>(0xff53,0x14d,22),40=>(0xff54,0x150,20),45=>(0xff63,0x152,0),
        46=>(0xffff,0x153,112),91=>(0xffeb,0x15b,0),92=>(0xffec,0x15c,0),
        186=>(';',39,74),187=>('=',13,70),188=>(',',51,55),189=>('-',12,69),
        190=>('.',52,56),191=>('/',53,76),192=>((int)96,41,68),219=>('[',26,71),
        220=>('\\',43,73),221=>(']',27,72),222=>('\'',40,75),_=>default};

    internal static int FromAndroid(int code)=>code switch{
        >=29 and <=54=>code-29+65,>=7 and <=16=>code-7+48,>=131 and <=142=>code-131+112,
        67=>8,61=>9,66=>13,59=>160,60=>161,113=>162,114=>163,57=>164,58=>165,115=>20,111=>27,
        62=>32,92=>33,93=>34,123=>35,122=>36,21=>37,19=>38,22=>39,20=>40,124=>45,112=>46,
        117=>91,118=>92,74=>186,70=>187,55=>188,69=>189,56=>190,76=>191,68=>192,71=>219,
        73=>220,72=>221,75=>222,_=>0};
}

internal static class NativeGeometry
{
    // 内容等比居中。黑边不能起按，已按住的指针可以在画面外松开。
    internal static bool Map(double x,double y,double viewWidth,double viewHeight,int w,int h,bool clamp,
        out int px,out int py)
    {
        px=py=0;
        if(w<1 || h<1 || viewWidth<=0 || viewHeight<=0)return false;
        double scale=Math.Min(viewWidth/w,viewHeight/h);
        double u=(x-(viewWidth-w*scale)/2)/scale,v=(y-(viewHeight-h*scale)/2)/scale;
        if(!clamp && (u<0 || v<0 || u>=w || v>=h))return false;
        px=Math.Clamp((int)u,0,w-1);py=Math.Clamp((int)v,0,h-1);
        return true;
    }
}
