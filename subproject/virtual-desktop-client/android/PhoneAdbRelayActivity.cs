using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

// 手机端轻量「公网 UDP 转发本机 ADB」配置与启停页（方案 B）：
// 复用「连接公网」已绑定的账号一键自动完成本机宿主入网，无需录屏权限与无障碍服务。
[Activity(Label = "公网 UDP 转发本机 ADB", ConfigurationChanges = SessionHandle.LayoutChanges, Exported = false)]
public sealed class PhoneAdbRelayActivity : Activity
{
    private const int PermissionId = 881;
    private const string NotificationPermission = "android.permission.POST_NOTIFICATIONS";
    private NativeUi ui = null!;
    private TextView status = null!, accountInfo = null!, hostIdView = null!, adbFpView = null!;
    private EditText adbPortInput = null!;
    private Button startBtn = null!, stopBtn = null!, copyIdBtn = null!;
    private bool busy, destroyed;
    private string? boundHostId, localAdbFp;
    private PhoneAdbRelayService.Request? pendingRequest;

    protected override void OnCreate(Bundle? savedInstanceState)
    {
        base.OnCreate(savedInstanceState);
        ActionBar?.Hide();
        ui = new NativeUi(this);
        var prefs = GetSharedPreferences("phone_adb_relay", FileCreationMode.Private)!;

        var scroll = new ScrollView(this);
        var body = ui.Column();
        scroll.AddView(body);
        SetContentView(scroll);
        body.SetPadding(ui.Dp(14), ui.Dp(14), ui.Dp(14), ui.Dp(28));
        body.SetBackgroundColor(Color.ParseColor(ClientUi.Background));

        body.AddView(ui.Text("公网 UDP 转发本机 ADB", 22, ClientUi.Brand));
        body.AddView(ui.Text("无需内网电脑中转、无需录屏弹窗或无障碍服务。仅通过公网加密 UDP 隧道暴露本机 127.0.0.1 ADB 端口，客户端直连即可在手机内屏与 DeX 之间自由切屏并控制。", 13, "#52637C"));

        status = ui.Text("", 15, ClientUi.Brand);
        status.SetTextIsSelectable(true);
        body.AddView(status);

        stopBtn = ui.Button("停止公网转发", () => PhoneAdbRelayService.End("已停止公网 UDP ADB 转发"));
        body.AddView(stopBtn);

        var card = ui.Card(body);
        card.AddView(ui.Text("1  公网身份与本机 ADB 端口", 16));
        accountInfo = ui.Text("正在检查公网账号绑定…", 13, "#52637C");
        card.AddView(accountInfo);

        card.AddView(ui.Text("手机公网设备 ID（在客户端「Android 手机 · scrcpy → 公网 UDP 转发」填入）", 12, "#52637C"));
        hostIdView = ui.Text("尚未生成，点击下方「启动公网转发」自动入网", 12, ClientUi.Ink);
        hostIdView.SetTextIsSelectable(true);
        card.AddView(hostIdView);
        copyIdBtn = ui.Button("复制手机公网设备 ID", CopyHostId);
        card.AddView(copyIdBtn);

        adbPortInput = ui.Field(card, "本机 ADB 端口（默认 5555）", prefs.GetString("adbPort", "5555") ?? "5555");
        adbPortInput.InputType = global::Android.Text.InputTypes.ClassNumber;

        adbFpView = ui.Text("", 12, "#52637C");
        card.AddView(adbFpView);

        startBtn = ui.Button("启动公网转发", StartClick, true);
        card.AddView(startBtn);
        card.AddView(ui.Text("安全说明：仅允许同账号控制端经 mTLS + Relay 短期签名凭证访问，且严格白名单只转发到本机 127.0.0.1 的上述 ADB 端口，拒绝一切其他地址和端口。", 12, "#52637C"));

        PhoneAdbRelayService.Changed += Refresh;
        Refresh();
        _ = LoadStateAsync();
    }

