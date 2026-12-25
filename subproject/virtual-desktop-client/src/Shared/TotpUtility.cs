using System.Security.Cryptography;
using System.Text;

namespace VirtualDesktopClient.Shared;

/// <summary>
/// RFC 4648 Base32 与 RFC 6238 TOTP（HMAC-SHA1 / 6 位 / 30 秒）本地计算工具，
/// 支持 APK 本机保存两步认证密钥、实时生成动态码，以及导入导出标准 otpauth:// URI。
/// </summary>
internal static class TotpUtility
{
    private const string Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    internal const int PeriodSeconds = 30;
    internal const int Digits = 6;

    internal static string GenerateSecret(int byteLength = 20)
    {
        if (byteLength is < 16 or > 64)
            throw new ArgumentOutOfRangeException(nameof(byteLength));
        byte[] bytes = RandomNumberGenerator.GetBytes(byteLength);
        try
        {
            return Base32Encode(bytes);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    internal static string Base32Encode(ReadOnlySpan<byte> data)
    {
        if (data.IsEmpty) return string.Empty;
        var sb = new StringBuilder((data.Length * 8 + 4) / 5);
        int bits = 0;
        int value = 0;
        foreach (byte b in data)
        {
            value = (value << 8) | b;
            bits += 8;
            while (bits >= 5)
            {
                bits -= 5;
                sb.Append(Alphabet[(value >> bits) & 31]);
            }
        }
        if (bits > 0)
        {
            sb.Append(Alphabet[(value << (5 - bits)) & 31]);
        }
        return sb.ToString();
    }

    internal static byte[] Base32Decode(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
            throw new ArgumentException("TOTP 密钥不能为空");
        string clean = NormalizeRawBase32(input);
        if (clean.Length == 0)
            throw new ArgumentException("TOTP 密钥格式无效");

        var output = new List<byte>((clean.Length * 5) / 8);
        int bits = 0;
        int value = 0;
        foreach (char ch in clean)
        {
            int idx = Alphabet.IndexOf(ch);
            if (idx < 0)
                throw new ArgumentException("TOTP 密钥包含非 Base32 字符");
            value = (value << 5) | idx;
            bits += 5;
            if (bits >= 8)
            {
                bits -= 8;
                output.Add((byte)((value >> bits) & 0xff));
            }
        }
        return output.ToArray();
    }

    internal static bool TryParseSecretOrUri(string? input, out string normalizedSecret)
    {
        normalizedSecret = "";
        if (string.IsNullOrWhiteSpace(input)) return false;
        string raw = input.Trim();
        string candidate = raw;
        if (raw.StartsWith("otpauth://", StringComparison.OrdinalIgnoreCase))
        {
            if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri)) return false;
            string query = uri.Query.TrimStart('?');
            string? secretParam = null;
            foreach (string pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                int eq = pair.IndexOf('=');
                if (eq <= 0) continue;
                string k = Uri.UnescapeDataString(pair[..eq]);
                if (k.Equals("secret", StringComparison.OrdinalIgnoreCase))
                {
                    secretParam = Uri.UnescapeDataString(pair[(eq + 1)..]);
                    break;
                }
            }
            if (string.IsNullOrWhiteSpace(secretParam)) return false;
            candidate = secretParam;
        }
        try
        {
            byte[] decoded = Base32Decode(candidate);
            bool ok = decoded.Length is >= 16 and <= 64;
            CryptographicOperations.ZeroMemory(decoded);
            if (!ok) return false;
            normalizedSecret = NormalizeRawBase32(candidate);
            return true;
        }
        catch
        {
            return false;
        }
    }

    internal static string ComputeCode(string base32Secret, DateTimeOffset? nowUtc = null, int stepOffset = 0)
    {
        byte[] key = Base32Decode(base32Secret);
        try
        {
            long unixSeconds = (nowUtc ?? DateTimeOffset.UtcNow).ToUnixTimeSeconds();
            long counter = (unixSeconds / PeriodSeconds) + stepOffset;
            if (counter < 0) counter = 0;

            Span<byte> msg = stackalloc byte[8];
            for (int i = 7; i >= 0; i--)
            {
                msg[i] = (byte)(counter & 0xff);
                counter >>= 8;
            }

            Span<byte> hash = stackalloc byte[20];
            using var hmac = new HMACSHA1(key);
            if (!hmac.TryComputeHash(msg, hash, out _))
                throw new CryptographicException("无法计算 TOTP 摘要");

            int offset = hash[19] & 0x0f;
            int binary =
                ((hash[offset] & 0x7f) << 24) |
                ((hash[offset + 1] & 0xff) << 16) |
                ((hash[offset + 2] & 0xff) << 8) |
                (hash[offset + 3] & 0xff);
            int otp = binary % 1_000_000;
            return otp.ToString("D6");
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
        }
    }

    internal static int RemainingSeconds(DateTimeOffset? nowUtc = null)
    {
        long unixSeconds = (nowUtc ?? DateTimeOffset.UtcNow).ToUnixTimeSeconds();
        int elapsed = (int)(unixSeconds % PeriodSeconds);
        return PeriodSeconds - elapsed;
    }

    internal static string FormatOtpAuthUri(string account, string base32Secret, string issuer = "AASC-Relay")
    {
        string safeAccount = string.IsNullOrWhiteSpace(account) ? "user" : account.Trim();
        string safeIssuer = string.IsNullOrWhiteSpace(issuer) ? "AASC-Relay" : issuer.Trim();
        string cleanSecret = NormalizeRawBase32(base32Secret);
        string label = $"{Uri.EscapeDataString(safeIssuer)}:{Uri.EscapeDataString(safeAccount)}";
        return $"otpauth://totp/{label}?secret={cleanSecret}&issuer={Uri.EscapeDataString(safeIssuer)}&algorithm=SHA1&digits={Digits}&period={PeriodSeconds}";
    }

    private static string NormalizeRawBase32(string raw)
    {
        var sb = new StringBuilder(raw.Length);
        foreach (char c in raw.Trim().ToUpperInvariant())
        {
            if (c is ' ' or '-' or '\t' or '\r' or '\n' or '=') continue;
            sb.Append(c);
        }
        return sb.ToString();
    }
}
