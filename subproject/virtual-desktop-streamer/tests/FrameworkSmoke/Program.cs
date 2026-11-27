using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;

internal static class Program
{
    private static int Main(string[] args)
    {
        string root = Path.Combine(Path.GetTempPath(), "aasc-framework-smoke-" + Guid.NewGuid().ToString("N"));
        try
        {
            if (args.Length < 2 || args.Length > 3) throw new ArgumentException("需要诊断插件、网页插件及可选媒体插件 DLL 路径");
            byte[] dll = File.ReadAllBytes(args[0]);
            using (PluginManager manager = new PluginManager(root))
            {
                manager.Upload("diagnostics", dll, Storage.Hash(dll), dll.Length);
                manager.Enable("diagnostics");
                if (!manager.List().Single().Running) throw new Exception("独立域未启动");
            }
            using (PluginManager manager = new PluginManager(root))
            {
                manager.Restore();
                if (!manager.List().Single().Running) throw new Exception("重启恢复失败");
                manager.Disable("diagnostics");
                if (manager.List().Single().Running || manager.List().Single().Enabled) throw new Exception("停用失败");
                // 验证影子复制及域卸载没有保留原 DLL 文件锁。
                manager.Upload("diagnostics", dll, Storage.Hash(dll), dll.Length);
            }
            string[] log = File.ReadAllLines(Path.Combine(root, "data", "diagnostics", "lifecycle.log"));
            if (log.Length != 4 || !log[0].Contains("Start") || !log[1].Contains("Stop") ||
                !log[2].Contains("Start") || !log[3].Contains("Stop")) throw new Exception("真实插件生命周期不匹配");
            byte[] dashboard = File.ReadAllBytes(args[1]);
            TcpListener reservation = new TcpListener(IPAddress.Loopback, 0);
            reservation.Start();
            int port = ((IPEndPoint)reservation.LocalEndpoint).Port;
            reservation.Stop();
            string token = new string('d', 64);
            HostConfig config = new HostConfig { Enabled = true, Prefix = "http://127.0.0.1:" + port + "/", TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(token)) };
            using (PluginManager manager = new PluginManager(root))
            using (ManagementServer server = new ManagementServer(config, manager))
            using (WebClient client = new WebClient { Encoding = Encoding.UTF8 })
            {
                manager.Upload("plugin-dashboard", dashboard, Storage.Hash(dashboard), dashboard.Length);
                manager.Enable("plugin-dashboard");
                server.Start();
                if (!client.DownloadString(config.Prefix).Contains("插件运行状态")) throw new Exception("真实域网页未返回");
                if (!client.DownloadString(config.Prefix + "plugins").Contains("plugin.list")) throw new Exception("真实本机应免令牌");
                client.Headers["Origin"] = "http://outside.example";
                // 真实 Framework 的受限响应头行为与 Linux .NET 不同，必须实机覆盖。
                foreach (bool wrongToken in new[] { false, true })
                {
                    if (wrongToken) client.Headers[HttpRequestHeader.Authorization] = "Bearer " + new string('x', 64);
                    bool unauthorized = false;
                    try { client.DownloadString(config.Prefix + "plugins"); }
                    catch (WebException ex)
                    {
                        using (HttpWebResponse response = (HttpWebResponse)ex.Response)
                            unauthorized = response.StatusCode == HttpStatusCode.Unauthorized && response.Headers["WWW-Authenticate"] == "Bearer";
                    }
                    if (!unauthorized) throw new Exception("未登录或错误令牌应返回 Bearer 401");
                }
                client.Headers[HttpRequestHeader.Authorization] = "Bearer " + token;
                if (!client.DownloadString(config.Prefix + "plugins").Contains("\"installed\":true")) throw new Exception("认证插件状态未返回");
                manager.Disable("plugin-dashboard");
                bool missing = false;
                try { client.DownloadString(config.Prefix + "web/plugin-dashboard/"); }
                catch (WebException ex) { missing = (ex.Response as HttpWebResponse)?.StatusCode == HttpStatusCode.NotFound; }
                if (!missing) throw new Exception("停用后网页未撤销");
                manager.Upload("plugin-dashboard", dashboard, Storage.Hash(dashboard), dashboard.Length);
                manager.Enable("plugin-dashboard");
            }
            using (PluginManager manager = new PluginManager(root))
            {
                manager.Restore();
                if (manager.GetPage("plugin-dashboard", "/")?.Content.Contains("插件运行状态") != true) throw new Exception("网页重启恢复失败");
                manager.Disable("plugin-dashboard");
            }
            Console.WriteLine("通过：真实 AppDomain 加载、Start/Stop、重启恢复、停用及 DLL 替换。");
            Console.WriteLine("通过：真实域网页序列化、HTTP 根入口、未登录/错误令牌 401、认证状态、停用撤销、DLL 替换及重启恢复。");
            if (args.Length == 3) MediaBridge(root, args[2]);
            return 0;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }

