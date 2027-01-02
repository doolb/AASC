using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;
using Mono.Cecil;
using StreamerPatch;

if (args.SequenceEqual(new[] { "--serve-dashboard" }))
{
    await DashboardChecks.ServeAsync();
    return 0;
}

string root = Path.Combine(Path.GetTempPath(), "aasc-streamer-test-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(root);
int passed = 0;
void Check(bool condition, string name)
{
    if (!condition) throw new Exception("失败：" + name);
    passed++;
    Console.WriteLine("通过：" + name);
}
void Reject(Action action, string name)
{
    bool rejected = false;
    try { action(); } catch (Exception) { rejected = true; }
    Check(rejected, name);
}

// 探针依赖 Assembly.Location 查找同目录宿主。保留真实文件路径，并让 Windows 在清理临时目录前释放 DLL。
[MethodImpl(MethodImplOptions.NoInlining)]
static WeakReference RunHookProbe(string path)
{
    var context = new AssemblyLoadContext("StreamerHookProbe", isCollectible: true);
    try
    {
        context.LoadFromAssemblyPath(path).GetType("Test.Probe")!.GetMethod(PatchEngine.HookName)!.Invoke(null, null);
        return new WeakReference(context);
    }
    finally { context.Unload(); }
}

try
{
    if(args.SequenceEqual(new[]{"--rtc-fixture"})){
        if(!Console.IsInputRedirected||!Console.IsOutputRedirected)throw new InvalidOperationException("媒体夹具仅供自动测试管道");
        await MediaChecks.ServeRtc(root);
        return 0;
    }
    if(args.SequenceEqual(new[]{"--file-fixture"})){
        if(!Console.IsInputRedirected||!Console.IsOutputRedirected)throw new InvalidOperationException("文件夹具仅供自动测试管道");
        await MediaChecks.ServeFiles(root);
        return 0;
    }
    FrameSequenceChecks.Run(Check);
    EncoderConfigurationChecks.Run(Check);
    RelayGrantAndControlChecks.Run(root, Check);
    OriginalGatewayChecks.Run(root,Check);
    await OriginalProtocolBridgeChecks.Run(Check);
    LanDeviceHintChecks.Run(Check);
    OfficeChecks.Run(Check);
    OfficeCompressionChecks.Run(Check);
    OfficeYuvChecks.Run(Check);
    OfficeClearRfxChecks.Run(Check);
    await OfficeSendChecks.RunAsync(Check);
    await DirectVideoChecks.Run(Check,Path.Combine(root,"direct-video"));
    // 仅根目录与祖先联接被规范化；根目录内上传文件的链接仍由原检查拒绝。
    string actualRoot = Path.Combine(root, "actual-root");
    Directory.CreateDirectory(actualRoot);
    string rootLink = Path.Combine(root, "root-link");
    if (OperatingSystem.IsWindows())
    {
        using var junction = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("cmd.exe", "/c mklink /J \"" + rootLink + "\" \"" + actualRoot + "\"") { UseShellExecute = false });
        junction!.WaitForExit();
        Check(junction.ExitCode == 0, "创建 Windows 目录联接");
    }
    else Directory.CreateSymbolicLink(rootLink, actualRoot);
    try
    {
        string canonical = Storage.ResolveRoot(actualRoot);
        Check(Storage.ResolveRoot(rootLink) == canonical, "插件根目录联接解析为实际目录");
        string newRoot = Storage.ResolveRoot(Path.Combine(rootLink, "new", "host"));
        Check(newRoot == Path.Combine(canonical, "new", "host"), "联接祖先下缺失目录保持实际路径");
        Directory.CreateDirectory(newRoot);
        Check(Storage.ResolveRoot(Path.Combine(rootLink, "new", "host")) == newRoot, "已有子目录解析祖先联接");
        string testConfig = Path.Combine(newRoot, "host.json");
        Storage.Save(testConfig, Storage.Json(new HostConfig { MaxUploadBytes = 4096 }));
        Check(Storage.Read<HostConfig>(testConfig).MaxUploadBytes == 4096, "联接主目录解析后配置读写成功");
        Reject(() => Storage.ResolveRoot(testConfig), "普通文件不能用作插件主目录");
        using var linkedManager = new PluginManager(newRoot, () => new FakeRuntime());
        byte[] assembly = File.ReadAllBytes(Assembly.GetExecutingAssembly().Location);
        linkedManager.Upload("root-test", assembly, Storage.Hash(assembly), assembly.Length);
        Check(File.Exists(Path.Combine(newRoot, "plugins", "root-test.dll")), "联接主目录解析后插件上传成功");
    }
    finally { Directory.Delete(rootLink); }

    Uri localTarget = new Uri("http://127.0.0.1:38960/session");
    Check(LoopbackAccessPolicy.IsAllowed(IPAddress.Loopback, IPAddress.Loopback, localTarget, "http://127.0.0.1:38960", "same-origin"), "回环策略接受真实本机同源");
    foreach (var input in new[] {
        ("192.168.1.39", "127.0.0.1", "http://127.0.0.1:38960/session", "", ""),
        ("127.0.0.1", "192.168.1.101", "http://127.0.0.1:38960/session", "", ""),
        ("127.0.0.1", "127.0.0.1", "http://192.168.1.101:38960/session", "", ""),
        ("127.0.0.1", "127.0.0.1", "http://127.0.0.1:38960/session", "http://evil.example", ""),
        ("127.0.0.1", "127.0.0.1", "http://127.0.0.1:38960/session", "null", ""),
        ("127.0.0.1", "127.0.0.1", "http://127.0.0.1:38960/session", "http://127.0.0.1:9999", ""),
        ("127.0.0.1", "127.0.0.1", "http://127.0.0.1:38960/session", "", "cross-site") })
        Check(!LoopbackAccessPolicy.IsAllowed(IPAddress.Parse(input.Item1), IPAddress.Parse(input.Item2), new Uri(input.Item3), input.Item4, input.Item5), "回环策略拒绝远程端点/目标/来源/跨站：" + input.Item3 + " " + input.Item4 + " " + input.Item5);
    SessionSecurityChecks.Run(Check);
    await WindowCatalogChecks.RunAsync(Check);
    await VirtualMonitorChecks.RunAsync(root, Check);
    AuthenticationChecks.Run(root, Check);
    await ListenerChecks.RunAsync(root, Check);
    Net10RuntimeChecks.Run(root, Check);
    await DashboardChecks.RunAsync(root, Check);
    await MediaChecks.RunAsync(root, Check);
    await NativeInputMergeChecks.Run(Check);
    string token = new string('a', 64);
    HostConfig config = new HostConfig { Enabled = true, TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(token)) };
    config.Validate();
    Check(config.Authenticate("Bearer " + token), "正确令牌认证");
    Check(!config.Authenticate("Bearer " + new string('b', 64)), "错误令牌拒绝");
    Check(!config.Authenticate(null) && !config.Authenticate("Bearer " + new string('a', 1000)), "缺失及摘要不匹配的令牌拒绝");
    foreach (string prefix in new[] { "http://192.168.1.39:38890/", "http://localhost:38890/", "https://0.0.0.0:38890/", "https://+:38890/", "https://example.com:38890/?token=x" })
        Reject(() => new HostConfig { Enabled = true, Prefix = prefix, TokenSha256 = config.TokenSha256 }.Validate(), "不安全监听拒绝：" + prefix);
    new HostConfig { Enabled = true, Prefix = "https://192.168.1.39:38890/", TokenSha256 = config.TokenSha256 }.Validate();
    Check(true, "显式 HTTPS 配置接受");
    foreach (string host in new[] { "10.0.0.1", "10.255.255.254", "172.16.0.1", "172.31.255.254", "192.168.1.101" })
    {
        HostConfig lan = new HostConfig { Enabled = true, Prefix = "http://" + host + ":38890/", AllowLanHttp = true, TokenSha256 = config.TokenSha256 };
        Check(lan.GetPrefixes().SequenceEqual(new[] { lan.Prefix, "http://127.0.0.1:38890/" }), "显式局域网 HTTP 接受并保留本机入口：" + host);
    }
    foreach (string host in new[] { "172.15.255.255", "172.32.0.1", "192.169.0.1", "8.8.8.8", "localhost", "example.com", "0.0.0.0", "+", "[::]", "[::ffff:192.168.1.101]" })
        Reject(() => new HostConfig { Enabled = true, Prefix = "http://" + host + ":38890/", AllowLanHttp = true, TokenSha256 = config.TokenSha256 }.Validate(), "局域网开关不放行公网、域名或通配：" + host);
    foreach (string prefix in new[] { "http://127.0.0.1:38890/", "http://[::1]:38890/", "https://example.com:38890/" })
        Check(new HostConfig { Enabled = true, Prefix = prefix, TokenSha256 = config.TokenSha256 }.GetPrefixes().SequenceEqual(new[] { prefix }), "旧回环和 HTTPS 监听清单保持：" + prefix);
    string legacyConfig = Path.Combine(root, "legacy-host.json");
    File.WriteAllText(legacyConfig, "{\"enabled\":true,\"prefix\":\"http://127.0.0.1:38890/\",\"tokenSha256\":\"" + config.TokenSha256 + "\",\"maxUploadBytes\":16777216}");
    HostConfig legacy = Storage.Read<HostConfig>(legacyConfig);
    legacy.Validate();
    Check(!legacy.AllowLanHttp, "旧配置缺少 allowLanHttp 时默认关闭");
    byte[] dll = File.ReadAllBytes(Assembly.GetExecutingAssembly().Location);
    string hash = Storage.Hash(dll);
    string storage = Path.Combine(root, "manager");
    FakeRuntime runtime = new FakeRuntime();
    using (PluginManager manager = new PluginManager(storage, () => runtime))
    {
        Reject(() => manager.Upload("../escape", dll, hash, dll.Length), "路径穿越拒绝");
        Reject(() => manager.Upload("test", dll, new string('0', 64), dll.Length), "哈希不匹配拒绝");
        Reject(() => manager.Upload("test", dll, hash, 1), "超限文件拒绝");
        Reject(() => manager.Upload("test", new byte[] { 1, 2 }, Storage.Hash(new byte[] { 1, 2 }), 10), "非托管 DLL 拒绝");
        manager.Upload("test", dll, hash, dll.Length);
        manager.Enable("test");
        manager.Enable("test");
        Check(runtime.Starts == 1 && manager.List().Single().Running && manager.List().Single().Enabled, "启用幂等及权威状态");
        Check(Storage.Read<PluginState>(Path.Combine(storage, "enabled.json")).Enabled.SequenceEqual(new[] { "test" }), "启用状态持久化");
        Reject(() => manager.Upload("test", dll, hash, dll.Length), "运行中插件禁止覆盖");
    }
    Check(runtime.Stops == 1, "退出时释放运行实例且保留启用清单");
    FakeRuntime restored = new FakeRuntime();
    using (PluginManager manager = new PluginManager(storage, () => restored))
    {
        manager.Restore();
        manager.Restore();
        Check(restored.Starts == 1 && manager.List().Single().Running, "重启恢复幂等");
        manager.Disable("test");
        Check(restored.Stops == 1 && !manager.List().Single().Enabled && !manager.List().Single().Running, "停用并持久化清单");
    }
    using (PluginManager manager = new PluginManager(storage, () => new FakeRuntime()))
    {
        manager.Restore();
        Check(!manager.List().Single().Running, "停用状态跨重启保留");
    }
    FakeRuntime broken = new FakeRuntime { ThrowStart = true };
    using (PluginManager manager = new PluginManager(storage, () => broken))
    {
        Reject(() => manager.Enable("test"), "插件 Start 异常返回失败");
        Check(broken.Stops == 1 && !manager.List().Single().Enabled && !manager.List().Single().Running, "启动失败释放实例且不持久化启用");
    }
    FakeRuntime sticky = new FakeRuntime { ThrowStop = true };
    using (PluginManager manager = new PluginManager(storage, () => sticky))
    {
        manager.Enable("test");
        Reject(() => manager.Disable("test"), "卸载失败返回错误");
        Check(manager.List().Single().Running && !manager.List().Single().Enabled && manager.List().Single().Error == "unload_failed", "卸载失败保留运行引用和错误状态");
        Reject(() => manager.Enable("test"), "清理失败的实例禁止重复启用");
        sticky.ThrowStop = false;
        manager.Disable("test");
        Check(!manager.List().Single().Running, "可以重试停用失败实例");
    }
    string rollback = Path.Combine(root, "rollback");
    FakeRuntime rolledBack = new FakeRuntime();
    using (PluginManager manager = new PluginManager(rollback, () => rolledBack))
    {
        manager.Upload("test", dll, hash, dll.Length);
        Directory.CreateDirectory(Path.Combine(rollback, "enabled.json"));
        Reject(() => manager.Enable("test"), "持久化失败返回错误");
        Check(rolledBack.Stops == 1 && !manager.List().Single().Running, "持久化失败回滚运行实例");
    }
    if (!OperatingSystem.IsWindows())
    {
        string link = Path.Combine(storage, "plugins", "linked.dll");
        File.CreateSymbolicLink(link, Assembly.GetExecutingAssembly().Location);
        using PluginManager manager = new PluginManager(storage, () => new FakeRuntime());
        Reject(() => manager.Upload("linked", dll, hash, dll.Length), "上传拒绝符号链接");
    }

    // 使用实际 HTTP 请求覆盖认证、上传和管理流程；只替换生产的 AppDomain 生命周期。
    TcpListener reservation = new TcpListener(IPAddress.Loopback, 0);
    reservation.Start();
    int port = ((IPEndPoint)reservation.LocalEndpoint).Port;
    reservation.Stop();
    config.Prefix = "http://127.0.0.1:" + port + "/";
    using (PluginManager manager = new PluginManager(Path.Combine(root, "http"), () => new FakeRuntime()))
    using (ManagementServer server = new ManagementServer(config, manager))
    using (HttpClient client = new HttpClient { BaseAddress = new Uri(config.Prefix), Timeout = TimeSpan.FromSeconds(10) })
    {
        server.Start();
        using (HttpResponseMessage response = await client.GetAsync("plugins")) Check(response.IsSuccessStatusCode, "HTTP 回环查询免令牌");
        client.DefaultRequestHeaders.Add("Origin", "http://outside.example");
        using (HttpResponseMessage response = await client.GetAsync("plugins")) Check(response.StatusCode == HttpStatusCode.Unauthorized, "HTTP 外部来源未认证请求 401");
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using (HttpResponseMessage response = await client.GetAsync("plugins")) Check(response.IsSuccessStatusCode, "HTTP 认证查询");
        async Task<HttpResponseMessage> Upload(string expected)
        {
            HttpRequestMessage request = new HttpRequestMessage(HttpMethod.Put, "plugins/example");
            request.Headers.Add("X-Content-SHA256", expected);
            request.Content = new ByteArrayContent(dll);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            return await client.SendAsync(request);
        }
        using (HttpResponseMessage response = await Upload(new string('0', 64))) Check(response.StatusCode == HttpStatusCode.BadRequest, "HTTP 错误哈希 400");
        using (HttpResponseMessage response = await Upload(hash)) Check(response.IsSuccessStatusCode, "HTTP 上传托管插件");
        using (HttpResponseMessage response = await client.PostAsync("plugins/example/enable", new StringContent("{\"type\":\"wrong\"}"))) Check(response.StatusCode == HttpStatusCode.BadRequest, "HTTP type 校验");
        using (HttpResponseMessage response = await client.PostAsync("plugins/example/enable", new StringContent("{\"type\":\"plugin.enable\"}")))
        {
            using JsonDocument state = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Check(response.IsSuccessStatusCode && state.RootElement.GetProperty("plugins")[0].GetProperty("running").GetBoolean(), "HTTP 启用返回权威运行状态");
        }
        using (HttpResponseMessage response = await Upload(hash)) Check(response.StatusCode == HttpStatusCode.Conflict, "HTTP 启用中覆盖 409");
        using (HttpResponseMessage response = await client.PostAsync("plugins/example/disable", new StringContent("{\"type\":\"plugin.disable\"}"))) Check(response.IsSuccessStatusCode && !manager.List().Single().Running, "HTTP 停用");
    }

    string wrong = Path.Combine(root, "wrong.exe");
    File.WriteAllBytes(wrong, dll);
    // 指定隔离构建目录时，用同一次构建的宿主做真实补丁自测，避免误读工作区里的历史 DLL。
    static string HostDirectory(string target) =>
        Environment.GetEnvironmentVariable("ArtifactsPath") is { Length: > 0 } artifacts
            ? Path.GetFullPath(Path.Combine(artifacts, "bin", "Plugin.Host", "release_" + target))
            : Path.GetFullPath("src/Plugin.Host/bin/Release/" + target);
    string hostDirectory = HostDirectory("net471");
    Reject(() => PatchEngine.Patch(wrong, hostDirectory, Path.Combine(root, "bad-patch")), "补丁拒绝未知输入哈希");
    Check(!Directory.Exists(Path.Combine(root, "bad-patch")), "拒绝后不产生输出");
    using (dnlib.DotNet.ModuleDefUser probe = new dnlib.DotNet.ModuleDefUser("HookProbe") { Kind = dnlib.DotNet.ModuleKind.Dll })
    {
        dnlib.DotNet.AssemblyDefUser assembly = new dnlib.DotNet.AssemblyDefUser("HookProbe", new Version(1, 0));
        assembly.Modules.Add(probe);
        dnlib.DotNet.TypeDefUser probeType = new dnlib.DotNet.TypeDefUser("Test", "Probe", probe.CorLibTypes.Object.TypeDefOrRef)
            { Attributes = dnlib.DotNet.TypeAttributes.Public | dnlib.DotNet.TypeAttributes.Class };
        probe.Types.Add(probeType);
        probeType.Methods.Add(TokenPreservingWriter.CreateHook(probe));
        string probeFile = Path.Combine(root, "probe.dll");
        probe.Write(probeFile);
        var probeContext = RunHookProbe(probeFile);
        Check(true, "实际执行引导 IL：宿主缺失时捕获异常并返回");
        for (int attempt = 0; attempt < 8 && probeContext.IsAlive; attempt++)
        {
            GC.Collect();
            GC.WaitForPendingFinalizers();
        }
        Check(!probeContext.IsAlive, "真实引导探针执行后释放文件映射");
        dnlib.DotNet.MethodDefUser shifted = new dnlib.DotNet.MethodDefUser("RenumberProbe", dnlib.DotNet.MethodSig.CreateStatic(probe.CorLibTypes.Void),
            dnlib.DotNet.MethodImplAttributes.IL, dnlib.DotNet.MethodAttributes.Public | dnlib.DotNet.MethodAttributes.Static)
            { Body = new dnlib.DotNet.Emit.CilBody() };
        shifted.Body.Instructions.Add(dnlib.DotNet.Emit.Instruction.Create(dnlib.DotNet.Emit.OpCodes.Ret));
        probeType.Methods.Insert(0, shifted);
        string shiftedFile = Path.Combine(root, "shifted-probe.dll");
        probe.Write(shiftedFile);
        Reject(() => TokenPreservingWriter.ValidateMetadata(probeFile, shiftedFile), "元数据审计拒绝原方法编号位移");
    }
    if (args.Length == 1)
    {
        string source = Path.GetFullPath(args[0]);
        string before = PatchEngine.Hash(source);
        string patched = Path.Combine(root, "patched");
        PatchEngine.Patch(source, hostDirectory, patched);
        Check(PatchEngine.Hash(source) == before, "真实 EXE 输入原件哈希不变");
        Check(TokenPreservingWriter.ValidateMetadata(source, Path.Combine(patched, "VirtualDesktop.Streamer.exe")) > 144197, "全量原元数据身份字段及堆偏移保持不变");
        string repeated = Path.Combine(root, "repeated");
        PatchEngine.Patch(source, hostDirectory, repeated);
        Check(PatchEngine.Hash(Path.Combine(patched, "VirtualDesktop.Streamer.exe")) == PatchEngine.Hash(Path.Combine(repeated, "VirtualDesktop.Streamer.exe")), "相同输入重复生成的 EXE 哈希一致");
        string mediaPatched = Path.Combine(root, "media-patched");
        PatchEngine.Patch(source, hostDirectory, mediaPatched, true);
        Check(TokenPreservingWriter.ValidateMetadata(source, Path.Combine(mediaPatched, "VirtualDesktop.Streamer.exe")) > 441000, "媒体补丁完整保留原元数据编号、堆偏移和成员区间");
        using (AssemblyDefinition mediaAssembly = AssemblyDefinition.ReadAssembly(Path.Combine(mediaPatched, "VirtualDesktop.Streamer.exe")))
        {
            EncoderConfigurationChecks.CheckGeneratedProxy(mediaAssembly.MainModule, Check);
            Check(mediaAssembly.MainModule.GetType(MediaHooks.TypeName).Methods.All(method => method.Body.ExceptionHandlers.Count == 1), "媒体跨域回调均有异常保护");
            Check(!mediaAssembly.MainModule.AssemblyReferences.Any(reference => reference.Name == "Aasc.Streamer.Plugin.Host"), "媒体桥接通过委托连接，不硬引用宿主");
        }
        using (AssemblyDefinition result = AssemblyDefinition.ReadAssembly(Path.Combine(patched, "VirtualDesktop.Streamer.exe")))
        {
            Mono.Cecil.MethodDefinition startup = result.MainModule.GetType("VirtualDesktop.Streamer.App").Methods.Single(method => method.Name == "OnStartup");
            Mono.Cecil.Cil.Instruction hookCall = startup.Body.Instructions.Single(instruction => instruction.Operand is MethodReference method && method.Name == PatchEngine.HookName);
            Check(hookCall.Previous.Operand is MethodReference anchor && anchor.DeclaringType.FullName == "VirtualDesktop.Streamer.StreamerManager", "真实 EXE 正常初始化成功后接入宿主，提前退出路径不启动插件");
            Check(!result.MainModule.AssemblyReferences.Any(reference => reference.Name == "Aasc.Streamer.Plugin.Host"), "宿主使用延迟反射加载");
        }
        Reject(() => PatchEngine.Patch(source, hostDirectory, patched), "补丁拒绝已有输出目录");
        Reject(() => PatchEngine.Patch(Path.Combine(patched, "VirtualDesktop.Streamer.exe"), hostDirectory, Path.Combine(root, "twice")), "补丁拒绝重复修改副本");
        Reject(() => PatchEngine.Patch(source, HostDirectory("net10.0"), Path.Combine(root, "wrong-host")), "补丁拒绝不兼容的 .NET 10 宿主");
    }
    else Console.WriteLine("未指定原始 EXE：跳过真实二进制补丁；可用 npm test -- <EXE> 补测。");
    Console.WriteLine("共通过 " + passed + " 项检查；生产 AppDomain 和 Windows Streamer 行为仍需实机验证。");
    return 0;
}
catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
finally { Directory.Delete(root, true); }

sealed class FakeRuntime : IPluginRuntime
{
    public int Starts;
    public int Stops;
    public bool ThrowStart;
    public bool ThrowStop;
    public void Start(string path, PluginContext context)
    {
        Starts++;
        if (ThrowStart) throw new InvalidOperationException("模拟插件错误");
        if (context.ApiVersion != 1 || !Directory.Exists(context.DataDirectory)) throw new Exception("插件上下文无效");
    }
    public void Dispose()
    {
        Stops++;
        if (ThrowStop) throw new InvalidOperationException("模拟卸载失败");
    }
}
