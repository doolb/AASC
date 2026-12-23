using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Shared;

internal static partial class MediaChecks
{
    private static void CheckMediaTurn(string data,Action<bool,string> check)
    {
        var directory=Directory.CreateDirectory(Path.Combine(data,"turn-test")).FullName;
        string secret=Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        string server="turn:127.0.0.1:3479";
        string configuration=Path.Combine(directory,"media-turn.json"),policy=Path.Combine(directory,"remote-access.json");
        void Configure(bool tcp=true,string? url=null)=>File.WriteAllText(configuration,
            JsonSerializer.Serialize(new{version=1,server=url??server,secret,lifetime=3600,tcp}));
        RemoteAccess Grant(params string[] allow)
        {
            File.WriteAllText(policy,JsonSerializer.Serialize(new{version=1,profiles=new[]{
                new{id="viewer",tokenSha256=new string('d',64),expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+1800,allow}}}));
            return new RemoteAccess(RemoteAccessPolicy.Read(directory)!.Profiles[0]);
        }
        long elapsed=0;
        var issuer=new MediaTurnAuthority(directory,()=>elapsed);
        var grant=Grant("media","media.turn");
        check(issuer.Open(grant)==null,"媒体中转默认关闭");
        Configure(url:"turn:127.0.0.1:3479?transport=udp");check(issuer.Open(grant)==null,"服务地址不接受预置查询参数");
        Configure(false);
        foreach(var role in new[]{RemoteAccess.Account,RemoteAccess.Administrator,RemoteAccess.Local,Grant("media"),Grant("media.turn")})
            check(issuer.Open(role)==null&&!role.Allows(new RemoteRequest{Type="rtc.turn"}),"需要显式媒体和中转双权限");
        grant=Grant("media","media.turn");
        var udp=new RemoteRequest{Type="rtc.turn",Id="relay-first",Kind="udp"};
        var tcp=new RemoteRequest{Type="rtc.turn",Id="relay-second",Kind="tcp"};
        check(issuer.Open(grant)!.Reserve(tcp,out _)=="turn_invalid","禁用 TCP 严格拒绝");
        Configure();
        var a=issuer.Open(grant)!;var b=issuer.Open(grant)!;
        check(a.Reserve(udp,out var client)==null&&client!.Valid("udp")&&!client.Valid("tcp"),"收到有效 UDP 短期凭据");
        check(b.Reserve(udp,out _)=="turn_frequent","相同身份跨连接频率限制");
        check(b.Consume(client!.ticket)==null,"连接之间不能交换中转票据");
        var host=a.Consume(client.ticket)!;
        check(host.Valid("udp")&&host.username!=client.username&&host.credential!=client.credential&&
            client.expiresAt==grant.Profile!.ExpiresAt,"双方独立且不超过委派期限");
        using var hmac=new HMACSHA1(Encoding.ASCII.GetBytes(secret));
        foreach(var ticket in new[]{host,client}){
            check(Convert.ToBase64String(hmac.ComputeHash(Encoding.ASCII.GetBytes(ticket.username)))==ticket.credential&&
                !JsonSerializer.Serialize(ticket).Contains(secret)&&!ticket.ToString()!.Contains(ticket.credential),"媒体中转摘要正确且不发送长期密钥");
        }
        check(a.Consume(client.ticket)==null,"中转票据禁止重复消费");
        check(a.Reserve(tcp,out var second)==null&&second!.Valid("tcp"),"授权的同址 TCP 回退");
        elapsed=25000;check(a.Consume(second!.ticket)==null,"过期中转票据拒绝");
        a.Reserve(udp,out var revoked);Grant("media");
        check(a.Consume(revoked!.ticket)==null&&a.Reserve(tcp,out _)=="access_denied","移除中转权限后旧票据失效");
        grant=Grant("media","media.turn");elapsed+=10000;
        var current=issuer.Open(grant)!;current.Reserve(udp,out var rotated);
        secret=Convert.ToHexString(RandomNumberGenerator.GetBytes(32));Configure();
        check(current.Consume(rotated!.ticket)==null,"宿主切换密钥后旧票据失效");
    }
}
