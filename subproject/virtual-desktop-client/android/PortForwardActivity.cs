using System.Globalization;
using System.Net;
using Android.Content;
using Android.App;
using Android.Content.PM;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>局域网与公网仅端口转发页面（无画面、无音频、不占用宿主桌面音视频租约），支持 TCP/UDP 转发至宿主机本机及宿主机局域网私网 IP。</summary>
[Activity(Label = "端口转发", Exported = false, ConfigurationChanges = ConfigChanges.Orientation | ConfigChanges.ScreenSize | ConfigChanges.KeyboardHidden, Theme = "@android:style/Theme.DeviceDefault.Light.NoActionBar")]
public sealed class PortForwardActivity : Activity
{
    private NativeUi ui = null!;
    private PortForwardStore store = null!;
    private List<PortForwardRule> rules = [];
    private TextView statusView = null!, routeView = null!;
    private Button connectBtn = null!, disconnectBtn = null!, addRuleBtn = null!;
    private EditText nameInput = null!, localPortInput = null!, remoteHostInput = null!, remotePortInput = null!;
    private Switch udpSwitch = null!, bindAllSwitch = null!;
    private LinearLayout rulesBox = null!;
    private ForwardOnlyConnection? connection;
    private OriginalTunnelClient? tunnel => connection?.Tunnel;
    private bool lanMode;
    private EditText lanAddress = null!, lanPort = null!, lanPin = null!, lanHost = null!;
    private Switch lanUseDirectory = null!;
    private CancellationTokenSource? connectCts;
    private Handler? handler;
    private bool destroyed;

    private string hostName = "", relayUrl = "", relayPin = "ca", relayHostId = "", stunUrl = "", gatewayName = "", gatewayFingerprint = "";
    private int gatewayPort = 38961;
    private bool allowTurn;

