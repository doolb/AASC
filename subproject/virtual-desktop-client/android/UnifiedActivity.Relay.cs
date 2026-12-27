using Android;
using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private const int RequestQrScan = 47210;
    private const int RequestCameraPermission = 47211;

    private LinearLayout publicRelayPage = null!, relayFilters = null!;
    private LinearLayout relayUnboundBox = null!, relayBoundBox = null!, relayHostsBox = null!, relayManualBox = null!;
    private TextView relayStatusView = null!, relayBoundSummary = null!;
    private EditText relayBindUriInput = null!, relayDeviceNameInput = null!, relayPublicAccountInput = null!;
    private EditText relayManualUrl = null!, relayManualPin = null!, relayManualStun = null!, relayManualAccount = null!, relayManualPassword = null!, relayManualTotp = null!;
    private Button relayRefreshBtn = null!, relayBindQrBtn = null!, relayBindPasteBtn = null!, relayBindManualBtn = null!, relayApproveQrBtn = null!;
    private Switch relayAllowTurnSwitch = null!;
    private RelayAccountStore? relayStore;
    private RelayDevice[] relayHosts = [];
    private (string Device, string Relay, string Account)? relayHostIdentity;
    private EditText relaySearch = null!;
    private CheckBox relayReadyOnly = null!;
    private TextView relayCount = null!;
    private bool relayBusy;
    private bool relaySyncingSwitch;
    private string pendingQrScanMode = QrScanActivity.ScanModeBind;

    private RelayAccountStore GetRelayStore()
        => relayStore ??= new RelayAccountStore(System.IO.Path.Combine(FilesDir!.AbsolutePath, "relay-identity"));

    private Button relayUpdate = null!;
    private DateTime nextUpdateCheck;
    private async Task CheckAndroidUpdateAsync()
    {
        if (DateTime.UtcNow < nextUpdateCheck) return;
        nextUpdateCheck = DateTime.UtcNow.AddMinutes(10);
        long installed = PackageManager?.GetPackageInfo(PackageName!, (PackageInfoFlags)0)?.LongVersionCode ?? 0;
        if (installed <= 0) return;
        bool newer = await DesktopUpdates.CheckAsync(installed);
        if (!IsFinishing && !IsDestroyed) relayUpdate.Visibility = newer ? ViewStates.Visible : ViewStates.Gone;
    }

    private void BuildPublicRelayPage()
    {
        publicRelayPage = ui.Column();

        var headerCard = ui.Card(publicRelayPage);
        headerCard.AddView(ui.Text("公网设备", 19));
        relayUpdate = ui.Button("发现新版 Android 客户端 · 下载 APK", () =>
        {
            try { StartActivity(new Intent(Intent.ActionView, global::Android.Net.Uri.Parse(DesktopUpdates.Root + DesktopUpdates.AndroidFile))); }
            catch (Exception) { relayStatusView.Text = "无法打开浏览器"; }
        }, true);
        relayUpdate.Visibility = ViewStates.Gone;
        headerCard.AddView(relayUpdate);
        relayStatusView = ui.Text("打开本页自动检查本机公网绑定状态", 13, "#66758C");
        headerCard.AddView(relayStatusView);

        // 未绑定视图：扫码自动绑定（主入口）+ 粘贴绑定码 + 折叠的手动 2FA 表单
        relayUnboundBox = ui.Column();
        publicRelayPage.AddView(relayUnboundBox);

        var quickCard = ui.Card(relayUnboundBox);
        quickCard.AddView(ui.Text("扫码注册新账号 / 绑定本机", 18));
        quickCard.AddView(ui.Text("• 新用户：扫描管理员手机上的「新用户注册邀请二维码」一步完成建号、本机 2FA 保存与设备绑定。\n• 已有账号：扫描服务器 account:bind-qr 生成的一次性绑定二维码。", 12, "#66758C"));
        relayDeviceNameInput = ui.Field(quickCard, "本机名称", string.IsNullOrWhiteSpace(Build.Model) ? "Android" : Build.Model);
        relayBindQrBtn = ui.Button("扫码注册 / 绑定本机（推荐）", () => StartQrScanWithPermission(QrScanActivity.ScanModeBind), true);
        quickCard.AddView(relayBindQrBtn);

        relayBindUriInput = ui.Field(quickCard, "或粘贴邀请码（aasc-register-invite://...）或绑定码（aasc-bind://...）");
        var pasteRow = ui.Row();
        pasteRow.AddView(ui.Button("从剪贴板粘贴", () =>
        {
            var clip = (ClipboardManager?)GetSystemService(ClipboardService);
            string? text = clip?.PrimaryClip?.ItemCount > 0 ? clip.PrimaryClip.GetItemAt(0)?.CoerceToText(this)?.ToString()?.Trim() : null;
            if (!string.IsNullOrEmpty(text)) relayBindUriInput.Text = text;
            else relayStatusView.Text = "剪贴板为空";
        }), new LinearLayout.LayoutParams(0, -2, 1));
        relayBindPasteBtn = ui.Button("使用码注册 / 绑定", () => _ = BindByUriAsync(relayBindUriInput.Text), true);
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

        // 设备与筛选优先，绑定、审批和账户管理收在同一区域。
        relayBoundBox = ui.Column();
        relayBoundBox.Visibility = ViewStates.Gone;
        publicRelayPage.AddView(relayBoundBox);
        LinearLayout filters = relayFilters = ui.Column();
        relayFilters.Visibility = ViewStates.Gone;
        headerCard.AddView(filters);
        relaySearch = ui.Search(filters, "按名称、设备 ID 或网关查找");
        LinearLayout filterRow = ui.Row();
        filterRow.SetGravity(GravityFlags.CenterVertical);
        relayReadyOnly = new CheckBox(this) { Text = "仅看就绪" };
        relayReadyOnly.SetTextColor(Color.ParseColor(ClientUi.Ink));
        filterRow.AddView(relayReadyOnly, new LinearLayout.LayoutParams(0, -2, 1));
        relayRefreshBtn = ui.Button("刷新", () => _ = RefreshPublicHostsAsync());
        filterRow.AddView(relayRefreshBtn, new LinearLayout.LayoutParams(-2, -2));
        filters.AddView(filterRow);
        relayCount = ui.Text("", 12, "#66758C");
        filters.AddView(relayCount);
        relayHostsBox = ui.Column();
        relayBoundBox.AddView(relayHostsBox);
        relaySearch.TextChanged += (_, _) => RenderPublicHosts();
        relayReadyOnly.CheckedChange += (_, _) => RenderPublicHosts();
        LinearLayout settings = ui.Card(relayBoundBox);
        LinearLayout accountCard = ui.Section(settings, "连接设置与账号");
        relayBoundSummary = ui.Text("", 13, "#66758C");
        accountCard.AddView(relayBoundSummary);
        var prefs = GetSharedPreferences("devices", FileCreationMode.Private)!;
        relayPublicAccountInput = ui.Field(accountCard, "原厂 Streamer 账号（可选，留空由宿主自动下发）", prefs.GetString("publicAccount", prefs.GetString("account", "")) ?? "");
        relayAllowTurnSwitch = new Switch(this) { Text = "允许回退 Relay 中转（关闭则仅尝试 UDP 直达）", Checked = false };
        relayAllowTurnSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        relayAllowTurnSwitch.CheckedChange += (_, e) =>
        {
            if (relaySyncingSwitch) return;
            GetRelayStore().SetAllowTurnFallback(e.IsChecked);
            relayStatusView.Text = e.IsChecked
                ? "已开启：直达失败时允许回退 Relay/TURN 中转"
                : "已关闭中转回退：连接公网电脑时仅尝试 UDP 直达";
        };
        accountCard.AddView(relayAllowTurnSwitch);
        relayApproveQrBtn = ui.Button("扫码批准新设备加入", () => StartQrScanWithPermission(QrScanActivity.ScanModeApprove), true);
        accountCard.AddView(relayApproveQrBtn);
        accountCard.AddView(ui.Button("解绑本机", ConfirmUnbindRelay));
        LinearLayout management = ui.Section(settings, "两步认证与管理");
        BuildLocalTotpCard(management);
        BuildRelayAdminCard(management);
    }

    private void ShowPublicRelay()
    {
        SelectPage(ClientPage.Public);
        _ = CheckAndroidUpdateAsync();
        var profile = RenderPublicRelayState();
        if (profile != null && !relayBusy) _ = RefreshPublicHostsAsync();
    }

    private RelayAccountProfile? RenderPublicRelayState()
    {
        var profile = GetRelayStore().LoadProfile();
        bool bound = profile != null;
        relayUnboundBox.Visibility = bound ? ViewStates.Gone : ViewStates.Visible;
        relayBoundBox.Visibility = relayFilters.Visibility = bound ? ViewStates.Visible : ViewStates.Gone;
        if (relayHostIdentity != null && (profile == null || relayHostIdentity != (profile.DeviceId, profile.RelayUrl, profile.Account)))
        {
            relayHostIdentity = null;
            relayHosts = [];
            RenderPublicHosts();
        }
        if (bound && profile != null)
        {
            string shortId = profile.DeviceId.Length > 12 ? profile.DeviceId[..12] + "…" : profile.DeviceId;
            relayBoundSummary.Text = $"账号：{profile.Account} · 设备：{profile.DeviceName}（{shortId}）\n服务：{profile.RelayUrl}";
            relaySyncingSwitch = true;
            try { relayAllowTurnSwitch.Checked = profile.AllowTurnFallback; }
            finally { relaySyncingSwitch = false; }
            RefreshLocalTotpUi(profile);
        }
        else
        {
            StopLocalTotpTimer();
            HideRelayAdminPanel();
            relayStatusView.Text = "本机尚未绑定公网 Relay，请扫描管理员注册邀请码或绑定码";
        }
        return profile;
    }

    private void StartQrScanWithPermission(string scanMode)
    {
        if (relayBusy) return;
        pendingQrScanMode = scanMode;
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
            var intent = new Intent(this, typeof(QrScanActivity));
            intent.PutExtra(QrScanActivity.ExtraScanMode, pendingQrScanMode);
            StartActivityForResult(intent, RequestQrScan);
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
            // 按二维码协议前缀直接分发，避免后台 Activity 重建丢失 pendingQrScanMode。
            if (uri.StartsWith("aasc-approve://v1?", StringComparison.OrdinalIgnoreCase))
            {
                ConfirmApproveJoinUri(uri);
            }
            else if (uri.StartsWith(RelayRegisterInviteUri.Prefix, StringComparison.OrdinalIgnoreCase))
            {
                relayBindUriInput.Text = uri;
                OpenRegisterWithInviteDialog(uri);
            }
            else
            {
                relayBindUriInput.Text = uri;
                _ = BindByUriAsync(uri);
            }
        }
        return true;
    }

    private void SetRelayBusy(bool busy)
    {
        relayBusy = busy;
        relayBindQrBtn.Enabled = relayBindPasteBtn.Enabled = relayBindManualBtn.Enabled = relayRefreshBtn.Enabled = relayApproveQrBtn.Enabled = !busy;
    }

    private void ConfirmApproveJoinUri(string rawUri)
    {
        var profile = GetRelayStore().LoadProfile();
        if (profile == null)
        {
            RenderPublicRelayState();
            return;
        }
        try
        {
            var approve = RelayApproveUri.Parse(rawUri);
            Uri.TryCreate(profile.RelayUrl, UriKind.Absolute, out var boundRelay);
            bool sameEndpoint = boundRelay != null && RelayApproveUri.SameRelayEndpoint(boundRelay, approve.Relay);
            // 同一台公网 Relay 常同时以域名（c.aasc.us）与纯 IP（120.79.245.103）提供服务；
            // 审批请求始终发往手机已绑定的 profile.RelayUrl，来源主机名不同时仅在弹窗内提示。
            string hostNotice = sameEndpoint || boundRelay == null
                ? ""
                : $"\n来源地址：{approve.Relay.Host}（将提交至本机已绑定的 {boundRelay.Host}）";
            string roleDesc = approve.Role == "host"
                ? "被控电脑（host，将可被同账号设备远控）"
                : "控制端（controller，将可连接你账号下的全部公网电脑）";

            var container = ui.Column();
            container.SetPadding(ui.Dp(20), ui.Dp(12), ui.Dp(20), ui.Dp(4));
            container.AddView(ui.Text(
                $"账号：{profile.Account}\n" +
                $"新设备名称：{approve.Name}\n" +
                $"申请角色：{roleDesc}{hostNotice}",
                13, ClientUi.Ink));
            container.AddView(ui.Text("请输入新设备屏幕上显示的 4 位确认码：", 13, "#66758C"));

            var codeInput = new EditText(this)
            {
                Hint = "4 位数字确认码",
                InputType = global::Android.Text.InputTypes.ClassNumber,
                Gravity = GravityFlags.CenterHorizontal,
                TextSize = 22
            };
            codeInput.SetFilters(new global::Android.Text.IInputFilter[] { new global::Android.Text.InputFilterLengthFilter(4) });
            codeInput.SetTextColor(Color.ParseColor(ClientUi.Ink));
            codeInput.SetHintTextColor(Color.ParseColor("#94A3B8"));
            container.AddView(codeInput, new LinearLayout.LayoutParams(-1, -2) { TopMargin = ui.Dp(8) });

            var errorHint = ui.Text("", 12, "#C62828");
            errorHint.Visibility = ViewStates.Gone;
            container.AddView(errorHint);

            var builder = new AlertDialog.Builder(this);
            builder.SetTitle("输入 4 位确认码并批准加入");
            builder.SetView(container);
            builder.SetNegativeButton("取消", (_, _) => { relayStatusView.Text = "已取消新设备入网审批"; });
            builder.SetPositiveButton("批准加入", (IDialogInterfaceOnClickListener?)null);
            var dialog = builder.Create()!;
            dialog.Window?.SetSoftInputMode(SoftInput.StateVisible);
            dialog.Show();

            var okBtn = dialog.GetButton((int)DialogButtonType.Positive);
            if (okBtn != null)
            {
                okBtn.Click += (_, _) =>
                {
                    string typed = codeInput.Text?.Trim() ?? "";
                    if (typed.Length != 4 || !typed.All(char.IsAsciiDigit))
                    {
                        errorHint.Text = "请输入新设备屏幕上的 4 位数字确认码";
                        errorHint.Visibility = ViewStates.Visible;
                        return;
                    }
                    dialog.Dismiss();
                    _ = ApproveJoinRequestAsync(profile, approve, typed);
                };
            }
            codeInput.RequestFocus();
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "无法识别入网审批二维码：" + ex.GetBaseException().Message;
        }
    }

    private async Task ApproveJoinRequestAsync(RelayAccountProfile profile, RelayApproveUri approve, string confirmationCode)
    {
        if (relayBusy) return;
        SetRelayBusy(true);
        relayStatusView.Text = $"正在审批「{approve.Name}」加入公网账号 {profile.Account}…";
        try
        {
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            RelayJoinApproved result;
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                result = await Task.Run(() => RelayDirectoryClient.ApproveJoinAsync(
                    new Uri(profile.RelayUrl), profile.RelayPin, cert, approve.RequestId, confirmationCode, cancel.Token));
            }
            relayStatusView.Text = $"已批准「{result.Name}」（{result.Role}）加入账号 {result.Account}，新设备将自动完成绑定";
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "批准新设备失败：" + ex.GetBaseException().Message;
        }
        finally
        {
            SetRelayBusy(false);
        }
    }

    private async Task BindByUriAsync(string? rawUri)
    {
        if (relayBusy) return;
        string trimmed = (rawUri ?? "").Trim();
        if (trimmed.StartsWith(RelayRegisterInviteUri.Prefix, StringComparison.OrdinalIgnoreCase))
        {
            OpenRegisterWithInviteDialog(trimmed);
            return;
        }
        SetRelayBusy(true);
        try
        {
            var bind = RelayBindUri.Parse(trimmed);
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
            RelayAccountProfileInfo? accountProfile = null;
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                var relayUri = new Uri(profile.RelayUrl);
                devices = await Task.Run(() => RelayDirectoryClient.ListAsync(relayUri, profile.RelayPin, cert, cancel.Token));
                try
                {
                    accountProfile = await Task.Run(() => RelayDirectoryClient.GetAccountProfileAsync(relayUri, profile.RelayPin, cert, cancel.Token));
                }
                catch { /* 兼容旧版 Relay（尚未实现 account.profile） */ }
            }
            if (IsFinishing || IsDestroyed || !MatchesCurrentProfile(profile)) return;
            ApplyRelayAccountProfile(profile, accountProfile);
            relayHostIdentity = (profile.DeviceId, profile.RelayUrl, profile.Account);
            relayHosts = PublicHostList.Hosts(devices);
            RenderPublicHosts();
            relayStatusView.Text = "已更新 · " + profile.Account;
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

    private bool MatchesCurrentProfile(RelayAccountProfile profile) =>
        GetRelayStore().LoadProfile() is { } current && current.DeviceId == profile.DeviceId &&
        current.RelayUrl == profile.RelayUrl && current.Account == profile.Account;

    private void RenderPublicHosts()
    {
        relayHostsBox.RemoveAllViews();
        if (relayHostIdentity == null) { relayCount.Text = ""; return; }
        RelayDevice[] visible = PublicHostList.Filter(relayHosts, relaySearch.Text, relayReadyOnly.Checked);
        relayCount.Text = PublicHostList.Count(relayHosts, visible.Length);
        if (visible.Length == 0)
            relayHostsBox.AddView(ui.Text(relayHosts.Length == 0
                ? "当前账号还没有电脑。请在宿主端绑定同一账号。"
                : "没有匹配项，请调整关键词或就绪筛选。", 13, "#52637C"));
        foreach (RelayDevice host in visible)
        {
            // 操作捕获对应设备，避免重排或同名电脑导致误连、误删。
            void Act(Action<RelayAccountProfile, RelayDevice> action)
            {
                if (relayBusy) return;
                RelayAccountProfile? profile = GetRelayStore().LoadProfile();
                if (profile == null || relayHostIdentity != (profile.DeviceId, profile.RelayUrl, profile.Account) ||
                    !relayHosts.Any(item => ReferenceEquals(item, host)))
                {
                    relayStatusView.Text = "目录已变化，请刷新后重试";
                    return;
                }
                action(profile, host);
            }
            bool ready = PublicHostList.Ready(host);
            LinearLayout item = ui.DeviceCard(relayHostsBox, host.Name, PublicHostList.Summary(host), PublicHostList.State(host), ready);
            LinearLayout more = ui.Column();
            Button connectHost = ui.Button(ready ? "连接" : "打开配置", () => Act(ConnectPublicHost), ready);
            Button details = ui.Button("更多", () => more.Visibility = more.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible);
            if (ready) ui.Actions(item, connectHost, ui.Button("独立桌面", () => Act(LaunchPublicDesktop)),
                ui.Button("仅转发", () => Act(LaunchPublicPortForward)), details);
            else ui.Actions(item, connectHost, details);
            more.Visibility = ViewStates.Gone;
            more.AddView(ui.Text(host.Display, 12, "#66758C"));
            more.AddView(ui.Text("设备 ID · " + host.Id, 12, "#66758C"));
            more.AddView(ui.Button("删除公网电脑", () => Act(ConfirmRemovePublicHost)));
            item.AddView(more);
        }
    }

    private void ConnectPublicHost(RelayAccountProfile profile, RelayDevice host)
    {
        string streamerAccount = relayPublicAccountInput.Text?.Trim() ?? "";
        GetSharedPreferences("devices", FileCreationMode.Private)!.Edit()!.PutString("publicAccount", streamerAccount)!.Apply();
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
                LaunchPublicTunnelActivity(profile, host, host.Gateway, autoConnect: PublicHostList.Ready(host));
            });
            dialog.Show();
            return;
        }
        if (tofu == GatewayTofuStatus.FirstUse)
            GetRelayStore().AcceptGatewayPin(host.Id, host.Gateway.Fingerprint);
        LaunchPublicTunnelActivity(profile, host, host.Gateway, autoConnect: PublicHostList.Ready(host));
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
        intent.PutExtra("allowTurn", relayAllowTurnSwitch?.Checked == true);
        if (gateway != null)
        {
            intent.PutExtra("gatewayName", gateway.Name);
            intent.PutExtra("gatewayPort", gateway.Port);
            intent.PutExtra("gatewayFingerprint", gateway.Fingerprint);
            intent.PutExtra("autoConnectRelay", autoConnect);
        }
        OpenPlayer(intent);
    }

    private void LaunchPublicPortForward(RelayAccountProfile profile, RelayDevice host)
        => LaunchGateway(profile, host, false);

    private void LaunchPublicDesktop(RelayAccountProfile profile, RelayDevice host)
        => LaunchGateway(profile, host, true);

    private void LaunchGateway(RelayAccountProfile profile, RelayDevice host, bool desktop)
    {
        if (host.Gateway == null) return;
        if (!desktop && forwardPage.Active) { relayStatusView.Text = "请先在转发页断开当前隧道"; return; }
        void Launch()
        {
            if (IsDestroyed || !MatchesCurrentProfile(profile)) return;
            if (!desktop) { OpenPublicForward(profile, host); return; }
            try { _ = ConnectDesktopAsync(forwardPage.PublicRequest(profile, host, relayAllowTurnSwitch.Checked), host.Name); }
            catch (Exception ex) { relayStatusView.Text = ex.Message; }
        }
        var tofu = GetRelayStore().CheckGatewayTofu(host.Id, host.Gateway.Fingerprint);
        if (tofu == GatewayTofuStatus.Changed)
        {
            using var dialog = new AlertDialog.Builder(this);
            dialog.SetTitle("网关证书指纹已变更");
            dialog.SetMessage($"电脑「{host.Name}」上报的新网关证书指纹与上次不同：\n{host.Gateway.Fingerprint[..16]}…\n确认该电脑重新配置过网关证书后才继续。");
            dialog.SetNegativeButton("取消", (_, _) => { });
            dialog.SetPositiveButton(desktop ? "信任并连接" : "信任并转发", (_, _) =>
            {
                if (!MatchesCurrentProfile(profile)) return;
                GetRelayStore().AcceptGatewayPin(host.Id, host.Gateway.Fingerprint);
                Launch();
            });
            dialog.Show();
            return;
        }
        if (tofu == GatewayTofuStatus.FirstUse)
            GetRelayStore().AcceptGatewayPin(host.Id, host.Gateway.Fingerprint);
        Launch();
    }

    private void OpenPublicForward(RelayAccountProfile profile, RelayDevice host)
    {
        if (forwardPage.Active || !MatchesCurrentProfile(profile)) return;
        pages.OpenPublicForward();
        forwardPage.StartPublic(profile, host, relayAllowTurnSwitch.Checked);
        if (pages.Current != ClientPage.Forward) return;
        RenderPage();
        pageViews[ClientPage.Forward].ScrollTo(0, 0);
    }

    private void ConfirmRemovePublicHost(RelayAccountProfile profile, RelayDevice host)
    {
        string state = host.ReverseOnline ? "公网就绪" : host.Online ? "在线" : "离线";
        using var dialog = new AlertDialog.Builder(this);
        dialog.SetTitle("删除公网电脑？");
        dialog.SetMessage($"确定从账号「{profile.Account}」中删除「{host.Name}」（{state}）？\n\n删除后该电脑的公网通道会立即断开并移除授权，后续如需重连可重新扫码绑定。");
        dialog.SetNegativeButton("取消", (_, _) => { });
        dialog.SetPositiveButton("删除", (_, _) => { _ = RemovePublicHostAsync(profile, host); });
        dialog.Show();
    }

    private async Task RemovePublicHostAsync(RelayAccountProfile profile, RelayDevice host)
    {
        if (relayBusy) return;
        SetRelayBusy(true);
        relayStatusView.Text = $"正在删除公网电脑「{host.Name}」…";
        try
        {
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                await Task.Run(() => RelayDirectoryClient.RemoveDeviceAsync(new Uri(profile.RelayUrl), profile.RelayPin, cert, host.Id, cancel.Token));
            }
            relayHosts = relayHosts.Where(h => h.Id != host.Id).ToArray();
            RenderPublicHosts();
            relayStatusView.Text = $"已删除公网电脑「{host.Name}」，正在刷新列表…";
            SetRelayBusy(false);
            await RefreshPublicHostsAsync();
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "删除公网电脑失败：" + ex.GetBaseException().Message;
            SetRelayBusy(false);
        }
    }

    private void ConfirmUnbindRelay()
    {
        if (relayBusy) return;
        using var dialog = new AlertDialog.Builder(this);
        dialog.SetTitle("解绑本机公网身份？");
        dialog.SetMessage("将删除本机自动生成的公网设备证书、绑定记录及本机保存的两步认证（2FA）密钥；如未备份 2FA 密钥或恢复码，请先导出。");
        dialog.SetNegativeButton("取消", (_, _) => { });
        dialog.SetPositiveButton("解绑", (_, _) =>
        {
            if (relayBusy) return;
            GetRelayStore().Unbind();
            relayHosts = [];
            relayHostIdentity = null;
            relaySearch.Text = "";
            relayReadyOnly.Checked = false;
            relayHostsBox.RemoveAllViews();
            HideRelayAdminPanel();
            StopLocalTotpTimer();
            RenderPublicRelayState();
        });
        dialog.Show();
    }
}
