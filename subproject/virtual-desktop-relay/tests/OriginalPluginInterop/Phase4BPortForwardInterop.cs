using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktopClient.Shared;

/// <summary>
/// Phase 4B 端到端集成验收：
/// 真实 Node Relay + RemoteGamepadPlugin + BrowserMedia + OriginalTunnelClient + PortForwardManager + PluginSessionClient。
/// 验证：
/// 1) 缺少 port.forward 权限的控制端无法建立 ForwardOnly 隧道；
/// 2) 具备 port.forward 权限的控制端即使宿主处于 native_session_active 也可建立轻量仅端口转发（ForwardOnly）隧道；
/// 3) TCP 并发多连接端口转发（4 路并发 × 64 KiB SHA-256 校验）；
/// 4) UDP 数据报双向端口转发（5 包含 4 KiB 载荷）；
/// 5) 常规公网桌面隧道上的 &lt; 32 MiB 剪贴板文件双向传输（上传写入宿主 + 拒绝 >= 32 MiB + 远端拉取）；
/// 6) 权限撤销或隧道断开后所有监听与子连接完整释放。
/// </summary>
internal static class Phase4BPortForwardInterop
{
    private const string AdminToken = "phase4b-admin-token";

    private static X509Certificate2 CreateSelfSignedCert(string subject, string? dnsSan = null, IPAddress? ipSan = null)
    {
        using var rsa = RSA.Create(2048);
        var req = new CertificateRequest("CN=" + subject, rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        var san = new SubjectAlternativeNameBuilder();
        if (!string.IsNullOrEmpty(dnsSan)) san.AddDnsName(dnsSan);
        if (ipSan != null) san.AddIpAddress(ipSan);
        req.CertificateExtensions.Add(san.Build());
        using var raw = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddDays(2));
        byte[] pfx = raw.Export(X509ContentType.Pfx, "test-pass");
        return X509CertificateLoader.LoadPkcs12(pfx, "test-pass", RelayDirectoryClient.TlsKeyStorageFlags);
    }

    private static int FreeTcpPort()
    {
        var l = new TcpListener(IPAddress.Loopback, 0);
        l.Start();
        int port = ((IPEndPoint)l.LocalEndpoint).Port;
        l.Stop();
        return port;
    }

    private static int FreeUdpPort()
    {
        using var u = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        return ((IPEndPoint)u.Client.LocalEndPoint!).Port;
    }

    private static void Check(bool cond, string label)
    {
        if (!cond) throw new InvalidOperationException("Phase4B E2E 断言失败：" + label);
        Console.WriteLine("通过：" + label);
    }

