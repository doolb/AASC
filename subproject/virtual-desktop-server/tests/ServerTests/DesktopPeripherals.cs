using System.Buffers.Binary;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private sealed class TestTablet : ITabletOutput
    {
        public bool Available => true;
        internal int[] Last = [];
        internal bool Cancelled;
        public void Send(int[] before, int[] after, bool cancel)
        {
            Check(before.SequenceEqual(Last), "触屏上一帧与上次成功报告一致");
            Last = after;
            Cancelled = cancel;
        }
    }

    private static void RumbleChecks()
    {
        static byte[] Effect(short id, ushort left, ushort right)
        {
            byte[] bytes = new byte[48];
            BinaryPrimitives.WriteUInt16LittleEndian(bytes, 0x50);
            BinaryPrimitives.WriteInt16LittleEndian(bytes.AsSpan(2), id);
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(10), 80);
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(12), 20);
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(16), left);
            BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(18), right);
            return bytes;
        }
        LinuxRumble motors = new();
        Check(!motors.Upload([]) && !motors.Upload(Effect(-1, 10, 20)) && !motors.Upload(Effect(16, 0, 1)) &&
            !motors.Erase(16), "手柄拒绝无效反馈槽位");
        Check(motors.Upload(Effect(0, 65535, 0)) && motors.Upload(Effect(1, 0, 65535)), "上传双马达反馈");
        motors.Play(0, 2, 1000);
        motors.Play(1, 1, 1000);
        Check(motors.Feedback(1019) == 0 && motors.Feedback(1020) == 65535 && motors.Feedback(1100) == 0 &&
            motors.Feedback(1120) == 255 && motors.Feedback(1200) == 0, "震动播放、重复、叠加与到期");
        motors.Play(0x60, 32768, 1210);
        motors.Play(1, 1, 1210);
        Check(motors.Feedback(1230) == 32768 && motors.Erase(1) && motors.Feedback(1231) == 0, "震动增益与擦除");
        motors.Play(0, 1, 1300);
        motors.Play(0, 0, 1320);
        Check(motors.Feedback(1321) == 0, "手柄停止反馈");
        Console.WriteLine("通过  D15 Linux 双马达模拟上传、播放、增益、重复、停止和到期回收");
    }

    private static void TabletChecks()
    {
        TestTablet mock = new();
        using DesktopTablet tablet = new(mock);
        string stream = tablet.Begin();
        long now = 1000;
        TabletInput client = new(value =>
        {
            RemoteRequest request = JsonSerializer.Deserialize<RemoteRequest>(JsonSerializer.Serialize(value), ServerConfig.Json)!;
            tablet.Touch(request, now);
        });
        client.Bind(JsonSerializer.SerializeToElement(new { tabletStream = stream, tabletTouch = true }));
        Check(client.Enable() && client.Down(400, 0, 1) && client.Down(404, .5, .5), "客户端平板开流和触点");
        Check(mock.Last is [1, 0, 65535, 2, 32768, 32768], "双指序号映射");
        var win = WindowsTabletOutput.Frame([], mock.Last, 800, 600, false);
        Check(win[0].Pointer.Position.Y == 599 && win[1].Pointer.Position.X == 400, "Windows 坐标映射");
        byte[] up = LinuxTabletOutput.Frame(mock.Last, []);
        Check(up.Length == 6 * 24 && BinaryPrimitives.ReadInt32LittleEndian(up.AsSpan(24 * 2 + 20)) == -1 &&
            BinaryPrimitives.ReadInt32LittleEndian(up.AsSpan(24 * 4 + 20)) == -1, "Linux 释放两个槽位");
        client.Up(400);
        Check(mock.Last is [2, 32768, 32768], "非首触点仍保持");
        client.Move(404, 1, 0);
        client.Flush();
        Check(!tablet.Expire(now + 1499) && tablet.Expire(now + 1500) && mock.Cancelled, "平板失联清理");
        RemoteRequest Start(string id, params int[] contacts) => new()
            { Kind = "start", Id = "tablet-" + id, TabletStream = id, Contacts = contacts };
        Reject(() => tablet.Touch(Start(stream, 1, 0, 0, 1, 9, 8), now), "重复触点");
        Reject(() => tablet.Touch(Start(stream, 1, 65536, 0), now), "触点坐标越界");
        string next = tablet.Begin();
        Reject(() => tablet.Touch(Start(stream, 1, 1, 1), now), "旧视频触摸被拒绝");
        tablet.Touch(Start(next, 1, 333, 444), now);
        tablet.Release(false);
        tablet.PointerMode(true);
        tablet.Mouse(new() { Kind = "MouseMove", X = 1, Y = 0 }, now);
        Check(tablet.Mouse(new() { Kind = "MouseDown", Code = 1 }, now) && mock.Last is [1, 65535, 0], "单指按下");
        Check(tablet.Mouse(new() { Kind = "MouseUp", Code = 1 }, now) && mock.Last.Length == 0, "单指抬起");
        Console.WriteLine("通过  D9 模拟平板全帧、超时、重播拒绝与双端坐标映射");
    }

    private static async Task AnnotationChecksAsync(DesktopProbe first, DesktopProbe second, CancellationToken cancel)
    {
        await first.Session.SendAsync(new { type = "annotation.open", id = "ink-open" });
        JsonElement room = await first.ExpectAsync("annotation.joined", "ink-open", cancel);
        int pen = room.GetProperty("inkPen").GetInt32();
        await second.Session.SendAsync(new { type = "annotation.join", id = "ink-join", inkRoom = room.GetProperty("inkRoom").GetString() });
        JsonElement guest = await second.ExpectAsync("annotation.joined", "ink-join", cancel);
        await first.Session.SendAsync(new { type = "annotation.stroke", inkPen = pen, ink = new[] { 25, 9000, 600, 7800 } });
        JsonElement line = await second.ExpectAsync("annotation.stroke", null, cancel);
        Check(line.GetProperty("inkFor").GetInt32() == guest.GetProperty("inkPen").GetInt32() &&
            line.GetProperty("ink").GetArrayLength() == 4, "笔迹仅发给房间成员");
        await first.Session.SendAsync(new { type = "annotation.clear", inkPen = pen });
        await second.ExpectAsync("annotation.clear", null, cancel);
        Console.WriteLine("通过  D10 双连接标注房间、笔迹与擦除");
    }

    private static async Task DesktopMonitorsAsync(string root, CancellationToken cancel)
    {
        // 上层已核对 Xvnc 的进程号、私有认证文件和显示号，禁止在用户正在使用的显示器试改分区。
        Task<byte[]> Randr(params string[] args) => LocalProcess.ReadAsync("/usr/bin/xrandr", args, 4096, cancel);
        await Randr("--setmonitor", "aascTestLeft", "400/80x600/120+0+0", "VNC-0");
        await Randr("--setmonitor", "aascTestRight", "400/80x600/120+400+0", "none");
        Check(DesktopScreen.List() is [{ Left: 0, Width: 400 }, { Left: 400, Width: 400 }], "RandR 双屏");
        using PrivateDirectory dir = new(Path.Combine(root, "monitors"), true);
        int port = FreeTcpPort();
        await Setup.ConfigureAsync(dir, new(["setup", "--lan-address", Lan.ToString(), "--lan-port", port.ToString(),
            "--desktop", "true", "--audio", "false", "--fps", "10", "--desktop-scopes", "media,display,input"]), cancel);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        ForwardOnlyRequest request = ForwardOnlyRequest.Lan(Lan.ToString(), port.ToString(), Identities.Fingerprint(gateway),
            new(Path.Combine(root, "screen-controller")), new(Path.Combine(root, "empty")), false, "");
        ServerConfig config = ServerConfig.Load(dir);
        (config with { Desktop = config.Desktop with { AllowedControllerPins = [request.ControllerId] } }).Save(dir);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token);
        try
        {
            if (service.IsCompleted) await service;
            DesktopProbe probe = new();
            await using PluginSessionClient session = probe.Session;
            DesktopDisplays screens = new();
            session.Message += message =>
            {
                if (message.GetProperty("type").GetString() == "session.ready") screens.Bind(message);
                else screens.Receive(message);
            };
            await session.ConnectDesktopAsync(request, cancel);
            Check(screens is { CanSelect: true, Selected: 0 } && screens.Labels.Length == 2, "两端屏幕选择");
            await screens.ChangeAsync(1, session.SendAsync);
            Check(screens.Selected == 1, "屏幕切换得到权威确认");
            await session.SendAsync(new { type = "video.start", id = "right" });
            await probe.ExpectAsync("video.ready", "right", cancel);
            Check((await probe.First.Task.WaitAsync(TimeSpan.FromSeconds(4), cancel)) is { Width: 400, Height: 600 }, "画面裁切到右屏");
            await session.SendAsync(new { type = "input.send", kind = "MouseMove", x = .5, y = .5, id = "cursor" });
            await probe.ExpectAsync("input.accepted", "cursor", cancel);
            Check(Pointer() is (600, 300, _), "右屏指针映射");
            await Randr("--delmonitor", "aascTestRight");
            await probe.Failure.WaitAsync(TimeSpan.FromSeconds(4), cancel);
        }
        finally
        {
            running.Cancel();
            await service.WaitAsync(TimeSpan.FromSeconds(12));
        }
        await Setup.ConfigureAsync(dir, new(["setup", "--monitor", "0"]), cancel);
        using (DesktopHost settings = new(dir, ServerConfig.Load(dir).Desktop))
            Check(settings.Read().Monitor == 0, "本机显式指定覆盖远端选择");
        Console.WriteLine("通过  D11 XRandR 双屏切换、裁切、指针、拔屏终止和本机优先");
    }
}
