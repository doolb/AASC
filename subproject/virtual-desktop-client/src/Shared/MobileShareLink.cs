using System.Buffers.Binary;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>手机主动发送到明确选择的局域网目标。邀请只用于派生通道密钥，不作为宿主控制令牌，重连必须换邀请。</summary>
internal sealed class MobileShareLink : IAsyncDisposable
{
    private readonly ClientWebSocket socket=new();
    private readonly CancellationTokenSource stop=new();
    private readonly SemaphoreSlim send=new(1,1);
    private readonly byte[] seed=new byte[32];
    private string id="",nonce="";
    private byte[] header=[];
    private AesGcm? cipher;
    private uint sequence;
    private Task? watcher,heartbeat;
    private int disposed,closed;
    public Action<string>? Ended {get;set;}
    public Action<string>? Waiting {get;set;}
#if VD_TEST_PROFILE
    internal bool ValidationPattern {get;set;}
#endif
    public bool Active=>cipher!=null&&!stop.IsCancellationRequested;
    public string Code {get;private set;}="";
    private byte[] Sign(string purpose)=>HMACSHA256.HashData(seed,Encoding.ASCII.GetBytes("vd-mobile/1/"+purpose+"/"+nonce+"/"+id));
    private static string Hex(byte[] bytes)=>Convert.ToHexStringLower(bytes);
    public static bool AllowedHost(string address)
    {
        if(!IPAddress.TryParse(address,out var ip))return false;
        if(ip.IsIPv4MappedToIPv6)ip=ip.MapToIPv4();
        if(IPAddress.IsLoopback(ip))return true;
        byte[] b=ip.GetAddressBytes();
        return b.Length==4?(b[0]==10||b[0]==172&&b[1]>=16&&b[1]<=31||b[0]==192&&b[1]==168):(b[0]&254)==252;
    }
    public async Task ConnectAsync(string address,int port,string invite)
    {
        if(!AllowedHost(address)||port is <1024 or >65535)throw new ArgumentException("请使用局域网地址和有效插件端口");
        if(!AesGcm.IsSupported)throw new NotSupportedException("当前系统不支持本次共享所需的加密");
        if(invite.Length!=48||!invite.StartsWith("vdm1.",StringComparison.Ordinal)||
            !invite.Skip(5).All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '_')||
            !Convert.TryFromBase64String(invite[5..].Replace('-','+').Replace('_','/')+"=",seed,out int count)||count!=32||
            Convert.ToBase64String(seed).TrimEnd('=').Replace('+','-').Replace('/','_')!=invite[5..])
            throw new ArgumentException("请核对本机接收页生成的完整邀请");
        using var begin=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        begin.CancelAfter(10000);
        socket.Options.Proxy=null;
        await socket.ConnectAsync(new UriBuilder("ws",address,port,"session").Uri,begin.Token);
        string target=Hex(Sign("join"));
        nonce=Hex(RandomNumberGenerator.GetBytes(16));
        await socket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(new {type="mobile.join",target,protocol=2,data=nonce})),
            WebSocketMessageType.Text,true,begin.Token);
        var pending=await ReceiveAsync(begin.Token);
        if(Kind(pending)!="mobile.wait")throw new InvalidDataException("邀请无效、已使用或接收者不在线");
        id=pending.GetProperty("id").GetString()??"";
        if(id.Length!=32||!id.All(char.IsAsciiHexDigitLower))throw new InvalidDataException("共享编号无效");
        header=Convert.FromHexString(id);
        Code=(BinaryPrimitives.ReadUInt32BigEndian(Sign("compare"))%1000000).ToString("D6",System.Globalization.CultureInfo.InvariantCulture);
        Waiting?.Invoke(Code);
        begin.CancelAfter(33000);
        var reply=await ReceiveAsync(begin.Token);
        if(Kind(reply)!="mobile.accepted"||reply.GetProperty("id").GetString()!=id||!Verify(reply.GetProperty("data").GetString(),"accept"))
            throw new InvalidDataException("接收者未通过本次核对");
        byte[] key=Sign("media");
        try{cipher=new AesGcm(key,16);}finally{CryptographicOperations.ZeroMemory(key);}
        watcher=WatchAsync();
        heartbeat=PulseAsync();
    }
    private static string? Kind(JsonElement m)=>m.GetProperty("type").GetString();
    private bool Verify(string? data,string purpose)=>data is { Length:64 }&&
        CryptographicOperations.FixedTimeEquals(Sign(purpose),Convert.FromHexString(data));
    private async Task<JsonElement> ReceiveAsync(CancellationToken token)
    {
        var body=new byte[2048];
        int used=0;
        while(used<body.Length){
            var part=await socket.ReceiveAsync(new ArraySegment<byte>(body,used,body.Length-used),token);
            if(part.MessageType!=WebSocketMessageType.Text)throw new IOException("共享已拒绝或结束");
            used+=part.Count;
            if(part.EndOfMessage){
                using var doc=JsonDocument.Parse(body.AsMemory(0,used));
                return doc.RootElement.Clone();
            }
        }
        throw new InvalidDataException("共享确认无效");
    }
    private async Task WatchAsync()
    {
        try{
            uint previous=0;
            while(!stop.IsCancellationRequested){
                using var timeout=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
                timeout.CancelAfter(8000);
                var reply=await ReceiveAsync(timeout.Token);
                if(Kind(reply)!="mobile.pulse"||reply.GetProperty("id").GetString()!=id)break;
                var data=reply.GetProperty("data").GetString();
                if(data?.Length!=72||!Verify(data[8..],"pulse/"+data[..8]))break;
                uint number=Convert.ToUInt32(data[..8],16);
                if(number<=previous)break;
                previous=number;
            }
        }catch(Exception){ /* 连接中断、超时和验证失败均终止，不复用本次邀请。 */ }
        End("接收方停止或未通过续约，共享已结束");
    }
    private async Task PulseAsync()
    {
        try{
            while(!stop.IsCancellationRequested){
                await Task.Delay(2000,stop.Token);
                await WriteAsync(0,Array.Empty<byte>());
            }
        }catch(Exception){End("共享连接已断开");}
    }
    // 每次独立密钥，序号组合为 96 位 nonce，元数据参与认证。仅保留当前待发送帧。
    public async Task<bool> WriteAsync(byte kind,byte[] plain)
    {
        if(kind>2||plain.Length>524288||kind==2&&(plain.Length>8192||plain.Length%2!=0))throw new InvalidDataException("共享数据超限");
        if(!Active)return false;
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        timeout.CancelAfter(3000);
        if(!await send.WaitAsync(kind==0?2000:0,timeout.Token).ConfigureAwait(false))return false;
        try{
            if(!Active)return false;
            byte[] packet=new byte[38+plain.Length],iv=new byte[12];
            packet[0]=5;header.CopyTo(packet,1);packet[17]=kind;
            BinaryPrimitives.WriteUInt32BigEndian(iv.AsSpan(8),checked(++sequence));
            iv.AsSpan(8).CopyTo(packet.AsSpan(18,4));
            cipher!.Encrypt(iv,plain,packet.AsSpan(22,plain.Length),packet.AsSpan(22+plain.Length,16),packet.AsSpan(1,21));
            await socket.SendAsync(new ArraySegment<byte>(packet),WebSocketMessageType.Binary,true,timeout.Token).ConfigureAwait(false);
            return true;
        }catch(Exception){End("共享发送中断");return false;}
        finally{send.Release();}
    }
    private void End(string reason)
    {
        if(Interlocked.Exchange(ref closed,1)!=0)return;
        stop.Cancel();socket.Abort();
        if(Volatile.Read(ref disposed)==0)Ended?.Invoke(reason);
    }
    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        End("共享结束");
        if(watcher!=null)await watcher.ConfigureAwait(false);
        if(heartbeat!=null)await heartbeat.ConfigureAwait(false);
        await send.WaitAsync().ConfigureAwait(false);
        try{cipher?.Dispose();cipher=null;socket.Dispose();CryptographicOperations.ZeroMemory(seed);}
        finally{send.Release();}
    }
}
