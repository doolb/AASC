using Android.App;
using Android.Content;
using Android.Views;
using Android.Views.InputMethods;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private const int VideoRequest = 47212;
    private readonly ClientNavigation pages = new();
    private ClientPage renderedPage = ClientPage.Devices;
    private readonly Dictionary<ClientPage, ScrollView> pageViews = new();
    private readonly Dictionary<ClientPage, Button> pageButtons = new();
    private LinearLayout shell = null!, noticeSlot = null!;
    private SessionPane pluginPane = null!;
    private PortForwardPage forwardPage = null!;
    private Button resumeSession = null!, backToList = null!;

    // 每个页签保留自己的滚动容器。返回时无需重填表单或重新请求目录。
    private void AddPage(ClientPage page, LinearLayout content)
    {
        ScrollView scroll = new(this) { FillViewport = true };
        scroll.AddView(content);
        scroll.Visibility = page == pages.Current ? ViewStates.Visible : ViewStates.Gone;
        shell.AddView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        pageViews[page] = scroll;
    }

    private void BuildNavigation()
    {
        pageButtons[ClientPage.Devices] = ui.Button("设备", () => SelectPage(ClientPage.Devices));
        pageButtons[ClientPage.Forward] = ui.Button("转发", () => SelectPage(ClientPage.Forward));
        navigation = ui.Actions(shell, pageButtons.Values.ToArray());
        RenderPage();
    }

    private void SelectPage(ClientPage page)
    {
        if (smallWindow?.Active == true) return;
        if (page == ClientPage.Workspace && session?.Ready != true) return;
        if (pages.Current != page)
        {
            annotations?.Leave();
            Release();
            if (keyMapping?.IsEditing == true) keyMapping.CancelEdit();
        }
        pages.Select(page);
        RenderPage();
    }

    private void RenderPage()
    {
        if (IsFinishing || IsDestroyed) return;
        ClientPage page = pages.Current;
        bool active = page == ClientPage.Workspace;
        if (page != renderedPage && CurrentFocus is EditText field)
        {
            ((InputMethodManager?)GetSystemService(InputMethodService))?.HideSoftInputFromWindow(field.WindowToken, 0);
            field.ClearFocus();
        }
        renderedPage = page;
        if (page != ClientPage.Devices) { StopLocalTotpTimer(); StopLocalCheck(); }
        foreach ((ClientPage key, ScrollView scroll) in pageViews)
        {
            scroll.Visibility = page == key ? ViewStates.Visible : ViewStates.Gone;
            ui.HighlightTab(pageButtons[key], page == key);
        }
        shell.Visibility = active ? ViewStates.Gone : ViewStates.Visible;
        workspace.Visibility = active ? ViewStates.Visible : ViewStates.Gone;
        resumeSession.Visibility = session?.Ready == true ? ViewStates.Visible : ViewStates.Gone;
        backToList.Text = "返回" + ClientNavigation.Title(pages.SessionOrigin);
        // 仅移动流量提醒，绝不挪动视频视图。这样后台回调也不会把提醒重新铺到画面上方。
        LinearLayout noticeParent = active ? pluginPane.Body : shell;
        if (noticeSlot.Parent != noticeParent)
        {
            (noticeSlot.Parent as ViewGroup)?.RemoveView(noticeSlot);
            noticeParent.AddView(noticeSlot, active ? 0 : 2);
        }
        if (page == ClientPage.Forward) forwardPage.ShowLan(address.Text?.Trim() ?? "");
        UpdatePageHint();
    }

    private void UpdatePageHint()
    {
        if (IsDestroyed || IsFinishing || forwardPage == null) return;
        bool forwarding = forwardPage.Connected;
        badge.Text = session?.Ready == true ? (forwarding ? "已连接 · 转发中" : "已连接") : forwarding ? "转发中" : "未连接";
        pageButtons[ClientPage.Forward].ContentDescription = forwarding ? "转发，隧道运行中" : "转发";
        if (session == null && !connecting && !disconnecting)
        {
            // 只切换默认引导，不覆盖断线或表单错误。
            const string guide = "选择设备或输入地址开始连接";
            if (status.Text == guide || string.IsNullOrEmpty(status.Text))
                status.Text = pages.Current == ClientPage.Devices ? guide : "";
        }
    }

    private void ShowWorkspace() => SelectPage(ClientPage.Workspace);

    private void ShowPluginTools(bool visible)
    {
        tools.Visibility = visible ? ViewStates.Visible : ViewStates.Gone;
        pluginPane.Show(visible);
    }

    private void ForwardEnded(string reason)
    {
        if (IsFinishing || IsDestroyed) return;
        ClientPage previous = pages.Current;
        pages.EndForward();
        UpdatePageHint();
        if (previous != pages.Current || pages.Current == ClientPage.Forward)
        {
            status.Text = reason;
            RenderPage();
            // 仅转发和公网共用同一 Activity，自动返回时不会触发 OnResume。只恢复本机倒计时。
            if (foreground && pages.Current == ClientPage.Devices && publicRelayPage.IsShown) RefreshLocalTotpUi(GetRelayStore().LoadProfile());
        }
    }

    private void OpenPlayer(Intent intent,DeviceRow? local=null,RelayDevice? publicHost=null)
    {
        intent.PutExtra("fromUnified", true);
        intent.PutExtra("dedicatedForward", forwardPage.Active);
        // 回传只带连接结果和可选的局域网提示。回退和学习地址使用本 Activity 保存的不可变目标。
        pendingVideo=local;
        pendingPublicVideo=publicHost;
        pendingVideoScope=linkScope;
        intent.PutExtra("preferLocal",local?.PublicReady==true);
        StartActivityForResult(intent, VideoRequest);
    }
}
