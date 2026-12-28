using System.Text.Json;
using System.Windows;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

namespace Aasc.WindowsUnifiedHost;

internal sealed record Preferences(string[] Accounts, string Encoder = "auto", int Monitor = 0, int Fps = 60,
    int Kbps = 16000, bool Clipboard = false, bool KeepDisplay = false)
{
    public PlatformOptions Capture => new(Path.Combine(AppContext.BaseDirectory, "ffmpeg.exe"),
        Encoder, Fps: Fps, Kbps: Kbps, Monitor: Monitor, Clipboard: Clipboard);
}

internal static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        string? root = null;
        try
        {
            bool preflight = args.Contains("--preflight");
            bool verify = preflight || args.Contains("--verify");
            int index = Array.IndexOf(args, "--profile");
            string name = index == -1 ? "Default" : args[index + 1];
            if (!System.Text.RegularExpressions.Regex.IsMatch(name, @"\A[A-Za-z0-9_-]{1,64}\z") ||
                (verify && !name.StartsWith("Check-", StringComparison.Ordinal))) throw new ArgumentException("invalid_profile");
            string candidate = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "AASC", "VirtualDesktop.Net10", name);
            Storage.RejectLinks(candidate);
            Directory.CreateDirectory(candidate);
            root = candidate;
            using FileStream owner = new(Path.Combine(root, "running.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            Application app = new();
            return app.Run(new MainWindow(root, verify, preflight));
        }
        catch (Exception error)
        {
            if (root != null) Storage.Save(Path.Combine(root, "startup-error.txt"), Encoding.UTF8.GetBytes(Diagnostic(error)));
            return 1;
        }
    }

    // 记录失败位置和错误类型，不记录命令参数、账号、证书、输入内容或完整请求。
    internal static string Diagnostic(Exception error)
    {
        Exception cause = error.GetBaseException();
        return $"{cause.GetType().Name} 0x{cause.HResult:X8} {cause.TargetSite?.DeclaringType?.Name}.{cause.TargetSite?.Name}";
    }
}

public partial class MainWindow : Window
{
    private readonly string root;
    private readonly bool verify, preflight;
    private readonly Forms.NotifyIcon tray = new() { Icon = System.Drawing.SystemIcons.Application, Text = "Virtual Desktop" };
    private readonly DispatcherTimer stopTimer = new() { Interval = TimeSpan.FromMilliseconds(300) };
    private readonly SemaphoreSlim changes = new(1, 1);
    private CancellationTokenSource? lifetime;
    private Task? service;
    private bool closing;
    private DisplayRequest? displayRequest;
    private string SettingsPath => Path.Combine(root, "settings.json");
    private readonly object logGate = new();

    internal MainWindow(string root, bool verify, bool preflight)
    {
        InitializeComponent();
        this.root = root;
        this.verify = verify;
        this.preflight = preflight;
        Storage.RejectLinks(SettingsPath);
        Preferences current = File.Exists(SettingsPath)
            ? JsonSerializer.Deserialize<Preferences>(File.ReadAllBytes(SettingsPath)) ?? throw new InvalidDataException("settings_empty")
            : new([]);
        foreach (string account in current.Accounts) Accounts.Items.Add(account);
        foreach (Forms.Screen screen in Forms.Screen.AllScreens) Monitor.Items.Add(
            $"{screen.DeviceName}   {screen.Bounds.Width} × {screen.Bounds.Height}" + (screen.Primary ? "   主屏幕" : ""));
        Monitor.SelectedIndex = current.Monitor;
        Encoder.ItemsSource = new[] { "auto", "h264_nvenc", "h264_qsv", "h264_amf", "libx264", "libopenh264" };
        Encoder.SelectedItem = current.Encoder;
        Fps.Text = current.Fps.ToString();
        Kbps.Text = current.Kbps.ToString();
        ClipboardSync.IsChecked = current.Clipboard;
        KeepDisplay.IsChecked = current.KeepDisplay;
        Status.Text = "请添加一个账号后保存并启动。";
        tray.ContextMenuStrip = new Forms.ContextMenuStrip();
        tray.ContextMenuStrip.Items.Add("显示主窗口", null, (_, _) => RestoreWindow());
        tray.ContextMenuStrip.Items.Add("退出宿主", null, async (_, _) => await ShutdownAsync());
        tray.DoubleClick += (_, _) => RestoreWindow();
        tray.Visible = true;
        Closing += (_, e) => { if (!closing) { e.Cancel = true; Hide(); } };
        ContentRendered += StartOnce;
        async void StartOnce(object? sender, EventArgs args)
        {
            // 还原托盘窗口可能再次触发 ContentRendered，已经建立的连接继续使用同一实例。
            ContentRendered -= StartOnce;
            if (verify)
            {
                Hide();
                stopTimer.Tick += async (_, _) =>
                {
                    if (File.Exists(Path.Combine(root, "stop.request"))) await ShutdownAsync();
                };
                stopTimer.Start();
            }
            if (current.Accounts.Length != 0 || verify) await ApplyAsync();
        }
    }

