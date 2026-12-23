using Android;
using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private const int RequestQrScan = 47210;
    private const int RequestCameraPermission = 47211;

    private LinearLayout publicRelayPage = null!;
    private LinearLayout relayUnboundBox = null!, relayBoundBox = null!, relayHostsBox = null!, relayManualBox = null!;
    private TextView relayStatusView = null!, relayBoundSummary = null!;
    private EditText relayBindUriInput = null!, relayDeviceNameInput = null!, relayPublicAccountInput = null!;
    private EditText relayManualUrl = null!, relayManualPin = null!, relayManualStun = null!, relayManualAccount = null!, relayManualPassword = null!, relayManualTotp = null!;
    private Button relayRefreshBtn = null!, relayBindQrBtn = null!, relayBindPasteBtn = null!, relayBindManualBtn = null!;
    private RelayAccountStore? relayStore;
    private bool relayBusy;

    private RelayAccountStore GetRelayStore()
        => relayStore ??= new RelayAccountStore(System.IO.Path.Combine(FilesDir!.AbsolutePath, "relay-identity"));

    private void BuildPublicRelayPage(LinearLayout pages)
    {
        publicRelayPage = ui.Column();
        publicRelayPage.Visibility = ViewStates.Gone;
        pages.AddView(publicRelayPage);

        var headerCard = ui.Card(publicRelayPage);
        headerCard.AddView(ui.Text("连接公网 Relay", 22));
        relayStatusView = ui.Text("打开本页自动检查本机公网绑定状态", 13, "#66758C");
        headerCard.AddView(relayStatusView);

        // 未绑定视图：扫码自动绑定（主入口）+ 粘贴绑定码 + 折叠的手动 2FA 表单
        relayUnboundBox = ui.Column();
        publicRelayPage.AddView(relayUnboundBox);

        var quickCard = ui.Card(relayUnboundBox);
        quickCard.AddView(ui.Text("扫码一键绑定本机", 18));
        quickCard.AddView(ui.Text("在公网服务器终端运行 account:bind-qr 生成 5 分钟一次性二维码；二维码不含口令与永久 2FA 密钥。", 12, "#66758C"));
        relayDeviceNameInput = ui.Field(quickCard, "本机名称", string.IsNullOrWhiteSpace(Build.Model) ? "Android" : Build.Model);
        relayBindQrBtn = ui.Button("扫码绑定本机（推荐）", StartQrScanWithPermission, true);
        quickCard.AddView(relayBindQrBtn);

        relayBindUriInput = ui.Field(quickCard, "或粘贴一次性绑定码（aasc-bind://v1?...）");
        var pasteRow = ui.Row();
        pasteRow.AddView(ui.Button("从剪贴板粘贴", () =>
        {
            var clip = (ClipboardManager?)GetSystemService(ClipboardService);
            string? text = clip?.PrimaryClip?.ItemCount > 0 ? clip.PrimaryClip.GetItemAt(0)?.CoerceToText(this)?.ToString()?.Trim() : null;
            if (!string.IsNullOrEmpty(text)) relayBindUriInput.Text = text;
            else relayStatusView.Text = "剪贴板为空";
        }), new LinearLayout.LayoutParams(0, -2, 1));
        relayBindPasteBtn = ui.Button("使用绑定码绑定", () => _ = BindByUriAsync(relayBindUriInput.Text), true);
        pasteRow.AddView(relayBindPasteBtn, new LinearLayout.LayoutParams(0, -2, 1));
        quickCard.AddView(pasteRow);

        var manualCard = ui.Card(relayUnboundBox);
        relayManualBox = ui.Column();
        relayManualBox.Visibility = ViewStates.Gone;
        manualCard.AddView(ui.Button("展开 / 收起：账号口令 + 2FA 手动绑定", () =>
        {
            relayManualBox.Visibility = relayManualBox.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible;
        }));
        manualCard.AddView(relayManualBox);
        relayManualUrl = ui.Field(relayManualBox, "Relay 目录地址", RelayAccountStore.DefaultPublicRelayUrl);
        relayManualPin = ui.Field(relayManualBox, "证书校验（公网域名填 ca 或 64 位指纹）", "ca");
        relayManualStun = ui.Field(relayManualBox, "STUN 地址", RelayAccountStore.DefaultPublicStunUrl);
        relayManualAccount = ui.Field(relayManualBox, "Relay 账号");
        relayManualPassword = ui.Field(relayManualBox, "账号口令（不保存）", secret: true);
        relayManualTotp = ui.Field(relayManualBox, "6 位 2FA 验证码或恢复码（不保存）");
        relayBindManualBtn = ui.Button("2FA 绑定本机", () => _ = BindBy2FaAsync(), true);
        relayManualBox.AddView(relayBindManualBtn);

        // 已绑定视图：账号信息 + 原厂账号 + 自动刷新出的同账号公网电脑列表
        relayBoundBox = ui.Column();
        relayBoundBox.Visibility = ViewStates.Gone;
        publicRelayPage.AddView(relayBoundBox);

        var accountCard = ui.Card(relayBoundBox);
        accountCard.AddView(ui.Text("已绑定公网账号", 18));
        relayBoundSummary = ui.Text("", 13, "#66758C");
        accountCard.AddView(relayBoundSummary);
        var prefs = GetSharedPreferences("devices", FileCreationMode.Private)!;
        relayPublicAccountInput = ui.Field(accountCard, "原厂 Streamer 账号（可选，留空由宿主自动下发）", prefs.GetString("account", "") ?? "");
        var btnRow = ui.Row();
        relayRefreshBtn = ui.Button("刷新公网电脑", () => _ = RefreshPublicHostsAsync(), true);
        btnRow.AddView(relayRefreshBtn, new LinearLayout.LayoutParams(0, -2, 1));
        btnRow.AddView(ui.Button("解绑本机", ConfirmUnbindRelay), new LinearLayout.LayoutParams(0, -2, 1));
        accountCard.AddView(btnRow);

        var hostsCard = ui.Card(relayBoundBox);
        hostsCard.AddView(ui.Text("我的公网电脑", 18));
        relayHostsBox = ui.Column();
        hostsCard.AddView(relayHostsBox);
    }

    private void ShowPublicRelay()
    {
        annotations?.Leave();
        Release();
        home.Visibility = ViewStates.Gone;
        workspace.Visibility = ViewStates.Gone;
        publicRelayPage.Visibility = ViewStates.Visible;
        navigation.Visibility = ViewStates.Visible;
        var currentAccount = account.Text?.Trim();
        if (!string.IsNullOrEmpty(currentAccount) && string.IsNullOrWhiteSpace(relayPublicAccountInput.Text))
            relayPublicAccountInput.Text = currentAccount;
        var profile = RenderPublicRelayState();
        if (profile != null && !relayBusy) _ = RefreshPublicHostsAsync();
    }

    private RelayAccountProfile? RenderPublicRelayState()
    {
        var profile = GetRelayStore().LoadProfile();
        bool bound = profile != null;
        relayUnboundBox.Visibility = bound ? ViewStates.Gone : ViewStates.Visible;
        relayBoundBox.Visibility = bound ? ViewStates.Visible : ViewStates.Gone;
        if (bound && profile != null)
        {
            string shortId = profile.DeviceId.Length > 12 ? profile.DeviceId[..12] + "…" : profile.DeviceId;
            relayBoundSummary.Text = $"账号：{profile.Account} · 设备：{profile.DeviceName}（{shortId}）\n服务：{profile.RelayUrl}";
        }
        else
        {
            relayStatusView.Text = "本机尚未绑定公网 Relay，请扫码或粘贴一次性绑定码";
        }
        return profile;
    }

    private void StartQrScanWithPermission()
    {
        if (relayBusy) return;
        if (CheckSelfPermission(Manifest.Permission.Camera) == Permission.Granted)
        {
            LaunchQrScanner();
            return;
        }
        RequestPermissions(new[] { Manifest.Permission.Camera }, RequestCameraPermission);
    }

    private void LaunchQrScanner()
    {
        try
        {
            StartActivityForResult(new Intent(this, typeof(QrScanActivity)), RequestQrScan);
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "无法打开扫码页面：" + ex.Message;
        }
    }

    private bool HandleRelayPermissionResult(int requestCode, Permission[] results)
    {
        if (requestCode != RequestCameraPermission) return false;
        if (results.Length > 0 && results[0] == Permission.Granted) LaunchQrScanner();
        else relayStatusView.Text = "未授予相机权限，可改用「粘贴绑定码」或「手动 2FA 绑定」";
        return true;
    }

    private bool HandleRelayActivityResult(int requestCode, Result resultCode, Intent? data)
    {
        if (requestCode != RequestQrScan) return false;
        if (resultCode == Result.Ok && data?.GetStringExtra(QrScanActivity.ExtraBindUri) is { Length: > 0 } uri)
        {
            relayBindUriInput.Text = uri;
            _ = BindByUriAsync(uri);
        }
        return true;
    }

    private void SetRelayBusy(bool busy)
    {
        relayBusy = busy;
        relayBindQrBtn.Enabled = relayBindPasteBtn.Enabled = relayBindManualBtn.Enabled = relayRefreshBtn.Enabled = !busy;
    }

    private async Task BindByUriAsync(string? rawUri)
    {
        if (relayBusy) return;
        SetRelayBusy(true);
        try
        {
            var bind = RelayBindUri.Parse(rawUri);
            if (bind.Role != "controller") throw new ArgumentException("该二维码为宿主角色，请生成默认手机/控制端二维码");
            relayStatusView.Text = "正在生成本机设备证书并向公网 Relay 完成绑定…";
            using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            string devName = relayDeviceNameInput.Text?.Trim() ?? "";
            var profile = await Task.Run(() => GetRelayStore().BindWithUriAsync(bind, devName, cancel.Token));
            relayBindUriInput.Text = "";
            relayStatusView.Text = $"绑定成功！账号：{profile.Account}，正在加载公网电脑列表…";
            RenderPublicRelayState();
            SetRelayBusy(false);
            await RefreshPublicHostsAsync();
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "绑定失败：" + ex.GetBaseException().Message;
            SetRelayBusy(false);
        }
    }

    private async Task BindBy2FaAsync()
    {
        if (relayBusy) return;
        string pwd = relayManualPassword.Text ?? "";
        string code = relayManualTotp.Text?.Trim() ?? "";
        // 凭据读取后立即清空输入框，不保留在界面或落盘。
        relayManualPassword.Text = "";
        relayManualTotp.Text = "";
        SetRelayBusy(true);
        try
        {
            if (!Uri.TryCreate(relayManualUrl.Text?.Trim(), UriKind.Absolute, out var relayUri))
                throw new ArgumentException("请填写有效的 Relay WSS 地址");
            string acct = relayManualAccount.Text?.Trim() ?? "";
            if (acct.Length == 0 || pwd.Length == 0 || code.Length == 0)
                throw new ArgumentException("请填写账号、口令与 6 位 2FA 验证码（或恢复码）");
            bool isTotp = code.Length == 6 && code.All(char.IsDigit);
            relayStatusView.Text = "正在生成本机设备证书并校验两步认证…";
            using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            string devName = relayDeviceNameInput.Text?.Trim() ?? "";
            var profile = await Task.Run(() => GetRelayStore().BindWith2FaAsync(
                relayUri, relayManualPin.Text ?? "ca", relayManualStun.Text ?? "", acct, pwd,
                isTotp ? code : null, isTotp ? null : code, devName, cancel.Token));
            relayStatusView.Text = $"2FA 绑定成功！账号：{profile.Account}，正在加载公网电脑列表…";
            RenderPublicRelayState();
            SetRelayBusy(false);
            await RefreshPublicHostsAsync();
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "2FA 绑定失败：" + ex.GetBaseException().Message;
            SetRelayBusy(false);
        }
    }

    private async Task RefreshPublicHostsAsync()
    {
        var profile = GetRelayStore().LoadProfile();
        if (profile == null || relayBusy) return;
        SetRelayBusy(true);
        relayStatusView.Text = "正在连接公网 Relay 查询同账号电脑…";
        try
        {
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            RelayDevice[] devices;
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                devices = await Task.Run(() => RelayDirectoryClient.ListAsync(new Uri(profile.RelayUrl), profile.RelayPin, cert, cancel.Token));
            }
            var hosts = devices.Where(d => d.Role == "host").OrderByDescending(d => d.ReverseOnline).ThenByDescending(d => d.Online).ToArray();
            relayHostsBox.RemoveAllViews();
            if (hosts.Length == 0)
            {
                relayHostsBox.AddView(ui.Text("当前账号下暂无已绑定的电脑。请在 Windows 电脑运行 BrowserMedia --setup-relay 绑定同一账号。", 13, "#66758C"));
            }
            else
            {
                foreach (var host in hosts)
                {
                    var item = ui.Column();
                    item.SetPadding(0, ui.Dp(8), 0, ui.Dp(8));
                    string stateLabel = host.ReverseOnline ? "公网就绪" : host.Online ? "在线（未开反向代理）" : "离线";
                    item.AddView(ui.Text($"{host.Name} · {stateLabel}", 16, host.ReverseOnline ? ClientUi.Brand : ClientUi.Ink));
                    string detail = host.Gateway != null
                        ? $"网关：{host.Gateway.Name}:{host.Gateway.Port} · 权限：{host.AccessLabel}"
                        : $"权限：{host.AccessLabel}（未上报网关元数据，连接时需手动填网关）";
                    item.AddView(ui.Text(detail, 12, "#66758C"));
                    var btn = ui.Button(host.ReverseOnline ? "一键连接此电脑" : "打开聚合配置", () => ConnectPublicHost(profile, host), host.ReverseOnline);
                    item.AddView(btn);
                    relayHostsBox.AddView(item);
                }
            }
            relayStatusView.Text = $"已刷新：找到 {hosts.Length} 台同账号电脑（公网就绪 {hosts.Count(h => h.ReverseOnline)} 台）";
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "查询公网电脑失败：" + ex.GetBaseException().Message;
        }
        finally
        {
            SetRelayBusy(false);
        }
    }

    private void ConnectPublicHost(RelayAccountProfile profile, RelayDevice host)
    {
        string streamerAccount = relayPublicAccountInput.Text?.Trim() ?? "";
        if (!string.IsNullOrEmpty(streamerAccount))
        {
            account.Text = streamerAccount;
            SaveDevice();
        }
        if (host.Gateway == null)
        {
            LaunchPublicTunnelActivity(profile, host, null, autoConnect: false);
            return;
        }
        var tofu = GetRelayStore().CheckGatewayTofu(host.Id, host.Gateway.Fingerprint);
        if (tofu == GatewayTofuStatus.Changed)
        {
            using var dialog = new AlertDialog.Builder(this);
            dialog.SetTitle("网关证书指纹已变更");
            dialog.SetMessage($"电脑「{host.Name}」上报的新网关证书指纹与上次不同：\n{host.Gateway.Fingerprint[..16]}…\n确认该电脑重新配置过网关证书后才继续。");
            dialog.SetNegativeButton("取消", (_, _) => { });
            dialog.SetPositiveButton("信任并连接", (_, _) =>
            {
                GetRelayStore().AcceptGatewayPin(host.Id, host.Gateway.Fingerprint);
                LaunchPublicTunnelActivity(profile, host, host.Gateway, autoConnect: true);
            });
            dialog.Show();
            return;
        }
        if (tofu == GatewayTofuStatus.FirstUse)
            GetRelayStore().AcceptGatewayPin(host.Id, host.Gateway.Fingerprint);
        LaunchPublicTunnelActivity(profile, host, host.Gateway, autoConnect: true);
    }

    private void LaunchPublicTunnelActivity(RelayAccountProfile profile, RelayDevice host, RelayGatewayInfo? gateway, bool autoConnect)
    {
        var intent = new Intent(this, typeof(MainActivity));
        intent.PutExtra("tunnel", true);
        intent.PutExtra("useBoundRelayCert", true);
        intent.PutExtra("account", relayPublicAccountInput.Text?.Trim() ?? "");
        intent.PutExtra("relayUrl", profile.RelayUrl);
        intent.PutExtra("relayPin", profile.RelayPin);
        intent.PutExtra("relayHostId", host.Id);
        intent.PutExtra("stun", profile.StunUrl);
        intent.PutExtra("allowTurn", true);
        if (gateway != null)
        {
            intent.PutExtra("gatewayName", gateway.Name);
            intent.PutExtra("gatewayPort", gateway.Port);
            intent.PutExtra("gatewayFingerprint", gateway.Fingerprint);
            intent.PutExtra("autoConnectRelay", autoConnect);
        }
        StartActivity(intent);
    }

    private void ConfirmUnbindRelay()
    {
        using var dialog = new AlertDialog.Builder(this);
        dialog.SetTitle("解绑本机公网身份？");
        dialog.SetMessage("将删除本机自动生成的公网设备证书与绑定记录；之后需重新扫码或 2FA 绑定。");
        dialog.SetNegativeButton("取消", (_, _) => { });
        dialog.SetPositiveButton("解绑", (_, _) =>
        {
            GetRelayStore().Unbind();
            relayHostsBox.RemoveAllViews();
            RenderPublicRelayState();
        });
        dialog.Show();
    }
}
