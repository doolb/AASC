using Android.App;
using Android.Content;
using Android.Graphics;
using Android.OS;
using Android.Text;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;
using ZXing;
using ZXing.Common;
using ZXing.QrCode;
using ZXing.QrCode.Internal;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    // 本机内置 2FA（TOTP 验证器）UI 与 1 秒倒计时刷新器
    private TextView relayTotpCodeView = null!, relayTotpMetaView = null!;
    private Button relayTotpCopyBtn = null!, relayTotpManageBtn = null!;
    private Handler? totpTickHandler;
    private Java.Lang.Runnable? totpTickRunnable;

    // 管理员面板 UI（仅当 account.profile 返回 isAdmin == true 时显示）
    private LinearLayout relayAdminCard = null!, relayAdminInvitesBox = null!, relayAdminAccountsBox = null!;
    private TextView relayAdminStatusView = null!;
    private Button relayAdminInviteBtn = null!, relayAdminRefreshBtn = null!;
    private bool relayIsAdmin;

    private void BuildLocalTotpCard(LinearLayout parent)
    {
        var totpCard = ui.Card(parent);
        totpCard.AddView(ui.Text("本机两步认证（2FA 验证器）", 18));
        relayTotpCodeView = new TextView(this)
        {
            Text = "未保存本机 2FA 密钥",
            TextSize = 26,
            Typeface = Typeface.Monospace,
            Gravity = GravityFlags.CenterHorizontal
        };
        relayTotpCodeView.SetTextColor(Color.ParseColor(ClientUi.Brand));
        relayTotpCodeView.SetPadding(0, ui.Dp(6), 0, ui.Dp(2));
        totpCard.AddView(relayTotpCodeView);

        relayTotpMetaView = ui.Text("可在本机 APK 中保存 2FA 密钥，无需安装第三方验证器 App。", 12, "#66758C");
        relayTotpMetaView.Gravity = GravityFlags.CenterHorizontal;
        totpCard.AddView(relayTotpMetaView);

        var row = ui.Row();
        relayTotpCopyBtn = ui.Button("复制 6 位动态码", CopyCurrentLocalTotp, true);
        row.AddView(relayTotpCopyBtn, new LinearLayout.LayoutParams(0, -2, 1));
        relayTotpManageBtn = ui.Button("导入 / 备份密钥", OpenLocalTotpManageDialog);
        row.AddView(relayTotpManageBtn, new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(6) });
        totpCard.AddView(row);
    }

    private void RefreshLocalTotpUi(RelayAccountProfile? profile)
    {
        if (profile == null || string.IsNullOrWhiteSpace(profile.TotpSecret))
        {
            StopLocalTotpTimer();
            relayTotpCodeView.Text = "未保存本机 2FA 密钥";
            relayTotpCodeView.TextSize = 15;
            relayTotpCodeView.SetTextColor(Color.ParseColor("#66758C"));
            relayTotpMetaView.Text = "点「导入 / 备份密钥」可粘贴 Base32 密钥或 otpauth:// 链接保存在本机。";
            relayTotpCopyBtn.Enabled = false;
            return;
        }
        UpdateLocalTotpTick(profile.TotpSecret);
        StartLocalTotpTimer();
    }

    private void UpdateLocalTotpTick(string secret)
    {
        try
        {
            string code = TotpUtility.ComputeCode(secret);
            int remaining = TotpUtility.RemainingSeconds();
            relayTotpCodeView.Text = $"{code[..3]} {code[3..]}";
            relayTotpCodeView.TextSize = 28;
            relayTotpCodeView.SetTextColor(Color.ParseColor(remaining <= 5 ? "#C62828" : ClientUi.Brand));
            relayTotpMetaView.Text = $"每 30 秒自动刷新 · 剩余 {remaining} 秒（仅存于本机私密目录）";
            relayTotpCopyBtn.Enabled = true;
        }
        catch
        {
            relayTotpCodeView.Text = "密钥格式异常";
            relayTotpCodeView.TextSize = 15;
            relayTotpCopyBtn.Enabled = false;
        }
    }

    private void StartLocalTotpTimer()
    {
        StopLocalTotpTimer();
        totpTickHandler = new Handler(Looper.MainLooper!);
        totpTickRunnable = new Java.Lang.Runnable(() =>
        {
            if (IsFinishing || IsDestroyed || publicRelayPage.Visibility != ViewStates.Visible)
            {
                StopLocalTotpTimer();
                return;
            }
            var current = GetRelayStore().LoadProfile();
            if (current == null || string.IsNullOrWhiteSpace(current.TotpSecret))
            {
                RefreshLocalTotpUi(current);
                return;
            }
            UpdateLocalTotpTick(current.TotpSecret);
            totpTickHandler?.PostDelayed(totpTickRunnable!, 1000);
        });
        totpTickHandler.PostDelayed(totpTickRunnable, 1000);
    }

    private void StopLocalTotpTimer()
    {
        if (totpTickHandler != null && totpTickRunnable != null)
            totpTickHandler.RemoveCallbacks(totpTickRunnable);
        totpTickRunnable = null;
        totpTickHandler = null;
    }

    private void CopyCurrentLocalTotp()
    {
        var profile = GetRelayStore().LoadProfile();
        if (profile == null || string.IsNullOrWhiteSpace(profile.TotpSecret)) return;
        try
        {
            string code = TotpUtility.ComputeCode(profile.TotpSecret);
            CopyTextToClipboard("AASC 2FA", code, sensitive: true);
            relayStatusView.Text = "已复制当前 6 位 2FA 动态码（30 秒内有效）";
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "生成 2FA 验证码失败：" + ex.GetBaseException().Message;
        }
    }

    private void OpenLocalTotpManageDialog()
    {
        var profile = GetRelayStore().LoadProfile();
        if (profile == null) return;

        var scroll = new ScrollView(this);
        var box = ui.Column();
        box.SetPadding(ui.Dp(18), ui.Dp(12), ui.Dp(18), ui.Dp(8));
        scroll.AddView(box);

        bool hasSecret = !string.IsNullOrWhiteSpace(profile.TotpSecret);
        if (hasSecret)
        {
            string secret = profile.TotpSecret!;
            string otpUri = TotpUtility.FormatOtpAuthUri(profile.Account, secret);
            box.AddView(ui.Text("当前已在本机 APK 保存两步认证密钥。你也可以用其他验证器 App 扫描下方二维码做离线备份：", 12, "#66758C"));
            var qrBmp = RenderQrBitmap(otpUri, ui.Dp(210));
            if (qrBmp != null)
            {
                var img = new ImageView(this);
                img.SetImageBitmap(qrBmp);
                img.SetPadding(0, ui.Dp(8), 0, ui.Dp(8));
                box.AddView(img, new LinearLayout.LayoutParams(ui.Dp(210), ui.Dp(210)) { Gravity = GravityFlags.CenterHorizontal });
            }
            box.AddView(ui.Text($"Base32 密钥：{secret}", 12, ClientUi.Ink));
            var copyRow = ui.Row();
            copyRow.AddView(ui.Button("复制 Base32 密钥", () =>
            {
                CopyTextToClipboard("AASC 2FA Secret", secret, sensitive: true);
                Toast.MakeText(this, "已复制 Base32 密钥", ToastLength.Short)?.Show();
            }), new LinearLayout.LayoutParams(0, -2, 1));
            copyRow.AddView(ui.Button("复制 otpauth 链接", () =>
            {
                CopyTextToClipboard("AASC 2FA URI", otpUri, sensitive: true);
                Toast.MakeText(this, "已复制 otpauth:// 链接", ToastLength.Short)?.Show();
            }), new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(6) });
            box.AddView(copyRow);
        }
        else
        {
            box.AddView(ui.Text("粘贴服务器 account:show-2fa 输出的 Base32 密钥或 otpauth://totp/... 链接，即可保存在本机 APK 中自动生成 6 位动态码：", 12, "#66758C"));
        }

        var input = ui.Field(box, hasSecret ? "替换本机 2FA 密钥（可选）" : "Base32 密钥或 otpauth:// 链接");
        var errText = ui.Text("", 12, "#C62828");
        errText.Visibility = ViewStates.Gone;
        box.AddView(errText);

        var builder = new AlertDialog.Builder(this);
        builder.SetTitle("本机两步认证（2FA）密钥管理");
        builder.SetView(scroll);
        builder.SetNegativeButton("关闭", (_, _) => { });
        if (hasSecret)
        {
            builder.SetNeutralButton("清除本机密钥", (_, _) =>
            {
                var updated = GetRelayStore().SetTotpSecret(null);
                RefreshLocalTotpUi(updated);
                relayStatusView.Text = "已清除本机保存的 2FA 密钥（服务端两步认证保持不变）";
            });
        }
        builder.SetPositiveButton("保存密钥", (IDialogInterfaceOnClickListener?)null);
        var dialog = builder.Create()!;
        dialog.Show();

        var saveBtn = dialog.GetButton((int)DialogButtonType.Positive);
        if (saveBtn != null)
        {
            saveBtn.Click += (_, _) =>
            {
                string raw = input.Text?.Trim() ?? "";
                if (string.IsNullOrEmpty(raw))
                {
                    if (hasSecret) { dialog.Dismiss(); return; }
                    errText.Text = "请输入 Base32 密钥或 otpauth:// 链接";
                    errText.Visibility = ViewStates.Visible;
                    return;
                }
                try
                {
                    var updated = GetRelayStore().SetTotpSecret(raw);
                    RefreshLocalTotpUi(updated);
                    relayStatusView.Text = "已在本机保存两步认证密钥，动态码已生效";
                    dialog.Dismiss();
                }
                catch (Exception ex)
                {
                    errText.Text = ex.GetBaseException().Message;
                    errText.Visibility = ViewStates.Visible;
                }
            };
        }
    }

    // ==================== 未注册 APK 扫码注册普通账号弹窗 ====================

    private void OpenRegisterWithInviteDialog(string rawUri)
    {
        if (GetRelayStore().LoadProfile() != null)
        {
            relayStatusView.Text = "本机已绑定公网账号，请先解绑或在未绑定设备上扫码注册";
            return;
        }
        RelayRegisterInviteUri invite;
        try
        {
            invite = RelayRegisterInviteUri.Parse(rawUri);
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "无法识别管理员注册邀请码：" + ex.GetBaseException().Message;
            return;
        }

        var scroll = new ScrollView(this);
        var box = ui.Column();
        box.SetPadding(ui.Dp(18), ui.Dp(12), ui.Dp(18), ui.Dp(8));
        scroll.AddView(box);

        box.AddView(ui.Text($"目标 Relay：{invite.Relay.Host}\n角色：普通用户（仅能管理自己名下设备）", 12, "#66758C"));
        var accountInput = ui.Field(box, "注册账号名（2~32 位小写字母/数字/._-）", invite.PresetAccount ?? "");
        if (!string.IsNullOrEmpty(invite.PresetAccount))
        {
            accountInput.Enabled = false;
            box.AddView(ui.Text("管理员已指定该邀请码的账号名。", 11, "#66758C"));
        }
        var pwdInput = ui.Field(box, "设置账号口令（至少 10 位，不保存）", secret: true);
        var confirmInput = ui.Field(box, "再次输入口令确认", secret: true);
        string defaultDev = !string.IsNullOrWhiteSpace(relayDeviceNameInput?.Text)
            ? relayDeviceNameInput.Text.Trim()
            : (string.IsNullOrWhiteSpace(Build.Model) ? "Android" : Build.Model);
        var devNameInput = ui.Field(box, "本机设备名称", defaultDev);

        var saveLocalTotpSwitch = new Switch(this)
        {
            Text = "将两步认证（2FA）保存在本机 APK（推荐，免装第三方验证器）",
            Checked = true
        };
        saveLocalTotpSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        box.AddView(saveLocalTotpSwitch);

        var errText = ui.Text("", 12, "#C62828");
        errText.Visibility = ViewStates.Gone;
        box.AddView(errText);

        var builder = new AlertDialog.Builder(this);
        builder.SetTitle("注册新普通账号并绑定本机");
        builder.SetView(scroll);
        builder.SetNegativeButton("取消", (_, _) => { relayStatusView.Text = "已取消注册"; });
        builder.SetPositiveButton("立即注册并绑定", (IDialogInterfaceOnClickListener?)null);
        var dialog = builder.Create()!;
        dialog.Window?.SetSoftInputMode(SoftInput.StateVisible);
        dialog.Show();

        var okBtn = dialog.GetButton((int)DialogButtonType.Positive);
        if (okBtn != null)
        {
            okBtn.Click += (_, _) =>
            {
                string acct = (accountInput.Text ?? "").Trim().ToLowerInvariant();
                string pwd = pwdInput.Text ?? "";
                string confirm = confirmInput.Text ?? "";
                string devName = (devNameInput.Text ?? "").Trim();
                if (acct.Length is < 2 or > 32)
                {
                    errText.Text = "账号名需为 2~32 位小写字母、数字、点、下划线或连字符";
                    errText.Visibility = ViewStates.Visible;
                    return;
                }
                if (pwd.Length is < 10 or > 128)
                {
                    errText.Text = "口令长度需在 10~128 位之间";
                    errText.Visibility = ViewStates.Visible;
                    return;
                }
                if (pwd != confirm)
                {
                    errText.Text = "两次输入的口令不一致";
                    errText.Visibility = ViewStates.Visible;
                    return;
                }
                bool saveTotp = saveLocalTotpSwitch.Checked;
                pwdInput.Text = "";
                confirmInput.Text = "";
                dialog.Dismiss();
                _ = SubmitRegisterWithInviteAsync(invite, acct, pwd, devName, saveTotp);
            };
        }
    }

    private async Task SubmitRegisterWithInviteAsync(
        RelayRegisterInviteUri invite, string account, string password, string deviceName, bool saveLocalTotp)
    {
        if (relayBusy) return;
        SetRelayBusy(true);
        relayStatusView.Text = $"正在注册普通账号「{account}」并绑定本机证书…";
        try
        {
            using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var (profile, recoveryCodes, totpSecret) = await Task.Run(() =>
                GetRelayStore().RegisterWithInviteAsync(invite, account, password, deviceName, saveLocalTotp, null, cancel.Token));
            relayBindUriInput.Text = "";
            relayStatusView.Text = $"注册并绑定成功！账号：{profile.Account}";
            RenderPublicRelayState();
            SetRelayBusy(false);
            ShowRegistrationCompletedDialog(profile.Account, recoveryCodes, totpSecret, saveLocalTotp);
            await RefreshPublicHostsAsync();
        }
        catch (Exception ex)
        {
            relayStatusView.Text = "注册失败：" + ex.GetBaseException().Message;
            SetRelayBusy(false);
        }
    }

    private void ShowRegistrationCompletedDialog(
        string registeredAccount, IReadOnlyList<string> recoveryCodes, string totpSecret, bool savedLocally)
    {
        var scroll = new ScrollView(this);
        var box = ui.Column();
        box.SetPadding(ui.Dp(18), ui.Dp(12), ui.Dp(18), ui.Dp(8));
        scroll.AddView(box);

        string totpNote = savedLocally
            ? "两步认证（2FA）密钥已自动保存在本机 APK 的「本机两步认证」卡片中。"
            : $"你未勾选本机保存 2FA，请务必立即将下方 Base32 密钥导入你的验证器 App：\n{totpSecret}";
        box.AddView(ui.Text($"账号「{registeredAccount}」注册成功并已绑定本机！\n{totpNote}", 13, ClientUi.Ink));

        if (!savedLocally)
        {
            var qrBmp = RenderQrBitmap(TotpUtility.FormatOtpAuthUri(registeredAccount, totpSecret), ui.Dp(190));
            if (qrBmp != null)
            {
                var img = new ImageView(this);
                img.SetImageBitmap(qrBmp);
                box.AddView(img, new LinearLayout.LayoutParams(ui.Dp(190), ui.Dp(190)) { Gravity = GravityFlags.CenterHorizontal });
            }
        }

        string codesText = string.Join("\n", recoveryCodes);
        box.AddView(ui.Text("\n以下 8 组一次性恢复码仅显示这一次，请离线妥善保存：", 13, "#C62828"));
        var codesView = new TextView(this)
        {
            Text = codesText,
            TextSize = 14,
            Typeface = Typeface.Monospace
        };
        codesView.SetTextColor(Color.ParseColor(ClientUi.Ink));
        codesView.SetPadding(ui.Dp(8), ui.Dp(6), ui.Dp(8), ui.Dp(6));
        box.AddView(codesView);

        var builder = new AlertDialog.Builder(this);
        builder.SetTitle("注册成功 · 请保存恢复码");
        builder.SetView(scroll);
        builder.SetNeutralButton("一键复制恢复码", (_, _) =>
        {
            CopyTextToClipboard("AASC Recovery Codes", codesText, sensitive: true);
            Toast.MakeText(this, "已复制 8 组恢复码", ToastLength.Short)?.Show();
        });
        builder.SetPositiveButton("我已保存", (_, _) => { });
        builder.Show();
    }

    // ==================== 管理员控制台卡片（仅 isAdmin == true 可见） ====================

    private void BuildRelayAdminCard(LinearLayout parent)
    {
        relayAdminCard = ui.Card(parent);
        relayAdminCard.Visibility = ViewStates.Gone;
        relayAdminCard.AddView(ui.Text("管理员控制台", 18, ClientUi.Brand));
        relayAdminStatusView = ui.Text("你拥有 Relay 管理员权限（由服务器 SSH 控制台授予）：可签发新用户注册二维码并启停普通用户。", 12, "#66758C");
        relayAdminCard.AddView(relayAdminStatusView);

        var btnRow = ui.Row();
        relayAdminInviteBtn = ui.Button("生成新用户注册二维码", OpenCreateInviteDialog, true);
        btnRow.AddView(relayAdminInviteBtn, new LinearLayout.LayoutParams(0, -2, 3));
        relayAdminRefreshBtn = ui.Button("刷新", () => _ = RefreshAdminDashboardAsync());
        btnRow.AddView(relayAdminRefreshBtn, new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(6) });
        relayAdminCard.AddView(btnRow);

        relayAdminCard.AddView(ui.Text("生效中的注册邀请", 14, ClientUi.Ink));
        relayAdminInvitesBox = ui.Column();
        relayAdminCard.AddView(relayAdminInvitesBox);

        relayAdminCard.AddView(ui.Text("账号管理（仅可启停普通用户，管理员仅限 SSH 修改）", 14, ClientUi.Ink));
        relayAdminAccountsBox = ui.Column();
        relayAdminCard.AddView(relayAdminAccountsBox);
    }

    private void HideRelayAdminPanel()
    {
        relayIsAdmin = false;
        if (relayAdminCard != null) relayAdminCard.Visibility = ViewStates.Gone;
        relayAdminInvitesBox?.RemoveAllViews();
        relayAdminAccountsBox?.RemoveAllViews();
    }

    private void ApplyRelayAccountProfile(RelayAccountProfile profile, RelayAccountProfileInfo? info)
    {
        relayIsAdmin = info?.IsAdmin == true;
        if (!relayIsAdmin)
        {
            relayAdminCard.Visibility = ViewStates.Gone;
            return;
        }
        relayAdminCard.Visibility = ViewStates.Visible;
        string shortId = profile.DeviceId.Length > 12 ? profile.DeviceId[..12] + "…" : profile.DeviceId;
        relayBoundSummary.Text = $"账号：{profile.Account}（管理员） · 设备：{profile.DeviceName}（{shortId}）\n服务：{profile.RelayUrl}";
        _ = RefreshAdminDashboardAsync();
    }

    private async Task RefreshAdminDashboardAsync()
    {
        var profile = GetRelayStore().LoadProfile();
        if (profile == null || !relayIsAdmin) return;
        relayAdminStatusView.Text = "正在加载账号与注册邀请列表…";
        try
        {
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            RelayAdminDashboard dashboard;
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                dashboard = await Task.Run(() => RelayDirectoryClient.AdminListAccountsAsync(
                    new Uri(profile.RelayUrl), profile.RelayPin, cert, cancel.Token));
            }
            RenderAdminDashboard(profile, dashboard);
        }
        catch (Exception ex)
        {
            relayAdminStatusView.Text = "加载管理数据失败：" + ex.GetBaseException().Message;
        }
    }

    private void RenderAdminDashboard(RelayAccountProfile profile, RelayAdminDashboard dashboard)
    {
        relayAdminStatusView.Text = $"共 {dashboard.Accounts.Count} 个账号，{dashboard.Invites.Count} 条生效邀请";

        relayAdminInvitesBox.RemoveAllViews();
        if (dashboard.Invites.Count == 0)
        {
            relayAdminInvitesBox.AddView(ui.Text("暂无未使用的注册邀请。", 12, "#66758C"));
        }
        else
        {
            foreach (var inv in dashboard.Invites)
            {
                var row = ui.Row();
                row.SetPadding(0, ui.Dp(4), 0, ui.Dp(4));
                string target = string.IsNullOrWhiteSpace(inv.PresetAccount) ? "不限账号名" : $"指定账号：{inv.PresetAccount}";
                string exp = DateTimeOffset.FromUnixTimeSeconds(inv.ExpiresAt).ToLocalTime().ToString("HH:mm:ss");
                var label = ui.Text($"• {target}（有效至 {exp}）", 12, ClientUi.Ink);
                row.AddView(label, new LinearLayout.LayoutParams(0, -2, 3));
                var revokeBtn = ui.Button("撤销", () => _ = RevokeInviteAsync(profile, inv.InviteId));
                row.AddView(revokeBtn, new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(6) });
                relayAdminInvitesBox.AddView(row);
            }
        }

        relayAdminAccountsBox.RemoveAllViews();
        foreach (var acct in dashboard.Accounts.OrderByDescending(a => a.Role == "admin").ThenBy(a => a.Account, StringComparer.OrdinalIgnoreCase))
        {
            var row = ui.Row();
            row.SetPadding(0, ui.Dp(6), 0, ui.Dp(6));
            string roleBadge = acct.Role == "admin" ? "管理员" : "普通用户";
            string stateBadge = acct.Enabled ? "启用" : "已停用";
            var infoView = ui.Text(
                $"{acct.Account} [{roleBadge} · {stateBadge}]\n设备 {acct.DeviceCount} 台 · 在线 {acct.OnlineCount} 台",
                12,
                acct.Enabled ? ClientUi.Ink : "#94A3B8");
            row.AddView(infoView, new LinearLayout.LayoutParams(0, -2, 3));

            if (acct.Role == "admin")
            {
                var tag = ui.Text("仅 SSH 可改", 11, "#66758C");
                tag.Gravity = GravityFlags.Center;
                row.AddView(tag, new LinearLayout.LayoutParams(0, -2, 1));
            }
            else
            {
                bool nextEnabled = !acct.Enabled;
                var toggleBtn = ui.Button(nextEnabled ? "启用" : "停用", () => ConfirmToggleAccountEnabled(profile, acct, nextEnabled));
                row.AddView(toggleBtn, new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(6) });
            }
            relayAdminAccountsBox.AddView(row);
            foreach (var device in dashboard.Devices.Where(d => d.Owner == acct.Account && d.Id is { Length: 64 }))
            {
                string state = device.Online ? "在线" : "离线";
                relayAdminAccountsBox.AddView(ui.Text($"{device.Name} · {device.Id[..Math.Min(8,device.Id.Length)]} · {state}\n{device.ActivitySummary}", 12));
                if (!device.Manageable) continue;
                var actions = new LinearLayout(this) { Orientation = Orientation.Horizontal };
                if (device.Online) actions.AddView(ui.Button("踢下线", () => ConfirmDeviceAction(profile, device, false)));
                actions.AddView(ui.Button("吊销设备证书", () => ConfirmDeviceAction(profile, device, true)));
                relayAdminAccountsBox.AddView(actions);
            }
        }
    }

    private void ConfirmDeviceAction(RelayAccountProfile profile, RelayDevice device, bool revoke)
    {
        string action = revoke ? "吊销设备证书" : "踢下线";
        using var dialog = new AlertDialog.Builder(this);
        dialog.SetTitle($"{action} · {device.Owner} / {device.Name}");
        dialog.SetMessage($"设备 {device.Id[..8]}…\n" + (revoke
            ? "将断开连接并永久拒绝此证书。重新绑定需要新证书。"
            : "仅断开当前连接，设备可能自动重连。"));
        dialog.SetNegativeButton("取消", (_, _) => { });
        dialog.SetPositiveButton(action, async (_, _) =>
        {
            try
            {
                using var cert = GetRelayStore().EnsureCertificate(profile.DeviceName).Certificate;
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                await RelayDirectoryClient.AdminDeviceAsync(new Uri(profile.RelayUrl), profile.RelayPin, cert, device.Id, revoke, cancel.Token);
                await RefreshAdminDashboardAsync();
            }
            catch (Exception ex) { relayAdminStatusView.Text = action + "失败 · " + ex.GetType().Name; }
        });
        dialog.Show();
    }

    private void OpenCreateInviteDialog()
    {
        var profile = GetRelayStore().LoadProfile();
        if (profile == null || !relayIsAdmin) return;

        var box = ui.Column();
        box.SetPadding(ui.Dp(18), ui.Dp(12), ui.Dp(18), ui.Dp(8));
        box.AddView(ui.Text("生成一次性新用户注册二维码，未注册的 APK 扫码即可注册普通账号并绑定本机（用过即毁）。", 12, "#66758C"));
        var presetInput = ui.Field(box, "指定新账号名（可选，留空由用户自填）");
        var ttlInput = ui.Field(box, "有效时长（秒，60~3600，默认 600）", "600");
        ttlInput.InputType = InputTypes.ClassNumber;

        var builder = new AlertDialog.Builder(this);
        builder.SetTitle("生成新用户注册邀请二维码");
        builder.SetView(box);
        builder.SetNegativeButton("取消", (_, _) => { });
        builder.SetPositiveButton("生成二维码", (_, _) =>
        {
            string? preset = string.IsNullOrWhiteSpace(presetInput.Text) ? null : presetInput.Text.Trim().ToLowerInvariant();
            int ttl = int.TryParse(ttlInput.Text?.Trim(), out int parsed) ? Math.Clamp(parsed, 60, 3600) : 600;
            _ = CreateAndShowInviteQrAsync(profile, preset, ttl);
        });
        builder.Show();
    }

    private async Task CreateAndShowInviteQrAsync(RelayAccountProfile profile, string? presetAccount, int ttlSeconds)
    {
        relayAdminStatusView.Text = "正在向 Relay 申请一次性注册邀请…";
        try
        {
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            RelayIssuedRegisterInvite issued;
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                issued = await Task.Run(() => RelayDirectoryClient.AdminCreateInviteAsync(
                    new Uri(profile.RelayUrl), profile.RelayPin, cert, presetAccount, ttlSeconds, cancel.Token));
            }
            string inviteUri = RelayRegisterInviteUri.Format(
                new Uri(profile.RelayUrl), profile.RelayPin, profile.StunUrl, issued.Token, issued.PresetAccount);
            ShowInviteQrDialog(issued, inviteUri);
            await RefreshAdminDashboardAsync();
        }
        catch (Exception ex)
        {
            relayAdminStatusView.Text = "签发注册邀请失败：" + ex.GetBaseException().Message;
        }
    }

    private void ShowInviteQrDialog(RelayIssuedRegisterInvite issued, string inviteUri)
    {
        var box = ui.Column();
        box.SetPadding(ui.Dp(18), ui.Dp(12), ui.Dp(18), ui.Dp(8));
        string target = string.IsNullOrWhiteSpace(issued.PresetAccount) ? "不限账号名" : issued.PresetAccount;
        string exp = DateTimeOffset.FromUnixTimeSeconds(issued.ExpiresAt).ToLocalTime().ToString("HH:mm:ss");
        box.AddView(ui.Text($"请让新用户打开未绑定的 APK，点击「扫码注册 / 绑定本机」扫描下方二维码。\n指定账号：{target} · 有效至 {exp}（一次性）", 12, "#66758C"));

        var bmp = RenderQrBitmap(inviteUri, ui.Dp(250));
        if (bmp != null)
        {
            var img = new ImageView(this);
            img.SetImageBitmap(bmp);
            img.SetPadding(0, ui.Dp(10), 0, ui.Dp(10));
            box.AddView(img, new LinearLayout.LayoutParams(ui.Dp(250), ui.Dp(250)) { Gravity = GravityFlags.CenterHorizontal });
        }

        var builder = new AlertDialog.Builder(this);
        builder.SetTitle("新用户注册邀请二维码");
        builder.SetView(box);
        builder.SetNeutralButton("复制邀请链接", (_, _) =>
        {
            CopyTextToClipboard("AASC Register Invite", inviteUri);
            Toast.MakeText(this, "已复制注册邀请链接", ToastLength.Short)?.Show();
        });
        builder.SetPositiveButton("完成", (_, _) => { });
        builder.Show();
    }

    private async Task RevokeInviteAsync(RelayAccountProfile profile, string inviteId)
    {
        relayAdminStatusView.Text = "正在撤销注册邀请…";
        try
        {
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                await Task.Run(() => RelayDirectoryClient.AdminRevokeInviteAsync(
                    new Uri(profile.RelayUrl), profile.RelayPin, cert, inviteId, cancel.Token));
            }
            await RefreshAdminDashboardAsync();
        }
        catch (Exception ex)
        {
            relayAdminStatusView.Text = "撤销邀请失败：" + ex.GetBaseException().Message;
        }
    }

    private void ConfirmToggleAccountEnabled(RelayAccountProfile profile, RelayAdminAccountSummary target, bool nextEnabled)
    {
        string action = nextEnabled ? "启用" : "停用";
        string extra = nextEnabled
            ? "启用后该用户可重新连接其名下电脑。"
            : "停用后该用户所有在线设备（含 TURN/反向代理通道）将立即断开。";
        using var dialog = new AlertDialog.Builder(this);
        dialog.SetTitle($"{action}普通账号「{target.Account}」？");
        dialog.SetMessage(extra);
        dialog.SetNegativeButton("取消", (_, _) => { });
        dialog.SetPositiveButton(action, (_, _) => { _ = ToggleAccountEnabledAsync(profile, target.Account, nextEnabled); });
        dialog.Show();
    }

    private async Task ToggleAccountEnabledAsync(RelayAccountProfile profile, string targetAccount, bool enabled)
    {
        relayAdminStatusView.Text = $"正在{(enabled ? "启用" : "停用")}账号「{targetAccount}」…";
        try
        {
            var (cert, _) = GetRelayStore().EnsureCertificate(profile.DeviceName);
            using (cert)
            {
                using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
                await Task.Run(() => RelayDirectoryClient.AdminSetAccountEnabledAsync(
                    new Uri(profile.RelayUrl), profile.RelayPin, cert, targetAccount, enabled, cancel.Token));
            }
            await RefreshAdminDashboardAsync();
        }
        catch (Exception ex)
        {
            relayAdminStatusView.Text = "更新账号状态失败：" + ex.GetBaseException().Message;
        }
    }

    // ==================== 工具函数：ZXing 二维码渲染与剪贴板 ====================

    private static Bitmap? RenderQrBitmap(string content, int sizePx)
    {
        try
        {
            int px = Math.Clamp(sizePx, 180, 900);
            var writer = new QRCodeWriter();
            var hints = new Dictionary<EncodeHintType, object>
            {
                [EncodeHintType.CHARACTER_SET] = "UTF-8",
                [EncodeHintType.ERROR_CORRECTION] = ErrorCorrectionLevel.M,
                [EncodeHintType.MARGIN] = 2
            };
            BitMatrix matrix = writer.encode(content, BarcodeFormat.QR_CODE, px, px, hints);
            int w = matrix.Width;
            int h = matrix.Height;
            int[] pixels = new int[w * h];
            const int black = unchecked((int)0xFF0F172A);
            const int white = unchecked((int)0xFFFFFFFF);
            for (int y = 0; y < h; y++)
            {
                int rowOffset = y * w;
                for (int x = 0; x < w; x++)
                    pixels[rowOffset + x] = matrix[x, y] ? black : white;
            }
            var bmp = Bitmap.CreateBitmap(w, h, Bitmap.Config.Argb8888!);
            bmp.SetPixels(pixels, 0, w, 0, 0, w, h);
            return bmp;
        }
        catch
        {
            return null;
        }
    }

    private void CopyTextToClipboard(string label, string text, bool sensitive = false)
    {
        var clip = (global::Android.Content.ClipboardManager?)GetSystemService(ClipboardService);
        if (clip == null) return;
        var data = ClipData.NewPlainText(label, text);
        if (sensitive && data?.Description != null && OperatingSystem.IsAndroidVersionAtLeast(33))
        {
            var extras = new PersistableBundle();
            extras.PutBoolean("android.content.extra.IS_SENSITIVE", true);
            data.Description.Extras = extras;
        }
        clip.PrimaryClip = data;
    }
}
