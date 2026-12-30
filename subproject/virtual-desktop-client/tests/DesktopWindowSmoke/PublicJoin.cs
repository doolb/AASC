using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media.Imaging;
using VirtualDesktopClient;

internal static partial class WindowSmoke
{
    // 使用真实的 WPF 控件和本机独立的 TLS 目录。确认码和二维码只在窗口中存在，不写入报告。
    private static async Task CheckJoinWindowAsync(NativeVideoWindow window)
    {
        string? target = Environment.GetEnvironmentVariable("VD_WINDOW_JOIN_URL");
        if (string.IsNullOrEmpty(target)) return;
        string? pin = Environment.GetEnvironmentVariable("VD_WINDOW_JOIN_PIN");
        if (!Uri.TryCreate(target, UriKind.Absolute, out Uri? relay) || !relay.IsLoopback ||
            relay.Scheme != "wss" || pin?.Length != 64 || !pin.All(Uri.IsHexDigit))
            throw new ArgumentException("窗口扫码只允许使用临时回环目录和指定指纹");

        T Widget<T>(string name) where T : FrameworkElement => (T)Get(window, name);
        void Click(string name) => Widget<Button>(name).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        TextBlock status = Widget<TextBlock>("PublicRelayStatus");
        TextBlock hint = Widget<TextBlock>("PublicJoinHintText");
        TextBlock code = Widget<TextBlock>("PublicJoinCodeText");
        Image qr = Widget<Image>("PublicJoinQrImage");
        Button create = Widget<Button>("PublicJoinQrButton");
        Button cancel = Widget<Button>("PublicJoinCancelButton");
        TextBox fingerprint = Widget<TextBox>("PublicRelayPinBox");
        async Task WaitForAsync(Func<bool> ready, string label)
        {
            Stopwatch watch = Stopwatch.StartNew();
            while (!ready() && watch.Elapsed < TimeSpan.FromSeconds(15)) await Task.Delay(80);
            Check(ready(), label + (status.Text.Contains("失败") ? "，窗口报告连接失败" : ""));
        }

        Widget<TextBox>("PublicRelayUrlBox").Text = target;
        fingerprint.Text = pin;
        Click("PublicAccountButton");
        await WaitForAsync(() => qr.Source != null, "公网页未自动显示二维码");
        Check(qr.Source is BitmapSource bitmap && bitmap.PixelWidth == bitmap.PixelHeight &&
            bitmap.PixelWidth > 128 && code.Text.Count(char.IsAsciiDigit) == 4, "二维码或确认码未渲染");
        string initial = hint.Text;
        await WaitForAsync(() => hint.Text != initial && hint.Text.Contains("剩余"), "未收到轮询状态");
        Check(create.IsEnabled && cancel.IsVisible, "等待审批时无法重新生成或取消");

        Click("PublicJoinQrButton");
        Check(!create.IsEnabled && cancel.IsVisible, "申请中应允许立即取消");
        Click("PublicJoinCancelButton");
        Check(create.IsEnabled && !cancel.IsVisible && qr.Source == null && code.Text.Length == 0, "取消后界面残留");
        Click("PublicJoinQrButton");
        await WaitForAsync(() => qr.Source != null, "立即重试失败");
        await Task.Delay(2400);
        Check(qr.Source != null && hint.Text.Contains("剩余") && !status.Text.Contains("失败"), "旧任务改写新申请");
        Widget<Expander>("AccountPanel").IsExpanded=false;
        Check(qr.Source == null && code.Text.Length == 0 && hint.Text.Length == 0 &&
            Field(window, "publicJoinPollCts").GetValue(window) == null, "收起账号必须释放申请和确认码");

        fingerprint.Text = new string('0', 64);
        Click("PublicAccountButton");
        await WaitForAsync(() => status.Text.Contains("失败"), "错误指纹未被拒绝");
        Check(create.IsEnabled && qr.Source == null && status.Text.Contains("证书"), "证书失败应允许用户修正后重试");
        Widget<Expander>("AccountPanel").IsExpanded=false;
        Console.WriteLine("WPF 扫码窗口自动生成、渲染、倒计时、立即取消重试、离页和错误指纹通过");
    }
}
