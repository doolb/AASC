using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>只在 Relay 签名模式使用。宿主监听不可用时禁止降级到名单或续签。</summary>
internal sealed class OriginalAuthorization(OriginalConnectionGrant grants,string controller,long expiresAt) : IDisposable
{
    private ClientWebSocket? watch;
    private X509Certificate2? identity;
    internal Uri? RelayUrl { get; private set; }
    private TaskCompletionSource<string>? pending;

    internal async Task StartWatchAsync(string path,string host,CancellationToken cancel)
    {
        if(!Path.IsPathFullyQualified(path)||new FileInfo(path).Length is <1 or >32768)
            throw new InvalidDataException("invalid_watch_config");
        using var doc=JsonDocument.Parse(await File.ReadAllBytesAsync(path,cancel));
        var config=doc.RootElement;
        string Field(string key)=>config.GetProperty(key).GetString()??throw new InvalidDataException("invalid_watch_config");
        if(!config.GetProperty("enabled").GetBoolean())throw new InvalidDataException("watch_disabled");
        string certificate=Field("certificatePath"),passwordFile=Field("certificatePasswordFile");
        if(!Path.IsPathFullyQualified(certificate)||!Path.IsPathFullyQualified(passwordFile)||
            new FileInfo(certificate).Length is <1 or >1048576 || new FileInfo(passwordFile).Length is <1 or >4096)
            throw new InvalidDataException("invalid_watch_config");
        string password=(await File.ReadAllTextAsync(passwordFile,cancel)).TrimEnd('\r','\n');
        identity=X509CertificateLoader.LoadPkcs12FromFile(certificate,password,RelayDirectoryClient.TlsKeyStorageFlags);
        if(!identity.HasPrivateKey||Convert.ToHexString(SHA256.HashData(identity.RawData)).ToLowerInvariant()!=host)
            throw new InvalidDataException("watch_identity_mismatch");
        var source=new Uri(Field("relayUrl"),UriKind.Absolute);
        await StartWatchAsync(source,Field("relayFingerprint"),identity,cancel);
    }

    // 进程内运行时共享只读宿主证书，由服务负责释放，不能让一条会话销毁其他会话的身份。
    internal async Task StartWatchAsync(Uri source,string pin,X509Certificate2 hostIdentity,CancellationToken cancel)
    {
        RelayUrl=source;
        if(!RelayDirectoryClient.TryExtractBasePath(source,"/rendezvous/host",out string basePath)&&
            !RelayDirectoryClient.TryExtractBasePath(source,"/grants/watch",out basePath))
            throw new InvalidDataException("invalid_watch_url");
        var builder=new UriBuilder(source){Path=basePath+"/grants/watch"};
        if(source.IsDefaultPort)builder.Port=-1;
        var target=builder.Uri;
        watch=RelayDirectoryClient.CreateSocket(target,"/grants/watch",pin,hostIdentity);
        await watch.ConnectAsync(target,cancel);
        await watch.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new {type="grant.watch",controller}),WebSocketMessageType.Text,true,cancel);
        await CheckWatchAsync(cancel);
    }

    private async Task CheckWatchAsync(CancellationToken cancel)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(12));
        byte[] bytes=new byte[1024];
        int length=0;
        while(true){
            var part=await watch!.ReceiveAsync(bytes.AsMemory(length),timeout.Token);
            if(part.MessageType!=WebSocketMessageType.Text)throw new IOException("watch_closed");
            length+=part.Count;
            if(part.EndOfMessage)break;
            if(length>=bytes.Length)throw new InvalidDataException("watch_limit");
        }
        using var data=JsonDocument.Parse(bytes.AsMemory(0,length));
        if(data.RootElement.GetProperty("type").GetString()!="grant.active")throw new IOException("grant_revoked");
    }

    internal void Respond(string value)
    {
        var request=Interlocked.Exchange(ref pending,null);
        if(request==null||value.Length is <1 or >4096||!request.TrySetResult(value))throw new InvalidDataException("unexpected_renewal");
    }

    // Linux 仅转发宿主必须已经建立 watch，不能在目录断开时转入旧网关的续验流程。
    internal async Task WatchAsync(CancellationToken cancel)
    {
        if(watch==null)throw new InvalidOperationException("watch_required");
        while(!cancel.IsCancellationRequested)await CheckWatchAsync(cancel);
    }

    internal async Task MaintainAsync(Func<string?> activeId,Func<string,string,CancellationToken,Task> challenge,CancellationToken cancel)
    {
        if(watch!=null){
            await WatchAsync(cancel);
            return;
        }
        // 无监听配置的旧网关仍要校验持续权限。时限包含发送等待、目录签名及回包，不允许旧授权无限延期。
        while(!cancel.IsCancellationRequested){
            TimeSpan remaining=DateTimeOffset.FromUnixTimeSeconds(expiresAt)-DateTimeOffset.UtcNow;
            if(remaining<=TimeSpan.Zero)throw new IOException("grant_expired");
            // 尾段不足两倍的最小续验间隔时，不能给客户端发送过密的挑战。仍以已验证的绝对截止为限。
            if(remaining<=TimeSpan.FromSeconds(6)){
                await Task.Delay(remaining,cancel);
                throw new IOException("grant_expired");
            }
            using var timeout=CancellationTokenSource.CreateLinkedTokenSource(cancel);
            timeout.CancelAfter(remaining);
            await Task.Delay(remaining/2,timeout.Token);
            while(activeId()==null)await Task.Delay(100,timeout.Token);
            string nonce=OriginalConnectionGrant.Encode(RandomNumberGenerator.GetBytes(32));
            var result=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            Volatile.Write(ref pending,result);
            await challenge(activeId()!,nonce,timeout.Token);
            string token=await result.Task.WaitAsync(timeout.Token);
            if(DateTimeOffset.UtcNow.ToUnixTimeSeconds()>=expiresAt||!grants.Verify(token,controller,nonce,out long next)||next<expiresAt)
                throw new IOException("grant_rejected");
            // 配对截止可能截短最后一张凭证。新挑战验签通过但截止相同，只能用完原有时长，不能再续。
            if(next==expiresAt){
                var tail=DateTimeOffset.FromUnixTimeSeconds(expiresAt)-DateTimeOffset.UtcNow;
                if(tail>TimeSpan.Zero)await Task.Delay(tail,cancel);
                throw new IOException("grant_expired");
            }
            expiresAt=next;
        }
    }

    public void Dispose()
    {
        watch?.Dispose();
        identity?.Dispose();
    }
}
