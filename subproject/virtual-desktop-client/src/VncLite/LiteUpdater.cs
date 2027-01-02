using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.VncLite
{
    [DataContract]
    internal sealed class UpdateEnvelope
    {
        [DataMember(Name = "payload")] public string? Payload { get; set; }
        [DataMember(Name = "signature")] public string? Signature { get; set; }
    }

    [DataContract]
    internal sealed class LiteReleaseInfo
    {
        [DataMember(Name = "platform")] public string? Platform { get; set; }
        [DataMember(Name = "serial")] public long Serial { get; set; }
        [DataMember(Name = "version")] public string? Version { get; set; }
        [DataMember(Name = "bytes")] public long Bytes { get; set; }
        [DataMember(Name = "sha256")] public string? Sha256 { get; set; }
    }

    internal sealed class LiteUpdatePlan
    {
        internal LiteReleaseInfo Release { get; }
        internal Uri[] Sources { get; }
        internal LiteUpdatePlan(LiteReleaseInfo release, Uri[] sources) { Release = release; Sources = sources; }
    }

    [DataContract]
    internal sealed class LiteUpdateConfig
    {
        [DataMember] public string LanUrl { get; set; } = DefaultLanRoot;
        [DataMember] public bool AutoCheck { get; set; } = true;

        internal const string DefaultWanRoot = "http://120.79.245.103/mnt/virtual-desktop/";
        internal const string DefaultLanRoot = "http://192.168.1.39/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/VncLite/updates/";

        internal static LiteUpdateConfig Load(string file)
        {
            try
            {
                if (!File.Exists(file)) return new LiteUpdateConfig();
                using var fs = File.OpenRead(file);
                var ser = new DataContractJsonSerializer(typeof(LiteUpdateConfig));
                return (ser.ReadObject(fs) as LiteUpdateConfig) ?? new LiteUpdateConfig();
            }
            catch { return new LiteUpdateConfig(); }
        }

        internal void Save(string file)
        {
            LiteUpdater.NormalizeRoot(LanUrl);
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            using var fs = File.Create(file);
            var ser = new DataContractJsonSerializer(typeof(LiteUpdateConfig));
            ser.WriteObject(fs, this);
        }
    }

    // 复用主项目 RSA-3072 + SHA-256 签名公钥；支持局域网/公网双源检查、断点续传与单 EXE 无黑框原地替换。
    internal sealed class LiteUpdater
    {
        private static readonly Regex Hex64 = new Regex("^[a-f0-9]{64}\\z", RegexOptions.Compiled);
        private static readonly HttpClient SharedHttp = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseProxy = false
        });
        private readonly HttpClient http;

        internal LiteUpdater(HttpClient? client = null) { http = client ?? SharedHttp; }

        internal static Uri NormalizeRoot(string value)
        {
            string trimmed = (value ?? "").Trim().TrimEnd('/') + "/";
            if (!Uri.TryCreate(trimmed, UriKind.Absolute, out Uri? uri) ||
                (uri.Scheme != "http" && uri.Scheme != "https") ||
                !string.IsNullOrEmpty(uri.UserInfo) || !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
                throw new InvalidDataException("请输入有效的 HTTP 或 HTTPS 更新目录地址");
            return uri;
        }

        // 解析 X.509 DER SubjectPublicKeyInfo 中的 RSA Modulus / Exponent（兼容所有 .NET Framework 4.7）。
        internal static RSAParameters ParseRsaSpki(string base64Spki)
        {
            byte[] der = Convert.FromBase64String(base64Spki);
            int pos = 0;
            int ReadLen(byte[] buf, ref int p)
            {
                int b = buf[p++];
                if ((b & 0x80) == 0) return b;
                int count = b & 0x7f;
                if (count < 1 || count > 4) throw new InvalidDataException("ASN.1 长度无效");
                int len = 0;
                for (int i = 0; i < count; i++) len = (len << 8) | buf[p++];
                return len;
            }
            void ExpectTag(byte[] buf, ref int p, byte tag)
            {
                if (buf[p++] != tag) throw new InvalidDataException("ASN.1 标签不匹配");
                ReadLen(buf, ref p);
            }
            byte[] ReadInteger(byte[] buf, ref int p)
            {
                if (buf[p++] != 0x02) throw new InvalidDataException("缺少 RSA 整数");
                int len = ReadLen(buf, ref p);
                while (len > 1 && buf[p] == 0x00) { p++; len--; }
                byte[] res = new byte[len];
                Buffer.BlockCopy(buf, p, res, 0, len);
                p += len;
                return res;
            }
            ExpectTag(der, ref pos, 0x30); // SubjectPublicKeyInfo SEQUENCE
            if (der[pos++] != 0x30) throw new InvalidDataException("缺少 AlgorithmIdentifier");
            int algLen = ReadLen(der, ref pos);
            pos += algLen;
            if (der[pos++] != 0x03) throw new InvalidDataException("缺少 BIT STRING");
            ReadLen(der, ref pos);
            if (der[pos++] != 0x00) throw new InvalidDataException("BIT STRING 填充无效");
            ExpectTag(der, ref pos, 0x30); // RSAPublicKey SEQUENCE
            byte[] modulus = ReadInteger(der, ref pos);
            byte[] exponent = ReadInteger(der, ref pos);
            return new RSAParameters { Modulus = modulus, Exponent = exponent };
        }

        internal static LiteReleaseInfo VerifyEnvelope(byte[] jsonBytes, string publicKeyBase64 = UpdateKey.Public)
        {
            UpdateEnvelope? env;
            using (var ms = new MemoryStream(jsonBytes, false))
            {
                var ser = new DataContractJsonSerializer(typeof(UpdateEnvelope));
                env = ser.ReadObject(ms) as UpdateEnvelope;
            }
            if (env == null || string.IsNullOrEmpty(env.Payload) || string.IsNullOrEmpty(env.Signature))
                throw new InvalidDataException("更新清单格式错误");
            byte[] payload = Convert.FromBase64String(env.Payload);
            byte[] signature = Convert.FromBase64String(env.Signature);
            using (var rsa = new RSACryptoServiceProvider())
            {
                rsa.PersistKeyInCsp = false;
                rsa.ImportParameters(ParseRsaSpki(publicKeyBase64));
                if (!rsa.VerifyData(payload, CryptoConfig.MapNameToOID("SHA256")!, signature))
                    throw new InvalidDataException("更新清单 RSA 签名校验失败");
            }
            LiteReleaseInfo? info;
            using (var ms = new MemoryStream(payload, false))
            {
                var ser = new DataContractJsonSerializer(typeof(LiteReleaseInfo));
                info = ser.ReadObject(ms) as LiteReleaseInfo;
            }
            if (info == null || info.Platform != "vnc-lite" || info.Serial < 1 ||
                info.Bytes <= 0 || info.Bytes > 64 * 1024 * 1024 ||
                string.IsNullOrWhiteSpace(info.Version) || string.IsNullOrEmpty(info.Sha256) ||
                !Hex64.IsMatch(info.Sha256))
                throw new InvalidDataException("更新清单字段无效");
            return info;
        }

        private async Task<LiteReleaseInfo?> FetchManifestAsync(Uri root, CancellationToken token)
        {
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(token);
                cts.CancelAfter(TimeSpan.FromSeconds(6));
                using var resp = await http.GetAsync(new Uri(root, "vnc-lite-update.json"),
                    HttpCompletionOption.ResponseHeadersRead, cts.Token).ConfigureAwait(false);
                if (!resp.IsSuccessStatusCode) return null;
                byte[] bytes = await resp.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                if (bytes.Length > 262144) return null;
                return VerifyEnvelope(bytes);
            }
            catch { return null; }
        }

        internal async Task<LiteUpdatePlan?> CheckAsync(string lanUrl, long currentSerial, CancellationToken token,
            string? wanUrl = null)
        {
            var roots = new List<Uri>();
            if (!string.IsNullOrWhiteSpace(lanUrl))
            {
                try { roots.Add(NormalizeRoot(lanUrl)); } catch { }
            }
            roots.Add(NormalizeRoot(wanUrl ?? LiteUpdateConfig.DefaultWanRoot));

            var results = await Task.WhenAll(roots.Select(r => FetchManifestAsync(r, token))).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            var latest = results.Where(x => x != null).OrderByDescending(x => x!.Serial).FirstOrDefault();
            if (latest == null) throw new InvalidDataException("未获取到有效的签名更新清单");
            if (latest.Serial <= currentSerial) return null;

            var validSources = new List<Uri>();
            for (int i = 0; i < roots.Count; i++)
            {
                if (results[i]?.Sha256 == latest.Sha256 || i == roots.Count - 1)
                    if (!validSources.Contains(roots[i])) validSources.Add(roots[i]);
            }
            return new LiteUpdatePlan(latest, validSources.ToArray());
        }

        internal static bool MatchesFile(string path, long expectedBytes, string expectedSha256)
        {
            if (!File.Exists(path) || new FileInfo(path).Length != expectedBytes) return false;
            using var sha = SHA256.Create();
            using var fs = File.OpenRead(path);
            string actual = BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
            return actual == expectedSha256;
        }

        internal async Task<string> DownloadAsync(LiteUpdatePlan plan, string cacheDir, IProgress<string>? progress, CancellationToken token)
        {
            Directory.CreateDirectory(cacheDir);
            string target = Path.Combine(cacheDir, plan.Release.Sha256 + ".exe");
            string part = target + ".part";
            if (MatchesFile(target, plan.Release.Bytes, plan.Release.Sha256!)) return target;

            foreach (Uri root in plan.Sources)
            {
                token.ThrowIfCancellationRequested();
                try
                {
                    long offset = File.Exists(part) ? new FileInfo(part).Length : 0;
                    if (offset >= plan.Release.Bytes) offset = 0;
                    await TransferAsync(root, plan.Release, part, offset, progress, token).ConfigureAwait(false);
                    if (!MatchesFile(part, plan.Release.Bytes, plan.Release.Sha256!) && offset > 0)
                        await TransferAsync(root, plan.Release, part, 0, progress, token).ConfigureAwait(false);
                    if (!MatchesFile(part, plan.Release.Bytes, plan.Release.Sha256!))
                    {
                        if (File.Exists(part)) File.Delete(part);
                        throw new InvalidDataException("SHA-256 校验失败");
                    }
                    if (File.Exists(target)) File.Delete(target);
                    File.Move(part, target);
                    return target;
                }
                catch when (!token.IsCancellationRequested) { }
            }
            throw new IOException("下载新版本失败或校验未通过，请稍后重试");
        }

        private async Task TransferAsync(Uri root, LiteReleaseInfo info, string part, long offset,
            IProgress<string>? progress, CancellationToken token)
        {
            string source = root.AbsoluteUri == LiteUpdateConfig.DefaultWanRoot ? "公网" : "局域网";
            using var req = new HttpRequestMessage(HttpMethod.Get, new Uri(root, info.Sha256 + ".exe"));
            if (offset > 0) req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(offset, null);
            using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false);
            if (resp.StatusCode == HttpStatusCode.OK) offset = 0;
            else if (resp.StatusCode != HttpStatusCode.PartialContent ||
                     resp.Content.Headers.ContentRange?.From != offset)
                throw new IOException("断点续传响应不符");

            using var input = await resp.Content.ReadAsStreamAsync().ConfigureAwait(false);
            using var output = new FileStream(part, offset == 0 ? FileMode.Create : FileMode.Append,
                FileAccess.Write, FileShare.None);
            byte[] buf = new byte[65536];
            long written = offset;
            var sw = Stopwatch.StartNew();
            long nextReport = 0;
            while (written < info.Bytes)
            {
                int n = await input.ReadAsync(buf, 0, (int)Math.Min(buf.Length, info.Bytes - written), token).ConfigureAwait(false);
                if (n <= 0) throw new IOException("下载提前中断");
                await output.WriteAsync(buf, 0, n, token).ConfigureAwait(false);
                written += n;
                if (sw.ElapsedMilliseconds >= nextReport || written == info.Bytes)
                {
                    nextReport = sw.ElapsedMilliseconds + 250;
                    progress?.Report($"{source} 下载中 {written * 100.0 / info.Bytes:F1}% ({written / 1024} / {info.Bytes / 1024} KB)");
                }
            }
        }

        // 单 EXE 无黑框原地替换：校验新包 -> 改名旧包为 .old -> 原子切换新包 -> 拉起新进程清理 .old。
        internal static void ApplySingleExeAndRestart(string currentExePath, string downloadedExePath, long expectedBytes, string expectedSha256, bool launchNew = true)
        {
            if (!MatchesFile(downloadedExePath, expectedBytes, expectedSha256))
                throw new InvalidDataException("待安装更新包校验失败");
            string staged = currentExePath + ".new";
            string backup = currentExePath + ".old";
            File.Copy(downloadedExePath, staged, true);
            if (!MatchesFile(staged, expectedBytes, expectedSha256))
            {
                File.Delete(staged);
                throw new IOException("复制更新包到目标目录失败");
            }
            bool movedOld = false;
            try
            {
                if (File.Exists(backup)) File.Delete(backup);
                File.Move(currentExePath, backup);
                movedOld = true;
                File.Move(staged, currentExePath);
            }
            catch
            {
                if (movedOld && !File.Exists(currentExePath) && File.Exists(backup))
                    try { File.Move(backup, currentExePath); } catch { }
                if (File.Exists(staged)) try { File.Delete(staged); } catch { }
                throw;
            }
            if (launchNew)
            {
                Process.Start(new ProcessStartInfo(currentExePath, "--cleanup-old") { UseShellExecute = false });
            }
        }
    }
}
