extern alias Host;

using System.Diagnostics;
using System.IO;
using System.Runtime.Serialization.Json;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using VirtualDesktopClient;
using Host::Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class FusionSmoke
{
    private static int count;
    private static void Check(bool condition, string label)
    {
        if (!condition) throw new InvalidOperationException(label);
        count++;
        Console.WriteLine("通过 " + label);
    }

    private static async Task Until(Func<bool> condition, string label, int timeout = 5000)
    {
        Stopwatch watch = Stopwatch.StartNew();
        while (!condition() && watch.ElapsedMilliseconds < timeout) await Task.Delay(35);
        Check(condition(), label);
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        if (Environment.GetEnvironmentVariable("VD_ISOLATED_FUSION_TEST") != "1")
        {
            Console.Error.WriteLine("此测试会切换前台，请在独立交互桌面中设置 VD_ISOLATED_FUSION_TEST=1。");
            return 2;
        }
        if (Environment.GetEnvironmentVariable("VD_WINDOWS_TEST_FONT") != null)
            RenderOptions.ProcessRenderMode = RenderMode.SoftwareOnly;
        Application app = new() { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        if (args is ["--fixture", string stamp] && Guid.TryParseExact(stamp, "N", out _))
        {
            app.Startup += (_, _) => CreateFixture(app, stamp);
            return app.Run();
        }
        if (args is ["--red-window" or "--blue-window", string name] && Guid.TryParseExact(name, "N", out _))
        {
            // 每个进程只建立一个普通窗口，没有所有者、置顶标志或模拟前台的操作。
            app.ShutdownMode = ShutdownMode.OnLastWindowClose;
            app.Startup += (_, _) => new Window
            {
                Title = name, Width = 420, Height = 270, ShowActivated = false,
                WindowStartupLocation = WindowStartupLocation.CenterScreen,
                Background = args[0]=="--red-window" ? Brushes.Firebrick : Brushes.RoyalBlue
            }.Show();
            return app.Run();
        }
        app.Startup += async (_, _) =>
        {
            try
            {
                Check(WindowsAppWindows.Supported, "Windows 交互桌面");
                if (args is ["--focus-interruption"])
                {
                    await TestInterruptedFocusAsync();
                    Console.WriteLine($"Windows 还原中断检查通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                if (args is ["--x11" or "--x11-direct" or "--x11-restricted", string x11Directory])
                {
                    await TestX11Async(x11Directory, args[0]);
                    Console.WriteLine($"WPF X11 融合检查通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                if (args is ["--public-office-ui" or "--public-office-fusion", string uiDirectory])
                {
                    await TestPublicCardAsync(uiDirectory, args[0] == "--public-office-fusion");
                    Console.WriteLine($"Windows 公网办公入口检查通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                if (args is ["--public-office", string directory])
                {
                    await TestOfficeAsync("", ReadPublicOffice(directory));
                    Console.WriteLine($"Windows 公网办公检查通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                if (args is ["--office", string credentialPath])
                {
                    await TestOfficeAsync(credentialPath);
                    Console.WriteLine($"Windows 办公传输检查通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                if (args is ["--burst-check"])
                {
                    await TestBurstAsync();
                    Console.WriteLine($"WPF 连续点击检查通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                if (args is ["--shell-check"])
                {
                    // 单机可独立验证 Explorer 分组和跨进程图标，不依赖远程机器或前台交接权限。
                    await TestDesktop(0, shellOnly: true);
                    Console.WriteLine($"Windows Shell 专项检查通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                if (args is ["--serve"])
                {
                    await using DesktopPeer local = new();
                    await local.ServeAsync();
                    Console.WriteLine($"窗口测试端通过 {count}");
                    app.Shutdown(0);
                    return;
                }
                int port = 0;
                if (args.Length != 0 && !(args is ["--loopback", string value] && int.TryParse(value, out port)
                    && port is >= 1024 and <= 65535)) throw new ArgumentException("不支持的参数");
                await TestDesktop(port);
                await TestBoundary();
                await TestBurstAsync();
                Console.WriteLine($"Windows 任务栏融合检查通过 {count}");
                app.Shutdown(0);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.GetBaseException());
                app.Shutdown(1);
            }
        };
        return app.Run();
    }

    // 先经过正式的桌面筛选，再缩小到本次创建的进程。即使桌面有其他应用，
    // 也不会把外部窗口返回给测试客户端，更不会向它们发送激活操作。
    private sealed class Scoped(Process process, string stamp) : IAppWindows
    {
        private readonly WindowsAppWindows real = new();
        private bool Mine(DesktopWindow row) => !process.HasExited && row.Process == process.Id &&
            row.Title.StartsWith(stamp, StringComparison.Ordinal);
        public IReadOnlyList<DesktopWindow> List() => real.List().Where(Mine).ToArray();
        public string? Icon(DesktopWindow row) => Mine(row) ? real.Icon(row) : null;
        public Task<bool> ActivateAsync(DesktopWindow row, Func<bool> valid, CancellationToken token)
        {
            if (!Mine(row)) throw new InvalidOperationException("越出测试进程");
            return real.ActivateAsync(row, () => valid() && Mine(row), token);
        }
    }

    private static TaskbarEntry[] Entries() => Application.Current.Windows.OfType<TaskbarEntry>().ToArray();
    private static nint Handle(Window window) => new WindowInteropHelper(window).Handle;

    private static async Task TestDesktop(int port, bool shellOnly = false)
    {
        await using DesktopPeer peer = new();
        await peer.StartAsync(port);
        FixtureState initial = await peer.State();
        string stamp = initial.Name;
        TaskbarFusion? client = null;
        Window player = new() { Title = "VD fusion probe", Width = 520, Height = 320, Background = Brushes.MidnightBlue };
        player.Show();
        try
        {
            bool compatibility = !shellOnly && Environment.GetEnvironmentVariable("VD_FUSION_COMPAT_LAYER") == "1";
            bool remoteIcon = initial.Icon;
            Console.WriteLine("跨进程 WM_GETICON " + remoteIcon);
            player.Activate();
            int activations = 0, lists = 0, completed = 0;
            int firstBytes = 0, lastBytes = 0;
            string? lastError = null;
            RemoteReply? last = null;
            byte[]? priorActivation = null;
            TaskCompletionSource<bool>? holdReply = null;
            bool holding = false;
            async Task Send(object request)
            {
                byte[] raw = JsonSerializer.SerializeToUtf8Bytes(request);
                using MemoryStream input = new(raw);
                RemoteRequest wire = (RemoteRequest)new DataContractJsonSerializer(typeof(RemoteRequest)).ReadObject(input)!;
                if (wire.Type == "window.activate") { priorActivation = raw; activations++; }
                byte[] output;
                try { output = await peer.Exchange(raw); }
                catch (Exception error) { Console.Error.WriteLine(error.GetBaseException()); throw; }
                using MemoryStream response = new(output);
                RemoteReply reply = (RemoteReply)new DataContractJsonSerializer(typeof(RemoteReply)).ReadObject(response)!;
                if (wire.Type == "window.list")
                {
                    lists++;
                    lastBytes = output.Length;
                    if (firstBytes == 0) firstBytes = lastBytes;
                }
                // 让真实窗口的首份回执停在路由之前，确定第二次点击发生时请求尚未完成。
                // 目录和两次激活仍走双桌面连接，不构造激活成功消息。
                if (wire.Type == "window.activate" && holdReply is { } hold)
                {
                    holdReply = null;
                    holding = true;
                    await hold.Task.WaitAsync(TimeSpan.FromSeconds(4));
                }
                last = reply;
                lastError = reply.Error;
                if (reply.Error != null) Console.WriteLine("宿主错误 " + reply.Error);
                TaskbarFusion.Route(client, JsonSerializer.Deserialize<JsonElement>(output));
            }
            async Task<bool> Prepare()
            {
                bool ready = await NativeVideoWindow.BringFusionPlayerForwardAsync(player);
                if (!ready) Console.WriteLine($"前台未确认 WPF={player.IsActive}, 前台匹配={GetForegroundWindow()==Handle(player)}, 状态={player.WindowState}");
                return ready;
            }
            client = new TaskbarFusion(Send, Prepare, () => completed++,
                text => { if (text.Length > 0) Console.WriteLine("WPF " + text); });
            client.Start();
            await Until(() => client.Count == 2, "目录创建两个真实 WPF 入口");
            TaskbarEntry Find(string suffix) => Entries().Single(w => w.Title == "[远程] " + stamp + suffix);
            TaskbarEntry entry = Find("Editor");
            TaskbarEntry fixedEntry = Find("Fixed");
            await Task.Delay(200);
            Check(activations == 0 && Entries().All(w => IsIconic(Handle(w)) && w.ShowInTaskbar), "创建最小化入口不会激活远程应用");
            Check(entry.Icon is BitmapSource { PixelWidth: 24, PixelHeight: 24 }, "入口图标具有固定大小");
            Check(WindowIcon.Read(Handle(entry))?.Length == 3072, "从已显示的本机任务栏窗口读回图标");
            Check(remoteIcon ? entry.Icon is not RenderTargetBitmap : entry.Icon is RenderTargetBitmap,
                remoteIcon ? "实际应用图标传递到客户端" : "未提供应用图标时使用本地显示器图标");
            string ButtonId(string suffix) => last!.Windows!.Single(row => row.Title == stamp + suffix).Id;
            string editorId = ButtonId("Editor"), fixedId = ButtonId("Fixed");
            bool stored = editorId != fixedId && ReadShellIdentity(Handle(entry), editorId)
                && ReadShellIdentity(Handle(fixedEntry), fixedId);
            Console.WriteLine("Shell 属性存储 " + stored);
            if (!compatibility || remoteIcon) Check(remoteIcon, "从跨进程窗口读取 24 × 24 图标");
            if (!compatibility || stored)
                Check(stored, "Windows Shell 已设置独立分组并禁止固定临时入口");
            if (shellOnly)
            {
                client.Stop(true);
                await Until(() => last?.Type == "window.released" && Entries().Length == 0, "停用释放两端映射");
                return;
            }
            async Task Next()
            {
                int before = lists;
                await Task.Delay(1550);
                client.Tick();
                await Until(() => lists == before + 1, "下一轮列表完成");
            }
            await Next();
            Check(last!.Windows == null && lastBytes < firstBytes, "不变列表省略标题及图标");
            Console.WriteLine($"首次 {firstBytes} 字节，未变化 {lastBytes} 字节");
            async Task Switch(TaskbarEntry button, string expected, bool maximize, bool useNative = false)
            {
                // 给前一次窗口的显示事件留出处理时间，不计入本次动作耗时。
                await Task.Delay(250);
                int before = activations;
                int prior = completed;
                bool external = before == 0 && Environment.GetEnvironmentVariable("VD_FUSION_TASKBAR_TEST") == "1";
                if (external)
                {
                    player.WindowState = WindowState.Minimized;
                    await Task.Delay(250);
                    Console.WriteLine("等待点击任务栏 Editor");
                }
                Stopwatch latency = Stopwatch.StartNew();
                if (!external)
                {
                    if (useNative) ShowWindow(Handle(button), 9);
                    else SystemCommands.RestoreWindow(button);
                }
                await Until(() => activations > before && !client.Switching,
                    external ? "外部任务栏点击还原播放器" : "任务栏还原动作完成", external ? 12000 : 5000);
                FixtureState state = await peer.State();
                if (port != 0) Check(player.IsActive && GetForegroundWindow() == Handle(player), "本地播放器仍为前台");
                if (lastError != null) Console.WriteLine($"测试目标 {expected}, 实际前台 {state.Foreground}");
                Check(lastError == null && last?.Maximized == maximize && completed == prior + 1, "切换结果对应当前请求");
                Check(state.Foreground == expected && state.ForegroundVisible && state.IsMaximized == maximize,
                    maximize ? "实际前台与最大化成功" : "实际前台窗口保持固定大小");
                if (!external) Console.WriteLine($"本地窗口动作耗时 {latency.ElapsedMilliseconds} ms");
                await Task.Delay(100);
                Check(activations == before + 1 && IsIconic(Handle(button)), "重复窗口消息合并为一次操作");
            }
            if (port != 0 && Environment.GetEnvironmentVariable("VD_FUSION_BURST_TEST") == "1")
            {
                TaskCompletionSource<bool> hold = new(TaskCreationOptions.RunContinuationsAsynchronously);
                holdReply = hold;
                Stopwatch timer = Stopwatch.StartNew();
                SystemCommands.RestoreWindow(entry);
                try
                {
                    await Until(() => holding && client.Switching, "第一份真实窗口回执在途");
                    FixtureState prior = await peer.State();
                    Check(prior.Foreground == "Editor" && prior.IsMaximized, "第一目标已在真实桌面还原");
                    SystemCommands.RestoreWindow(fixedEntry);
                    await Task.Delay(120);
                    Check(activations == 1 && completed == 0 && client.Switching, "等待时保持单条激活和输入门禁");
                }
                finally { hold.TrySetResult(true); }
                await Until(() => !client.Switching, "连续操作结束");
                FixtureState final = await peer.State();
                Console.WriteLine($"BURST requests={activations} focus={completed} foreground={final.Foreground} elapsedMs={timer.ElapsedMilliseconds}");
                Check(activations == 2 && completed == 1 && final.Foreground == "Fixed" &&
                    final.ForegroundVisible && !final.IsMaximized && player.IsActive,
                    "末次任务栏点击成为宿主实际前台，只交回一次播放器焦点");
            }
            await Switch(entry, "Editor", true);
            await Switch(fixedEntry, "Fixed", false, true);
            await peer.State(Step.Rename);
            ImageSource originalIcon = entry.Icon;
            await Next();
            Check(Find("Saved") == entry && entry.Icon == originalIcon, "改名保留任务栏窗口与原图标");
            fixedEntry.Close();
            Check(client.Hidden == 1 && client.Count == 1 && (await peer.State()).FixedPresent, "关闭本机入口保留远程应用");
            await Next();
            Check(client.Hidden == 1 && client.Count == 1, "定期同步不会自动重显");
            client.RestoreHidden();
            Check(client.Hidden == 0 && Find("Fixed") != fixedEntry, "主动重显重新创建入口");
            await Switch(entry, "Editor", true);
            await peer.State(Step.OpenModal);
            await Switch(entry, "Modal", false);
            await peer.State(Step.CloseModal);
            await peer.State(Step.CloseEditor);
            await Task.Delay(200);
            using JsonDocument gone = JsonDocument.Parse(await peer.Exchange(priorActivation!));
            Check(gone.RootElement.GetProperty("error").GetString() == "window_gone", "宿主拒绝已销毁窗口的旧操作");
            await Next();
            Check(client.Count == 1 && !entry.IsVisible, "收回已消失应用的本机入口");
            client.Stop(true);
            await Until(() => last?.Type == "window.released" && Entries().Length == 0, "停用释放两端映射");
        }
        finally
        {
            client?.Stop(false);
            player.Close();
            if (port != 0) await peer.State(Step.Exit);
        }
    }
}
