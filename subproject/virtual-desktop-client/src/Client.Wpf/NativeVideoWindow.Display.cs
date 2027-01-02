using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private SessionDisplayClient? displayClient;
    private bool displayResolutionAvailable;
    private bool displayResolutionBusy;
    private bool displayResolutionActive;
    private bool autoMatchLocalScreen;
    private bool autoMatchedThisSession;
    private string? pendingResolutionId;
    private Border? resolutionPanel;
    private TextBlock? resolutionLocalInfo;
    private TextBlock? resolutionRemoteInfo;
    private TextBlock? resolutionNotice;
    private Button? resolutionMatchButton;
    private Button? resolutionRestoreButton;
    private CheckBox? resolutionAutoMatchToggle;
    private Border? remoteDisplaySwitchPanel;
    private StackPanel? remoteX11Row;
    private ComboBox? remoteX11DisplayCombo;
    private Button? remoteX11DisplaySwitchButton;
    private StackPanel? remoteMonitorRow;
    private ComboBox? remoteMonitorCombo;
    private Button? remoteMonitorSwitchButton;
    private Button? directSwitchMonitorButton;
    private TextBlock? remoteDisplaySwitchNotice;
    private bool remoteDisplaySwitching;
    private string? pendingDisplaySwitchId;
    private bool restartVideoAfterDisplaySwitch;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NativeMonitorInfoEx
    {
        public int Size;
        public Vortice.RawRect Monitor;
        public Vortice.RawRect Work;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    }

    [DllImport("user32.dll")]
    private static extern nint MonitorFromWindow(nint hwnd, uint flags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool GetMonitorInfoW(nint monitor, ref NativeMonitorInfoEx info);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool EnumDisplaySettingsExW(string deviceName, int modeNum, [In, Out] byte[] mode, uint flags);

    /// <summary>
    /// 直接查询当前 WPF 窗口所在显示器的真实物理分辨率与刷新率，不受主屏差异或 DPI 缩放影响。
    /// </summary>
    private (int Width, int Height, int RefreshRate) ReadCurrentLocalScreenPhysical()
    {
        try
        {
            nint hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd != 0)
            {
                nint monitor = MonitorFromWindow(hwnd, 2); // MONITOR_DEFAULTTONEAREST
                if (monitor != 0)
                {
                    var mi = new NativeMonitorInfoEx { Size = Marshal.SizeOf<NativeMonitorInfoEx>(), DeviceName = "" };
                    if (GetMonitorInfoW(monitor, ref mi) && !string.IsNullOrEmpty(mi.DeviceName))
                    {
                        byte[] raw = new byte[220];
                        raw[68] = 220; // dmSize = 220 (DEVMODEW)
                        if (EnumDisplaySettingsExW(mi.DeviceName, -1, raw, 0))
                        {
                            int w = BitConverter.ToInt32(raw, 172) & ~1;
                            int h = BitConverter.ToInt32(raw, 176) & ~1;
                            int hz = BitConverter.ToInt32(raw, 184);
                            if (w >= 640 && h >= 480) return (w, h, hz);
                        }
                    }
                }
            }
        }
        catch { }
        var dpi = System.Windows.Media.VisualTreeHelper.GetDpi(this);
        int fallbackW = Math.Max(640, ((int)Math.Round(SystemParameters.PrimaryScreenWidth * dpi.DpiScaleX)) & ~1);
        int fallbackH = Math.Max(480, ((int)Math.Round(SystemParameters.PrimaryScreenHeight * dpi.DpiScaleY)) & ~1);
        return (fallbackW, fallbackH, 60);
    }

    private async Task<bool> StopForToolsAsync(RemoteSession current)
    {
        if(current!=session||!sessionReady||closing||current.Direct)return false;
        try{
            ReleaseInput();await current.StopMediaAsync();
            if(current!=session||closing)return false;
            await StopPlaybackAsync();
            return current==session&&sessionReady&&!closing;
        }
        catch(Exception){if(current==session)Status.Text="宿主未确认停止音画，未继续操作";return false;}
    }

    private void InitializeSessionDisplay()
    {
        InitializeDisplayResolutionMatchPanel();
        var box=new StackPanel();
        var panel=new Expander{Header="会话虚拟副屏",Content=box,Visibility=Visibility.Collapsed,Margin=new Thickness(0,6,0,10)};
        PluginDeviceTools.Children.Insert(0,panel);
        TextBlock Label(string text="")
        {
            var label=new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,4,0,4)};
            box.Children.Add(label);return label;
        }
        Button AddButton(string text,string command)
        {
            var b=new Button{Content=text};box.Children.Add(b);
            b.Click+=async(_,_)=>await Apply(command);return b;
        }
        Label("需宿主已有显示驱动，断开时尝试回收。添加副屏不会自动切换采集源。");
        var note=Label();var outputs=Label();
        Label("宽度");var width=new TextBox{Text="1920",MaxLength=4};box.Children.Add(width);
        Label("高度");var height=new TextBox{Text="1080",MaxLength=4};box.Children.Add(height);
        var refresh=AddButton("刷新实际显示器","status");
        var swap=new Button{Content="交换宽高"};box.Children.Add(swap);
        swap.Click+=(_,_)=>{(width.Text,height.Text)=(height.Text,width.Text);};
        var add=AddButton("创建临时副屏","add");
        var mode=AddButton("应用到本次副屏","mode");
        var end=AddButton("结束并回收","end");
        displayClient=new SessionDisplayClient(o=>session?.SendAsync(o)??Task.FromException(new IOException()),Render);

        void Render()
        {
            if(closing||displayClient is not {} display)return;
            panel.Visibility=display.Supported?Visibility.Visible:Visibility.Collapsed;
            if(!display.Supported){panel.IsExpanded=false;width.Text="1920";height.Text="1080";}
            note.Text=display.Note;outputs.Text=display.Outputs;
            refresh.IsEnabled=width.IsEnabled=height.IsEnabled=swap.IsEnabled=!display.Busy;
            add.IsEnabled=!display.Busy&&display.CanAdd;
            mode.IsEnabled=end.IsEnabled=!display.Busy&&display.Known&&display.Active;
        }
        async Task Apply(string operation)
        {
            if(session is not PluginRemoteSession current||closing||!sessionReady||displayClient is not {} display)return;
            int.TryParse(width.Text,out int w);int.TryParse(height.Text,out int h);
            var files=fileClient;bool pause=files?.Busy==true,stop=playback!=null||mediaPending;
            async Task<bool> Prepare()
            {
                string verb=operation=="end"?"结束并回收本次副屏":(operation=="mode"?"调整本次副屏至 ":"创建临时副屏 ")+w+"×"+h;
                string prompt=verb+(stop?"，停止本次音画":"")+(pause?"，暂停文件传输":"")+"。继续吗？";
                if(MessageBox.Show(this,prompt,"会话虚拟副屏",MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)!=MessageBoxResult.OK)return false;
                if(current!=session||files!=fileClient||!sessionReady||closing)return false;
                ReleaseInput();
                if(pause&&!await files!.PauseAllAsync()){Status.Text="文件暂停未确认";return false;}
                if(files?.Busy==true||current!=session||!sessionReady||closing)return false;
                if(stop&&!await StopForToolsAsync(current))return false;
                return current==session&&sessionReady&&!closing&&!mediaPending&&playback==null&&files?.Busy!=true;
            }
            await display.ExecuteAsync(operation,w,h,operation=="status"?null:Prepare);
        }
    }

    private void InitializeDisplayResolutionMatchPanel()
    {
        var stack = new StackPanel();
        stack.Children.Add(new TextBlock { Text = "远程分辨率 · 匹配本机屏幕", FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 4) });
        resolutionLocalInfo = new TextBlock { FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 2) };
        resolutionRemoteInfo = new TextBlock { FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 4) };
        resolutionNotice = new TextBlock { FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 6) };
        resolutionNotice.SetResourceReference(TextBlock.ForegroundProperty, "Color66758C");
        resolutionMatchButton = new Button { Content = "匹配本机当前屏幕", Padding = new Thickness(10, 6, 10, 6), Margin = new Thickness(0, 2, 6, 4) };
        resolutionMatchButton.SetResourceReference(StyleProperty, "Primary");
        resolutionMatchButton.Click += async (_, _) => await MatchRemoteResolutionToLocalScreenAsync();
        resolutionRestoreButton = new Button { Content = "恢复远程原分辨率", Padding = new Thickness(10, 6, 10, 6), Margin = new Thickness(0, 2, 0, 4), IsEnabled = false };
        resolutionRestoreButton.Click += async (_, _) => await RestoreRemoteResolutionAsync();
        var buttons = new WrapPanel();
        buttons.Children.Add(resolutionMatchButton);
        buttons.Children.Add(resolutionRestoreButton);
        resolutionAutoMatchToggle = new CheckBox { Content = "连接后自动匹配本机当前屏幕", IsChecked = autoMatchLocalScreen, Margin = new Thickness(0, 4, 0, 0) };
        resolutionAutoMatchToggle.Click += (_, _) =>
        {
            autoMatchLocalScreen = resolutionAutoMatchToggle.IsChecked == true;
            if (windowsToolsReady) SaveWindowsPreferences();
        };
        stack.Children.Add(resolutionLocalInfo);
        stack.Children.Add(resolutionRemoteInfo);
        stack.Children.Add(resolutionNotice);
        stack.Children.Add(buttons);
        stack.Children.Add(resolutionAutoMatchToggle);

        resolutionPanel = new Border
        {
            Child = stack,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(10),
            Margin = new Thickness(0, 6, 0, 10),
            Visibility = Visibility.Collapsed
        };
        resolutionPanel.SetResourceReference(Border.BackgroundProperty, "ColorE8F2FF");
        InitializeRemoteDisplaySwitcherPanel();
        MediaTools.Children.Insert(1, resolutionPanel);
        LocationChanged += (_, _) => { if (displayResolutionAvailable && !closing) RefreshLocalScreenLabel(); };
    }

    /// <summary>初始化 Linux X11 DISPLAY（如 :0 / :1）与多显示器动态切换面板，单屏 Windows 宿主自动隐藏。</summary>
    private void InitializeRemoteDisplaySwitcherPanel()
    {
        var root = new StackPanel();
        root.Children.Add(new TextBlock { Text = "远程显示会话 / 显示器切换", FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 4) });

        remoteX11DisplayCombo = new ComboBox { MinWidth = 170, Margin = new Thickness(0, 2, 6, 4) };
        remoteX11DisplaySwitchButton = new Button { Content = "切换会话", Padding = new Thickness(10, 5, 10, 5), Margin = new Thickness(0, 2, 0, 4) };
        remoteX11DisplaySwitchButton.SetResourceReference(StyleProperty, "Primary");
        remoteX11DisplaySwitchButton.Click += async (_, _) => await SwitchRemoteDisplayAsync("desktop.x11Display", remoteX11DisplayCombo);
        var x11Wrap = new WrapPanel();
        x11Wrap.Children.Add(remoteX11DisplayCombo);
        x11Wrap.Children.Add(remoteX11DisplaySwitchButton);
        remoteX11Row = new StackPanel { Visibility = Visibility.Collapsed };
        remoteX11Row.Children.Add(new TextBlock { Text = "Linux X11 Display（可切换 :0 / :1 等已登录会话）", FontSize = 12, Margin = new Thickness(0, 2, 0, 2) });
        remoteX11Row.Children.Add(x11Wrap);

        remoteMonitorCombo = new ComboBox { MinWidth = 170, Margin = new Thickness(0, 2, 6, 4) };
        remoteMonitorSwitchButton = new Button { Content = "切换屏幕", Padding = new Thickness(10, 5, 10, 5), Margin = new Thickness(0, 2, 0, 4) };
        remoteMonitorSwitchButton.Click += async (_, _) => await SwitchRemoteDisplayAsync("desktop.monitor", remoteMonitorCombo);
        var monWrap = new WrapPanel();
        monWrap.Children.Add(remoteMonitorCombo);
        monWrap.Children.Add(remoteMonitorSwitchButton);
        remoteMonitorRow = new StackPanel { Visibility = Visibility.Collapsed };
        remoteMonitorRow.Children.Add(new TextBlock { Text = "当前会话显示器", FontSize = 12, Margin = new Thickness(0, 2, 0, 2) });
        remoteMonitorRow.Children.Add(monWrap);

        directSwitchMonitorButton = new Button { Content = "切换下一块屏幕（原协议）", Padding = new Thickness(10, 5, 10, 5), Margin = new Thickness(0, 4, 0, 4), Visibility = Visibility.Collapsed };
        directSwitchMonitorButton.SetResourceReference(StyleProperty, "Primary");
        directSwitchMonitorButton.Click += (_, _) =>
        {
            if (session is DirectRemoteSession direct && direct.SwitchMonitor())
            {
                if (remoteDisplaySwitchNotice != null) remoteDisplaySwitchNotice.Text = "已请求原协议切换至下一块屏幕…";
            }
            else if (remoteDisplaySwitchNotice != null)
            {
                remoteDisplaySwitchNotice.Text = "当前会话暂不支持原协议切屏";
            }
        };

        remoteDisplaySwitchNotice = new TextBlock { FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 0, 0) };
        remoteDisplaySwitchNotice.SetResourceReference(TextBlock.ForegroundProperty, "Color66758C");

        root.Children.Add(remoteX11Row);
        root.Children.Add(remoteMonitorRow);
        root.Children.Add(directSwitchMonitorButton);
        root.Children.Add(remoteDisplaySwitchNotice);

        remoteDisplaySwitchPanel = new Border
        {
            Child = root,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(10),
            Margin = new Thickness(0, 6, 0, 6),
            Visibility = Visibility.Collapsed
        };
        remoteDisplaySwitchPanel.SetResourceReference(Border.BackgroundProperty, "ColorE8F2FF");
        MediaTools.Children.Insert(1, remoteDisplaySwitchPanel);
    }

    private void BindRemoteDisplaySwitcher(JsonElement? payload)
    {
        if (remoteDisplaySwitchPanel == null || remoteX11DisplayCombo == null || remoteMonitorCombo == null) return;
        DirectRemoteSession? directSession = session as DirectRemoteSession;
        bool directMode = directSession != null;
        bool canDirectSwitch = directSession?.CanSwitchMonitor == true;
        if (closing || disconnecting || (!canDirectSwitch && (payload is not { ValueKind: JsonValueKind.Object } || (directMode && !auxPluginReady))))
        {
            remoteDisplaySwitching = false;
            pendingDisplaySwitchId = null;
            restartVideoAfterDisplaySwitch = false;
            if (directSwitchMonitorButton != null) directSwitchMonitorButton.Visibility = Visibility.Collapsed;
            remoteDisplaySwitchPanel.Visibility = Visibility.Collapsed;
            return;
        }

        bool hasObj = payload is { ValueKind: JsonValueKind.Object } && (!directMode || auxPluginReady);
        JsonElement obj = hasObj ? payload!.Value : default;
        bool hasDisplayScope = !hasObj || !obj.TryGetProperty("access", out var accessEl) || accessEl.ValueKind != JsonValueKind.Array ||
            accessEl.EnumerateArray().Any(x => x.ValueKind == JsonValueKind.String && x.GetString() == "display");

        string currentX11 = hasObj && obj.TryGetProperty("x11Display", out var curX11) && curX11.ValueKind == JsonValueKind.String
            ? curX11.GetString() ?? "" : "";
        int x11Count = 0;
        if (hasObj && obj.TryGetProperty("x11Displays", out var x11Arr) && x11Arr.ValueKind == JsonValueKind.Array)
        {
            remoteX11DisplayCombo.Items.Clear();
            int selectedIdx = 0;
            foreach (JsonElement item in x11Arr.EnumerateArray())
            {
                string disp = item.TryGetProperty("display", out var dEl) && dEl.ValueKind == JsonValueKind.String ? dEl.GetString() ?? "" : "";
                if (disp.Length == 0) continue;
                int w = item.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out int wv) ? wv : 0;
                int h = item.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out int hv) ? hv : 0;
                string label = w > 0 && h > 0 ? $"{disp} · {w}×{h}" : disp;
                if (disp == currentX11) selectedIdx = x11Count;
                remoteX11DisplayCombo.Items.Add(new ComboBoxItem { Content = label, Tag = disp });
                x11Count++;
            }
            if (x11Count > 0) remoteX11DisplayCombo.SelectedIndex = selectedIdx;
        }

        int currentMon = hasObj && obj.TryGetProperty("monitor", out var curMon) && curMon.TryGetInt32(out int mv) ? mv : 0;
        int monCount = 0;
        if (hasObj && obj.TryGetProperty("screens", out var scrArr) && scrArr.ValueKind == JsonValueKind.Array)
        {
            remoteMonitorCombo.Items.Clear();
            int selectedIdx = 0;
            foreach (JsonElement item in scrArr.EnumerateArray())
            {
                int idx = item.TryGetProperty("index", out var iEl) && iEl.TryGetInt32(out int iv) ? iv : monCount;
                int w = item.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out int wv) ? wv : 0;
                int h = item.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out int hv) ? hv : 0;
                bool primary = item.TryGetProperty("primary", out var pEl) && pEl.ValueKind == JsonValueKind.True;
                string label = $"屏幕 {idx + 1} · {w}×{h}" + (primary ? "（主屏）" : "");
                if (idx == currentMon) selectedIdx = monCount;
                remoteMonitorCombo.Items.Add(new ComboBoxItem { Content = label, Tag = idx.ToString() });
                monCount++;
            }
            if (monCount > 0) remoteMonitorCombo.SelectedIndex = selectedIdx;
        }

        bool showX11 = x11Count > 0;
        // 原协议直连模式下使用原生 SwitchMonitor 按钮轮切多屏；办公/插件模式使用精确屏幕下拉框。
        bool showMon = !directMode && monCount > 1;
        bool showDirectSwitch = directMode && (canDirectSwitch || monCount > 1);
        if (remoteX11Row != null) remoteX11Row.Visibility = showX11 ? Visibility.Visible : Visibility.Collapsed;
        if (remoteMonitorRow != null) remoteMonitorRow.Visibility = showMon ? Visibility.Visible : Visibility.Collapsed;
        if (directSwitchMonitorButton != null)
        {
            directSwitchMonitorButton.Visibility = showDirectSwitch ? Visibility.Visible : Visibility.Collapsed;
            directSwitchMonitorButton.IsEnabled = showDirectSwitch && sessionReady;
        }
        remoteDisplaySwitchPanel.Visibility = (showX11 || showMon || showDirectSwitch) ? Visibility.Visible : Visibility.Collapsed;

        bool canSwitch = hasDisplayScope && !remoteDisplaySwitching &&
            !(session is PluginRemoteSession prs && prs.IsPublicOffice && !prs.PublicOfficeExtended);
        if (remoteX11DisplaySwitchButton != null) remoteX11DisplaySwitchButton.IsEnabled = canSwitch && x11Count > 0;
        if (remoteMonitorSwitchButton != null) remoteMonitorSwitchButton.IsEnabled = canSwitch && monCount > 1;
        if (remoteDisplaySwitchNotice != null && !remoteDisplaySwitching)
        {
            remoteDisplaySwitchNotice.Text = showDirectSwitch && !showX11
                ? (monCount > 1 ? $"宿主存在 {monCount} 块显示器，可点击按钮轮切画面。" : "宿主支持原协议多屏切换，点击按钮轮切画面。")
                : !hasDisplayScope
                    ? "当前会话缺少显示权限（display），仅可查看。"
                    : (showX11 ? $"当前会话：{currentX11}" + (monCount > 0 ? $" · 共 {monCount} 块屏幕" : "") : $"当前采集屏幕 {currentMon + 1}");
        }
    }

    private async Task SwitchRemoteDisplayAsync(string scope, ComboBox? combo)
    {
        if (closing || remoteDisplaySwitching || !sessionReady) return;
        bool directMode = session?.Direct == true;
        PluginRemoteSession? pluginSession = session as PluginRemoteSession;
        if (!directMode && pluginSession == null) return;
        if (directMode && (!auxPluginReady || auxPlugin == null)) return;
        string? target = (combo?.SelectedItem as ComboBoxItem)?.Tag as string;
        if (string.IsNullOrWhiteSpace(target)) return;

        bool wasPlaying = !directMode && (playback != null || mediaPending);
        remoteDisplaySwitching = true;
        restartVideoAfterDisplaySwitch = wasPlaying;
        if (remoteX11DisplaySwitchButton != null) remoteX11DisplaySwitchButton.IsEnabled = false;
        if (remoteMonitorSwitchButton != null) remoteMonitorSwitchButton.IsEnabled = false;
        if (remoteDisplaySwitchNotice != null)
            remoteDisplaySwitchNotice.Text = scope == "desktop.x11Display" ? $"正在切换至 X11 会话 {target}…" : $"正在切换至屏幕 {int.Parse(target) + 1}…";

        try
        {
            if (wasPlaying && pluginSession != null && !await StopForToolsAsync(pluginSession))
            {
                remoteDisplaySwitching = false;
                restartVideoAfterDisplaySwitch = false;
                BindRemoteDisplaySwitcher(pluginSession.Capabilities);
                return;
            }
            string id = pendingDisplaySwitchId = "vd-disp-" + Guid.NewGuid().ToString("N");
            object payload = new { type = "config.set", id, scope, target };
            if (directMode)
                await auxPlugin!.SendAsync(payload);
            else
                await pluginSession!.SendAsync(payload);
        }
        catch (Exception ex)
        {
            remoteDisplaySwitching = false;
            pendingDisplaySwitchId = null;
            restartVideoAfterDisplaySwitch = false;
            if (remoteDisplaySwitchNotice != null) remoteDisplaySwitchNotice.Text = "切换失败：" + ex.GetBaseException().Message;
            BindRemoteDisplaySwitcher(directMode ? auxPlugin?.Capabilities : pluginSession?.Capabilities);
        }
    }

    private async Task RestartVideoAfterDisplaySwitchAsync()
    {
        if (closing || disconnecting || session == null || !sessionReady) return;
        try
        {
            await Task.Delay(120);
            if (!closing && !disconnecting && session != null && sessionReady && playback == null && !mediaPending)
                await StartVideoAsync();
        }
        catch (Exception ex)
        {
            if (remoteDisplaySwitchNotice != null) remoteDisplaySwitchNotice.Text = "已切换会话，重开画面失败：" + ex.GetBaseException().Message;
        }
    }

    private void RefreshLocalScreenLabel()
    {
        if (resolutionLocalInfo == null) return;
        var (w, h, hz) = ReadCurrentLocalScreenPhysical();
        resolutionLocalInfo.Text = $"本机当前屏幕：{w}×{h}" + (hz > 0 ? $" · {hz} Hz" : "");
    }

    private void BindDisplayResolution(JsonElement? ready = null)
    {
        BindRemoteDisplaySwitcher(ready);
        bool supported = !closing && !disconnecting && ready is { ValueKind: JsonValueKind.Object } caps &&
            ClientUi.Capability(caps, "displayResolution");
        bool legacyPublicGateway = session is PluginRemoteSession prs && prs.IsPublicOffice && !prs.PublicOfficeExtended;
        displayResolutionAvailable = supported && !legacyPublicGateway;
        displayResolutionBusy = false;
        pendingResolutionId = null;
        if (!supported)
        {
            displayResolutionActive = false;
            autoMatchedThisSession = false;
            if (resolutionPanel != null) resolutionPanel.Visibility = Visibility.Collapsed;
            return;
        }
        if (resolutionAutoMatchToggle != null) resolutionAutoMatchToggle.IsChecked = autoMatchLocalScreen;
        if (resolutionPanel != null) resolutionPanel.Visibility = Visibility.Visible;
        RefreshLocalScreenLabel();
        if (legacyPublicGateway)
        {
            // 宿主机公网办公网关尚未升级时绝不自动发送 display.resolution.*，避免触发旧版白名单断线。
            displayResolutionActive = false;
            if (resolutionRemoteInfo != null) resolutionRemoteInfo.Text = "远程当前屏幕：宿主机公网网关版本较旧";
            if (resolutionNotice != null) resolutionNotice.Text = "更新宿主机公网办公网关（BrowserMedia）后即可在公网使用远程分辨率匹配。";
            UpdateDisplayResolutionButtons();
            return;
        }
        if (resolutionRemoteInfo != null) resolutionRemoteInfo.Text = "远程当前屏幕：正在读取…";
        if (resolutionNotice != null) resolutionNotice.Text = "优先动态切换远程主屏，不支持时自动尝试原厂虚拟屏；断开连接后自动还原。";
        UpdateDisplayResolutionButtons();
        _ = QueryRemoteResolutionStatusAsync();
        if (autoMatchLocalScreen && !autoMatchedThisSession)
        {
            autoMatchedThisSession = true;
            _ = MatchRemoteResolutionToLocalScreenAsync();
        }
    }

    private void UpdateDisplayResolutionButtons()
    {
        if (resolutionMatchButton != null) resolutionMatchButton.IsEnabled = displayResolutionAvailable && !displayResolutionBusy;
        if (resolutionRestoreButton != null) resolutionRestoreButton.IsEnabled = displayResolutionAvailable && !displayResolutionBusy && displayResolutionActive;
    }

    private Task SendDisplayResolutionCommandAsync(object payload)
    {
        if (session?.Direct == true)
            return auxPluginReady && auxPlugin != null
                ? auxPlugin.SendAsync(payload)
                : Task.FromException(new IOException("辅助插件未就绪"));
        return session != null && sessionReady
            ? session.SendAsync(payload)
            : Task.FromException(new IOException("会话未就绪"));
    }

    private async Task QueryRemoteResolutionStatusAsync()
    {
        if (!displayResolutionAvailable || closing) return;
        string id = pendingResolutionId = "vd-res-" + Guid.NewGuid().ToString("N");
        try { await SendDisplayResolutionCommandAsync(new { type = "display.resolution.status", id }); }
        catch { }
    }

    private async Task MatchRemoteResolutionToLocalScreenAsync()
    {
        if (!displayResolutionAvailable || displayResolutionBusy || closing) return;
        var (w, h, hz) = ReadCurrentLocalScreenPhysical();
        RefreshLocalScreenLabel();
        displayResolutionBusy = true;
        UpdateDisplayResolutionButtons();
        if (resolutionNotice != null) resolutionNotice.Text = $"正在将远程分辨率匹配到本机当前屏 {w}×{h}…";
        string id = pendingResolutionId = "vd-res-" + Guid.NewGuid().ToString("N");
        try
        {
            await SendDisplayResolutionCommandAsync(new { type = "display.resolution.match", id, width = w, height = h, data = "nearest" });
        }
        catch (Exception ex)
        {
            displayResolutionBusy = false;
            UpdateDisplayResolutionButtons();
            if (resolutionNotice != null) resolutionNotice.Text = "发送匹配请求失败：" + ex.GetBaseException().Message;
        }
    }

    private async Task RestoreRemoteResolutionAsync()
    {
        if (!displayResolutionAvailable || displayResolutionBusy || !displayResolutionActive || closing) return;
        displayResolutionBusy = true;
        UpdateDisplayResolutionButtons();
        if (resolutionNotice != null) resolutionNotice.Text = "正在恢复远程原分辨率…";
        string id = pendingResolutionId = "vd-res-" + Guid.NewGuid().ToString("N");
        try
        {
            await SendDisplayResolutionCommandAsync(new { type = "display.resolution.restore", id });
        }
        catch (Exception ex)
        {
            displayResolutionBusy = false;
            UpdateDisplayResolutionButtons();
            if (resolutionNotice != null) resolutionNotice.Text = "恢复请求失败：" + ex.GetBaseException().Message;
        }
    }

    private bool TryRouteDisplayResolutionMessage(JsonElement message)
    {
        if (message.ValueKind != JsonValueKind.Object) return false;
        string? type = message.TryGetProperty("type", out var tEl) && tEl.ValueKind == JsonValueKind.String ? tEl.GetString() : null;
        if (type == "direct.monitor.state")
        {
            BindRemoteDisplaySwitcher(auxPluginReady ? auxPlugin?.Capabilities : null);
            return true;
        }
        if (type == "desktop.displays")
        {
            BindRemoteDisplaySwitcher(message);
            if (displayResolutionAvailable) _ = QueryRemoteResolutionStatusAsync();
            return true;
        }
        string? id = message.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.String ? idEl.GetString() : null;
        if (id != null && id.StartsWith("vd-disp-", StringComparison.Ordinal) && type is "config.current" or "operation.error")
        {
            if (id != pendingDisplaySwitchId) return true;
            pendingDisplaySwitchId = null;
            remoteDisplaySwitching = false;
            bool shouldRestart = restartVideoAfterDisplaySwitch;
            restartVideoAfterDisplaySwitch = false;
            if (type == "operation.error")
            {
                string? err = message.TryGetProperty("error", out var eEl) && eEl.ValueKind == JsonValueKind.String ? eEl.GetString() : null;
                if (remoteDisplaySwitchNotice != null)
                {
                    remoteDisplaySwitchNotice.Text = err switch
                    {
                        "access_denied" => "当前会话缺少显示权限（display）",
                        "display_unavailable" => "目标 X11 会话不可用或尚未登录",
                        "display_busy" => "另一控制端正在切换显示，请稍后再试",
                        _ => "切换远程显示失败：" + (err ?? "unknown")
                    };
                }
                if (remoteX11DisplaySwitchButton != null) remoteX11DisplaySwitchButton.IsEnabled = true;
                if (remoteMonitorSwitchButton != null) remoteMonitorSwitchButton.IsEnabled = true;
                return true;
            }
            if (remoteDisplaySwitchNotice != null) remoteDisplaySwitchNotice.Text = "已切换远程显示会话。";
            if (remoteX11DisplaySwitchButton != null) remoteX11DisplaySwitchButton.IsEnabled = true;
            if (remoteMonitorSwitchButton != null) remoteMonitorSwitchButton.IsEnabled = true;
            if (shouldRestart) _ = RestartVideoAfterDisplaySwitchAsync();
            return true;
        }
        if (id == null || !id.StartsWith("vd-res-", StringComparison.Ordinal)) return false;
        if (type is not ("display.resolution.current" or "operation.error")) return false;
        if (id != pendingResolutionId) return true;
        pendingResolutionId = null;
        displayResolutionBusy = false;

        if (type == "operation.error")
        {
            string? err = message.TryGetProperty("error", out var eEl) && eEl.ValueKind == JsonValueKind.String ? eEl.GetString() : null;
            string detail = "";
            if (message.TryGetProperty("data", out var dEl) && dEl.ValueKind == JsonValueKind.String)
            {
                try
                {
                    using var doc = JsonDocument.Parse(dEl.GetString() ?? "{}");
                    var root = doc.RootElement;
                    int cw = root.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out int wv) ? wv : 0;
                    int ch = root.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out int hv) ? hv : 0;
                    int mw = root.TryGetProperty("maxWidth", out var mwEl) && mwEl.TryGetInt32(out int mwv) ? mwv : 0;
                    int mh = root.TryGetProperty("maxHeight", out var mhEl) && mhEl.TryGetInt32(out int mhv) ? mhv : 0;
                    if (cw > 0 && ch > 0 && resolutionRemoteInfo != null)
                        resolutionRemoteInfo.Text = $"远程当前屏幕：{cw}×{ch}" + (mw > 0 && mh > 0 ? $"（主屏最大 {mw}×{mh}）" : "");
                    if (mw > 0 && mh > 0) detail = $"（主屏最高支持 {mw}×{mh}，且原厂虚拟屏未就绪）";
                }
                catch { }
            }
            if (resolutionNotice != null)
            {
                resolutionNotice.Text = err switch
                {
                    "resolution_unsupported" => "远程屏幕不支持该目标分辨率" + detail,
                    "display_busy" => "另一控制端正在调整远程分辨率，请稍后再试",
                    "access_denied" => "当前会话缺少显示权限（display）",
                    "invalid_monitor_size" => "目标分辨率不在许可范围内",
                    _ => "远程分辨率切换未完成：" + (err ?? "unknown")
                };
            }
            UpdateDisplayResolutionButtons();
            return true;
        }

        try
        {
            string raw = message.TryGetProperty("data", out var dEl) && dEl.ValueKind == JsonValueKind.String ? dEl.GetString() ?? "{}" : "{}";
            using var doc = JsonDocument.Parse(raw);
            var st = doc.RootElement;
            int w = st.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out int wv) ? wv : 0;
            int h = st.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out int hv) ? hv : 0;
            int hz = st.TryGetProperty("refreshRate", out var rEl) && rEl.TryGetInt32(out int rv) ? rv : 0;
            int ow = st.TryGetProperty("originalWidth", out var owEl) && owEl.TryGetInt32(out int owv) ? owv : 0;
            int oh = st.TryGetProperty("originalHeight", out var ohEl) && ohEl.TryGetInt32(out int ohv) ? ohv : 0;
            int mw = st.TryGetProperty("maxWidth", out var mwEl) && mwEl.TryGetInt32(out int mwv) ? mwv : 0;
            int mh = st.TryGetProperty("maxHeight", out var mhEl) && mhEl.TryGetInt32(out int mhv) ? mhv : 0;
            bool active = st.TryGetProperty("active", out var aEl) && aEl.ValueKind == JsonValueKind.True;
            bool exact = st.TryGetProperty("exact", out var xEl) && xEl.ValueKind == JsonValueKind.True;
            string source = st.TryGetProperty("source", out var sEl) && sEl.ValueKind == JsonValueKind.String ? sEl.GetString() ?? "primary" : "primary";

            displayResolutionActive = active;
            string sourceText = source switch
            {
                "virtual" => "原厂虚拟屏",
                "virtual_session" => "会话临时虚拟屏",
                _ => "远程主屏"
            };
            if (resolutionRemoteInfo != null && w > 0 && h > 0)
            {
                string maxSuffix = mw > 0 && mh > 0 ? $" · 主屏上限 {mw}×{mh}" : "";
                resolutionRemoteInfo.Text = $"远程当前屏幕：{w}×{h}" + (hz > 0 ? $" · {hz} Hz" : "") + $"（{sourceText}{maxSuffix}）";
            }
            if (resolutionNotice != null)
            {
                resolutionNotice.Text = active
                    ? (exact ? $"已精确匹配至 {w}×{h}（{sourceText}）" : $"已近邻匹配至 {w}×{h}（{sourceText}）") +
                      (ow > 0 && oh > 0 ? $"，断开后自动还原 {ow}×{oh}" : "，断开后自动还原")
                    : "当前使用远程默认分辨率；点击「匹配本机当前屏幕」即可动态同步。";
            }
        }
        catch { }
        UpdateDisplayResolutionButtons();
        return true;
    }
}
