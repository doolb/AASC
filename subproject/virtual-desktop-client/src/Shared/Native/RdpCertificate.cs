using System.IO;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace VirtualDesktopClient.Native;

internal enum RdpDecision { Cancel, Once, Remember }
internal sealed record RdpCertificate(string Endpoint,string Reason,string Subject,string Issuer,
    DateTime From,DateTime Until,string Fingerprint)
{
    // 证书字段来自远端。移除控制、双向格式和换行，防止远端伪造对话框内的其他字段。
    private static string Clean(string value)=>new(value.Where(c=>!char.IsControl(c) &&
        char.GetUnicodeCategory(c) is not (System.Globalization.UnicodeCategory.Format or
            System.Globalization.UnicodeCategory.LineSeparator or System.Globalization.UnicodeCategory.ParagraphSeparator))
        .Take(160).ToArray());
    internal string Details=>$"{Reason}\n\n目标　{Endpoint}\n证书　{Subject}\n颁发者　{Issuer}\n"+
        $"有效期　{From:yyyy-MM-dd} 至 {Until:yyyy-MM-dd}\n\nSHA-256\n{Fingerprint}\n\n"+
        "请向目标机核对指纹。仅本次连接不会保存证书，记住指纹只对这条设备记录生效。无法确认请取消。";

    // 允许机主逐台核对自签、缺少受信任链或名称不符。证书无效及已有指纹变化时不显示忽略按钮。
    internal static RdpCertificate? Inspect(X509Certificate2 cert,string name,int port,string pin,string route="")
    {
        string hash=cert.GetCertHashString(HashAlgorithmName.SHA256);
        var now=DateTime.UtcNow;
        if(now<cert.NotBefore.ToUniversalTime() || now>cert.NotAfter.ToUniversalTime())
            throw new IOException("RDP 服务器证书已过期或尚未生效");
        if(pin.Length!=0)
        {
            if(!pin.Equals(hash,StringComparison.OrdinalIgnoreCase))
                throw new IOException("RDP 服务器证书与指定指纹不符，连接已停止。请在目标机重新核对证书");
            return null;
        }
        using var chain=new X509Chain();
        chain.ChainPolicy.ApplicationPolicy.Add(new Oid("1.3.6.1.5.5.7.3.1"));
        chain.ChainPolicy.DisableCertificateDownloads=true;
        chain.ChainPolicy.RevocationMode=X509RevocationMode.NoCheck;
        bool matches=cert.MatchesHostname(name),trusted=chain.Build(cert);
        if(trusted && matches)return null;
        const X509ChainStatusFlags unknown=X509ChainStatusFlags.UntrustedRoot|X509ChainStatusFlags.PartialChain;
        if(!trusted && chain.ChainStatus.Any(s=>(s.Status & ~unknown)!=0))
            throw new IOException("RDP 服务器证书链无效，已停止连接");
        string reason=(trusted,matches) switch{
            (false,false)=>"颁发机构不受信任，证书名称也与目标不符。",
            (false,true)=>"系统无法确认此证书的颁发机构。",
            _=>"证书名称与输入的主机名或 IP 不符。"};
        string endpoint=route.Length==0?name+":"+port:route+" / "+name;
        return new(Clean(endpoint),reason,Clean(cert.Subject),Clean(cert.Issuer),cert.NotBefore,cert.NotAfter,hash);
    }
}
