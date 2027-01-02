using System.IO;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

// 将 VNC / RDP / Android 手机连接表单内嵌至「手动连接」右侧卡片与设备列表卡片。
public partial class NativeVideoWindow
{
    private NativeProfiles nativeProfiles = null!;
    private readonly CancellationTokenSource nativeStop = new();
    private NativeProfile nativeCurrent = new();
    private NativeRoutePorts nativePorts = new();
    private string? nativeTargetSource;
    private bool nativeFilling, nativeBusy;
    private NativeNotice? nativeTopology;
    private MobileLogin? nativePhoneLogin;
    private NativeScreen[] nativeAvailable = [], nativeAlternatives = [];
    private NativeRoute nativeLane;
    private NativeRoute[] nativeRouteOptions = [];
    private string? nativePreviousKind;
    private bool IsNativeManualMode => ConnectionMode != null && ConnectionMode.SelectedIndex is >= 3 and <= 5;
    private string NativeKind => ConnectionMode.SelectedIndex switch { 4 => "rdp", 5 => "scrcpy", _ => "vnc" };
    private NativeScreen? NativeSelectedScreen =>
        NativeScreens.SelectedIndex < 0 || NativeScreens.SelectedIndex >= nativeAvailable.Length
            ? null : nativeAvailable[NativeScreens.SelectedIndex];

    private void InitializeNativeManualPanel()
    {
        nativeProfiles = new NativeProfiles(Path.GetDirectoryName(preferences)!);
        NativeResolution.ItemsSource = NativeChoices.Resolutions;
        NativeSecurity.ItemsSource = NativeChoices.Security;
        NativeQuality.ItemsSource = NativeChoices.Quality;
        NativeQuality.SelectedIndex = 1;
        NativeRouteBox.SelectionChanged += (_, _) =>
        {
            if (nativeFilling || NativeRouteBox.SelectedIndex < 0) return;
            nativeLane = nativeRouteOptions[NativeRouteBox.SelectedIndex];
            NativeLegacyRoute.Visibility = Visibility.Collapsed;
            NativeSecret.Clear();
            NativeGatewayPort.Text = nativePorts.Select(nativeLane, NativeGatewayPort.Text);
            NativeFormChanged();
        };
        NativeTarget.SelectionChanged += (_, _) =>
        {
            if (!nativeFilling) { ResetNativeScreens(); NativeSecret.Clear(); }
        };
        NativeScreens.SelectionChanged += (_, _) => SelectNativeScreen();
        NativeGatewayAddress.TextChanged += (_, _) => InvalidateNativePhone();
        NativeGatewayPort.TextChanged += (_, _) => InvalidateNativePhone();
        NativePhoneToken.PasswordChanged += (_, _) => InvalidateNativePhone();
        NativeRememberPassword.Unchecked += (_, _) =>
        {
            if (nativeFilling) return;
            try
            {
                nativeProfiles.Forget(nativeCurrent.Id);
                nativeCurrent = nativeCurrent with { RememberPassword = false };
                UpdateNativePasswordHint();
                renderDevices?.Invoke();
                NativeFormStatus.Text = "已关闭记住密码并清除本机保存的密码";
            }
            catch (Exception)
            {
                NativeRememberPassword.IsChecked = true;
                NativeFormStatus.Text = "密码清除失败，请检查 Windows 凭据管理器";
            }
        };
        InitializeNativeViewerControls();
        FillNativeProfile(new NativeProfile(), switchMode: false);
    }

    private void SyncNativeModeVisibility()
    {
        if (NativeManualPanel == null || VdManualHostFields == null) return;
        bool native = IsNativeManualMode;
        VdManualHostFields.Visibility = native ? Visibility.Collapsed : Visibility.Visible;
        NativeManualPanel.Visibility = native ? Visibility.Visible : Visibility.Collapsed;
        if (!native) return;
        string kind = NativeKind;
        if (!nativeFilling && nativePreviousKind != kind)
        {
            nativePreviousKind = kind;
            NativePort.Text = kind == "rdp" ? "3389" : "5900";
            NativeUsername.Clear();
            NativeSecret.Clear();
            NativeServerPin.Clear();
            NativeDomain.Clear();
            NativeSecurity.SelectedIndex = (int)VncSecurity.Auto;
            NativeNla.IsChecked = true;
            SetNativeRoutes(NativeChoices.SwitchProtocol(kind, nativeLane));
            NativeGatewayPort.Text = nativePorts.Select(nativeLane, NativeGatewayPort.Text);
            NativeFormChanged();
        }
    }

