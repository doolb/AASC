using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using VirtualDesktopClient;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;

internal static partial class FusionSmoke
{
    private const BindingFlags Members = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    private static FieldInfo Member(object o, string name) =>
        o.GetType().GetField(name, Members) ?? throw new MissingFieldException(name);
    private static T ReadField<T>(object o, string name) => (T)Member(o, name).GetValue(o)!;
    private static void Toggle(CheckBox box, bool enabled)
    {
        box.IsChecked = enabled;
        box.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    }

    private static TaskbarEntry[] Proxies() => Application.Current.Windows.OfType<TaskbarEntry>().ToArray();

    [DllImport("user32.dll")] private static extern nint GetDC(nint hwnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("gdi32.dll")] private static extern uint GetPixel(nint dc, int x, int y);

    // 只采样隔离播放器内部一个已知纯色点。窗口回执不能证明收到了切换后的画面。
    private static bool Presented(D3D11VideoHost host, bool green)
    {
        if (!host.IsVisible || host.ActualWidth < 120 || host.ActualHeight < 120) return false;
        Point point = host.PointToScreen(new Point(host.ActualWidth / 3, host.ActualHeight / 3));
        nint dc = GetDC(0);
        if (dc == 0) return false;
        try
        {
            uint color = GetPixel(dc, (int)point.X, (int)point.Y);
            int b = (byte)(color >> 16), g = (byte)(color >> 8);
            return green ? g > b + 28 : b > g + 42;
        }
        finally { ReleaseDC(0, dc); }
    }

