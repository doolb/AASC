using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Shared;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient;

/// <summary>设备页异步加载绑定状态与公网电脑列表，支持手机扫码审批加入、一次性绑定码、2FA 绑定与一键反向连接。</summary>
public partial class NativeVideoWindow
{
    private RelayAccountStore? publicRelayStore;
    private bool publicTurnAdmin;
    private bool CanUsePublicTurn(RelayAccountProfile profile) =>
        publicTurnAdmin && publicHostIdentity == (profile.DeviceId, profile.RelayUrl, profile.Account);

    private void SetPublicTurnRole(bool admin, bool preference = false)
    {
        publicTurnAdmin = admin;
        PublicAllowTurnCheck.Visibility = admin ? Visibility.Visible : Visibility.Collapsed;
        PublicAllowTurnCheck.IsChecked = admin && preference;
    }
    private OriginalTunnelOptions? pendingPublicTunnel;
    private PublicOfficeOptions? pendingPublicOffice;
    private bool publicRelayBusy;
    private string activePublicHost="";
    private RelayDevice[] publicHosts = [];
    private (string Device, string Relay, string Account)? publicHostIdentity;
    private string? selectedPublicId;
    private RelayDevice? SelectedPublicHost => (PublicHostsList.SelectedItem as ListBoxItem)?.Tag as RelayDevice;

