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
        string tokenPath = Path.Combine(root, "local-token.txt");
        File.WriteAllText(tokenPath, Token);
        using ManagementServer server = new ManagementServer(config, manager, tokenPath);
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
        using (HttpResponseMessage response = await client.GetAsync("plugins")) check(response.IsSuccessStatusCode, "真实回环本机查询免令牌");
        using (HttpResponseMessage response = await client.PostAsync("local-token", null))
        {
            using JsonDocument json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            check(response.IsSuccessStatusCode && response.Headers.CacheControl!.NoStore && json.RootElement.GetProperty("token").GetString() == Token, "本机主动读取现有令牌并禁止缓存");
        }
        using (HttpResponseMessage response = await client.GetAsync("local-token")) check(response.StatusCode == HttpStatusCode.MethodNotAllowed, "令牌不允许 GET 读取");
        string longToken = new string('q', 1024);
        config.TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(longToken)); File.WriteAllText(tokenPath, longToken);
        using (HttpResponseMessage response = await client.PostAsync("local-token", null))
        {
            using JsonDocument json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            check(response.IsSuccessStatusCode && json.RootElement.GetProperty("token").GetString() == longToken, "本机查看用户长令牌不截断");
        }
        config.TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(Token)); File.WriteAllText(tokenPath, Token);
        client.DefaultRequestHeaders.Add("Origin", "http://evil.example");
        client.DefaultRequestHeaders.Add("X-Forwarded-For", "127.0.0.1");
        using (HttpResponseMessage response = await client.GetAsync("plugins")) check(response.StatusCode == HttpStatusCode.Unauthorized, "外部网页及伪造转发头不能免令牌");
        using (HttpResponseMessage response = await client.PostAsync("local-token", null)) check(response.StatusCode == HttpStatusCode.Forbidden, "外部来源不能读取令牌");
        client.DefaultRequestHeaders.Remove("Origin");
        client.DefaultRequestHeaders.Remove("X-Forwarded-For");
        File.WriteAllText(tokenPath, "mismatch");
        using (HttpResponseMessage response = await client.PostAsync("local-token", null)) check(response.StatusCode == HttpStatusCode.NotFound, "文件与摘要不符不泄露令牌");
        File.WriteAllText(tokenPath, Token);
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/plugins")) check(response.StatusCode == HttpStatusCode.NotFound, "网页命名空间不暴露其他 API");
        using (HttpResponseMessage response = await client.GetAsync("/web/plugin-dashboard/?token=" + Token)) check(response.StatusCode == HttpStatusCode.BadRequest, "本机仍禁止查询参数令牌");
        using (HttpResponseMessage response = await client.PostAsync("/web/plugin-dashboard/", null)) check(response.StatusCode == HttpStatusCode.NotFound, "静态公开能力仅限 GET");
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
            // 两个实际监听入口分别验证本机免令牌与 LAN 令牌登录，不在浏览器模拟授权。
            IPAddress lan = System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces()
                .SelectMany(item => item.GetIPProperties().UnicastAddresses).Select(item => item.Address)
                .First(item => item.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(item));
            Uri local = new Uri(config.Prefix);
            config.Prefix = "http://" + lan + ":" + local.Port + "/";
            config.AllowLanHttp = true;
            string tokenPath = Path.Combine(root, "admin-token.txt");
            File.WriteAllText(tokenPath, Token);
            using ManagementServer server = new ManagementServer(config, manager, tokenPath);
            server.Start();
            Console.WriteLine(JsonSerializer.Serialize(new { url = config.Prefix, localUrl = local.AbsoluteUri, token = Token }));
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
