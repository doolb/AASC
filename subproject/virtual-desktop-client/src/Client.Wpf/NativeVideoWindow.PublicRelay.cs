using System.Windows;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>WPF 独立「连接公网」页签：切入时自动加载本机绑定状态与公网电脑列表，支持一次性绑定码、2FA 绑定与一键反向连接。</summary>
public partial class NativeVideoWindow
{
    private RelayAccountStore? publicRelayStore;
    private OriginalTunnelOptions? pendingPublicTunnel;
    private bool publicRelayBusy;
    private long publicRelayRefreshGeneration;

    private RelayAccountStore GetPublicRelayStore()
        => publicRelayStore ??= new RelayAccountStore(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AASC", "VDClient", "relay-identity"));

    private void PublicRelayClick(object sender, RoutedEventArgs e)
    {
        annotations?.Leave();
        SetDrawer(false);
        HomePanel.Visibility = Visibility.Collapsed;
        WorkspacePanel.Visibility = Visibility.Collapsed;
        PublicRelayPanel.Visibility = Visibility.Visible;
        Navigation.Visibility = PageHeader.Visibility = Visibility.Visible;
        NavigationColumn.Width = new GridLength(164);
        ToolEntry.Visibility = Visibility.Collapsed;
        PageTitle.Text = "连接公网";
        if (string.IsNullOrWhiteSpace(PublicDeviceNameBox.Text)) PublicDeviceNameBox.Text = Environment.MachineName;
        if (string.IsNullOrWhiteSpace(PublicStreamerAccountBox.Text)) PublicStreamerAccountBox.Text = Account.Text.Trim();
        var profile = RenderPublicRelayView();
        if (profile != null && !publicRelayBusy) _ = RefreshPublicHostsAsync();
    }

    private RelayAccountProfile? RenderPublicRelayView()
    {
        var profile = GetPublicRelayStore().LoadProfile();
        bool bound = profile != null;
        PublicRelayUnboundCard.Visibility = bound ? Visibility.Collapsed : Visibility.Visible;
        PublicRelayBoundCard.Visibility = bound ? Visibility.Visible : Visibility.Collapsed;
        if (bound && profile != null)
        {
            string shortId = profile.DeviceId.Length > 12 ? profile.DeviceId[..12] + "…" : profile.DeviceId;
            PublicBoundSummary.Text = $"账号：{profile.Account} · 设备：{profile.DeviceName}（{shortId}）\n服务：{profile.RelayUrl}";
        }
        else
        {
            PublicRelayStatus.Text = "本机尚未绑定公网 Relay，请粘贴服务器生成的一次性绑定码或用 2FA 绑定";
        }
        return profile;
    }

    private void SetPublicRelayBusy(bool busy)
    {
        publicRelayBusy = busy;
        PublicBindUriButton.IsEnabled = PublicBind2FaButton.IsEnabled = PublicRefreshButton.IsEnabled = PublicConnectHostButton.IsEnabled = !busy;
    }

    private async void PublicBindUriClick(object sender, RoutedEventArgs e)
    {
        if (publicRelayBusy) return;
        SetPublicRelayBusy(true);
        try
        {
            var bind = RelayBindUri.Parse(PublicBindUriBox.Text);
            if (bind.Role != "controller") throw new ArgumentException("该绑定码为宿主角色，请在服务器使用默认控制端角色重新生成");
            PublicRelayStatus.Text = "正在生成本机设备证书并向公网 Relay 完成绑定…";
            using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            var profile = await GetPublicRelayStore().BindWithUriAsync(bind, PublicDeviceNameBox.Text, cancel.Token);
            PublicBindUriBox.Clear();
            PublicRelayStatus.Text = $"绑定成功（账号 {profile.Account}），正在刷新公网电脑列表…";
            RenderPublicRelayView();
            SetPublicRelayBusy(false);
            await RefreshPublicHostsAsync();
        }
        catch (Exception ex)
        {
            PublicRelayStatus.Text = "绑定失败：" + ex.GetBaseException().Message;
            SetPublicRelayBusy(false);
        }
    }

    private async void PublicBind2FaClick(object sender, RoutedEventArgs e)
    {
        if (publicRelayBusy) return;
        string pwd = PublicPasswordBox.Password;
        string code = PublicTotpBox.Text.Trim();
        PublicPasswordBox.Clear();
        PublicTotpBox.Clear();
        SetPublicRelayBusy(true);
        try
        {
            if (!Uri.TryCreate(PublicRelayUrlBox.Text.Trim(), UriKind.Absolute, out var relayUri))
                throw new ArgumentException("请填写有效的 Relay WSS 地址");
            string acct = PublicAccountBox.Text.Trim();
            if (acct.Length == 0 || pwd.Length == 0 || code.Length == 0)
                throw new ArgumentException("请填写账号、口令与 6 位 2FA 验证码（或恢复码）");
            bool isTotp = code.Length == 6 && code.All(char.IsDigit);
            PublicRelayStatus.Text = "正在生成本机设备证书并校验两步认证…";
            using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            var profile = await GetPublicRelayStore().BindWith2FaAsync(
                relayUri, PublicRelayPinBox.Text, PublicStunBox.Text, acct, pwd,
                isTotp ? code : null, isTotp ? null : code, PublicDeviceNameBox.Text, cancel.Token);
            PublicRelayStatus.Text = $"2FA 绑定成功（账号 {profile.Account}），正在刷新公网电脑列表…";
            RenderPublicRelayView();
            SetPublicRelayBusy(false);
            await RefreshPublicHostsAsync();
        }
        catch (Exception ex)
        {
            PublicRelayStatus.Text = "2FA 绑定失败：" + ex.GetBaseException().Message;
            SetPublicRelayBusy(false);
        }
    }

    private async void PublicRefreshClick(object sender, RoutedEventArgs e) => await RefreshPublicHostsAsync();

    private async Task RefreshPublicHostsAsync()
    {
        long refreshGeneration = ++publicRelayRefreshGeneration;
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null || publicRelayBusy) return;
        SetPublicRelayBusy(true);
        PublicRelayStatus.Text = "正在读取公网证书并查询同账号电脑…";
        try
        {
            var (cert, _) = GetPublicRelayStore().OpenCertificateSession(profile.DeviceName);
            RelayDevice[] devices;
            using (cert)
            {
                PublicRelayStatus.Text = $"正在查询 Relay…证书私钥={cert.HasPrivateKey}，主题={cert.Subject}";
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                devices = await RelayDirectoryClient.ListAsync(new Uri(profile.RelayUrl), profile.RelayPin, cert, cancel.Token);
            }
            if (refreshGeneration != publicRelayRefreshGeneration) return;
            var hosts = devices.Where(d => d.Role == "host").OrderByDescending(d => d.ReverseOnline).ThenByDescending(d => d.Online).ToArray();
            PublicHostsList.ItemsSource = hosts;
            if (hosts.Length > 0 && PublicHostsList.SelectedIndex < 0) PublicHostsList.SelectedIndex = 0;
            PublicRelayStatus.Text = $"已刷新：找到 {hosts.Length} 台同账号电脑（公网就绪 {hosts.Count(h => h.ReverseOnline)} 台）";
        }
        catch (Exception ex)
        {
            if (refreshGeneration == publicRelayRefreshGeneration)
            {
                Exception baseError = ex.GetBaseException();
                PublicRelayStatus.Text = $"查询公网电脑失败 [{ex.GetType().Name}/{baseError.GetType().Name}]：{baseError.Message}";
            }
        }
        finally
        {
            SetPublicRelayBusy(false);
        }
    }