    private void UpdateNativePasswordHint()
    {
        NativePasswordLabel.Text = nativeCurrent.RememberPassword
            ? "目标登录密码 · 留空使用此设备已保存的密码"
            : "目标登录密码";
    }

    private void SetNativeRoutes(NativeRoute selected)
    {
        bool wasFilling = nativeFilling;
        nativeFilling = true;
        try
        {
            nativeLane = selected;
            nativeRouteOptions = NativeChoices.Routes(NativeKind);
            NativeRouteBox.ItemsSource = nativeRouteOptions.Select(NativeChoices.RouteName).ToArray();
            NativeRouteBox.SelectedIndex = Array.IndexOf(nativeRouteOptions, selected);
            NativeLegacyRoute.Text = NativeRouteBox.SelectedIndex < 0 ? NativeChoices.RouteName(selected) : "";
            NativeLegacyRoute.Visibility = NativeRouteBox.SelectedIndex < 0 ? Visibility.Visible : Visibility.Collapsed;
        }
        finally { nativeFilling = wasFilling; }
    }

    internal void FillNativeProfile(NativeProfile p, bool switchMode = true)
    {
        nativeFilling = true;
        try
        {
            nativeCurrent = p;
            nativePorts = new(NativeChoices.IsAdb(p.Route));
            nativePreviousKind = p.Protocol;
            if (switchMode)
            {
                ConnectionMode.SelectedIndex = p.Protocol switch { "rdp" => 4, "scrcpy" => 5, _ => 3 };
            }
            NativeAlias.Text = p.Name;
            SetNativeRoutes(p.Route);
            NativeGatewayAddress.Text = p.Route == NativeRoute.AdbRelay ? p.HostId : p.Gateway;
            NativeGatewayPin.Text = p.GatewayPin;
            NativeGatewayPort.Text = p.GatewayPort.ToString();
            NativeHostId.Text = p.HostId;
            NativeHostAddress.Text = p.Host;
            NativePort.Text = p.Port.ToString();
            NativeUsername.Text = p.User;
            NativeDomain.Text = p.Domain;
            NativeServerPin.Text = p.ServerPin;
            NativeNla.IsChecked = p.Nla;
            NativeSecurity.SelectedIndex = (int)p.Security;
            NativeSecret.Clear();
            NativeQuality.SelectedIndex = 1;
            NativeRememberPassword.IsChecked = p.RememberPassword;
            UpdateNativePasswordHint();
            NativeResolution.SelectedIndex = Math.Max(0, Array.IndexOf(NativeChoices.Resolutions, $"{p.Width}×{p.Height}"));
        }
        finally { nativeFilling = false; }
        SyncNativeModeVisibility();
        NativeFormChanged();
        if (p.Route != NativeRoute.Direct && p.TargetId.Length > 0)
        {
            nativeTargetSource = p.RouteKey;
            NativeTarget.ItemsSource = new[] { new NativeTarget(p.TargetId, p.TargetName, p.Protocol) };
            NativeTarget.SelectedIndex = 0;
        }
    }

    // 从已有电脑卡片的「VNC / RDP ▾」下拉快捷带入目标地址或公网设备 ID。
    private void OpenNativeShortcutFromCard(string protocol, DeviceRow row)
    {
        if (nativeBusy) return;
        bool hasLocal = row.Local != null;
        var profile = new NativeProfile
        {
            Name = row.Title,
            Protocol = protocol,
            Route = hasLocal ? NativeRoute.Direct : NativeRoute.Reverse,
            Host = hasLocal ? row.Local!.Address : "",
            Port = protocol == "rdp" ? 3389 : 5900,
            HostId = !hasLocal && row.Host != null ? row.Host.Id : "",
            Security = VncSecurity.Auto,
            Nla = true
        };
        FillNativeProfile(profile, switchMode: true);
        ConnectionMode.BringIntoView();
        if (!hasLocal) NativeGatewayAddress.Focus();
        else if (protocol == "rdp") NativeUsername.Focus();
        else NativeSecret.Focus();
    }

