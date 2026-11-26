using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Aasc.Streamer.Plugin.Host;

internal static class Program
{
    private static int Main(string[] args)
    {
        string root = Path.Combine(Path.GetTempPath(), "aasc-framework-smoke-" + Guid.NewGuid().ToString("N"));
        try
        {
            if (args.Length != 2) throw new ArgumentException("需要诊断插件及网页插件 DLL 路径");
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
            return 0;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }
}
