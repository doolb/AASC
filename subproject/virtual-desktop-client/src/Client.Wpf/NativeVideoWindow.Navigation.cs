using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Data;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

// 设备页复用两套原有的状态控件。账号、转发、扫码和更新可能在切页后异步结束，
// 由实际显示的两段文字和当前页共同决定是否需要第二行，避免覆盖独立错误或留空行。
public sealed class DeviceNoticeVisibility : IMultiValueConverter
{
    public object Convert(object[] values, Type targetType, object parameter, CultureInfo culture) =>
        values is [Visibility.Visible, string status, string notice] && !string.IsNullOrWhiteSpace(notice) &&
            !string.Equals(status.Trim(), notice.Trim(), StringComparison.Ordinal)
            ? Visibility.Visible : Visibility.Collapsed;

    public object[] ConvertBack(object value, Type[] targetTypes, object parameter, CultureInfo culture) =>
        throw new NotSupportedException();
}

public partial class NativeVideoWindow
{
    private readonly ClientNavigation pages = new();

    // 列宽以缩放后的实际可用空间为准。窄窗复用原控件，只改所在行列，不移动焦点或重填凭证。
    private void LayoutPageColumns(object sender, SizeChangedEventArgs e)
    {
        if (!e.WidthChanged || sender is not Grid grid || grid.Children.Count != 2) return;
        double width = e.NewSize.Width;
        bool wide = width >= 780;
        grid.ColumnDefinitions[1].Width = new GridLength(wide ? 18 : 0);
        grid.ColumnDefinitions[2].Width = new GridLength(wide ? Math.Clamp(width * .42, 360, 480) : 0);
        Grid.SetColumn(grid.Children[1], wide ? 2 : 0);
        Grid.SetRow(grid.Children[1], wide ? 0 : 1);
    }

    private void SetDeviceConnected(bool connected)
    {
        RemoteDeviceCard.Visibility = connected ? Visibility.Visible : Visibility.Collapsed;
        DeviceAddress.Text = connected ? (activePublicHost.Length > 0 ? activePublicHost : Address.Text) : "";
        DeviceAddress.ToolTip = DeviceAddress.Text;
    }

    private void LayoutWorkspace()
    {
        bool active = pages.Current == ClientPage.Workspace;
        bool small = SmallWindow;
        bool landscape = active && ActualWidth > ActualHeight;
        bool edgeToEdge = landscape || small;
        WorkspacePanel.Background = edgeToEdge ? VideoFrame.Background : null;
        WindowContent.Margin = edgeToEdge ? new Thickness(0) : new Thickness(24, 20, 24, 20);
        VideoFrame.Padding = edgeToEdge ? new Thickness(0) : new Thickness(4);
        VideoFrame.CornerRadius = new CornerRadius(edgeToEdge ? 0 : 14);
        Drawer.Margin = landscape ? new Thickness(0) : new Thickness(16, 0, 0, 8);
        Drawer.CornerRadius = new CornerRadius(landscape ? 0 : 14);

        // 横屏状态与原来的截图按钮移到控制中心。视频 HWND 始终留在同一父节点中。
        ContentControl target = landscape ? SideStatus : BottomStatus;
        if (target.Content != VideoFooter)
        {
            SideStatus.Content = BottomStatus.Content = null;
            target.Content = VideoFooter;
        }
        VideoFooter.Visibility = small ? Visibility.Collapsed : Visibility.Visible;
        bool showEntry = SessionTools.ShowFixed(active, small, drawerOpen, floatingEntry);
        ToolEntry.Visibility = showEntry ? Visibility.Visible : Visibility.Collapsed;
        ToolEntry.Content = landscape ? "☰" : "控制中心";
        ToolEntry.HorizontalAlignment = landscape ? HorizontalAlignment.Center : HorizontalAlignment.Left;
        ToolEntry.VerticalAlignment = VerticalAlignment.Center;
        ToolEntry.Padding = landscape ? new Thickness(10, 12, 10, 12) : new Thickness(14, 10, 14, 10);
        ToolEntry.Margin = landscape ? new Thickness(0) : new Thickness(0, 6, 0, 0);
        Grid.SetColumn(ToolEntry, landscape ? 1 : 0);
        Grid.SetRow(ToolEntry, landscape ? 0 : 1);
        double width = Math.Min(360 * uiZoom, Math.Max(260, ActualWidth * 0.5));
        DrawerColumn.Width = new GridLength(small ? 0 : drawerOpen ? width : landscape && showEntry ? 48 : 0);
    }

    private void HomeClick(object sender, RoutedEventArgs e) => SelectPage(ClientPage.Devices);
    private void BackToListClick(object sender, RoutedEventArgs e) => SelectPage(pages.SessionOrigin);
    private void WorkspaceClick(object sender, RoutedEventArgs e)
    {
        if (sessionReady || nativeSession != null) ShowWorkspace();
    }

    private void ManualConnectClick(object sender, RoutedEventArgs e)
    {
        ConnectionMode.BringIntoView();
        Address.Focus();
        Address.SelectAll();
    }

    private void ShowWorkspace()
    {
        if (pages.Current != ClientPage.Workspace) SelectPage(ClientPage.Workspace);
    }

    private void SelectPage(ClientPage page)
    {
        pages.Select(page);
        RenderPage();
    }

    private void ReturnFromSession()
    {
        if (pages.Current != ClientPage.Workspace) return;
        pages.EndSession();
        RenderPage();
    }

    private void RenderPage()
    {
        ClientPage page = pages.Current;
        bool workspace = page == ClientPage.Workspace;
        if (page != ClientPage.Devices) { StopLocalCheck(); CancelPublicJoinPolling(); wakeWait?.Cancel(); }
        if (!workspace && WorkspacePanel.Visibility == Visibility.Visible)
        {
            if (SmallWindow) RestoreWindow();
            if (WindowStyle == WindowStyle.None)
            {
                WindowStyle = WindowStyle.SingleBorderWindow;
                WindowState = WindowState.Normal;
            }
            annotations?.Leave();
            SetDrawer(false);
        }
        HomePanel.Visibility = page == ClientPage.Devices ? Visibility.Visible : Visibility.Collapsed;
        ForwardPanel.Visibility = page == ClientPage.Forward ? Visibility.Visible : Visibility.Collapsed;
        WorkspacePanel.Visibility = workspace ? Visibility.Visible : Visibility.Collapsed;
        Navigation.Visibility = PageHeader.Visibility = workspace ? Visibility.Collapsed : Visibility.Visible;
        NavigationColumn.Width = new GridLength(workspace ? 0 : 164);
        LayoutWorkspace();
        Status.Visibility = page == ClientPage.Devices ? Visibility.Visible : Visibility.Collapsed;
        ForwardHelp.Visibility = page == ClientPage.Forward ? Visibility.Visible : Visibility.Collapsed;
        PageTitle.Text = workspace && activePublicHost.Length > 0 ? Title : ClientNavigation.Title(page);
        BackToList.Content = "返回" + ClientNavigation.Title(pages.SessionOrigin);
        DevicesTab.Tag = page == ClientPage.Devices ? "current" : null;
        ForwardTab.Tag = page == ClientPage.Forward ? "current" : null;
        if (page == ClientPage.Forward && forwardAttempt == null && boundSessionPortForward == null)
            EnsureLanIdentity();
        if (nativeSession != null)
        {
            nativeSession.Focus(workspace && IsActive);
            if (workspace)
            {
                FocusNativeView();
                PollNativeClipboard(nativeSession);
            }
            else
            {
                ClearNativeIme();
                ReleaseNativeCapture();
            }
        }
    }
}
