using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>只负责身份材料的生成和校验，由不同宿主各自负责目录权限与持久化。</summary>
internal static class RelayHostIdentity
{
    internal static string ValidatePublicKey(string pem)
    {
        string text = (pem ?? "").Trim();
        if (text.Length is < 200 or > 4096 ||
            !text.StartsWith("-----BEGIN PUBLIC KEY-----", StringComparison.Ordinal) ||
            !text.EndsWith("-----END PUBLIC KEY-----", StringComparison.Ordinal))
            throw new InvalidDataException("服务端返回的授权公钥 PEM 格式无效");
        using var rsa = RSA.Create();
        rsa.ImportFromPem(text);
        if (rsa.KeySize is < 2048 or > 4096)
            throw new InvalidDataException("服务端返回的授权公钥长度不在安全范围内");
        return text;
    }

    internal static byte[] CreatePkcs12(string password, string subject, string? sanDns)
    {
        using var ecdsa = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var req = new CertificateRequest(subject, ecdsa, HashAlgorithmName.SHA256);
        req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, false));
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, false));
        if (!string.IsNullOrEmpty(sanDns))
        {
            var san = new SubjectAlternativeNameBuilder();
            san.AddDnsName(sanDns);
            req.CertificateExtensions.Add(san.Build());
        }
        var now = DateTimeOffset.UtcNow;
        using var cert = req.CreateSelfSigned(now.AddMinutes(-5), now.AddYears(10));
        return cert.Export(X509ContentType.Pfx, password);
    }
}