    protected override void OnCreate(Bundle? savedInstanceState)
    {
        base.OnCreate(savedInstanceState);
        ui = new NativeUi(this);
        store = new PortForwardStore(System.IO.Path.Combine(FilesDir!.AbsolutePath, "port-forwards.json"));
        rules = store.Load();
        handler = new Handler(Looper.MainLooper!);

        lanMode = Intent?.GetBooleanExtra("lanForward", false) == true;
        hostName = Intent?.GetStringExtra("hostName") ?? "公网电脑";
        relayUrl = Intent?.GetStringExtra("relayUrl") ?? "";
        relayPin = Intent?.GetStringExtra("relayPin") ?? "ca";
        relayHostId = Intent?.GetStringExtra("relayHostId") ?? "";
        stunUrl = Intent?.GetStringExtra("stun") ?? "";
        allowTurn = Intent?.GetBooleanExtra("allowTurn", false) == true;
        gatewayName = Intent?.GetStringExtra("gatewayName") ?? "";
        gatewayPort = Intent?.GetIntExtra("gatewayPort", 38961) ?? 38961;
        gatewayFingerprint = Intent?.GetStringExtra("gatewayFingerprint") ?? "";

        var scroll = new ScrollView(this);
        scroll.SetBackgroundColor(Color.ParseColor(ClientUi.Background));
        var root = ui.Column();
        root.SetPadding(ui.Dp(16), ui.Dp(16), ui.Dp(16), ui.Dp(24));
        scroll.AddView(root);

        var header = ui.Card(root);
        header.AddView(ui.Text(lanMode ? "局域网端口转发" : $"公网端口转发（无画面）· {hostName}", 20));
        if (lanMode) BuildLanForm(header);
        statusView = ui.Text(lanMode ? "连接后，下方已启用的规则会在本机开始监听。" : "准备建立轻量端口转发隧道…", 13, "#66758C");
        header.AddView(statusView);
        routeView = ui.Text("路径：未连接", 12, ClientUi.Brand);
        header.AddView(routeView);
        var btnRow = ui.Row();
        connectBtn = ui.Button("连接转发隧道", () => _ = ConnectAsync(), true);
        disconnectBtn = ui.Button("断开", () => _ = DisconnectAsync("已手动断开"));
        disconnectBtn.Enabled = false;
        btnRow.AddView(connectBtn, new LinearLayout.LayoutParams(0, -2, 1));
        btnRow.AddView(disconnectBtn, new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(8) });
        btnRow.AddView(ui.Button("返回", () => Finish()), new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(8) });
        header.AddView(btnRow);

        var addCard = ui.Card(root);
        addCard.AddView(ui.Text("添加端口转发规则", 17));
        addCard.AddView(ui.Text("支持转发宿主机本机（127.0.0.1 / ::1）及宿主机局域网私网 IP（10/8、172.16/12、192.168/16、fc00::/7、fe80::/10）。", 12, "#66758C"));
        nameInput = ui.Field(addCard, "备注名称（可选，如 局域网 SSH / 游戏 UDP）");
        udpSwitch = new Switch(this) { Text = "使用 UDP 转发（关闭为 TCP）", Checked = false };
        udpSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        addCard.AddView(udpSwitch);
        localPortInput = ui.Field(addCard, "手机本地监听端口（1024–65535）", "18080");
        bindAllSwitch = new Switch(this) { Text = "允许本机局域网访问（0.0.0.0，默认仅本机 127.0.0.1）", Checked = false };
        bindAllSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        addCard.AddView(bindAllSwitch);
        remoteHostInput = ui.Field(addCard, "远端目标 IP（宿主机 127.0.0.1 或局域网私网 IP）", "127.0.0.1");
        remotePortInput = ui.Field(addCard, "远端目标端口（1–65535）", "80");
        addRuleBtn = ui.Button("添加规则", AddRule, true);
        addCard.AddView(addRuleBtn);

        var listCard = ui.Card(root);
        listCard.AddView(ui.Text("已保存的转发规则", 17));
        rulesBox = ui.Column();
        listCard.AddView(rulesBox);

        SetContentView(scroll);
        RenderRules();
        ScheduleMetricsTick();
        if (!lanMode) _ = ConnectAsync();
    }

    private void ScheduleMetricsTick()
    {
        handler?.PostDelayed(() =>
        {
            if (destroyed) return;
            UpdateHeaderAndRules();
            ScheduleMetricsTick();
        }, 1000);
    }

    private void UpdateHeaderAndRules()
    {
        if (tunnel != null)
        {
            string rtt = tunnel.TunnelRttMs is { } ms ? $" · RTT {ms} ms" : "";
            routeView.Text = $"路径：{tunnel.PathLabel}{rtt}";
        }
        RenderRules();
    }

    private void AddRule()
    {
        try
        {
            string proto = udpSwitch.Checked ? "udp" : "tcp";
            if (!int.TryParse(localPortInput.Text?.Trim(), out int localPort))
                throw new ArgumentException("请填写有效的本地端口（1024–65535）");
            if (!int.TryParse(remotePortInput.Text?.Trim(), out int remotePort))
                throw new ArgumentException("请填写有效的远端端口（1–65535）");
            if (rules.Any(r => r.Protocol == proto && r.LocalPort == localPort))
                throw new ArgumentException($"已存在相同协议与本地端口的规则（{proto.ToUpperInvariant()} {localPort}）");
            var rule = PortForwardRule.Normalize(new PortForwardRule(
                "", nameInput.Text ?? "", proto, localPort, bindAllSwitch.Checked,
                remoteHostInput.Text ?? "", remotePort, Enabled: true));
            rules.Add(rule);
            nameInput.Text = "";
            SaveAndApplyRules();
            statusView.Text = "已添加规则：" + rule.Summary;
        }
        catch (Exception ex)
        {
            statusView.Text = "添加失败：" + ex.Message;
        }
    }

    private void SaveAndApplyRules()
    {
        try { store.Save(rules); }
        catch (Exception ex) { statusView.Text = "保存规则失败：" + ex.Message; }
        tunnel?.PortForward?.ApplyRules(rules);
        RenderRules();
    }

    private void RenderRules()
    {
        rulesBox.RemoveAllViews();
        if (rules.Count == 0)
        {
            rulesBox.AddView(ui.Text("暂无规则，请在上方添加 TCP 或 UDP 端口转发规则。", 13, "#66758C"));
            return;
        }
        var mgr = tunnel?.PortForward;
        foreach (var item in rules)
        {
            var r = item;
            var box = ui.Column();
            box.SetPadding(0, ui.Dp(6), 0, ui.Dp(6));
            box.AddView(ui.Text(r.Summary, 14, ClientUi.Ink));
            var st = mgr?.GetStatus(r.Id);
            string detail = !r.Enabled ? "已停用"
                : mgr == null ? "已启用（等待隧道连接）"
                : !string.IsNullOrEmpty(st?.Error) ? "异常：" + st.Error
                : st?.Running == true ? $"监听中 · {st.ActiveFlows} 路 · ↑{FormatBytes(st.TxBytes)} / ↓{FormatBytes(st.RxBytes)}"
                : "正在启动监听…";
            box.AddView(ui.Text(detail, 12, !string.IsNullOrEmpty(st?.Error) ? "#C62828" : "#66758C"));
            var row = ui.Row();
            row.AddView(ui.Button(r.Enabled ? "停用" : "启用", () =>
            {
                int idx = rules.FindIndex(x => x.Id == r.Id);
                if (idx >= 0) { rules[idx] = r with { Enabled = !r.Enabled }; SaveAndApplyRules(); }
            }), new LinearLayout.LayoutParams(0, -2, 1));
            row.AddView(ui.Button("删除", () =>
            {
                rules.RemoveAll(x => x.Id == r.Id);
                SaveAndApplyRules();
            }), new LinearLayout.LayoutParams(0, -2, 1) { LeftMargin = ui.Dp(8) });
            box.AddView(row);
            rulesBox.AddView(box);
        }
    }

    private static string FormatBytes(long bytes)
    {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return (bytes / 1024d).ToString("F1", CultureInfo.InvariantCulture) + " KiB";
        return (bytes / (1024d * 1024d)).ToString("F2", CultureInfo.InvariantCulture) + " MiB";
    }

    private RelayAccountStore Store(string name) => new(System.IO.Path.Combine(FilesDir!.AbsolutePath, name));

    private void BuildLanForm(LinearLayout header)
    {
        lanAddress = ui.Field(header, "宿主私网 IP", Intent?.GetStringExtra("lanAddress") ?? "");
        lanPort = ui.Field(header, "网关端口", "38961");
        lanPort.InputType = global::Android.Text.InputTypes.ClassNumber;
        lanPin = ui.Field(header, "宿主网关 SHA-256 指纹（vd-server status）");
        lanUseDirectory = new Switch(this) { Text = "使用已绑定的 Relay 账号授权" };
        lanUseDirectory.SetTextColor(Color.ParseColor(ClientUi.Ink));
        header.AddView(lanUseDirectory);

        LinearLayout offline = ui.Column(), directory = ui.Column();
        header.AddView(offline);
        header.AddView(directory);
        directory.Visibility = ViewStates.Gone;
        lanHost = ui.Field(directory, "宿主 ID（同一目录的 64 位指纹）");
        offline.AddView(ui.Text("离线模式下，请先把此控制端指纹加入宿主的 lan-trust 名单。", 12, "#66758C"));
        try
        {
            string pin = ForwardOnlyRequest.OfflineFingerprint(Store("lan-forward-identity"));
            TextView label = ui.Text(pin, 13);
            label.SetTextIsSelectable(true);
            offline.AddView(label);
            offline.AddView(ui.Button("复制控制端指纹", () =>
            {
                try
                {
                    var clipboard = (ClipboardManager?)GetSystemService(ClipboardService);
                    if (clipboard == null) throw new InvalidOperationException();
                    clipboard.PrimaryClip = ClipData.NewPlainText("VD LAN", pin);
                    statusView.Text = "已复制控制端指纹";
                }
                catch (Exception) { statusView.Text = "剪贴板不可用，请手动复制指纹"; }
            }));
        }
        catch (Exception error) { offline.AddView(ui.Text(error.Message, 12, "#C62828")); }
        lanUseDirectory.CheckedChange += (_, _) =>
        {
            offline.Visibility = lanUseDirectory.Checked ? ViewStates.Gone : ViewStates.Visible;
            directory.Visibility = lanUseDirectory.Checked ? ViewStates.Visible : ViewStates.Gone;
        };
    }

    private ForwardOnlyRequest Snapshot()
    {
        RelayAccountStore relay = Store("relay-identity");
        if (lanMode)
        {
            ForwardOnlyRequest request = ForwardOnlyRequest.Lan(lanAddress.Text, lanPort.Text, lanPin.Text,
                Store("lan-forward-identity"), relay, lanUseDirectory.Checked, lanHost.Text);
            hostName = request.Settings.Gateway.Authority;
            return request;
        }
        TunnelSettings settings = TunnelSettings.Parse(IPAddress.Loopback, true, gatewayName,
            gatewayPort.ToString(CultureInfo.InvariantCulture), gatewayFingerprint, relayUrl, relayPin, relayHostId, stunUrl);
        return new(settings, relay, Intent?.GetStringExtra("controllerId") ?? "", allowTurn);
    }

    private void SetConnecting(bool active)
    {
        connectBtn.Enabled = !active;
        disconnectBtn.Enabled = active;
        if (!lanMode) return;
        lanAddress.Enabled = lanPort.Enabled = lanPin.Enabled = lanUseDirectory.Enabled = lanHost.Enabled = !active;
    }

    private async Task ConnectAsync()
    {
        if (connectCts != null || destroyed) return;
        CancellationTokenSource attempt = new();
        connectCts = attempt;
        CancellationToken token = attempt.Token;
        SetConnecting(true);
        try
        {
            ForwardOnlyRequest request = Snapshot();
            statusView.Text = $"正在连接「{hostName}」…";
            ForwardOnlyConnection created = await Task.Run(() => ForwardOnlyConnection.ConnectAsync(request,
                message => RunOnUiThread(() =>
                {
                    if (!destroyed && connectCts == attempt && connection == null) statusView.Text = message;
                }),
                error => RunOnUiThread(() =>
                {
                    if (!destroyed && connectCts == attempt) _ = DisconnectAsync("转发连接断开，" + error.GetBaseException().Message);
                }), token), token);
            if (destroyed || connectCts != attempt)
            {
                await created.DisposeAsync();
                return;
            }
            connection = created;
            if (created.Tunnel.PortForward is { } manager)
            {
                manager.Changed = () => RunOnUiThread(() => { if (!destroyed && connectCts == attempt) RenderRules(); });
                manager.ApplyRules(rules);
            }
            statusView.Text = $"已连接「{hostName}」";
            UpdateHeaderAndRules();
        }
        catch (Exception error)
        {
            if (!destroyed && connectCts == attempt)
                await DisconnectAsync("连接失败，" + error.GetBaseException().Message);
        }
    }

    private async Task DisconnectAsync(string reason)
    {
        // 先解除此次尝试的所有权，页面退出或重连时迟到的回调只能丢弃自己的结果。
        CancellationTokenSource? previous = connectCts;
        connectCts = null;
        ForwardOnlyConnection? current = connection;
        connection = null;
        if (current?.Tunnel.PortForward is { } manager) manager.Changed = null;
        previous?.Cancel();
        previous?.Dispose();
        if (current != null)
        {
            try { await current.DisposeAsync(); } catch (Exception) { }
        }
        if (destroyed || connectCts != null) return;
        statusView.Text = reason;
        routeView.Text = "路径：未连接";
        SetConnecting(false);
        RenderRules();
    }

    protected override void OnDestroy()
    {
        destroyed = true;
        handler?.RemoveCallbacksAndMessages(null);
        _ = DisconnectAsync("");
        base.OnDestroy();
    }
}
