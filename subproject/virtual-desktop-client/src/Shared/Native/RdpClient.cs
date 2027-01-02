using System.Buffers;
using System.IO;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading.Channels;

namespace VirtualDesktopClient.Native;

internal sealed record RdpLogin(string Host,int Port,string User,string Domain,string Password,
    int Width,int Height,string CertificateSha256,bool Nla=true)
{
    // 不让自动生成的记录字符串泄漏口令和账号。
    public override string ToString() => "RDP";
}

internal sealed class RdpClient(Stream stream,PixelSurface surface,Action<string> status):IDesktop
{
    private readonly CancellationTokenSource stop=new();
    private readonly Channel<(byte[] Buffer,int Length)> network=Channel.CreateBounded<(byte[],int)>(64);
    private readonly Channel<(int kind,int a,int b,int buttons,int wheel,string? text)> keys=
        Channel.CreateBounded<(int,int,int,int,int,string?)>(512);
    private readonly object gate=new();
    private IntPtr native;
    private byte[]? current;
    private int currentLength,offset,closed;
    private long received;
    private string name="",pin="";
    private int port;
    private CancellationTokenSource? loginTimeout;
    private readonly CancellationTokenSource disconnected=new();
    internal string RememberedPin {get;private set;}="";
    internal string RouteDescription {get;init;}="";
    internal Func<RdpCertificate,CancellationToken,Task<RdpDecision>>? Confirm {get;init;}
    private Exception? failure,certificateError;
    private volatile bool ready;
    internal long Received => Interlocked.Read(ref received);
    internal string Fingerprint { get; private set; } = "";