    // 点击设备列表里的原生收藏卡片：满足直接连接条件时直接进工作台，否则定位到表单补全密码或令牌。
    private void ActivateSavedNativeCard(NativeProfile profile)
    {
        if (nativeBusy) return;
        if (nativeSession != null && nativeActiveProfile?.Id == profile.Id)
        {
            ShowWorkspace();
            return;
        }
        if (session != null || connecting || disconnecting || nativeSession != null)
        {
            libraryStatus.Text = "请先断开当前活动连接";
            return;
        }
        FillNativeProfile(profile, switchMode: true);
        bool readyDirect = (profile.Protocol is "vnc" or "rdp" && profile.RememberPassword)
            || NativeChoices.IsAdb(profile.Route);
        if (readyDirect)
        {
            NativeConnectClick(this, new RoutedEventArgs());
            return;
        }
        ConnectionMode.BringIntoView();
        if (NativeChoices.IsPhone(profile.Route))
        {
            NativeFormStatus.Text = "请输入手机连接令牌后点击连接";
            NativePhoneToken.Focus();
        }
        else if (profile.Protocol == "rdp" && string.IsNullOrWhiteSpace(profile.User))
        {
            NativeFormStatus.Text = "请输入 RDP 用户名与密码后点击连接";
            NativeUsername.Focus();
        }
        else
        {
            NativeFormStatus.Text = "请输入目标登录密码后点击连接";
            NativeSecret.Focus();
        }
    }

    private void InvalidateNativePhone()
    {
        if (nativeFilling || nativeBusy || (nativePhoneLogin == null && !NativeChoices.IsAdb(nativeLane))) return;
        nativeProfiles.ReleaseAdb();
        nativePhoneLogin?.Dispose();
        nativePhoneLogin = null;
        NativeTarget.ItemsSource = null;
        nativeTargetSource = null;
        ResetNativeScreens();
        NativeFormStatus.Text = NativeChoices.IsAdb(nativeLane) ? "请重新读取屏幕列表" : "请输入连接令牌，重新连接手机";
    }

    private void NativeFormChanged()
    {
        bool mobile = NativeChoices.IsPhone(nativeLane);
        bool adb = NativeChoices.IsAdb(nativeLane);
        nativeProfiles.ReleaseAdb();
        nativePhoneLogin?.Dispose();
        nativePhoneLogin = null;
        NativePhoneToken.Clear();
        bool direct = nativeLane == NativeRoute.Direct;
        static void Show(UIElement view, bool visible) => view.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
        NativeGatewayAddressLabel.Text = nativeLane switch
        {
            NativeRoute.Adb => "ADB 地址 · 可粘贴 IP:端口",
            NativeRoute.AdbRelay => "手机公网设备 ID（64 位指纹）",
            _ => mobile ? "手机地址" : "网关地址"
        };
        Show(NativeCertificatePanel, !mobile);
        Show(NativePhoneTokenPanel, mobile && !adb);
        Show(NativeGatewayPanel, !direct);
        Show(NativeDirectoryPanel, nativeLane is NativeRoute.Directory or NativeRoute.Reverse);
        Show(NativeDesktopPanel, NativeKind != "scrcpy");
        Show(NativePhonePanel, NativeKind == "scrcpy");
        Show(NativeRdpPanel, NativeKind == "rdp");
        Show(NativeVncPanel, NativeKind == "vnc");
        Show(NativePortPanel, direct);
        Show(NativeVncDisplayPanel, direct);
        NativeHostLabel.Text = direct ? "目标主机名或 IP" : "目标证书名称（TLSVnc 或回环 VncAuth 可留空）";
        if (!direct && NativeKind == "rdp") NativeHostLabel.Text = "RDP 目标服务器名称（证书与 NLA）";
        NativeHint.Text = NativeChoices.Hint(NativeKind, nativeLane);
        NativeTarget.ItemsSource = null;
        nativeTargetSource = null;
        ResetNativeScreens();
        try
        {
            NativeIdentity.Text = nativeProfiles.Identity(nativeLane);
            NativeFormStatus.Text = nativeLane switch
            {
                NativeRoute.Adb => "被控手机无需打开 VD。仅连接机主已授权的调试端口。",
                NativeRoute.AdbRelay => "手机开启「公网 UDP 转发本机 ADB」后填入设备 ID，免内网电脑直连。",
                _ => mobile ? "令牌只用于本次连接" : "勾选后，首次连接成功才会保存密码"
            };
        }
        catch (Exception e)
        {
            NativeIdentity.Clear();
            NativeFormStatus.Text = e.Message;
        }
    }

