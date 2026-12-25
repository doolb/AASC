using System.Globalization;
using System.Net;
using System.Security.Cryptography.X509Certificates;
using Android.App;
using Android.Content.PM;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>轻量公网仅端口转发页面（无画面、无音频、不占用宿主桌面音视频租约），支持 TCP/UDP 转发至宿主机本机及宿主机局域网私网 IP。</summary>
[Activity(Label = "公网端口转发", ConfigurationChanges = ConfigChanges.Orientation | ConfigChanges.ScreenSize | ConfigChanges.KeyboardHidden, Theme = "@android:style/Theme.DeviceDefault.Light.NoActionBar")]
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
    private OriginalTunnelClient? tunnel;
    private X509Certificate2? cert;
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
        header.AddView(ui.Text($"公网端口转发（无画面）· {hostName}", 20));
        statusView = ui.Text("准备建立轻量端口转发隧道…", 13, "#66758C");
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
        _ = ConnectAsync();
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

    private async Task ConnectAsync()
    {
        if (tunnel != null || connectCts != null || destroyed) return;
        connectBtn.Enabled = false;
        disconnectBtn.Enabled = true;
        statusView.Text = $"正在连接「{hostName}」轻量端口转发隧道…";
        var cts = new CancellationTokenSource();
        connectCts = cts;
        X509Certificate2? loadedCert = null;
        try
        {
            var relayStore = new RelayAccountStore(System.IO.Path.Combine(FilesDir!.AbsolutePath, "relay-identity"));
            (loadedCert, _) = relayStore.EnsureCertificate();
            var settings = TunnelSettings.Parse(IPAddress.Loopback, true,
                gatewayName, gatewayPort.ToString(CultureInfo.InvariantCulture),
                gatewayFingerprint, relayUrl, relayPin, relayHostId, stunUrl);
            var options = new OriginalTunnelOptions(settings.Gateway, settings.GatewayPin, loadedCert,
                settings.Directory, settings.DirectoryPin, settings.HostId, settings.Stun, true)
            {
                AllowTurn = allowTurn,
                EnableForward = true,
                ForwardOnly = true,
                Progress = msg => RunOnUiThread(() => { if (!destroyed && ReferenceEquals(connectCts, cts)) statusView.Text = msg; }),
                Diagnostic = msg => global::Android.Util.Log.Info("VDClient", "[ForwardOnly] " + msg)
            };
            var created = await Task.Run(() => OriginalTunnelClient.ConnectAsync(options, err =>
            {
                RunOnUiThread(() => { if (!destroyed) _ = DisconnectAsync("转发连接断开：" + err.GetBaseException().Message); });
            }, cts.Token));
            if (destroyed || cts.IsCancellationRequested)
            {
                await created.DisposeAsync();
                loadedCert.Dispose();
                return;
            }
            tunnel = created;
            cert = loadedCert;
            loadedCert = null;
            if (created.PortForward != null)
            {
                created.PortForward.Changed = () => RunOnUiThread(() => { if (!destroyed) RenderRules(); });
                created.PortForward.ApplyRules(rules);
            }
            statusView.Text = $"已连接「{hostName}」轻量端口转发隧道";
            routeView.Text = $"路径：{created.PathLabel}";
            RenderRules();
        }
        catch (System.OperationCanceledException) when (cts.IsCancellationRequested) { loadedCert?.Dispose(); }
        catch (Exception ex)
        {
            loadedCert?.Dispose();
            statusView.Text = "连接失败：" + ex.GetBaseException().Message;
            routeView.Text = "路径：未连接";
            connectBtn.Enabled = true;
            disconnectBtn.Enabled = false;
        }
        finally
        {
            if (ReferenceEquals(connectCts, cts)) connectCts = null;
            cts.Dispose();
        }
    }

    private async Task DisconnectAsync(string reason)
    {
        connectCts?.Cancel();
        var current = tunnel;
        tunnel = null;
        var ownedCert = cert;
        cert = null;
        if (current != null)
        {
            if (current.PortForward != null) current.PortForward.Changed = null;
            try { await current.DisposeAsync(); } catch (Exception) { }
        }
        ownedCert?.Dispose();
        if (!destroyed)
        {
            statusView.Text = reason;
            routeView.Text = "路径：未连接";
            connectBtn.Enabled = true;
            disconnectBtn.Enabled = false;
            RenderRules();
        }
    }

    protected override void OnDestroy()
    {
        destroyed = true;
        handler?.RemoveCallbacksAndMessages(null);
        connectCts?.Cancel();
        var current = tunnel;
        tunnel = null;
        var ownedCert = cert;
        cert = null;
        if (current != null) _ = Task.Run(async () => { try { await current.DisposeAsync(); } catch (Exception) { } finally { ownedCert?.Dispose(); } });
        else ownedCert?.Dispose();
        base.OnDestroy();
    }
}
