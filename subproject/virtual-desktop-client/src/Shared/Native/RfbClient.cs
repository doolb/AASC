using System.IO;
using System.Net.Security;
using System.Text;
using System.Threading.Channels;
using Org.BouncyCastle.Crypto.Engines;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Tls;
using Org.BouncyCastle.Tls.Crypto.Impl.BC;

namespace VirtualDesktopClient.Native;

// 新值只追加，已有收藏中 0/1/2 对应的明确安全选择不变。
internal enum VncSecurity { Certificate, TlsVnc, LocalTunnel, Auto }
internal enum VncRouteScope { Remote, Lan, Loopback }

internal static class VncNegotiation
{
    internal static VncRouteScope Scope(System.Net.IPAddress? ip)
    {
        if(ip==null)return VncRouteScope.Remote;
        if(ip.IsIPv4MappedToIPv6)ip=ip.MapToIPv4();
        if(System.Net.IPAddress.IsLoopback(ip))return VncRouteScope.Loopback;
        return MobileLanTransport.Private(ip) || ip.IsIPv6UniqueLocal?VncRouteScope.Lan:VncRouteScope.Remote;
    }

    internal static VncSecurity Select(VncSecurity requested,VncRouteScope scope,bool password,bool encryption)
    {
        if(requested==VncSecurity.LocalTunnel || (requested==VncSecurity.Auto && !encryption && password))
        {
            if(scope!=VncRouteScope.Loopback)throw new NotSupportedException("传统 VncAuth 仅允许本机或已验证网关的回环目标");
            if(!password)throw new NotSupportedException("目标未提供 VNC 身份验证");
            return VncSecurity.LocalTunnel;
        }
        if(!encryption)throw new NotSupportedException("目标未提供受支持的安全类型，已停止连接");
        return requested;
    }
    internal static VncSecurity Subtype(VncSecurity requested,VncRouteScope scope,bool certificate,bool anonymous)
    {
        if(certificate && requested is VncSecurity.Auto or VncSecurity.Certificate)return VncSecurity.Certificate;
        if(anonymous && (requested==VncSecurity.TlsVnc || (requested==VncSecurity.Auto && scope!=VncRouteScope.Remote)))
            return VncSecurity.TlsVnc;
        if(requested==VncSecurity.Auto && anonymous)
            throw new NotSupportedException("目标仅提供 TLSVnc。自动识别只在可信私网使用此类型");
        throw new NotSupportedException(requested==VncSecurity.TlsVnc?"对端未提供 TLSVnc":"对端未提供可用的 X509Vnc");
    }
}

internal interface IDesktop : IDisposable
{
    void Pointer(int x, int y, int buttons, int wheel);
    void Key(int keysym, int scanCode, bool down);
    void Text(string value);
}

// 使用已建立的流。所有读取局限于协议线程，输入和剪贴板按次序写入，不阻塞界面线程。
internal sealed class RfbClient : IDesktop
{
    private readonly Stream transport;
    private Stream stream;
    private readonly Action<string> status;
    private readonly RfbPixels pixels;
    private readonly Channel<byte[]> outbound = Channel.CreateBounded<byte[]>(128);
    private readonly CancellationTokenSource stop = new();
    private int closed, ready;
    private bool first=true, announced, fallback;
    internal bool Continuous {get;private set;}
    internal VncSecurity Negotiated {get;private set;}=VncSecurity.Auto;
    private long received;
    internal long Received => Interlocked.Read(ref received);
    internal RfbClipboard Clipboard { get; }
    internal RfbClient(Stream transport, PixelSurface target, Action<string> status,
        Func<byte[],int,int,byte[]>? jpeg = null)
    {
        this.transport = stream = transport;
        this.status = status;
        pixels = new(target,jpeg);
        Clipboard = new(Send,status);
    }

