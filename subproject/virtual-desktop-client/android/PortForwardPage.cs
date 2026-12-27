using System.Globalization;
using System.Net;
using Android.Content;
using Android.App;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>转发页与主界面同寿命。切页保留连接，销毁宿主时统一停止监听和统计。</summary>
internal sealed class PortForwardPage
{
    private readonly UnifiedActivity owner;
    private readonly NativeUi ui;
    private readonly Action<string> ended;
    private readonly Action changed;
    private readonly PortForwardStore store;
    private readonly Handler handler = new(Looper.MainLooper!);
    private readonly Dictionary<string, TextView> ruleDetails = new();
    private readonly List<PortForwardRule> rules;
    private readonly TextView statusView, routeView, titleView, ruleNotice;
    private readonly Button connectBtn, disconnectBtn, choosePublic, desktopBtn;
    private readonly EditText nameInput, localPortInput, remoteHostInput, remotePortInput;
    private readonly Switch udpSwitch, bindAllSwitch;
    private readonly LinearLayout rulesBox, lanForm, offline;
    private EditText lanAddress = null!, lanPort = null!, lanPin = null!, lanHost = null!;
    private Switch lanUseDirectory = null!;
    private ForwardOnlyConnection? connection;
    private OriginalTunnelClient? desktopTunnel;
    private OriginalTunnelClient? tunnel => connection?.Tunnel ?? desktopTunnel;
    private CancellationTokenSource? connectCts;
    private bool destroyed, stopping, identityLoaded;
    private string hostName = "";
    internal bool Active => connectCts != null || stopping || desktopTunnel != null;
    internal bool Connected => tunnel != null;
    internal LinearLayout View { get; }

    internal PortForwardPage(UnifiedActivity owner, NativeUi ui, Action showPublic, Action<string> ended, Action changed)
    {
        this.owner = owner;
        this.ui = ui;
        this.ended = ended;
        this.changed = changed;
        store = new PortForwardStore(System.IO.Path.Combine(owner.FilesDir!.AbsolutePath, "port-forwards.json"));
        rules = store.Load();
        View = ui.Column();

        LinearLayout header = ui.Card(View);
        titleView = ui.Text("局域网直连", 20);
        header.AddView(titleView);
        statusView = ui.Text("连接后，已启用的规则将在本机开始监听。", 13, "#66758C");
        header.AddView(statusView);
        routeView = ui.Text("", 12, ClientUi.Brand);
        routeView.Visibility = ViewStates.Gone;
        header.AddView(routeView);
        choosePublic = ui.Button("选择公网设备", showPublic);
        header.AddView(choosePublic);
        lanForm = ui.Column();
        offline = ui.Column();
        BuildLanForm(lanForm);
        header.AddView(lanForm);
        connectBtn = ui.Button("仅转发", () => _ = ConnectAsync(), true);
        desktopBtn = ui.Button("独立桌面", () =>
        {
            if (Active || destroyed) return;
            try { _ = owner.ConnectDesktopAsync(LanRequest(), hostName); }
            catch (Exception error) { statusView.Text = error.Message; }
        });
        disconnectBtn = ui.Button("断开转发", () => _ = DisconnectAsync("已断开转发"));
        disconnectBtn.Visibility = ViewStates.Gone;
        ui.Actions(header, connectBtn, desktopBtn);
        header.AddView(disconnectBtn);

        LinearLayout listCard = ui.Card(View);
        listCard.AddView(ui.Text("转发规则", 18));
        rulesBox = ui.Column();
        listCard.AddView(rulesBox);
        LinearLayout addCard = ui.Section(listCard, "添加规则", rules.Count == 0);
        nameInput = ui.Field(addCard, "备注名称（可选）");
        udpSwitch = new Switch(owner) { Text = "使用 UDP（默认 TCP）" };
        udpSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        addCard.AddView(udpSwitch);
        localPortInput = ui.Field(addCard, "手机监听端口（1024–65535）", "18080");
        bindAllSwitch = new Switch(owner) { Text = "允许局域网访问（默认仅本机）" };
        bindAllSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        addCard.AddView(bindAllSwitch);
        remoteHostInput = ui.Field(addCard, "目标 IP（宿主回环或局域网私网）", "127.0.0.1");
        remotePortInput = ui.Field(addCard, "目标端口（1–65535）", "80");
        localPortInput.InputType = remotePortInput.InputType = global::Android.Text.InputTypes.ClassNumber;
        addCard.AddView(ui.Button("保存并启用", AddRule, true));
        ruleNotice = ui.Text("", 13, "#52637C");
        listCard.AddView(ruleNotice);
        RenderRules();
    }

