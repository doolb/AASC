using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>校验绑定当前 TLS 设备及连接挑战的 Relay 短期授权。</summary>
internal sealed class OriginalConnectionGrant : IDisposable
{
    private readonly string path,host;
    private readonly object gate=new();
    private Func<byte[]>? readKey;
    private RSA[] keys=[];
    private byte[] digest=[];
    private bool disposed;
    private OriginalConnectionGrant(string path,string host){this.path=path;this.host=host;}

    internal static OriginalConnectionGrant Load(string path,string host,Func<byte[]>? readKey=null)
    {
        if(!Path.IsPathFullyQualified(path)||host.Length!=64||host.Any(c=>!Uri.IsHexDigit(c))||host!=host.ToLowerInvariant())
            throw new InvalidDataException("invalid_grant_config");
        var result=new OriginalConnectionGrant(path,host){readKey=readKey};
        try{result.Refresh();return result;}
        catch{result.Dispose();throw new InvalidDataException("invalid_grant_config");}
    }

    // 允许管理员先加入新公钥，再切换签发端，最后移除旧公钥。每次验签都核对文件，不使用上次的坏配置兜底。
    private byte[] ReadFile()
    {
        if(disposed||(File.GetAttributes(path)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)
            throw new InvalidDataException("invalid_grant_config");
        using var input=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete);
        if(input.Length is <1 or >16384)throw new InvalidDataException("invalid_grant_config");
        byte[] bytes=new byte[(int)input.Length];
        input.ReadExactly(bytes);
        if(input.ReadByte()!=-1)throw new InvalidDataException("invalid_grant_config");
        return bytes;
    }

    private void Refresh()
    {
        if(disposed)throw new InvalidDataException("invalid_grant_config");
        // Linux 的受限目录按文件描述符验证权限及所有者，所有换钥复查都经过同一入口。
        byte[] bytes=readKey?.Invoke()??ReadFile();
        if(bytes.Length is <1 or >16384)throw new InvalidDataException("invalid_grant_config");
        byte[] hash=SHA256.HashData(bytes);
        if(hash.AsSpan().SequenceEqual(digest))return;
        ReadOnlySpan<char> pem=Encoding.UTF8.GetString(bytes).AsSpan().TrimStart('\uFEFF').Trim();
        var next=new List<RSA>();
        try{
            while(!pem.IsEmpty){
                if(next.Count>=2||!PemEncoding.TryFind(pem,out var fields)||fields.Location.Start.Value!=0||
                    pem[fields.Label] is not ("PUBLIC KEY" or "RSA PUBLIC KEY"))throw new InvalidDataException("invalid_grant_config");
                var key=RSA.Create();
                next.Add(key);
                key.ImportFromPem(pem[fields.Location]);
                if(key.KeySize is <2048 or >4096||(next.Count==2&&key.ExportSubjectPublicKeyInfo().AsSpan().SequenceEqual(next[0].ExportSubjectPublicKeyInfo())))
                    throw new InvalidDataException("invalid_grant_config");
                pem=pem[fields.Location.End..].Trim();
            }
            if(next.Count==0)throw new InvalidDataException("invalid_grant_config");
            foreach(var old in keys)old.Dispose();
            keys=next.ToArray();digest=hash;next.Clear();
        }finally{foreach(var key in next)key.Dispose();}
    }

    private bool Signed(byte[] payload,byte[] signature)
    {
        lock(gate){
            Refresh();
            return keys.Any(key=>key.VerifyData(payload,signature,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1));
        }
    }