    private void NativeNewClick(object sender, RoutedEventArgs e)
    {
        if (nativeBusy) return;
        string kind = NativeKind;
        var fresh = new NativeProfile
        {
            Protocol = kind,
            Route = kind == "scrcpy" ? NativeRoute.Adb : NativeRoute.Direct,
            Port = kind == "rdp" ? 3389 : 5900,
            GatewayPort = kind == "scrcpy" ? 5555 : 38443
        };
        FillNativeProfile(fresh, switchMode: false);
    }

    private void NativeConvertDisplayClick(object sender, RoutedEventArgs e)
    {
        try
        {
            NativePort.Text = NativeProfile.PortFromDisplay(NativeDisplayNumber.Text).ToString();
            NativeFormStatus.Text = "VNC 将连接 TCP " + NativePort.Text;
        }
        catch (Exception ex) { NativeFormStatus.Text = ex.Message; }
    }

    private void NativeCopyIdentityClick(object sender, RoutedEventArgs e)
    {
        try
        {
            if (NativeIdentity.Text.Length > 0)
            {
                Clipboard.SetText(NativeIdentity.Text);
                NativeFormStatus.Text = "已复制本机证书指纹";
            }
        }
        catch (Exception) { NativeFormStatus.Text = "剪贴板忙，请稍后再试"; }
    }

    private NativeProfile ReadNativeForm(bool targetsOnly = false)
    {
        bool direct = nativeLane == NativeRoute.Direct;
        bool rdp = NativeKind == "rdp";
        string[] size = NativeChoices.Resolutions[Math.Max(NativeResolution.SelectedIndex, 0)].Split('×');
        var target = NativeTarget.SelectedItem as NativeTarget;
        var (address, endpointPort) = direct
            ? ("", 38443)
            : nativeLane == NativeRoute.AdbRelay
                ? NativeProfile.PhoneEndpoint(nativeLane, "phone-adb", NativeGatewayPort.Text)
                : NativeProfile.PhoneEndpoint(nativeLane, NativeGatewayAddress.Text.Trim(), NativeGatewayPort.Text);
        var p = new NativeProfile
        {
            Id = nativeCurrent.Id,
            Name = NativeAlias.Text.Trim(),
            Protocol = NativeKind,
            Route = nativeLane,
            Favorite = nativeCurrent.Favorite,
            Host = NativeKind == "scrcpy" ? "" : NativeHostAddress.Text.Trim(),
            Port = !direct || targetsOnly ? (rdp ? 3389 : 5900) : NativeProfile.ParsePort(NativePort.Text),
            Gateway = address,
            GatewayPort = endpointPort,
            GatewayPin = direct || NativeChoices.IsPhone(nativeLane) ? "" : NativeGatewayPin.Text.Trim(),
            HostId = nativeLane == NativeRoute.AdbRelay
                ? NativeGatewayAddress.Text.Trim()
                : nativeLane is NativeRoute.Directory or NativeRoute.Reverse ? NativeHostId.Text.Trim() : "",
            TargetId = target?.Id ?? "",
            TargetName = target?.Name ?? "",
            User = rdp ? NativeUsername.Text.Trim() : "",
            Domain = rdp ? NativeDomain.Text.Trim() : "",
            RememberPassword = NativeKind != "scrcpy" && NativeRememberPassword.IsChecked == true,
            Nla = !rdp || NativeNla.IsChecked == true,
            ServerPin = rdp ? NativeServerPin.Text.Trim() : "",
            Width = int.Parse(size[0]),
            Height = int.Parse(size[1]),
            Security = NativeKind == "vnc" ? (VncSecurity)NativeSecurity.SelectedIndex : VncSecurity.Certificate
        };
        if (!targetsOnly && !direct && p.RouteKey != nativeTargetSource)
            throw new InvalidOperationException("请读取当前网关的授权目标");
        return p;
    }

