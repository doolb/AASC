using Android.App;
using Android.Views;
using Android.Widget;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private readonly DesktopDisplays desktopDisplays = new();
    private LinearLayout desktopPanel = null!;
    private Spinner desktopPicker = null!;
    private Spinner desktopTransport = null!;
    private TextView desktopTransportHint = null!;
    private TextView desktopVideoTitle = null!;
    private Button applyDesktop = null!;
    private Button switchDesktopPath = null!;
    private TextView desktopPathHint = null!;
    private long? lastDesktopSwitch;

    private void BuildDesktopDisplays(LinearLayout parent)
    {
        desktopTransportHint = ui.Text("传输方式（下次开始视频生效）", 12);
        desktopTransport = new Spinner(this);
        desktopTransport.Adapter = new ArrayAdapter<string>(this,
            global::Android.Resource.Layout.SimpleSpinnerDropDownItem, new[] { "WebRTC 实时媒体", "fMP4 兼容播放" });
        desktopTransport.Visibility = desktopTransportHint.Visibility = ViewStates.Gone;
        parent.AddView(desktopTransportHint);
        parent.AddView(desktopTransport);
        desktopPathHint = ui.Text("", 12);
        switchDesktopPath = ui.Button("切换路径", ConfirmDesktopPath);
        desktopPathHint.Visibility = switchDesktopPath.Visibility = ViewStates.Gone;
        parent.AddView(desktopPathHint);
        parent.AddView(switchDesktopPath);
        desktopPanel = ui.Column();
        desktopPanel.Visibility = ViewStates.Gone;
        desktopPicker = new Spinner(this);
        desktopPanel.AddView(desktopPicker);
        applyDesktop = ui.Button("切换屏幕", () => _ = ChangeDesktopAsync());
        desktopPanel.AddView(applyDesktop);
        parent.AddView(desktopPanel);
    }

    private bool CanSwitchDesktopPath()
    {
        if (connecting || disconnecting || !foreground || IsDestroyed || IsFinishing ||
            pages.Current != ClientPage.Workspace || smallWindow?.Active == true) return false;
        if (lastDesktopSwitch is { } stamp && Environment.TickCount64 - stamp < 10000)
        {
            desktopPathHint.Text = "请至少间隔 10 秒后再切换";
            return false;
        }
        if (securityClient is { ArmOn: true } or { Busy: true } or { FinalNotice: not null })
        {
            desktopPathHint.Text = "请先完成工作站操作并取消断开锁屏";
            return false;
        }
        return true;
    }

    private void ConfirmDesktopPath()
    {
        if (session is not { DesktopSwitch: { } plan } current || !CanSwitchDesktopPath()) return;
        Release();
        using AlertDialog.Builder dialog = new(this);
        dialog.SetTitle("切换独立桌面路径");
        dialog.SetMessage(plan.Confirmation);
        dialog.SetNegativeButton("取消", (_, _) => { });
        dialog.SetPositiveButton("重新连接", (_, _) => _ = SwitchDesktopPathAsync(current, plan));
        dialog.Show();
    }

    private async Task SwitchDesktopPathAsync(PluginSessionClient current, DesktopRoutePlan plan)
    {
        if (current != session || current.DesktopSwitch != plan || !CanSwitchDesktopPath()) return;
        lastDesktopSwitch = Environment.TickCount64;
        try
        {
            await DisconnectAsync("正在切换独立桌面路径…", switchingDesktop: true);
            if (!IsDestroyed && !IsFinishing && foreground && session == null && pages.Current == ClientPage.Workspace)
                await ConnectAsync(plan);
        }
        catch (Exception error) { if (!IsDestroyed) status.Text = "无法切换路径。" + error.Message; }
        finally
        {
            if (session == null && !IsDestroyed && !IsFinishing) ReturnFromPluginWorkspace();
        }
    }

    private async Task ChangeDesktopAsync()
    {
        if (session is not { DesktopTunnel: not null } current) return;
        applyDesktop.Enabled = false;
        Release();
        try
        {
            await desktopDisplays.ChangeAsync(desktopPicker.SelectedItemPosition, current.SendAsync);
            if (current != session) return;
            if (pluginPlayback != null) await RestartPluginVideoAsync();
            if (current == session) status.Text = "屏幕选择已保存";
        }
        catch (Exception error) { if (current == session) status.Text = "切换屏幕失败，" + error.Message; }
        finally { if (current == session) RenderDesktopDisplays(); }
    }

    private void BindDesktopDisplays(JsonElement ready)
    {
        desktopDisplays.Bind(ready);
        bool standalone = session?.DesktopTunnel != null;
        bool realtime = standalone && ClientUi.Capability(session!.Capabilities, "webrtc");
        desktopTransport.Visibility = desktopTransportHint.Visibility = realtime ? ViewStates.Visible : ViewStates.Gone;
        desktopPathHint.Visibility = switchDesktopPath.Visibility = session?.DesktopSwitch != null ? ViewStates.Visible : ViewStates.Gone;
        if (session is { DesktopSwitch: { } next, DesktopTunnel: { } tunnel })
        {
            desktopPathHint.Text = "画面和控制共用 · " + tunnel.PathLabel;
            switchDesktopPath.Text = next.Button;
        }
        desktopVideoTitle.Text = standalone ? "独立桌面 · H.264" : "插件视频 · H.264";
        pluginStart.Text = standalone ? "开始视频" : "开始插件视频";
        pluginStop.Text = standalone ? "停止视频" : "停止插件视频";
        desktopPanel.Visibility = desktopDisplays.CanSelect ? ViewStates.Visible : ViewStates.Gone;
        desktopPicker.Adapter = new ArrayAdapter<string>(this, global::Android.Resource.Layout.SimpleSpinnerDropDownItem, desktopDisplays.Labels);
        RenderDesktopDisplays();
    }

    private void RenderDesktopDisplays()
    {
        desktopPicker.SetSelection(desktopDisplays.Selected);
        applyDesktop.Enabled = desktopPicker.Enabled = desktopDisplays.CanSelect && !desktopDisplays.Busy;
    }
}
