using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using System.Windows.Threading;
using VirtualDesktopClient.Shared;
using NAudio.Wave;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow : Window
{
    private D3D11VideoHost video=new();
    private readonly DispatcherTimer poll=new(){Interval=TimeSpan.FromMilliseconds(16)};
    private readonly HashSet<int> held=[];
    private RemoteSession? session;
    private NativePlayback? playback;
    private bool loggedPresentation;
    private static VideoDiagnostic ReadVideo(DirectRemoteSession current,NativePlayback? player)=>
        current.SnapshotVideo(player?.DecodedCount??0,player==null?0:Interlocked.Read(ref player.Frames));
    private BufferedWaveProvider? sound;
    private WaveOutEvent? soundOutput;
    private bool closing,closed,connecting;
    private int generation;
    private PluginSessionClient? auxPlugin;
    private bool auxPluginReady,textInputSupported,clipboardSupported,clipboardImageSupported,syncClipboard=true,touchPadImePending,isWritingLocalClipboard;
    private readonly ClipboardImageTransfer clipboardImages=new();
    private string? lastSyncedClipboardText,lastSyncedClipboardImageHash,pendingClipboardPullId;
    private bool left,right,middle,x1,x2,padConnected;
    private uint previousPad=uint.MaxValue;
    private long rumbleUntil,metricsTime,previousFrames,previousGeneratedFrames,previousBytes,audioBytes;
    private string credential;
    private readonly bool automatic;
    // 认证期间禁止轮询和窗口事件抢先发送输入。
    private bool sessionReady;
    private readonly string? probeReport;
    private bool probeFrameGenerationStarted;
    private DateTime probeDeadline;
    private readonly int probeSeconds=int.TryParse(Environment.GetEnvironmentVariable("VD_PROBE_SECONDS"),out int seconds)?Math.Clamp(seconds,0,600):0;
    private readonly int[] initialGc=[GC.CollectionCount(0),GC.CollectionCount(1),GC.CollectionCount(2)];
    [DllImport("user32.dll")]private static extern uint MapVirtualKey(uint key,uint mode);
    [DllImport("user32.dll")]private static extern bool GetClientRect(nint window,out Vortice.RawRect rect);
    [DllImport("user32.dll",SetLastError=true)]private static extern bool AddClipboardFormatListener(nint window);
    [DllImport("user32.dll",SetLastError=true)]private static extern bool RemoveClipboardFormatListener(nint window);
    [DllImport("user32.dll")]private static extern uint GetClipboardSequenceNumber();
    private System.Windows.Interop.HwndSource? windowSource;
    private bool clipboardListenerAdded;
    private uint lastWrittenLocalClipboardSeq;

    public NativeVideoWindow(string address="192.168.1.101",int port=38960,string token="",bool automatic=false,string? probeReport=null,string? directAccount=null)
        : this(address,port,token,automatic,probeReport,directAccount,null) { }

    // 窗口初始化阶段会立即读取本地书签和转发规则。实机自测在创建任何控件前指定独立目录，
    // 避免构造完成后才切换存储，导致把临时目录的账号与当前用户的设备记录混在一起。
    internal NativeVideoWindow(string address,int port,string token,bool automatic,string? probeReport,
        string? directAccount,string? isolatedDirectory)
    {
        if(isolatedDirectory!=null)
        {
            string Local(string name)=>Path.Combine(isolatedDirectory,name);
            preferences=Local("device.json");
            windowsPreferences=Local("windows.json");
            enhancementPreferences=Local("enhancement.json");
            inWindowPreferences=Local("inwindow-enhancement.json");
            updateCache=Local("updates");
            publicRelayStore=new RelayAccountStore(isolatedDirectory);
            portForwardStore=new PortForwardStore(Local("port-forwards.json"));
        }
        InitializeComponent();Address.Text=address;Port.Text=port.ToString();Token.Password=token;credential=token;
        this.automatic=automatic;this.probeReport=probeReport;
        VideoContainer.Child=video;video.InputMessage=HandleInput;video.TextInput=text=>SendTextInput(text);
        if(!automatic&&token.Length==0)LoadDevice();BuildInputTools();InitializeWindowsTools();InitializeVideoOptions();InitializeEnhancement();InitializeSessionHandle();InitializeNativeManualPanel();InitializeDeviceList();InitializeFiles();InitializeSessionDisplay();InitializeSessionSecurity();InitializeShortcuts();InitializePortForward();
        if(directAccount!=null){ConnectionMode.SelectedIndex=1;Account.Text=directAccount;}
        UpdateConnectionMode();
        SizeChanged+=(_,_)=>LayoutWorkspace();
        RenderPage();
        Activated+=(_,_)=>{
            SyncLocalClipboardToHost();_=SyncLocalClipboardFilesToHostAsync(manual:false);
            if(nativeSession!=null&&pages.Current==ClientPage.Workspace){nativeSession.Focus(true);PollNativeClipboard(nativeSession);}
        };
        Deactivated+=(_,_)=>{
            ReleaseInput();_=PullRemoteClipboardFilesAsync(manual:false);
            if(nativeSession!=null){nativeSession.Focus(false);ClearNativeIme();ReleaseNativeCapture();}
        };
        SourceInitialized+=(_,_)=>{
            windowSource=PresentationSource.FromVisual(this) as System.Windows.Interop.HwndSource;
            if(windowSource!=null){
                windowSource.AddHook(WindowClipboardHook);
                clipboardListenerAdded=AddClipboardFormatListener(windowSource.Handle);
            }
        };
        PreviewKeyDown+=LocalKeyDown;
        PreviewTextInput+=WindowPreviewTextInput;
        TextCompositionManager.AddPreviewTextInputStartHandler(TextInputBox,(_,__)=>textBoxComposing=true);
        TextCompositionManager.AddPreviewTextInputHandler(TextInputBox,(_,__)=>textBoxComposing=false);
        Loaded+=(_,_)=>{InitializeUpdates();InitializeDirectory();};
        Loaded+=async(_,_)=>{poll.Tick+=Poll;poll.Start();if(automatic)await ConnectAsync();};
        Closing+=async(_,e)=>{
            if(closed)return;e.Cancel=true;if(closing)return;closing=true;StopLocalCheck();updateCancel?.Cancel();poll.Stop();CancelPublicJoinPolling();wakeWait?.Cancel();
            if(clipboardListenerAdded&&windowSource!=null){clipboardListenerAdded=false;RemoveClipboardFormatListener(windowSource.Handle);windowSource.RemoveHook(WindowClipboardHook);}
            try { await DisconnectNativeAsync(); DisposeNativeManualResources(); await StopForwardOnlyTunnelAsync(); await DisconnectAsync(); }
            catch(Exception error) { WriteProbe(false,error.ToString()); }
            // 清理可能同步完成；必须等 Closing 事件退栈后再发起真正关闭。
            closed=true;_ = Dispatcher.BeginInvoke(new Action(Close),DispatcherPriority.Background);
        };
    }

    private async void ConnectClick(object sender,RoutedEventArgs e)=>await ConnectAsync();
    private async Task ConnectAsync(TunnelReconnect? handoff=null,DeviceRow? card=null,bool localOffice=false,
        string? publicProgress=null)
    {
        if(connecting||disconnecting||session!=null||nativeSession!=null||closing||checkingLocal)return;
        // 发起连接前快照模式、地址、端口和凭据并立即锁定表单，防止握手期间切换模式把账号发往错误宿主。
        // 公网卡片和路径切换已经有独立的目标快照。不能读取或覆盖设备页尚未提交的表单。
        bool officeMode=pendingPublicOffice!=null;
        bool prepared=officeMode||pendingPublicTunnel!=null||handoff!=null;
        bool directMode=!officeMode&&(prepared||IsDirectMode),tunnelMode=!officeMode&&(prepared||IsTunnelMode),reverseRelayMode=prepared||IsReverseRelayMode;
        string addressText=Address.Text.Trim();
        IPAddress address;
        if(reverseRelayMode)address=IPAddress.Loopback;
        else if(!IPAddress.TryParse(addressText,out address!)){Status.Text="请填写有效宿主 IP 和端口";return;}
        int port=38960;
        if(!prepared&&(!int.TryParse(Port.Text,out port)||port<1||port>65535)){Status.Text="请填写有效宿主 IP 和端口";return;}
        string connectCredential=officeMode?"":handoff?.Account??(prepared?PublicStreamerAccountBox.Text.Trim():directMode?Account.Text.Trim():Token.Password);
        credential=connectCredential;
        if(directMode&&!tunnelMode&&address.AddressFamily!=System.Net.Sockets.AddressFamily.InterNetwork){Status.Text="原协议直连需要 IPv4 地址";return;}
        if(((directMode&&!reverseRelayMode)||!IPAddress.IsLoopback(address))&&connectCredential.Length==0){Status.Text=directMode?"请填写 Streamer 账户":"请填写你在宿主设置的 Token";return;}
        bool retryPublic=false;
        localOfficeActive=localOffice;
        int startedAt=pages.BeginSession();
        connecting=true;LocalOfficeButton.IsEnabled=ConnectButton.IsEnabled=Address.IsEnabled=Port.IsEnabled=ConnectionMode.IsEnabled=Account.IsEnabled=TunnelFields.IsEnabled=false;SetDeviceConnected(false);
        deviceList?.StopCheck();cancelConnect.Visibility=Visibility.Visible;cancelConnect.IsEnabled=true;
        Token.IsEnabled=false;Token.Clear();Mac.IsEnabled=savedName.IsEnabled=partner.IsEnabled=false;
        int attempt=++generation;Interlocked.Exchange(ref audioBytes,0);
        try {
            session=handoff==null?CreateRemoteSession(address,card?.PublicReady==true):new DirectRemoteSession(handoff.Take());
            var current=session;
            string targetName=(current as PluginRemoteSession)?.PublicHost??(current as DirectRemoteSession)?.PublicHost??"";
            if(targetName.Length>0)
            {
                ShowPublicTarget(targetName,"连接中");
                UpdateConnectionMode();
                PublicCancel.Visibility=Visibility.Visible;
                SnapshotImage.Source=null;
                VideoContainer.Visibility=Visibility.Hidden;
                // HWND 可能保留上一台机器最后一次呈现的内容。旧播放器已在断开时释放，
                // 新公网会话使用独立的子窗口，保留原输入、文本及缩放回调。
                var previous=video;
                video=new D3D11VideoHost
                {
                    InputMessage=previous.InputMessage,TextInput=previous.TextInput,ZoomGesture=previous.ZoomGesture,WintabMessage=previous.WintabMessage
                };
                VideoContainer.Child=video;
                previous.Dispose();
            }
            current.ExtraBinary=(kind,bytes)=>kind==OfficeWire.Kind && ReferenceEquals(session,current) && playback is {IsOffice:true} office
                ? office.FeedOfficeAsync(bytes) : Task.CompletedTask;
            current.Video=bytes=>{if(ReferenceEquals(session,current))playback?.Feed(bytes);};
            current.Sample=sample=>{if(ReferenceEquals(session,current))playback?.FeedSample(sample);};
            current.Audio=bytes=>{if(!ReferenceEquals(session,current))return;Interlocked.Add(ref audioBytes,bytes.Length);var output=sound;if(output!=null){var copy=bytes.ToArray();output.AddSamples(copy,0,copy.Length);}};
            current.Status=text=>Dispatcher.BeginInvoke(()=>{
                if(!ReferenceEquals(session,current))return;
                Status.Text=activePublicHost.Length==0?text:$"{activePublicHost} · {text}";
            });
            current.Feedback=(a,b)=>Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current)&&AllowInput&&padConnected&&enableRumble&&padRouter?.Desktop==false){GamepadInput.Vibrate(a,b);rumbleUntil=Environment.TickCount64+150;}});
            current.Message=message=>Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))OnMessage(message);});
            current.Snapshot=bytes=>{var copy=bytes.ToArray();Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))ShowSnapshot(copy);});};
            current.ClipboardImage=bytes=>{var copy=bytes.ToArray();Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))HandleRemoteClipboardImage(copy);});};
            // 合并后的设备页只有一个会话状态源。公网辅助提示保留给扫码、更新和转发等独立操作。
            current.Failed=error=>Fail(error,attempt);
            Status.Text=publicProgress ?? (directMode?"正在连接原协议…":"正在认证插件…");
            string connectHost=reverseRelayMode?address.ToString():addressText;
            await current.ConnectAsync(connectHost,port,connectCredential,startVideo:false);
            if(attempt!=generation||!ReferenceEquals(session,current))return;
            if(officeMode)RememberPublicHint(current.Capabilities);
            sessionReady=true;BindFiles((current as PluginRemoteSession)?.Files);syncSessionHandle?.Invoke();OnMessage(current.Capabilities);Token.Clear();credential="";
            // 反向隧道的回环地址只是本地代理，不能写入局域网设备历史。
            if(activePublicHost.Length==0){SaveDevice();RememberTarget(connectHost,port);}
            cancelConnect.Visibility=Visibility.Collapsed;
            if(current.Direct&&!tunnelMode)_=ConnectAuxiliaryPluginAsync(connectHost,port is >=1024 and <=65535?port:38960,connectCredential,attempt);
            else if(current is DirectRemoteSession directTunnel&&tunnelMode) {
                if(directTunnel.TunnelPluginAvailable)_=ConnectTunnelAuxiliaryPluginAsync(directTunnel,attempt);
                if(directTunnel.PortForwardAvailable)BindSessionPortForward(directTunnel.PortForward);
            }
            BindDirectQuality((current as DirectRemoteSession)?.Quality);
            string connected=activePublicHost.Length>0
                ? officeMode&&current is PluginRemoteSession remote?"公网办公 · "+remote.ActiveRoute:"公网已连接"
                : localOffice?"本地办公":tunnelMode?"聚合已连接":directMode?"本地原协议":"本地插件";
            ShowPublicTarget(activePublicHost,connected);DisconnectButton.IsEnabled=true;SetDeviceConnected(true);
            if(pages.EnterWorkspace(startedAt))RenderPage();
            SetStatus(officeMode||localOffice?connected:connected+" · 可以打开控制中心");
            if(TelemetryButton.IsEnabled)Send(new{type="telemetry.start"});
            if((officeMode||localOffice||automatic||current.Direct||card!=null&&videoSupported)&&pages.Current==ClientPage.Workspace)await StartVideoAsync();
        }catch(LocalDiscoveryUnavailableException) when(card?.PublicReady==true && !sessionReady && attempt==generation){
            // 发现未得到响应时先关闭本地会话，再以最初点击的公网电脑重试。认证拒绝和用户取消不会到达这里。
            await DisconnectAsync("本地原协议无响应，正在尝试公网");
            retryPublic=true;
        }catch(Exception ex){if(attempt!=generation)return;WriteProbe(false,ex.ToString());await DisconnectAsync("连接失败："+ex.GetBaseException().Message);if(probeReport!=null)Close();}
        finally{PublicCancel.Visibility=Visibility.Collapsed;connecting=false;LocalOfficeButton.IsEnabled=ConnectButton.IsEnabled=session==null&&!disconnecting;}
        if(retryPublic&&!closing&&pages.Current==ClientPage.Devices)await ConnectPublicAsync(false,card!.Host);
    }

    private void Fail(Exception error,int expected=-1)=>Dispatcher.BeginInvoke(async()=>{
        if(closed||(expected>=0&&generation!=expected)||(session==null&&playback==null))return;
        WriteProbe(false,error.ToString());
        await DisconnectAsync("播放失败："+error.GetBaseException().Message);if(probeReport!=null)Close();
    });
    private async void DisconnectClick(object sender,RoutedEventArgs e)=>await DisconnectAsync();
    private TaskCompletionSource? disconnectDone;
    private async Task DisconnectAsync(string finalStatus="已断开连接",bool switchingRoute=false)
    {
        if(disconnectDone!=null){await disconnectDone.Task;return;}
        disconnectDone=new(TaskCreationOptions.RunContinuationsAsynchronously);disconnecting=true;
        try{await FinishDisconnectAsync(finalStatus);}
        finally{
            if(!switchingRoute&&!closed&&!closing)ReturnFromSession();
            disconnecting=false;disconnectDone.TrySetResult();disconnectDone=null;
            LocalOfficeButton.IsEnabled=ConnectButton.IsEnabled=!connecting&&session==null;
        }
    }
    private async Task FinishDisconnectAsync(string finalStatus)
    {
        BindFusion();
        cancelConnect.Visibility=Visibility.Collapsed;
        localOfficeActive=false;sessionPublicTarget=null;
        deviceList?.Disconnect();renderDevices?.Invoke();
        bool failed=finalStatus.StartsWith("播放失败",StringComparison.Ordinal)||finalStatus.StartsWith("连接失败",StringComparison.Ordinal);
        if(session is DirectRemoteSession ending)ending.TraceStage($"WPF 断开 · {(failed?"失败":"正常")}");
        Task<bool>? saved=null;
        if(session is DirectRemoteSession original){
            var snapshot=ReadVideo(original,playback);
            var kind=finalStatus switch{
                _ when finalStatus.Contains("40 秒内未收到视频数据")=>VideoEvent.NoData,
                _ when finalStatus.Contains("15 秒内未输出首帧")=>VideoEvent.NoOutput,
                _ when failed=>VideoEvent.Failed,
                _=>VideoEvent.Disconnected
            };
            saved=VideoDiagnosticLog.WriteAsync(kind,snapshot,target:original.DiagnosticTag+" ");
        }
        BindDirectQuality(null);
        BindMediaRoute(default);TunnelRoute.Visibility=Visibility.Collapsed;
        ResetStillMode();SnapshotImage.Source=null;ClearTextInputBox();
        foreach(var item in metricCards.Values){item.Value.Text="--";item.Bar.Value=0;item.Detail.Text="等待数据";}
        SetDeviceConnected(false);
        videoOptions.Reset();RenderVideoOptions();EncodingNotice.Text="等待宿主配置；旧宿主需升级才能设置";EncodingStats.Text="尚未收到当前编码统计";
        ReleaseInput();pointerMotion.Reset(true);mappingPanel?.MouseVisibility(false);sessionReady=false;syncSessionHandle?.Invoke();credential="";Token.Clear();StunSettings.IsEnabled=false;StunNotice.Text="等待支持 STUN 配置的宿主";
        publicSnapshotSupported=false;auxPluginReady=false;textInputSupported=clipboardSupported=clipboardImageSupported=false;ResetClipboardFilesState();BindSessionPortForward(null);clipboardEpoch++;clipboardImages.Reset();lastSyncedClipboardText=lastSyncedClipboardImageHash=pendingClipboardPullId=null;lastWrittenLocalClipboardSeq=0;ClearTextInputBox();UpdateTextClipboardControls();
        generation++;
        finalStatus=securityClient?.FinalNotice??finalStatus;securityClient?.Bind(default);
        displayClient?.Bind(false);BindDisplayResolution();annotations?.Bind(false);var current=session;session=null;BindFiles(null);quick.Reset(false);ControllerStatus.Text=AssistanceStatus.Text="";
        var aux=auxPlugin;auxPlugin=null;if(aux!=null)try{await aux.DisposeAsync();}catch(Exception){}
        await StopPlaybackAsync();
        if(current!=null)await current.DisposeAsync();
        Token.IsEnabled=Mac.IsEnabled=savedName.IsEnabled=partner.IsEnabled=true;
        Address.IsEnabled=Port.IsEnabled=ConnectionMode.IsEnabled=Account.IsEnabled=TunnelFields.IsEnabled=true;
        AudioButton.IsEnabled=AudioEnabled.IsEnabled=DisconnectButton.IsEnabled=VideoStartButton.IsEnabled=VideoStopButton.IsEnabled=SnapshotButton.IsEnabled=TelemetryButton.IsEnabled=AutoSleep.IsEnabled=SleepButton.IsEnabled=false;
        UpdateConnectionMode();
        // 失败路径清理资源后仍保留具体原因；仅手动断开使用默认文字。
        if(activePublicHost.Length>0)finalStatus+=$" · {activePublicHost}";
        ShowPublicTarget("","未连接");SetStatus(finalStatus);
        Metrics.Text="已断开";
        VideoPlaceholder.Text=failed?finalStatus:"已断开连接，请返回设备重新连接";
        if(saved!=null && failed)
            Metrics.Text=await saved?"诊断日志："+VideoDiagnosticLog.FilePath:"诊断日志写入失败，请保留上方错误提示";
    }
    private async void Send(object value)
    {
        var current=session;if(current==null||!sessionReady||(!AllowInput&&ClientUi.IsInput(value)))return;
        try{await current.SendAsync(value);}catch(Exception ex){if(ReferenceEquals(current,session))Fail(ex);}
    }
    private void ReleaseInput()
    {
        ClosePen();CloseTablet();ResetPointer();ResetPeripherals();mappingPanel?.Release();keyboardSources?.Clear();mouseSources?.Clear();overrideLeft=false;
        relativePoint=null;
        virtualLt=virtualRt=0;held.Clear();virtualButtons=virtualLx=virtualLy=virtualRx=virtualRy=0;Array.Clear(sentButtons);left=right=middle=x1=x2=padConnected=false;previousPad=uint.MaxValue;rumbleUntil=0;GamepadInput.Vibrate(0,0);
        Send(new{type="input.release"});
    }

    private readonly bool[] sentButtons=new bool[6];
    private void Button(int code,bool down)
    {
        if(sentButtons[code]==down)return;sentButtons[code]=down;
        mouseSources?.Set("physical",code,down);
    }

    private async void Poll(object? sender,EventArgs e)
    {
        if(rumbleUntil>0&&Environment.TickCount64>=rumbleUntil){GamepadInput.Vibrate(0,0);rumbleUntil=0;}
        TickPortForwardMetrics();
        TickFusion();
        TickNativeWorkspace();
        if(session==null||!sessionReady)return;
        PollPeripherals();
        DeviceConnection.Text=$"手柄 {(padConnected?"已连接":"未检测到")} · 声音 {(soundOutput!=null?"播放中":"静音")} · 键鼠 {(StillPanel.Visibility==Visibility.Visible?"已暂停":inputEnabled?"已开启":"已关闭")}";
        if(playback==null)return;
        bool offerStill=UpdateStillAvailability();
        if(playback.Startup.Expired() is {} reason){
            if(playback.IsOffice)reason="未能在期限内显示完整办公画面，请检查网络与宿主桌面后重试";
            if(offerStill && session is DirectRemoteSession stalled)
            {
                _=VideoDiagnosticLog.WriteAsync(VideoEvent.NoData,ReadVideo(stalled,playback),target:stalled.DiagnosticTag+" ");
                if(StillPanel.Visibility!=Visibility.Visible)EnterStillMode("40 秒内未收到视频。辅助通道可用，点击下方按钮查看静态截图。");
                return;
            }
            var current=session;
            if(current.Direct||probeReport!=null){Fail(new TimeoutException(reason),generation);return;}
            ReleaseInput();VideoStopButton.IsEnabled=false;
            try{
                await current.StopMediaAsync();
                if(session!=current)return;
                await StopPlaybackAsync();
                if(session==current)SetStatus(reason);
            }catch(Exception error){if(session==current)Fail(error,generation);}
            return;
        }
        CheckEnhancementLayout();
        if(SmallWindow&&!SingleWindowSmallActive)
        {
            int sw=playback.RotationDegrees is 90 or 270?playback.Height:playback.Width;
            int sh=playback.RotationDegrees is 90 or 270?playback.Width:playback.Height;
            UpdateSmallAspect(sw,sh);
        }
        long now=Environment.TickCount64,frames=Interlocked.Read(ref playback.Frames),bytes=playback.IsOffice?playback.OfficeBytes:session.BytesReceived;
        if(probeReport!=null&&!probeFrameGenerationStarted&&frames>=30&&Environment.GetEnvironmentVariable("VD_PROBE_FRAMEGEN")=="1")
        {
            // 插件流探针沿用正式 UI 入口，不修改用户保存的偏好。
            probeFrameGenerationStarted=true;enhancementTesting=true;enhancementScale.SelectedIndex=0;enhancementFg.IsChecked=true;enhancementMode.SelectedIndex=0;enhancementTarget.SelectedIndex=Array.IndexOf(EnhancementTargets,60);StartInWindowFrameGeneration();
        }
        if(now-metricsTime>=1000){
            UpdateReceiverQuality(session as PluginRemoteSession);
            string rttSuffix=session is DirectRemoteSession direct && direct.TunnelRttMs is {} rtt?$" · 网络 RTT {rtt} ms":"";
            double seconds=(now-metricsTime)/1000d;
            string rate=session is DirectRemoteSession source
                ? $"实际视频 {source.VideoRate.Sample(now)} · 目标 {source.Quality?.Target}"
                : $"{(bytes-previousBytes)*8/seconds/1e6:F1} Mbps";
            long generated=Interlocked.Read(ref playback.GeneratedFrames);
            Metrics.Text=playback.IsOffice
                ? $"{VideoTransport.TierLabel(playback.OfficeTier)}{(playback.OfficeSampling is string sampling ? " " + sampling : "")} · {playback.Width}×{playback.Height} · {(frames-previousFrames)/seconds:F1} 次更新/秒 · 画面 {(bytes-previousBytes)*8/seconds/1000:F1} kbps · 上次接收至呈现 {playback.FrameLatency.LastMilliseconds:F1} ms"
                : $"{VideoTransport.Label(session.ActualTransport)} · H.264 {playback.Width}×{playback.Height} · 源呈现 {(frames-previousFrames)/seconds:F1} / 生成提交 {(generated-previousGeneratedFrames)/seconds:F1} FPS · 帧延迟 {playback.FrameLatency.LastMilliseconds:F1} ms（解码 {playback.DecodeTime.LastMilliseconds:F1} / 间隔 {playback.Presented.LastMilliseconds:F1} ms）{rttSuffix} · 替换 {playback.ReplacedDecodedFrames} / 过期插值 {Interlocked.Read(ref playback.SkippedInterpolations)} · {rate} · {(playback.DxgiOutput?"DXGI 纹理输出":"系统原生解码")} · 队列 {playback.Queued}";previousFrames=frames;previousGeneratedFrames=generated;previousBytes=bytes;metricsTime=now;
            if(session is DirectRemoteSession original){
                var snapshot=ReadVideo(original,playback);
                Metrics.Text+=Environment.NewLine+snapshot.Summary;
                if(!loggedPresentation && (StillPanel.Visibility!=Visibility.Visible || snapshot.Presented>0)){
                    loggedPresentation=snapshot.Presented>0;
                    _=VideoDiagnosticLog.WriteAsync(loggedPresentation?VideoEvent.Presented:VideoEvent.Waiting,snapshot,target:original.DiagnosticTag+" ");
                }
            }
        }
        // 办公模式完全静止时只需一次完整画面。额外的活动量与压缩方式由分项统计验收。
        bool rendered=playback.IsOffice ? frames>0 && playback.Width>0 && playback.Height>0 : frames>=30;
        if(probeReport!=null&&!connecting&&((probeSeconds==0&&rendered)||DateTime.UtcNow>probeDeadline)) {
            WriteProbe(rendered,rendered?null:"原生播放器未在期限内呈现足够画面");
            await DisconnectAsync();Close();
        }
    }
    private void WriteProbe(bool passed,string? error)
    {
        if(probeReport==null)return;
        File.WriteAllText(probeReport,JsonSerializer.Serialize(new{passed,error,frames=playback?.Frames??0,generated=playback?.GeneratedFrames??0,replacedDecoded=playback?.ReplacedDecodedFrames??0,skippedInterpolations=playback?.SkippedInterpolations??0,queueOverflows=playback?.QueueOverflows??0,queueHighWater=playback?.QueueHighWater??0,enhancementStatus=enhancementStatus.Text,probeFrameGenerationStarted,width=playback?.Width??0,height=playback?.Height??0,dxgiOutput=playback?.DxgiOutput??false,layout=playback?.LayoutDescription,audioPlaying=soundOutput?.PlaybackState==PlaybackState.Playing,bytes=session?.BytesReceived??0,audioBytes=Interlocked.Read(ref audioBytes),runtime=Environment.Version.ToString(),renderer=playback?.IsOffice==true?"Office+BGR32":"MediaFoundation+D3D11",office=playback?.OfficeReport,connectionMode=session?.Direct==true?"direct":"plugin",transport=session?.ActualTransport,videoPackets=(session as DirectRemoteSession)?.VideoDiagnostics,dropped=playback?.Dropped,timings=new{received=playback?.Received.Snapshot(),presented=playback?.Presented.Snapshot(),output=playback?.OutputPresented.Snapshot(),decode=playback?.DecodeTime.Snapshot(),queueWait=playback?.QueueWait.Snapshot(),frameLatency=playback?.FrameLatency.Snapshot()},gc=new[]{GC.CollectionCount(0)-initialGc[0],GC.CollectionCount(1)-initialGc[1],GC.CollectionCount(2)-initialGc[2]},checkedUtc=DateTime.UtcNow}));
    }
}