    private async Task NativeLookupAsync(Func<Task> action)
    {
        if (nativeBusy) return;
        nativeBusy = true;
        NativeManualPanel.IsEnabled = ConnectionMode.IsEnabled = false;
        try { await action(); }
        catch (Exception e) { NativeFormStatus.Text = e.Message; }
        finally
        {
            nativeBusy = false;
            NativeManualPanel.IsEnabled = true;
            ConnectionMode.IsEnabled = session == null && nativeSession == null && !connecting;
        }
    }

    private void ReportNativeForm(string message) => Dispatcher.InvokeAsync(() => NativeFormStatus.Text = message);

    private async void NativeTargetsClick(object sender, RoutedEventArgs e) => await NativeLookupAsync(async () =>
    {
        var p = ReadNativeForm(true);
        var items = await nativeProfiles.Targets(p, ReportNativeForm, nativeStop.Token);
        NativeTarget.ItemsSource = items;
        nativeTargetSource = p.RouteKey;
        NativeTarget.SelectedIndex = items.Length == 0 ? -1 : Math.Max(0, Array.FindIndex(items, x => x.Id == p.TargetId));
        NativeFormStatus.Text = items.Length == 0 ? "没有此协议的授权目标" : $"网关已验证，共 {items.Length} 个目标";
    });

    private void ResetNativeScreens()
    {
        nativeTopology = null;
        nativeAvailable = [];
        nativeAlternatives = [];
        NativePhoneTokenLabel.Text = "手机连接令牌";
        NativeScreenOptions.Visibility = NativeChoices.IsPhone(nativeLane) ? Visibility.Collapsed : Visibility.Visible;
        NativeScreenLabel.Text = NativeChoices.IsPhone(nativeLane) ? "选屏与输入（可选）" : "主屏幕";
        NativeScreens.ItemsSource = null;
        NativeMode.ItemsSource = null;
        NativePreview.ItemsSource = null;
        NativePhoneAudio.IsEnabled = false;
        NativePhoneAudio.IsChecked = false;
        NativeScreenInfo.Text = "";
    }

    private async void NativeScreensClick(object sender, RoutedEventArgs e) => await NativeLookupAsync(LoadNativeScreensAsync);

    private async Task LoadNativeScreensAsync()
    {
        ResetNativeScreens();
        if (NativeChoices.IsPhone(nativeLane))
        {
            var p = ReadNativeForm(true);
            if (nativeLane == NativeRoute.AdbRelay) p.Validate(false);
            else p.MobileAddress();
            var login = NativeChoices.IsAdb(nativeLane) ? null : nativePhoneLogin ?? MobileLogin.Viewer(NativePhoneToken.Password);
            NativePhoneToken.Clear();
            try
            {
                var (target, snapshot) = await nativeProfiles.DiscoverPhone(p with { PhoneLogin = login }, ReportNativeForm, nativeStop.Token);
                nativeStop.Token.ThrowIfCancellationRequested();
                NativeTarget.ItemsSource = new[] { target };
                NativeTarget.SelectedIndex = 0;
                nativeTargetSource = p.RouteKey;
                nativePhoneLogin = login;
                nativeTopology = snapshot;
            }
            catch
            {
                login?.Dispose();
                nativeProfiles.ReleaseAdb();
                nativePhoneLogin = null;
                nativeTargetSource = null;
                NativeTarget.ItemsSource = null;
                throw;
            }
        }
        else
        {
            var p = ReadNativeForm();
            p.Validate();
            nativeTopology = await nativeProfiles.Screens(p, ReportNativeForm, nativeStop.Token);
        }
        if (nativePhoneLogin != null) NativePhoneTokenLabel.Text = "手机连接令牌 · 已验证，留空沿用本次登录";
        NativeScreenOptions.Visibility = Visibility.Visible;
        NativeScreenLabel.Text = "主屏幕";
        nativeAvailable = nativeTopology.Screens!.Where(s => s.Available).ToArray();
        NativeScreens.ItemsSource = nativeAvailable.Select(NativeChoices.DisplayName).ToArray();
        NativeScreens.SelectedIndex = nativeAvailable.Length == 0 ? -1 : 0;
        NativePhoneAudio.IsEnabled = nativeTopology.Audio;
        NativeFormStatus.Text = nativeAvailable.Length == 0 ? "没有可采集的显示器" : $"已验证 · 可选 {nativeAvailable.Length} 块屏幕";
    }

