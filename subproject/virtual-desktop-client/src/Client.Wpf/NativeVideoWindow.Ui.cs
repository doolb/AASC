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
    private int videoRotation;
    private int virtualButtons,virtualLx,virtualLy,virtualRx,virtualRy;
    private Point? padPosition;
    private readonly string preferences=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","device.json");
    private sealed record WpfDevice(string Address,int Port,string Mac,string Account="",string Mode="plugin",string Transport="auto",string OfficeTier="economy");
    private string requestedTransport="auto",requestedOfficeTier="economy";
    private bool IsDirectMode=>ConnectionMode.SelectedIndex is 1 or 2;
    private bool IsTunnelMode=>ConnectionMode.SelectedIndex==2;
    private bool IsReverseRelayMode=>IsTunnelMode&&TunnelReverseRelay.IsChecked==true;
    private void ConnectionModeChanged(object sender,SelectionChangedEventArgs e){if(Account!=null)UpdateConnectionMode();}
    private void UpdateConnectionMode()
    {
        SyncNativeModeVisibility();
        if(IsNativeManualMode)return;
        bool direct=IsDirectMode;
        bool activeDirect=session?.Direct??direct;
        EncodingPanel.Visibility=activeDirect?Visibility.Collapsed:Visibility.Visible;
        RenderTransportSelection();
        PluginFields.Visibility=direct?Visibility.Collapsed:Visibility.Visible;
        DirectFields.Visibility=direct?Visibility.Visible:Visibility.Collapsed;
        TunnelFields.Visibility=IsTunnelMode?Visibility.Visible:Visibility.Collapsed;
        PluginDeviceTools.Visibility=SnapshotButton.Visibility=SnapshotImage.Visibility=activeDirect?Visibility.Collapsed:Visibility.Visible;
        if(fileExpander!=null)fileExpander.Visibility=(fileClient?.Enabled==true||!activeDirect)?Visibility.Visible:Visibility.Collapsed;
        ConnectButton.Content=direct?"连接原协议画面与控制":"连接音频与控制";
        LocalOfficeButton.Visibility=IsTunnelMode?Visibility.Collapsed:Visibility.Visible;
        ConnectionHint.Text=IsTunnelMode?"使用已授权设备证书连接 UDP 聚合网关；证书密码仅用于当前会话。":direct?"直接连接 Streamer；原协议 Compute 开关在插件连接的宿主编码设置中保存，重连生效。":"使用宿主插件凭据。Linux 统一宿主也可填写直连账号，凭据仅用于当前会话。";
    }
    private int tunnelRoleVersion;
    private string? verifiedTunnelCertificate;

    private void ResetTunnelRole(object sender, RoutedEventArgs e)
    {
        tunnelRoleVersion++;
        verifiedTunnelCertificate = null;
        TunnelAllowTurn.Visibility = TunnelForceTurn.Visibility = Visibility.Collapsed;
        TunnelAllowTurn.IsChecked = TunnelForceTurn.IsChecked = false;
    }

    private async void VerifyTunnelRoleClick(object sender, RoutedEventArgs e)
    {
        ResetTunnelRole(sender, e);
        int version = tunnelRoleVersion;
        VerifyTunnelRole.SetCurrentValue(IsEnabledProperty, false);
        try
        {
            var target = TunnelSettings.Parse(IPAddress.Loopback, true, TunnelGatewayName.Text, TunnelPort.Text,
                TunnelFingerprint.Text, TunnelRelayUrl.Text, TunnelRelayFingerprint.Text, TunnelHostId.Text, TunnelStun.Text);
            using var cert = X509CertificateLoader.LoadPkcs12FromFile(TunnelPfx.Text.Trim(), TunnelPfxPassword.Password, RelayDirectoryClient.TlsKeyStorageFlags);
            using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(12));
            var info = await RelayDirectoryClient.GetAccountProfileAsync(target.Directory!, target.DirectoryPin, cert, cancel.Token);
            if (closing || closed || version != tunnelRoleVersion) return;
            if (info.CanUseTurn)
            {
                verifiedTunnelCertificate = cert.GetCertHashString(System.Security.Cryptography.HashAlgorithmName.SHA256);
                TunnelAllowTurn.Visibility = TunnelForceTurn.Visibility = Visibility.Visible;
            }
            Status.Text = info.CanUseTurn ? "已核验管理员权限" : "当前证书仅可直达";
        }
        catch (Exception ex) { Status.Text = "核验失败，仅可直达。" + ex.Message; }
        finally { VerifyTunnelRole.GetBindingExpression(IsEnabledProperty)?.UpdateTarget(); }
    }

    private RemoteSession CreateRemoteSession(IPAddress address,bool preferLocal=false)
    {
        if(pendingPublicOffice!=null){
            var ready=pendingPublicOffice;pendingPublicOffice=null;
            return new PluginRemoteSession(ready);
        }
        if(pendingPublicTunnel!=null){
            var ready=pendingPublicTunnel;pendingPublicTunnel=null;
            return new DirectRemoteSession(ready);
        }
        if(!IsDirectMode)return new PluginRemoteSession();
        if(!IsTunnelMode)return new DirectRemoteSession{PreferLocal=preferLocal};
        X509Certificate2? certificate=null;
        try {
            var target=TunnelSettings.Parse(address,IsReverseRelayMode,TunnelGatewayName.Text,TunnelPort.Text,TunnelFingerprint.Text,
                TunnelRelayUrl.Text,TunnelRelayFingerprint.Text,TunnelHostId.Text,TunnelStun.Text);
            certificate=X509CertificateLoader.LoadPkcs12FromFile(TunnelPfx.Text.Trim(),TunnelPfxPassword.Password,RelayDirectoryClient.TlsKeyStorageFlags);
            // 同一路径的证书文件可能被替换，连接时重新比对实际加载的指纹。
            bool admin=target.Reverse && verifiedTunnelCertificate==certificate.GetCertHashString(System.Security.Cryptography.HashAlgorithmName.SHA256);
            bool allow=admin&&TunnelAllowTurn.IsChecked==true;
            var options=new OriginalTunnelOptions(target.Gateway,target.GatewayPin,certificate,target.Directory,target.DirectoryPin,target.HostId,target.Stun,target.Reverse){CanSwitchTurn=admin,AllowTurn=allow,RequireTurn=allow&&TunnelForceTurn.IsChecked==true};
            var session=new DirectRemoteSession(options);certificate=null;return session;
        } finally {ResetTunnelRole(this,new RoutedEventArgs());TunnelPfxPassword.Clear();certificate?.Dispose();}
    }
    private void LoadDevice()
    {
        try { if(File.Exists(preferences)){var device=JsonSerializer.Deserialize<WpfDevice>(File.ReadAllText(preferences));if(device!=null){Address.Text=device.Address;Port.Text=device.Port.ToString();Mac.Text=device.Mac;Account.Text=device.Account;ConnectionMode.SelectedIndex=device.Mode switch {"direct"=>1,"tunnel"=>2,_=>0};requestedTransport=VideoTransport.Normalize(device.Transport);requestedOfficeTier=VideoTransport.NormalizeTier(device.OfficeTier);}} }
        catch(Exception){Status.Text="本地设备记录不可用，请重新填写地址";}
    }
    private bool SaveDevice()
    {
        if(probeReport!=null||IsNativeManualMode)return true; // 自动探针或原生协议表单不覆盖 VD 设备偏好。
        try { Directory.CreateDirectory(Path.GetDirectoryName(preferences)!);File.WriteAllText(preferences,JsonSerializer.Serialize(new WpfDevice(Address.Text,int.Parse(Port.Text),Mac.Text,Account.Text.Trim(),IsTunnelMode?"tunnel":IsDirectMode?"direct":"plugin",requestedTransport,requestedOfficeTier)));return true; }
        catch(Exception){Status.Text="本地设备记录未能保存";return false;}
    }
    private void OnMessage(JsonElement message)
    {
        try {
            if(TaskbarFusion.Route(fusion,message)||TryRouteDisplayResolutionMessage(message)||TryRouteClipboardFileMessage(message)||securityClient?.Receive(message)==true||displayClient?.Receive(message)==true||annotations?.Receive(message)==true||quick.Receive(message)||videoOptions.Receive(message))return;
            switch(message.GetProperty("type").GetString()) {
                case "session.pong":ControllerStatus.Text=ClientUi.Controllers(message);break;
                case "session.ready":
                    securityClient?.Bind(message);displayClient?.Bind(ClientUi.Capability(message,"sessionDisplay"));
                    annotations?.Bind(ClientUi.Capability(message,"annotations"));
                    BindMediaRoute(message);
                    ControllerStatus.Text=ClientUi.Controllers(message);
                    AssistanceStatus.Text=ClientUi.Capability(message,"assisted")?"宿主已同意本次协助，结束时请断开":"";

                    bool previouslyAllowed=hostInputAllowed;
                    hostInputAllowed=ClientUi.CanInput(message);InputToggle.IsEnabled=hostInputAllowed;
                    if(!hostInputAllowed||!previouslyAllowed)InputToggle.IsChecked=hostInputAllowed;
                    inputEnabled=hostInputAllowed&&InputToggle.IsChecked==true;
                    InputToggle.Content=hostInputAllowed?"允许键鼠和手柄（关闭仅观看）":"当前授权不含输入";
                    GamepadTools.IsEnabled=hostInputAllowed;
                    RenderTransportSelection();
                    videoSupported=ClientUi.Capability(message,"video")||ClientUi.Capability(message,"webrtc")||ClientUi.Capability(message,"office");VideoStartButton.IsEnabled=videoSupported;
                    AudioButton.IsEnabled=AudioEnabled.IsEnabled=ClientUi.Capability(message,"audio");
                    SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;TelemetryButton.IsEnabled=ClientUi.Capability(message,"telemetry");
                    AutoSleep.IsEnabled=SleepButton.IsEnabled=ClientUi.Capability(message,"power");
                    if(session?.Direct==true){BindFusion(auxPluginReady?auxPlugin?.Capabilities:null);BindDisplayResolution(auxPluginReady?auxPlugin?.Capabilities:null);ClosePen(true);}
                    else {
                        BindFusion(message);
                        BindDisplayResolution(message);
                        BindPen(message);
                        textInputSupported=ClientUi.Capability(message,"textInput");clipboardSupported=ClientUi.Capability(message,"clipboard");clipboardImageSupported=ClientUi.Capability(message,"clipboardImage");SetClipboardFileCapabilities(message);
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
                            StunSettings.IsEnabled=session is PluginRemoteSession { IsPublicOffice:false };
                            StunAddress.Text=stun.GetString()??"";
                            MediaUdpPort.IsEnabled=config.RootElement.TryGetProperty("mediaUdpPort",out var udpPort)&&udpPort.TryGetInt32(out int udpValue);
                            if(MediaUdpPort.IsEnabled)MediaUdpPort.Text=udpPort.GetInt32().ToString();
                            StunNotice.Text="宿主权威配置已同步，新的视频会话生效";
                        }
                    }
                    break;
                case "telemetry.sample":UpdateTelemetry(message);break;
                case "desktop.ready":mediaPending=false;SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;VideoStartButton.IsEnabled=playback==null&&videoSupported;Status.Text="已收到宿主截图";break;
                case "video.ready":
                    if(session is PluginRemoteSession&&playback!=null)BindTablet(message);
                    mediaPending=false;SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;break;
                case "operation.error":
                    if(tablet?.Failed(message)==true){CloseTablet(true);Status.Text="平板触控已停止，请检查宿主画面和权限";break;}
                    if(message.TryGetProperty("id",out var operationId)&&operationId.GetString()?.StartsWith("network-ice-",StringComparison.Ordinal)==true)
                        StunNotice.Text="STUN 配置失败："+(message.TryGetProperty("error",out var reason)?reason.GetString():"未知错误");
                    mediaPending=false;SnapshotButton.IsEnabled=videoSupported&&session?.Direct!=true;VideoStartButton.IsEnabled=playback==null&&videoSupported;if(playback is {IsOffice:false, Frames:0})_=StopPlaybackAsync();break;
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
            using var certificate=X509CertificateLoader.LoadPkcs12FromFile(RelayPfx.Text.Trim(),RelayPfxPassword.Password,RelayDirectoryClient.TlsKeyStorageFlags);
            var devices=await RelayDirectoryClient.ListAsync(new Uri(RelayUrl.Text.Trim()),RelayFingerprint.Text,certificate,CancellationToken.None);
            RelayDevices.ItemsSource=devices.Where(device=>device.Role=="host").ToArray();
            RelayNotice.Text=$"已取得 {RelayDevices.Items.Count} 台授权可见设备；连接仍使用宿主原有认证";
        } catch(Exception error) {RelayNotice.Text="设备目录查询失败："+error.GetBaseException().Message;}
        finally {RelayPfxPassword.Clear();RelayLoadButton.IsEnabled=true;}
    }
    private void UseRelayDeviceClick(object sender,RoutedEventArgs e)
    {
        if(session!=null||connecting||disconnecting){RelayNotice.Text="请先断开，再切换设备";return;}
        if(RelayDevices.SelectedItem is not RelayDevice device || device.Endpoint is not { } endpoint) {RelayNotice.Text="请选择有局域网地址的在线设备";return;}
        if(device.Access=="directory"){RelayNotice.Text="该设备仅可查看，请联系宿主授予控制权";return;}
        if(!device.Online){RelayNotice.Text="设备目录未报告该设备在线";return;}
        if(!IPAddress.TryParse(endpoint.Address,out var ip)||ip.AddressFamily!=AddressFamily.InterNetwork||IPAddress.IsLoopback(ip)||endpoint.Port<1||endpoint.Port>65535){RelayNotice.Text="设备目录返回的候选地址无效";return;}
        byte[] address=ip.GetAddressBytes();
        if(!(address[0]==10 || (address[0]==172&&address[1]>=16&&address[1]<=31) || (address[0]==192&&address[1]==168) || (address[0]==169&&address[1]==254))){RelayNotice.Text="设备目录未返回内网候选地址";return;}
        Address.Text=endpoint.Address;Port.Text=endpoint.Port.ToString();ConnectionMode.SelectedIndex=0;
        RelayNotice.Text="已填入候选地址，请使用宿主令牌单独认证；目录尚未验证宿主身份";
    }
    private void ShowSnapshot(byte[] bytes)
    {
        try { using var stream=new MemoryStream(bytes);var image=new BitmapImage();image.BeginInit();image.CacheOption=BitmapCacheOption.OnLoad;image.StreamSource=stream;image.EndInit();image.Freeze();SnapshotImage.Source=image;
            if(stillDeadline>0 && StillPanel.Visibility==Visibility.Visible)
            {
                StillImage.Source=image;
                FinishStillRequest($"静态截图 · {DateTime.Now:HH:mm:ss} · {image.PixelWidth}×{image.PixelHeight} · 点击下方按钮刷新");
            }
            if(playback!=null)SnapshotButton.IsEnabled=true;System.Windows.Automation.AutomationProperties.SetName(SnapshotImage,$"宿主截图 {image.PixelWidth}×{image.PixelHeight}"); }
        catch(Exception){FinishStillRequest("截图格式不可用，请重试");Status.Text="截图格式不可用";}
    }
    private void CenterClick(object sender,RoutedEventArgs e){if(SmallWindow){RestoreWindow();return;}ShowWorkspace();SetDrawer(!drawerOpen);}
    private void SetDrawer(bool open){ReleaseInput();drawerOpen=open;Drawer.Visibility=open?Visibility.Visible:Visibility.Collapsed;ApplyZoom();}
    private void ToolClick(object sender,RoutedEventArgs e)
    {
        ShowTool((string)((Button)sender).Tag);
    }
    private void ShowTool(string tool)
    {
        ReleaseInput();
        foreach(var pair in new[]{("media",MediaTools),("input",InputTools),("gamepad",GamepadTools),("device",DeviceTools)})pair.Item2.Visibility=pair.Item1==tool?Visibility.Visible:Visibility.Collapsed;
    }
    private void FullscreenClick(object sender,RoutedEventArgs e)
    {
        bool full=WindowStyle!=WindowStyle.None;WindowStyle=full?WindowStyle.None:WindowStyle.SingleBorderWindow;WindowState=full?WindowState.Maximized:WindowState.Normal;
    }
    private void RotateVideoClick(object sender,RoutedEventArgs e)
    {
        videoRotation=(videoRotation+90)%360;
        if(playback!=null)playback.RotationDegrees=videoRotation;
        if(RotateButton!=null)RotateButton.Content=videoRotation==0?"旋转 90°":$"旋转 {videoRotation}°";
        if(SmallWindow&&!SingleWindowSmallActive&&playback is {Width:>0,Height:>0})
        {
            int w=videoRotation is 90 or 270?playback.Height:playback.Width;
            int h=videoRotation is 90 or 270?playback.Width:playback.Height;
            UpdateSmallAspect(w,h);
        }
    }
    private async void VideoStartClick(object sender,RoutedEventArgs e){try{await StartVideoAsync();}catch(Exception error){Fail(error);}}
    private async Task StartVideoAsync()
    {
        if(session==null||playback!=null||mediaPending||!videoSupported)return;
        if(!await PauseTransfersForVideoAsync()||session==null||playback!=null||mediaPending)return;
        string selected=OfficeConnectionActive?"office":probeReport!=null?VideoTransport.Normalize(Environment.GetEnvironmentVariable("VD_PROBE_TRANSPORT")??"fmp4"):requestedTransport;
        string transport;
        try {
            transport=session.Direct?"direct":VideoTransport.Resolve(selected,ClientUi.Capability(session.Capabilities,"webrtc"),
                ClientUi.Capability(session.Capabilities,"video"),ClientUi.Capability(session.Capabilities,"office"));
        }
        catch(NotSupportedException error) when(probeReport==null) {
            Status.Text=EncodingNotice.Text=error.Message;
            return;
        }
        if(pages.Current!=ClientPage.Workspace)return;
        VideoContainer.Visibility=Visibility.Visible;UpdateLayout();
        // 从折叠状态切入工作台时，必须等待顶层窗口完成布局并由 HwndHost 创建有效原生句柄后再初始化 D3D11 交换链。
        for(int wait=0;video.VideoHandle==0&&wait<3;wait++){await Dispatcher.Yield(DispatcherPriority.Render);UpdateLayout();}
        if(session==null||playback!=null||mediaPending)return;
        if(video.VideoHandle==0)throw new InvalidOperationException("视频窗口句柄尚未就绪，请重试");
        if(transport=="office" && session is PluginRemoteSession office)
        {
            Guid id=Guid.NewGuid();
            string tier=probeReport!=null?VideoTransport.NormalizeTier(Environment.GetEnvironmentVariable("VD_PROBE_OFFICE")):requestedOfficeTier;
            office.SelectOffice(id,tier);
            playback=new NativePlayback(video.VideoHandle,id,tier,office.SendAsync,office.OfficeMode);
            video.Repaint=playback.RequestRepaint;
        }
        else { playback=new NativePlayback(video.VideoHandle){RotationDegrees=videoRotation}; }
        int attempt=generation;playback.Failed=error=>Fail(error,attempt);
        if(AudioEnabled.IsChecked==true&&AudioEnabled.IsEnabled)StartSound();
        VideoPlaceholder.Visibility=Visibility.Collapsed;VideoContainer.Visibility=Visibility.Visible;
        mediaPending=true;SnapshotButton.IsEnabled=false;VideoStartButton.IsEnabled=false;VideoStopButton.IsEnabled=true;
        metricsTime=Environment.TickCount64;previousFrames=previousGeneratedFrames=previousBytes=0;probeDeadline=DateTime.UtcNow.AddSeconds(probeSeconds>0?probeSeconds:35);
        var current=session;
        var player=playback;
        loggedPresentation=false;
        if(current is DirectRemoteSession original)
            original.PresentedCount=()=>Interlocked.Read(ref player.Frames);
        if(current is PluginRemoteSession plugin)plugin.Route=SelectedRoute();
        try{await current.StartMediaAsync(transport,probeReport!=null?Environment.GetEnvironmentVariable("VD_PROBE_SOURCE"):null,soundOutput!=null);}
        catch(OperationCanceledException)when(current is PluginRemoteSession){return;}
        catch(Exception error)when(current is PluginRemoteSession&&probeReport==null&&transport is "webrtc" or "office"){
            if(current!=session||player!=playback)return;
            await StopPlaybackAsync();
            if(current!=session)return;
            if(transport=="office"){Status.Text=EncodingNotice.Text="办公模式启动失败。"+error.Message;return;}
            Status.Text=RouteNote.Text="WebRTC 启动失败，可重新选择路径后重试。"+error.Message;return;
        }
        if(current!=session||player!=playback||attempt!=generation)return;
        if(current is DirectRemoteSession started)started.TraceStage("WPF video.start 已完成");
        player.Startup.Start();
        TransportStatus.Text="当前："+VideoTransport.Label(transport);mediaPending=false;SnapshotButton.IsEnabled=!current.Direct||auxPluginReady;
        if(player.IsOffice) {
            TransportStatus.Text+=" · "+VideoTransport.TierLabel(player.OfficeTier);
            if(current is PluginRemoteSession { IsPublicOffice:true } remote)
            {
                TransportStatus.Text+=" · "+remote.ActiveRoute;
                RouteNote.Text=remote.ActiveRoute;
            }
            else RouteNote.Text="办公画面与控制共用插件 WebSocket";
            SetStatus(TransportStatus.Text);
        }
        if(current is DirectRemoteSession direct&&direct.Switchable){
            TunnelRoute.Visibility=Visibility.Visible;
            TunnelRouteNote.Text=direct.TunnelPath;
            SwitchTunnel.Content=direct.ViaTurn?"重连并切回直达":"重连并切至授权中转";
        }
        if(transport=="webrtc"&&current is PluginRemoteSession playing){
            string path=playing.ActiveRoute+(playing.MediaFamily is {Length:>0} family?" · "+family:"");
            TransportStatus.Text+=" · "+path;
            RouteNote.Text="实际媒体路径 "+path+"。断开设备后恢复直达。";
            ApplyRoute.IsEnabled=true;
        }
    }
    private async void VideoStopClick(object sender,RoutedEventArgs e)
    {
        try{if(session?.Direct==true){await DisconnectAsync();return;}ReleaseInput();VideoStartButton.IsEnabled=false;if(session!=null)await session.StopMediaAsync();await StopPlaybackAsync();Status.Text="视频已停止，音频与控制连接仍可使用";}
        catch(Exception error){Fail(error);}
    }
    private async Task StopPlaybackAsync()
    {
        StopFusion();
        ResetStillMode();
        Metrics.Text="视频已停止";
        UpdateReceiverQuality(null);CloseTablet(true);ClosePen(true);
        annotations?.SetDrawing(false,true);RestoreWindow();
        await StopEnhancementAsync();if(enhancementStarting!=null)await enhancementStarting;
        video.Repaint=null;
        videoRotation=0;
        if(RotateButton!=null)RotateButton.Content="旋转 90°";
        var active=playback;playback=null;active?.Cancel();if(active!=null)await Task.Run(active.Dispose);
        ApplyRoute.IsEnabled=false;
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
        bool separate=playback==null||playback.IsOffice;
        if(AudioEnabled.IsChecked==true){
            StartSound();
            if(separate&&soundOutput!=null)Send(new{type="audio.start"});
        }
        else{StopSound();if(separate)Send(new{type="audio.stop"});}
    }
    private bool publicSnapshotSupported;
    private long stillDeadline;
    private bool UpdateStillAvailability()
    {
        if(session is not DirectRemoteSession direct || activePublicHost.Length==0)return false;
        bool ready=VideoStartup.CanOfferStill(true,auxPluginReady&&publicSnapshotSupported,
            direct.ReceivedVideoBytes,probeReport!=null);
        StillButton.Visibility=ready?Visibility.Visible:Visibility.Collapsed;
        if(StillPanel.Visibility!=Visibility.Visible)return ready;
        if(direct.ReceivedVideoBytes>0)
        {
            ResetStillMode();
            VideoContainer.Visibility=Visibility.Visible;
            ShowPublicTarget(activePublicHost,"已连接");
            return false;
        }
        if(!ready)StillNotice.Text="辅助通道已断开，当前为静态截图，请断开后重连。";
        if(stillDeadline>0 && Environment.TickCount64>=stillDeadline)
        {
            FinishStillRequest("获取截图超时，可重试。当前不是实时画面。");
        }
        return ready;
    }
    private void EnterStillMode(string text)
    {
        ReleaseInput();
        VideoContainer.Visibility=Visibility.Hidden;
        StillPanel.Visibility=Visibility.Visible;
        StillNotice.Text=text;
        ShowPublicTarget(activePublicHost,"等待视频 · 静态模式");
    }
    private void ResetStillMode()
    {
        StillPanel.Visibility=StillButton.Visibility=Visibility.Collapsed;
        StillNotice.Text="";
        StillImage.Source=null;
        stillDeadline=0;
        StillButton.IsEnabled=true;
    }
    private void FinishStillRequest(string notice)
    {
        if(stillDeadline==0)return;
        stillDeadline=0;
        StillButton.IsEnabled=SnapshotButton.IsEnabled=true;
        StillNotice.Text=notice;
    }
    private void StillClick(object sender,RoutedEventArgs e)
    {
        if(playback==null || mediaPending || !UpdateStillAvailability() || !SnapshotButton.IsEnabled)return;
        EnterStillMode("正在获取单帧截图，等待实时视频…");
        StillButton.IsEnabled=false;
        stillDeadline=Environment.TickCount64+15000;
        SnapshotClick(sender,e);
    }

    private void SnapshotClick(object sender,RoutedEventArgs e)
    {
        if(session==null||mediaPending)return;
        if(session.Direct){
            if(!auxPluginReady)return;
            SnapshotButton.IsEnabled=false;
            _=SendPluginControlAsync(new{type="desktop.snapshot",id=Guid.NewGuid().ToString("N")});
            return;
        }
        SnapshotButton.IsEnabled=false;if(playback==null){mediaPending=true;VideoStartButton.IsEnabled=false;}
        Send(new{type="desktop.snapshot",id=Guid.NewGuid().ToString("N")});
    }
    private void TelemetryClick(object sender,RoutedEventArgs e)
    {
        if(session?.Direct==true){
            if(auxPluginReady)_=SendPluginControlAsync(new{type="telemetry.start"});
            return;
        }
        Send(new{type="telemetry.start"});
    }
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
        if(!inputEnabled)return;int code=int.Parse((string)((Button)sender).Tag);string id=Guid.NewGuid().ToString("N");mouseSources?.Set(id,code,true);await Task.Delay(70);mouseSources?.Set(id,code,false);
    }
    private void PadMove(object sender,MouseEventArgs e)
    {
        if(!inputEnabled)return;var point=e.GetPosition(TouchPad);if(padPosition is {} previous&&e.LeftButton==MouseButtonState.Pressed)MoveRelative(padMotion,point.X-previous.X,point.Y-previous.Y);padPosition=point;
    }
    private void PadDown(object sender,MouseButtonEventArgs e){if(!inputEnabled)return;TouchPad.Focus();padMotion.Reset();padPosition=e.GetPosition(TouchPad);TouchPad.CaptureMouse();e.Handled=true;}
    private void PadUp(object sender,MouseButtonEventArgs e){TouchPad.ReleaseMouseCapture();padPosition=null;e.Handled=true;}
    private void PadWheel(object sender,MouseWheelEventArgs e){if(!inputEnabled)return;float scaled=ScaleWheelDelta(e.Delta);if(scaled!=0)Send(new{type="input.send",kind="Scroll",y=scaled});e.Handled=true;}
    private void BuildInputTools()
    {
        InitializeMappingPanel();InitializePeripherals();InitializeAnnotations();InitializeTablet();InitializePen();
        foreach(var key in ClientUi.Keys){var button=new Button{Content=key.Label,MinWidth=48,Padding=new Thickness(9,8,9,8)};Hold(button,()=>{if(AllowInput)keyboardSources?.Set("shortcut",key.VirtualKey,true,!IsModifierVirtualKey(key.VirtualKey));},()=>keyboardSources?.Set("shortcut",key.VirtualKey,false),repeat:!IsModifierVirtualKey(key.VirtualKey));ShortcutKeys.Children.Add(button);}
        foreach(var key in ClientUi.PadButtons){var button=new Button{Content=key.Label,MinWidth=48,Padding=new Thickness(9,8,9,8)};Hold(button,()=>{virtualButtons|=key.Bit;SendVirtualPad();},()=>{virtualButtons&=~key.Bit;SendVirtualPad();});PadButtons.Children.Add(button);}
        foreach(var key in new[]{("L ↑",0,0,32767),("L ↓",0,0,-32767),("L ←",0,-32767,0),("L →",0,32767,0),("R ↑",1,0,32767),("R ↓",1,0,-32767),("R ←",1,-32767,0),("R →",1,32767,0)}){var button=new Button{Content=key.Item1,Padding=new Thickness(9,8,9,8)};Hold(button,()=>SetStick(key.Item2,key.Item3,key.Item4),()=>SetStick(key.Item2,0,0));StickButtons.Children.Add(button);}
    }
    private void SetStick(int side,int x,int y){if(side==0){virtualLx=x;virtualLy=y;}else{virtualRx=x;virtualRy=y;}SendVirtualPad();}
    private void SendVirtualPad()
    {
        if(AllowInput&&!resettingPad)padRouter?.Virtual(new(virtualButtons,virtualLx,virtualLy,virtualRx,virtualRy,virtualLt,virtualRt));
    }
    private void Hold(Button button,Action down,Action up,bool repeat=false)
    {
        bool pressed=false;
        DispatcherTimer? timer=null;
        if(repeat)
        {
            timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(400)};
            timer.Tick+=(_,_)=>{
                if(!pressed||!AllowInput){Release();return;}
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
        holdCancellations.Add(Release);
        button.Unloaded+=(_,_)=>Release();
    }
}
