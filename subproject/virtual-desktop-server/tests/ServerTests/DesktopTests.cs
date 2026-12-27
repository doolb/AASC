using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    // 输入探针只允许连到本脚本新建、只监听临时 Unix 套接字的 Xvnc，绝不使用调用者的桌面。
    [DllImport("libX11.so.6")] private static extern nint XOpenDisplay(string name);
    [DllImport("libX11.so.6")] private static extern int XCloseDisplay(nint display);
    [DllImport("libX11.so.6")] private static extern nuint XDefaultRootWindow(nint display);
    [DllImport("libX11.so.6")] private static extern int XQueryPointer(nint display, nuint window, out nuint root,
        out nuint child, out int x, out int y, out int wx, out int wy, out uint mask);

    private static (int X, int Y, uint Mask) Pointer()
    {
        nint x11 = XOpenDisplay(X11Connection.Display);
        if (x11 == 0) throw new IOException("无法连接临时 X11");
        try
        {
            Check(XQueryPointer(x11, XDefaultRootWindow(x11), out _, out _, out int x, out int y,
                out _, out _, out uint mask) != 0, "读取临时 X11 指针");
            return (x, y, mask);
        }
        finally { XCloseDisplay(x11); }
    }

    private sealed class DesktopProbe
    {
        private readonly ConcurrentQueue<JsonElement> inbox = new();
        private readonly TaskCompletionSource<Exception> failed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal Task<Exception> Failure => failed.Task;
        internal readonly TaskCompletionSource<byte[]> Jpeg = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource<byte[]> Image = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Audio = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal int AudioPackets;
        internal readonly TaskCompletionSource<EncodedVideoSample> First = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly FragmentedMp4Reader Reader = new();
        internal readonly ConcurrentQueue<EncodedVideoSample> Realtime = new();
        internal readonly MemoryStream Recording = new();
        internal readonly PluginSessionClient Session = new();

        internal DesktopProbe(bool realtime = false)
        {
            if (realtime) Session.DesktopVideo = Realtime.Enqueue;
            Reader.SampleReady += frame => First.TrySetResult(frame);
            Session.Message = message => inbox.Enqueue(message);
            Session.Video = bytes =>
            {
                if (Reader.SampleCount < 10) Recording.Write(bytes.Span);
                Reader.Feed(bytes.Span);
            };
            Session.Audio = bytes =>
            {
                Interlocked.Increment(ref AudioPackets);
                if (bytes.Length == 3840 && bytes.Span.ContainsAnyExcept((byte)0)) Audio.TrySetResult();
            };
            Session.ClipboardImage = bytes => Image.TrySetResult(bytes.ToArray());
            Session.Snapshot = bytes => Jpeg.TrySetResult(bytes.ToArray());
            Session.Failed = error => failed.TrySetResult(error);
        }

        internal async Task<JsonElement> ExpectAsync(string type, string? id, CancellationToken cancel)
        {
            long start = Environment.TickCount64;
            while (Environment.TickCount64 - start < 14000)
            {
                foreach (JsonElement msg in inbox)
                {
                    if (id != null && (!msg.TryGetProperty("id", out JsonElement key) || key.GetString() != id)) continue;
                    string? actual = msg.GetProperty("type").GetString();
                    if (actual == type) return msg;
                    if (id != null && actual == "operation.error")
                        throw new InvalidOperationException(type + " 返回 " + msg.GetProperty("error").GetString());
                }
                if (Failure.IsCompleted) throw await Failure;
                await Task.Delay(20, cancel);
            }
            throw new TimeoutException($"等待 {type} {id} 超时");
        }
    }

    private static async Task DesktopTestsAsync(string root, CancellationToken cancel, string? binary, bool warmup)
    {
        string tmp = Environment.GetEnvironmentVariable("VD_TEST_ISOLATED_X11") ?? "";
        int.TryParse(Environment.GetEnvironmentVariable("VD_TEST_X_PID"), out int pid);
        Check(tmp.StartsWith("/tmp/vd-test-display.", StringComparison.Ordinal) && pid > 1 &&
            Environment.GetEnvironmentVariable("XAUTHORITY") == tmp + "/auth" &&
            File.ReadAllText($"/proc/{pid}/cmdline").Contains("\0" + X11Connection.Display + "\0-rfbport\0-1\0") &&
            File.ReadAllText($"/proc/{pid}/cmdline").Contains("\0" + tmp + "/rfb\0"), "必须由 npm run test:desktop 建立隔离显示器");
        bool audio = Environment.GetEnvironmentVariable("VD_TEST_AUDIO") == "true";
        Check(!audio || (Environment.GetEnvironmentVariable("PULSE_SERVER") == "unix:" + tmp + "/pulse/native" &&
            await DesktopAudio.EndpointAsync(cancel) == "vd-test.monitor"), "只能使用测试音频");
        Check(DesktopScreen.List() is [{ Width: 800, Height: 600 }], "XCB 读屏幕");
        if (binary != null)
        {
            Check(!audio && System.Net.IPAddress.IsLoopback(Lan), "成品桌面测试仅限回环与独立显示器");
            await PublishedAsync(root, binary, warmup, cancel, desktop: true);
            return;
        }
        if (Environment.GetEnvironmentVariable("VD_TEST_DESKTOP_RELAY_ONLY") == "true")
        {
            await DesktopRelayAsync(root, cancel);
            return;
        }
        TabletChecks();
        RumbleChecks();
        await SessionDisplaysAsync(root, cancel);
        Reject(() => new DesktopOptions { Scopes = ["media", "input.touch"] }.Validate(), "触控必须有输入权限");
        Reject(() => new DesktopOptions { Scopes = ["media", "port.forward"] }.Validate(), "桌面不能隐式授予转发");
        Reject(() => new DesktopOptions { Ffmpeg = "bin/ffmpeg" }.Validate(), "工具路径必须绝对");
        Reject(() => new DesktopOptions { Encoder = "-f" }.Validate(), "编码器白名单");
        Reject(() => new DesktopOptions { Fps = 90 }.Validate(), "帧率越界");
        using PrivateDirectory dir = new(Path.Combine(root, "desktop"), true);
        int port = FreeTcpPort();
        await Setup.ConfigureAsync(dir, new(["setup", "--lan-address", Lan.ToString(), "--lan-port", port.ToString(),
            "--desktop", "true", "--audio", audio ? "true" : "false", "--fps", "15", "--loopback-only", "true", "--clipboard-files", "true",
            "--desktop-scopes", "media,input,clipboard,files.read,files.write,settings,display,telemetry,annotate"]), cancel);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        RelayAccountStore store = new(Path.Combine(root, "desktop-controller"));
        ForwardOnlyRequest request = ForwardOnlyRequest.Lan(Lan.ToString(), port.ToString(),
            Identities.Fingerprint(gateway), store, new(Path.Combine(root, "empty")), false, "");
        string pin = request.ControllerId;
        ServerConfig config = ServerConfig.Load(dir);
        await DesktopDoctorTestsAsync(dir, config.Desktop, audio, cancel);
        void Trust(bool forward, bool desktop, bool readOnly = false) => (config with
        {
            Lan = config.Lan with { AllowedControllerPins = forward ? [pin] : [] },
            Desktop = config.Desktop with { AllowedControllerPins = desktop ? [pin] : [],
                Scopes = readOnly ? ["media"] : config.Desktop.Scopes }
        }).Save(dir);
        Trust(true, false);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token);
        try
        {
            if (service.IsCompleted) await service;
            await using (PluginSessionClient denied = new())
            {
                bool blocked = false;
                try { await denied.ConnectDesktopAsync(request, cancel); }
                catch (Exception ex) when (ex is InvalidOperationException or IOException or InvalidDataException) { blocked = true; }
                Check(blocked, "lan-trust 无权访问桌面");
            }
            Trust(false, true, true);
            DesktopProbe viewer = new();
            await using (PluginSessionClient session = viewer.Session)
            {
                await session.ConnectDesktopAsync(request, cancel);
                Check(!session.DesktopTunnel!.PortForwardSupported && !ClientUi.Capability(session.Capabilities, "input") &&
                    !ClientUi.Capability(session.Capabilities, "clipboard") && session.Files is { Enabled: false }, "桌面只读权限隔离");
                await session.SendAsync(new { type = "input.send", kind = "KeyDown", code = 65, id = "denied" });
                Check((await viewer.ExpectAsync("operation.error", "denied", cancel)).GetProperty("error").GetString() == "access_denied", "拒绝只读输入");
                await session.SendAsync(new { type = "config.set", scope = "desktop.monitor", target = "0", id = "no-settings" });
                await viewer.ExpectAsync("operation.error", "no-settings", cancel);
            }
            Console.WriteLine("通过  D1 仅转发、只读桌面、输入及设置权限隔离");
            Trust(true, true);
            DesktopProbe probe = new(realtime: true);
            await using PluginSessionClient current = probe.Session;
            await current.ConnectDesktopAsync(request, cancel);
            Check(current.DesktopTunnel is { PortForwardSupported: true, DiscoveryPort: 0, PluginPort: 0 }, "共用隧道，无原厂回环代理");
            Check(current.DesktopTunnel is { DesktopTurnSupported: false } && current.DesktopSwitch == null, "LAN 不能切到公网中转");
            foreach (string cap in new[] { "desktop", "input", "video", "clipboard", "clipboardImage", "clipboardFiles", "clipboardFileRead",
                "clipboardFileWrite", "fileRead", "fileWrite", "annotations" })
                Check(ClientUi.Capability(current.Capabilities, cap), "应支持 " + cap);
            await EchoAsync(current.DesktopTunnel!, cancel);
            await DesktopMediaAsync(probe, dir, audio, cancel);
            await DesktopRtpAsync(probe, audio, cancel);
            await DesktopClipboardAsync(probe, cancel);
            await ClipboardFileTestsAsync(probe, root, dir.FullPath, cancel);
            await DesktopFilesAsync(current.Files!, dir.FullPath, root, cancel);
            if (Environment.GetEnvironmentVariable("VD_TEST_TYPING") == "true")
                await DesktopTypingAsync(root, probe, cancel);
            await DesktopInputAsync(probe, request, cancel);
            Stopwatch revoke = Stopwatch.StartNew();
            Trust(true, false);
            await probe.Failure.WaitAsync(TimeSpan.FromSeconds(5), cancel);
            await UntilAsync(() => (Pointer().Mask & 257) == 0, cancel);
            await UntilAsync(() => !Directory.EnumerateDirectories(dir.FullPath, "clip-*").Any(), cancel);
            Console.WriteLine($"通过  D6 桌面撤权、断流和输入清理 {revoke.ElapsedMilliseconds} ms");
        }
        finally
        {
            running.Cancel();
            await service.WaitAsync(TimeSpan.FromSeconds(12));
        }
        await DesktopRelayAsync(root, cancel);
        await DesktopMonitorsAsync(root, cancel);
        await DesktopActionsAsync(root, cancel);
    }

    private static async Task DesktopMediaAsync(DesktopProbe probe, PrivateDirectory dir, bool audio, CancellationToken cancel)
    {
        PluginSessionClient session = probe.Session;
        await session.SendAsync(new { type = "config.set", scope = "desktop.monitor", target = "99", id = "no-display" });
        await probe.ExpectAsync("operation.error", "no-display", cancel);
        await session.SendAsync(new { type = "config.set", scope = "video.resolution", encodingResolution = "360p", id = "res" });
        await probe.ExpectAsync("config.current", "res", cancel);
        using (DesktopHost settings = new(dir, ServerConfig.Load(dir).Desktop))
            Check(settings.Read().EncodingResolution == "360p", "配置确实持久化");
        Stopwatch clock = Stopwatch.StartNew();
        await session.SendAsync(new { type = "video.start", mediaSource = "auto", id = "video", enabled = false });
        await probe.ExpectAsync("video.ready", "video", cancel);
        EncodedVideoSample sample = await probe.First.Task.WaitAsync(TimeSpan.FromSeconds(5), cancel);
        Check(sample is { KeyFrame: true, Width: 480, Height: 360, Duration: > 0 }, "播放器取得等比例关键帧");
        long first = clock.ElapsedMilliseconds;
        await session.SendAsync(new { type = "telemetry.start" });
        JsonElement stats = await probe.ExpectAsync("telemetry.sample", null, cancel);
        using (JsonDocument telemetry = JsonDocument.Parse(stats.GetProperty("data").GetString()!))
        {
            JsonElement reading = telemetry.RootElement;
            Check(reading.GetProperty("scope").GetString() == "system" && reading.GetProperty("cpuPercent").GetDouble() is >= 0 and <= 100 &&
                reading.GetProperty("memoryTotalBytes").GetUInt64() > 0 && reading.GetProperty("videoFps").GetDouble() > 0 &&
                reading.GetProperty("videoKbps").GetDouble() > 0 && !reading.TryGetProperty("foregroundFps", out _) &&
                !reading.TryGetProperty("foregroundPid", out _), "主机与采集帧率分离，测试会话未运行游戏");
            Check(ClientUi.Telemetry(stats).Contains("视频") &&
                DesktopTelemetry.ParseCpu("cpu  1 2 3 4 5 6 7 8 1 1") == (9UL, 36UL), "系统计数不重复统计 guest");
            Check(DesktopTelemetry.Nvidia("Test GPU, 22, 64, 256, 11.0\n") is { Usage:22, Used:67108864, Watts:11 } &&
                DesktopTelemetry.Nvidia("Test GPU, NaN, N/A, N/A, N/A") is { Usage:null, Total:null, Watts:null }, "显卡缺项不得显示虚假数值");
        }
        await UntilAsync(() => probe.Reader.SampleCount >= 10, cancel);
        JsonElement metrics = await probe.ExpectAsync("video.stats", null, cancel);
        using (JsonDocument document = JsonDocument.Parse(metrics.GetProperty("data").GetString()!))
        {
            JsonElement value = document.RootElement;
            Check(value.GetProperty("backend").GetString() == "libx264" && value.GetProperty("actualBitrate").GetDouble() > 0 &&
                value.GetProperty("width").GetInt32() == 480 && value.GetProperty("fps").GetDouble() > 0, "真实编码器与码率统计");
        }
        byte[] hash = await LocalProcess.ReadAsync("/usr/bin/ffmpeg",
            ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-frames:v", "5", "-f", "framemd5", "pipe:1"],
            8192, cancel, 8, probe.Recording.ToArray());
        Check(System.Text.Encoding.UTF8.GetString(hash).Split('\n').Count(line => line.StartsWith("0,")) == 5, "实际解码 5 帧");
        Check(ClientUi.Capability(session.Capabilities, "audio") == audio, "音频声明");
        Check(Volatile.Read(ref probe.AudioPackets) == 0, "关闭播放时开流不采集系统音频");
        if (audio)
        {
            Check(session.Capabilities.GetProperty("desktopAudio").GetString() == "opus", "实际协商 Opus");
            await session.SendAsync(new { type = "audio.start" });
            await probe.Audio.Task.WaitAsync(TimeSpan.FromSeconds(6), cancel);
            await session.SendAsync(new { type = "audio.stop" });
            await session.SendAsync(new { type = "session.ping", id = "audio-idle" });
            await probe.ExpectAsync("session.pong", "audio-idle", cancel);
            int mutedAt = Volatile.Read(ref probe.AudioPackets);
            await Task.Delay(300, cancel);
            Check(Volatile.Read(ref probe.AudioPackets) == mutedAt, "播放中静音后无新音频");
            await session.SendAsync(new { type = "audio.start" });
            await UntilAsync(() => Volatile.Read(ref probe.AudioPackets) > mutedAt, cancel);
        }
        await session.SendAsync(new { type = "desktop.snapshot", id = "snap" });
        await probe.ExpectAsync("desktop.ready", "snap", cancel);
        byte[] jpeg = await probe.Jpeg.Task.WaitAsync(TimeSpan.FromSeconds(5), cancel);
        Check(jpeg.Length > 1000 && jpeg[0] == 255 && jpeg[1] == 216, "JPEG 截图");
        Console.WriteLine($"通过  D2 真实 fMP4 解析解码、截图、配置、遥测，首帧 {first} ms，独立音频 {audio}");
    }

    private static async Task DesktopClipboardAsync(DesktopProbe probe, CancellationToken cancel)
    {
        PluginSessionClient session = probe.Session;
        const string sample = "AASC 测试 🌏";
        await session.SendAsync(new { type = "clipboard.set", data = sample, id = "clip" });
        await probe.ExpectAsync("clipboard.accepted", "clip", cancel);
        await session.SendAsync(new { type = "clipboard.get", id = "text" });
        Check((await probe.ExpectAsync("clipboard.text", "text", cancel)).GetProperty("data").GetString() == sample, "中文剪贴板");
        await session.SendAsync(new { type = "clipboard.set", data = "aasc-bind://v1?test", id = "secret" });
        await probe.ExpectAsync("operation.error", "secret", cancel);
        byte[] png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
        byte[] dib = Aasc.Streamer.Plugin.Host.ClipboardImageCodec.DecodePngToDib(png);
        byte[] back = Aasc.Streamer.Plugin.Host.ClipboardImageCodec.EncodeDibToPng(dib);
        Check(ClipboardImageTransfer.HostCompatible(back) &&
            Aasc.Streamer.Plugin.Host.ClipboardImageCodec.DecodePngToDib(back).SequenceEqual(dib), "Windows DIB 与 PNG 像素往返");
        await session.SendBinaryAsync(4, png);
        await probe.ExpectAsync("clipboard.image.accepted", null, cancel);
        await session.SendAsync(new { type = "clipboard.image.get", id = "image" });
        await probe.ExpectAsync("clipboard.image", "image", cancel);
        byte[] copy = await probe.Image.Task.WaitAsync(TimeSpan.FromSeconds(4), cancel);
        Check(png.SequenceEqual(copy), "PNG 剪贴板");
        Console.WriteLine("通过  D3 文本与 PNG 剪贴板、禁止共享配对信息");
    }

    private static async Task DesktopFilesAsync(FileTransferClient files, string path, string root, CancellationToken cancel)
    {
        byte[] content = RandomNumberGenerator.GetBytes(185000);
        TransferJob upload = files.Upload(new("sample.bin", content.Length), () => new MemoryStream(content));
        await upload.Completion.WaitAsync(TimeSpan.FromSeconds(14), cancel);
        Check(upload.Phase == TransferPhase.Sent, "文件分块上传 " + upload.Error);
        string inbox = Directory.GetFiles(Path.Combine(path, "transfer"), "sample.bin", SearchOption.AllDirectories).Single();
        byte[] uploaded = await File.ReadAllBytesAsync(inbox, cancel);
        Check(content.SequenceEqual(uploaded), "上传校验");
        await files.ListAsync();
        string outbox = Path.Combine(Directory.GetParent(inbox)!.Parent!.FullName, "outbox", "sample.bin");
        File.Copy(inbox, outbox);
        byte[]? received = null;
        TransferJob download = files.Download((await files.ListAsync()).Single(), root,
            async (file, token) => received = await File.ReadAllBytesAsync(file, token));
        await download.Completion.WaitAsync(TimeSpan.FromSeconds(14), cancel);
        Check(download.Phase == TransferPhase.Received && content.SequenceEqual(received!), "文件分块下载 " + download.Error);
        Console.WriteLine("通过  D4 收件与发件箱分离，双向传输并逐字节校验");
    }

    private static async Task DesktopInputAsync(DesktopProbe probe, ForwardOnlyRequest request, CancellationToken cancel)
    {
        PluginSessionClient session = probe.Session;
        await session.SendAsync(new { type = "input.send", kind = "MouseMove", x = 0.25, y = 0.75, id = "move" });
        await probe.ExpectAsync("input.accepted", "move", cancel);
        Check(Pointer() is (200, 449, _), "画面坐标映射");
        await session.SendAsync(new { type = "input.send", kind = "KeyDown", code = 16, id = "down" });
        await probe.ExpectAsync("input.accepted", "down", cancel);
        Check((Pointer().Mask & 1) != 0, "按下 Shift");
        DesktopProbe other = new();
        await using (PluginSessionClient second = other.Session)
        {
            await second.ConnectDesktopAsync(request, cancel);
            await AnnotationChecksAsync(probe, other, cancel);
            await second.SendAsync(new { type = "input.send", kind = "MouseDown", code = 1, id = "busy" });
            Check((await other.ExpectAsync("operation.error", "busy", cancel)).GetProperty("error").GetString() == "input_busy", "输入占用");
            await second.SendAsync(new { type = "input.release" });
            await second.SendAsync(new { type = "session.ping", id = "barrier" });
            await other.ExpectAsync("session.pong", "barrier", cancel);
            Check((Pointer().Mask & 1) != 0, "另一会话不能释放第一会话的按键");
            await session.SendAsync(new { type = "input.release" });
            await UntilAsync(() => (Pointer().Mask & 1) == 0, cancel);
            await session.SendAsync(new { type = "input.send", kind = "MouseMove", x = 0.4, y = 0.6, id = "no-lock" });
            await probe.ExpectAsync("input.accepted", "no-lock", cancel);
            await second.SendAsync(new { type = "input.send", kind = "MouseDown", code = 1, id = "press" });
            await other.ExpectAsync("input.accepted", "press", cancel);
            Check((Pointer().Mask & 256) != 0, "按下鼠标左键");
        }
        await UntilAsync(() => (Pointer().Mask & 256) == 0, cancel);
        await session.SendAsync(new { type = "input.send", kind = "MouseDown", code = 1, id = "last" });
        await probe.ExpectAsync("input.accepted", "last", cancel);
        Console.WriteLine("通过  D5 真实 XTest 输入、并发互斥、主动释放及断开恢复");
    }
}