    private static class Api
    {
        private const string Lib="vd_rdp";
#if ANDROID
        [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
        private static extern int vd_rdp_android_init(IntPtr env);
        internal static readonly Lazy<bool> AndroidReady=new(()=>
            vd_rdp_android_init(Java.Interop.JniEnvironment.EnvironmentPointer)==1);
#endif
        [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
        internal static extern IntPtr vd_rdp_new(IntPtr callback,IntPtr user);
        [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
        internal static extern void vd_rdp_free(IntPtr v);
        [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
        internal static extern void vd_rdp_wake(IntPtr v,int type);
        [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
        internal static extern int vd_rdp_input(IntPtr v,int kind,int a,int b,int buttons,int wheel);
        [DllImport(Lib, CallingConvention=CallingConvention.Cdecl)]
        internal static extern uint vd_rdp_run(IntPtr v,
            [MarshalAs(UnmanagedType.LPUTF8Str)]string host,int port,
            [MarshalAs(UnmanagedType.LPUTF8Str)]string user,
            [MarshalAs(UnmanagedType.LPUTF8Str)]string domain,
            [MarshalAs(UnmanagedType.LPUTF8Str)]string password,int width,int height,int nla);
    }
    private static unsafe IntPtr CallbackAddress =>
        (IntPtr)(delegate* unmanaged[Cdecl]<IntPtr,int,IntPtr,int,int,int,int,int,int,int,int>)&Callback;

    [UnmanagedCallersOnly(CallConvs=[typeof(CallConvCdecl)])]
    private static int Callback(IntPtr user,int op,IntPtr data,int size,int w,int h,int x,int y,int rw,int rh)
    {
        RdpClient? client=null;
        try
        {
            client=(RdpClient)GCHandle.FromIntPtr(user).Target!;
            return client.Process(op,data,size,w,h,x,y,rw,rh);
        }
        catch(Exception e)
        {
            if(op==2 && client!=null)client.certificateError=e;
            client?.Fail(e);
            return op==1 ? -2 : 0;
        }
    }

    private unsafe int Process(int op,IntPtr data,int size,int w,int h,int x,int y,int rw,int rh)
    {
        if(stop.IsCancellationRequested)return op==1?-2:0;
        switch(op)
        {
            case 0:
                if(current==null)
                {
                    if(!network.Reader.TryRead(out var chunk))
                        return network.Reader.Completion.IsCompleted?0:-1;
                    current=chunk.Buffer;currentLength=chunk.Length;offset=0;
                }
                int n=Math.Min(currentLength-offset,size);
                Marshal.Copy(current,offset,data,n);
                offset+=n;
                if(offset==currentLength)
                {
                    ArrayPool<byte>.Shared.Return(current);
                    offset=currentLength=0;current=null;
                }
                return n;
            case 1:
                stream.Write(new ReadOnlySpan<byte>((void*)data,size));
                return size;
            case 2:
                Verify(new ReadOnlySpan<byte>((void*)data,size));
                return stop.IsCancellationRequested?0:1;
            case 3:
                PixelSurface.Area(w,h);
                if(x<0 || y<0 || rw<=0 || rh<=0 || x>w-rw || y>h-rh || size<w*4 || size>131072)
                    throw new InvalidDataException("RDP 刷新区域异常");
                surface.Apply(w,h,new(x,y,rw,rh),to=>{
                    for(int row=y;row<y+rh;row++)
                    {
                        int start=row*w+x;
                        Marshal.Copy(data+row*size+x*4,to,start,rw);
                        for(int i=start;i<start+rw;i++)to[i]|=unchecked((int)0xff000000);
                    }
                });
                return 1;
            case 4:
                ready=true;
                status("RDP 已连接 · 服务器身份已验证");
                return 1;
            case 5:
                while(keys.Reader.TryRead(out var key))
                {
                    if(key.text==null)
                    {
                        if(Api.vd_rdp_input(native,key.kind,key.a,key.b,key.buttons,key.wheel)==0)return 0;
                        continue;
                    }
                    // Unicode 输入使用 UTF-16 码元，退格、制表和回车仍走物理扫描码。
                    foreach(char ch in key.text)
                    {
                        if(stop.IsCancellationRequested)return 0;
                        int scan=ch switch{'\b'=>14,'\t'=>15,'\n'=>28,_=>0};
                        int kind=scan==0?2:1,code=scan==0?ch:scan;
                        if(Api.vd_rdp_input(native,kind,code,1,0,0)==0 || Api.vd_rdp_input(native,kind,code,0,0,0)==0)return 0;
                    }
                }
                return 1;
            default:return 0;
        }
    }

    private void Verify(ReadOnlySpan<byte> pem)
    {
        using var cert=X509Certificate2.CreateFromPem(Encoding.ASCII.GetString(pem));
        Fingerprint=cert.GetCertHashString(HashAlgorithmName.SHA256);
        var problem=RdpCertificate.Inspect(cert,name,port,pin,RouteDescription);
        if(problem==null)return;
        if(Confirm==null)throw new IOException("RDP 证书未受信任或名称不符。请在目标机核对 SHA-256 指纹后再指定指纹重连");
        // 此回调在 FreeRDP 工作线程中运行。暂停登录时限，禁止在 UI 线程阻塞等待自身。
        loginTimeout?.CancelAfter(Timeout.InfiniteTimeSpan);
        using var prompt=CancellationTokenSource.CreateLinkedTokenSource(stop.Token,disconnected.Token);
        prompt.CancelAfter(TimeSpan.FromSeconds(90));
        RdpDecision decision;
        try
        {
            decision=Confirm(problem,prompt.Token).WaitAsync(prompt.Token).GetAwaiter().GetResult();
            prompt.Token.ThrowIfCancellationRequested();
        }
        catch(OperationCanceledException){throw new IOException("RDP 证书确认已取消、超时或连接已断开");}
        finally{loginTimeout?.CancelAfter(TimeSpan.FromSeconds(30));}
        if(decision is not (RdpDecision.Once or RdpDecision.Remember))throw new IOException("已取消 RDP 证书确认");
        // 同一底层会话中再次请求验证也只能匹配刚刚核对的证书。
        pin=Fingerprint;
        if(decision==RdpDecision.Remember)RememberedPin=Fingerprint;
    }

    private void Wake(int kind)
    {
        lock(gate)if(native!=IntPtr.Zero)Api.vd_rdp_wake(native,kind);
    }
    private async Task ReadNetwork(CancellationToken token)
    {
        try
        {
            while(!token.IsCancellationRequested)
            {
                byte[] buffer=ArrayPool<byte>.Shared.Rent(32768);
                bool queued=false;
                try
                {
                    int count=await stream.ReadAsync(buffer.AsMemory(0,32768),token).ConfigureAwait(false);
                    if(count==0)break;
                    Interlocked.Add(ref received,count);
                    await network.Writer.WriteAsync((buffer,count),token).ConfigureAwait(false);
                    queued=true;
                    Wake(0);
                }
                finally{if(!queued)ArrayPool<byte>.Shared.Return(buffer);}
            }
        }
        catch(Exception e)when(!token.IsCancellationRequested){Fail(e);}
        finally{disconnected.Cancel();network.Writer.TryComplete();Wake(0);}
    }

    internal static string NormalizeHash(string value)
    {
        string digest=value.Replace(":","").Replace(" ","").Trim();
        if(digest.Length!=0 && (digest.Length!=64 || !digest.All(Uri.IsHexDigit)))
            throw new ArgumentException("证书指纹应为 64 位 SHA-256 十六进制字符串");
        return digest.ToUpperInvariant();
    }
    internal async Task RunAsync(RdpLogin login,CancellationToken token)
    {
        name=login.Host;port=login.Port;
        pin=NormalizeHash(login.CertificateSha256);
        PixelSurface.Area(login.Width,login.Height);
        if(login.User.Contains('\0') || login.Password.Contains('\0') || login.Domain.Contains('\0'))
            throw new ArgumentException("RDP 凭据包含无效字符");
        using var cancel=token.Register(Dispose);
        using var timeout=loginTimeout=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var abort=timeout.Token.Register(()=>{
            if(!ready){Fail(new TimeoutException("RDP 登录或身份验证超时"));Dispose();}
        });
        var self=GCHandle.Alloc(this);
        Task? reader=null;
        try
        {
            token.ThrowIfCancellationRequested();
            lock(gate)
            {
#if ANDROID
                if(!Api.AndroidReady.Value)throw new IOException("FreeRDP 无法初始化 Android 运行环境");
#endif
                native=Api.vd_rdp_new(CallbackAddress,GCHandle.ToIntPtr(self));
                if(native==IntPtr.Zero)throw new IOException("FreeRDP 初始化失败");
            }
            reader=ReadNetwork(stop.Token);
            uint result=await Task.Run(()=>Api.vd_rdp_run(native,name,login.Port,login.User,login.Domain,
                login.Password,login.Width,login.Height,login.Nla?1:0),stop.Token).ConfigureAwait(false);
            // 平台构建证书链可能在取消之后返回，保留已确定的证书拒绝原因，绝不继续发送凭据。
            if(certificateError!=null)throw certificateError;
            if(failure!=null)throw failure;
            token.ThrowIfCancellationRequested();
            if(!ready || result!=0)throw new IOException($"RDP {(ready?"会话已结束":"登录失败")} · 0x{result:X8}");
        }
        catch(OperationCanceledException)when(failure!=null){throw failure;}
        catch(DllNotFoundException e){throw new NotSupportedException("缺少 FreeRDP 组件，请安装包含原生 RDP 的版本",e);}
        finally
        {
            Dispose();
            if(reader!=null)try{await reader.ConfigureAwait(false);}catch(OperationCanceledException){}
            if(current!=null){ArrayPool<byte>.Shared.Return(current);current=null;currentLength=offset=0;}
            while(network.Reader.TryRead(out var leftover))ArrayPool<byte>.Shared.Return(leftover.Buffer);
            lock(gate)
            {
                if(native!=IntPtr.Zero)Api.vd_rdp_free(native);
                native=IntPtr.Zero;
            }
            self.Free();
        }
    }

    private void Fail(Exception e)=>Interlocked.CompareExchange(ref failure,e,null);
    private void Input(int kind,int a,int b,int buttons=0,int wheel=0,string? text=null)
    {
        if(!ready || stop.IsCancellationRequested)return;
        if(!keys.Writer.TryWrite((kind,a,b,buttons,wheel,text)))
        {
            Fail(new IOException("RDP 输入队列超限，已停止会话"));
            Dispose();
        }
        else Wake(1);
    }
    public void Pointer(int x,int y,int buttons,int wheel)=>Input(0,x,y,buttons,wheel);
    public void Key(int keysym,int scanCode,bool down)
    {
        if(scanCode is >0 and <=511)Input(1,scanCode,down?1:0);
        else if(Rune.TryCreate(keysym & 0xffffff,out var rune))
            foreach(char ch in rune.ToString())Input(2,ch,down?1:0);
    }
    public void Text(string value)
    {
        if(value.Length is >0 and <=4096)Input(2,0,0,text:value);
    }
    public void Dispose()
    {
        if(Interlocked.Exchange(ref closed,1)!=0)return;
        stop.Cancel();
        Wake(2);
        stream.Dispose();
    }
}