    private void SelectNativeScreen()
    {
        if (NativeSelectedScreen is not { } s) return;
        NativeMode.ItemsSource = s.Modes.Select(NativeChoices.ModeName).ToArray();
        NativeMode.SelectedIndex = NativeChoices.DefaultModeIndex(s, nativeLane);
        nativeAlternatives = nativeTopology?.Preview == null ? [] : nativeAvailable.Where(a => a.Id != s.Id).ToArray();
        NativePreview.ItemsSource = new[] { "关闭预览" }.Concat(nativeAlternatives.Select(NativeChoices.DisplayName)).ToArray();
        NativePreview.SelectedIndex = 0;
        NativePreview.IsEnabled = nativeAlternatives.Length != 0;
        NativeScreenInfo.Text = s.Detail;
    }

    private void NativeSaveClick(object sender, RoutedEventArgs e)
    {
        if (nativeBusy) return;
        try
        {
            var p = ReadNativeForm(NativeChoices.IsPhone(nativeLane)) with { Favorite = true };
            p.Validate(false);
            nativeProfiles.Save(p);
            nativeCurrent = p;
            renderDevices?.Invoke();
            NativeFormStatus.Text = nativeLane == NativeRoute.Adb
                ? "已收藏 ADB 地址"
                : nativeLane == NativeRoute.AdbRelay
                    ? "已收藏手机公网 UDP 转发"
                    : NativeChoices.IsPhone(nativeLane) ? "已收藏，未保存令牌" : "已收藏设备";
        }
        catch (Exception ex) { NativeFormStatus.Text = ex.Message; }
    }

    private async void NativeConnectClick(object sender, RoutedEventArgs e)
    {
        if (nativeBusy) return;
        if (session != null || connecting || disconnecting || nativeSession != null)
        {
            NativeFormStatus.Text = "请先断开当前活动连接";
            return;
        }
        try
        {
            bool mobile = NativeChoices.IsPhone(nativeLane);
            bool adb = NativeChoices.IsAdb(nativeLane);
            if (mobile && ((!adb && nativePhoneLogin == null) || NativeSelectedScreen == null))
            {
                await NativeLookupAsync(LoadNativeScreensAsync);
                if (nativeStop.IsCancellationRequested || (!adb && nativePhoneLogin == null) || NativeSelectedScreen == null)
                    return;
            }
            var p = ReadNativeForm() with { PhoneLogin = mobile ? nativePhoneLogin : null };
            p.Validate();
            PhoneRequest? choice = null;
            if (p.Protocol == "scrcpy")
            {
                var s = NativeSelectedScreen ?? throw new InvalidOperationException("请先读取并选择屏幕");
                int modeIdx = Math.Clamp(NativeMode.SelectedIndex, 0, Math.Max(0, s.Modes.Length - 1));
                choice = NativeChoices.Phone(s, NativePreview.SelectedIndex > 0 ? nativeAlternatives[NativePreview.SelectedIndex - 1] : null,
                    s.Modes[modeIdx], NativePhoneAudio.IsChecked == true, NativeQuality.SelectedIndex);
            }
            if (p.Protocol == "vnc" && NativeSecret.Password.Length == 0 && !p.RememberPassword)
                throw new InvalidOperationException("请输入 VNC 服务密码");
            string secret = NativeSecret.Password;
            NativeSecret.Clear();
            // 移交本轮手机登录令牌所有权给工作台会话。
            if (mobile) nativePhoneLogin = null;
            StartNativeWorkspaceSession(p, secret, choice, nativeTopology);
        }
        catch (Exception ex) { NativeFormStatus.Text = ex.Message; }
    }

    private void DisposeNativeManualResources()
    {
        nativeStop.Cancel();
        nativeProfiles?.ReleaseAdb();
        nativePhoneLogin?.Dispose();
        nativePhoneLogin = null;
        NativePhoneToken?.Clear();
        NativeSecret?.Clear();
    }
}