    // 只点击隔离桌面中的两个约定窗口。真实插件、传输、授权、帧计数和窗口回执都不能替换。
    private static async Task ExerciseFusionAsync(NativeVideoWindow window, NativePlayback player, bool verifyColor)
    {
        T Get<T>(string key) => ReadField<T>(window, key);
        CheckBox control = Get<CheckBox>("FusionToggle");
        TextBlock notice = Get<TextBlock>("FusionNotice");
        TextBlock feedback = Get<TextBlock>("FusionFeedback");
        void Drawer(bool show) => window.GetType().GetMethod("SetDrawer", Members)!.Invoke(window, [show]);
        Drawer(true);
        await Until(() => control.IsVisible && control.IsEnabled, "工作台提供可用的融合开关", 12000);
        Check(control.IsChecked == false && Proxies().Length == 0, "开始播放时不自动读取窗口");
        Toggle(control, true);
        await Until(() => Proxies().Length == 2 || !control.IsChecked.GetValueOrDefault(), "收到两个应用的目录");
        await Until(() => Proxies().Length == 2 &&
            Proxies().All(entry => entry.ShowInTaskbar && entry.Icon is BitmapSource { PixelWidth:24 }) &&
            notice.Text.Contains("显示 2 个"), "两个任务栏入口均有图标", 7500);
        if (Environment.GetEnvironmentVariable("VD_ISOLATED_FUSION_EVIDENCE") == "1")
        {
            // 控制中心每秒才刷新一次统计。要等当前办公档位与画面尺寸都已显示，再记录可见界面。
            if (player.IsOffice)
            {
                string tier = VirtualDesktopClient.Shared.VideoTransport.TierLabel(player.OfficeTier);
                // 只有解码器实际收到扩展画面，控制中心才会在档位后显示色度。兼容连接仍使用原有格式。
                string sampling = player.OfficeSampling is string value ? " " + value : "";
                await Until(() => Get<TextBlock>("Metrics").Text.StartsWith($"{tier}{sampling} · {player.Width}×{player.Height} · ",
                    StringComparison.Ordinal), "控制中心显示当前办公档位、实收采样与实际分辨率", 6500);
            }
            RecordDrawer(Get<Border>("Drawer"));
        }
        Drawer(false);
        bool Color(bool green)
        {
            if (!verifyColor) return true;
            OfficeCanvas canvas = ReadField<OfficeCanvas>(player, "canvas");
            byte[] data = canvas.Pixels;
            int offset = (player.Height / 3 * player.Width + player.Width / 3) * 4;
            if (offset + 4 > data.Length) return false;
            return green ? data[offset + 1] > data[offset] + 28 : data[offset] > data[offset + 1] + 42;
        }

        foreach (bool green in new[] { true, false })
        {
            string title = green ? "VD-Green" : "VD-Blue";
            TaskbarEntry item = Proxies().Single(entry => entry.Title == "[远程] " + title);
            await Task.Delay(300);
            Check(item.WindowState == WindowState.Minimized && !item.IsActive, "创建或刷新时不抢占本机焦点");
            long frames = Interlocked.Read(ref player.Frames);
            bool expectChange = !Color(green) || !Presented(Get<D3D11VideoHost>("video"), green);
            bool acknowledged = false;
            DependencyPropertyDescriptor property = DependencyPropertyDescriptor.FromProperty(TextBlock.TextProperty, typeof(TextBlock));
            void Changed(object? sender, EventArgs e)
            {
                if (feedback.Text.Contains("已切换并最大化")) acknowledged = true;
            }
            property.AddValueChanged(feedback, Changed);
            Stopwatch timer = Stopwatch.StartNew();
            try
            {
                // 现场可从资源管理器操作真实按钮。这轮禁止代替使用者还原代理窗口，超时直接失败。
                bool external = green && player.IsOffice && player.OfficeTier == "balanced" &&
                    Environment.GetEnvironmentVariable("VD_FUSION_TASKBAR_TEST") == "1";
                if (external) Console.WriteLine("等待点击任务栏 [远程] VD-Green");
                else
                {
                    if (Environment.GetEnvironmentVariable("VD_FUSION_BURST_TEST") == "1")
                    {
                        // 同一轮先还原另一个任务栏入口。下一次明确选择必须获胜，按真实画布和呈现颜色验收。
                        TaskbarEntry previous = Proxies().Single(e => e != item);
                        SendMessageW(Handle(previous), 0x0112, 0xf120, 0);
                        SendMessageW(Handle(item), 0x0112, 0xf120, 0);
                        Console.WriteLine("TASKBAR_BURST final=" + title);
                    }
                    else SystemCommands.RestoreWindow(item);
                }
                await Until(() => acknowledged && !Get<TaskbarFusion>("fusion").Switching &&
                    item.WindowState == WindowState.Minimized && window.IsActive, "本次任务栏操作收到新的最大化回执",
                    external ? 20000 : 5000);
                await Until(() => Color(green) && Presented(Get<D3D11VideoHost>("video"), green) &&
                    (!expectChange || Interlocked.Read(ref player.Frames) > frames), "播放器实际显示了目标窗口的颜色", 8000);
            }
            finally { property.RemoveValueChanged(feedback, Changed); }
            Check(ReferenceEquals(Get<NativePlayback>("playback"), player), "切换沿用当前播放器");
            Console.WriteLine($"FUSION switch={title} ms={timer.ElapsedMilliseconds} frames={player.Frames} bytes={player.OfficeBytes}");
        }
        Proxies()[0].Close();
        await Until(() => Proxies().Length == 1 && notice.Text.Contains("已隐藏 1 个"), "关闭本地入口只能隐藏映射");
        Get<Button>("FusionRestore").RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        await Until(() => Proxies().Length == 2, "重新显示隐藏入口");
        Toggle(control, false);
        await Until(() => Proxies().Length == 0 && !control.IsChecked.GetValueOrDefault(), "停用融合时回收入口");
    }

