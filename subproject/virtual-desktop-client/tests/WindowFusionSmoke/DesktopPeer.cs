extern alias Host;

using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Runtime.Serialization.Json;
using System.Text.Json;
using Host::Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class FusionSmoke
{
    private sealed record FixtureState(string Name, bool Icon, bool FixedPresent, bool IsMaximized,
        bool ForegroundVisible, string Foreground);

    // 仅测试程序可用。双桌面时两端位于同一私有网络命名空间，使用系统 WebSocket 分帧，
    // 不访问宿主配置、用户设备或生产端口。认证与协议协商另有真实插件连接测试。
    private sealed class DesktopPeer : IAsyncDisposable
    {
        private readonly CancellationTokenSource lifetime = new(TimeSpan.FromSeconds(75));
        private readonly SemaphoreSlim serial = new(1, 1);
        private readonly string stamp = Guid.NewGuid().ToString("N");
        private Process? fixture;
        private Scoped? platform;
        private WindowCatalog? catalog;
        private nint editor, fixedHandle;
        private bool icon, finished, delayed;
        private TcpClient? link;
        private WebSocket? socket;

        public async Task StartAsync(int port)
        {
            if (port == 0)
            {
                await OpenWindows();
                return;
            }
            link = new TcpClient { NoDelay = true };
            await link.ConnectAsync(IPAddress.Loopback, port, lifetime.Token);
            socket = WebSocket.CreateFromStream(link.GetStream(), false, null, TimeSpan.FromSeconds(10));
        }

        public async Task ServeAsync()
        {
            TcpListener onlyLocal = new(IPAddress.Loopback, 0);
            try
            {
                onlyLocal.Start(1);
                Console.WriteLine("FUSION_LOOPBACK=" + ((IPEndPoint)onlyLocal.LocalEndpoint).Port);
                link = await onlyLocal.AcceptTcpClientAsync(lifetime.Token);
            }
            finally { onlyLocal.Stop(); }
            link.NoDelay = true;
            socket = WebSocket.CreateFromStream(link.GetStream(), true, null, TimeSpan.FromSeconds(10));
            await OpenWindows();
            while (!finished)
            {
                byte[] response = await Dispatch(await Receive());
                await socket.SendAsync(response.AsMemory(), WebSocketMessageType.Text, true, lifetime.Token);
            }
        }

        private async Task OpenWindows()
        {
            fixture = Launch(stamp);
            platform = new Scoped(fixture, stamp);
            await Until(() => platform.List().Any(w => w.Title == stamp + "Fixed"), "找到独立测试进程", 15000);
            await Task.Delay(250);
            IReadOnlyList<DesktopWindow> children = platform.List();
            DesktopWindow original = children.Single(w => w.Title == stamp + "Editor");
            editor = original.Handle;
            fixedHandle = children.Single(w => w.Title == stamp + "Fixed").Handle;
            Check(children.Count == 2, "筛除工具窗口和附属窗口");
            Check(IsIconic(editor), "测试目标从最小化开始");
            icon = platform.Icon(original)?.Length == 3072;
            catalog = new WindowCatalog(platform, () => !fixture.HasExited);
        }

        private async Task<byte[]> Receive()
        {
            byte[] buffer = new byte[512 * 1024];
            int used = 0;
            while (used < buffer.Length)
            {
                ValueWebSocketReceiveResult result = await socket!.ReceiveAsync(buffer.AsMemory(used), lifetime.Token);
                if (result.MessageType != WebSocketMessageType.Text) throw new IOException("窗口测试连接关闭");
                used += result.Count;
                if (result.EndOfMessage) return buffer[..used];
            }
            throw new IOException("测试消息过长");
        }

        public async Task<byte[]> Exchange(byte[] request)
        {
            await serial.WaitAsync(lifetime.Token);
            try
            {
                if (socket == null) return await Dispatch(request);
                await socket.SendAsync(request.AsMemory(), WebSocketMessageType.Text, true, lifetime.Token);
                return await Receive();
            }
            finally { serial.Release(); }
        }

        public async Task<FixtureState> State(Step action = 0)
        {
            byte[] command = JsonSerializer.SerializeToUtf8Bytes(new { type = "probe", action = (int)action });
            return JsonSerializer.Deserialize<FixtureState>(await Exchange(command))!;
        }

        private async Task<byte[]> Dispatch(byte[] request)
        {
            using JsonDocument json = JsonDocument.Parse(request);
            if (json.RootElement.GetProperty("type").GetString() == "probe")
            {
                Step action = (Step)json.RootElement.GetProperty("action").GetInt32();
                if (action != 0)
                {
                    if (!Enum.IsDefined(action) || action == Step.SlowRestore) throw new InvalidDataException("测试动作无效");
                    if (action == Step.Exit) finished = true;
                    else SendStep(fixedHandle, fixture!, action);
                }
                switch (action)
                {
                    case Step.Rename:
                        await Until(() => platform!.List().Any(w => w.Title == stamp + "Saved"), "实际应用改名");
                        break;
                    case Step.OpenModal:
                        await Until(() => !IsWindowEnabled(editor) && IsWindow(GetLastActivePopup(editor)) &&
                            GetLastActivePopup(editor) != editor && GetForegroundWindow() == GetLastActivePopup(editor),
                            "模态框禁用主窗口");
                        Check(GetWindow(GetLastActivePopup(editor), 4) == editor && IsWindowEnabled(GetLastActivePopup(editor)),
                            "系统确认弹窗归属正确且允许交互");
                        break;
                    case Step.CloseModal:
                        await Until(() => IsWindowEnabled(editor), "关闭对话框后恢复主窗口");
                        break;
                    case Step.CloseEditor:
                        await Until(() => !IsWindow(editor), "测试应用窗口退出");
                        break;
                }
                nint active = GetForegroundWindow();
                string name = active switch
                {
                    0 => "",
                    _ when active == editor => "Editor",
                    _ when active == fixedHandle => "Fixed",
                    _ when IsWindow(editor) && active == GetLastActivePopup(editor) => "Modal",
                    _ => ""
                };
                return JsonSerializer.SerializeToUtf8Bytes(new FixtureState(stamp, icon, IsWindow(fixedHandle),
                    name != "" && IsZoomed(active), name != "" && !IsIconic(active), name));
            }

            // 使用生产目录和 DataContract 处理真实的请求字节。测试动作和窗口协议分开，
            // 生产端无法识别 probe 消息，测试连接也无法指定任意窗口句柄。
            using MemoryStream input = new(request);
            RemoteRequest wire = (RemoteRequest)new DataContractJsonSerializer(typeof(RemoteRequest)).ReadObject(input)!;
            // 第一次还原前让本轮创建的独立测试应用短时停在消息循环中，不操作任何真实业务窗口。
            if (!delayed && wire.Type == "window.activate" &&
                Environment.GetEnvironmentVariable("VD_FUSION_SLOW_RESTORE") == "1")
            {
                delayed = true;
                using EventWaitHandle signal = new(false, EventResetMode.AutoReset, "Local\\VD.Restore." + stamp);
                SendStep(fixedHandle, fixture!, Step.SlowRestore);
                Check(await Task.Run(() => signal.WaitOne(2500)), "隔离应用进入 540 毫秒的缓慢还原");
            }
            long before = Environment.TickCount64;
            RemoteReply reply = await Task.Run(() => catalog!.ExecuteAsync(wire, lifetime.Token));
            if (wire.Type == "window.activate")
                Console.WriteLine($"ACTIVATE ms={Environment.TickCount64-before} result={reply.Error ?? reply.Type}");
            using MemoryStream output = new();
            new DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(output, reply);
            return output.ToArray();
        }

        public async ValueTask DisposeAsync()
        {
            lifetime.Cancel();
            socket?.Dispose();
            link?.Dispose();
            lifetime.Dispose();
            serial.Dispose();
            if (fixture == null) return;
            using Process child = fixture;
            if (!child.HasExited && IsWindow(fixedHandle)) SendStep(fixedHandle, child, Step.Exit);
            if (child.HasExited) return;
            try { await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(4)); }
            catch (TimeoutException) { if (!child.HasExited) child.Kill(); }
        }
    }
}
