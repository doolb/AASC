using VirtualDesktopClient.Shared;
using VirtualDesktopClient.Media;
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private sealed record WindowsPreferences(bool Dark=false,double Zoom=1,bool RelativeMouse=false,int Slot=0,bool SyncClipboard=true,int PointerRate=100,bool HideUnlocked=false,bool AutoMatchDisplay=false);
    private readonly string windowsPreferences=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","windows.json");
    private bool darkTheme,windowsToolsReady;
    private double uiZoom=1;
    private int virtualLt,virtualRt;
    private readonly Dictionary<string,(TextBlock Value,ProgressBar Bar,TextBlock Detail)> metricCards=[];
    private void InitializeWindowsTools()
    {
        foreach((string key,string label) in new[]{("cpu","CPU 占用"),("memory","物理内存"),("gpu","GPU 占用"),("vram","显存占用")}){
            TextBlock value=new(){Text="--",FontSize=22};ProgressBar bar=new(){Minimum=0,Maximum=100,Height=5,Margin=new Thickness(0,8,0,8)};TextBlock detail=new(){Text="等待数据",FontSize=12};
            StackPanel panel=new();panel.Children.Add(new TextBlock{Text=label});panel.Children.Add(value);panel.Children.Add(bar);panel.Children.Add(detail);
            Border card=new(){Child=panel,Padding=new Thickness(12),Margin=new Thickness(0,4,0,4),CornerRadius=new CornerRadius(9)};card.SetResourceReference(Border.BackgroundProperty,"ColorE8F2FF");MetricCards.Children.Add(card);metricCards[key]=(value,bar,detail);
        }
        try{if(File.Exists(windowsPreferences)){WindowsPreferences? settings=JsonSerializer.Deserialize<WindowsPreferences>(File.ReadAllText(windowsPreferences));if(settings!=null){darkTheme=settings.Dark;uiZoom=double.IsFinite(settings.Zoom)?Math.Clamp(settings.Zoom,0.75,1.5):1;relativeMouse=settings.RelativeMouse;GamepadInput.Slot=(uint)Math.Clamp(settings.Slot,0,3);syncClipboard=settings.SyncClipboard;PointerSpeed.Value=PointerMotion.Speed(settings.PointerRate);HideAfterUnlock.IsChecked=settings.HideUnlocked;autoMatchLocalScreen=settings.AutoMatchDisplay;}}}
        catch(Exception){SetStatus("Windows 偏好读取失败，使用默认设置");}
        GamepadSlot.SelectedIndex=(int)GamepadInput.Slot;RelativeMode.IsChecked=relativeMouse;AbsoluteMode.IsChecked=!relativeMouse;SyncClipboardToggle.IsChecked=syncClipboard;ApplyTheme();ApplyZoom();UpdateTextClipboardControls();windowsToolsReady=true;
        TouchPad.LostKeyboardFocus+=(_,_)=>ReleaseInput();
        AddLog("客户端就绪；F1 查看操作帮助");
    }
    private void SaveWindowsPreferences()
    {
        try{Directory.CreateDirectory(Path.GetDirectoryName(windowsPreferences)!);File.WriteAllText(windowsPreferences,JsonSerializer.Serialize(new WindowsPreferences(darkTheme,uiZoom,relativeMouse,(int)GamepadInput.Slot,syncClipboard,PointerRate,HideAfterUnlock.IsChecked==true,autoMatchLocalScreen)));}
        catch(Exception){SetStatus("无法保存 Windows 偏好");}
    }
    private void SaveMacClick(object sender,RoutedEventArgs e)
    {
        string normalized=new(Mac.Text.Where(Uri.IsHexDigit).ToArray());
        if(Mac.Text.Length>0&&(normalized.Length!=12||Mac.Text.Any(c=>!Uri.IsHexDigit(c)&&c!=':'&&c!='-'&&c!=' '))){SetStatus("请填写 12 位十六进制 MAC 地址");return;}
        if(normalized.Length==12)Mac.Text=string.Join(":",Enumerable.Range(0,6).Select(index=>normalized.Substring(index*2,2))).ToUpperInvariant();
        if(!int.TryParse(Port.Text,out int port)||port<1||port>65535){SetStatus("端口无效，未保存设备");return;}
        if(SaveDevice())SetStatus("设备地址和 MAC 已保存");
    }
    private void ThemeClick(object sender,RoutedEventArgs e){darkTheme=!darkTheme;ApplyTheme();SaveWindowsPreferences();}
    private void ApplyTheme()
    {
        Dictionary<string,string> dark=new(){["F0F4F7"]="#111827",["White"]="#1F2937",["18243B"]="#E5E7EB",["66758C"]="#B6C2D2",["6D7A90"]="#B6C2D2",["DCE3EC"]="#41516A",["E2E8F0"]="#41516A",["E8F2FF"]="#253B58"};
        foreach(string key in new[]{"F0F4F7","White","18243B","66758C","6D7A90","DCE3EC","E2E8F0","E8F2FF"})Resources["Color"+key]=new SolidColorBrush((Color)ColorConverter.ConvertFromString(darkTheme?dark[key]:key=="White"?"White":"#"+key));
        ThemeButton.Content=darkTheme?"亮色主题":"深色主题";
    }
    private void SetZoom(double value){uiZoom=Math.Clamp(value,0.75,1.5);ApplyZoom();SaveWindowsPreferences();}
    private void ApplyZoom()
    {
        // 三个列表页与工具使用同一缩放，视频仍按物理像素呈现和映射。
        foreach(FrameworkElement panel in new FrameworkElement[]{HomePanel,ForwardPanel,Drawer})
            panel.LayoutTransform=new ScaleTransform(uiZoom,uiZoom);
        LayoutWorkspace();
        ZoomLabel.Content=$"{uiZoom:P0}";
    }
    private void ZoomOutClick(object sender,RoutedEventArgs e)=>SetZoom(uiZoom-0.1);
    private void ZoomInClick(object sender,RoutedEventArgs e)=>SetZoom(uiZoom+0.1);
    private void ZoomResetClick(object sender,RoutedEventArgs e)=>SetZoom(1);
    private void SetStatus(string text){Status.Text=activePublicHost.Length==0?text:$"{activePublicHost} · {text}";AddLog(text);}
    private void AddLog(string text)
    {
        // 只记录本地操作状态，禁止把认证消息、密码框内容或原始协议包写入日志。
        if(ConnectionLog==null)return;
        ConnectionLog.Items.Add($"{DateTime.Now:HH:mm:ss} {text}");while(ConnectionLog.Items.Count>150)ConnectionLog.Items.RemoveAt(0);
        ConnectionLog.ScrollIntoView(ConnectionLog.Items[^1]);
    }
    private void UpdateTelemetry(JsonElement message)
    {
        using JsonDocument document=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}");JsonElement data=document.RootElement;
        double? Number(string key)=>data.TryGetProperty(key,out JsonElement item)&&item.ValueKind==JsonValueKind.Number&&item.TryGetDouble(out double value)&&double.IsFinite(value)?value:null;
        string Text(string key)=>data.TryGetProperty(key,out JsonElement item)&&item.ValueKind==JsonValueKind.String?item.GetString()??"--":"--";
        string Format(double? value,string suffix)=>value.HasValue?$"{value:F1}{suffix}":"--";
        double? Ratio(string used,string total)=>Number(total)>0?Number(used)*100/Number(total):null;
        void Card(string key,double? percent,string detail){(TextBlock value,ProgressBar bar,TextBlock description)=metricCards[key];value.Text=Format(percent," %");bar.Value=Math.Clamp(percent??0,0,100);description.Text=detail;}
        string Memory(string prefix)=>$"{Format(Number(prefix+"UsedBytes")/1073741824," GiB")} / {Format(Number(prefix+"TotalBytes")/1073741824," GiB")}";
        Card("cpu",Number("cpuPercent"),"功耗 "+Format(Number("cpuPowerWatts")," W"));
        Card("memory",Ratio("memoryUsedBytes","memoryTotalBytes"),Memory("memory"));
        Card("gpu",Number("gpuPercent"),Text("gpuName")+" · "+Format(Number("gpuPowerWatts")," W"));
        Card("vram",Ratio("gpuMemoryUsedBytes","gpuMemoryTotalBytes"),Memory("gpuMemory"));
        string rate=Number("videoFps") is double fps
            ? $"视频 {Format(fps," FPS")} · {Format(Number("videoKbps")," kbps")}"
            : $"{Format(Number("foregroundFps")," FPS")} · {Text("fpsStatus")}";
        string foreground=Number("videoFps")!=null&&Number("foregroundFps")!=null
            ? $"{Text("foregroundApp")} {Format(Number("foregroundFps")," FPS")}" : Text("foregroundApp");
        HostMetrics.Text=$"CPU {Format(Number("cpuPercent")," %")} · 前台 {foreground}\n{rate}";
    }
    private void GamepadSlotChanged(object sender,SelectionChangedEventArgs e)
    {
        if(GamepadSlot.SelectedIndex<0)return;
        ReleaseInput();GamepadInput.Slot=(uint)GamepadSlot.SelectedIndex;if(windowsToolsReady)SaveWindowsPreferences();
    }
    private void TriggerChanged(object sender,RoutedPropertyChangedEventArgs<double> e)
    {
        if(LeftTrigger==null||RightTrigger==null)return;
        virtualLt=(int)LeftTrigger.Value;virtualRt=(int)RightTrigger.Value;SendVirtualPad();
    }
    private async Task ConnectAuxiliaryPluginAsync(string host,int pluginPort,string account,int attempt)
    {
        if(string.IsNullOrWhiteSpace(account)||pluginPort is <1024 or >65535)return;
        var aux=CreateAuxiliaryPluginClient();
        try
        {
            await aux.ConnectAsync(host,pluginPort,account,startVideo:false);
            if(attempt!=generation||!ReferenceEquals(auxPlugin,aux)){await aux.DisposeAsync();return;}
            auxPluginReady=true;OnAuxiliaryMessage(aux.Capabilities);
        }
        catch(Exception)
        {
            if(ReferenceEquals(auxPlugin,aux)){auxPlugin=null;auxPluginReady=false;BindFusion();BindDisplayResolution();BindFiles(null);UpdateTextClipboardControls();ClipboardStatus.Text="辅助插件通道未连接，直连仅支持基础按键";}
            try{await aux.DisposeAsync();}catch(Exception){}
        }
    }
    /// <summary>在公网聚合会话内通过受控 Plugin DataChannel 建立辅助插件会话（Relay 短期签发鉴权），启用中文输入、图文剪贴板、指针模式、截图、监控与文件收发。</summary>
    private async Task ConnectTunnelAuxiliaryPluginAsync(Sessions.DirectRemoteSession directTunnel,int attempt)
    {
        int pluginPort=directTunnel.TunnelPluginPort;
        if(pluginPort is <1024 or >65535)return;
        var aux=CreateAuxiliaryPluginClient();
        try
        {
            await aux.ConnectWithRelayGrantAsync("127.0.0.1",pluginPort,directTunnel.RequestPluginGrantAsync,startVideo:false);
            if(attempt!=generation||!ReferenceEquals(auxPlugin,aux)){await aux.DisposeAsync();return;}
            auxPluginReady=true;RememberPublicHint(aux.Capabilities);OnAuxiliaryMessage(aux.Capabilities);
        }
        catch(Exception)
        {
            if(ReferenceEquals(auxPlugin,aux)){auxPlugin=null;auxPluginReady=false;BindFusion();BindDisplayResolution();BindFiles(null);UpdateTextClipboardControls();ClipboardStatus.Text="公网辅助插件未就绪（原协议画面与按键不受影响）";}
            try{await aux.DisposeAsync();}catch(Exception){}
        }
    }
    private VirtualDesktopClient.Shared.PluginSessionClient CreateAuxiliaryPluginClient()
    {
        var aux=new VirtualDesktopClient.Shared.PluginSessionClient();
        auxPlugin=aux;
        aux.Message=message=>Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(auxPlugin,aux))OnAuxiliaryMessage(message);});
        aux.Snapshot=bytes=>{var copy=bytes.ToArray();Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(auxPlugin,aux))ShowSnapshot(copy);});};
        aux.ClipboardImage=bytes=>{var copy=bytes.ToArray();Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(auxPlugin,aux))HandleRemoteClipboardImage(copy);});};
        aux.Failed=_=>Dispatcher.BeginInvoke(()=>{
            if(!ReferenceEquals(auxPlugin,aux))return;
            auxPluginReady=false;
            BindFusion();
            BindDisplayResolution();
            textInputSupported=clipboardSupported=clipboardImageSupported=false;ResetClipboardFilesState();clipboardEpoch++;clipboardImages.Reset();pendingClipboardPullId=null;BindFiles(null);UpdateTextClipboardControls();
            ClipboardStatus.Text="原协议辅助文本/剪贴板通道未连接";
        });
        return aux;
    }
    private void OnAuxiliaryMessage(JsonElement message)
    {
        try
        {
            if(TaskbarFusion.Route(fusion,message)||TryRouteDisplayResolutionMessage(message)||TryRouteClipboardFileMessage(message))return;
            switch(message.GetProperty("type").GetString())
            {
                case "session.ready":
                    if(session?.Direct==true){BindFusion(message);BindDisplayResolution(message);}
                    textInputSupported=VirtualDesktopClient.Shared.ClientUi.Capability(message,"textInput");
                    clipboardSupported=VirtualDesktopClient.Shared.ClientUi.Capability(message,"clipboard");
                    clipboardImageSupported=VirtualDesktopClient.Shared.ClientUi.Capability(message,"clipboardImage");
                    SetClipboardFileCapabilities(message);
                    if(auxPlugin?.Files is {Enabled:true} auxFiles)BindFiles(auxFiles);
                    publicSnapshotSupported=VirtualDesktopClient.Shared.ClientUi.Capability(message,"snapshot");
                    if(publicSnapshotSupported){
                        SnapshotButton.Visibility=SnapshotImage.Visibility=Visibility.Visible;
                        SnapshotButton.IsEnabled=true;
                    }
                    if(VirtualDesktopClient.Shared.ClientUi.Capability(message,"telemetry")){
                        PluginDeviceTools.Visibility=Visibility.Visible;
                        TelemetryButton.IsEnabled=true;
                    }
                    UpdateTextClipboardControls();
                    if(clipboardSupported&&syncClipboard)_=SendPluginControlAsync(new{type="clipboard.subscribe",enabled=true});
                    break;
                case "clipboard.text":HandleRemoteClipboardMessage(message);break;
                case "clipboard.accepted":ClipboardStatus.Text="已同步到宿主剪贴板";break;
                case "clipboard.image":HandleRemoteClipboardImageMeta(message);break;
                case "clipboard.image.accepted":ClipboardStatus.Text="图片已同步到宿主剪贴板";break;
                case "telemetry.sample":UpdateTelemetry(message);break;
                case "desktop.pending":Status.Text="正在获取宿主截图…";break;
                case "desktop.ready":SnapshotButton.IsEnabled=true;Status.Text="已收到宿主截图";break;
                case "config.current":
                    if(message.TryGetProperty("data",out var cfgData)&&cfgData.ValueKind==JsonValueKind.String){
                        using var cfg=JsonDocument.Parse(cfgData.GetString()??"{}");
                        if(session is Sessions.DirectRemoteSession {PublicHost.Length:>0} direct &&
                           message.TryGetProperty("scope",out var scope) && scope.GetString()=="video.nativeEncoder" &&
                           cfg.RootElement.ValueKind==JsonValueKind.Object)
                            direct.TraceStage("宿主编码器 · "+VideoDiagnostic.EncoderSummary(cfg.RootElement));
                        if(cfg.RootElement.TryGetProperty("absolutePointerMode",out var ptrMode)&&ptrMode.ValueKind==JsonValueKind.String)
                            ApplyAuthoritativePointerMode(ptrMode.GetString());
                    }
                    break;
                case "operation.error":ClipboardStatus.Text="操作失败："+(message.TryGetProperty("error",out var err)?err.GetString():"");break;
            }
        }
        catch(Exception){}
    }
    private async Task SendPluginControlAsync(object payload)
    {
        if(!AllowInput&&ClientUi.IsInput(payload))return;
        try
        {
            if(session!=null&&!session.Direct){if(sessionReady)await session.SendAsync(payload);return;}
            if(auxPlugin!=null&&auxPluginReady)await auxPlugin.SendAsync(payload);
        }
        catch(Exception ex){ClipboardStatus.Text="发送失败："+ex.GetBaseException().Message;}
    }
    private async Task SendPluginBinaryAsync(byte kind,ReadOnlyMemory<byte> payload)
    {
        try
        {
            if(session!=null&&!session.Direct){if(sessionReady)await session.SendBinaryAsync(kind,payload);return;}
            if(auxPlugin!=null&&auxPluginReady)await auxPlugin.SendBinaryAsync(kind,payload);
        }
        catch(Exception ex){ClipboardStatus.Text="图片发送失败："+ex.GetBaseException().Message;}
    }
    private void UpdateTextClipboardControls()
    {
        if(SendTextButton==null)return;
        SendTextButton.IsEnabled=textInputSupported&&inputEnabled;
        PullClipboardButton.IsEnabled=PushClipboardButton.IsEnabled=SyncClipboardToggle.IsEnabled=clipboardSupported;
        if(PullClipboardImageButton!=null)PullClipboardImageButton.IsEnabled=clipboardImageSupported;
        if(PushClipboardImageButton!=null)PushClipboardImageButton.IsEnabled=clipboardImageSupported;
        if(PullClipboardFilesButton!=null)PullClipboardFilesButton.IsEnabled=clipboardFileRead;
        if(PushClipboardFilesButton!=null)PushClipboardFilesButton.IsEnabled=clipboardFileWrite;
        if(!textInputSupported&&!clipboardSupported)
            ClipboardStatus.Text=session==null?"等待连接宿主文本与剪贴板能力":(session.Direct?"等待辅助插件认证…":"当前宿主版本不支持中文与剪贴板");
        else ClipboardStatus.Text=clipboardFilesSupported?"中文输入、图文及 <32 MiB 文件剪贴板已就绪":clipboardImageSupported?"中文输入、文本与图片剪贴板已就绪":"中文输入转发与剪贴板已就绪";
    }
    private bool textBoxComposing, isClearingTextInputBox;

    private async void SendTextClick(object sender,RoutedEventArgs e)
    {
        if(!AllowInput||!textInputSupported||string.IsNullOrEmpty(TextInputBox.Text))return;
        string text=TextInputBox.Text;
        await SendPluginControlAsync(new{type="input.send",kind="TextInput",data=text});
        if(ImeLiveToggle?.IsChecked==true)ClearTextInputBox();
    }
    private async void TextInputBoxChanged(object sender,TextChangedEventArgs e)
    {
        if(isClearingTextInputBox||textBoxComposing||ImeLiveToggle?.IsChecked!=true)return;
        if(!AllowInput||!textInputSupported||string.IsNullOrEmpty(TextInputBox.Text))return;
        string text=TextInputBox.Text;
        ClearTextInputBox();
        await SendPluginControlAsync(new{type="input.send",kind="TextInput",data=text});
    }
    private async void TextInputBoxPreviewKeyDown(object sender,KeyEventArgs e)
    {
        if(textBoxComposing||ImeLiveToggle?.IsChecked!=true||!AllowInput||session==null)return;
        if(e.Key==Key.Return&&Keyboard.Modifiers!=ModifierKeys.Shift)
        {
            e.Handled=true;
            if(!string.IsNullOrEmpty(TextInputBox.Text)&&textInputSupported)
            {
                string text=TextInputBox.Text;ClearTextInputBox();
                await SendPluginControlAsync(new{type="input.send",kind="TextInput",data=text});
            }
            else { await PulseComputerKey("ENTER"); }
        }
        else if(e.Key==Key.Back&&string.IsNullOrEmpty(TextInputBox.Text))
        {
            e.Handled=true;
            await PulseComputerKey("BACKSPACE");
        }
    }
    private void ClearTextInputBox()
    {
        isClearingTextInputBox=true;
        try { TextInputBox.Clear(); }
        finally { isClearingTextInputBox=false; }
    }
    private async void PullClipboardClick(object sender,RoutedEventArgs e)
    {
        if(!clipboardSupported)return;
        string id=Guid.NewGuid().ToString("N");pendingClipboardPullId=id;
        await SendPluginControlAsync(new{type="clipboard.get",id});
    }
    private async void PushClipboardClick(object sender,RoutedEventArgs e)
    {
        if(!clipboardSupported)return;
        string text=!string.IsNullOrEmpty(TextInputBox.Text)?TextInputBox.Text:(TryGetLocalClipboardText()??"");
        if(text.Length==0){ClipboardStatus.Text="没有可发送的文本或剪贴板为空";return;}
        lastSyncedClipboardText=text;
        await SendPluginControlAsync(new{type="clipboard.set",id=Guid.NewGuid().ToString("N"),data=text});
    }
    private async void PullClipboardImageClick(object sender,RoutedEventArgs e)
    {
        if(!clipboardImageSupported)return;
        await SendPluginControlAsync(new{type="clipboard.image.get",id=clipboardImages.Begin()});
    }
    private async void PushClipboardImageClick(object sender,RoutedEventArgs e)
    {
        if(!clipboardImageSupported)return;
        byte[]? png=TryGetLocalClipboardImagePng(out string? error);
        if(png==null){ClipboardStatus.Text=error??"本机剪贴板没有图片";return;}
        lastSyncedClipboardImageHash=HashBytes(png);
        ClipboardStatus.Text=$"正在发送图片到宿主（{Math.Max(1,png.Length/1024)} KB）…";
        await SendPluginBinaryAsync(4,png);
    }
    private async void SyncClipboardClick(object sender,RoutedEventArgs e)
    {
        clipboardEpoch++;clipboardImages.Reset();pendingClipboardPullId=null;
        syncClipboard=SyncClipboardToggle.IsChecked==true;
        if(windowsToolsReady)SaveWindowsPreferences();
        if(clipboardSupported)await SendPluginControlAsync(new{type="clipboard.subscribe",enabled=syncClipboard});
    }
    private void HandleRemoteClipboardMessage(JsonElement message)
    {
        if(SuppressClipboardForSmallWindow)return;
        string text=message.TryGetProperty("data",out var value)?value.GetString()??"":"";
        string? id=message.TryGetProperty("id",out var replyId)?replyId.GetString():null;
        bool manual=id!=null&&id==pendingClipboardPullId;
        if(!clipboardSupported||(!manual&&(!syncClipboard||!string.IsNullOrEmpty(id)))||text.Length>262144)return;
        if(manual)pendingClipboardPullId=null;
        if(!manual&&text==lastSyncedClipboardText)return;
        lastSyncedClipboardText=text;
        if(manual){
            // 读取宿主剪贴板只填预览，避免 TextChanged 走实时输入又发回宿主。
            isClearingTextInputBox=true;
            try{TextInputBox.Text=text;}finally{isClearingTextInputBox=false;}
        }
        if((syncClipboard||manual)&&text.Length>0)SetLocalClipboardText(text);
        ClipboardStatus.Text=text.Length==0?"宿主剪贴板为空":$"已获取宿主剪贴板（{text.Length} 字）";
    }
    private void HandleRemoteClipboardImageMeta(JsonElement message)
    {
        if(SuppressClipboardForSmallWindow||!clipboardImageSupported)return;
        int size=clipboardImages.Announce(message,syncClipboard);
        if(size==0)ClipboardStatus.Text="宿主剪贴板暂无图片";
        else if(size>0)ClipboardStatus.Text=$"正在接收宿主图片（{Math.Max(1,size/1024)} KB）…";
    }
    private void HandleRemoteClipboardImage(byte[] png)
    {
        if(SuppressClipboardForSmallWindow||!clipboardImageSupported||!clipboardImages.Take(png,syncClipboard,out bool manual))return;
        string hash=HashBytes(png);
        if(!manual&&hash==lastSyncedClipboardImageHash)return;
        lastSyncedClipboardImageHash=hash;
        if(syncClipboard||manual)
        {
            if(SetLocalClipboardImagePng(png))
                ClipboardStatus.Text=$"已同步宿主图片剪贴板（{Math.Max(1,png.Length/1024)} KB）";
            else ClipboardStatus.Text="写入本机图片剪贴板失败";
        }
    }
    private int clipboardEpoch;
    private nint WindowClipboardHook(nint hwnd,int msg,nint wParam,nint lParam,ref bool handled)
    {
        if(!SuppressClipboardForSmallWindow&&msg==0x031D&&syncClipboard&&clipboardSupported&&!isWritingLocalClipboard)
        {
            uint seq=GetClipboardSequenceNumber();
            if(seq!=0&&seq==lastWrittenLocalClipboardSeq)return nint.Zero;
            // WM_CLIPBOARDUPDATE 排队期间可能刚好切换设备、丢失辅助通道或关闭后重开订阅。
            var owner=session;
            var auxiliary=auxPlugin;
            int stamp=clipboardEpoch;
            Dispatcher.BeginInvoke(()=>{
                if(stamp==clipboardEpoch&&ReferenceEquals(owner,session)&&ReferenceEquals(auxiliary,auxPlugin))
                    SyncLocalClipboardToHost();
            });
        }
        return nint.Zero;
    }
    private void SyncLocalClipboardToHost()
    {
        if(SuppressClipboardForSmallWindow||!syncClipboard||!clipboardSupported||isWritingLocalClipboard)return;
        uint seq=GetClipboardSequenceNumber();
        if(seq!=0&&seq==lastWrittenLocalClipboardSeq)return;
        string? local=TryGetLocalClipboardText();
        if(!string.IsNullOrEmpty(local))
        {
            if(local==lastSyncedClipboardText||local.Length>262144||ClipboardImageTransfer.PrivateInvite(local))return;
            lastSyncedClipboardText=local;
            _=SendPluginControlAsync(new{type="clipboard.set",data=local});
            return;
        }
        if(!clipboardImageSupported)return;
        byte[]? png=TryGetLocalClipboardImagePng(out _);
        if(png==null)return;
        string hash=HashBytes(png);
        if(hash==lastSyncedClipboardImageHash)return;
        lastSyncedClipboardImageHash=hash;
        ClipboardStatus.Text=$"正在同步本机图片到宿主（{Math.Max(1,png.Length/1024)} KB）…";
        _=SendPluginBinaryAsync(4,png);
    }
    private static string HashBytes(byte[] bytes)=>Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes));
    private static byte[]? TryGetLocalClipboardImagePng(out string? error)
    {
        error=null;
        for(int attempt=0;attempt<5;attempt++)
        {
            try
            {
                // 优先直接读取 Windows 剪贴板中的原生 "PNG" 注册格式：避免 WPF Clipboard.GetImage() 丢失透明通道、32-bit DIB 错乱或重编码膨胀。
                System.Windows.Media.Imaging.BitmapSource? image=null;
                if(Clipboard.ContainsData("PNG"))
                {
                    object? raw=Clipboard.GetData("PNG");
                    byte[]? pngBytes=raw switch
                    {
                        MemoryStream stream=>stream.ToArray(),
                        byte[] arr=>arr,
                        _=>null
                    };
                    if(pngBytes!=null&&pngBytes.Length>0)
                    {
                        if(pngBytes.Length>ClipboardImageTransfer.Limit){error="图片超过 8 MiB 上限";return null;}
                        if(ClipboardImageTransfer.HostCompatible(pngBytes))return pngBytes;
                        if(ClipboardImageTransfer.ValidHeader(pngBytes))
                        {
                            using var rawPng=new MemoryStream(pngBytes,false);
                            var decoder=new System.Windows.Media.Imaging.PngBitmapDecoder(rawPng,
                                System.Windows.Media.Imaging.BitmapCreateOptions.PreservePixelFormat,
                                System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
                            image=decoder.Frames[0];
                        }
                    }
                }
                if(image==null&&Clipboard.ContainsImage())image=Clipboard.GetImage();
                if(image==null)return null;
                // 统一规范为 8-bit 像素格式，避免高 bitDepth/非标格式被宿主 ClipboardImageCodec 拒绝。
                System.Windows.Media.Imaging.BitmapSource source=image;
                if(image.PixelWidth>8192||image.PixelHeight>8192){error="图片边长超过 8192";return null;}
                if(image.Format!=PixelFormats.Bgra32)
                    source=new System.Windows.Media.Imaging.FormatConvertedBitmap(image,PixelFormats.Bgra32,null,0);
                var encoder=new System.Windows.Media.Imaging.PngBitmapEncoder();
                encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(source));
                using var ms=new MemoryStream();
                encoder.Save(ms);
                if(ms.Length>ClipboardImageTransfer.Limit){error="图片超过 8 MiB 上限";return null;}
                return ms.ToArray();
            }
            catch(System.Runtime.InteropServices.COMException){System.Threading.Thread.Sleep(10);}
            catch(Exception ex){error="读取本机图片失败："+ex.Message;return null;}
        }
        return null;
    }
    private bool SetLocalClipboardImagePng(byte[] png)
    {
        isWritingLocalClipboard=true;
        try
        {
            using var ms=new MemoryStream(png,false);
            var decoder=new System.Windows.Media.Imaging.PngBitmapDecoder(ms,System.Windows.Media.Imaging.BitmapCreateOptions.PreservePixelFormat,System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
            if(decoder.Frames.Count==0)return false;
            var frame=decoder.Frames[0];
            frame.Freeze();
            for(int attempt=0;attempt<5;attempt++)
            {
                try
                {
                    var data=new DataObject();
                    data.SetImage(frame);
                    data.SetData("PNG",new MemoryStream(png,false));
                    Clipboard.SetDataObject(data,true);
                    lastWrittenLocalClipboardSeq=GetClipboardSequenceNumber();
                    return true;
                }
                catch(System.Runtime.InteropServices.COMException){System.Threading.Thread.Sleep(10);}
                catch(Exception){return false;}
            }
            return false;
        }
        catch(Exception){return false;}
        finally{isWritingLocalClipboard=false;}
    }
    private static string? TryGetLocalClipboardText()
    {
        for(int attempt=0;attempt<5;attempt++)
        {
            try{return Clipboard.ContainsText()?Clipboard.GetText():null;}
            catch(System.Runtime.InteropServices.COMException){System.Threading.Thread.Sleep(10);}
            catch(Exception){return null;}
        }
        return null;
    }
    private void SetLocalClipboardText(string text)
    {
        isWritingLocalClipboard=true;
        try
        {
            for(int attempt=0;attempt<5;attempt++)
            {
                try{Clipboard.SetText(text);lastWrittenLocalClipboardSeq=GetClipboardSequenceNumber();return;}
                catch(System.Runtime.InteropServices.COMException){System.Threading.Thread.Sleep(10);}
                catch(Exception){return;}
            }
        }
        finally{isWritingLocalClipboard=false;}
    }
}
