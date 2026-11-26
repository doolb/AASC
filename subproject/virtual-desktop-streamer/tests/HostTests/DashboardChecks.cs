using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Dashboard;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;

internal static class DashboardChecks
{
    private const string Token = "dashboard-test-token-00000000000000000000";

    private static HostConfig Config()
    {
        using TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        return new HostConfig { Enabled = true, Prefix = "http://127.0.0.1:" + port + "/",
            TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(Token)) };
    }

    private static void Install(PluginManager manager)
    {
        byte[] bytes = File.ReadAllBytes(typeof(DashboardPlugin).Assembly.Location);
        manager.Upload("plugin-dashboard", bytes, Storage.Hash(bytes), bytes.Length);
        manager.Enable("plugin-dashboard");
    }

    public static async Task RunAsync(string root, Action<bool, string> check)
    {
        HostConfig config = Config();
        DashboardRuntime runtime = new DashboardRuntime();
        using PluginManager manager = new PluginManager(Path.Combine(root, "web"), () => runtime);
        Install(manager);
        check(manager.List().Single().Installed, "网页插件已安装状态独立返回");
        using ManagementServer server = new ManagementServer(config, manager);
        using HttpClient client = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false }) { BaseAddress = new Uri(config.Prefix) };
        server.Start();
        using (HttpResponseMessage response = await client.GetAsync("/"))
            check(response.StatusCode == HttpStatusCode.Redirect && response.Headers.Location!.ToString() == "/web/plugin-dashboard/", "根入口跳转插件页面");
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/"))
        {
            string html = await response.Content.ReadAsStringAsync();
            check(response.IsSuccessStatusCode && html.Contains("插件运行状态") && response.Content.Headers.ContentType!.MediaType == "text/html", "未登录可读取静态登录页面");
            check(response.Headers.CacheControl!.NoStore && response.Headers.GetValues("X-Frame-Options").Single() == "DENY" &&
                response.Headers.GetValues("Content-Security-Policy").Single().Contains("connect-src 'self'"), "页面安全响应头");
            string policy = response.Headers.GetValues("Content-Security-Policy").Single();
            check(policy.Contains("connect-src 'self' ws://127.0.0.1:*;") && !policy.Contains("ws://*:"), "插件网页允许同机独立媒体端口，禁止任意主机连接");
        }
        using (HttpResponseMessage response = await client.GetAsync("plugins")) check(response.StatusCode == HttpStatusCode.Unauthorized, "公开页面不放行数据接口");
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/plugins")) check(response.StatusCode == HttpStatusCode.NotFound, "网页命名空间不暴露其他 API");
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/?token=" + Token)) check(response.StatusCode == HttpStatusCode.Unauthorized, "查询参数令牌不通过认证");
        using (HttpResponseMessage response = await client.PostAsync("/web/plugin-dashboard/", null)) check(response.StatusCode == HttpStatusCode.Unauthorized, "静态公开能力仅限 GET");
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", Token);
        using (HttpResponseMessage response = await client.GetAsync("plugins"))
        {
            using JsonDocument json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            check(json.RootElement.GetProperty("plugins")[0].GetProperty("installed").GetBoolean(), "认证 API 返回 installed 字段");
        }
        runtime.Override = new PluginWebPage { ContentType = "text/html\r\nX-Test: yes", Content = "invalid" };
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/")) check(response.StatusCode == HttpStatusCode.InternalServerError, "插件不能注入响应头");
        runtime.Override = new PluginWebPage { Content = new string('中', 400000) };
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/")) check(response.StatusCode == HttpStatusCode.InternalServerError, "网页限制 UTF8 实际体积");
        runtime.Override = null;
        manager.Disable("plugin-dashboard");
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/")) check(response.StatusCode == HttpStatusCode.NotFound, "插件停用撤销网页路由");
        manager.Enable("plugin-dashboard");
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/")) check(response.IsSuccessStatusCode, "重新启用恢复网页路由");

        string missing = Path.Combine(root, "missing");
        Directory.CreateDirectory(missing);
        File.WriteAllBytes(Path.Combine(missing, "enabled.json"), Storage.Json(new PluginState { Enabled = new[] { "missing" } }));
        using PluginManager broken = new PluginManager(missing, () => new DashboardRuntime());
        broken.Restore();
        PluginStatus status = broken.List().Single();
        check(!status.Installed && status.Enabled && !status.Running && status.Error == "FileNotFoundException", "缺失 DLL 的安装/启用/运行/错误状态分别呈现");
    }

    // 供真实 Chromium 测试使用 HTTP Host，仅用替身代替 Windows 专属的 AppDomain。
    public static async Task ServeAsync()
    {
        string root = Path.Combine(Path.GetTempPath(), "aasc-dashboard-browser-" + Guid.NewGuid().ToString("N"));
        try
        {
            using PluginManager manager = new PluginManager(root, () => new DashboardRuntime());
            Install(manager);
            byte[] dll = File.ReadAllBytes(typeof(DashboardPlugin).Assembly.Location);
            manager.Upload("example", dll, Storage.Hash(dll), dll.Length);
            HostConfig config = Config();
            using ManagementServer server = new ManagementServer(config, manager);
            server.Start();
            Console.WriteLine(JsonSerializer.Serialize(new { url = config.Prefix, token = Token }));
            await Console.In.ReadLineAsync();
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }
}

internal sealed class DashboardRuntime : IPluginRuntime, IWebPluginRuntime
{
    private readonly DashboardPlugin plugin = new DashboardPlugin();
    public PluginWebPage? Override;
    public void Start(string path, PluginContext context) => plugin.Start(context);
    public PluginWebPage? GetPage(string path) => Override ?? plugin.GetPage(path);
    public void Dispose() => plugin.Stop();
}