    protected override void OnResume()
    {
        base.OnResume();
        Refresh();
    }

    private async Task LoadStateAsync()
    {
        busy = true;
        Refresh();
        try
        {
            var ctrlStore = new RelayAccountStore(System.IO.Path.Combine(FilesDir!.AbsolutePath, "relay-identity"));
            var hostStore = PhoneAdbRelayService.HostStore(this);
            var (ctrl, host, fp) = await Task.Run(() =>
            {
                var c = ctrlStore.LoadProfile();
                var h = hostStore.LoadProfile();
                string? fingerprint = null;
                try { fingerprint = PhoneLocalGateway.AdbFingerprint(this); } catch { }
                return (c, h, fingerprint);
            });
            if (destroyed) return;
            localAdbFp = fp;
            boundHostId = host?.DeviceId;
            accountInfo.Text = ctrl == null
                ? "当前尚未绑定公网账号：请先返回主页「连接公网」完成扫码绑定。"
                : $"已绑定公网账号：{ctrl.Account}（Relay：{ctrl.RelayUrl}）";
            if (!string.IsNullOrEmpty(localAdbFp))
                adbFpView.Text = $"本机 ADB 调试指纹：{localAdbFp}";
        }
        catch (Exception ex)
        {
            if (!destroyed) accountInfo.Text = "读取公网状态失败：" + ex.Message;
        }
        finally
        {
            busy = false;
            if (!destroyed) Refresh();
        }
    }

    private void CopyHostId()
    {
        if (string.IsNullOrEmpty(boundHostId)) return;
        try
        {
            ClipboardImageProvider.CopyText(this, boundHostId);
            Toast.MakeText(this, "已复制手机公网设备 ID", ToastLength.Short)?.Show();
        }
        catch { }
    }