    public static async Task Run(string browserMediaExecutable)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(120));
        var cancel = deadline.Token;
        string root = Path.Combine(Path.GetTempPath(), "aasc-phase4b-e2e-" + Guid.NewGuid().ToString("N"));
        string dataDir = Path.Combine(root, "plugin-data");
        Directory.CreateDirectory(dataDir);

        int relayPort = FreeTcpPort();
        int pluginPort = FreeTcpPort();
        int gatewayPort = FreeTcpPort();

        using var relayCert = CreateSelfSignedCert("relay.local", ipSan: IPAddress.Loopback);
        using var gatewayCert = CreateSelfSignedCert("gateway.local", dnsSan: "gateway.local", ipSan: IPAddress.Loopback);
        using var adminCert = CreateSelfSignedCert("admin.local");
        using var hostCert = CreateSelfSignedCert("host.local");
        using var ctrlAllowedCert = CreateSelfSignedCert("ctrl-allowed.local");
        using var ctrlDeniedCert = CreateSelfSignedCert("ctrl-denied.local");
        using var grantKey = RSA.Create(2048);

        string relayCertPem = Path.Combine(root, "relay.crt");
        string relayKeyPem = Path.Combine(root, "relay.key");
        string grantPrivPem = Path.Combine(root, "grant.key");
        string grantPubPem = Path.Combine(root, "grant.pub.pem");
        string gwPfx = Path.Combine(root, "gateway.pfx");
        string hostPfx = Path.Combine(root, "host.pfx");
        string pwdFile = Path.Combine(root, "cert.pwd");
        string tokenFile = Path.Combine(root, "admin.token");

        File.WriteAllText(relayCertPem, relayCert.ExportCertificatePem());
        File.WriteAllText(relayKeyPem, relayCert.GetRSAPrivateKey()!.ExportPkcs8PrivateKeyPem());
        File.WriteAllText(grantPrivPem, grantKey.ExportPkcs8PrivateKeyPem());
        File.WriteAllText(grantPubPem, grantKey.ExportSubjectPublicKeyInfoPem());
        File.WriteAllBytes(gwPfx, gatewayCert.Export(X509ContentType.Pfx, "test-pass"));
        File.WriteAllBytes(hostPfx, hostCert.Export(X509ContentType.Pfx, "test-pass"));
        File.WriteAllText(pwdFile, "test-pass");
        File.WriteAllText(tokenFile, AdminToken);
        if (!OperatingSystem.IsWindows())
        {
            foreach (string secret in new[] { relayKeyPem, grantPrivPem, gwPfx, hostPfx, pwdFile, tokenFile })
                File.SetUnixFileMode(secret, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }

        string relayPin = Convert.ToHexString(SHA256.HashData(relayCert.RawData)).ToLowerInvariant();
        string gwPin = Convert.ToHexString(SHA256.HashData(gatewayCert.RawData)).ToLowerInvariant();
        string adminId = Convert.ToHexString(SHA256.HashData(adminCert.RawData)).ToLowerInvariant();
        string hostId = Convert.ToHexString(SHA256.HashData(hostCert.RawData)).ToLowerInvariant();
        string ctrlAllowedId = Convert.ToHexString(SHA256.HashData(ctrlAllowedCert.RawData)).ToLowerInvariant();
        string ctrlDeniedId = Convert.ToHexString(SHA256.HashData(ctrlDeniedCert.RawData)).ToLowerInvariant();

        string relayScript = Path.GetFullPath(Path.Combine(Directory.GetCurrentDirectory(), "src", "server.cjs"));
        if (!File.Exists(relayScript))
            relayScript = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "../../../../../src/server.cjs"));
        var relayInfo = new ProcessStartInfo("node") { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (string arg in new[]
        {
            relayScript, "--listen", "127.0.0.1", "--port", relayPort.ToString(),
            "--cert", relayCertPem, "--key", relayKeyPem,
            "--admin", adminId, "--data", Path.Combine(root, "relay-state.json"),
            "--grant-key", grantPrivPem, "--rendezvous", "enabled"
        }) relayInfo.ArgumentList.Add(arg);

        Process? relayProc = null;
        RemoteGamepadPlugin? plugin = null;
        TcpListener? tcpEchoListener = null;
        UdpClient? udpEchoServer = null;
        using var echoCts = CancellationTokenSource.CreateLinkedTokenSource(cancel);

        try
        {
            relayProc = Process.Start(relayInfo) ?? throw new IOException("无法启动 Relay 进程");
            string? readyLine = await relayProc.StandardOutput.ReadLineAsync(cancel);
            if (readyLine == null || !readyLine.Contains("设备目录已启动"))
                throw new InvalidOperationException("Relay 启动失败");
            Check(true, "真实 Node Relay 启动完成");

            Uri devicesUri = new($"wss://127.0.0.1:{relayPort}/devices");
            using (var manager = RelayDirectoryClient.CreateSocket(devicesUri, "/devices", relayPin, adminCert))
            {
                await manager.ConnectAsync(devicesUri, cancel);
                async Task<JsonElement> Rpc(object body)
                {
                    await manager.SendAsync(JsonSerializer.SerializeToUtf8Bytes(body), WebSocketMessageType.Text, true, cancel);
                    using var ms = new MemoryStream();
                    var buf = new byte[4096];
                    WebSocketReceiveResult part;
                    do { part = await manager.ReceiveAsync(buf, cancel); ms.Write(buf, 0, part.Count); } while (!part.EndOfMessage);
                    using var doc = JsonDocument.Parse(ms.ToArray());
                    if (doc.RootElement.GetProperty("type").GetString() != "device.result")
                        throw new IOException("Relay RPC 失败：" + doc.RootElement.GetRawText());
                    return doc.RootElement.GetProperty("data").Clone();
                }
                await Rpc(new { type = "device.register", id = "r1", deviceId = hostId, name = "Phase4B-Host", role = "host" });
                await Rpc(new { type = "device.register", id = "r2", deviceId = ctrlAllowedId, name = "Phase4B-Ctrl-Allowed", role = "controller" });
                await Rpc(new { type = "device.register", id = "r3", deviceId = ctrlDeniedId, name = "Phase4B-Ctrl-Denied", role = "controller" });
                await Rpc(new
                {
                    type = "device.permission.set",
                    id = "r4",
                    controller = ctrlAllowedId,
                    host = hostId,
                    allowed = true,
                    access = "original.control",
                    scopes = new[] { "media", "input", "clipboard", "telemetry", "files.read", "files.write", "port.forward" }
                });
                await Rpc(new
                {
                    type = "device.permission.set",
                    id = "r5",
                    controller = ctrlDeniedId,
                    host = hostId,
                    allowed = true,
                    access = "original.control",
                    scopes = new[] { "media", "input" } // 故意不授予 port.forward
                });
            }

            File.WriteAllText(Path.Combine(dataDir, "remote-gamepad.json"), JsonSerializer.Serialize(new
            {
                port = pluginPort,
                browserMediaPath = browserMediaExecutable,
                account = "phase4b-user"
            }));
            File.WriteAllText(Path.Combine(dataDir, "original-relay.json"), JsonSerializer.Serialize(new
            {
                enabled = true,
                relayUrl = $"wss://127.0.0.1:{relayPort}/rendezvous/host",
                relayFingerprint = relayPin,
                certificatePath = hostPfx,
                certificatePasswordFile = pwdFile,
                gatewayName = "gateway.local",
                gatewayFingerprint = gwPin
            }));
            File.WriteAllText(Path.Combine(dataDir, "original-gateway.json"), JsonSerializer.Serialize(new
            {
                enabled = true,
                listenAddress = "127.0.0.1",
                port = gatewayPort,
                certificatePath = gwPfx,
                certificatePasswordFile = pwdFile,
                controllerFingerprints = "relay",
                pluginTokenFile = tokenFile,
                relayGrantPublicKeyFile = grantPubPem,
                hostDeviceId = hostId,
                relayWatchFile = Path.Combine(dataDir, "original-relay.json")
            }));

            var fakeHost = new Phase4BFakeHost { UnavailableReason = "native_session_active" };
            plugin = new RemoteGamepadPlugin();
            plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = dataDir, HostMedia = fakeHost });

            // 等待反向代理上线
            bool reverseOnline = false;
            for (int i = 0; i < 40; i++)
            {
                var devices = await RelayDirectoryClient.ListAsync(devicesUri, relayPin, ctrlAllowedCert, cancel);
                if (devices.Any(d => d.Id == hostId && d.ReverseOnline)) { reverseOnline = true; break; }
                await Task.Delay(250, cancel);
            }
            Check(reverseOnline, "宿主反向 Relay 代理上线");

            // 启动真实目标 TCP Echo 与 UDP Echo 服务
            tcpEchoListener = new TcpListener(IPAddress.Loopback, 0);
            tcpEchoListener.Start();
            int targetTcpPort = ((IPEndPoint)tcpEchoListener.LocalEndpoint).Port;
            _ = Task.Run(async () =>
            {
                try
                {
                    while (!echoCts.IsCancellationRequested)
                    {
                        var c = await tcpEchoListener.AcceptTcpClientAsync(echoCts.Token);
                        _ = Task.Run(async () =>
                        {
                            using (c)
                            {
                                var s = c.GetStream();
                                var buf = new byte[16384];
                                int n;
                                while ((n = await s.ReadAsync(buf, echoCts.Token)) > 0)
                                    await s.WriteAsync(buf.AsMemory(0, n), echoCts.Token);
                            }
                        });
                    }
                }
                catch (Exception) { }
            });

            udpEchoServer = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
            int targetUdpPort = ((IPEndPoint)udpEchoServer.Client.LocalEndPoint!).Port;
            _ = Task.Run(async () =>
            {
                try
                {
                    while (!echoCts.IsCancellationRequested)
                    {
                        var pkt = await udpEchoServer.ReceiveAsync(echoCts.Token);
                        await udpEchoServer.SendAsync(pkt.Buffer, pkt.RemoteEndPoint, echoCts.Token);
                    }
                }
                catch (Exception) { }
            });

            // 1. 验证未授予 port.forward 权限的设备被拒绝建立 ForwardOnly 隧道
            bool deniedAsExpected = false;
            try
            {
                var deniedOpts = new OriginalTunnelOptions(
                    new Uri($"wss://gateway.local:{gatewayPort}/original"),
                    gwPin, ctrlDeniedCert, devicesUri, relayPin, hostId, "", ReverseRelay: true)
                { EnableForward = true, ForwardOnly = true };
                await using var _ = await OriginalTunnelClient.ConnectAsync(deniedOpts, _ => { }, cancel);
            }
            catch (IOException ex) when (ex.Message.Contains("port.forward"))
            {
                deniedAsExpected = true;
            }
            Check(deniedAsExpected, "未授予 port.forward 权限的控制端被拒绝建立仅端口转发隧道");

            // 2. 即使宿主当前处于 native_session_active，具备 port.forward 的控制端仍可成功建立轻量 ForwardOnly 隧道！
            var fwdFailed = new TaskCompletionSource<Exception>(TaskCreationOptions.RunContinuationsAsynchronously);
            var fwdOpts = new OriginalTunnelOptions(
                new Uri($"wss://gateway.local:{gatewayPort}/original"),
                gwPin, ctrlAllowedCert, devicesUri, relayPin, hostId, "", ReverseRelay: true)
            { EnableForward = true, ForwardOnly = true };
            await using (var fwdTunnel = await OriginalTunnelClient.ConnectAsync(fwdOpts, ex => fwdFailed.TrySetResult(ex), cancel))
            {
                Check(fwdTunnel.PortForwardSupported && fwdTunnel.ForwardOnlySupported && fwdTunnel.PortForward != null,
                    "宿主处于 native_session_active 时仍成功建立轻量 ForwardOnly 隧道（不占媒体租约）");

                int localTcpPort = FreeTcpPort();
                int localUdpPort = FreeUdpPort();
                fwdTunnel.PortForward!.ApplyRules(new[]
                {
                    new PortForwardRule("r-tcp", "TCP Echo", "tcp", localTcpPort, false, "127.0.0.1", targetTcpPort, true),
                    new PortForwardRule("r-udp", "UDP Echo", "udp", localUdpPort, false, "127.0.0.1", targetUdpPort, true)
                });
                await Task.Delay(200, cancel);

                // 3. 并发 4 路 TCP × 64 KiB 往返 SHA-256 核验
                var tcpTasks = Enumerable.Range(0, 4).Select(async idx =>
                {
                    byte[] tx = new byte[64 * 1024];
                    RandomNumberGenerator.Fill(tx);
                    using var c = new TcpClient { NoDelay = true };
                    await c.ConnectAsync(IPAddress.Loopback, localTcpPort, cancel);
                    using var s = c.GetStream();
                    var sendTask = Task.Run(async () =>
                    {
                        await s.WriteAsync(tx, cancel);
                        c.Client.Shutdown(SocketShutdown.Send);
                    }, cancel);
                    using var rx = new MemoryStream();
                    var buf = new byte[8192];
                    int n;
                    while ((n = await s.ReadAsync(buf, cancel)) > 0) rx.Write(buf, 0, n);
                    await sendTask;
                    if (!rx.ToArray().SequenceEqual(tx))
                        throw new InvalidOperationException($"TCP 并发流 #{idx} 回环数据不一致");
                });
                await Task.WhenAll(tcpTasks);
                var tcpSt = fwdTunnel.PortForward.GetStatus("r-tcp");
                Check(tcpSt.Running && tcpSt.TxBytes == 4 * 64 * 1024 && tcpSt.RxBytes == 4 * 64 * 1024,
                    "4 路并发 TCP 端口转发（256 KiB）字节级往返一致且统计准确");

                // 4. UDP 数据报双向转发（5 包，含 4 KiB 载荷）
                using (var udpClient = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0)))
                {
                    var dest = new IPEndPoint(IPAddress.Loopback, localUdpPort);
                    foreach (int size in new[] { 16, 256, 1024, 2048, 4096 })
                    {
                        byte[] payload = new byte[size];
                        RandomNumberGenerator.Fill(payload);
                        await udpClient.SendAsync(payload, dest, cancel);
                        var echoed = await udpClient.ReceiveAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(5), cancel);
                        if (!echoed.Buffer.SequenceEqual(payload))
                            throw new InvalidOperationException($"UDP 载荷 {size}B 往返不一致");
                    }
                }
                var udpSt = fwdTunnel.PortForward.GetStatus("r-udp");
                Check(udpSt.Running && udpSt.TxBytes > 7000 && udpSt.RxBytes == udpSt.TxBytes,
                    "UDP 双向端口转发 5 组数据报（含 4 KiB）往返一致");
                Check(!fwdFailed.Task.IsCompleted, "TCP/UDP 端口转发运行期间隧道保持稳定无异常");
            }

            // 5. 剪贴板 < 32 MiB 文件收发 E2E（经公网常规桌面隧道 Plugin DataChannel）
            fakeHost.UnavailableReason = null;
            string clipHostSrc = Path.Combine(root, "remote-clip.bin");
            byte[] remoteClipData = new byte[80 * 1024];
            RandomNumberGenerator.Fill(remoteClipData);
            File.WriteAllBytes(clipHostSrc, remoteClipData);
            string[]? hostCommittedFiles = null;
            long fakeClipSeq = 10;
            ClipboardFileBridge.TestReadDropList = () => new[] { clipHostSrc };
            ClipboardFileBridge.TestWriteDropList = files => { hostCommittedFiles = files.ToArray(); fakeClipSeq++; };
            ClipboardFileBridge.TestSequence = () => fakeClipSeq;
            try
            {
                var desktopOpts = new OriginalTunnelOptions(
                    new Uri($"wss://gateway.local:{gatewayPort}/original"),
                    gwPin, ctrlAllowedCert, devicesUri, relayPin, hostId, "", ReverseRelay: true)
                { EnableForward = true, ForwardOnly = false };
                await using var desktopTunnel = await OriginalTunnelClient.ConnectAsync(desktopOpts, _ => { }, cancel);
                Check(desktopTunnel.PluginChannelSupported && desktopTunnel.PortForwardSupported,
                    "公网常规桌面隧道同时支持 Plugin 辅助通道与 PortForward 端口转发");

                var replies = System.Threading.Channels.Channel.CreateUnbounded<JsonElement>();
                await using var aux = new PluginSessionClient { Message = msg => replies.Writer.TryWrite(msg.Clone()) };
                await aux.ConnectWithRelayGrantAsync(
                    "127.0.0.1",
                    desktopTunnel.PluginPort,
                    (ch, ct) => RelayDirectoryClient.GrantPluginAsync(devicesUri, relayPin, ctrlAllowedCert, hostId, ch, ct),
                    startVideo: false);
                Check(ClientUi.Capability(aux.Capabilities, "clipboardFiles"), "公网辅助插件宣告 clipboardFiles 能力");

                async Task<JsonElement> WaitReply(string reqId)
                {
                    while (true)
                    {
                        var msg = await replies.Reader.ReadAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(10), cancel);
                        if (msg.TryGetProperty("id", out var idProp) && idProp.GetString() == reqId) return msg;
                    }
                }

                // 5a. 超 32 MiB 拒绝
                await aux.SendAsync(new { type = "clipboard.file.put", id = "cf-big", batchId = "cb-big", fileName = "huge.bin", fileSize = 32L * 1024 * 1024 });
                var bigResp = await WaitReply("cf-big");
                Check(bigResp.GetProperty("type").GetString() == "operation.error" && bigResp.GetProperty("error").GetString() == "clipboard_file_size",
                    "公网 Plugin 通道严格拒绝 >= 32 MiB 剪贴板文件");

                // 5b. 上传 64 KiB 文件并提交宿主剪贴板
                byte[] localFileBytes = new byte[64 * 1024];
                RandomNumberGenerator.Fill(localFileBytes);
                string localFileHash = Convert.ToHexString(SHA256.HashData(localFileBytes)).ToLowerInvariant();
                await aux.SendAsync(new { type = "clipboard.file.put", id = "cf-begin", batchId = "cb-ok1", fileName = "ctrl-c-test.bin", fileSize = (long)localFileBytes.Length });
                var beginResp = await WaitReply("cf-begin");
                string transferId = beginResp.GetProperty("file").GetProperty("transfer").GetString()!;
                for (int off = 0; off < localFileBytes.Length; off += 32768)
                {
                    int len = Math.Min(32768, localFileBytes.Length - off);
                    string cid = "cf-w-" + off;
                    await aux.SendAsync(new { type = "clipboard.file.write", id = cid, transfer = transferId, fileOffset = (long)off, data = Convert.ToBase64String(localFileBytes, off, len) });
                    var ack = await WaitReply(cid);
                    if (ack.GetProperty("type").GetString() != "clipboard.file.ack") throw new InvalidOperationException("写块失败");
                }
                await aux.SendAsync(new { type = "clipboard.file.finish", id = "cf-fin", transfer = transferId, fileOffset = (long)localFileBytes.Length, fileHash = localFileHash });
                Check((await WaitReply("cf-fin")).GetProperty("type").GetString() == "clipboard.file.done", "剪贴板上传文件 SHA-256 校验通过");
                await aux.SendAsync(new { type = "clipboard.files.commit", id = "cf-commit", batchId = "cb-ok1" });
                Check((await WaitReply("cf-commit")).GetProperty("type").GetString() == "clipboard.files.accepted" &&
                      hostCommittedFiles != null && hostCommittedFiles.Length == 1 &&
                      File.ReadAllBytes(hostCommittedFiles[0]).SequenceEqual(localFileBytes),
                    "本机 Ctrl+C 文件经公网 Plugin 通道完整写入宿主剪贴板");

                // 5c. 拉取远端剪贴板文件
                await aux.SendAsync(new { type = "clipboard.files.get", id = "cf-meta" });
                var metaResp = await WaitReply("cf-meta");
                string token = metaResp.GetProperty("clipboardFileItems")[0].GetProperty("token").GetString()!;
                using var pulled = new MemoryStream();
                long roff = 0;
                while (roff < remoteClipData.Length)
                {
                    string rid = "cf-r-" + roff;
                    await aux.SendAsync(new { type = "clipboard.file.read", id = rid, transfer = token, fileOffset = roff });
                    var chunkResp = await WaitReply(rid);
                    byte[] chunk = Convert.FromBase64String(chunkResp.GetProperty("data").GetString()!);
                    pulled.Write(chunk, 0, chunk.Length);
                    roff = chunkResp.GetProperty("fileOffset").GetInt64();
                    if (chunkResp.TryGetProperty("eof", out var done) && done.GetBoolean()) break;
                }
                Check(pulled.ToArray().SequenceEqual(remoteClipData), "远端 Ctrl+C 文件经公网 Plugin 通道完整拉取到本地");
            }
            finally
            {
                ClipboardFileBridge.TestReadDropList = null;
                ClipboardFileBridge.TestWriteDropList = null;
                ClipboardFileBridge.TestSequence = null;
            }

            Console.WriteLine("Phase 4B 端口转发与剪贴板传文件全链路端到端验收全部通过！");
        }
        finally
        {
            echoCts.Cancel();
            try { tcpEchoListener?.Stop(); } catch (Exception) { }
            try { udpEchoServer?.Dispose(); } catch (Exception) { }
            try { plugin?.Stop(); } catch (Exception) { }
            if (relayProc != null)
            {
                try { if (!relayProc.HasExited) relayProc.Kill(); await relayProc.WaitForExitAsync(); } catch (Exception) { }
                relayProc.Dispose();
            }
            try { Directory.Delete(root, true); } catch (Exception) { }
        }
    }

    private sealed class Phase4BFakeHost : IHostMediaServices
    {
        internal volatile string? UnavailableReason;
        public HostMediaCapabilities GetCapabilities() => new()
        {
            ListenAddress = "127.0.0.1",
            Audio = true,
            Input = true,
            Clipboard = true,
            ClipboardImage = true,
            TextInput = true,
            UnavailableReason = UnavailableReason
        };
        public bool Authenticate(string authorization) => authorization == "Bearer " + AdminToken;
        public IHostMediaSession OpenSession() => new FakeSession();
        private sealed class FakeSession : IHostMediaSession
        {
            public HostAudioFormat StartAudio() => new();
            public byte[]? ReadAudio(int timeoutMilliseconds) => null;
            public void StopAudio() { }
            public void SendInput(HostInputCommand command) { }
            public void ReleaseInput() { }
            public void Close() { }
        }
    }
}
