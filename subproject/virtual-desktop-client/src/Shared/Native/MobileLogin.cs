using System.Buffers.Binary;
using System.IO;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace VirtualDesktopClient.Native;

// 每次主动共享、每次连接窗口各持有一个实例。令牌不属于设备档案、证书库或通知。
// 首次连接校验两张证书后才发送插件登录消息。读取屏幕、打开视频与切屏均重新检查令牌。
internal sealed class MobileLogin : IDisposable
{
    private const int Limit=1024*1024; // 与插件的文本控制消息上限相同。
    private static readonly byte[] Ready="{\"type\":\"session.ready\",\"protocol\":2}"u8.ToArray();
    private readonly byte[] digest;
    private readonly byte[]? request;
    private string? peer;
    private long reservedAt;
    private TimeProvider Clock {get;init;}=TimeProvider.System;
    private int disposed,failures;
    private MobileLogin(byte[] digest,byte[]? request)
    {
        this.digest=digest;this.request=request;
    }
    internal static MobileLogin Host(byte[] stored,TimeProvider? clock=null)
    {
        if(stored.Length!=32)throw new ArgumentException("请先在手机上设置连接令牌");
        return new(stored.ToArray(),null){Clock=clock??TimeProvider.System};
    }
    private static byte[] Hash(string token)
    {
        if(string.IsNullOrEmpty(token))throw new ArgumentException("请输入连接令牌");
        var bytes=Encoding.UTF8.GetBytes(token);
        try{return SHA256.HashData(bytes);}
        finally{CryptographicOperations.ZeroMemory(bytes);}
    }
    // 保留首尾空格、大小写和中文。与 PluginSessionClient 的普通局域网认证消息逐字段一致。
    internal static MobileLogin Viewer(string token)
    {
        if(string.IsNullOrEmpty(token))throw new ArgumentException("请输入连接令牌");
        if(token.Length>Limit)throw new ArgumentException("令牌超过插件消息容量");
        var data=JsonSerializer.SerializeToUtf8Bytes(new{type="session.authenticate",protocol=2,token});
        if(data.Length<=Limit)return new(Hash(token),data);
        CryptographicOperations.ZeroMemory(data);
        throw new ArgumentException("令牌超过插件消息容量");
    }
    internal static byte[] Setting(string token)
    {
        using var login=Viewer(token);
        return login.digest.ToArray();
    }
    // 服务端串行接受连接。只查列表就关掉客户端、或切屏中断时，不能永久占用共享。
    // 保留期只影响另一张证书能否从头登录，不影响原窗口选屏，也不限制已连接的时长。
    internal void Reserve()=>Interlocked.Exchange(ref reservedAt,Clock.GetTimestamp());
    private bool Available=>request==null && Clock.GetElapsedTime(Interlocked.Read(ref reservedAt))>=TimeSpan.FromMinutes(2);
    internal bool Allows(string certificate)=>Volatile.Read(ref disposed)==0 &&
        (Volatile.Read(ref peer) is not {} known || string.Equals(known,certificate,StringComparison.Ordinal) || Available);
    // 读列表、打开和切屏共用绑定。会话已清理时，WPF 新开窗口可持新证书重新校验令牌。
    internal void EndViewing()
    {
        if(request!=null)throw new InvalidOperationException();
        Interlocked.Exchange(ref peer,null);
    }
    internal bool Bound=>Volatile.Read(ref peer)!=null && Volatile.Read(ref disposed)==0;
    internal Task DelayFailure(CancellationToken token)=>
        Task.Delay(Math.Min(4000,250<<Math.Min(4,Interlocked.Increment(ref failures)-1)),token);

    // 自动核对环节结束前，通道只允许传递版本、线路和口令验证数据，不能传递令牌或设备列表。
    internal async Task Authenticate(Stream tls,bool sending,bool gateway,string ownPin,string remotePin,CancellationToken token)
    {
        if(!Allows(remotePin) || sending!=(request==null) || remotePin==ownPin)throw Denied();
        try
        {
            byte[] stage=[Bound?(byte)1:(byte)0];
            if(sending)
            {
                await tls.ReadExactlyAsync(stage,token).ConfigureAwait(false);
                if(stage[0]>1 || (stage[0]==1 && Volatile.Read(ref peer)!=remotePin))throw Denied();
            }
            else await tls.WriteAsync(stage,token).ConfigureAwait(false);
            if(stage[0]==0)
                await MobilePeerCheck.Confirm(tls,digest,sending,gateway,ownPin,remotePin,token).ConfigureAwait(false);
            if(!Allows(remotePin))throw Denied();
            var header=new byte[4];
            if(sending)
            {
                await tls.ReadExactlyAsync(header,token).ConfigureAwait(false);
                int size=BinaryPrimitives.ReadInt32BigEndian(header);
                if(size is <1 or >Limit)throw Denied();
                byte[] message=new byte[size];
                try
                {
                    await tls.ReadExactlyAsync(message,token).ConfigureAwait(false);
                    Verify(message);
                }
                finally{CryptographicOperations.ZeroMemory(message);}
                Bind(remotePin);
                await tls.WriteAsync(Ready,token).ConfigureAwait(false);
            }
            else
            {
                BinaryPrimitives.WriteInt32BigEndian(header,request!.Length);
                await tls.WriteAsync(header,token).ConfigureAwait(false);
                await tls.WriteAsync(request,token).ConfigureAwait(false);
                var response=new byte[Ready.Length];
                await tls.ReadExactlyAsync(response,token).ConfigureAwait(false);
                if(!response.AsSpan().SequenceEqual(Ready))throw Denied();
                Bind(remotePin);
            }
        }
        catch(Exception e)when(e is not OperationCanceledException && !token.IsCancellationRequested)
        {
            // 不把协议异常详情、凭据内容或解析错误转入 UI、通知及日志。
            throw Denied();
        }
    }
    private static AuthenticationException Denied()=>new("手机认证未通过，请检查连接令牌和共享状态");
    private void Bind(string certificate)
    {
        // 另一台接收端完成口令证明和完整令牌登录后才接管，失败尝试不能释放原有绑定。
        string? old=Volatile.Read(ref peer);
        if(old!=null && old!=certificate && !Available)throw Denied();
        if(Interlocked.CompareExchange(ref peer,certificate,old)!=old)throw Denied();
        if(request==null)Reserve();
        Interlocked.Exchange(ref failures,0);
    }
    private void Verify(byte[] message)
    {
        using var doc=JsonDocument.Parse(message,new JsonDocumentOptions{MaxDepth=2,AllowDuplicateProperties=false});
        var obj=doc.RootElement;
        if(obj.EnumerateObject().Count()!=3 || obj.GetProperty("type").GetString()!="session.authenticate" ||
           obj.GetProperty("protocol").GetInt32()!=2 || obj.GetProperty("token").GetString() is not {Length:>0} value)
            throw Denied();
        byte[] actual=Hash(value);
        try{if(!CryptographicOperations.FixedTimeEquals(digest,actual))throw Denied();}
        finally{CryptographicOperations.ZeroMemory(actual);}
    }
    public void Dispose()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        CryptographicOperations.ZeroMemory(digest);
        if(request!=null)CryptographicOperations.ZeroMemory(request);
    }
}
