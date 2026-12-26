using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Config;

/// <summary>首次 setup 才能创建私钥。已登记的目录缺失材料时必须修复，不能悄悄换证。</summary>
internal sealed class Identities(PrivateDirectory dir)
{
    internal static string Fingerprint(X509Certificate2 certificate) =>
        Convert.ToHexStringLower(SHA256.HashData(certificate.RawData));

    internal X509Certificate2 Gateway(string name, bool create = false)
    {
        X509Certificate2 certificate = Load("gateway", create, name);
        if (certificate.MatchesHostname(name, allowWildcards: false, allowCommonName: false)) return certificate;
        certificate.Dispose();
        throw new InvalidDataException("gateway_name_mismatch");
    }

    internal X509Certificate2 Host(string expected, bool create = false)
    {
        X509Certificate2 certificate = Load("host", create, null);
        if (expected.Length == 0 || Fingerprint(certificate) == expected) return certificate;
        certificate.Dispose();
        throw new InvalidDataException("host_identity_mismatch");
    }

    private X509Certificate2 Load(string kind, bool create, string? name)
    {
        byte[]? pfx = dir.TryRead(kind + ".pfx", 1048576);
        byte[]? pwd = dir.TryRead(kind + ".pwd", 4096);
        try
        {
            if (pwd == null && create && pfx == null)
            {
                pwd = Encoding.ASCII.GetBytes(Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
                dir.Write(kind + ".pwd", pwd);
            }
            if (pwd == null) throw new InvalidDataException("missing_identity_password");
            string password = Encoding.ASCII.GetString(pwd);
            if (create && pfx == null)
            {
                pfx = RelayHostIdentity.CreatePkcs12(password, "CN=" + (name ?? "aasc-vd-host"), name);
                dir.Write(kind + ".pfx", pfx);
            }
            if (pfx == null) throw new InvalidDataException("missing_identity");
            X509Certificate2 certificate = X509CertificateLoader.LoadPkcs12(pfx, password, RelayDirectoryClient.TlsKeyStorageFlags);
            if (certificate.HasPrivateKey && ValidNow(certificate)) return certificate;
            certificate.Dispose();
            throw new InvalidDataException("invalid_identity");
        }
        finally
        {
            if (pfx != null) CryptographicOperations.ZeroMemory(pfx);
            if (pwd != null) CryptographicOperations.ZeroMemory(pwd);
        }
    }

    internal static bool ValidNow(X509Certificate2 certificate) =>
        certificate.NotBefore.ToUniversalTime() <= DateTime.UtcNow && DateTime.UtcNow < certificate.NotAfter.ToUniversalTime();

    internal OriginalConnectionGrant Grants(string hostId) =>
        OriginalConnectionGrant.Load(Path.Combine(dir.FullPath, "grant.pub.pem"), hostId, () => dir.Read("grant.pub.pem", 16384));

    // 宿主只相信首次安全引入的授权公钥。以后轮换可由管理员以双公钥 PEM 原子替换。
    internal void PrepareGrantKey(string? file, string? returned)
    {
        byte[]? stored = dir.TryRead("grant.pub.pem", 16384);
        string? supplied = file == null ? null : Encoding.UTF8.GetString(PrivateDirectory.ImportPublicKey(file));
        string[] candidates = new[] { supplied, returned }.OfType<string>()
            .Select(RelayHostIdentity.ValidatePublicKey).ToArray();
        if (candidates.Length == 0 && stored == null) throw new InvalidDataException("grant_key_required");
        if (candidates.Length == 0) return;

        using RSA first = RSA.Create();
        first.ImportFromPem(candidates[0]);
        string canonical = first.ExportSubjectPublicKeyInfoPem();
        foreach (string candidate in candidates.Skip(1))
        {
            using RSA next = RSA.Create();
            next.ImportFromPem(candidate);
            if (next.ExportSubjectPublicKeyInfoPem() != canonical) throw new InvalidDataException("grant_key_mismatch");
        }
        if (stored == null)
        {
            dir.Write("grant.pub.pem", Encoding.ASCII.GetBytes(canonical + "\n"));
            return;
        }
        // 手工维护的双公钥文件不能在重新入网时被服务端覆盖。
        if (!Encoding.ASCII.GetString(stored).Replace("\r", "").Contains(canonical, StringComparison.Ordinal))
            throw new InvalidDataException("grant_key_mismatch");
    }
}