    internal void ShowLan(string address)
    {
        if (Active) return;
        if (string.IsNullOrEmpty(lanAddress.Text)) lanAddress.Text = address;
        if (identityLoaded) return;
        identityLoaded = true;
        LoadIdentity();
    }

    internal void StartPublic(RelayAccountProfile profile, RelayDevice host, bool allowTurn)
    {
        if (Active || host.Gateway is not { } gateway) return;
        hostName = host.Name;
        titleView.Text = "公网 · " + hostName;
        _ = ConnectAsync(() => PublicRequest(profile, host, allowTurn));
    }

    internal ForwardOnlyRequest PublicRequest(RelayAccountProfile profile, RelayDevice host, bool allowTurn)
    {
        var gateway = host.Gateway ?? throw new InvalidOperationException("未上报网关");
        TunnelSettings settings = TunnelSettings.Parse(IPAddress.Loopback, true, gateway.Name,
            gateway.Port.ToString(CultureInfo.InvariantCulture), gateway.Fingerprint, profile.RelayUrl,
            profile.RelayPin, host.Id, profile.StunUrl);
        return new ForwardOnlyRequest(settings, Store("relay-identity"), profile.DeviceId, allowTurn);
    }

    // 会话拥有隧道，转发页只借用已授权的管理器。不能接管正在运行的独立监听。
    internal void BindDesktop(OriginalTunnelClient? current, string name)
    {
        if (destroyed || connectCts != null || stopping) return;
        if (current?.PortForward is { } forwarding)
        {
            desktopTunnel = current;
            SetConnecting(true);
            disconnectBtn.Visibility = ViewStates.Gone;
            titleView.Text = "独立桌面 · " + name;
            statusView.Text = "转发随远控会话结束";
            forwarding.ApplyRules(rules);
            void Tick()
            {
                if (destroyed || desktopTunnel != current) return;
                if (View.IsShown) UpdateHeaderAndRules();
                handler.PostDelayed(Tick, 1000);
            }
            Tick();
        }
        else if (desktopTunnel != null)
        {
            desktopTunnel = null;
            titleView.Text = "局域网直连";
            statusView.Text = "已结束随桌面运行的转发";
            routeView.Visibility = ViewStates.Gone;
            SetConnecting(false);
        }
        UpdateHeaderAndRules();
        changed();
    }

    // 统计只改变现有文本，不在有流量时反复移除用户正要点按的按钮。
    private void ScheduleMetricsTick(CancellationTokenSource attempt)
    {
        handler.PostDelayed(() =>
        {
            if (destroyed || connectCts != attempt) return;
            if (View.IsShown) UpdateHeaderAndRules();
            ScheduleMetricsTick(attempt);
        }, 1000);
    }

