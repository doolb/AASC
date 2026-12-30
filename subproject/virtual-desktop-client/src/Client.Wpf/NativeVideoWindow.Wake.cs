using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private CancellationTokenSource? wakeWait;

    private void CancelWakeClick(object sender, RoutedEventArgs e) => wakeWait?.Cancel();

    private bool CurrentWakeTarget(RelayAccountProfile profile, RelayDevice host)
    {
        var current = GetPublicRelayStore().LoadProfile();
        return !closing && !closed && pages.Current == ClientPage.Devices &&
            current?.DeviceId == profile.DeviceId && current.RelayUrl == profile.RelayUrl &&
            current.Account == profile.Account && current.RelayPin == profile.RelayPin &&
            publicHosts.Any(device => device.Id == host.Id && PublicHostList.CanWake(device));
    }

    private async void ShowWakeHelpers(Button button, RelayDevice host)
    {
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null || publicRelayBusy || !CurrentWakeTarget(profile, host)) return;
        SetPublicRelayBusy(true);
        try
        {
            PublicRelayStatus.Text = "正在查找同一局域网的在线电脑…";
            var (identity, id) = GetPublicRelayStore().EnsureCertificate(profile.DeviceName);
            using var cert = identity;
            if (id != profile.DeviceId) throw new InvalidOperationException("本机身份已变化，请重新绑定");
            var helpers = await RelayDirectoryClient.WakeOptionsAsync(new Uri(profile.RelayUrl), profile.RelayPin,
                cert, host.Id, CancellationToken.None);
            if (!CurrentWakeTarget(profile, host) || !button.IsLoaded) return;
            if (helpers.Length == 0)
            {
                PublicRelayStatus.Text = "没有匹配的转发电脑。请确认两台电脑都已用新版宿主联网登记，且同网段至少有一台在线。";
                return;
            }
            PublicRelayStatus.Text = $"请选择代为唤醒「{host.Name}」的在线电脑";
            var menu = new ContextMenu { PlacementTarget = button, Placement = PlacementMode.Bottom };
            void Add(string label, string? helper)
            {
                var item = new MenuItem { Header = label };
                item.Click += (_, _) => WakePublicHost(profile, host, helper);
                menu.Items.Add(item);
            }
            if (helpers.Any(h => h.Automatic)) Add("自动选择同一公网出口的电脑", null);
            foreach (var helper in helpers)
                Add($"{helper.Name} · {helper.Id[..8]}" + (helper.Automatic ? "" : "（请确认同一局域网）"), helper.Id);
            menu.IsOpen = true;
        }
        catch (Exception ex) { PublicRelayStatus.Text = "查询转发电脑失败：" + ex.Message; }
        finally { SetPublicRelayBusy(false); }
    }

    private async void WakePublicHost(RelayAccountProfile profile, RelayDevice host, string? helper)
    {
        if (publicRelayBusy || !CurrentWakeTarget(profile, host)) return;
        SetPublicRelayBusy(true);
        using var wait = new CancellationTokenSource(TimeSpan.FromSeconds(90));
        wakeWait = wait;
        CancelWake.Visibility = Visibility.Visible;
        try
        {
            var (identity, id) = GetPublicRelayStore().EnsureCertificate(profile.DeviceName);
            using var cert = identity;
            if (id != profile.DeviceId) throw new InvalidOperationException("本机身份已变化，请重新绑定");
            var url = new Uri(profile.RelayUrl);
            PublicRelayStatus.Text = $"正在请求唤醒「{host.Name}」…";
            string result = await RelayDirectoryClient.WakeAsync(url, profile.RelayPin, cert, host.Id, helper, wait.Token);
            if (result != "sent")
            {
                PublicRelayStatus.Text = result switch
                {
                    "busy" => "请求过于频繁或转发电脑忙，请稍后重试",
                    "timeout" => "未收到转发电脑的回执，请刷新设备列表",
                    "unavailable" => "设备状态已变化，请刷新后重试",
                    _ => "转发电脑未能发送唤醒包，请检查网卡和局域网"
                };
                return;
            }
            // 只发起一次唤醒。后续轮询只读目录，不把 UDP 已发送当作对方已开机。
            PublicRelayStatus.Text = $"已发送 3 次唤醒包，正在等待「{host.Name}」上线…";
            while (CurrentWakeTarget(profile, host))
            {
                await Task.Delay(3000, wait.Token);
                var devices = await RelayDirectoryClient.ListAsync(url, profile.RelayPin, cert, wait.Token);
                wait.Token.ThrowIfCancellationRequested();
                if (!CurrentWakeTarget(profile, host)) return;
                var target = devices.FirstOrDefault(d => d.Id == host.Id);
                if (target != null && PublicHostList.CanWake(target)) continue;
                publicHosts = PublicHostList.Hosts(devices);
                RenderPublicHosts();
                PublicRelayStatus.Text = target?.Online == true ? $"「{host.Name}」已上线" : "目标已移除或授权已变化";
                return;
            }
        }
        catch (OperationCanceledException) when (wait.IsCancellationRequested)
        {
            PublicRelayStatus.Text = "已停止等待，请刷新查看设备状态。若仍离线，请检查目标电脑的网络唤醒设置。";
        }
        catch (Exception ex) { PublicRelayStatus.Text = "唤醒或查询状态失败：" + ex.Message; }
        finally
        {
            wakeWait = null;
            CancelWake.Visibility = Visibility.Collapsed;
            SetPublicRelayBusy(false);
        }
    }
}
