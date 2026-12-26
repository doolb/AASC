using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>
/// 宿主机一次性本机回环绑定向导服务（--bind-relay-web）：
/// 仅监听 127.0.0.1 随机空闲端口并要求随机 state 令牌，打开本地网页展示手机审批二维码与 4 位确认码；
/// 手机批准后自动取回一次性绑定码与只读 grantPubPem，在本地完成证书生成、/enroll 入网与配置写入，随后自动关闭端口退出。
/// </summary>
internal static class RelayBindWebServer
{
    private sealed record ActiveRequest(Uri RelayUrl, string RelayPin, string HostName, string RequestId, string PollSecret);

    internal static async Task<int> Run(string[] args)
    {
        var opts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        bool openBrowser = true;
        for (int i = 1; i < args.Length; i++)
        {
            if (args[i] == "--no-browser") { openBrowser = false; continue; }
            if (!args[i].StartsWith("--", StringComparison.Ordinal) || i + 1 >= args.Length) return Usage();
            opts[args[i][2..]] = args[++i];
        }
        if (!opts.TryGetValue("dir", out string? dir) || string.IsNullOrWhiteSpace(dir) ||
            !opts.TryGetValue("plugin-token", out string? pluginToken) || !File.Exists(pluginToken))
            return Usage();

        string fullDir = Path.GetFullPath(dir);
        string fullToken = Path.GetFullPath(pluginToken);
        string? fallbackGrantPub = opts.TryGetValue("grant-pub", out string? gp) && File.Exists(gp) ? Path.GetFullPath(gp) : null;
        string defaultRelay = opts.TryGetValue("relay", out string? r) && !string.IsNullOrWhiteSpace(r) ? r.Trim() : RelayAccountStore.DefaultPublicRelayUrl;
        string defaultPin = opts.TryGetValue("pin", out string? p) && !string.IsNullOrWhiteSpace(p) ? p.Trim() : "ca";
        string defaultName = opts.TryGetValue("name", out string? n) && !string.IsNullOrWhiteSpace(n) ? n.Trim() : Environment.MachineName;
        int timeoutSec = opts.TryGetValue("timeout", out string? ts) && int.TryParse(ts, out int parsedSec) ? Math.Clamp(parsedSec, 15, 600) : 300;

        string stateToken = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24))
            .Replace('+', '-').Replace('/', '_').TrimEnd('=');
        byte[] stateBytes = Encoding.ASCII.GetBytes(stateToken);
        string htmlPage = RenderLocalBindHtml(defaultRelay, defaultPin, defaultName, stateToken);

        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        string url = $"http://127.0.0.1:{port}/?s={stateToken}";

        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSec));
        object stateLock = new();
        ActiveRequest? active = null;
        bool bound = false;

        Emit(new { type = "bind.listening", url, port });
        if (openBrowser)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch { /* 无图形桌面或无默认浏览器时保留 stdout URL 供调用方处理 */ }
        }

        try
        {
            while (!stop.IsCancellationRequested)
            {
                TcpClient client;
                try { client = await listener.AcceptTcpClientAsync(stop.Token); }
                catch (OperationCanceledException) { break; }
                _ = Task.Run(() => HandleClientAsync(client), CancellationToken.None);
            }
            return bound ? 0 : 1;
        }
        finally
        {
            try { listener.Stop(); } catch { }
        }

        async Task HandleClientAsync(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 10_000;
                    client.SendTimeout = 10_000;
                    using var stream = client.GetStream();
                    var req = await ReadHttpRequestAsync(stream, stop.Token);
                    if (req == null) return;

                    if (!HasValidState(req.QueryState, stateBytes))
                    {
                        await WriteJsonAsync(stream, 403, new { error = "forbidden" });
                        return;
                    }
                    if (!IsSafeLocalOrigin(req.Origin, port))
                    {
                        await WriteJsonAsync(stream, 403, new { error = "cross_origin_denied" });
                        return;
                    }

                    if (req.Method == "GET" && req.Path == "/")
                    {
                        await WriteResponseAsync(stream, 200, "text/html; charset=utf-8", Encoding.UTF8.GetBytes(htmlPage));
                        return;
                    }
                    if (req.Method == "POST" && req.Path == "/api/create")
                    {
                        await HandleCreateAsync(stream, req.Body);
                        return;
                    }
                    if (req.Method == "POST" && req.Path == "/api/poll")
                    {
                        await HandlePollAsync(stream);
                        return;
                    }
                    await WriteJsonAsync(stream, 404, new { error = "not_found" });
                }
                catch
                {
                    // 单次本地连接异常不影响主监听循环。
                }
            }
        }

        async Task HandleCreateAsync(NetworkStream stream, string body)
        {
            try
            {
                string relayRaw = defaultRelay, pinRaw = defaultPin, hostName = defaultName;
                if (!string.IsNullOrWhiteSpace(body))
                {
                    using var doc = JsonDocument.Parse(body);
                    var el = doc.RootElement;
                    if (el.TryGetProperty("relayUrl", out var ru) && ru.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(ru.GetString()))
                        relayRaw = ru.GetString()!.Trim();
                    if (el.TryGetProperty("relayPin", out var rp) && rp.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(rp.GetString()))
                        pinRaw = rp.GetString()!.Trim();
                    if (el.TryGetProperty("hostName", out var hn) && hn.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(hn.GetString()))
                        hostName = hn.GetString()!.Trim();
                }
                if (!Uri.TryCreate(relayRaw, UriKind.Absolute, out var relayUri) ||
                    !RelayDirectoryClient.TryExtractBasePath(relayUri, "/devices", out _))
                {
                    await WriteJsonAsync(stream, 400, new { error = "Relay 地址必须为 wss://地址[:端口][/前缀]/devices" });
                    return;
                }
                string pin = RelayBindUri.NormalizeRelayPin(pinRaw, relayUri);
                Uri effectiveUri = relayUri;
                string effectivePin = pin;
                bool fallbackResolved = false;
                RelayJoinCreated created;
                try
                {
                    created = await RelayDirectoryClient.CreateJoinRequestAsync(effectiveUri, effectivePin, "host", hostName, stop.Token);
                }
                catch (Exception ex) when (IsTlsOrTransportFailure(ex))
                {
                    // 仅对默认公网域名 c.aasc.us（ca）在 TLS/传输层握手失败时通过 DNS 解析 IPv4 并携带固定自签证书指纹重试。
                    var fallback = await RelayAccountStore.TryResolveDefaultPublicRelayIpEndpointAsync(relayUri, pin, stop.Token);
                    if (fallback == null) throw;
                    effectiveUri = fallback.Value.RelayUrl;
                    effectivePin = fallback.Value.Pin;
                    fallbackResolved = true;
                    created = await RelayDirectoryClient.CreateJoinRequestAsync(effectiveUri, effectivePin, "host", hostName, stop.Token);
                }
                lock (stateLock)
                {
                    active = new ActiveRequest(effectiveUri, effectivePin, created.Name, created.RequestId, created.PollSecret);
                }
                await WriteJsonAsync(stream, 200, new
                {
                    requestId = created.RequestId,
                    code = created.Code,
                    ttlSeconds = created.TtlSeconds,
                    hostName = created.Name,
                    approveQrSvg = created.ApproveQrSvg,
                    relayUrl = effectiveUri.AbsoluteUri,
                    relayPin = effectivePin,
                    fallbackResolved
                });
            }
            catch (Exception ex)
            {
                await WriteJsonAsync(stream, 400, new { error = ex.GetBaseException().Message });
            }
        }

        async Task HandlePollAsync(NetworkStream stream)
        {
            ActiveRequest? current;
            lock (stateLock)
            {
                if (bound)
                {
                    current = null;
                }
                else current = active;
            }
            if (bound)
            {
                await WriteJsonAsync(stream, 200, new { status = "bound" });
                return;
            }
            if (current == null)
            {
                await WriteJsonAsync(stream, 200, new { status = "expired" });
                return;
            }
            try
            {
                var st = await RelayDirectoryClient.PollJoinStatusAsync(current.RelayUrl, current.RelayPin, current.RequestId, current.PollSecret, stop.Token);
                if (string.Equals(st.Status, "pending", StringComparison.OrdinalIgnoreCase))
                {
                    await WriteJsonAsync(stream, 200, new { status = "pending", remainingSeconds = st.RemainingSeconds });
                    return;
                }
                if (string.Equals(st.Status, "approved", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(st.BindUri))
                {
                    string? grantPubPath = null;
                    if (!string.IsNullOrWhiteSpace(st.GrantPubPem))
                    {
                        grantPubPath = RelayHostSetup.WriteValidatedGrantPubPem(fullDir, st.GrantPubPem);
                    }
                    else if (fallbackGrantPub != null && File.Exists(fallbackGrantPub))
                    {
                        grantPubPath = fallbackGrantPub;
                    }
                    else
                    {
                        string localPub = Path.Combine(fullDir, "grant.pub.pem");
                        if (File.Exists(localPub)) grantPubPath = localPub;
                    }
                    if (grantPubPath == null)
                    {
                        await WriteJsonAsync(stream, 500, new { error = "服务端未下发 grantPubPem 且本机缺少 grant.pub.pem，请先升级公网 Relay 服务" });
                        return;
                    }

                    var setup = await RelayHostSetup.SetupWithBindUriAsync(
                        fullDir, grantPubPath, fullToken, st.BindUri, current.HostName, cancel: stop.Token);
                    lock (stateLock)
                    {
                        bound = true;
                        active = null;
                    }
                    Emit(new { type = "bind.completed", account = setup.Owner, hostName = setup.HostName, hostDeviceId = setup.HostDeviceId });
                    await WriteJsonAsync(stream, 200, new
                    {
                        status = "bound",
                        account = setup.Owner,
                        hostName = setup.HostName,
                        hostDeviceId = setup.HostDeviceId
                    });
                    // 留出短暂窗口让浏览器收完响应并展示成功页，再自动关闭本机临时端口。
                    _ = Task.Run(async () => { await Task.Delay(1500); stop.Cancel(); });
                    return;
                }

                lock (stateLock) { if (ReferenceEquals(active, current)) active = null; }
                await WriteJsonAsync(stream, 200, new { status = "expired" });
            }
            catch (Exception ex)
            {
                await WriteJsonAsync(stream, 400, new { error = ex.GetBaseException().Message });
            }
        }
    }

    private sealed record HttpReq(string Method, string Path, string QueryState, string Origin, string Body);

    private static async Task<HttpReq?> ReadHttpRequestAsync(NetworkStream stream, CancellationToken token)
    {
        byte[] buf = new byte[8192];
        int total = 0;
        int headerEnd = -1;
        while (total < buf.Length)
        {
            int n = await stream.ReadAsync(buf.AsMemory(total, buf.Length - total), token);
            if (n == 0) break;
            total += n;
            headerEnd = FindHeaderEnd(buf, total);
            if (headerEnd >= 0) break;
        }
        if (headerEnd < 0) return null;
        string headerText = Encoding.ASCII.GetString(buf, 0, headerEnd);
        string[] lines = headerText.Split("\r\n", StringSplitOptions.None);
        if (lines.Length == 0) return null;
        string[] reqLine = lines[0].Split(' ');
        if (reqLine.Length < 2) return null;
        string method = reqLine[0].ToUpperInvariant();
        string rawTarget = reqLine[1];
        string path = rawTarget;
        string queryState = "";
        int qIdx = rawTarget.IndexOf('?');
        if (qIdx >= 0)
        {
            path = rawTarget[..qIdx];
            string query = rawTarget[(qIdx + 1)..];
            foreach (string pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
            {
                int eq = pair.IndexOf('=');
                if (eq > 0 && pair[..eq] == "s")
                    queryState = Uri.UnescapeDataString(pair[(eq + 1)..]);
            }
        }

        int contentLength = 0;
        string origin = "";
        for (int i = 1; i < lines.Length; i++)
        {
            int colon = lines[i].IndexOf(':');
            if (colon <= 0) continue;
            string name = lines[i][..colon].Trim();
            string val = lines[i][(colon + 1)..].Trim();
            if (name.Equals("Content-Length", StringComparison.OrdinalIgnoreCase) && int.TryParse(val, out int cl))
                contentLength = cl;
            else if (name.Equals("Origin", StringComparison.OrdinalIgnoreCase))
                origin = val;
        }
        if (contentLength < 0 || contentLength > 4096) return null;

        int bodyStart = headerEnd + 4;
        byte[] bodyBytes = new byte[contentLength];
        int copied = Math.Min(contentLength, Math.Max(0, total - bodyStart));
        if (copied > 0) Buffer.BlockCopy(buf, bodyStart, bodyBytes, 0, copied);
        while (copied < contentLength)
        {
            int n = await stream.ReadAsync(bodyBytes.AsMemory(copied, contentLength - copied), token);
            if (n == 0) break;
            copied += n;
        }
        return new HttpReq(method, path, queryState, origin, Encoding.UTF8.GetString(bodyBytes, 0, copied));
    }

    private static int FindHeaderEnd(byte[] buf, int length)
    {
        for (int i = 0; i + 3 < length; i++)
        {
            if (buf[i] == '\r' && buf[i + 1] == '\n' && buf[i + 2] == '\r' && buf[i + 3] == '\n')
                return i;
        }
        return -1;
    }

    private static bool IsTlsOrTransportFailure(Exception ex)
    {
        for (Exception? cur = ex; cur != null; cur = cur.InnerException)
        {
            if (cur is HttpRequestException or AuthenticationException or IOException or SocketException)
                return true;
        }
        return false;
    }

    private static bool HasValidState(string candidate, byte[] expected)
    {
        if (string.IsNullOrEmpty(candidate) || candidate.Length != expected.Length) return false;
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(candidate), expected);
    }

    private static bool IsSafeLocalOrigin(string origin, int port)
    {
        if (string.IsNullOrEmpty(origin)) return true;
        return string.Equals(origin, $"http://127.0.0.1:{port}", StringComparison.OrdinalIgnoreCase)
            || string.Equals(origin, $"http://localhost:{port}", StringComparison.OrdinalIgnoreCase);
    }

    private static Task WriteJsonAsync(NetworkStream stream, int statusCode, object payload)
        => WriteResponseAsync(stream, statusCode, "application/json; charset=utf-8", JsonSerializer.SerializeToUtf8Bytes(payload));

    private static async Task WriteResponseAsync(NetworkStream stream, int statusCode, string contentType, byte[] body)
    {
        string statusText = statusCode switch { 200 => "OK", 400 => "Bad Request", 403 => "Forbidden", 404 => "Not Found", _ => "Error" };
        string headers =
            $"HTTP/1.1 {statusCode} {statusText}\r\n" +
            $"Content-Type: {contentType}\r\n" +
            $"Content-Length: {body.Length}\r\n" +
            "Cache-Control: no-store\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "X-Frame-Options: DENY\r\n" +
            "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'\r\n" +
            "Connection: close\r\n\r\n";
        byte[] headBytes = Encoding.ASCII.GetBytes(headers);
        await stream.WriteAsync(headBytes);
        if (body.Length > 0) await stream.WriteAsync(body);
        await stream.FlushAsync();
    }

    private static void Emit(object payload) => Console.WriteLine(JsonSerializer.Serialize(payload));

    private static int Usage()
    {
        Console.Error.WriteLine("用法：BrowserMedia --bind-relay-web --dir <插件数据目录> --plugin-token <admin-token.txt> [--grant-pub <grant.pub.pem>] [--relay wss://.../devices] [--pin ca] [--name 宿主名] [--no-browser]");
        return 2;
    }

    private static string RenderLocalBindHtml(string defaultRelay, string defaultPin, string defaultName, string stateToken)
    {
        string relayJson = JsonSerializer.Serialize(defaultRelay);
        string pinJson = JsonSerializer.Serialize(defaultPin);
        string nameJson = JsonSerializer.Serialize(defaultName);
        string stateJson = JsonSerializer.Serialize(stateToken);
        return $$"""
<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>宿主机绑定公网 Relay · 手机扫码</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:"Microsoft YaHei UI","Segoe UI",sans-serif;background:#f0f4f7;color:#18243b;padding:24px 16px}
  .card{max-width:540px;margin:0 auto 16px;background:#fff;border-radius:16px;padding:24px;box-shadow:0 4px 20px rgba(24,36,59,.06)}
  h1{margin:0 0 8px;font-size:22px}
  p.sub{margin:0 0 16px;color:#66758c;font-size:13px;line-height:1.6}
  label{display:block;font-size:13px;font-weight:600;margin:10px 0 6px}
  input{width:100%;padding:10px 12px;border:1px solid #dce3ec;border-radius:10px;font-size:14px;color:#18243b}
  button{margin-top:12px;width:100%;padding:12px;border:0;border-radius:10px;background:#3a7bfc;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
  button.secondary{background:#e8f2ff;color:#1f57c3}
  button:disabled{opacity:.5;cursor:not-allowed}
  .qr{width:240px;height:240px;margin:14px auto;padding:8px;border:1px solid #e2e8f0;border-radius:12px;background:#fff}
  .qr svg{width:100%;height:100%;display:block}
  .code{font-size:34px;font-weight:700;letter-spacing:8px;text-align:center;color:#3a7bfc;margin:6px 0}
  .status{text-align:center;font-size:13px;color:#66758c;margin-top:8px;line-height:1.6}
  .ok{color:#0f7b3e;font-weight:600;font-size:15px}
  .err{color:#c62828;font-weight:600}
  .hidden{display:none}
  details{margin-top:14px;border-top:1px solid #edf2f7;padding-top:10px}
  summary{cursor:pointer;color:#66758c;font-size:13px}
</style>
</head>
<body>
<div class="card">
  <h1>宿主机绑定公网 Relay</h1>
  <p class="sub">用已绑定的手机 APK 打开「连接公网 → 扫码批准新设备加入」扫描下方二维码，并在手机上输入 4 位确认码。批准后本机将自动生成宿主证书、完成入网并重启公网通道。</p>
  <div id="pendingBox">
    <div id="qrBox" class="qr"></div>
    <div class="status">请在手机扫码后输入下方 4 位确认码：</div>
    <div id="codeBox" class="code">----</div>
    <div id="statusBox" class="status">正在向公网 Relay 申请绑定二维码…</div>
    <button id="regenBtn" class="secondary">重新生成二维码</button>
    <details>
      <summary>高级设置（宿主名称 / Relay 地址与指纹）</summary>
      <label for="hostName">宿主机名称</label>
      <input id="hostName" maxlength="48">
      <label for="relayUrl">Relay 目录地址</label>
      <input id="relayUrl">
      <label for="relayPin">证书校验（公网域名填 ca 或 64 位 SHA-256 指纹）</label>
      <input id="relayPin">
      <button id="applyBtn">应用设置并重新生成二维码</button>
    </details>
  </div>
  <div id="doneBox" class="hidden">
    <div id="doneMsg" class="status ok">宿主机已成功绑定公网 Relay！</div>
    <p class="status">本机临时绑定端口将在数秒后自动关闭，宿主公网反向通道正在自动上线，你可以关闭此网页。</p>
  </div>
  <div id="errBox" class="status err"></div>
</div>
<script>
(() => {
  const STATE = {{stateJson}};
  const $ = id => document.getElementById(id);
  $('hostName').value = {{nameJson}};
  $('relayUrl').value = {{relayJson}};
  $('relayPin').value = {{pinJson}};
  let timer = null;
  function stopPoll() { if (timer) { clearInterval(timer); timer = null; } }
  async function postApi(path, body) {
    const res = await fetch(path + '?s=' + encodeURIComponent(STATE), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('请求失败 ' + res.status));
    return data;
  }
  async function startBind() {
    stopPoll();
    $('errBox').textContent = '';
    $('regenBtn').disabled = true;
    $('statusBox').textContent = '正在向公网 Relay 申请审批二维码…';
    try {
      const created = await postApi('/api/create', {
        hostName: $('hostName').value.trim(),
        relayUrl: $('relayUrl').value.trim(),
        relayPin: $('relayPin').value.trim()
      });
      if (created.fallbackResolved && created.relayUrl && created.relayPin) {
        $('relayUrl').value = created.relayUrl;
        $('relayPin').value = created.relayPin;
      }
      $('qrBox').innerHTML = created.approveQrSvg || '';
      $('codeBox').textContent = created.code;
      const fallbackNote = created.fallbackResolved ? '（已自动解析域名至公网 IP 回退连接）' : '';
      $('statusBox').textContent = '等待已绑定手机扫码并输入确认码（约 ' + created.ttlSeconds + ' 秒有效）' + fallbackNote + '…';
      timer = setInterval(async () => {
        try {
          const st = await postApi('/api/poll', {});
          if (st.status === 'pending') {
            $('statusBox').textContent = '等待手机扫码批准…剩余 ' + st.remainingSeconds + ' 秒';
          } else if (st.status === 'bound') {
            stopPoll();
            $('pendingBox').classList.add('hidden');
            $('doneBox').classList.remove('hidden');
            $('doneMsg').textContent = '绑定成功！账号：' + (st.account || '') + ' · 宿主：' + (st.hostName || '');
          } else {
            stopPoll();
            $('statusBox').textContent = '二维码已过期，请点击「重新生成二维码」。';
          }
        } catch (err) {
          stopPoll();
          $('errBox').textContent = err.message;
        }
      }, 2000);
    } catch (err) {
      $('errBox').textContent = '申请失败：' + err.message;
      $('statusBox').textContent = '请检查 Relay 地址后点击重新生成。';
    } finally {
      $('regenBtn').disabled = false;
    }
  }
  $('regenBtn').addEventListener('click', startBind);
  $('applyBtn').addEventListener('click', startBind);
  startBind();
})();
</script>
</body>
</html>
""";
    }
}