    private async void PublicConnectHostClick(object sender, RoutedEventArgs e)
    {
        if (session != null || connecting || disconnecting) { PublicRelayStatus.Text = "请先断开当前连接"; return; }
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null) { RenderPublicRelayView(); return; }
        if (PublicHostsList.SelectedItem is not RelayDevice host) { PublicRelayStatus.Text = "请先在列表中选择一台公网电脑"; return; }
        string streamerAccount = PublicStreamerAccountBox.Text.Trim();
        if (host.Gateway == null) { PublicRelayStatus.Text = "该电脑尚未上报网关元数据，请先在宿主运行 BrowserMedia --setup-relay 并确认已连接 Relay"; return; }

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
            var settings = TunnelSettings.Parse(System.Net.IPAddress.Loopback, true,
                host.Gateway.Name, host.Gateway.Port.ToString(System.Globalization.CultureInfo.InvariantCulture),
                host.Gateway.Fingerprint, profile.RelayUrl, profile.RelayPin, host.Id, profile.StunUrl);
            var (cert, _) = GetPublicRelayStore().OpenCertificateSession(profile.DeviceName);
            pendingPublicTunnel?.Certificate.Dispose();
            pendingPublicTunnel = new OriginalTunnelOptions(settings.Gateway, settings.GatewayPin, cert,
                settings.Directory, settings.DirectoryPin, settings.HostId, settings.Stun, true)
            { AllowTurn = true };

            Account.Text = streamerAccount;
            ConnectionMode.SelectedIndex = 2;
            TunnelReverseRelay.IsChecked = true;
            TunnelAllowTurn.IsChecked = true;
            PublicRelayStatus.Text = $"正在通过公网 Relay 连接「{host.Name}」…";
            await ConnectAsync();
        }
        catch (Exception ex)
        {
            pendingPublicTunnel?.Certificate.Dispose();
            pendingPublicTunnel = null;
            PublicRelayStatus.Text = "公网连接失败：" + ex.GetBaseException().Message;
        }
    }

    private void PublicUnbindClick(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show("将删除本机自动生成的公网设备证书与绑定记录，确认解绑？", "解绑公网身份",
            MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        GetPublicRelayStore().Unbind();
        PublicHostsList.ItemsSource = null;
        RenderPublicRelayView();
    }
}
