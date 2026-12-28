using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace VirtualDesktopClient.Shared;

internal record UpdateFile(string Path, long Bytes, string Sha256);
internal record ReleaseInfo(string Platform, long Serial, string Version, long Bytes, string Sha256, UpdateFile[] Files);
internal record UpdatePlan(ReleaseInfo Release, Uri[] Sources);
internal record UpdateSettings(string Lan, bool Automatic = true)
{
    internal static UpdateSettings Read(string file, string folder)
    {
        try { return JsonSerializer.Deserialize<UpdateSettings>(File.ReadAllText(file)) ?? throw new InvalidDataException(); }
        catch { return new(DesktopUpdates.Backup + folder + "/updates/"); }
    }

    internal void Save(string file)
    {
        SignedUpdates.Address(Lan);
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, JsonSerializer.Serialize(this));
    }
}

internal sealed class SignedUpdates(string cache, IProgress<string> progress, HttpClient? transport = null)
{
    // 两端均限制重定向，地址只来自客户端设置，清单不能指定任意 URL。
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false });
    private readonly HttpClient http = transport ?? Client;
    private static readonly Regex Digest = new("^[a-f0-9]{64}\\z");
    internal static Uri Address(string value)
    {
        if (!Uri.TryCreate(value.Trim().TrimEnd('/') + "/", UriKind.Absolute, out Uri? uri) ||
            uri.Scheme is not ("https" or "http") || uri.UserInfo + uri.Query + uri.Fragment != "")
            throw new InvalidDataException("请输入有效的 HTTP 或 HTTPS 目录地址");
        return uri;
    }

    internal static ReleaseInfo Verify(byte[] envelope, string platform, string key = UpdateKey.Public)
    {
        using JsonDocument doc = JsonDocument.Parse(envelope);
        byte[] body = doc.RootElement.GetProperty("payload").GetBytesFromBase64();
        using RSA rsa = RSA.Create();
        rsa.ImportSubjectPublicKeyInfo(Convert.FromBase64String(key), out _);
        if (!rsa.VerifyData(body, doc.RootElement.GetProperty("signature").GetBytesFromBase64(),
                            HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
            throw new InvalidDataException("清单签名错误");
        ReleaseInfo info = JsonSerializer.Deserialize<ReleaseInfo>(body, JsonSerializerOptions.Web)!;
        if (info.Platform != platform || info.Serial < 1 || info.Bytes is <= 0 or > 536870912 ||
            !Digest.IsMatch(info.Sha256) || string.IsNullOrWhiteSpace(info.Version) || info.Files.Length > 5000)
            throw new InvalidDataException("更新清单无效");
        HashSet<string> seen = new(StringComparer.OrdinalIgnoreCase);
        foreach (UpdateFile file in info.Files)
            if (!Digest.IsMatch(file.Sha256) || file.Bytes is < 0 or > 536870912 || !seen.Add(file.Path) ||
                file.Path.Split('/').Any(p => !Regex.IsMatch(p,@"^[\w. -]+\z") || p.EndsWith('.') || p.EndsWith(' ')))
                throw new InvalidDataException("更新文件路径或摘要无效");
        if (platform == "windows" && (!seen.Contains("VDUpdater.exe") || !seen.Contains("Client.Wpf.exe")
            || seen.Contains("native-manifest.json") || info.Files.Sum(f=>f.Bytes)>2147483648))
            throw new InvalidDataException("Windows 文件清单不完整");
        return info;
    }

    private async Task<ReleaseInfo?> ReadAsync(Uri root, string platform, CancellationToken token)
    {
        try
        {
            using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(6));
            using HttpResponseMessage response = await http.GetAsync(new Uri(root, platform+"-update.json"),
                HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            response.EnsureSuccessStatusCode();
            await response.Content.LoadIntoBufferAsync(1048576, timeout.Token);
            return Verify(await response.Content.ReadAsByteArrayAsync(timeout.Token), platform);
        }
        catch (Exception) when (!token.IsCancellationRequested) { return null; }
    }

    internal async Task<UpdatePlan?> Check(string platform, string lan, long installed, CancellationToken token)
    {
        Uri[] roots = [Address(lan), Address(DesktopUpdates.Root)];
        ReleaseInfo?[] found = await Task.WhenAll(roots.Select(source=>ReadAsync(source,platform,token)));
        token.ThrowIfCancellationRequested();
        ReleaseInfo latest = found.OfType<ReleaseInfo>().MaxBy(f=>f.Serial)
            ?? throw new InvalidDataException("未获取到有效签名清单");
        if (latest.Serial <= installed) return null;
        // 镜像清单缺失时仍可按可信摘要尝试公网包。过期镜像不参与下载。
        Uri[] sources = roots.Where((uri,i)=>i==1 || found[i]?.Sha256==latest.Sha256).Distinct().ToArray();
        return new(latest,sources);
    }

    internal static bool Matches(string path, long bytes, string hash)
    {
        if (!File.Exists(path) || new FileInfo(path).Length != bytes) return false;
        using FileStream stream = File.OpenRead(path);
        return Convert.ToHexStringLower(SHA256.HashData(stream)) == hash;
    }

    internal async Task<string> Fetch(UpdatePlan plan, string suffix, long bytes, string hash, CancellationToken token,
                                      long completed=0, long total=0)
    {
        Directory.CreateDirectory(cache);
        string path = Path.Combine(cache,hash+suffix);
        string part = path+".part";
        if (Matches(path,bytes,hash)) return path;
        foreach (Uri root in plan.Sources)
        {
            token.ThrowIfCancellationRequested();
            try
            {
                long start = File.Exists(part) ? new FileInfo(part).Length : 0;
                if (start >= bytes) start = 0;
                await Transfer(root,start);
                // 前一源留下的断点可能已损坏，此时从当前源完整重取。
                if (!Matches(part,bytes,hash) && start>0) await Transfer(root,0);
                if (!Matches(part,bytes,hash)) { File.Delete(part); throw new InvalidDataException(); }
                File.Move(part,path,true);
                return path;
            }
            catch (Exception) when (!token.IsCancellationRequested) { }
        }
        token.ThrowIfCancellationRequested();
        throw new IOException("下载失败或文件校验未通过，请重试");

        async Task Transfer(Uri root,long offset)
        {
            string source = root.AbsoluteUri==DesktopUpdates.Root ? "公网" : "局域网";
            using CancellationTokenSource limit = CancellationTokenSource.CreateLinkedTokenSource(token);
            int seconds = source=="公网" ? 20 : 6;
            limit.CancelAfter(TimeSpan.FromSeconds(seconds));
            using HttpRequestMessage request = new(HttpMethod.Get,new Uri(root,suffix=="" ? "objects/"+hash : hash+suffix));
            if (offset>0) request.Headers.Range = new(offset,null);
            using HttpResponseMessage response = await http.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,limit.Token);
            if (response.StatusCode == HttpStatusCode.OK) offset=0;
            else if (response.StatusCode != HttpStatusCode.PartialContent ||
                     response.Content.Headers.ContentRange?.From != offset) throw new IOException();
            if (response.Content.Headers.ContentLength is long size && size != bytes-offset) throw new IOException();
            using Stream input = await response.Content.ReadAsStreamAsync(limit.Token);
            using FileStream output = new(part,offset==0?FileMode.Create:FileMode.Append,FileAccess.Write,FileShare.None);
            byte[] buffer = new byte[65536];
            Stopwatch clock = Stopwatch.StartNew();
            long next=0, length=offset, all=total==0?bytes:total;
            while (length<bytes)
            {
                limit.CancelAfter(TimeSpan.FromSeconds(seconds));
                int count = await input.ReadAsync(buffer,limit.Token);
                if (count==0 || count>bytes-length) throw new IOException();
                await output.WriteAsync(buffer.AsMemory(0,count),token);
                length+=count;
                if (clock.ElapsedMilliseconds<next && length<bytes) continue;
                next=clock.ElapsedMilliseconds+300;
                double speed=(length-offset)/Math.Max(.01,clock.Elapsed.TotalSeconds)/1048576;
                progress.Report($"{source} {(completed+length)*100.0/all:F1}% · {speed:F1} MB/s · 剩余 {(all-completed-length)/1048576.0:F1} MB");
            }
        }
    }
}