    internal bool Verify(string token,string controller,string challenge,out long expiresAt)
    {
        expiresAt=0;
        try {
            if(token.Length>4096)return false;string[] parts=token.Split('.');if(parts.Length!=2)return false;
            byte[] body=Decode(parts[0]),signature=Decode(parts[1]);if(body.Length>2048 || signature.Length>512)return false;
            if(!Signed(Encoding.ASCII.GetBytes(parts[0]),signature))return false;
            using var doc=JsonDocument.Parse(body);var root=doc.RootElement;if(root.ValueKind!=JsonValueKind.Object)return false;
            var fields=new HashSet<string>(StringComparer.Ordinal);foreach(var item in root.EnumerateObject())if(!fields.Add(item.Name))return false;
            if(fields.Count!=7 || root.GetProperty("typ").GetString()!="aasc-original-grant-v1" || root.GetProperty("scope").GetString()!="original.control" || root.GetProperty("sub").GetString()!=controller || root.GetProperty("aud").GetString()!=host || root.GetProperty("challenge").GetString()!=challenge)return false;
            if(!root.GetProperty("iat").TryGetInt64(out long iat) || !root.GetProperty("exp").TryGetInt64(out long exp))return false;
            long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();expiresAt=exp;return iat<=now+5 && iat>=now-35 && exp>now && exp>iat && exp-iat<=30;
        } catch(Exception error) when(error is FormatException or JsonException or InvalidOperationException or KeyNotFoundException or CryptographicException or IOException or InvalidDataException or UnauthorizedAccessException or ArgumentException){return false;}
    }

    /// <summary>在不改变 aasc-original-grant-v1 7 字段强校验的前提下，使用同一组 Relay 公钥核验 plugin.session 凭证是否包含指定细粒度权限（如 port.forward）。</summary>
    internal bool VerifyPluginScope(string token,string controller,string challenge,string requiredScope)
        => VerifyPluginScopes(token,controller,challenge,out string[] scopes) && scopes.Contains(requiredScope,StringComparer.Ordinal);

    // 同一次验签产生不可提权的权限快照，转发和桌面不能分别解析不同的载荷。
    internal bool VerifyPluginScopes(string token,string controller,string challenge,out string[] scopes)
    {
        scopes=[];
        try {
            if(string.IsNullOrEmpty(token)||token.Length>4096)return false;
            string[] parts=token.Split('.');if(parts.Length!=2)return false;
            byte[] body=Decode(parts[0]),signature=Decode(parts[1]);if(body.Length>2048 || signature.Length>512)return false;
            if(!Signed(Encoding.ASCII.GetBytes(parts[0]),signature))return false;
            using var doc=JsonDocument.Parse(body);var root=doc.RootElement;if(root.ValueKind!=JsonValueKind.Object)return false;
            HashSet<string> fields=new(StringComparer.Ordinal);
            foreach(JsonProperty field in root.EnumerateObject())if(!fields.Add(field.Name))return false;
            if(root.GetProperty("typ").GetString()!="aasc-plugin-grant-v1" || root.GetProperty("scope").GetString()!="plugin.session" ||
               root.GetProperty("sub").GetString()!=controller || root.GetProperty("aud").GetString()!=host ||
               root.GetProperty("challenge").GetString()!=challenge)return false;
            if(!root.GetProperty("iat").TryGetInt64(out long iat) || !root.GetProperty("exp").TryGetInt64(out long exp))return false;
            long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if(iat>now+5 || iat<now-35 || exp<=now || exp<=iat || exp-iat>30)return false;
            if(!root.TryGetProperty("scopes",out var scopesEl) || scopesEl.ValueKind!=JsonValueKind.Array)return false;
            HashSet<string> unique=new(StringComparer.Ordinal);
            foreach(JsonElement item in scopesEl.EnumerateArray()) {
                if(item.ValueKind!=JsonValueKind.String || item.GetString() is not {Length:>0 and <=64} scope || !unique.Add(scope))return false;
            }
            scopes=unique.ToArray();
            return scopes.Length>0;
        } catch(Exception error) when(error is FormatException or JsonException or InvalidOperationException or KeyNotFoundException or CryptographicException or IOException or InvalidDataException or UnauthorizedAccessException or ArgumentException){return false;}
    }

    internal static string Encode(byte[] bytes)=>Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');
    private static byte[] Decode(string value)
    {
        if(value.Length==0 || value.Any(c=>!(char.IsAsciiLetterOrDigit(c) || c=='-' || c=='_')))throw new FormatException();
        string padded=value.Replace('-','+').Replace('_','/');padded=padded.PadRight((padded.Length+3)/4*4,'=');
        byte[] bytes=Convert.FromBase64String(padded);if(Encode(bytes)!=value)throw new FormatException();return bytes;
    }
    public void Dispose()
    {
        lock(gate){disposed=true;foreach(var key in keys)key.Dispose();keys=[];}
    }
}
