using System.IO;
using System.Windows;
using System.Windows.Input;
using Microsoft.Web.WebView2.Core;

namespace RemoteGamepad.Wpf;

public partial class LinuxDesktopWindow : Window
{
    private Uri? origin;
    private bool initializing;
    public LinuxDesktopWindow(string host)
    {
        InitializeComponent();
        AddressBox.Text = string.IsNullOrWhiteSpace(host) ? "http://127.0.0.1:26800" : $"http://{host}:26800";
        Closed += (_, _) => Browser.Dispose();
    }
    private async void Open_Click(object sender, RoutedEventArgs e)
    {
        if (initializing) return;
        string value = AddressBox.Text.Trim();
        if (!value.Contains("://", StringComparison.Ordinal)) value = "http://" + value + (value.Contains(':') ? "" : ":26800");
        if (!Uri.TryCreate(value, UriKind.Absolute, out var target) || target.Scheme is not ("http" or "https") || string.IsNullOrWhiteSpace(target.Host) || !string.IsNullOrEmpty(target.UserInfo))
        { StatusText.Text = "请输入有效的 HTTP 或 HTTPS 地址，例如 http://192.168.1.10:26800"; return; }
        initializing = true;
        try
        {
            if (Browser.CoreWebView2 == null)
            {
                StatusText.Text = "正在初始化 WebView2…";
                string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RemoteGamepad", "WebView2");
                var environment = await CoreWebView2Environment.CreateAsync(null, data);
                await Browser.EnsureCoreWebView2Async(environment);
                var core = Browser.CoreWebView2 ?? throw new InvalidOperationException("WebView2 初始化失败");
                core.NavigationStarting += (_, args) =>
                {
                    if (!Uri.TryCreate(args.Uri, UriKind.Absolute, out var destination) || !SameOrigin(destination)) args.Cancel = true;
                };
                core.NewWindowRequested += (_, args) => args.Handled = true;
                core.NavigationCompleted += (_, args) => StatusText.Text = args.IsSuccess ? "已打开 Linux 桌面页面" : $"页面加载失败：{args.WebErrorStatus}";
            }
            origin = target;
            StatusText.Text = "正在连接…";
            Browser.CoreWebView2.Navigate(target.AbsoluteUri);
        }
        catch (Exception ex) { StatusText.Text = $"无法打开：{ex.Message}；请检查 WebView2 Runtime、地址和网络。"; }
        finally { initializing = false; }
    }
    private bool SameOrigin(Uri destination) => origin != null && destination.Scheme == origin.Scheme &&
        string.Equals(destination.Host, origin.Host, StringComparison.OrdinalIgnoreCase) && destination.Port == origin.Port;
    private void Address_KeyDown(object sender, KeyEventArgs e) { if (e.Key == Key.Enter) { Open_Click(sender, new RoutedEventArgs()); e.Handled = true; } }
}
