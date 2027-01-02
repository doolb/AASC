using System.Globalization;
using System.Net;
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
    private ForwardOnlyConnection? forwardConnection;
    private OriginalTunnelClient? forwardOnlyTunnel => forwardConnection?.Tunnel;
    private CancellationTokenSource? forwardAttempt;
    private PortForwardManager? boundSessionPortForward;
    private bool forwardOnlyConnecting => forwardAttempt != null && forwardConnection == null;
    private string forwardOnlyHostName = "";
    private long lastPortForwardUiTick;
    private bool stoppingForward;
    private readonly List<(PortForwardRule Rule, TextBlock Label)> ruleLabels = [];

    private PortForwardStore GetPortForwardStore()
        => portForwardStore ??= new PortForwardStore(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AASC", "VDClient", "port-forwards.json"));

    private PortForwardManager? ActivePortForwardManager
        => forwardOnlyTunnel?.PortForward ?? boundSessionPortForward;

    private void InitializePortForward()
    {
        portForwardRules = GetPortForwardStore().Load();
        RuleEditor.IsExpanded = portForwardRules.Count == 0;
        RebuildRuleRows();
        RefreshPortForwardUi();
    }

    private void BindSessionPortForward(PortForwardManager? manager)
    {
        if (boundSessionPortForward != null)
            boundSessionPortForward.Changed = null;
        // 切页后可能已有独立转发。本次远控不抢占旧监听，也不能在旧隧道结束后悄悄换目标。
        boundSessionPortForward = forwardAttempt != null || stoppingForward ? null : manager;
        if (boundSessionPortForward != null)
        {
            boundSessionPortForward.ApplyRules(portForwardRules);
        }
        RefreshPortForwardUi();
    }

    private bool SavePortForwardRules(List<PortForwardRule> next)
    {
        try
        {
            GetPortForwardStore().Save(next);
            portForwardRules = next;
            RebuildRuleRows();
            boundSessionPortForward?.ApplyRules(portForwardRules);
            forwardOnlyTunnel?.PortForward?.ApplyRules(portForwardRules);
            RefreshPortForwardUi();
            RuleNotice.Text = "规则已保存";
            return true;
        }
        catch (Exception error)
        {
            RuleNotice.Text = "规则保存或应用失败，" + error.Message;
            SessionPortForwardStatus.Text = RuleNotice.Text;
            return false;
        }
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
            stateText = "尚未连接。确认规则后连接局域网或公网转发。";
        }

        if (PublicPortForwardStatus != null) PublicPortForwardStatus.Text = stateText;
        if (SessionPortForwardStatus != null) SessionPortForwardStatus.Text = stateText;
        bool idle = forwardAttempt == null && !stoppingForward && boundSessionPortForward == null;
        LanForwardCard.Visibility = ChoosePublicHost.Visibility = idle ? Visibility.Visible : Visibility.Collapsed;
        LanForwardDisconnect.Visibility = forwardAttempt == null ? Visibility.Collapsed : Visibility.Visible;
        LanForwardDisconnect.IsEnabled = !stoppingForward;
        LanForwardDisconnect.Content = forwardOnlyConnecting ? "取消连接" : "断开转发";
        ForwardRunning.Visibility = forwardAttempt != null || boundSessionPortForward != null ? Visibility.Visible : Visibility.Collapsed;
        UpdateRuleStatus(active);
    }

    private void RebuildRuleRows()
    {
        ruleLabels.Clear();
        RenderRuleRows(PublicPortForwardList);
        RenderRuleRows(SessionPortForwardList);
    }

    // 每秒只更新变化的文本，避免重建规则、丢掉键盘焦点或中断鼠标点击。
    private void UpdateRuleStatus(PortForwardManager? manager)
    {
        foreach ((PortForwardRule rule, TextBlock label) in ruleLabels)
        {
            PortForwardRuleStatus? state = manager?.GetStatus(rule.Id);
            string detail = !rule.Enabled ? "已停用"
                : manager == null ? "已启用，等待连接"
                : !string.IsNullOrEmpty(state?.Error) ? "异常：" + state.Error
                : state?.Running == true ? $"监听中 · {state.ActiveFlows} 路 · ↑{FormatBytes(state.TxBytes)} / ↓{FormatBytes(state.RxBytes)}"
                : "正在启动监听…";
            if (label.Text == detail) continue;
            label.Text = detail;
            if (rule.Enabled && !string.IsNullOrEmpty(state?.Error)) label.Foreground = Brushes.Crimson;
            else label.SetResourceReference(TextBlock.ForegroundProperty, "Color66758C");
        }
    }

    private void RenderRuleRows(StackPanel host)
    {
        host.Children.Clear();
        if (portForwardRules.Count == 0)
            host.Children.Add(new TextBlock { Text = "尚无规则，请在转发页添加 TCP 或 UDP 端口转发。", FontSize = 13 });
        foreach (PortForwardRule rule in portForwardRules)
        {
            StackPanel body = new();
            Border card = new()
            {
                CornerRadius = new CornerRadius(10), Child = body,
                Padding = new Thickness(12), Margin = new Thickness(0, 0, 0, 8)
            };
            card.SetResourceReference(Border.BackgroundProperty, "ColorF0F4F7");
            body.Children.Add(new TextBlock { Text = rule.Summary, FontWeight = FontWeights.SemiBold, FontSize = 13 });
            TextBlock label = new() { FontSize = 12, Margin = new Thickness(0, 4, 0, 4) };
            body.Children.Add(label);
            ruleLabels.Add((rule, label));
            WrapPanel row = new() { Margin = new Thickness(-4, 0, 0, 0) };
            body.Children.Add(row);
            Button toggle = new() { Content = rule.Enabled ? "停用" : "启用", MinHeight = 32, Padding = new Thickness(10, 4, 10, 4) };
            toggle.Click += (_, _) => SavePortForwardRules(portForwardRules.Select(r =>
                r.Id == rule.Id ? r with { Enabled = !r.Enabled } : r).ToList());
            Button delete = new() { Content = "删除", MinHeight = 32, Padding = new Thickness(10, 4, 10, 4) };
            delete.Click += (_, _) =>
            {
                if (MessageBox.Show(this, rule.Summary, "删除转发规则？", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes)
                    SavePortForwardRules(portForwardRules.Where(r => r.Id != rule.Id).ToList());
            };
            row.Children.Add(toggle);
            row.Children.Add(delete);
            host.Children.Add(card);
        }
    }

    private static string FormatBytes(long bytes)
    {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return (bytes / 1024d).ToString("F1", CultureInfo.InvariantCulture) + " KiB";
        return (bytes / (1024d * 1024d)).ToString("F2", CultureInfo.InvariantCulture) + " MiB";
    }

    private void PfDirectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (PfLocalPortLabel == null || PfRemoteHostLabel == null || PfRemotePortLabel == null || PfBindAllLabel == null) return;
        bool reverse = PfDirectionBox?.SelectedIndex == 1;
        PfLocalPortLabel.Text = reverse ? "本地目标端口（1–65535）" : "本地监听端口（1024–65535）";
        PfRemoteHostLabel.Text = reverse ? "本地目标 IP（本机回环或私网）" : "远端目标 IP（宿主回环或私网）";
        PfRemotePortLabel.Text = reverse ? "远端监听端口（1024–65535）" : "远端目标端口（1–65535）";
        PfBindAllLabel.Text = reverse ? "允许远端局域网访问远端监听（默认仅宿主本机）" : "允许局域网访问本地监听（默认仅本机）";
    }

    private void AddPortForwardRuleClick(object sender, RoutedEventArgs e)
    {
        try
        {
            string proto = PfProtocolBox.SelectedIndex == 1 ? "udp" : "tcp";
            string direction = PfDirectionBox?.SelectedIndex == 1 ? "reverse" : "forward";
            bool reverse = direction == "reverse";
            if (!int.TryParse(PfLocalPortBox.Text.Trim(), out int localPort))
                throw new ArgumentException(reverse ? "请填写有效的本地目标端口（1–65535）" : "请填写有效的本地监听端口（1024–65535）");
            if (!int.TryParse(PfRemotePortBox.Text.Trim(), out int remotePort))
                throw new ArgumentException(reverse ? "请填写有效的远端监听端口（1024–65535）" : "请填写有效的远端目标端口（1–65535）");
            if (reverse)
            {
                if (portForwardRules.Any(r => r.IsReverse && r.Protocol == proto && r.RemotePort == remotePort))
                    throw new ArgumentException($"已存在相同协议和远端监听端口的反向规则（{proto.ToUpperInvariant()} {remotePort}）");
            }
            else
            {
                if (portForwardRules.Any(r => !r.IsReverse && r.Protocol == proto && r.LocalPort == localPort))
                    throw new ArgumentException($"已存在相同协议和本地端口的规则（{proto.ToUpperInvariant()} {localPort}）");
            }
            var rule = PortForwardRule.Normalize(new PortForwardRule(
                "",
                PfNameBox.Text,
                proto,
                localPort,
                PfBindAllCheck.IsChecked == true,
                PfRemoteHostBox.Text,
                remotePort,
                Enabled: true,
                Direction: direction));
            if (portForwardRules.Count >= 32) throw new ArgumentException("每台控制端最多保存 32 条规则");
            if (SavePortForwardRules([.. portForwardRules, rule]))
            {
                PfNameBox.Clear();
                RuleEditor.IsExpanded = false;
            }
        }
        catch (Exception ex)
        {
            RuleNotice.Text = "添加规则失败：" + ex.Message;
        }
    }

    private async void PublicForwardOnlyClick(object sender, RoutedEventArgs e) => await ConnectPublicGatewayAsync();

    private async Task ConnectPublicGatewayAsync()
    {
        if (forwardAttempt != null || stoppingForward || boundSessionPortForward != null)
        {
            PublicRelayStatus.Text = "请先在转发页查看并断开当前转发";
            return;
        }
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null) { RenderPublicRelayView(); return; }
        if (SelectedPublicHost is not RelayDevice host)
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

        try
        {
            TunnelSettings settings = TunnelSettings.Parse(IPAddress.Loopback, true,
                host.Gateway.Name, host.Gateway.Port.ToString(CultureInfo.InvariantCulture),
                host.Gateway.Fingerprint, profile.RelayUrl, profile.RelayPin, host.Id, profile.StunUrl);
            ForwardOnlyRequest request = new(settings, GetPublicRelayStore(), profile.DeviceId, CanUsePublicTurn(profile) && PublicAllowTurnCheck.IsChecked == true) { WindowsPublic = true };
            await StartForwardOnlyAsync(request, host.Name);
        }
        catch (Exception error) { PublicRelayStatus.Text = error.Message; }
    }

    private static RelayAccountStore LanStore() => new(Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AASC", "VDClient", "lan-forward-identity"));

    private void LanForwardClick(object sender, RoutedEventArgs e)
    {
        SelectPage(ClientPage.Forward);
    }

    private void LanForwardAuthClick(object sender, RoutedEventArgs e) => EnsureLanIdentity();

    private void EnsureLanIdentity()
    {
        bool directory = LanUseDirectory.IsChecked == true;
        LanDirectoryIdentity.Visibility = directory ? Visibility.Visible : Visibility.Collapsed;
        LanStaticIdentity.Visibility = directory ? Visibility.Collapsed : Visibility.Visible;
        if (directory || LanControllerPin.Text.Length == 64) return;
        try { LanControllerPin.Text = ForwardOnlyRequest.OfflineFingerprint(LanStore()); }
        catch (Exception error) { LanControllerPin.Clear(); SetPortForwardNotice(error.Message); }
    }

    private void CopyLanPinClick(object sender, RoutedEventArgs e)
    {
        if (LanControllerPin.Text.Length != 64) return;
        try { Clipboard.SetText(LanControllerPin.Text); SetPortForwardNotice("已复制本机控制证书指纹"); }
        catch (Exception) { SetPortForwardNotice("剪贴板不可用，请手动复制指纹"); }
    }

    private async void LanForwardConnectClick(object sender, RoutedEventArgs e) => await ConnectLanGatewayAsync();

    private async Task ConnectLanGatewayAsync()
    {
        if (forwardAttempt != null) return;
        try
        {
            ForwardOnlyRequest request = ForwardOnlyRequest.Lan(LanForwardAddress.Text, LanForwardPort.Text,
                LanGatewayPin.Text, LanStore(), GetPublicRelayStore(), LanUseDirectory.IsChecked == true, LanHostId.Text);
            await StartForwardOnlyAsync(request, request.Settings.Gateway.Authority);
        }
        catch (Exception error) { SetPortForwardNotice(error.Message); }
    }

    private async Task StartForwardOnlyAsync(ForwardOnlyRequest request, string name)
    {
        if (forwardAttempt != null || stoppingForward || boundSessionPortForward != null) return;
        CancellationTokenSource attempt = new();
        forwardAttempt = attempt;
        forwardOnlyHostName = name;
        if (request.Settings.Reverse)
        {
            pages.OpenPublicForward();
            RenderPage();
            ForwardPanel.ScrollToTop();
        }
        RefreshPortForwardUi();
        CancellationToken token = attempt.Token;
        try
        {
            // 旧尝试可能在断开后才完成，回调必须核对当前尝试，不能关闭新隧道或重开监听。
            ForwardOnlyConnection created = await Task.Run(() => ForwardOnlyConnection.ConnectAsync(request,
                message => Dispatcher.BeginInvoke(() =>
                {
                    if (forwardAttempt == attempt && forwardOnlyConnecting) SetPortForwardNotice(message);
                }),
                error => Dispatcher.BeginInvoke(async () =>
                {
                    if (forwardAttempt == attempt) await StopForwardOnlyTunnelAsync("转发连接已断开，" + error.GetBaseException().Message);
                }), token), token);
            if (forwardAttempt != attempt)
            {
                await created.DisposeAsync();
                return;
            }
            forwardConnection = created;
            if (created.Tunnel.PortForward is { } manager)
            {
                manager.ApplyRules(portForwardRules);
            }
            if (request.Settings.Reverse) PublicRelayStatus.Text = $"仅端口转发已连接「{name}」 · {created.Tunnel.PathLabel}";
            RefreshPortForwardUi();
        }
        catch (Exception error)
        {
            if (forwardAttempt == attempt) await StopForwardOnlyTunnelAsync("连接失败，" + error.GetBaseException().Message);
        }
    }

    private async void PublicForwardDisconnectClick(object sender, RoutedEventArgs e)
        => await StopForwardOnlyTunnelAsync("已断开仅端口转发隧道");

    private async Task StopForwardOnlyTunnelAsync(string? reason = null)
    {
        CancellationTokenSource? attempt = forwardAttempt;
        if (attempt == null) return;
        stoppingForward = true;
        forwardAttempt = null;
        LanForwardDisconnect.IsEnabled = false;
        ForwardOnlyConnection? current = forwardConnection;
        forwardConnection = null;
        if (current?.Tunnel.PortForward is { } manager) manager.Changed = null;
        attempt?.Cancel();
        attempt?.Dispose();
        if (current != null)
        {
            try { await current.DisposeAsync(); } catch (Exception) { }
        }
        stoppingForward = false;
        if (closing || closed) return;
        RefreshPortForwardUi();
        ClientPage previous = pages.Current;
        pages.EndForward();
        if (previous != pages.Current || pages.Current == ClientPage.Forward) RenderPage();
        if (string.IsNullOrEmpty(reason)) return;
        SetPortForwardNotice(reason);
        if (pages.Current == ClientPage.Devices) PublicRelayStatus.Text = reason;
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
