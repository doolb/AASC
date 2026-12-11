using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>校验绑定当前 TLS 设备及连接挑战的 Relay 短期授权。</summary>
internal sealed class OriginalConnectionGrant : IDisposable
{
    private readonly RSA key;
    private readonly string host;
    private OriginalConnectionGrant(RSA key,string host){this.key=key;this.host=host;}

    internal static OriginalConnectionGrant Load(string path,string host)
    {
        if(!Path.IsPathFullyQualified(path) || host.Length!=64 || host.Any(c=>!Uri.IsHexDigit(c)) || host!=host.ToLowerInvariant())throw new InvalidDataException("invalid_grant_config");
        var file=new FileInfo(path);if(!file.Exists || file.Length<1 || file.Length>16384)throw new InvalidDataException("invalid_grant_config");
        string pem=File.ReadAllText(path);if(pem.Contains("PRIVATE KEY",StringComparison.Ordinal))throw new InvalidDataException("invalid_grant_config");
        var rsa=RSA.Create();
        try {rsa.ImportFromPem(pem);if(rsa.KeySize<2048 || rsa.KeySize>4096)throw new InvalidDataException("invalid_grant_config");return new OriginalConnectionGrant(rsa,host);}
        catch {rsa.Dispose();throw;}
    }

    internal bool Verify(string token,string controller,string challenge)
    {
        try {
            if(token.Length>4096)return false;string[] parts=token.Split('.');if(parts.Length!=2)return false;
            byte[] body=Decode(parts[0]),signature=Decode(parts[1]);if(body.Length>2048 || signature.Length>512)return false;
            if(!key.VerifyData(Encoding.ASCII.GetBytes(parts[0]),signature,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1))return false;
            using var doc=JsonDocument.Parse(body);var root=doc.RootElement;if(root.ValueKind!=JsonValueKind.Object)return false;
            var fields=new HashSet<string>(StringComparer.Ordinal);foreach(var item in root.EnumerateObject())if(!fields.Add(item.Name))return false;
            if(fields.Count!=7 || root.GetProperty("typ").GetString()!="aasc-original-grant-v1" || root.GetProperty("scope").GetString()!="original.control" || root.GetProperty("sub").GetString()!=controller || root.GetProperty("aud").GetString()!=host || root.GetProperty("challenge").GetString()!=challenge)return false;
            if(!root.GetProperty("iat").TryGetInt64(out long iat) || !root.GetProperty("exp").TryGetInt64(out long exp))return false;
            long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();return iat<=now+5 && iat>=now-35 && exp>now && exp>iat && exp-iat<=30;
        } catch(Exception error) when(error is FormatException or JsonException or InvalidOperationException or KeyNotFoundException or CryptographicException){return false;}
    }

    internal static string Encode(byte[] bytes)=>Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');
    private static byte[] Decode(string value)
    {
        if(value.Length==0 || value.Any(c=>!(char.IsAsciiLetterOrDigit(c) || c=='-' || c=='_')))throw new FormatException();
        string padded=value.Replace('-','+').Replace('_','/');padded=padded.PadRight((padded.Length+3)/4*4,'=');
        byte[] bytes=Convert.FromBase64String(padded);if(Encode(bytes)!=value)throw new FormatException();return bytes;
    }
    public void Dispose()=>key.Dispose();
}
