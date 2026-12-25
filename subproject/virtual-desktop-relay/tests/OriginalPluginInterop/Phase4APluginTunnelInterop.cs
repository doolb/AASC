using System.Diagnostics;
using System.Net;
using System.Net.Http;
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
/// Phase 4A 端到端集成验收：
/// 真实 Node Relay + RemoteGamepadPlugin（专用隧道插件回环端口 + 动态 controllerFingerprints="relay"）
/// + BrowserMedia（OriginalTlsGateway / OriginalReverseAgent / OriginalTunnelPeer）
/// + OriginalTunnelClient + PluginSessionClient + FileTransferClient。
/// 验证回环免认证不可绕过、中文输入、文字与图片剪贴板、绝对指针模式、文件收发及通道故障隔离。
/// </summary>
internal static class Phase4APluginTunnelInterop
{
    private const string AdminToken = "phase4a-admin-token";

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

    private static void Check(bool cond, string label)
    {
        if (!cond) throw new InvalidOperationException("Phase4A E2E 断言失败：" + label);
        Console.WriteLine("通过：" + label);
    }

    public static async Task Run(string browserMediaExecutable)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(90));
        var cancel = deadline.Token;
        string root = Path.Combine(Path.GetTempPath(), "aasc-phase4a-e2e-" + Guid.NewGuid().ToString("N"));
        string dataDir = Path.Combine(root, "plugin-data");
        Directory.CreateDirectory(dataDir);

        int relayPort = FreeTcpPort();
        int pluginPort = FreeTcpPort();
        int gatewayPort = FreeTcpPort();

        // 1. 生成临时 TLS 与签名 RSA 密钥（全部位于临时目录，退出即删）
        using var relayCert = CreateSelfSignedCert("relay.local", ipSan: IPAddress.Loopback);
        using var gatewayCert = CreateSelfSignedCert("gateway.local", dnsSan: "gateway.local", ipSan: IPAddress.Loopback);
        using var adminCert = CreateSelfSignedCert("admin.local");
        using var hostCert = CreateSelfSignedCert("host.local");
        using var controllerCert = CreateSelfSignedCert("controller.local");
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
        string controllerId = Convert.ToHexString(SHA256.HashData(controllerCert.RawData)).ToLowerInvariant();

        // 2. 启动真实 Node Relay（带 grant-key 与 rendezvous）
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
        try
        {
            relayProc = Process.Start(relayInfo) ?? throw new IOException("无法启动 Relay 进程");
            string? readyLine = await relayProc.StandardOutput.ReadLineAsync(cancel);
            if (readyLine == null || !readyLine.Contains("设备目录已启动"))
            {
                string errText = await relayProc.StandardError.ReadToEndAsync(cancel);
                throw new InvalidOperationException($"Relay 启动失败: stdout={readyLine ?? "<eof>"} stderr={errText}");
            }
            Check(true, "真实 Node Relay 启动完成");

            // 3. 用管理员证书登记 host/controller 并授予 Phase 4A 默认权限（含 files.read / files.write）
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
                    do
                    {
                        part = await manager.ReceiveAsync(buf, cancel);
                        ms.Write(buf, 0, part.Count);
                    } while (!part.EndOfMessage);
                    using var doc = JsonDocument.Parse(ms.ToArray());
                    if (doc.RootElement.GetProperty("type").GetString() != "device.result")
                        throw new IOException("Relay RPC 失败：" + doc.RootElement.GetRawText());
                    return doc.RootElement.GetProperty("data").Clone();
                }
                await Rpc(new { type = "device.register", id = "r1", deviceId = hostId, name = "Phase4A-Host", role = "host" });
                await Rpc(new { type = "device.register", id = "r2", deviceId = controllerId, name = "Phase4A-Ctrl", role = "controller" });
                await Rpc(new
                {
                    type = "device.permission.set",
                    id = "r3",
                    controller = controllerId,
                    host = hostId,
                    allowed = true,
                    access = "original.control",
                    scopes = new[] { "media", "input", "clipboard", "telemetry", "files.read", "files.write" }
                });
            }

            // 4. 写入插件配置（注意：不写 relay-plugin-grant.json，验证动态 controllerFingerprints="relay" 模式！）
            File.WriteAllText(Path.Combine(dataDir, "remote-gamepad.json"), JsonSerializer.Serialize(new
            {
                port = pluginPort,
                browserMediaPath = browserMediaExecutable,
                account = "phase4a-user"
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

            var fakeHost = new Phase4AFakeHost();
            plugin = new RemoteGamepadPlugin();
            plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = dataDir, HostMedia = fakeHost });
            Check(plugin.TunnelPluginPort is >= 1024 and <= 65535 && plugin.TunnelPluginPort != pluginPort,
                "宿主机已启动独立回环专用隧道插件端口");

            // 5. 安全边界验证：直接向专用隧道端口发 GET / 必须 404，直接免认证 WebSocket 必须被拒绝
            using (var http = new HttpClient())
            {
                var getResp = await http.GetAsync($"http://127.0.0.1:{plugin.TunnelPluginPort}/", cancel);
                Check(getResp.StatusCode == HttpStatusCode.NotFound, "专用隧道插件端口拒绝 GET / 网页访问（404）");
            }
            using (var bypassWs = new ClientWebSocket())
            {
                bypassWs.Options.Proxy = null;
                await bypassWs.ConnectAsync(new Uri($"ws://127.0.0.1:{plugin.TunnelPluginPort}/session"), cancel);
                await bypassWs.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new { type = "session.authenticate", protocol = 2, token = "" }), WebSocketMessageType.Text, true, cancel);
                var buf = new byte[1024];
                var r = await bypassWs.ReceiveAsync(buf, cancel);
                string reply = Encoding.UTF8.GetString(buf, 0, r.Count);
                Check(reply.Contains("\"unauthorized\""), "专用隧道插件端口严禁本机回环免认证绕过");
            }
            using (var bearerBypassWs = new ClientWebSocket())
            {
                bearerBypassWs.Options.Proxy = null;
                await bearerBypassWs.ConnectAsync(new Uri($"ws://127.0.0.1:{plugin.TunnelPluginPort}/session"), cancel);
                await bearerBypassWs.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new { type = "session.authenticate", protocol = 2, token = AdminToken }), WebSocketMessageType.Text, true, cancel);
                var buf = new byte[1024];
                var r = await bearerBypassWs.ReceiveAsync(buf, cancel);
                string reply = Encoding.UTF8.GetString(buf, 0, r.Count);
                Check(reply.Contains("\"unauthorized\""), "专用隧道插件端口同样拒绝管理令牌直接接入");
            }

            // 6. 等待反向 Relay 代理上线
            bool reverseOnline = false;
            for (int i = 0; i < 40; i++)
            {
                var devices = await RelayDirectoryClient.ListAsync(devicesUri, relayPin, controllerCert, cancel);
                if (devices.Any(d => d.Id == hostId && d.ReverseOnline))
                {
                    reverseOnline = true;
                    break;
                }
                await Task.Delay(250, cancel);
            }
            Check(reverseOnline, "宿主反向 Relay 代理上线并进入目录列表");

            // 7. 建立真实公网反向 OriginalTunnelClient（含第 6 路 Plugin DataChannel）
            var tunnelFailed = new TaskCompletionSource<Exception>(TaskCreationOptions.RunContinuationsAsynchronously);
            var tunnelOpts = new OriginalTunnelOptions(
                new Uri($"wss://gateway.local:{gatewayPort}/original"),
                gwPin,
                controllerCert,
                devicesUri,
                relayPin,
                hostId,
                "",
                ReverseRelay: true);
            await using var tunnel = await OriginalTunnelClient.ConnectAsync(tunnelOpts, ex => tunnelFailed.TrySetResult(ex), cancel);
            Check(tunnel.PluginChannelSupported && tunnel.PluginPort is >= 1024 and <= 65535,
                "OriginalTunnelClient 协商开启受控 Plugin DataChannel 并绑定本地代理端口");
            Check(tunnel.ResolvedAccount == "phase4a-user", "网关认证后正确下发原厂账号");
            // 模拟原生 Virtual Desktop 客户端已接通后的宿主状态：此时辅助插件必须仍可正常提供中文、剪贴板、指针模式与文件能力。
            fakeHost.UnavailableReason = "native_session_active";

            // 8. 通过真实 WebRTC Plugin DataChannel 建立 PluginSessionClient（Relay 短期签发鉴权）
            var clipTextReply = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            var clipImageReply = new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
            var pointerModeReply = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            var aux = new PluginSessionClient
            {
                Message = msg =>
                {
                    string? type = msg.TryGetProperty("type", out var t) ? t.GetString() : null;
                    if (type == "clipboard.text" && msg.TryGetProperty("data", out var d))
                        clipTextReply.TrySetResult(d.GetString() ?? "");
                    if (type == "config.current" && msg.TryGetProperty("scope", out var sc) && sc.GetString() == "input.pointerMode" &&
                        msg.TryGetProperty("data", out var cfgStr))
                    {
                        using var doc = JsonDocument.Parse(cfgStr.GetString() ?? "{}");
                        if (doc.RootElement.TryGetProperty("absolutePointerMode", out var mode))
                            pointerModeReply.TrySetResult(mode.GetString() ?? "");
                    }
                },
                ClipboardImage = bytes => clipImageReply.TrySetResult(bytes.ToArray())
            };
            await aux.ConnectWithRelayGrantAsync(
                "127.0.0.1",
                tunnel.PluginPort,
                (challenge, ct) => RelayDirectoryClient.GrantPluginAsync(devicesUri, relayPin, controllerCert, hostId, challenge, ct),
                startVideo: false);

            Check(ClientUi.Capability(aux.Capabilities, "textInput") &&
                  ClientUi.Capability(aux.Capabilities, "clipboard") &&
                  ClientUi.Capability(aux.Capabilities, "clipboardImage") &&
                  ClientUi.Capability(aux.Capabilities, "fileRead") &&
                  ClientUi.Capability(aux.Capabilities, "fileWrite"),
                "经由 Plugin DataChannel 签发认证成功并解锁中文输入、图文剪贴板与文件读写能力");

            // 8a. 中文 IME 文本输入转发
            const string sampleChinese = "你好世界🎉公网中文测试";
            await aux.SendAsync(new { type = "input.send", kind = "TextInput", id = "txt-1", data = sampleChinese });
            string deliveredText = await fakeHost.TextReceived.Task.WaitAsync(TimeSpan.FromSeconds(5), cancel);
            Check(deliveredText == sampleChinese, "中文 Unicode 文本经 Plugin DataChannel 完整送达宿主");

            // 8b. 文本剪贴板双向同步
            const string sampleClip = "公网剪贴板双向测试✅";
            await aux.SendAsync(new { type = "clipboard.set", id = "clip-set-1", data = sampleClip });
            await aux.SendAsync(new { type = "clipboard.get", id = "clip-get-1" });
            string echoedClip = await clipTextReply.Task.WaitAsync(TimeSpan.FromSeconds(5), cancel);
            Check(echoedClip == sampleClip, "文本剪贴板经 Plugin DataChannel 读写一致");

            // 8c. 图片剪贴板二进制帧双向同步（含 1x1 小图与 ~1 MiB 大图经公网 Plugin DataChannel 多分片传输）
            byte[] pngBytes = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg==");
            await aux.SendBinaryAsync(4, pngBytes);
            await aux.SendAsync(new { type = "clipboard.image.get", id = "clip-img-1" });
            byte[] echoedPng = await clipImageReply.Task.WaitAsync(TimeSpan.FromSeconds(5), cancel);
            Check(echoedPng.SequenceEqual(pngBytes), "图片剪贴板二进制帧经 Plugin DataChannel 读写一致");

            // 构造 ~1 MiB 合法 PNG（有效 IHDR + 合法辅助块 + IEND）验证公网 Plugin DataChannel 大图双向二进制分片
            clipImageReply = new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
            byte[] largePng = BuildLargeValidPng(pngBytes, 1024 * 1024);
            await aux.SendBinaryAsync(4, largePng);
            await aux.SendAsync(new { type = "clipboard.image.get", id = "clip-img-large" });
            byte[] echoedLargePng = await clipImageReply.Task.WaitAsync(TimeSpan.FromSeconds(15), cancel);
            Check(echoedLargePng.SequenceEqual(largePng), "1 MiB 大图片剪贴板二进制帧经 Plugin DataChannel 双向读写一致");

            // 8d. 绝对指针模式切换（仅需 input 权限）
            await aux.SendAsync(new { type = "config.set", scope = "input.pointerMode", id = "ptr-1", absolutePointerMode = "touch" });
            string echoedPointer = await pointerModeReply.Task.WaitAsync(TimeSpan.FromSeconds(5), cancel);
            Check(echoedPointer == "touch" && fakeHost.TouchEnabled, "绝对指针模式切换经 Plugin DataChannel 生效");

            // 8e. 文件传输（list + 128 KiB 文件上传 + SHA-256 核验）
            Check(aux.Files is { Read: true, Write: true }, "PluginSessionClient 初始化具备读写权限的 FileTransferClient");
            var initialList = await aux.Files!.ListAsync();
            Check(initialList.Length == 0, "公网辅助插件 file.list 正常返回");
            byte[] payload = new byte[128 * 1024];
            RandomNumberGenerator.Fill(payload);
            string expectedHash = Convert.ToHexString(SHA256.HashData(payload)).ToLowerInvariant();
            var uploadJob = aux.Files.Upload(new TransferItem("公网测试文件.bin", payload.Length), () => new MemoryStream(payload, writable: false));
            await uploadJob.Completion.WaitAsync(TimeSpan.FromSeconds(15), cancel);
            Check(uploadJob.Phase == TransferPhase.Sent && uploadJob.Hash == expectedHash,
                "128 KiB 文件经 Plugin DataChannel 上传完成且 SHA-256 校验通过");

            // 9. 故障/关闭隔离检查：断开辅助插件会话，主隧道（Discovery 通道）保持完全存活
            await aux.DisposeAsync();
            await Task.Delay(500, cancel);
            Check(!tunnelFailed.Task.IsCompleted, "辅助插件断开后主音视频 WebRTC 隧道不受任何影响");

            Console.WriteLine("Phase 4A 全链路端到端验收全部通过！");
        }
        finally
        {
            try { plugin?.Stop(); } catch (Exception) { }
            if (relayProc != null)
            {
                try { if (!relayProc.HasExited) relayProc.Kill(); await relayProc.WaitForExitAsync(); } catch (Exception) { }
                relayProc.Dispose();
            }
            try { Directory.Delete(root, true); } catch (Exception) { }
        }
    }

    private static byte[] BuildLargeValidPng(byte[] basePng, int targetBytes)
    {
        int chunkTotal = targetBytes - basePng.Length;
        int dataLen = chunkTotal - 12;
        byte[] block = new byte[chunkTotal];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(block.AsSpan(0, 4), (uint)dataLen);
        block[4] = (byte)'t'; block[5] = (byte)'E'; block[6] = (byte)'X'; block[7] = (byte)'t';
        RandomNumberGenerator.Fill(block.AsSpan(8, dataLen));
        byte[] output = new byte[targetBytes];
        Buffer.BlockCopy(basePng, 0, output, 0, basePng.Length - 12);
        Buffer.BlockCopy(block, 0, output, basePng.Length - 12, block.Length);
        Buffer.BlockCopy(basePng, basePng.Length - 12, output, targetBytes - 12, 12);
        return output;
    }

    private sealed class Phase4AFakeHost : IHostMediaServices, IHostPointerModeSettings
    {
        internal readonly TaskCompletionSource<string> TextReceived = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal volatile bool TouchEnabled;
        internal volatile string? UnavailableReason;
        private readonly object clipGate = new();
        private string clipText = "";
        private byte[]? clipImage;
        private long clipSeq = 1;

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
        public IHostMediaSession OpenSession() => new FakeSession(this);
        public bool GetTouchInputEnabled() => TouchEnabled;
        public bool SetTouchInputEnabled(bool enabled) { TouchEnabled = enabled; return TouchEnabled; }

        private sealed class FakeSession(Phase4AFakeHost owner) : IHostMediaSession, IHostClipboardSession, IHostClipboardImageSession
        {
            public HostAudioFormat StartAudio() => new();
            public byte[]? ReadAudio(int timeoutMilliseconds) => null;
            public void StopAudio() { }
            public void SendInput(HostInputCommand command)
            {
                if (command.Kind == HostInputKind.TextInput && !string.IsNullOrEmpty(command.Text))
                    owner.TextReceived.TrySetResult(command.Text!);
            }
            public void ReleaseInput() { }
            public void Close() { }
            public HostClipboardSnapshot? GetClipboardText()
            {
                lock (owner.clipGate) return new HostClipboardSnapshot { Sequence = owner.clipSeq, Kind = HostClipboardKind.Text, Text = owner.clipText };
            }
            public void SetClipboardText(string text)
            {
                lock (owner.clipGate) { owner.clipText = text; owner.clipSeq++; }
            }
            public HostClipboardSnapshot? ReadClipboardChange(long lastSequence) => null;
            public HostClipboardSnapshot? GetClipboardImage()
            {
                lock (owner.clipGate) return owner.clipImage == null ? null : new HostClipboardSnapshot { Sequence = owner.clipSeq, Kind = HostClipboardKind.Image, ImagePng = owner.clipImage };
            }
            public void SetClipboardImage(byte[] pngBytes)
            {
                lock (owner.clipGate) { owner.clipImage = pngBytes.ToArray(); owner.clipSeq++; }
            }
            public HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence) => null;
        }
    }
}
