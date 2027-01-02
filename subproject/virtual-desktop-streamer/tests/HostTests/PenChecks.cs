using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktopClient.Shared;

internal static partial class MediaChecks
{
    private sealed class PenRecorder : IPenOutput
    {
        public bool Available { get; set; } = true;
        public string BackendName => "wintab-bridge";
        internal bool Fail;
        internal readonly List<HostPenFrame> Frames = new();
        internal int Cancels;
        internal TaskCompletionSource Cancelled = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public void ResetCancelSignal() => Cancelled = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public void Send(HostPenFrame frame)
        {
            if (Fail) throw new InvalidOperationException("fake_pen_failed");
            lock (Frames) Frames.Add(frame);
        }

        public void Cancel()
        {
            Interlocked.Increment(ref Cancels);
            Cancelled.TrySetResult();
        }

        public void Dispose() { }
    }

    private static async Task PenChecks(string root, HostConfig config, string token, Action<bool, string> check)
    {
        // 1. 权限策略检查：input.pen 复用 input scope
        bool AllowsPen(params string[] allow) => new RemoteAccess(new RemoteAccessProfile
        {
            ExpiresAt = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 90,
            Allow = allow
        }).Allows(new RemoteRequest { Type = "input.pen" });
        check(AllowsPen("input") && !AllowsPen("media") && !AllowsPen("clipboard"), "远程数位板复用 input 权限");
        check(RemoteAccess.Administrator.Allows(new RemoteRequest { Type = "input.pen" }) &&
              RemoteAccess.Local.Allows(new RemoteRequest { Type = "input.pen" }) &&
              RemoteAccess.Account.Allows(new RemoteRequest { Type = "input.pen" }), "常规授权/管理员/账号支持远程数位板");

        // 2. Windows 共享内存跨 32/64 位定长 ABI 校验（与 native/wintab-bridge/wintab_shm.h 严格对齐）
        check(Marshal.SizeOf<WindowsPenOutput.ShmHeader>() == WindowsPenOutput.HeaderSize && WindowsPenOutput.HeaderSize == 64,
            "Windows Wintab 共享内存头严格为 64 字节");
        check(Marshal.SizeOf<WindowsPenOutput.ShmSlot>() == WindowsPenOutput.SlotSize && WindowsPenOutput.SlotSize == 32,
            "Windows Wintab 共享内存槽位严格为 32 字节");
        WindowsPenOutput.ShmSlot slot = WindowsPenOutput.BuildSlot(new HostPenFrame
        {
            Sequence = 9,
            X = 65535,
            Y = 32768,
            Pressure = 4096,
            TiltX = 300,
            TiltY = -150,
            Twist = 1800,
            Distance = 0,
            Flags = HostPenFrame.FlagInRange | HostPenFrame.FlagTipDown | HostPenFrame.FlagBarrel1 | HostPenFrame.FlagEraser
        }, 9, 1000, 1920, 0, 2560, 1440);
        check(slot.ScreenX == 1920 + 2559 && slot.ScreenY == 720 && slot.Buttons == 3 && slot.Pressure == 4096,
            "WindowsPenOutput 副屏像素与按钮映射正确");

        // 3. PenWire 24B 编解码与球坐标↔笛卡尔倾角往返精度
        PenWire.Packet sample = new()
        {
            Sequence = 101,
            X = 12345,
            Y = 54321,
            Pressure = 6000,
            TiltX = 350,
            TiltY = -220,
            Twist = 2705,
            Distance = 0,
            Flags = PenWire.FlagInRange | PenWire.FlagTipDown | PenWire.FlagBarrel2
        };
        byte[] encoded = PenWire.Encode(in sample);
        check(encoded.Length == PenWire.PayloadLength && PenWire.TryDecode(encoded, 0, encoded.Length, out PenWire.Packet decoded) &&
              decoded.Sequence == 101 && decoded.X == 12345 && decoded.Y == 54321 &&
              decoded.Pressure == 6000 && decoded.TiltX == 350 && decoded.TiltY == -220 &&
              decoded.Twist == 2705 && decoded.Flags == sample.Flags,
            "PenWire 24B 二进制编解码无损往返");

        // 无 TipDown 时压感必须归零
        PenWire.Packet hover = sample;
        hover.Flags = PenWire.FlagInRange;
        hover.Distance = 64;
        byte[] hoverBytes = PenWire.Encode(in hover);
        check(PenWire.TryDecode(hoverBytes, 0, hoverBytes.Length, out PenWire.Packet hoverDecoded) &&
              hoverDecoded.Pressure == 0 && hoverDecoded.Distance == 64,
            "PenWire 悬停帧自动归零压感并保留悬停距离");

        // 拒绝非法版本/长度/越界压感/未知标志
        byte[] badVer = (byte[])encoded.Clone(); badVer[0] = 2;
        byte[] badFlag = (byte[])encoded.Clone(); badFlag[2] = 0xFF;
        byte[] badPressure = (byte[])encoded.Clone(); badPressure[12] = 0xFF; badPressure[13] = 0x7F;
        check(!PenWire.TryDecode(badVer, 0, badVer.Length, out _) &&
              !PenWire.TryDecode(badFlag, 0, badFlag.Length, out _) &&
              !PenWire.TryDecode(badPressure, 0, badPressure.Length, out _) &&
              !PenWire.TryDecode(encoded, 0, 23, out _),
            "PenWire 拒绝非法版本、标志位、压感与截断帧");

        // 球坐标 ↔ 笛卡尔倾角往返误差 <= 0.5° (5 deci-deg)
        PenWire.TiltToOrientation(300, -200, inverted: false, out int az, out int alt);
        PenWire.OrientationToTilt(az, alt, out short rtX, out short rtY);
        check(Math.Abs(rtX - 300) <= 5 && Math.Abs(rtY - (-200)) <= 5,
            "Wintab 球坐标与笛卡尔倾角往返误差在 0.5° 以内");

        // 4. HostMediaHub 租约互斥、键盘放行、乱序丢弃、1500ms 超时兜底与断开清理
        var recorder = new PenRecorder();
        using var backend = new FakeBackend();
        using var hub = new HostMediaHub(backend, config, recorder);
        using var services = hub.CreateServices();
        var a = services.OpenSession();
        var b = services.OpenSession();
        var penA = (IHostPenSession)a;
        var penB = (IHostPenSession)b;

        bool Rejected(Action action)
        {
            try { action(); return false; }
            catch (Exception ex) when (ex is InvalidOperationException or ArgumentException) { return true; }
        }

        HostPenFrame MakeFrame(uint seq, ushort flags, ushort pressure = 2000) => new()
        {
            Sequence = seq,
            X = 32768,
            Y = 32768,
            Pressure = pressure,
            Flags = flags
        };

        check(penA.PenAvailable && penA.PenBackend == "wintab-bridge", "宿主正确声明数位板能力与后端名");
        penA.SendPen(MakeFrame(10, HostPenFrame.FlagInRange | HostPenFrame.FlagTipDown, 3000));
        // 乱序旧包忽略
        penA.SendPen(MakeFrame(9, HostPenFrame.FlagInRange | HostPenFrame.FlagTipDown, 1000));
        check(recorder.Frames.Count == 1 && recorder.Frames[0].Sequence == 10, "宿主忽略乱序旧序号笔帧");
        // 其他会话禁止抢占
        check(Rejected(() => penB.SendPen(MakeFrame(1, HostPenFrame.FlagInRange))), "其他会话不能抢占笔租约");
        // 笔活跃期间阻止鼠标冲突但放行画师键盘快捷键
        check(Rejected(() => a.SendInput(new HostInputCommand { Kind = HostInputKind.MouseDown, Code = 1 })), "笔活跃期间阻止冲突鼠标事件");
        a.SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 90 }); // Ctrl+Z 快捷键
        check(backend.Inputs == 1, "笔活跃期间完整放行键盘快捷键");

        // Cancel 帧安全释放笔态（但不释放同一会话已按住的键盘租约）
        penA.SendPen(MakeFrame(11, HostPenFrame.FlagCancel, 0));
        check(recorder.Cancels == 1 && Rejected(() => penB.SendPen(MakeFrame(1, HostPenFrame.FlagInRange))),
            "笔离屏触发 Cancel 且不越权释放同一会话的键盘租约");
        a.ReleaseInput();

        // 1500ms 无心跳自动 CancelPen 兜底
        recorder.ResetCancelSignal();
        penB.SendPen(MakeFrame(1, HostPenFrame.FlagInRange | HostPenFrame.FlagTipDown, 4096));
        await recorder.Cancelled.Task.WaitAsync(TimeSpan.FromSeconds(5));
        check(recorder.Cancels >= 2, "1500ms 无心跳自动触发 CancelPen 防止卡笔");

        // 后端写入失败时自动触发 CancelPen 清理状态
        recorder.ResetCancelSignal();
        penA.SendPen(MakeFrame(20, HostPenFrame.FlagInRange | HostPenFrame.FlagTipDown, 2048));
        recorder.Fail = true;
        check(Rejected(() => penA.SendPen(MakeFrame(21, HostPenFrame.FlagInRange | HostPenFrame.FlagTipDown, 2048))),
            "后端写入失败时自动拒绝并清理旧笔态");
        recorder.Fail = false;

        // 5. WebSocket 端到端二进制笔帧（前缀 6）测试 + 1000 帧性能压测
        string data = Path.Combine(root, "pen-plugin");
        Directory.CreateDirectory(data);
        TcpListener l = new(IPAddress.Loopback, 0); l.Start();
        int port = ((IPEndPoint)l.LocalEndpoint).Port; l.Stop();
        File.WriteAllText(Path.Combine(data, "remote-gamepad.json"), JsonSerializer.Serialize(new { port }), new UTF8Encoding(true));
        RemoteGamepadPlugin plugin = new();
        plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = data, HostMedia = services });
        try
        {
            using ClientWebSocket ws = new();
            await ws.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/session"), CancellationToken.None);
            byte[] authBytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { type = "session.authenticate", protocol = 2, token }));
            await ws.SendAsync(new ArraySegment<byte>(authBytes), WebSocketMessageType.Text, true, CancellationToken.None);
            byte[] recvBuf = new byte[16384];
            WebSocketReceiveResult r = await ws.ReceiveAsync(new ArraySegment<byte>(recvBuf), CancellationToken.None);
            using JsonDocument readyDoc = JsonDocument.Parse(Encoding.UTF8.GetString(recvBuf, 0, r.Count));
            check(readyDoc.RootElement.GetProperty("type").GetString() == "session.ready" &&
                  readyDoc.RootElement.TryGetProperty("pen", out JsonElement penProp) && penProp.GetBoolean() &&
                  readyDoc.RootElement.GetProperty("penBackend").GetString() == "wintab-bridge",
                "插件 WebSocket session.ready 正确声明 pen 与 penBackend");

            int beforeCount;
            lock (recorder.Frames) beforeCount = recorder.Frames.Count;
            byte[] framed = new byte[1 + PenWire.PayloadLength];
            framed[0] = PenWire.Kind;
            Stopwatch sw = Stopwatch.StartNew();
            for (uint seq = 1; seq <= 1000; seq++)
            {
                PenWire.Packet p = new()
                {
                    Sequence = seq,
                    X = (ushort)((seq * 65) & 0xFFFF),
                    Y = (ushort)((seq * 33) & 0xFFFF),
                    Pressure = (ushort)(seq % 8192),
                    TiltX = 120,
                    TiltY = -80,
                    Twist = (ushort)(seq % 3600),
                    Flags = PenWire.FlagInRange | PenWire.FlagTipDown
                };
                PenWire.EncodeInto(in p, framed, 1);
                await ws.SendAsync(new ArraySegment<byte>(framed), WebSocketMessageType.Binary, true, CancellationToken.None);
            }
            // 发送离屏取消帧
            PenWire.Packet endP = new() { Sequence = 1001, Flags = PenWire.FlagCancel };
            PenWire.EncodeInto(in endP, framed, 1);
            await ws.SendAsync(new ArraySegment<byte>(framed), WebSocketMessageType.Binary, true, CancellationToken.None);
            // 用 ping 同步等待服务端消费完所有前面的二进制帧
            byte[] ping = Encoding.UTF8.GetBytes("{\"type\":\"session.ping\"}");
            await ws.SendAsync(new ArraySegment<byte>(ping), WebSocketMessageType.Text, true, CancellationToken.None);
            for (int tries = 0; tries < 8; tries++)
            {
                r = await ws.ReceiveAsync(new ArraySegment<byte>(recvBuf), CancellationToken.None);
                if (Encoding.UTF8.GetString(recvBuf, 0, r.Count).Contains("session.pong")) break;
            }
            sw.Stop();
            int delivered;
            lock (recorder.Frames) delivered = recorder.Frames.Count - beforeCount;
            check(delivered == 1000, $"WebSocket 端到端二进制笔流无损送达 1000 帧（耗时 {sw.ElapsedMilliseconds}ms）");
            await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", CancellationToken.None);
        }
        finally
        {
            plugin.Stop();
            a.Close();
            b.Close();
        }
    }
}