    internal async Task RunAsync(string name, string password, VncSecurity security, CancellationToken token,VncRouteScope scope=VncRouteScope.Remote)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token,stop.Token);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        using var abort = linked.Token.Register(transport.Dispose);
        Task? writing = null;
        try
        {
            using (timeout.Token.Register(transport.Dispose))
                await Task.Run(()=>Login(name,password,security,scope),linked.Token).ConfigureAwait(false);
            Volatile.Write(ref ready,1);
            status("VNC 已登录 · "+NativeChoices.Security[(int)Negotiated]);
            writing = Task.Run(async () =>
            {
                try
                {
                    await foreach (var bytes in outbound.Reader.ReadAllAsync(linked.Token))
                    {
                        stream.Write(bytes);
                        stream.Flush();
                    }
                }
                catch { Dispose(); throw; }
            });
            Request(false);
            await Task.Run(()=>ReadLoop(linked.Token),linked.Token).ConfigureAwait(false);
        }
        finally
        {
            Dispose();
            if (writing != null) try { await writing.ConfigureAwait(false); } catch (Exception) when(linked.IsCancellationRequested) {}
            try { stream.Dispose(); } catch (IOException) {}
            pixels.Dispose();
        }
    }

    private void Login(string name,string password,VncSecurity mode,VncRouteScope scope)
    {
        if (Encoding.ASCII.GetString(stream.Bytes(12)) != "RFB 003.008\n")
            throw new NotSupportedException("需要支持 RFB 3.8 的 VNC 服务");
        Write("RFB 003.008\n"u8.ToArray());
        int count = stream.U8();
        if (count == 0) throw new IOException("VNC 服务拒绝连接");
        byte[] types=stream.Bytes(count);
        mode=VncNegotiation.Select(mode,scope,types.Contains((byte)2),types.Contains((byte)19));
        if (mode == VncSecurity.LocalTunnel)
        {
            Write([2]);
        }
        else
        {
            Write([19]);
            if (stream.U16()!=2) throw new NotSupportedException("需要 VeNCrypt 0.2");
            Write([0,2]);
            if(stream.U8()!=0) throw new IOException("VeNCrypt 协商失败");
            int n=stream.U8();
            bool certificate=false,anonymous=false;
            for(int i=0;i<n;i++)
            {
                int offered=stream.I32();
                certificate|=offered==261;
                anonymous|=offered==258;
            }
            mode=VncNegotiation.Subtype(mode,scope,certificate,anonymous);
            if(mode==VncSecurity.Certificate && string.IsNullOrWhiteSpace(name))
                throw new ArgumentException("请填写用于 X509Vnc 证书验证的目标名称");
            Write(Wire.Word(mode==VncSecurity.Certificate?261:258));
            if(stream.U8()!=1) throw new IOException("VNC 服务拒绝指定安全类型");
            if(mode==VncSecurity.Certificate)
            {
                var tls=new SslStream(stream,false);
                stream=tls;
                tls.AuthenticateAsClient(new SslClientAuthenticationOptions
                {
                    TargetHost=name, EnabledSslProtocols=System.Security.Authentication.SslProtocols.Tls12
                        |System.Security.Authentication.SslProtocols.Tls13
                });
            }
            else
            {
                // TigerVNC 的匿名 TLS。自动选择只限可信私网。证书验证错误绝不重试此分支。
                var protocol=new TlsClientProtocol(stream);
                protocol.Connect(new TigerTls());
                stream=protocol.Stream;
            }
        }
        Negotiated=mode;
        if (password.Length is <1 or >8 || password.Any(c=>c==0 || c>255))
            throw new ArgumentException("VNC 密码应为 1–8 个 Latin-1 字符");
        // 标准 RFB VncAuth 的字节位序与 DES 库不同，密钥只在本次握手内使用。
        var challenge=stream.Bytes(16);
        var key=new byte[8];
        for(int i=0;i<password.Length;i++)
            for(int b=0;b<8;b++) key[i]|=(byte)(((password[i]>>b)&1)<<(7-b));
        try
        {
            var des=new DesEngine();
            des.Init(true,new KeyParameter(key));
            des.ProcessBlock(challenge,0,challenge,0);
            des.ProcessBlock(challenge,8,challenge,8);
            Write(challenge);
        }
        finally { Array.Clear(key); Array.Clear(challenge); }
        if(stream.I32()!=0)throw new UnauthorizedAccessException("VNC 认证失败，请检查密码和访问权限");
        Write([1]); // 请求共享，不要求断开已有查看器
        pixels.Resize(stream.U16(),stream.U16());
        stream.SkipBytes(16);
        int len=stream.I32();
        if (len is <0 or >65536)throw new InvalidDataException("桌面名称长度无效");
        stream.SkipBytes(len);
        Write([0,0,0,0,32,24,0,1,0,255,0,255,0,255,16,8,0,0,0,0]);
        int[] encodings=pixels.Jpeg!=null ? [7,16,6,1,0,-223,-224,-26,-247,-312,-313,RfbClipboard.EncodingId]
            : [16,6,1,0,-223,-224,-312,-313,RfbClipboard.EncodingId];
        Write([2,0,..Wire.Short(encodings.Length),..encodings.SelectMany(Wire.Word)]);
    }

    private sealed class TigerTls() : DefaultTlsClient(new BcTlsCrypto())
    {
        protected override ProtocolVersion[] GetSupportedVersions() => [ProtocolVersion.TLSv12];
        protected override int[] GetSupportedCipherSuites() =>
            [CipherSuite.TLS_DH_anon_WITH_AES_256_GCM_SHA384, CipherSuite.TLS_DH_anon_WITH_AES_128_GCM_SHA256,
             CipherSuite.TLS_ECDH_anon_WITH_AES_256_CBC_SHA, CipherSuite.TLS_ECDH_anon_WITH_AES_128_CBC_SHA];
        public override TlsAuthentication GetAuthentication()=>throw new NotSupportedException("此模式仅支持 TLSVnc");
    }

    private void ReadLoop(CancellationToken token)
    {
        // 把小字段合并读取，避免每个像素或协议字段都跨过一次 TLS 边界。
        using var input=new BufferedStream(new CountedStream(stream, n=>Interlocked.Add(ref received,n)),32768);
        while(!token.IsCancellationRequested)
        {
            switch(input.U8())
            {
                case 0:
                    input.U8();
                    var incremental=pixels.Update(input,input.U16());
                    first=false;
                    if(announced && !fallback && (!Continuous || !incremental))StartContinuous();
                    if(!Continuous || !incremental)Request(incremental);
                    break;
                case 1: input.SkipBytes(3); input.SkipBytes(input.U16()*6); break;
                case 2: break;
                case 3: Clipboard.Read(input); break;
                case 150: // 第一次是支持声明，运行中再次收到表示服务端已停止连续推送。
                    if(Continuous)
                    {
                        Continuous=false;fallback=true;
                        Request(true);
                    }
                    else if(!fallback)
                    {
                        announced=true;
                        if(!first)StartContinuous();
                    }
                    break;
                case 248:
                    if(Fence(input) is {} response)Send(response);
                    break;
                default:throw new InvalidDataException("VNC 消息类型不受支持");
            }
        }
    }
    private void StartContinuous()
    {
        Continuous=true;
        Send([150,1,0,0,0,0,..Wire.Short(pixels.Width),..Wire.Short(pixels.Height)]);
    }
    // 读线程已顺序完成前面所有更新，写队列按顺序返回屏障标记。未实现的 SyncNext 不回显。
    internal static byte[]? Fence(Stream input)
    {
        input.SkipBytes(3);
        int flags=input.I32();
        byte size=input.U8();
        if(size>64)throw new InvalidDataException("VNC 屏障标记过长");
        byte[] payload=input.Bytes(size);
        return flags<0?[248,0,0,0,..Wire.Word(flags&3),size,..payload]:null;
    }
    private void Write(byte[] b){stream.Write(b);stream.Flush();}
    private void Request(bool incremental) =>
        Send([3,(byte)(incremental?1:0),0,0,0,0,..Wire.Short(pixels.Width),..Wire.Short(pixels.Height)]);
    private void Send(byte[] data)
    {
        if (Volatile.Read(ref ready)==0 || stop.IsCancellationRequested) return;
        if (!outbound.Writer.TryWrite(data)) { Dispose(); status("VNC 发送队列已满，已断开以避免输入错序"); }
    }
    public void Pointer(int x,int y,int buttons,int wheel)
    {
        if (x<0 || y<0 || x>=pixels.Width || y>=pixels.Height)return;
        if(wheel!=0)Send([5,(byte)(buttons|(wheel>0?8:16)),..Wire.Short(x),..Wire.Short(y)]);
        Send([5,(byte)(buttons&7),..Wire.Short(x),..Wire.Short(y)]);
    }
    public void Key(int keysym,int scanCode,bool down)
    {
        if(keysym>0)Send([4,(byte)(down?1:0),0,0,..Wire.Word(keysym)]);
    }
    // 一次输入法提交只占一个队列位置。每个码点发送完整的按下和抬起，含增补平面。
    internal static byte[] TextEvents(string value)
    {
        if(value.Length>4096)throw new ArgumentOutOfRangeException(nameof(value));
        using var data=new MemoryStream(value.Length*16);
        foreach(var rune in value.EnumerateRunes())
        {
            int n=rune.Value;
            int sym=n switch{8=>0xff08,9=>0xff09,10=>0xff0d,<=255=>n,_=>0x01000000|n};
            data.Write([4,1,0,0,..Wire.Word(sym),4,0,0,0,..Wire.Word(sym)]);
        }
        return data.ToArray();
    }
    public void Text(string value)=>Send(TextEvents(value));
    public void Dispose()
    {
        if(Interlocked.Exchange(ref closed,1)!=0)return;
        stop.Cancel();outbound.Writer.TryComplete();transport.Dispose();
    }
}

internal sealed class CountedStream(Stream source,Action<int> count):Stream
{
    public override int Read(byte[] buffer,int offset,int size) => Read(buffer.AsSpan(offset,size));
    public override int Read(Span<byte> buffer){int n=source.Read(buffer);count(n);return n;}
    public override bool CanRead=>true;
    public override bool CanSeek=>false;
    public override bool CanWrite=>false;
    public override long Length=>throw new NotSupportedException();
    public override long Position {get=>throw new NotSupportedException();set=>throw new NotSupportedException();}
    public override void Flush(){}
    public override long Seek(long offset,SeekOrigin origin)=>throw new NotSupportedException();
    public override void SetLength(long length)=>throw new NotSupportedException();
    public override void Write(byte[] buffer,int offset,int countBytes)=>throw new NotSupportedException();
}
