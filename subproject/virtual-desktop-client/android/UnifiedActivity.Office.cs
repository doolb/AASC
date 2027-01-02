using Android.Content;
using Android.Views;
using Android.Widget;
using System.Net;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private TextView pluginHeading = null!;
    private Button cancelOffice = null!, nativeVideoButton = null!;
    private Button? pendingOfficeButton;
    private LinearLayout officeChoices = null!, videoSettings = null!;
    private Button[] officeButtons = [];
    private string officeTier = "economy";
    private bool officeActive, localOfficeActive, changingTier;
    private (string Scope,string Id)? publicOfficeTarget;
    private OfficePlayback? officePlayback;
    private bool HasPlayback => pluginPlayback != null || officePlayback != null;
    private bool PictureReady => (pluginPlayback?.Submitted ?? officePlayback?.Submitted ?? 0) > 0;

    // 办公档位只属于本机。普通视频的服务端分辨率、码率和编码配置不会受切档影响。
    private void BuildOfficeControls(LinearLayout parent)
    {
        officeTier = VideoTransport.NormalizeTier(
            GetSharedPreferences("office", FileCreationMode.Private)!.GetString("tier", null));
        officeButtons = VideoTransport.Tiers.Select((label, index) =>
            ui.Button(label, () => _ = ChangeOfficeTierAsync(VideoTransport.Tier(index)))).ToArray();
        officeChoices = ui.Actions(parent, officeButtons);
        officeChoices.Visibility = ViewStates.Gone;
        RenderOfficeTier();
    }

    private void RenderOfficeTier()
    {
        for (int i = 0; i < officeButtons.Length; i++)
        {
            ui.HighlightTab(officeButtons[i], i == VideoTransport.TierIndex(officeTier));
            officeButtons[i].Enabled = !changingTier;
        }
    }

    private void SetOfficeUi(bool active,bool local=false)
    {
        officeActive = active;
        localOfficeActive = active && local;
        pluginHeading.Text = localOfficeActive ? "本地办公" : active ? "公网办公" : "插件视频 · H.264";
        pluginStart.Text = active ? "开始办公画面" : "开始插件视频";
        pluginStop.Text = active ? "停止办公画面" : "停止插件视频";
        disconnect.Text = active ? "断开办公连接" : "断开插件连接";
        officeChoices.Visibility = active ? ViewStates.Visible : ViewStates.Gone;
        nativeVideoButton.Visibility = videoSettings.Visibility = active ? ViewStates.Gone : ViewStates.Visible;
        pluginStart.Visibility = ViewStates.Visible;
        pluginStop.Visibility = active ? ViewStates.Gone : ViewStates.Visible;
        if (active) pluginVideoStatus.Text = "正在准备办公画面";
    }

    private async Task ChangeOfficeTierAsync(string tier)
    {
        if (!officeActive || changingTier || pluginVideoBusy || tier == officeTier || session == null) return;
        PluginSessionClient current = session;
        changingTier = true;
        try
        {
            officeTier = tier;
            RenderOfficeTier();
            GetSharedPreferences("office", FileCreationMode.Private)!.Edit()!.PutString("tier", tier)!.Apply();
            if (officePlayback == null) return;
            // 串行等待宿主的停止回执。切换期间若连接已更换，不能将上一台电脑的操作带入新会话。
            await pluginMediaGate.WaitAsync();
            try
            {
                if (current != session || officePlayback == null) return;
                await StopPluginVideoCoreAsync();
                if (current == session && officeActive && pages.Current == ClientPage.Workspace)
                    await StartPluginVideoCoreAsync();
            }
            finally { pluginMediaGate.Release(); }
        }
        catch (Exception error)
        {
            if (session == current && !IsDestroyed) pluginVideoStatus.Text = "切换办公画质失败，" + error.Message;
        }
        finally
        {
            changingTier = false;
            if (!IsDestroyed) RenderOfficeTier();
        }
    }

    private void ConnectPublicOffice(RelayAccountProfile profile, RelayDevice host, Button button)
    {
        if (host.Gateway == null || !PublicHostList.Ready(host)) return;
        ConfirmPublicGateway(profile, host, () => _ = ConnectPublicOfficeAsync(profile, host, button));
    }

    private async Task ConnectPublicOfficeAsync(RelayAccountProfile profile, RelayDevice host, Button button)
    {
        if (host.Gateway == null || !MatchesCurrentProfile(profile)) return;
        if (connecting || disconnecting || session != null)
        {
            relayStatusView.Text = "请先结束当前远程会话";
            return;
        }
        SetRelayBusy(true);
        publicOfficeTarget=(DeviceLinks.Scope(profile),host.Id);
        pendingOfficeButton = button;
        string originalLabel=button.Text??"办公连接";
        button.Text = "取消连接";
        cancelOffice.Visibility = ViewStates.Visible;
        relayStatusView.Text = "正在连接「" + host.Name + "」的办公桌面，优先 UDP 直连…";
        try
        {
            var settings = TunnelSettings.Parse(IPAddress.Loopback, true, host.Gateway.Name,
                host.Gateway.Port.ToString(System.Globalization.CultureInfo.InvariantCulture),
                host.Gateway.Fingerprint, profile.RelayUrl, profile.RelayPin, host.Id, profile.StunUrl);
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            using (cert)
            {
                var options = new PublicOfficeOptions(settings.Gateway, settings.GatewayPin, cert,
                    settings.Directory!, settings.DirectoryPin, settings.HostId, settings.Stun,
                    relayAllowTurnSwitch.Checked, host.Name);
                await ConnectSessionAsync("", 0, "", options);
            }
        }
        catch (Exception error)
        {
            if (!IsDestroyed) relayStatusView.Text = "无法连接办公桌面，" + error.GetBaseException().Message;
        }
        finally
        {
            publicOfficeTarget=null;
            pendingOfficeButton = null;
            if (!IsDestroyed)
            {
                button.Text = originalLabel;
                cancelOffice.Visibility = ViewStates.Gone;
                SetRelayBusy(false);
            }
        }
    }

    // 传输中断可能来自离线、网络变化或目录撤权，不能将底层的英文流错误推断为某种授权结果。
    private static string OfficeDisconnectReason(Exception error) => error.GetBaseException() switch
    {
        UnauthorizedAccessException => "办公访问未获授权或权限已到期，请刷新公网设备",
        OperationCanceledException or System.Net.Sockets.SocketException or System.Net.WebSockets.WebSocketException or EndOfStreamException
            => "办公连接已中断，请检查网络和宿主状态后重新连接",
        _ => "办公连接结束，" + error.Message
    };

    // 协商过程中允许用户切换页面。只有仍然停留在本次工作台时才开始播放，避免后台采集或抢焦点。
    private async Task StartVisibleMediaAsync(PluginSessionClient current)
    {
        if(officeActive && !ClientUi.Capability(current.Capabilities,"office"))
            throw new NotSupportedException("该插件未授权办公或版本过旧，请核实宿主与权限");
        status.Text = officeActive ? (current.OfficeRoute?.Label ?? "本地办公") + " · " + VideoTransport.TierLabel(officeTier) : "本地插件已连接";
        for (int retry = 0; retry < 80; retry++)
        {
            if (current != session || pages.Current != ClientPage.Workspace || IsDestroyed) return;
            if (pluginSurface.Holder?.Surface?.IsValid == true)
            {
                await StartPluginVideoAsync();
                if (current == session && officePlayback != null && audio.Enabled) audio.Checked = true;
                return;
            }
            await Task.Delay(50);
        }
        throw new IOException("办公画面窗口未能就绪");
    }

    private async Task StartOfficeAsync(PluginSessionClient current, Surface target)
    {
        Guid id = Guid.NewGuid();
        pluginVideoId = id.ToString("N");
        OfficePlayback? player = null;
        player = new OfficePlayback(target, id, officeTier, current,
            (width,height) => RunOnUiThread(() =>
            {
                if (session == current && officePlayback == player) pluginSurface.SetVideoSize(width,height);
            }),
            error => RunOnUiThread(() =>
            {
                if (session == current && officePlayback == player)
                    _ = DisconnectAsync("办公画面播放失败，" + error.Message);
            }));
        officePlayback = player;
        handle?.SetActive(true);
        string extension = player.Mode switch {
            OfficeWire.OfficeMode.ClearRfx => OfficeWire.ClearRfxExtensions,
            OfficeWire.OfficeMode.Yuv => OfficeWire.YuvExtensions,
            _ => OfficeWire.Extensions
        };
        await current.SendAsync(new { type = "office.start", id = pluginVideoId,
            kind = player.Tier, data = extension });
        if (session != current || officePlayback != player || IsDestroyed) return;
        pluginStop.Enabled = true;
        pluginStart.Visibility = ViewStates.Gone;
        pluginStop.Visibility = ViewStates.Visible;
        if (pluginPane.Landscape && !changingTier) ShowPluginTools(false);
        Window?.AddFlags(WindowManagerFlags.KeepScreenOn);
        _ = WatchOfficeAsync(current, player);
    }

    // 静止画面允许没有增量。只对首帧设超时，按实际经过时间统计图像负载，避免混入声音或文件流量。
    private async Task WatchOfficeAsync(PluginSessionClient current, OfficePlayback player)
    {
        string tier = VideoTransport.TierLabel(player.Tier);
        string route = current.OfficeRoute?.Label ?? "本地办公";
        status.Text = tier + " · " + route;
        pluginVideoStatus.Text = "正在等待" + tier + "首帧";
        long start = Environment.TickCount64, last = start, bytes = 0, updates = 0;
        while (session == current && officePlayback == player && !IsDestroyed)
        {
            await Task.Delay(1000);
            if (session != current || officePlayback != player || IsDestroyed) return;
            long now = Environment.TickCount64, total = player.Bytes, frames = player.Submitted;
            if (frames == 0 && now - start > 20000)
            {
                await DisconnectAsync("办公连接未收到首帧，请检查宿主桌面");
                return;
            }
            double seconds = Math.Max(0.001, (now - last) / 1000.0);
            pluginVideoStatus.Text = $"{player.Dimensions}{(player.Sampling is string sampling ? " · " + sampling : "")} · {(frames-updates)/seconds:F1} 次更新/秒 · 画面 {(total-bytes)*0.008/seconds:F1} kbps";
#if VD_TEST_PROFILE
            global::Android.Util.Log.Info("VDValidation", $"office tier={player.Tier} route={route} ms={now-start} size={player.Dimensions} frames={frames} bytes={total} copies={player.Copies} palettes={player.Palettes} filters={player.Filters} previews={player.Previews} sampling={player.Sampling ?? "legacy"} yuv={player.YuvBlocks} clear={player.ClearBlocks} rfx={player.RfxBlocks}");
#endif
            (last, bytes, updates) = (now, total, frames);
        }
    }
}