    private void RestoreWindow() { Show(); WindowState = WindowState.Normal; Activate(); }
    private void HideWindow(object sender, RoutedEventArgs args) => Hide();
    private async void ExitHost(object sender, RoutedEventArgs args) => await ShutdownAsync();
    private async void ApplySettings(object sender, RoutedEventArgs args) => await ApplyAsync();
    private void AddAccount(object sender, RoutedEventArgs args)
    {
        string name = Account.Text.Trim();
        if (name.Length == 0 || Accounts.Items.Cast<string>().Contains(name, StringComparer.OrdinalIgnoreCase)) return;
        Accounts.Items.Add(name);
        Account.Clear();
    }
    private void RemoveAccount(object sender, RoutedEventArgs args)
    {
        if (Accounts.SelectedIndex >= 0) Accounts.Items.RemoveAt(Accounts.SelectedIndex);
    }

    private async Task ApplyAsync()
    {
        if (!await changes.WaitAsync(0)) return;
        Editor.IsEnabled = Apply.IsEnabled = false;
        try
        {
            Preferences preferences = new(Accounts.Items.Cast<string>().ToArray(),
                Encoder.SelectedItem as string ?? "", Monitor.SelectedIndex,
                int.Parse(Fps.Text), int.Parse(Kbps.Text), ClipboardSync.IsChecked == true, KeepDisplay.IsChecked == true);
            HostIdentity identity = UnifiedDesktopService.CreateIdentity(preferences.Accounts);
            preferences.Capture.Validate();
            await StopAsync();
            if (closing) return;
            Storage.Save(SettingsPath, JsonSerializer.SerializeToUtf8Bytes(new
            {
                preferences.Accounts, preferences.Encoder, preferences.Monitor, preferences.Fps,
                preferences.Kbps, preferences.Clipboard, preferences.KeepDisplay
            }));
            Status.Text = "正在启动桌面采集和插件…";
            if (verify || preferences.KeepDisplay) displayRequest = new DisplayRequest(this, verify);
            lifetime = new();
            CancellationToken cancel = lifetime.Token;
            service = Task.Run(() => RunAsync(identity, preferences, cancel));
        }
        catch (Exception error) { Failed(error); }
        finally { Editor.IsEnabled = Apply.IsEnabled = true; changes.Release(); }
    }

    private void Log(string message)
    {
        lock (logGate)
        {
            string file = Path.Combine(root, "host.log");
            Storage.RejectLinks(file);
            if (File.Exists(file) && new FileInfo(file).Length > 2 * 1024 * 1024)
                File.Move(file, file + ".previous", true);
            File.AppendAllText(file, $"{DateTimeOffset.Now:O} {message}\n");
        }
    }

    private async Task RunAsync(HostIdentity identity, Preferences preferences, CancellationToken cancel)
    {
        try
        {
            PluginPorts ports = preflight ? new(39890, 39960, 39961) : new();
            using CancellationTokenSource active = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            await using WindowsPlugins plugins = new(root, ports, Log);
            await plugins.StartAsync(preferences.Capture, preferences.Accounts, active.Token).ConfigureAwait(false);
            UnifiedDesktopService host = new(identity, preferences.Capture, Log, preflight);
            Task desktop = host.RunAsync(active.Token);
            try
            {
                await host.Ready.WaitAsync(active.Token).ConfigureAwait(false);
                string[] running = plugins.Running;
                WriteStatus(true, running, gateway: plugins.GatewayAuthenticated);
                await Dispatcher.InvokeAsync(() => Status.Text =
                    $"已启动 · {running.Length} 个插件 · 管理端口 {ports.Management} · {preferences.Fps} FPS");
                Task ended = await Task.WhenAny(desktop, plugins.Gateway).ConfigureAwait(false);
                await ended.ConfigureAwait(false);
                if (!cancel.IsCancellationRequested) throw new IOException("listener_stopped");
            }
            finally
            {
                active.Cancel();
                try { await desktop.ConfigureAwait(false); }
                catch (OperationCanceledException) when (active.IsCancellationRequested) { }
                WriteStatus(false, []);
            }
        }
        catch (Exception) when (cancel.IsCancellationRequested) { }
        catch (Exception error) { await Dispatcher.InvokeAsync(() => { ReleaseDisplay(); Failed(error); }); }
    }

    private void WriteStatus(bool ready, string[] plugins, string? error = null, bool gateway = false) =>
        Storage.Save(Path.Combine(root, "status.json"), JsonSerializer.SerializeToUtf8Bytes(new
        {
            pid = Environment.ProcessId, ready, preflight, plugins, error,
            protocol = ready, gatewayAuthenticated = ready && gateway, gpu = ready && HostVideoEncoders.DesktopAvailable
        }));

    private void Failed(Exception error)
    {
        if (service == null || lifetime?.IsCancellationRequested == true) ReleaseDisplay();
        string diagnostic = Program.Diagnostic(error);
        Log("failed " + diagnostic);
        Status.Text = "请检查账号、采集设置和端口。 " + diagnostic;
        WriteStatus(false, [], diagnostic);
    }

    private void ReleaseDisplay()
    {
        displayRequest?.Dispose();
        displayRequest = null;
    }

    private async Task StopAsync()
    {
        lifetime?.Cancel();
        if (service != null) await service;
        service = null;
        lifetime?.Dispose();
        lifetime = null;
        ReleaseDisplay();
    }

    private async Task ShutdownAsync()
    {
        if (closing) return;
        closing = true;
        stopTimer.Stop();
        await changes.WaitAsync();
        try { await StopAsync(); }
        finally
        {
            tray.Visible = false;
            tray.ContextMenuStrip?.Dispose();
            tray.Dispose();
            changes.Release();
            Application.Current.Shutdown();
        }
    }
}
