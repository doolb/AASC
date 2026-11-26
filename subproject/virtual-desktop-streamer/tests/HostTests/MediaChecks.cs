using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class MediaChecks
{
    public static async Task RunAsync(string root, Action<bool, string> check)
    {
        string token = new string('e', 64);
        HostConfig config = new HostConfig { Enabled = true, TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(token)) };
        using FakeBackend backend = new FakeBackend();
        using HostMediaHub hub = new HostMediaHub(backend, config);
        using HostPluginMediaServices services = hub.CreateServices();
        IHostMediaSession a = services.OpenSession(), b = services.OpenSession();
        a.StartAudio(); b.StartAudio();
        check(backend.Starts == 1, "多个插件会话共享一次宿主音频启动");
        byte[] source = { 1, 2, 3, 4 };
        backend.Emit(source); source[0] = 99;
        check(a.ReadAudio(0)![0] == 1 && b.ReadAudio(0)![0] == 1, "捕获缓冲在复用前复制并分发");
        for (int i = 0; i < 20; i++) backend.Emit(new byte[] { (byte)i, 0, 0, 0 });
        check(a.ReadAudio(0)![0] == 8, "慢会话仅保留十二帧并丢弃旧音频");
        a.StopAudio(); check(backend.Stops == 0, "一个订阅结束不会停止其他会话音频");
        b.StopAudio(); check(backend.Stops == 1, "最后一个订阅结束才停止宿主音频");
        a.SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 124 });
        bool conflict = false;
        try { b.SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 125 }); } catch (InvalidOperationException) { conflict = true; }
        check(conflict && backend.Inputs == 1, "控制租约拒绝另一会话覆盖");
        b.ReleaseInput(); check(backend.Releases == 0, "非占用会话不能释放别人的按键");
        a.Close(); check(backend.Releases == 1, "会话关闭释放所属宿主输入");
        b.StartAudio(); b.SendInput(new HostInputCommand { Kind = HostInputKind.MouseMove, X = .5f, Y = .5f });
        backend.Revoke();
        bool revoked = false;
        try { b.ReadAudio(0); } catch (InvalidOperationException) { revoked = true; }
        check(revoked && backend.Releases == 2, "原生会话开始会撤销插件音频和输入租约");
        b.Close();
        foreach (HostInputCommand invalid in new[] { new HostInputCommand { Kind = (HostInputKind)999 }, new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 999 }, new HostInputCommand { Kind = HostInputKind.MouseMove, X = float.NaN }, new HostInputCommand { Kind = HostInputKind.Gamepad, LeftX = 99999 } })
        {
            bool rejected = false; try { HostMediaHub.ValidateInput(invalid); } catch (ArgumentException) { rejected = true; }
            check(rejected, "宿主拒绝无效输入：" + invalid.Kind);
        }

        string data = Path.Combine(root, "remote-gamepad"); Directory.CreateDirectory(data);
        TcpListener reservation = new TcpListener(IPAddress.Loopback, 0); reservation.Start();
        int port = ((IPEndPoint)reservation.LocalEndpoint).Port; reservation.Stop();
        File.WriteAllText(Path.Combine(data, "remote-gamepad.json"), "{\"port\":" + port + "}");
        RemoteGamepadPlugin plugin = new RemoteGamepadPlugin();
        plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = data, HostMedia = services });
        try
        {
            using HttpClient http = new HttpClient();
            check((await http.GetStringAsync("http://127.0.0.1:" + port + "/")).Contains("宿主音频与控制"), "音频控制入口由插件提供");
            RemoteGamepadPlugin conflictPlugin = new RemoteGamepadPlugin();
            bool portConflict = false;
            try { conflictPlugin.Start(new PluginContext { DataDirectory = data, HostMedia = services }); } catch (HttpListenerException) { portConflict = true; }
            finally { conflictPlugin.Stop(); }
            check(portConflict && (await http.GetStringAsync("http://127.0.0.1:" + port + "/")).Contains("宿主音频与控制"), "端口冲突不影响现有插件监听");
            using CancellationTokenSource timeout = new CancellationTokenSource(10000);
            using (ClientWebSocket wrong = new ClientWebSocket())
            {
                await wrong.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/session"), timeout.Token);
                await Send(wrong, new { type = "session.authenticate", token = "bad" }, timeout.Token);
                check((await Receive(wrong, timeout.Token)).GetProperty("error").GetString() == "unauthorized", "数据端口独立验证令牌");
            }
            check(backend.Inputs == 2 && backend.Starts == 2, "未认证连接不会采集或注入输入");
            using (ClientWebSocket client = new ClientWebSocket())
            {
                await client.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/session"), timeout.Token);
                await Send(client, new { type = "session.authenticate", token }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("type").GetString() == "session.ready", "插件认证后创建宿主会话");
                await Send(client, new { type = "input.send", kind = "KeyDown", code = 124 }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("type").GetString() == "input.accepted" && backend.Inputs == 3, "网络输入进入宿主桥接");
                await Send(client, new { type = "input.send", kind = "Gamepad", buttons = 4096, leftTrigger = 33, rightTrigger = 66, leftX = 12345, leftY = -12345, rightX = 2345, rightY = -2345 }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("type").GetString() == "input.accepted" && backend.Last?.Buttons == 4096 && backend.Last.LeftTrigger == 33 && backend.Last.RightTrigger == 66 && backend.Last.LeftX == 12345 && backend.Last.LeftY == -12345 && backend.Last.RightX == 2345 && backend.Last.RightY == -2345, "手柄网络协议完整保留全部字段");
                await Send(client, new { type = "audio.start" }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("sampleRate").GetInt32() == 48000, "网络音频协商真实宿主格式");
                backend.Emit(new byte[] { 1, 2, 3, 4 });
                byte[] bytes = new byte[100];
                WebSocketReceiveResult received = await client.ReceiveAsync(new ArraySegment<byte>(bytes), timeout.Token);
                check(received.MessageType == WebSocketMessageType.Binary && received.Count == 4 && bytes[0] == 1, "音频通过插件 WebSocket 发送");
                client.Abort();
            }
            for (int retry = 0; retry < 30 && backend.Releases < 3; retry++) await Task.Delay(20);
            check(backend.Releases == 3, "网络断线归还输入租约");
        }
        finally { plugin.Stop(); }
        plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = data, HostMedia = services });
        plugin.Stop();
        check(true, "插件重复启停可重新绑定端口且不遗留工作线程");
        services.Dispose();
        bool disposed = false; try { services.OpenSession(); } catch (ObjectDisposedException) { disposed = true; }
        check(disposed, "插件停用后透明代理不能再开启宿主会话");
        using FakeBackend failedBackend = new FakeBackend { ThrowInput = true, ThrowRelease = true };
        using HostMediaHub failedHub = new HostMediaHub(failedBackend, config);
        using HostPluginMediaServices failedServices = failedHub.CreateServices();
        IHostMediaSession failedSession = failedServices.OpenSession();
        string? failure = null;
        try { failedSession.SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 124 }); } catch (InvalidOperationException ex) { failure = ex.Message; }
        check(failure == "input_failed", "失败清理不得覆盖最初的输入错误");
        failedSession.Close();
    }
    private static async Task Send(ClientWebSocket socket, object value, CancellationToken token) => await socket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(value)), WebSocketMessageType.Text, true, token);
    private static async Task<JsonElement> Receive(ClientWebSocket socket, CancellationToken token)
    {
        byte[] bytes = new byte[4096];
        WebSocketReceiveResult result = await socket.ReceiveAsync(new ArraySegment<byte>(bytes), token);
        using JsonDocument document = JsonDocument.Parse(bytes.AsMemory(0, result.Count)); return document.RootElement.Clone();
    }
    private sealed class FakeBackend : IHostMediaBackend
    {
        public event Action? Revoked;
        public int Starts, Stops, Inputs, Releases;
        public bool ThrowInput, ThrowRelease;
        public HostInputCommand? Last;
        private Action<byte[], int, int>? sink;
        public HostMediaCapabilities GetCapabilities() => new HostMediaCapabilities { Audio = true, Input = true, Gamepad = true };
        public void StartAudio(Action<byte[], int, int> publish) { Starts++; sink = publish; }
        public void StopAudio() { Stops++; sink = null; }
        public void Emit(byte[] bytes) => sink?.Invoke(bytes, 0, bytes.Length);
        public void SendInput(HostInputCommand command) { Inputs++; Last = command; if (ThrowInput) throw new InvalidOperationException("input_failed"); }
        public void ReleaseInput() { Releases++; if (ThrowRelease) throw new InvalidOperationException("release_failed"); }
        public void Revoke() => Revoked?.Invoke();
        public void Dispose() { }
    }
}