    // 仅输出本次隔离检查的控制中心，避免截取桌面上的其他应用或设备列表。
    private static void RecordDrawer(Border drawer)
    {
        string output = Path.Combine(AppContext.BaseDirectory, "fusion-panel.png");
        if (File.Exists(output)) return;
        drawer.UpdateLayout();
        double width = drawer.ActualWidth, height = drawer.ActualHeight;
        if (!drawer.IsVisible || width <= 0 || height <= 0) throw new InvalidOperationException("控制中心尚未显示");
        System.Windows.Media.DrawingVisual source = new();
        using (System.Windows.Media.DrawingContext graphics = source.RenderOpen())
            graphics.DrawRectangle(new System.Windows.Media.VisualBrush(drawer), null, new Rect(0,0,width,height));
        RenderTargetBitmap image = new((int)Math.Ceiling(1.5 * width), (int)Math.Ceiling(1.5 * height),
            144, 144, System.Windows.Media.PixelFormats.Pbgra32);
        image.Render(source);
        PngBitmapEncoder file = new();
        file.Frames.Add(BitmapFrame.Create(image));
        using FileStream stream = new(output, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        file.Save(stream);
    }

    private static async Task TestX11Async(string directory, string mode)
    {
        string Read(string name) => File.ReadAllText(Path.Combine(directory, name)).Trim();
        bool direct = mode == "--x11-direct", restricted = mode == "--x11-restricted";
        string secret = Read(restricted ? "office" : direct ? "account" : "fusion");
        string root = Directory.CreateDirectory(Path.Combine(directory, Guid.NewGuid().ToString("N"))).FullName;
        string Local(string file) => Path.Combine(root, file);
        NativeVideoWindow window = new(Read("address"), 38960, direct ? "" : secret, true,
            directAccount: direct ? secret : null) { Width = 980, Height = 680 };
        T Get<T>(string key) => ReadField<T>(window, key);
        void Click(string name) => Get<Button>(name).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        try
        {
            Member(window, "preferences").SetValue(window, Local("device.json"));
            Member(window, "windowsPreferences").SetValue(window, Local("windows.json"));
            Member(window, "updateCache").SetValue(window, Local("updates"));
            Member(window, "syncClipboard").SetValue(window, false);
            Stopwatch timer = Stopwatch.StartNew();
            window.Show();
            string[] modes = direct ? ["direct"] : restricted ? ["balanced"] : ["balanced","economy","lossless"];
            foreach (string tier in modes)
            {
                if (tier is "economy" or "lossless")
                {
                    Click("VideoStopButton");
                    await Until(() => Get<NativePlayback?>("playback") == null && Get<Button>("VideoStartButton").IsEnabled, "停止前一档画面");
                    Get<ComboBox>("OfficeChoice").SelectedIndex = tier == "economy" ? 0 : 2;
                    timer.Restart();
                    Click("VideoStartButton");
                }
                await Until(() => Get<NativePlayback?>("playback") is {Frames: > 0} player &&
                    (direct ? !player.IsOffice : player.OfficeTier == tier), "WPF 真实首帧 " + tier, 32000);
                NativePlayback player = Get<NativePlayback>("playback");
                Console.WriteLine($"MEDIA tier={tier} ms={timer.ElapsedMilliseconds} size={player.Width}x{player.Height} audio={Get<long>("audioBytes")}");
                if (direct) Check(Get<RemoteSession>("session").Direct, "使用原协议四通道");
                else Check(Get<ComboBox>("TransportChoice").SelectedIndex == 3, "办公专用插件可选择三档画质");
                if (restricted)
                {
                    Check(!Get<CheckBox>("FusionToggle").IsEnabled && Get<TextBlock>("FusionNotice").Text.Contains("apps") &&
                        Proxies().Length == 0, "无应用授权仍可播放且提示缺少 apps");
                    break;
                }
                await ExerciseFusionAsync(window, player, !direct);
                await Until(() => Get<long>("audioBytes") > 0, "收到真实连接的音频数据");
                await Task.Delay(600);
            }
            Click("DisconnectButton");
            await Until(() => Get<RemoteSession?>("session") == null && Proxies().Length == 0, "断开回收窗口", 13000);
        }
        catch
        {
            // 边界测试中可能收到系统错误。只输出已知的状态类别，避免把主机名和凭据写入日志。
            Console.Error.WriteLine($"会话 ready={Get<bool>("sessionReady")} aux={Get<bool>("auxPluginReady")} " +
                $"fusion={Get<TextBlock>("FusionNotice").Text} feedback={Get<TextBlock>("FusionFeedback").Text}");
            throw;
        }
        finally
        {
            window.Close();
            await Until(() => !window.IsVisible, "工作台释放", 12000);
            foreach (string name in new[] {"device.json", "windows.json"}) File.Delete(Local(name));
            if (!Directory.EnumerateFileSystemEntries(root).Any()) Directory.Delete(root);
        }
    }
}
