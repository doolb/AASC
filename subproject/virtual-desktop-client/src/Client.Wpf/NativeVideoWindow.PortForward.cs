using System.Globalization;
using System.Net;
using System.Security.Cryptography.X509Certificates;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>WPF 端口转发（Phase 4B）：支持随远控会话生效，或通过「仅端口转发（无画面）」独立轻量隧道运行，支持 TCP/UDP 与远端局域网私网目标。</summary>
public partial class NativeVideoWindow
{
    private PortForwardStore? portForwardStore;
    private List<PortForwardRule> portForwardRules = [];
    private OriginalTunnelClient? forwardOnlyTunnel;
    private X509Certificate2? forwardOnlyCert;
    private PortForwardManager? boundSessionPortForward;
    private bool forwardOnlyConnecting;
    private string forwardOnlyHostName = "";
    private long lastPortForwardUiTick;

    private PortForwardStore GetPortForwardStore()
        => portForwardStore ??= new PortForwardStore(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AASC", "VDClient", "port-forwards.json"));

    private PortForwardManager? ActivePortForwardManager
        => boundSessionPortForward ?? forwardOnlyTunnel?.PortForward;

    private void InitializePortForward()
    {
        portForwardRules = GetPortForwardStore().Load();
        RefreshPortForwardUi();
    }

    private void BindSessionPortForward(PortForwardManager? manager)
    {
        if (boundSessionPortForward != null)
            boundSessionPortForward.Changed = null;
        boundSessionPortForward = manager;
        if (manager != null)
        {
            manager.Changed = () => Dispatcher.BeginInvoke(RefreshPortForwardUi);
            manager.ApplyRules(portForwardRules);
        }
        RefreshPortForwardUi();
    }

    private void ApplyPortForwardRulesToActive()
    {
        try { GetPortForwardStore().Save(portForwardRules); }
        catch (Exception ex) { SetPortForwardNotice("保存规则失败：" + ex.Message); }
        boundSessionPortForward?.ApplyRules(portForwardRules);
        forwardOnlyTunnel?.PortForward?.ApplyRules(portForwardRules);
        RefreshPortForwardUi();
    }

    private void SetPortForwardNotice(string message)
    {
        if (PublicPortForwardStatus != null) PublicPortForwardStatus.Text = message;
        if (SessionPortForwardStatus != null) SessionPortForwardStatus.Text = message;
    }

    private void RefreshPortForwardUi()
    {
        var active = ActivePortForwardManager;
        string stateText;
        if (forwardOnlyConnecting)
        {
            stateText = $"正在建立轻量端口转发隧道（{forwardOnlyHostName}）…";
        }
        else if (forwardOnlyTunnel != null)
        {
            string rtt = forwardOnlyTunnel.TunnelRttMs is { } ms ? $" · RTT {ms} ms" : "";
            stateText = $"轻量仅转发已连接：{forwardOnlyHostName} · {forwardOnlyTunnel.PathLabel}{rtt}";
        }
        else if (boundSessionPortForward != null)
        {
            stateText = "已随当前公网远控隧道自动启用端口转发";
        }
        else
        {
            stateText = "未连接转发隧道：可点击上方「仅端口转发（无画面）」或连接公网桌面后自动生效";
        }

        if (PublicPortForwardStatus != null) PublicPortForwardStatus.Text = stateText;
        if (SessionPortForwardStatus != null) SessionPortForwardStatus.Text = stateText;
        if (PublicForwardOnlyButton != null)
            PublicForwardOnlyButton.IsEnabled = !publicRelayBusy && !forwardOnlyConnecting && forwardOnlyTunnel == null;
        if (PublicForwardDisconnectButton != null)
            PublicForwardDisconnectButton.Visibility = (forwardOnlyTunnel != null || forwardOnlyConnecting)
                ? Visibility.Visible : Visibility.Collapsed;

        RenderRuleRows(PublicPortForwardList, active);
        RenderRuleRows(SessionPortForwardList, active);
    }

    private void RenderRuleRows(StackPanel? host, PortForwardManager? active)
    {
        if (host == null) return;
        host.Children.Clear();
        if (portForwardRules.Count == 0)
        {
            host.Children.Add(new TextBlock
            {
                Text = "暂无端口转发规则。支持转发宿主机本机（127.0.0.1 / ::1）及宿主机局域网私网 IP（10/8、172.16/12、192.168/16、fc00::/7、fe80::/10）。",
                FontSize = 12,
                Foreground = (Brush)FindResource("Color66758C"),
                Margin = new Thickness(0, 4, 0, 4)
            });
            return;
        }

        foreach (var rule in portForwardRules)
        {
            var r = rule;
            var status = active?.GetStatus(r.Id);
            string detail;
            if (!r.Enabled) detail = "已停用";
            else if (active == null) detail = "已启用（等待隧道连接）";
            else if (!string.IsNullOrEmpty(status?.Error)) detail = "异常：" + status.Error;
            else if (status?.Running == true) detail = $"监听中 · {status.ActiveFlows} 路 · ↑{FormatBytes(status.TxBytes)} / ↓{FormatBytes(status.RxBytes)}";
            else detail = "正在启动监听…";

            var card = new Border
            {
                Background = (Brush)FindResource("ColorF0F4F7"),
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(10, 8, 10, 8),
                Margin = new Thickness(0, 4, 0, 4)
            };
            var grid = new Grid();
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var info = new StackPanel();
            info.Children.Add(new TextBlock { Text = r.Summary, FontWeight = FontWeights.SemiBold, FontSize = 13 });
            info.Children.Add(new TextBlock
            {
                Text = detail,
                FontSize = 11,
                Foreground = !string.IsNullOrEmpty(status?.Error)
                    ? Brushes.Crimson
                    : (Brush)FindResource("Color66758C"),
                Margin = new Thickness(0, 2, 0, 0)
            });
            Grid.SetColumn(info, 0);
            grid.Children.Add(info);

            var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var toggleBtn = new Button
            {
                Content = r.Enabled ? "停用" : "启用",
                Padding = new Thickness(8, 4, 8, 4),
                MinHeight = 30
            };
            toggleBtn.Click += (_, _) =>
            {
                int idx = portForwardRules.FindIndex(x => x.Id == r.Id);
                if (idx >= 0)
                {
                    portForwardRules[idx] = r with { Enabled = !r.Enabled };
                    ApplyPortForwardRulesToActive();
                }
            };
            var delBtn = new Button
            {
                Content = "删除",
                Padding = new Thickness(8, 4, 8, 4),
                MinHeight = 30
            };
            delBtn.Click += (_, _) =>
            {
                portForwardRules.RemoveAll(x => x.Id == r.Id);
                ApplyPortForwardRulesToActive();
            };
            actions.Children.Add(toggleBtn);
            actions.Children.Add(delBtn);
            Grid.SetColumn(actions, 1);
            grid.Children.Add(actions);

            card.Child = grid;
            host.Children.Add(card);
        }
    }

    private static string FormatBytes(long bytes)
    {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return (bytes / 1024d).ToString("F1", CultureInfo.InvariantCulture) + " KiB";
        return (bytes / (1024d * 1024d)).ToString("F2", CultureInfo.InvariantCulture) + " MiB";
    }

    private void AddPortForwardRuleClick(object sender, RoutedEventArgs e)
    {
        try
        {
            string proto = PfProtocolBox.SelectedIndex == 1 ? "udp" : "tcp";
            if (!int.TryParse(PfLocalPortBox.Text.Trim(), out int localPort))
                throw new ArgumentException("请填写有效的本地端口（1024–65535）");
            if (!int.TryParse(PfRemotePortBox.Text.Trim(), out int remotePort))
                throw new ArgumentException("请填写有效的远端目标端口（1–65535）");
            if (portForwardRules.Any(r => r.Protocol == proto && r.LocalPort == localPort))
                throw new ArgumentException($"已存在相同协议和本地端口的规则（{proto.ToUpperInvariant()} {localPort}）");
            var rule = PortForwardRule.Normalize(new PortForwardRule(
                "",
                PfNameBox.Text,
                proto,
                localPort,
                PfBindAllCheck.IsChecked == true,
                PfRemoteHostBox.Text,
                remotePort,
                Enabled: true));
            portForwardRules.Add(rule);
            PfNameBox.Clear();
            ApplyPortForwardRulesToActive();
        }
        catch (Exception ex)
        {
            SetPortForwardNotice("添加规则失败：" + ex.Message);
        }
    }

    private async void PublicForwardOnlyClick(object sender, RoutedEventArgs e)
    {
        if (forwardOnlyConnecting || forwardOnlyTunnel != null) return;
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null) { RenderPublicRelayView(); return; }
        if (PublicHostsList.SelectedItem is not RelayDevice host)
        {
            PublicRelayStatus.Text = "请先在列表中选择一台公网电脑";
            return;
        }
        if (host.Gateway == null)
        {
            PublicRelayStatus.Text = "该电脑尚未上报网关元数据，请先在宿主确认已连接 Relay";
            return;
        }
        var tofu = GetPublicRelayStore().CheckGatewayTofu(host.Id, host.Gateway.Fingerprint);
        if (tofu == GatewayTofuStatus.Changed)
        {
            var answer = MessageBox.Show(
                $"电脑「{host.Name}」的网关证书指纹已变更（{host.Gateway.Fingerprint[..16]}…），确认该电脑重新初始化过证书才继续。",
                "网关证书指纹变更提醒", MessageBoxButton.YesNo, MessageBoxImage.Warning);
            if (answer != MessageBoxResult.Yes) return;
            GetPublicRelayStore().AcceptGatewayPin(host.Id, host.Gateway.Fingerprint);
        }
        else if (tofu == GatewayTofuStatus.FirstUse)
        {
            GetPublicRelayStore().AcceptGatewayPin(host.Id, host.Gateway.Fingerprint);
        }

        forwardOnlyConnecting = true;
        forwardOnlyHostName = host.Name;
        RefreshPortForwardUi();
        X509Certificate2? cert = null;
        try
        {
            bool allowTurn = PublicAllowTurnCheck.IsChecked == true;
            var settings = TunnelSettings.Parse(IPAddress.Loopback, true,
                host.Gateway.Name, host.Gateway.Port.ToString(CultureInfo.InvariantCulture),
                host.Gateway.Fingerprint, profile.RelayUrl, profile.RelayPin, host.Id, profile.StunUrl);
            (cert, _) = GetPublicRelayStore().EnsureCertificate(profile.DeviceName);
            var options = new OriginalTunnelOptions(settings.Gateway, settings.GatewayPin, cert,
                settings.Directory, settings.DirectoryPin, settings.HostId, settings.Stun, true)
            {
                AllowTurn = allowTurn,
                EnableForward = true,
                ForwardOnly = true,
                Progress = msg => Dispatcher.BeginInvoke(() => { if (forwardOnlyConnecting) SetPortForwardNotice(msg); })
            };
            var created = await OriginalTunnelClient.ConnectAsync(options, err =>
            {
                Dispatcher.BeginInvoke(async () =>
                {
                    await StopForwardOnlyTunnelAsync("仅端口转发连接已断开：" + err.GetBaseException().Message);
                });
            }, CancellationToken.None);

            forwardOnlyTunnel = created;
            forwardOnlyCert = cert;
            cert = null;
            if (created.PortForward != null)
            {
                created.PortForward.Changed = () => Dispatcher.BeginInvoke(RefreshPortForwardUi);
                created.PortForward.ApplyRules(portForwardRules);
            }
            PublicRelayStatus.Text = $"仅端口转发（无画面）已连接「{host.Name}」 · {created.PathLabel}";
        }
        catch (Exception ex)
        {
            cert?.Dispose();
            PublicRelayStatus.Text = "仅端口转发连接失败：" + ex.GetBaseException().Message;
        }
        finally
        {
            forwardOnlyConnecting = false;
            RefreshPortForwardUi();
        }
    }

    private async void PublicForwardDisconnectClick(object sender, RoutedEventArgs e)
        => await StopForwardOnlyTunnelAsync("已断开仅端口转发隧道");

    private async Task StopForwardOnlyTunnelAsync(string? reason = null)
    {
        var tunnel = forwardOnlyTunnel;
        forwardOnlyTunnel = null;
        var cert = forwardOnlyCert;
        forwardOnlyCert = null;
        if (tunnel != null)
        {
            if (tunnel.PortForward != null) tunnel.PortForward.Changed = null;
            try { await tunnel.DisposeAsync(); } catch (Exception) { }
        }
        cert?.Dispose();
        forwardOnlyConnecting = false;
        RefreshPortForwardUi();
        if (!string.IsNullOrEmpty(reason)) PublicRelayStatus.Text = reason;
    }

    private void TickPortForwardMetrics()
    {
        if (ActivePortForwardManager == null) return;
        long now = Environment.TickCount64;
        if (now - lastPortForwardUiTick < 1000) return;
        lastPortForwardUiTick = now;
        RefreshPortForwardUi();
    }
}