    private void PublicSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (SelectedPublicHost is { } host) selectedPublicId = host.Id;
        PublicSelectedTarget.Text = SelectedPublicHost is { } selected
            ? $"已选电脑 · {selected.Name}" : "未选择电脑";
    }

    private void RenderPublicHosts() => renderDevices?.Invoke();

    // 任何公网动作均要重新确认目录身份和目标。不能使用刷新前的旧行号或同名主机。
    private bool PublicActionAllowed(RelayDevice? host)
    {
        if (publicRelayBusy || checkingLocal) { PublicRelayStatus.Text="正在处理连接，请稍后再试"; return false; }
        if (host == null || !publicHosts.Any(h=>ReferenceEquals(h,host)) ||
            GetPublicRelayStore().LoadProfile() is not { } current || DeviceLinks.Scope(current)!=linkScope)
        {
            PublicRelayStatus.Text="公网目录已变化，请刷新后重试";
            return false;
        }
        return true;
    }

    private void ShowPublicTarget(string name,string state)
    {
        activePublicHost=name;
        string suffix=name.Length==0?"":" · "+name;
        Title=name.Length==0?"Virtual Desktop 统一客户端":"远控工作台"+suffix;
        ConnectionBadge.Text=state+suffix;
        WorkspaceTarget.Text=state+suffix;
        WorkspaceTarget.ToolTip=WorkspaceTarget.Text;
        WorkspaceTargetBadge.Visibility=name.Length==0?Visibility.Collapsed:Visibility.Visible;
    }
    private CancellationTokenSource? publicJoinPollCts;

    private RelayAccountStore GetPublicRelayStore()
        => publicRelayStore ??= new RelayAccountStore(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "AASC", "VDClient", "relay-identity"));

    private void InitializeDirectory()
    {
        if(automatic||probeReport!=null)return;
        try
        {
            if(string.IsNullOrWhiteSpace(PublicDeviceNameBox.Text))PublicDeviceNameBox.Text=Environment.MachineName;
            if(RenderPublicRelayView()!=null && !publicRelayBusy)_=RefreshPublicHostsAsync();
        }
        catch(Exception) { PublicRelayStatus.Text="公网身份暂时不可用，仍可连接本地设备"; }
    }

    private void PublicRelayClick(object sender, RoutedEventArgs e)
    {
        SelectPage(ClientPage.Devices);
        HomePanel.ScrollToHome();
        if(GetPublicRelayStore().LoadProfile()==null)OpenAccountClick(sender,e);
        else if(!publicRelayBusy)_=RefreshPublicHostsAsync();
    }

    private void OpenAccountClick(object sender,RoutedEventArgs e)
    {
        AccountPanel.IsExpanded=true;
        PublicUpdate.BringIntoView();
    }

    private void AccountExpanded(object sender,RoutedEventArgs e)
    {
        if(e.OriginalSource!=AccountPanel||!IsLoaded)return;
        if(GetPublicRelayStore().LoadProfile()==null && !publicRelayBusy && publicJoinPollCts==null)_=StartPublicJoinQrAsync();
    }
    private void AccountCollapsed(object sender,RoutedEventArgs e)
    {
        if(e.OriginalSource==AccountPanel)CancelPublicJoinPolling();
    }

    private RelayAccountProfile? RenderPublicRelayView()
    {
        var profile = GetPublicRelayStore().LoadProfile();
        if(profile==null || DeviceLinks.Scope(profile)!=linkScope)
        {
            publicHosts=[];publicHostIdentity=null;linkScope=null;selectedPublicId=null;
            SetPublicTurnRole(false);
            RenderPublicHosts();
        }
        bool bound = profile != null;
        PublicRelayUnboundCard.Visibility = bound ? Visibility.Collapsed : Visibility.Visible;
        PublicRelayBoundCard.Visibility = bound ? Visibility.Visible : Visibility.Collapsed;
        if (bound && profile != null)
        {
            CancelPublicJoinPolling();
            string shortId = profile.DeviceId.Length > 12 ? profile.DeviceId[..12] + "…" : profile.DeviceId;
            PublicBoundSummary.Text = $"账号：{profile.Account} · 设备：{profile.DeviceName}（{shortId}）\n服务：{profile.RelayUrl}";
        }
        else
        {
            PublicRelayStatus.Text = "如需公网访问，请打开「公网账号与更新」绑定本机";
        }
        return profile;
    }

    private void SetPublicRelayBusy(bool busy)
    {
        publicRelayBusy = busy;
        // 正在刷新目录或等待审批时，本地设备仍可直连。每个公网按钮单独检查当前身份。
        PublicStreamerAccountBox.IsEnabled = PublicAllowTurnCheck.IsEnabled = !busy;
        PublicJoinQrButton.IsEnabled = PublicBindUriButton.IsEnabled = PublicBind2FaButton.IsEnabled = PublicRefreshButton.IsEnabled = PublicUnbindButton.IsEnabled = !busy;
    }

    private void CancelPublicJoinPolling()
    {
        CancellationTokenSource? cts = publicJoinPollCts;
        publicJoinPollCts = null;
        // 先撤销本次申请对界面的所有权。创建方在所有 await 返回后负责释放取消源。
        cts?.Cancel();
        if (PublicJoinQrPanel != null) PublicJoinQrPanel.Visibility = Visibility.Collapsed;
        if (PublicJoinCancelButton != null) PublicJoinCancelButton.Visibility = Visibility.Collapsed;
        if (PublicJoinQrImage != null) PublicJoinQrImage.Source = null;
        if (PublicJoinCodeText != null) PublicJoinCodeText.Text = "";
        if (PublicJoinHintText != null) PublicJoinHintText.Text = "";
        if (PublicJoinQrButton != null) PublicJoinQrButton.IsEnabled = !publicRelayBusy;
    }

    private void PublicJoinCancelClick(object sender, RoutedEventArgs e)
    {
        CancelPublicJoinPolling();
        PublicRelayStatus.Text = "已取消等待手机扫码审批";
    }

    private async void PublicJoinQrClick(object sender, RoutedEventArgs e) => await StartPublicJoinQrAsync();

    private async Task StartPublicJoinQrAsync()
    {
        if (publicRelayBusy) return;
        CancelPublicJoinPolling();
        string relayText = string.IsNullOrWhiteSpace(PublicRelayUrlBox.Text)
            ? RelayAccountStore.DefaultPublicRelayUrl
            : PublicRelayUrlBox.Text.Trim();
        string pinText = string.IsNullOrWhiteSpace(PublicRelayPinBox.Text) ? "ca" : PublicRelayPinBox.Text.Trim();
        if (!Uri.TryCreate(relayText, UriKind.Absolute, out Uri? relayUri))
        {
            PublicRelayStatus.Text = "生成二维码失败：请先在下方高级设置中填写有效的 Relay 目录 WSS 地址";
            return;
        }
        string deviceName = string.IsNullOrWhiteSpace(PublicDeviceNameBox.Text)
            ? Environment.MachineName
            : PublicDeviceNameBox.Text.Trim();

        using CancellationTokenSource cts = new();
        publicJoinPollCts = cts;
        bool Current() => !closing && !closed && !cts.IsCancellationRequested && ReferenceEquals(publicJoinPollCts, cts);
        PublicJoinQrButton.IsEnabled = false;
        PublicJoinCancelButton.Visibility = Visibility.Visible;
        PublicRelayStatus.Text = "正在向公网 Relay 申请一次性扫码入网二维码…";
        string stage = "申请";
        try
        {
            PublicRelayJoin join = await PublicRelayJoin.CreateAsync(relayUri, pinText, deviceName, cts.Token);
            if (!Current()) return;

            RelayJoinCreated created = join.Request;
            PublicJoinQrImage.Source = RenderQrBitmap(created.ApproveQrGrid);
            PublicJoinCodeText.Text = $"确认码：{created.Code}";
            PublicJoinHintText.Text = $"剩余约 {created.TtlSeconds} 秒 · 请用已绑定手机打开「设备 → 公网账号 → 扫码批准新设备加入」扫描后输入确认码 {created.Code}";
            PublicJoinQrPanel.Visibility = Visibility.Visible;
            PublicJoinQrButton.IsEnabled = true;
            PublicRelayStatus.Text = join.UsedFallback
                ? "已通过 IPv4 校验证书，等待已绑定手机扫码确认…"
                : "等待已绑定手机扫码并确认入网…";

            stage = "查询审批";
            while (Current())
            {
                await Task.Delay(2000, cts.Token);
                if (!Current()) return;

                RelayJoinStatus status = await join.PollAsync(cts.Token);
                if (!Current()) return;

                if (string.Equals(status.Status, "approved", StringComparison.OrdinalIgnoreCase))
                {
                    RelayBindUri bind = join.ReadApproval(status);
                    CancelPublicJoinPolling();
                    SetPublicRelayBusy(true);
                    try
                    {
                        PublicRelayStatus.Text = "手机已批准入网，正在生成本机设备证书并完成绑定…";
                        using CancellationTokenSource bindCancel = new(TimeSpan.FromSeconds(15));
                        RelayAccountProfile profile = await GetPublicRelayStore().BindWithUriAsync(bind, deviceName, bindCancel.Token);
                        PublicRelayStatus.Text = $"扫码绑定成功（账号 {profile.Account}），正在刷新公网电脑列表…";
                        RenderPublicRelayView();
                        SetPublicRelayBusy(false);
                        await RefreshPublicHostsAsync();
                    }
                    catch (Exception bindEx)
                    {
                        PublicRelayStatus.Text = "自动完成绑定失败：" + bindEx.GetBaseException().Message;
                        SetPublicRelayBusy(false);
                    }
                    return;
                }
                if (string.Equals(status.Status, "pending", StringComparison.OrdinalIgnoreCase))
                {
                    PublicJoinHintText.Text = $"剩余约 {status.RemainingSeconds} 秒 · 请核对手机端确认码 {created.Code} 后点击批准";
                    continue;
                }

                CancelPublicJoinPolling();
                PublicRelayStatus.Text = "入网二维码已过期或失效，请点击「生成扫码加入二维码」重新生成";
                return;
            }
        }
        catch (OperationCanceledException) when (cts.IsCancellationRequested)
        {
            // 用户主动取消、切页或窗口关闭，保持静默。
        }
        catch (Exception ex)
        {
            // 连接超时与用户取消分开处理。旧申请即使晚到一个网络错误，也不能改写新二维码的状态。
            if (!Current()) return;
            RelayDirectoryClient.Diagnostic($"join stage={stage} failure={ex.GetType().Name} cause={ex.GetBaseException().GetType().Name}");
            PublicRelayStatus.Text = $"扫码加入{stage}失败：" + PublicRelayJoin.DescribeFailure(ex);
        }
        finally
        {
            if (ReferenceEquals(publicJoinPollCts, cts)) CancelPublicJoinPolling();
        }
    }

    private static BitmapSource RenderQrBitmap(RelayQrGrid grid)
    {
        const int quiet = 4;
        const int scale = 6;
        int modules = grid.Size + quiet * 2;
        int dim = modules * scale;
        int stride = dim * 4;
        byte[] pixels = new byte[dim * stride];
        Array.Fill(pixels, (byte)0xFF);
        for (int r = 0; r < grid.Size; r++)
        {
            string row = grid.Rows[r];
            for (int c = 0; c < grid.Size && c < row.Length; c++)
            {
                if (row[c] != '1') continue;
                int y0 = (r + quiet) * scale;
                int x0 = (c + quiet) * scale;
                for (int dy = 0; dy < scale; dy++)
                {
                    int rowOffset = (y0 + dy) * stride + x0 * 4;
                    for (int dx = 0; dx < scale; dx++)
                    {
                        int idx = rowOffset + dx * 4;
                        pixels[idx] = 0x18;     // B
                        pixels[idx + 1] = 0x24; // G
                        pixels[idx + 2] = 0x3B; // R
                        pixels[idx + 3] = 0xFF; // A
                    }
                }
            }
        }
        var bmp = new WriteableBitmap(dim, dim, 96, 96, PixelFormats.Bgra32, null);
        bmp.WritePixels(new Int32Rect(0, 0, dim, dim), pixels, stride, 0);
        bmp.Freeze();
        return bmp;
    }

    private void PublicAllowTurnClick(object sender, RoutedEventArgs e)
    {
        if (!publicTurnAdmin) return;
        bool allow = PublicAllowTurnCheck.IsChecked == true;
        GetPublicRelayStore().SetAllowTurnFallback(allow);
        PublicRelayStatus.Text = allow
            ? "已开启：直达失败时允许回退 Relay/TURN 中转"
            : "已关闭中转回退：连接公网电脑时仅尝试 UDP 直达";
    }

    private async void PublicBindUriClick(object sender, RoutedEventArgs e)
    {
        if (publicRelayBusy) return;
        CancelPublicJoinPolling();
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
        CancelPublicJoinPolling();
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

    private async void PublicRefreshClick(object sender, RoutedEventArgs e)
    {
        RenderPublicHosts();
        if(RenderPublicRelayView()!=null)await RefreshPublicHostsAsync();
    }

    private static string DirectoryUpdated(string account) => "已更新 · " + account;

    private async Task RefreshPublicHostsAsync()
    {
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null || publicRelayBusy) return;
        SetPublicTurnRole(false);
        SetPublicRelayBusy(true);
        PublicRelayStatus.Text = "正在读取公网证书并查询同账号电脑…";
        try
        {
            var (cert, _) = GetPublicRelayStore().EnsureCertificate(profile.DeviceName);
            RelayDevice[] devices;
            bool admin = false;
            using (cert)
            {
                PublicRelayStatus.Text = "正在查询 Relay…";
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                devices = await RelayDirectoryClient.ListAsync(new Uri(profile.RelayUrl), profile.RelayPin, cert, cancel.Token);
                // 旧目录可能没有 account.profile，保留已取得的设备列表并仅允许直达。
                try
                {
                    var info = await RelayDirectoryClient.GetAccountProfileAsync(new Uri(profile.RelayUrl), profile.RelayPin, cert, cancel.Token);
                    admin = info.CanUseTurn && info.Account == profile.Account;
                }
                catch (Exception) { admin = false; }
            }
            if (closing || closed || GetPublicRelayStore().LoadProfile() is not { } current ||
                current.DeviceId != profile.DeviceId || current.RelayUrl != profile.RelayUrl || current.Account != profile.Account || current.RelayPin != profile.RelayPin) return;
            linkScope=DeviceLinks.Scope(profile);
            publicHostIdentity = (profile.DeviceId, profile.RelayUrl, profile.Account);
            SetPublicTurnRole(admin, current.AllowTurnFallback);
            publicHosts = PublicHostList.Hosts(devices);
            RenderPublicHosts();
            PublicRelayStatus.Text = DirectoryUpdated(profile.Account);
        }
        catch (Exception ex)
        {
            if (!closing && !closed)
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


    private async void PublicConnectHostClick(object sender, RoutedEventArgs e) => await ConnectPublicAsync(false);
    private async void PublicOfficeHostClick(object sender, RoutedEventArgs e) => await ConnectPublicAsync(true);

    // 两种连接共用当前选中项、网关首次信任和设备绑定。办公模式不读取原协议账号或局域网令牌。
    private async Task ConnectPublicAsync(bool office,RelayDevice? expected=null)
    {
        if (publicRelayBusy) return;
        if (session != null || connecting || disconnecting) { PublicRelayStatus.Text = "请先断开当前连接"; return; }
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null) { RenderPublicRelayView(); return; }
        if ((expected??SelectedPublicHost) is not RelayDevice host || !PublicActionAllowed(host)) return;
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

        // 当前账号的刷新结果已经体现在卡片中。进入会话时仅撤下这条成功提示，
        // 不能把同时到达的扫码、端口转发等独立操作的错误一起清空。
        if (PublicRelayStatus.Text == DirectoryUpdated(profile.Account)) PublicRelayStatus.Text = "";
        SetPublicRelayBusy(true);
        try
        {
            bool allowTurn = CanUsePublicTurn(profile) && PublicAllowTurnCheck.IsChecked == true;
            var settings = TunnelSettings.Parse(System.Net.IPAddress.Loopback, true,
                host.Gateway.Name, host.Gateway.Port.ToString(System.Globalization.CultureInfo.InvariantCulture),
                host.Gateway.Fingerprint, profile.RelayUrl, profile.RelayPin, host.Id, profile.StunUrl);
            var (cert, _) = GetPublicRelayStore().EnsureCertificate(profile.DeviceName);
            sessionPublicTarget=(DeviceLinks.Scope(profile),host.Id);
            pendingPublicTunnel?.Certificate.Dispose();
            if (office)
            {
                pendingPublicOffice = new PublicOfficeOptions(settings.Gateway, settings.GatewayPin, cert,
                    settings.Directory!, settings.DirectoryPin, settings.HostId, settings.Stun, allowTurn, host.Name);
                await ConnectAsync(publicProgress: $"正在验证「{host.Name}」的公网办公权限 · 优先 UDP 直连…");
                return;
            }
            pendingPublicTunnel = new OriginalTunnelOptions(settings.Gateway, settings.GatewayPin, cert,
                settings.Directory, settings.DirectoryPin, settings.HostId, settings.Stun, true)
            { WindowsPublic = true, CanSwitchTurn = CanUsePublicTurn(profile), AllowTurn = allowTurn, HostName = host.Name, RetryDirect = !allowTurn };
            string pending = $"PendingPublicTunnel {pendingPublicTunnel.TargetTag}";
            VideoDiagnosticLog.Note(pending);
            RelayDirectoryClient.Diagnostic(pending);

            await ConnectAsync(publicProgress: allowTurn
                ? $"正在通过公网 Relay 连接「{host.Name}」（允许回退中转）…"
                : $"正在通过公网 Relay 直达连接「{host.Name}」（未开启中转回退）…");
        }
        catch (Exception ex)
        {
            PublicRelayStatus.Text = "公网连接失败：" + ex.GetBaseException().Message;
        }
        finally
        {
            // 表单提前返回时也必须丢弃未消费的目标，避免下一次普通连接误用。
            pendingPublicTunnel?.Certificate.Dispose();
            pendingPublicTunnel = null;
            pendingPublicOffice?.Certificate.Dispose();
            pendingPublicOffice = null;
            if(session==null)sessionPublicTarget=null;
            SetPublicRelayBusy(false);
        }
    }

    private async void PublicRemoveHostClick(object sender, RoutedEventArgs e)
    {
        if (publicRelayBusy) return;
        var profile = GetPublicRelayStore().LoadProfile();
        if (profile == null) { RenderPublicRelayView(); return; }
        if (SelectedPublicHost is not RelayDevice host) { PublicRelayStatus.Text = "请先在列表中选择一台要删除的公网电脑"; return; }
        string state = host.ReverseOnline ? "公网就绪" : (host.Online ? "在线" : "离线");
        if (MessageBox.Show(
            $"确定从公网账号「{profile.Account}」中删除电脑「{host.Name}」（当前：{state}）？\n\n删除后将立即断开其公网通道并移除授权记录，后续如需重连可重新绑定。",
            "删除公网电脑", MessageBoxButton.YesNo, MessageBoxImage.Warning) != MessageBoxResult.Yes) return;

        SetPublicRelayBusy(true);
        PublicRelayStatus.Text = $"正在删除公网电脑「{host.Name}」…";
        try
        {
            var (cert, _) = GetPublicRelayStore().EnsureCertificate(profile.DeviceName);
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                await RelayDirectoryClient.RemoveDeviceAsync(new Uri(profile.RelayUrl), profile.RelayPin, cert, host.Id, cancel.Token);
            }
            ForgetPublicLink(host.Id);
            publicHosts = publicHosts.Where(item => item.Id != host.Id).ToArray();
            RenderPublicHosts();
            PublicRelayStatus.Text = $"已删除公网电脑「{host.Name}」，正在刷新列表…";
            SetPublicRelayBusy(false);
            await RefreshPublicHostsAsync();
        }
        catch (Exception ex)
        {
            PublicRelayStatus.Text = "删除公网电脑失败：" + ex.GetBaseException().Message;
            SetPublicRelayBusy(false);
        }
    }

    private void PublicUnbindClick(object sender, RoutedEventArgs e)
    {
        if (MessageBox.Show("将删除本机自动生成的公网设备证书与绑定记录，确认解绑？", "解绑公网身份",
            MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
        GetPublicRelayStore().Unbind();
        ForgetPublicLink(null);linkScope=null;
        publicHosts = [];
        publicHostIdentity = null;
        selectedPublicId = null;
        DeviceSearch.Clear();
        PublicReadyOnly.IsChecked = false;
        RenderPublicHosts();
        RenderPublicRelayView();
    }
}
