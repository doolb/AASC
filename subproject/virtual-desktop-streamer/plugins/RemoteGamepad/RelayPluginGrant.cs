using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    internal sealed class RelayPluginController
    {
        [DataMember(Name = "id", IsRequired = true)] public string Id { get; set; } = "";
        [DataMember(Name = "allow", IsRequired = true)] public string[] Allow { get; set; } = Array.Empty<string>();
        [DataMember(Name = "requireConsent", EmitDefaultValue = false)] public bool RequireConsent { get; set; }
    }

    /// <summary>本机管理员维护的 Relay 插件细粒度授权策略。仅允许本机修改，禁止远端会话改写。</summary>
    [DataContract]
    internal sealed class RelayPluginGrantConfig
    {
        [DataMember(Name = "version", IsRequired = true)] public int Version { get; set; }
        [DataMember(Name = "hostId", IsRequired = true)] public string HostId { get; set; } = "";
        [DataMember(Name = "publicKeyFile", IsRequired = true)] public string PublicKeyFile { get; set; } = "";
        [DataMember(Name = "controllers", IsRequired = true)] public RelayPluginController[] Controllers { get; set; } = Array.Empty<RelayPluginController>();
    }

    [DataContract]
    internal sealed class RelayPluginGrantClaims
    {
        [DataMember(Name = "typ", IsRequired = true)] public string Typ { get; set; } = "";
        [DataMember(Name = "sub", IsRequired = true)] public string Sub { get; set; } = "";
        [DataMember(Name = "aud", IsRequired = true)] public string Aud { get; set; } = "";
        [DataMember(Name = "challenge", IsRequired = true)] public string Challenge { get; set; } = "";
        [DataMember(Name = "scope", IsRequired = true)] public string Scope { get; set; } = "";
        [DataMember(Name = "scopes", IsRequired = true)] public string[] Scopes { get; set; } = Array.Empty<string>();
        [DataMember(Name = "iat", IsRequired = true)] public long Iat { get; set; }
        [DataMember(Name = "exp", IsRequired = true)] public long Exp { get; set; }
    }

    /// <summary>校验 Relay 签发的短期插件业务凭证，兼容 net471 与 net10.0；失败绝不回退回环免认证或旧令牌。</summary>
    internal static class RelayPluginGrant
    {
        private static bool IsHex64(string? value)
        {
            if (value == null || value.Length != 64) return false;
            foreach (char ch in value)
            {
                if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) return false;
            }
            return true;
        }

        internal static string NewChallenge()
        {
            byte[] bytes = new byte[32];
            using (RandomNumberGenerator rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            return EncodeBase64Url(bytes);
        }

        internal static RelayPluginGrantConfig? ReadConfig(string directory)
        {
            string path = Path.Combine(directory, "relay-plugin-grant.json");
            try
            {
                if ((File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                    throw new InvalidDataException("invalid_relay_grant_config");
                using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                {
                    if (stream.Length < 1 || stream.Length > 65536) throw new InvalidDataException("invalid_relay_grant_config");
                    RelayPluginGrantConfig? config = (RelayPluginGrantConfig?)new DataContractJsonSerializer(typeof(RelayPluginGrantConfig)).ReadObject(stream);
                    if (config == null || config.Version != 1 || !IsHex64(config.HostId) ||
                        string.IsNullOrEmpty(config.PublicKeyFile) || !Path.IsPathRooted(config.PublicKeyFile) ||
                        config.Controllers == null || config.Controllers.Length > 64)
                        throw new InvalidDataException("invalid_relay_grant_config");
                    HashSet<string> ids = new HashSet<string>(StringComparer.Ordinal);
                    foreach (RelayPluginController entry in config.Controllers)
                    {
                        if (entry == null || !IsHex64(entry.Id) || !ids.Add(entry.Id) ||
                            entry.Allow == null || entry.Allow.Length == 0 ||
                            entry.Allow.Distinct(StringComparer.Ordinal).Count() != entry.Allow.Length ||
                            entry.Allow.Except(RemoteAccessPolicy.Scopes, StringComparer.Ordinal).Any())
                            throw new InvalidDataException("invalid_relay_grant_config");
                    }
                    return config;
                }
            }
            catch (FileNotFoundException) { return null; }
        }

        /// <summary>
        /// 当本机未单独维护静态 relay-plugin-grant.json 时，若管理员已启用 original-gateway.json 的
        /// controllerFingerprints="relay" 动态同账号信任模式，则复用其中的 Relay 验签公钥、hostDeviceId 与实时撤权配置。
        /// 任意文件为符号链接或字段不完整时一律拒绝。
        /// </summary>
        internal static bool TryReadDynamicGatewayGrant(string directory, out string hostId, out string publicKeyFile)
        {
            hostId = "";
            publicKeyFile = "";
            string path = Path.Combine(directory, "original-gateway.json");
            try
            {
                if ((File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                    return false;
                using (FileStream stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                {
                    if (stream.Length < 1 || stream.Length > 32768) return false;
                    OriginalGatewayConfig? config = (OriginalGatewayConfig?)new DataContractJsonSerializer(typeof(OriginalGatewayConfig)).ReadObject(stream);
                    if (config == null || !config.Enabled) return false;
                    if (!string.Equals((config.ControllerFingerprints ?? "").Trim(), "relay", StringComparison.OrdinalIgnoreCase))
                        return false;
                    string normalizedHost = (config.HostDeviceId ?? "").Replace(":", "").Trim().ToLowerInvariant();
                    if (!IsHex64(normalizedHost)) return false;
                    if (string.IsNullOrEmpty(config.RelayGrantPublicKeyFile) || !Path.IsPathRooted(config.RelayGrantPublicKeyFile) ||
                        string.IsNullOrEmpty(config.RelayWatchFile) || !Path.IsPathRooted(config.RelayWatchFile))
                        return false;
                    if ((File.GetAttributes(config.RelayGrantPublicKeyFile!) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                        return false;
                    if ((File.GetAttributes(config.RelayWatchFile!) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                        return false;
                    hostId = normalizedHost;
                    publicKeyFile = config.RelayGrantPublicKeyFile!;
                    return true;
                }
            }
            catch (Exception) { return false; }
        }

        internal static RemoteAccess? Authenticate(string directory, RemoteRequest first, string? expectedChallenge)
        {
            if (first.Type != "session.authenticate" || first.Kind != "relay.grant" || first.Protocol != 2) return null;
            if (string.IsNullOrEmpty(expectedChallenge) || expectedChallenge!.Length != 43 || string.IsNullOrEmpty(first.Token) || first.Token!.Length > 4096) return null;
            try
            {
                RelayPluginGrantConfig? staticConfig = ReadConfig(directory);
                string hostId;
                string publicKeyFile;
                bool dynamicMode;
                if (staticConfig != null)
                {
                    hostId = staticConfig.HostId;
                    publicKeyFile = staticConfig.PublicKeyFile;
                    dynamicMode = false;
                }
                else if (TryReadDynamicGatewayGrant(directory, out hostId, out publicKeyFile))
                {
                    dynamicMode = true;
                }
                else
                {
                    return null;
                }
                string[] parts = first.Token.Split('.');
                if (parts.Length != 2) return null;
                byte[] body = DecodeBase64Url(parts[0]);
                byte[] signature = DecodeBase64Url(parts[1]);
                if (body.Length == 0 || body.Length > 2048 || signature.Length == 0 || signature.Length > 512) return null;
                List<RSAParameters> publicKeys = LoadPublicKeys(publicKeyFile);
                byte[] signedPayload = Encoding.ASCII.GetBytes(parts[0]);
                bool verified = false;
                foreach (RSAParameters parameters in publicKeys)
                {
                    using (RSA rsa = RSA.Create())
                    {
                        rsa.ImportParameters(parameters);
                        if (rsa.VerifyData(signedPayload, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
                        {
                            verified = true;
                            break;
                        }
                    }
                }
                if (!verified) return null;
                RelayPluginGrantClaims? claims;
                using (MemoryStream stream = new MemoryStream(body))
                    claims = (RelayPluginGrantClaims?)new DataContractJsonSerializer(typeof(RelayPluginGrantClaims)).ReadObject(stream);
                if (claims == null || claims.Typ != "aasc-plugin-grant-v1" || claims.Scope != "plugin.session" ||
                    claims.Aud != hostId || claims.Challenge != expectedChallenge || !IsHex64(claims.Sub) ||
                    claims.Scopes == null || claims.Scopes.Length == 0 || claims.Scopes.Length > 32 ||
                    claims.Scopes.Distinct(StringComparer.Ordinal).Count() != claims.Scopes.Length ||
                    claims.Scopes.Except(RemoteAccessPolicy.Scopes, StringComparer.Ordinal).Any())
                    return null;
                long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                // 握手阶段严格校验 30 秒短期防重放窗口。
                if (claims.Iat > now + 5 || claims.Iat < now - 35 || claims.Exp <= now || claims.Exp <= claims.Iat || claims.Exp - claims.Iat > 30)
                    return null;
                if (!dynamicMode)
                {
                    RelayPluginController? controller = staticConfig!.Controllers.FirstOrDefault(item => item.Id == claims.Sub);
                    if (controller == null) return null;
                    string[] effective = claims.Scopes.Where(scope => controller.Allow.Contains(scope, StringComparer.Ordinal)).ToArray();
                    if (effective.Length == 0) return null;
                    return RemoteAccess.FromRelayGrant(controller.Id, effective, claims.Exp, controller.RequireConsent, dynamicRelay: false);
                }
                // 动态同账号信任模式运行在外层 OriginalTlsGateway（持续 watch + gateway.renew）的 WebRTC 隧道内：
                // 30 秒窗口仅用于握手防重放，业务会话有效期与外层隧道保持一致，并在网关停用或撤权时立即中断。
                return RemoteAccess.FromRelayGrant(claims.Sub, claims.Scopes, now + 86400, requireConsent: false, dynamicRelay: true);
            }
            catch (Exception) { return null; }
        }

        internal static bool StillAllowed(string directory, string controllerId, string[] grantedScopes, bool requireConsent, bool dynamicRelay = false)
        {
            RelayPluginGrantConfig? config = ReadConfig(directory);
            if (config != null)
            {
                RelayPluginController? controller = config.Controllers.FirstOrDefault(item => item.Id == controllerId);
                if (controller == null || controller.RequireConsent != requireConsent) return false;
                return grantedScopes.All(scope => controller.Allow.Contains(scope, StringComparer.Ordinal));
            }
            if (!dynamicRelay || requireConsent) return false;
            return TryReadDynamicGatewayGrant(directory, out _, out _) &&
                grantedScopes.Length > 0 &&
                !grantedScopes.Except(RemoteAccessPolicy.Scopes, StringComparer.Ordinal).Any();
        }

        // 支持 1–2 枚独立 RSA 公钥 PEM（SPKI 或 PKCS#1），满足密钥轮换窗口且拒绝符号链接。
        private static List<RSAParameters> LoadPublicKeys(string path)
        {
            if ((File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                throw new InvalidDataException("invalid_public_key_file");
            byte[] raw;
            using (FileStream input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            {
                if (input.Length < 1 || input.Length > 16384) throw new InvalidDataException("invalid_public_key_file");
                raw = new byte[(int)input.Length];
                int read = 0;
                while (read < raw.Length)
                {
                    int n = input.Read(raw, read, raw.Length - read);
                    if (n == 0) throw new EndOfStreamException();
                    read += n;
                }
                if (input.ReadByte() != -1) throw new InvalidDataException("invalid_public_key_file");
            }
            string pem = Encoding.UTF8.GetString(raw).TrimStart('\uFEFF').Trim();
            List<RSAParameters> keys = new List<RSAParameters>();
            List<byte[]> fingerprints = new List<byte[]>();
            int cursor = 0;
            while (cursor < pem.Length)
            {
                while (cursor < pem.Length && char.IsWhiteSpace(pem[cursor])) cursor++;
                if (cursor >= pem.Length) break;
                if (keys.Count >= 2) throw new InvalidDataException("too_many_keys");
                string label;
                if (pem.Substring(cursor).StartsWith("-----BEGIN PUBLIC KEY-----", StringComparison.Ordinal)) label = "PUBLIC KEY";
                else if (pem.Substring(cursor).StartsWith("-----BEGIN RSA PUBLIC KEY-----", StringComparison.Ordinal)) label = "RSA PUBLIC KEY";
                else throw new InvalidDataException("invalid_pem");
                string begin = "-----BEGIN " + label + "-----";
                string end = "-----END " + label + "-----";
                int endIndex = pem.IndexOf(end, cursor + begin.Length, StringComparison.Ordinal);
                if (endIndex < 0) throw new InvalidDataException("invalid_pem");
                string base64 = new string(pem.Substring(cursor + begin.Length, endIndex - (cursor + begin.Length)).Where(c => !char.IsWhiteSpace(c)).ToArray());
                byte[] der = Convert.FromBase64String(base64);
                RSAParameters parameters = label == "PUBLIC KEY" ? ParseSpkiRsa(der) : ParsePkcs1Rsa(der);
                int keyBits = parameters.Modulus!.Length * 8;
                if (keyBits < 2048 || keyBits > 4096) throw new InvalidDataException("invalid_key_size");
                if (fingerprints.Any(prev => prev.SequenceEqual(parameters.Modulus!))) throw new InvalidDataException("duplicate_key");
                fingerprints.Add(parameters.Modulus!);
                keys.Add(parameters);
                cursor = endIndex + end.Length;
            }
            if (keys.Count == 0) throw new InvalidDataException("empty_public_key_file");
            return keys;
        }

        private static RSAParameters ParseSpkiRsa(byte[] der)
        {
            int pos = 0;
            byte[] outer = ReadDerElement(der, ref pos, 0x30);
            if (pos != der.Length) throw new InvalidDataException("trailing_der");
            int innerPos = 0;
            byte[] algSeq = ReadDerElement(outer, ref innerPos, 0x30);
            int algPos = 0;
            byte[] oid = ReadDerElement(algSeq, ref algPos, 0x06);
            // rsaEncryption OID: 1.2.840.113549.1.1.1
            byte[] rsaOid = { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01 };
            if (!oid.SequenceEqual(rsaOid)) throw new InvalidDataException("unsupported_key_oid");
            byte[] bitString = ReadDerElement(outer, ref innerPos, 0x03);
            if (innerPos != outer.Length || bitString.Length < 2 || bitString[0] != 0) throw new InvalidDataException("invalid_spki_bitstring");
            byte[] pkcs1 = new byte[bitString.Length - 1];
            Buffer.BlockCopy(bitString, 1, pkcs1, 0, pkcs1.Length);
            return ParsePkcs1Rsa(pkcs1);
        }

        private static RSAParameters ParsePkcs1Rsa(byte[] der)
        {
            int pos = 0;
            byte[] seq = ReadDerElement(der, ref pos, 0x30);
            if (pos != der.Length) throw new InvalidDataException("trailing_der");
            int seqPos = 0;
            byte[] modulus = TrimUnsignedInteger(ReadDerElement(seq, ref seqPos, 0x02));
            byte[] exponent = TrimUnsignedInteger(ReadDerElement(seq, ref seqPos, 0x02));
            if (seqPos != seq.Length || modulus.Length == 0 || exponent.Length == 0) throw new InvalidDataException("invalid_rsa_key");
            return new RSAParameters { Modulus = modulus, Exponent = exponent };
        }

        private static byte[] ReadDerElement(byte[] data, ref int offset, byte expectedTag)
        {
            if (offset >= data.Length || data[offset++] != expectedTag) throw new InvalidDataException("unexpected_der_tag");
            if (offset >= data.Length) throw new InvalidDataException("truncated_der_length");
            int length = data[offset++];
            if ((length & 0x80) != 0)
            {
                int count = length & 0x7F;
                if (count < 1 || count > 3 || offset + count > data.Length) throw new InvalidDataException("invalid_der_length");
                length = 0;
                for (int i = 0; i < count; i++) length = (length << 8) | data[offset++];
            }
            if (length < 0 || offset + length > data.Length) throw new InvalidDataException("truncated_der_value");
            byte[] value = new byte[length];
            Buffer.BlockCopy(data, offset, value, 0, length);
            offset += length;
            return value;
        }

        private static byte[] TrimUnsignedInteger(byte[] value)
        {
            if (value.Length == 0 || (value[0] & 0x80) != 0) throw new InvalidDataException("negative_der_integer");
            int start = 0;
            while (start < value.Length - 1 && value[start] == 0) start++;
            byte[] trimmed = new byte[value.Length - start];
            Buffer.BlockCopy(value, start, trimmed, 0, trimmed.Length);
            return trimmed;
        }

        internal static string EncodeBase64Url(byte[] bytes)
            => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

        internal static byte[] DecodeBase64Url(string value)
        {
            if (string.IsNullOrEmpty(value)) throw new FormatException();
            foreach (char ch in value)
            {
                bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_';
                if (!ok) throw new FormatException();
            }
            string padded = value.Replace('-', '+').Replace('_', '/');
            padded = padded.PadRight((padded.Length + 3) / 4 * 4, '=');
            byte[] bytes = Convert.FromBase64String(padded);
            if (EncodeBase64Url(bytes) != value) throw new FormatException();
            return bytes;
        }
    }
}