    private void UpdateHeaderAndRules()
    {
        if (tunnel != null)
        {
            string rtt = tunnel.TunnelRttMs is { } ms ? $" · RTT {ms} ms" : "";
            routeView.Text = $"路径 · {tunnel.PathLabel}{rtt}";
            routeView.Visibility = ViewStates.Visible;
        }
        UpdateRuleStatus();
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
            if (rules.Count >= 32) throw new ArgumentException("每台控制端最多保存 32 条规则");
            SaveRules([.. rules, rule], "已添加规则 · " + rule.Summary);
            if (rules.Contains(rule)) nameInput.Text = "";
        }
        catch (Exception ex)
        {
            ruleNotice.Text = "添加失败，" + ex.Message;
        }
    }

    private void SaveRules(List<PortForwardRule> updated, string message)
    {
        try
        {
            store.Save(updated);
            rules.Clear();
            rules.AddRange(updated);
            RenderRules();
            tunnel?.PortForward?.ApplyRules(rules);
            UpdateRuleStatus();
            ruleNotice.Text = message;
        }
        catch (Exception error) { ruleNotice.Text = "规则保存或应用失败，" + error.Message; }
    }

    private void ConfirmDelete(PortForwardRule rule)
    {
        using AlertDialog.Builder dialog = new(owner);
        dialog.SetTitle("删除转发规则？");
        dialog.SetMessage(rule.Summary);
        dialog.SetNegativeButton("取消", (_, _) => { });
        dialog.SetPositiveButton("删除", (_, _) => SaveRules(rules.Where(r => r.Id != rule.Id).ToList(), "规则已删除"));
        dialog.Show();
    }

    private void RenderRules()
    {
        rulesBox.RemoveAllViews();
        ruleDetails.Clear();
        if (rules.Count == 0)
            rulesBox.AddView(ui.Text("尚无规则，可在下方添加 TCP 或 UDP 端口转发。", 13, "#66758C"));
        foreach (PortForwardRule rule in rules)
        {
            LinearLayout box = ui.Column();
            box.SetPadding(0, ui.Dp(6), 0, ui.Dp(6));
            box.AddView(ui.Text(rule.Summary));
            TextView detail = ruleDetails[rule.Id] = ui.Text("", 12, "#66758C");
            box.AddView(detail);
            ui.Actions(box,
                ui.Button(rule.Enabled ? "停用" : "启用", () =>
                    SaveRules(rules.Select(r => r.Id == rule.Id ? r with { Enabled = !r.Enabled } : r).ToList(), "规则已更新")),
                ui.Button("删除", () => ConfirmDelete(rule)));
            rulesBox.AddView(box);
        }
        UpdateRuleStatus();
    }

    private void UpdateRuleStatus()
    {
        PortForwardManager? manager = tunnel?.PortForward;
        foreach (PortForwardRule rule in rules)
        {
            if (!ruleDetails.TryGetValue(rule.Id, out TextView? label)) continue;
            PortForwardRuleStatus? state = manager?.GetStatus(rule.Id);
            string detail = !rule.Enabled ? "已停用"
                : manager == null ? "已启用，等待连接"
                : !string.IsNullOrEmpty(state?.Error) ? "异常：" + state.Error
                : state?.Running == true ? $"监听中 · {state.ActiveFlows} 路 · ↑{FormatBytes(state.TxBytes)} / ↓{FormatBytes(state.RxBytes)}"
                : "正在启动监听…";
            if (label.Text == detail) continue;
            label.Text = detail;
            label.SetTextColor(Color.ParseColor(rule.Enabled && !string.IsNullOrEmpty(state?.Error) ? "#C62828" : "#66758C"));
        }
    }

    private static string FormatBytes(long bytes)
    {
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return (bytes / 1024d).ToString("F1", CultureInfo.InvariantCulture) + " KiB";
        return (bytes / (1024d * 1024d)).ToString("F2", CultureInfo.InvariantCulture) + " MiB";
    }

    private RelayAccountStore Store(string name) => new(System.IO.Path.Combine(owner.FilesDir!.AbsolutePath, name));

    private void BuildLanForm(LinearLayout header)
    {
        lanAddress = ui.Field(header, "宿主私网 IP");
        lanPort = ui.Field(header, "网关端口", "38961");
        lanPort.InputType = global::Android.Text.InputTypes.ClassNumber;
        lanPin = ui.Field(header, "宿主网关 SHA-256 指纹（vd-server status）");
        lanUseDirectory = new Switch(owner) { Text = "使用已绑定的 Relay 账号授权" };
        lanUseDirectory.SetTextColor(Color.ParseColor(ClientUi.Ink));
        header.AddView(lanUseDirectory);

        LinearLayout directory = ui.Column();
        header.AddView(offline);
        header.AddView(directory);
        directory.Visibility = ViewStates.Gone;
        lanHost = ui.Field(directory, "宿主 ID（同一目录的 64 位指纹）");
        offline.AddView(ui.Text("将控制端指纹加入宿主名单。转发用 lan-trust，独立桌面用 desktop-trust。", 12, "#66758C"));
        lanUseDirectory.CheckedChange += (_, _) =>
        {
            offline.Visibility = lanUseDirectory.Checked ? ViewStates.Gone : ViewStates.Visible;
            directory.Visibility = lanUseDirectory.Checked ? ViewStates.Visible : ViewStates.Gone;
        };
    }

    private void LoadIdentity()
    {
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
                    var clipboard = (ClipboardManager?)owner.GetSystemService(Context.ClipboardService);
                    if (clipboard == null) throw new InvalidOperationException();
                    clipboard.PrimaryClip = ClipData.NewPlainText("VD LAN", pin);
                    statusView.Text = "已复制控制端指纹";
                }
                catch (Exception) { statusView.Text = "剪贴板不可用，请手动复制指纹"; }
            }));
        }
        catch (Exception error) { offline.AddView(ui.Text(error.Message, 12, "#C62828")); }
    }

    private ForwardOnlyRequest LanRequest()
    {
        ForwardOnlyRequest request = ForwardOnlyRequest.Lan(lanAddress.Text, lanPort.Text, lanPin.Text,
            Store("lan-forward-identity"), Store("relay-identity"), lanUseDirectory.Checked, lanHost.Text);
        hostName = request.Settings.Gateway.Authority;
        return request;
    }

    private void SetConnecting(bool active)
    {
        lanForm.Visibility = connectBtn.Visibility = desktopBtn.Visibility = choosePublic.Visibility = active ? ViewStates.Gone : ViewStates.Visible;
        disconnectBtn.Visibility = active ? ViewStates.Visible : ViewStates.Gone;
        disconnectBtn.Enabled = active;
    }

    private async Task ConnectAsync(Func<ForwardOnlyRequest>? makeRequest = null)
    {
        if (Active || destroyed) return;
        CancellationTokenSource attempt = new();
        connectCts = attempt;
        CancellationToken token = attempt.Token;
        SetConnecting(true);
        try
        {
            ForwardOnlyRequest request = makeRequest?.Invoke() ?? LanRequest();
            if (makeRequest == null) titleView.Text = "局域网 · " + hostName;
            statusView.Text = $"正在连接「{hostName}」…";
            ForwardOnlyConnection created = await Task.Run(() => ForwardOnlyConnection.ConnectAsync(request,
                message => owner.RunOnUiThread(() =>
                {
                    if (!destroyed && connectCts == attempt && connection == null) statusView.Text = message;
                }),
                error => owner.RunOnUiThread(() =>
                {
                    if (!destroyed && connectCts == attempt) _ = DisconnectAsync("转发连接断开，" + error.GetBaseException().Message);
                }), token), token);
            if (destroyed || connectCts != attempt)
            {
                await created.DisposeAsync();
                return;
            }
            connection = created;
            changed();
            if (created.Tunnel.PortForward is { } manager)
            {
                manager.ApplyRules(rules);
            }
            statusView.Text = $"已连接「{hostName}」";
            UpdateHeaderAndRules();
            ScheduleMetricsTick(attempt);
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
        if (previous == null) return;
        stopping = true;
        disconnectBtn.Enabled = false;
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
        stopping = false;
        if (destroyed) return;
        statusView.Text = reason;
        routeView.Visibility = ViewStates.Gone;
        titleView.Text = "局域网直连";
        SetConnecting(false);
        UpdateRuleStatus();
        ended(reason);
    }

    internal void Close()
    {
        destroyed = true;
        handler.RemoveCallbacksAndMessages(null);
        _ = DisconnectAsync("");
    }
}