    private static void MediaBridge(string root, string pluginPath)
    {
        string token = new string('f', 64);
        HostConfig config = new HostConfig { Enabled = true, TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(token)) };
        FrameworkBackend backend = new FrameworkBackend();
        using (HostMediaHub hub = new HostMediaHub(backend, config))
        using (PluginManager manager = new PluginManager(root, () => new PluginRuntime(hub)))
        using (ClientWebSocket socket = new ClientWebSocket())
        using (CancellationTokenSource timeout = new CancellationTokenSource(15000))
        {
            byte[] dll = File.ReadAllBytes(pluginPath);
            string data = Path.Combine(root, "data", "remote-gamepad"); Directory.CreateDirectory(data);
            TcpListener reservation = new TcpListener(IPAddress.Loopback, 0); reservation.Start();
            int port = ((IPEndPoint)reservation.LocalEndpoint).Port; reservation.Stop();
            File.WriteAllText(Path.Combine(data, "remote-gamepad.json"), "{\"port\":" + port + "}");
            manager.Upload("remote-gamepad", dll, Storage.Hash(dll), dll.Length);
            manager.Enable("remote-gamepad");
            // 实际走 Host 的类型允许列表及响应头，不能仅在插件自身端口检查网页。
            reservation = new TcpListener(IPAddress.Loopback, 0); reservation.Start();
            config.Prefix = "http://127.0.0.1:" + ((IPEndPoint)reservation.LocalEndpoint).Port + "/"; reservation.Stop();
            using ManagementServer management = new ManagementServer(config, manager);
            management.Start();
            using (WebClient page = new WebClient { Encoding = Encoding.UTF8 })
            {
                if (!page.DownloadString(config.Prefix + "web/remote-gamepad/").Contains("session.authenticate") ||
                    page.ResponseHeaders["Content-Security-Policy"]?.Contains("ws://127.0.0.1:*") != true) throw new Exception("媒体管理路由或跨端口策略异常");
            }
            socket.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/session"), timeout.Token).GetAwaiter().GetResult();
            void Send(string text) => socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(text)), WebSocketMessageType.Text, true, timeout.Token).GetAwaiter().GetResult();
            string Receive()
            {
                byte[] bytes = new byte[4096];
                WebSocketReceiveResult result = socket.ReceiveAsync(new ArraySegment<byte>(bytes), timeout.Token).GetAwaiter().GetResult();
                return Encoding.UTF8.GetString(bytes, 0, result.Count);
            }
            Send("{\"type\":\"session.authenticate\",\"token\":\"" + token + "\"}");
            if (!Receive().Contains("session.ready")) throw new Exception("跨域认证失败");
            Send("{\"type\":\"input.send\",\"kind\":\"KeyDown\",\"code\":124}");
            if (!Receive().Contains("input.accepted") || backend.Inputs != 1) throw new Exception("输入未到达主域后端");
            Send("{\"type\":\"input.send\",\"kind\":\"Gamepad\",\"buttons\":4096,\"leftTrigger\":33,\"rightTrigger\":66,\"leftX\":12345,\"leftY\":-12345,\"rightX\":2345,\"rightY\":-2345}");
            if (!Receive().Contains("input.accepted") || backend.Last?.Buttons != 4096 || backend.Last.LeftTrigger != 33 || backend.Last.RightTrigger != 66 || backend.Last.LeftX != 12345 || backend.Last.LeftY != -12345 || backend.Last.RightX != 2345 || backend.Last.RightY != -2345)
                throw new Exception("跨域手柄输入字段丢失");
            Send("{\"type\":\"audio.start\"}");
            if (!Receive().Contains("48000")) throw new Exception("音频格式未跨域返回");
            backend.Emit();
            byte[] pcm = new byte[4096];
            WebSocketReceiveResult audio = socket.ReceiveAsync(new ArraySegment<byte>(pcm), timeout.Token).GetAwaiter().GetResult();
            if (audio.MessageType != WebSocketMessageType.Binary || audio.Count != 4 || pcm[0] != 1) throw new Exception("主域音频未通过插件域发送");
            manager.Disable("remote-gamepad");
            if (backend.Releases != 1 || backend.Stops != 1) throw new Exception("卸载插件未归还主域资源");
            manager.Upload("remote-gamepad", dll, Storage.Hash(dll), dll.Length);
            Console.WriteLine("通过：真实 AppDomain 的主域服务代理、认证、输入 DTO、PCM 数据、运行中停用释放及 DLL 替换。");
        }
    }
    private sealed class FrameworkBackend : IHostMediaBackend
    {
        public event Action? Revoked { add { } remove { } }
        public int Inputs, Releases, Stops;
        public HostInputCommand? Last;
        private Action<byte[], int, int>? sink;
        public HostMediaCapabilities GetCapabilities() => new HostMediaCapabilities { Audio = true, Input = true, Gamepad = true };
        public void StartAudio(Action<byte[], int, int> publish) { sink = publish; }
        public void StopAudio() { Stops++; sink = null; }
        public void Emit() => sink?.Invoke(new byte[] { 1, 2, 3, 4 }, 0, 4);
        public void SendInput(HostInputCommand command) { Inputs++; Last = command; }
        public void ReleaseInput() { Releases++; }
        public void Dispose() { }
    }
}
