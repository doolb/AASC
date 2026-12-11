using System.IO;
using System.Security.Cryptography.X509Certificates;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using NAudio.Wave;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;
using VirtualDesktopClient.Sessions;

namespace VirtualDesktopClient;

// 设备页、控制中心与播放器分开处理；界面状态不改变宿主媒体协议。
public partial class NativeVideoWindow
{
    private bool videoSupported,drawerOpen,mediaPending;
    private int virtualButtons,virtualLx,virtualLy,virtualRx,virtualRy;
    private Point? padPosition;
    private readonly string preferences=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","device.json");
    private sealed record WpfDevice(string Address,int Port,string Mac,string Account="",string Mode="plugin",string Transport="auto");
    private string requestedTransport="auto";
    private bool IsDirectMode=>ConnectionMode.SelectedIndex is 1 or 2;
    private bool IsTunnelMode=>ConnectionMode.SelectedIndex==2;
    private bool IsReverseRelayMode=>IsTunnelMode&&TunnelReverseRelay.IsChecked==true;
    private void ConnectionModeChanged(object sender,SelectionChangedEventArgs e){if(Account!=null)UpdateConnectionMode();}
    private void UpdateConnectionMode()
    {
        bool direct=IsDirectMode;
        EncodingPanel.Visibility=direct?Visibility.Collapsed:Visibility.Visible;
        PluginFields.Visibility=direct?Visibility.Collapsed:Visibility.Visible;
        DirectFields.Visibility=direct?Visibility.Visible:Visibility.Collapsed;
        TunnelFields.Visibility=IsTunnelMode?Visibility.Visible:Visibility.Collapsed;
        PluginDeviceTools.Visibility=SnapshotButton.Visibility=SnapshotImage.Visibility=direct?Visibility.Collapsed:Visibility.Visible;
        ConnectButton.Content=direct?"连接原协议画面与控制":"连接音频与控制";
        ConnectionHint.Text=IsTunnelMode?"使用已授权设备证书连接 UDP 聚合网关；证书密码仅用于当前会话。":direct?"直接连接 Streamer；原协议 Compute 开关在插件连接的宿主编码设置中保存，重连生效。":"本机回环连接免令牌；令牌仅用于当前会话。";
    }
    private RemoteSession CreateRemoteSession(IPAddress address)
    {
        if(!IsDirectMode)return new PluginRemoteSession();
        if(!IsTunnelMode)return new DirectRemoteSession();
        if(!int.TryParse(TunnelPort.Text.Trim(),out int port)||port<1024||port>65535)throw new ArgumentException("请输入有效的聚合网关端口");
        Uri? relay=string.IsNullOrWhiteSpace(TunnelRelayUrl.Text)?null:new Uri(TunnelRelayUrl.Text.Trim());
        string gatewayHost=address.ToString();
        if(IsReverseRelayMode){
            if(relay==null)throw new ArgumentException("反向 Relay 需要目录 WSS 地址");
            gatewayHost=TunnelGatewayName.Text.Trim();
            if(Uri.CheckHostName(gatewayHost)==UriHostNameType.Unknown)throw new ArgumentException("请输入网关证书中的有效 DNS 名称或 IP 地址");
            string hostId=TunnelHostId.Text.Trim().Replace(":","",StringComparison.Ordinal);
            if(hostId.Length!=64||!hostId.All(Uri.IsHexDigit))throw new ArgumentException("请输入宿主设备证书 SHA-256 指纹");
        }
        X509Certificate2? certificate=null;
        try {
            certificate=X509CertificateLoader.LoadPkcs12FromFile(TunnelPfx.Text.Trim(),TunnelPfxPassword.Password,X509KeyStorageFlags.EphemeralKeySet);
            var options=new OriginalTunnelOptions(new UriBuilder("wss",gatewayHost,port,"/original").Uri,TunnelFingerprint.Text.Trim(),certificate,relay,TunnelRelayFingerprint.Text.Trim(),TunnelHostId.Text.Trim(),TunnelStun.Text.Trim(),IsReverseRelayMode);
            var session=new DirectRemoteSession(options);certificate=null;return session;
        } finally {TunnelPfxPassword.Clear();certificate?.Dispose();}
    }
    private void LoadDevice()
    {
        try { if(File.Exists(preferences)){var device=JsonSerializer.Deserialize<WpfDevice>(File.ReadAllText(preferences));if(device!=null){Address.Text=device.Address;Port.Text=device.Port.ToString();Mac.Text=device.Mac;Account.Text=device.Account;ConnectionMode.SelectedIndex=device.Mode switch {"direct"=>1,"tunnel"=>2,_=>0};requestedTransport=VideoTransport.Normalize(device.Transport);}} }
        catch(Exception){Status.Text="本地设备记录不可用，请重新填写地址";}
    }
    private bool SaveDevice()
    {
        if(probeReport!=null)return true; // 自动探针的临时地址和账号不能覆盖用户设备偏好。
        try { Directory.CreateDirectory(Path.GetDirectoryName(preferences)!);File.WriteAllText(preferences,JsonSerializer.Serialize(new WpfDevice(Address.Text,int.Parse(Port.Text),Mac.Text,Account.Text.Trim(),IsTunnelMode?"tunnel":IsDirectMode?"direct":"plugin",requestedTransport)));return true; }
        catch(Exception){Status.Text="本地设备记录未能保存";return false;}
    }
    private void OnMessage(JsonElement message)
    {
        try {
            if(videoOptions.Receive(message))return;
            switch(message.GetProperty("type").GetString()) {
                case "session.ready":
                    videoSupported=ClientUi.Capability(message,"video")||ClientUi.Capability(message,"webrtc");VideoStartButton.IsEnabled=videoSupported;
                    AudioButton.IsEnabled=AudioEnabled.IsEnabled=ClientUi.Capability(message,"audio");
                    SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;TelemetryButton.IsEnabled=ClientUi.Capability(message,"telemetry");
                    AutoSleep.IsEnabled=SleepButton.IsEnabled=ClientUi.Capability(message,"power");
                    if(session?.Direct!=true){
                        textInputSupported=ClientUi.Capability(message,"textInput");clipboardSupported=ClientUi.Capability(message,"clipboard");clipboardImageSupported=ClientUi.Capability(message,"clipboardImage");
                        UpdateTextClipboardControls();
                        if(clipboardSupported&&syncClipboard)Send(new{type="clipboard.subscribe",enabled=true});
                    }
                    break;
                case "clipboard.text":HandleRemoteClipboardMessage(message);break;
                case "clipboard.accepted":ClipboardStatus.Text="已同步到宿主剪贴板";break;
                case "clipboard.image":HandleRemoteClipboardImageMeta(message);break;
                case "clipboard.image.accepted":ClipboardStatus.Text="图片已同步到宿主剪贴板";break;
                case "video.stats":EncodingStats.Text=VideoOptionsState.Statistics(message);break;
                case "config.current":
                    if(!videoOptions.Busy)RenderVideoOptions();
                    using(var config=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}")) {
                        if(config.RootElement.TryGetProperty("autoSleep",out var enabled))AutoSleep.IsChecked=enabled.GetBoolean();
                        if(config.RootElement.TryGetProperty("absolutePointerMode",out var ptrMode)&&ptrMode.ValueKind==JsonValueKind.String)
                            ApplyAuthoritativePointerMode(ptrMode.GetString());
                        if(config.RootElement.TryGetProperty("stunServer",out var stun)&&stun.ValueKind==JsonValueKind.String) {
                            StunSettings.IsEnabled=session?.Direct==false;
                            StunAddress.Text=stun.GetString()??"";
                            MediaUdpPort.IsEnabled=config.RootElement.TryGetProperty("mediaUdpPort",out var udpPort)&&udpPort.TryGetInt32(out int udpValue);
                            if(MediaUdpPort.IsEnabled)MediaUdpPort.Text=udpPort.GetInt32().ToString();
                            StunNotice.Text="宿主权威配置已同步，新的视频会话生效";
                        }
                    }
                    break;
                case "telemetry.sample":UpdateTelemetry(message);break;
                case "desktop.ready":mediaPending=false;SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;VideoStartButton.IsEnabled=playback==null&&videoSupported;Status.Text="已收到宿主截图";break;
                case "video.ready":mediaPending=false;SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;break;
                case "operation.error":
                    if(message.TryGetProperty("id",out var operationId)&&operationId.GetString()?.StartsWith("network-ice-",StringComparison.Ordinal)==true)
                        StunNotice.Text="STUN 配置失败："+(message.TryGetProperty("error",out var reason)?reason.GetString():"未知错误");
                    mediaPending=false;SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;VideoStartButton.IsEnabled=playback==null&&videoSupported;if(playback!=null&&playback.Frames==0)_=StopPlaybackAsync();break;
                case "power.accepted":Status.Text="宿主已接受睡眠请求";break;
                case "desktop.pending":Status.Text="正在获取宿主截图…";break;
            }
        }catch(Exception){Status.Text="无法读取宿主状态";}
    }
    private async void SaveStunClick(object sender,RoutedEventArgs e)
    {
        try {
            if(session==null||session.Direct||!StunSettings.IsEnabled)return;
            if(MediaUdpPort.IsEnabled && (!int.TryParse(MediaUdpPort.Text.Trim(),out int port) || (port!=0 && (port<1024 || port>65534 || (port&1)!=0)))) {StunNotice.Text="UDP 端口必须为 0 或 1024–65534 的偶数";return;}
            StunNotice.Text="正在等待宿主确认配置…";
            await session.SendAsync(new{type="config.set",scope="network.ice",id="network-ice-"+Guid.NewGuid().ToString("N"),stunServer=StunAddress.Text.Trim(),mediaUdpPort=MediaUdpPort.IsEnabled?int.Parse(MediaUdpPort.Text.Trim()):(int?)null});
        } catch(Exception error) {StunNotice.Text="STUN 配置发送失败："+error.Message;}
    }
    private async void LoadRelayDevicesClick(object sender,RoutedEventArgs e)
    {
        try {
            RelayLoadButton.IsEnabled=false;RelayNotice.Text="正在验证设备目录证书…";
            using var certificate=X509CertificateLoader.LoadPkcs12FromFile(RelayPfx.Text.Trim(),RelayPfxPassword.Password,X509KeyStorageFlags.EphemeralKeySet);
            var devices=await RelayDirectoryClient.ListAsync(new Uri(RelayUrl.Text.Trim()),RelayFingerprint.Text,certificate,CancellationToken.None);
            RelayDevices.ItemsSource=devices.Where(device=>device.Role=="host").ToArray();
            RelayNotice.Text=$"已取得 {RelayDevices.Items.Count} 台授权可见设备；连接仍使用宿主原有认证";
        } catch(Exception error) {RelayNotice.Text="设备目录查询失败："+error.GetBaseException().Message;}
        finally {RelayPfxPassword.Clear();RelayLoadButton.IsEnabled=true;}
    }
    private void UseRelayDeviceClick(object sender,RoutedEventArgs e)
    {
        if(RelayDevices.SelectedItem is not RelayDevice device || device.Endpoint is not { } endpoint) {RelayNotice.Text="请选择有局域网地址的在线设备";return;}
        if(!device.Online){RelayNotice.Text="设备目录未报告该设备在线";return;}
        if(!IPAddress.TryParse(endpoint.Address,out var ip)||ip.AddressFamily!=AddressFamily.InterNetwork||IPAddress.IsLoopback(ip)||endpoint.Port<1||endpoint.Port>65535){RelayNotice.Text="设备目录返回的候选地址无效";return;}
        byte[] address=ip.GetAddressBytes();
        if(!(address[0]==10 || (address[0]==172&&address[1]>=16&&address[1]<=31) || (address[0]==192&&address[1]==168) || (address[0]==169&&address[1]==254))){RelayNotice.Text="设备目录未返回内网候选地址";return;}
        Address.Text=endpoint.Address;Port.Text=endpoint.Port.ToString();ConnectionMode.SelectedIndex=0;
        RelayNotice.Text="已填入候选地址，请使用宿主令牌单独认证；目录尚未验证宿主身份";
    }
    private void ShowSnapshot(byte[] bytes)
    {
        try { using var stream=new MemoryStream(bytes);var image=new BitmapImage();image.BeginInit();image.CacheOption=BitmapCacheOption.OnLoad;image.StreamSource=stream;image.EndInit();image.Freeze();SnapshotImage.Source=image;if(playback!=null)SnapshotButton.IsEnabled=true;System.Windows.Automation.AutomationProperties.SetName(SnapshotImage,$"宿主截图 {image.PixelWidth}×{image.PixelHeight}"); }
        catch(Exception){Status.Text="截图格式不可用";}
    }
    // 卡片表示认证后的当前设备；媒体清理尚未结束时也应立即隐藏离线卡片。
    private void SetDeviceConnected(bool connected)
    {
        RemoteDeviceCard.Visibility=connected?Visibility.Visible:Visibility.Collapsed;
        DeviceCardColumn.Width=connected?new GridLength(1,GridUnitType.Star):new GridLength(0);
        DeviceCardGap.Width=new GridLength(connected?24:0);
    }
    private void ShowWorkspace(){HomePanel.Visibility=Visibility.Collapsed;WorkspacePanel.Visibility=Visibility.Visible;Navigation.Visibility=PageHeader.Visibility=Visibility.Collapsed;NavigationColumn.Width=new GridLength(0);ToolEntry.Visibility=Visibility.Visible;PageTitle.Text="远控工作台";}
    private void HomeClick(object sender,RoutedEventArgs e){SetDrawer(false);HomePanel.Visibility=Visibility.Visible;WorkspacePanel.Visibility=Visibility.Collapsed;Navigation.Visibility=PageHeader.Visibility=Visibility.Visible;NavigationColumn.Width=new GridLength(164);ToolEntry.Visibility=Visibility.Collapsed;PageTitle.Text="我的设备";}
    private void WorkspaceClick(object sender,RoutedEventArgs e)=>ShowWorkspace();
    private void CenterClick(object sender,RoutedEventArgs e){ShowWorkspace();SetDrawer(!drawerOpen);}
    private void SetDrawer(bool open){ReleaseInput();drawerOpen=open;Drawer.Visibility=open?Visibility.Visible:Visibility.Collapsed;ApplyZoom();}
    private void ToolClick(object sender,RoutedEventArgs e)
    {
        ReleaseInput();string tool=(string)((Button)sender).Tag;
        foreach(var pair in new[]{("media",MediaTools),("input",InputTools),("gamepad",GamepadTools),("device",DeviceTools)})pair.Item2.Visibility=pair.Item1==tool?Visibility.Visible:Visibility.Collapsed;
    }
    private void FullscreenClick(object sender,RoutedEventArgs e)
    {
        bool full=WindowStyle!=WindowStyle.None;WindowStyle=full?WindowStyle.None:WindowStyle.SingleBorderWindow;WindowState=full?WindowState.Maximized:WindowState.Normal;
    }
    private async void VideoStartClick(object sender,RoutedEventArgs e){try{await StartVideoAsync();}catch(Exception error){Fail(error);}}
    private async Task StartVideoAsync()
    {
        if(session==null||playback!=null||mediaPending||!videoSupported)return;
        string selected=probeReport!=null?VideoTransport.Normalize(Environment.GetEnvironmentVariable("VD_PROBE_TRANSPORT")??"fmp4"):requestedTransport;
        string transport=session.Direct?"direct":VideoTransport.Resolve(selected,ClientUi.Capability(session.Capabilities,"webrtc"),ClientUi.Capability(session.Capabilities,"video"));
        ShowWorkspace();VideoContainer.Visibility=Visibility.Visible;VideoContainer.UpdateLayout();playback=new NativePlayback(video.VideoHandle);int attempt=generation;playback.Failed=error=>Fail(error,attempt);
        if(AudioEnabled.IsChecked==true)StartSound();
        VideoPlaceholder.Visibility=Visibility.Collapsed;VideoContainer.Visibility=Visibility.Visible;
        mediaPending=true;SnapshotButton.IsEnabled=false;VideoStartButton.IsEnabled=false;VideoStopButton.IsEnabled=true;
        metricsTime=Environment.TickCount64;previousFrames=previousGeneratedFrames=previousBytes=0;probeDeadline=DateTime.UtcNow.AddSeconds(probeSeconds>0?probeSeconds:35);
        await session.StartMediaAsync(transport,probeReport!=null?Environment.GetEnvironmentVariable("VD_PROBE_SOURCE"):null);
        TransportStatus.Text="当前："+VideoTransport.Label(transport);mediaPending=false;SnapshotButton.IsEnabled=!session.Direct;
    }
    private async void VideoStopClick(object sender,RoutedEventArgs e)
    {
        try{if(session?.Direct==true){await DisconnectAsync();return;}ReleaseInput();VideoStartButton.IsEnabled=false;if(session!=null)await session.StopMediaAsync();await StopPlaybackAsync();Status.Text="视频已停止，音频与控制连接仍可使用";}
        catch(Exception error){Fail(error);}
    }
    private async Task StopPlaybackAsync()
    {
        await StopEnhancementAsync();if(enhancementStarting!=null)await enhancementStarting;
        var active=playback;playback=null;active?.Cancel();if(active!=null)await Task.Run(active.Dispose);
        mediaPending=false;TransportStatus.Text="当前：尚未开始";StopSound();VideoContainer.Visibility=Visibility.Hidden;VideoPlaceholder.Visibility=Visibility.Visible;
        VideoStartButton.IsEnabled=session!=null&&videoSupported;VideoStopButton.IsEnabled=false;
    }
    private void StartSound()
    {
        if(soundOutput!=null)return;
        try { sound=new BufferedWaveProvider(new WaveFormat(48000,16,2)){BufferDuration=TimeSpan.FromMilliseconds(200),DiscardOnBufferOverflow=true};soundOutput=new WaveOutEvent{DesiredLatency=60,NumberOfBuffers=3};soundOutput.Init(sound);soundOutput.Play();AudioButton.Content="静音"; }
        catch(Exception){StopSound();Status.Text="本机声音不可用";}
    }
    private void StopSound(){sound=null;soundOutput?.Stop();soundOutput?.Dispose();soundOutput=null;AudioButton.Content="播放声音";}
    private void AudioStartClick(object sender,RoutedEventArgs e){AudioEnabled.IsChecked=soundOutput==null;AudioClick(sender,e);}
    private void AudioClick(object sender,RoutedEventArgs e)
    {
        if(session==null)return;
        if(AudioEnabled.IsChecked==true){StartSound();if(playback==null)Send(new{type="audio.start"});}
        else{StopSound();if(playback==null)Send(new{type="audio.stop"});}
    }
    private void SnapshotClick(object sender,RoutedEventArgs e)
    {
        if(session==null||mediaPending)return;
        SnapshotButton.IsEnabled=false;if(playback==null){mediaPending=true;VideoStartButton.IsEnabled=false;}
        Send(new{type="desktop.snapshot",id=Guid.NewGuid().ToString("N")});
    }
    private void TelemetryClick(object sender,RoutedEventArgs e)=>Send(new{type="telemetry.start"});
    private void AutoSleepClick(object sender,RoutedEventArgs e)
    {
        bool requested=AutoSleep.IsChecked==true;AutoSleep.IsChecked=!requested;
        Send(new{type="config.set",autoSleep=requested});
    }
    private void SleepClick(object sender,RoutedEventArgs e)
    {
        ReleaseInput();if(MessageBox.Show(this,"让宿主电脑进入睡眠？","宿主睡眠",MessageBoxButton.YesNo,MessageBoxImage.Question)==MessageBoxResult.Yes)Send(new{type="power.sleep"});
    }
    private async void WakeClick(object sender,RoutedEventArgs e)
    {
        try{await WakeOnLan.SendAsync(Mac.Text);SaveDevice();Status.Text="唤醒包已发送，设备启动后再连接";}catch(Exception error){Status.Text=error.Message;}
    }
    private void ReleaseClick(object sender,RoutedEventArgs e)=>ReleaseInput();
    private async void MouseClick(object sender,RoutedEventArgs e)
    {
        if(!inputEnabled)return;int code=int.Parse((string)((Button)sender).Tag);Send(new{type="input.send",kind="MouseDown",code});await Task.Delay(70);Send(new{type="input.send",kind="MouseUp",code});
    }
    private void PadMove(object sender,MouseEventArgs e)
    {
        if(!inputEnabled)return;var point=e.GetPosition(TouchPad);if(padPosition is {} previous&&e.LeftButton==MouseButtonState.Pressed)Send(new{type="input.send",kind="MouseRelative",x=point.X-previous.X,y=point.Y-previous.Y});padPosition=point;
    }
    private void PadDown(object sender,MouseButtonEventArgs e){if(!inputEnabled)return;TouchPad.Focus();padPosition=e.GetPosition(TouchPad);TouchPad.CaptureMouse();e.Handled=true;}
    private void PadUp(object sender,MouseButtonEventArgs e){TouchPad.ReleaseMouseCapture();padPosition=null;e.Handled=true;}
    private void PadWheel(object sender,MouseWheelEventArgs e){if(!inputEnabled)return;float scaled=ScaleWheelDelta(e.Delta);if(scaled!=0)Send(new{type="input.send",kind="Scroll",y=scaled});e.Handled=true;}
    private void BuildInputTools()
    {
        foreach(var key in ClientUi.Keys){var button=new Button{Content=key.Label,MinWidth=48,Padding=new Thickness(9,8,9,8)};Hold(button,()=>{if(inputEnabled)Send(new{type="input.send",kind="KeyDown",code=key.VirtualKey});},()=>Send(new{type="input.send",kind="KeyUp",code=key.VirtualKey}),repeat:!IsModifierVirtualKey(key.VirtualKey));ShortcutKeys.Children.Add(button);}
        foreach(var key in ClientUi.PadButtons){var button=new Button{Content=key.Label,MinWidth=48,Padding=new Thickness(9,8,9,8)};Hold(button,()=>{virtualButtons|=key.Bit;SendVirtualPad();},()=>{virtualButtons&=~key.Bit;SendVirtualPad();});PadButtons.Children.Add(button);}
        foreach(var key in new[]{("L ↑",0,0,32767),("L ↓",0,0,-32767),("L ←",0,-32767,0),("L →",0,32767,0),("R ↑",1,0,32767),("R ↓",1,0,-32767),("R ←",1,-32767,0),("R →",1,32767,0)}){var button=new Button{Content=key.Item1,Padding=new Thickness(9,8,9,8)};Hold(button,()=>SetStick(key.Item2,key.Item3,key.Item4),()=>SetStick(key.Item2,0,0));StickButtons.Children.Add(button);}
    }
    private void SetStick(int side,int x,int y){if(side==0){virtualLx=x;virtualLy=y;}else{virtualRx=x;virtualRy=y;}SendVirtualPad();}
    private void SendVirtualPad()=>Send(new{type="input.send",kind="Gamepad",buttons=virtualButtons,leftTrigger=virtualLt,rightTrigger=virtualRt,leftX=virtualLx,leftY=virtualLy,rightX=virtualRx,rightY=virtualRy});
    private static void Hold(Button button,Action down,Action up,bool repeat=false)
    {
        bool pressed=false;
        DispatcherTimer? timer=null;
        if(repeat)
        {
            timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(400)};
            timer.Tick+=(_,_)=>{
                if(!pressed){timer.Stop();return;}
                if(timer.Interval.TotalMilliseconds>100)timer.Interval=TimeSpan.FromMilliseconds(45);
                down();
            };
        }
        button.PreviewMouseLeftButtonDown+=(_,e)=>{
            pressed=true;button.CaptureMouse();down();
            if(timer!=null){timer.Interval=TimeSpan.FromMilliseconds(400);timer.Start();}
            e.Handled=true;
        };
        void Release(){if(!pressed)return;pressed=false;timer?.Stop();up();}
        button.PreviewMouseLeftButtonUp+=(_,e)=>{Release();button.ReleaseMouseCapture();e.Handled=true;};
        button.LostMouseCapture+=(_,_)=>Release();
        button.Unloaded+=(_,_)=>Release();
    }
}
