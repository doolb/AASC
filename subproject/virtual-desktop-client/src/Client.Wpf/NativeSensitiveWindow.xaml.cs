using System.Windows;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient;

// VNC 敏感文本一次性确认弹窗：默认聚焦「取消」，隐藏正文内容，不持久化放行状态。
internal partial class NativeSensitiveWindow : Window
{
    internal bool Approved { get; private set; }

    internal NativeSensitiveWindow(Window owner, string deviceLabel, SensitiveClipboardRequest request)
    {
        InitializeComponent();
        Owner = owner;
        string direction = request.Outgoing ? "发送本机文本到远端" : "将远端文本写入本机剪贴板";
        Summary.Text = $"目标设备：{deviceLabel}\n同步方向：{direction}\n命中规则：{request.Reason}";
        Loaded += (_, _) => Cancel.Focus();
    }

    private void AllowClick(object sender, RoutedEventArgs e) { Approved = true; Close(); }
    private void CancelClick(object sender, RoutedEventArgs e) { Approved = false; Close(); }
}