    private async void StartClick()
    {
        if (busy || PhoneAdbRelayService.Active) return;
        if (!int.TryParse(adbPortInput.Text?.Trim(), out int adbPort) || adbPort < 1 || adbPort > 65535)
        {
            status.Text = "本机 ADB 端口必须为 1–65535";
            adbPortInput.RequestFocus();
            return;
        }
        GetSharedPreferences("phone_adb_relay", FileCreationMode.Private)!.Edit()!
            .PutString("adbPort", adbPort.ToString())!.Apply();

        busy = true;
        Refresh();
        try
        {
            var ctrlStore = new RelayAccountStore(System.IO.Path.Combine(FilesDir!.AbsolutePath, "relay-identity"));
            var hostStore = PhoneAdbRelayService.HostStore(this);
            string grantPath = PhoneAdbRelayService.GrantPemPath(this);

            var ctrlProfile = ctrlStore.LoadProfile()
                ?? throw new InvalidOperationException("请先在主页「连接公网」完成本机账号绑定");
            var relayUrl = new Uri(ctrlProfile.RelayUrl);
            var hostProfile = hostStore.LoadProfile();
            string? grantPem = System.IO.File.Exists(grantPath) ? System.IO.File.ReadAllText(grantPath) : null;

            bool needEnroll = hostProfile == null ||
                !string.Equals(hostProfile.RelayUrl, ctrlProfile.RelayUrl, StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(hostProfile.Account, ctrlProfile.Account, StringComparison.OrdinalIgnoreCase) ||
                string.IsNullOrWhiteSpace(grantPem);

            if (needEnroll)
            {
                status.Text = "首次启用：正在使用本机已绑定账号自动完成手机宿主入网…";
                string hostName = (string.IsNullOrWhiteSpace(Build.Model) ? "Android" : Build.Model!) + " · 手机ADB";
                var (enrolledId, pem) = await Task.Run(async () =>
                {
                    using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
                    using var ctrlCert = ctrlStore.EnsureCertificate().Certificate;
                    var created = await RelayDirectoryClient.CreateJoinRequestAsync(relayUrl, ctrlProfile.RelayPin, "host", hostName, cts.Token);
                    await RelayDirectoryClient.ApproveJoinAsync(relayUrl, ctrlProfile.RelayPin, ctrlCert, created.RequestId, created.Code, cts.Token);
                    var polled = await RelayDirectoryClient.PollJoinStatusAsync(relayUrl, ctrlProfile.RelayPin, created.RequestId, created.PollSecret, cts.Token);
                    if (string.IsNullOrWhiteSpace(polled.BindUri) || string.IsNullOrWhiteSpace(polled.GrantPubPem))
                        throw new InvalidOperationException("Relay 未返回绑定令牌或授权公钥，请确认服务端已开启扫码审批入网");
                    var parsed = RelayBindUri.Parse(polled.BindUri);
                    var bound = await hostStore.BindWithUriAsync(parsed, hostName, cts.Token);
                    System.IO.Directory.CreateDirectory(System.IO.Path.GetDirectoryName(grantPath)!);
                    System.IO.File.WriteAllText(grantPath, polled.GrantPubPem);
                    return (bound.DeviceId, polled.GrantPubPem);
                });
                if (destroyed || IsFinishing) return;
                boundHostId = enrolledId;
                grantPem = pem;
                hostProfile = hostStore.LoadProfile();
            }
            else
            {
                boundHostId = hostProfile!.DeviceId;
            }

            pendingRequest = new PhoneAdbRelayService.Request(
                new Uri(hostProfile!.RelayUrl),
                hostProfile.RelayPin,
                hostProfile.StunUrl,
                grantPem!,
                hostProfile.DeviceId,
                adbPort);

            if (OperatingSystem.IsAndroidVersionAtLeast(33) && CheckSelfPermission(NotificationPermission) != Permission.Granted)
                RequestPermissions([NotificationPermission], PermissionId);
            else
                LaunchRelay();
        }
        catch (Exception ex)
        {
            pendingRequest = null;
            if (!destroyed) status.Text = "启动失败：" + ex.GetBaseException().Message;
        }
        finally
        {
            busy = false;
            if (!destroyed) Refresh();
        }
    }

    public override void OnRequestPermissionsResult(int requestCode, string[] permissions, Permission[] grantResults)
    {
        base.OnRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != PermissionId || pendingRequest == null) return;
        if (CheckSelfPermission(NotificationPermission) != Permission.Granted)
        {
            pendingRequest = null;
            status.Text = "需要通知权限以提供常驻停止入口";
            Refresh();
            return;
        }
        LaunchRelay();
    }

    private void LaunchRelay()
    {
        var req = pendingRequest;
        pendingRequest = null;
        if (req == null) return;
        try
        {
            PhoneAdbRelayService.Begin(this, req);
            Refresh();
        }
        catch (Exception ex)
        {
            status.Text = ex.Message;
            Refresh();
        }
    }

    private void Refresh()
    {
        var active = PhoneAdbRelayService.Current;
        bool running = active != null;
        bool editable = !running && !busy;
        if (active != null)
        {
            boundHostId = active.HostId;
            adbPortInput.Text = active.AdbPort.ToString();
        }
        hostIdView.Text = string.IsNullOrEmpty(boundHostId)
            ? "尚未生成，点击「启动公网转发」后自动生成并入网"
            : boundHostId;
        copyIdBtn.Enabled = !string.IsNullOrEmpty(boundHostId);
        adbPortInput.Enabled = startBtn.Enabled = editable;
        stopBtn.Visibility = running ? ViewStates.Visible : ViewStates.Gone;
        status.Text = running
            ? $"转发目标：127.0.0.1:{active!.AdbPort}\n{PhoneAdbRelayService.Status}"
            : string.IsNullOrEmpty(PhoneAdbRelayService.Status) ? "未启动" : PhoneAdbRelayService.Status;
    }

    protected override void OnDestroy()
    {
        destroyed = true;
        pendingRequest = null;
        PhoneAdbRelayService.Changed -= Refresh;
        base.OnDestroy();
    }
}
