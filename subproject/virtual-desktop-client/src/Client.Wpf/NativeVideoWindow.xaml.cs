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
    private readonly D3D11VideoHost video=new();
    private readonly DispatcherTimer poll=new(){Interval=TimeSpan.FromMilliseconds(16)};
    private readonly HashSet<int> held=[];
    private RemoteSession? session;
    private NativePlayback? playback;
    private BufferedWaveProvider? sound;
    private WaveOutEvent? soundOutput;
    private bool closing,closed,connecting;
    private int generation;
    private PluginSessionClient? auxPlugin;
    private bool auxPluginReady,textInputSupported,clipboardSupported,clipboardImageSupported,syncClipboard=true,touchPadImePending,isWritingLocalClipboard,pendingClipboardImagePull;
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
    private System.Windows.Interop.HwndSource? windowSource;
    private bool clipboardListenerAdded;

    public NativeVideoWindow(string address="192.168.1.101",int port=38960,string token="",bool automatic=false,string? probeReport=null,string? directAccount=null)
    {
        InitializeComponent();Address.Text=address;Port.Text=port.ToString();Token.Password=token;credential=token;
        this.automatic=automatic;this.probeReport=probeReport;
        VideoContainer.Child=video;video.InputMessage=HandleInput;video.TextInput=text=>SendTextInput(text);
        if(!automatic&&token.Length==0)LoadDevice();BuildInputTools();InitializeWindowsTools();InitializeVideoOptions();InitializeEnhancement();
        if(directAccount!=null){ConnectionMode.SelectedIndex=1;Account.Text=directAccount;}
        UpdateConnectionMode();
        Address.TextChanged+=(_,_)=>DeviceAddress.Text=Address.Text;DeviceAddress.Text=Address.Text;
        Activated+=(_,_)=>SyncLocalClipboardToHost();
        Deactivated+=(_,_)=>ReleaseInput();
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
        Loaded+=async(_,_)=>{poll.Tick+=Poll;poll.Start();if(automatic)await ConnectAsync();};
        Closing+=async(_,e)=>{
            if(closed)return;e.Cancel=true;if(closing)return;closing=true;poll.Stop();
            if(clipboardListenerAdded&&windowSource!=null){clipboardListenerAdded=false;RemoveClipboardFormatListener(windowSource.Handle);windowSource.RemoveHook(WindowClipboardHook);}
            try { await DisconnectAsync(); }
            catch(Exception error) { WriteProbe(false,error.ToString()); }
            // 清理可能同步完成；必须等 Closing 事件退栈后再发起真正关闭。
            closed=true;Dispatcher.BeginInvoke(new Action(Close),DispatcherPriority.Background);
        };
    }

    private async void ConnectClick(object sender,RoutedEventArgs e)=>await ConnectAsync();
    private async Task ConnectAsync()
    {
        if(connecting||session!=null)return;
        // 发起连接前快照模式、地址、端口和凭据并立即锁定表单，防止握手期间切换模式把账号发往错误宿主。
        bool directMode=IsDirectMode,tunnelMode=IsTunnelMode,reverseRelayMode=IsReverseRelayMode;
        string addressText=Address.Text.Trim();
        IPAddress address;
        if(reverseRelayMode)address=IPAddress.Loopback;
        else if(!IPAddress.TryParse(addressText,out address!)){Status.Text="请填写有效宿主 IP 和端口";return;}
        if(!int.TryParse(Port.Text,out int port)||port<1||port>65535){Status.Text="请填写有效宿主 IP 和端口";return;}
        string connectCredential=directMode?Account.Text.Trim():Token.Password;
        credential=connectCredential;
        if(directMode&&address.AddressFamily!=System.Net.Sockets.AddressFamily.InterNetwork){Status.Text="原协议直连需要 IPv4 地址";return;}
        if((directMode||!IPAddress.IsLoopback(address))&&connectCredential.Length==0){Status.Text=directMode?"请填写 Streamer 账户":"请填写你在宿主设置的 Token";return;}
        connecting=true;ConnectButton.IsEnabled=Address.IsEnabled=Port.IsEnabled=ConnectionMode.IsEnabled=Account.IsEnabled=TunnelFields.IsEnabled=false;SetDeviceConnected(false);
        int attempt=++generation;Interlocked.Exchange(ref audioBytes,0);
        try {
            session=CreateRemoteSession(address);var current=session;
            current.Video=bytes=>playback?.Feed(bytes);
            current.Sample=sample=>playback?.FeedSample(sample);
            current.Audio=bytes=>{Interlocked.Add(ref audioBytes,bytes.Length);var output=sound;if(output!=null){var copy=bytes.ToArray();output.AddSamples(copy,0,copy.Length);}};
            current.Status=text=>Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))Status.Text=text;});
            current.Feedback=(a,b)=>Dispatcher.BeginInvoke(()=>{if(VideoWindowActive){GamepadInput.Vibrate(a,b);rumbleUntil=Environment.TickCount64+150;}});
            current.Message=message=>Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))OnMessage(message);});
            current.Snapshot=bytes=>{var copy=bytes.ToArray();Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))ShowSnapshot(copy);});};
            current.ClipboardImage=bytes=>{var copy=bytes.ToArray();Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))HandleRemoteClipboardImage(copy);});};
            current.Failed=error=>Fail(error,attempt);Status.Text=directMode?"正在连接原协议…":"正在认证插件…";
            string connectHost=reverseRelayMode?address.ToString():addressText;
            await current.ConnectAsync(connectHost,port,connectCredential,startVideo:false);
            if(attempt!=generation||!ReferenceEquals(session,current))return;
            sessionReady=true;OnMessage(current.Capabilities);Token.Clear();credential="";SaveDevice();
            if(current.Direct&&!tunnelMode)_=ConnectAuxiliaryPluginAsync(connectHost,port is >=1024 and <=65535?port:38960,connectCredential,attempt);
            ConnectionBadge.Text="已连接";DisconnectButton.IsEnabled=true;SetDeviceConnected(true);ShowWorkspace();
            SetStatus("已连接，可以开始视频或打开控制中心");
            if(TelemetryButton.IsEnabled)Send(new{type="telemetry.start"});
            if(automatic||current.Direct)await StartVideoAsync();
        }catch(Exception ex){WriteProbe(false,ex.ToString());await DisconnectAsync("连接失败："+ex.GetBaseException().Message);if(probeReport!=null)Close();}
        finally{connecting=false;ConnectButton.IsEnabled=session==null;}
    }

    private void Fail(Exception error,int expected=-1)=>Dispatcher.BeginInvoke(async()=>{
        if(closed||(expected>=0&&generation!=expected)||(session==null&&playback==null))return;
        WriteProbe(false,error.ToString());
        await DisconnectAsync("播放失败："+error.GetBaseException().Message);if(probeReport!=null)Close();
    });
    private async void DisconnectClick(object sender,RoutedEventArgs e)=>await DisconnectAsync();
    private async Task DisconnectAsync(string finalStatus="已断开连接")
    {
        SetDeviceConnected(false);
        videoOptions.Reset();RenderVideoOptions();EncodingNotice.Text="等待宿主配置；旧宿主需升级才能设置";EncodingStats.Text="尚未收到当前编码统计";
        ReleaseInput();sessionReady=false;credential="";Token.Clear();StunSettings.IsEnabled=false;StunNotice.Text="等待支持 STUN 配置的宿主";
        auxPluginReady=false;textInputSupported=clipboardSupported=clipboardImageSupported=pendingClipboardImagePull=false;lastSyncedClipboardText=lastSyncedClipboardImageHash=pendingClipboardPullId=null;UpdateTextClipboardControls();
        generation++;
        var aux=auxPlugin;auxPlugin=null;if(aux!=null)try{await aux.DisposeAsync();}catch(Exception){}
        var current=session;session=null;await StopPlaybackAsync();
        if(current!=null)await current.DisposeAsync();
        ConnectButton.IsEnabled=Address.IsEnabled=Port.IsEnabled=ConnectionMode.IsEnabled=Account.IsEnabled=TunnelFields.IsEnabled=true;
        AudioButton.IsEnabled=AudioEnabled.IsEnabled=DisconnectButton.IsEnabled=VideoStartButton.IsEnabled=VideoStopButton.IsEnabled=SnapshotButton.IsEnabled=TelemetryButton.IsEnabled=AutoSleep.IsEnabled=SleepButton.IsEnabled=false;
        // 失败路径清理资源后仍保留具体原因；仅手动断开使用默认文字。
        ConnectionBadge.Text="未连接";SetStatus(finalStatus);
    }
    private async void Send(object value)
    {
        var current=session;if(current==null||!sessionReady)return;
        try{await current.SendAsync(value);}catch(Exception ex){if(ReferenceEquals(current,session))Fail(ex);}
    }
    private void ReleaseInput()
    {
        relativePoint=null;
        virtualLt=virtualRt=0;held.Clear();virtualButtons=virtualLx=virtualLy=virtualRx=virtualRy=0;Array.Clear(sentButtons);left=right=middle=x1=x2=padConnected=false;previousPad=uint.MaxValue;rumbleUntil=0;GamepadInput.Vibrate(0,0);
        Send(new{type="input.release"});
    }

    private readonly bool[] sentButtons=new bool[6];
    private void Button(int code,bool down)
    {
        if(sentButtons[code]==down)return;sentButtons[code]=down;
        Send(new{type="input.send",kind=down?"MouseDown":"MouseUp",code});
    }

    private async void Poll(object? sender,EventArgs e)
    {
        if(rumbleUntil>0&&Environment.TickCount64>=rumbleUntil){GamepadInput.Vibrate(0,0);rumbleUntil=0;}
        if(session==null||!sessionReady)return;
        if(VideoWindowActive&&GamepadInput.TryRead(out var state)) {
            if(!padConnected||state.Packet!=previousPad) {
                previousPad=state.Packet;var pad=state.Pad;
                Send(new{type="input.send",kind="Gamepad",buttons=pad.Buttons|virtualButtons,leftTrigger=Math.Max(pad.LeftTrigger,virtualLt),rightTrigger=Math.Max(pad.RightTrigger,virtualRt),leftX=virtualLx!=0?virtualLx:pad.LeftX,leftY=virtualLy!=0?virtualLy:pad.LeftY,rightX=virtualRx!=0?virtualRx:pad.RightX,rightY=virtualRy!=0?virtualRy:pad.RightY});
            }
            padConnected=true;
        }else if(padConnected){padConnected=false;Send(new{type="input.send",kind="Gamepad"});
        }
        DeviceConnection.Text=$"手柄 {(padConnected?"已连接":"未检测到")} · 声音 {(soundOutput!=null?"播放中":"静音")} · 键鼠 {(inputEnabled?"已开启":"已关闭")}";
        if(playback==null)return;
        CheckEnhancementLayout();
        long now=Environment.TickCount64,frames=Interlocked.Read(ref playback.Frames),bytes=session.BytesReceived;
        if(probeReport!=null&&!probeFrameGenerationStarted&&frames>=30&&Environment.GetEnvironmentVariable("VD_PROBE_FRAMEGEN")=="1")
        {
            // 插件流探针沿用正式 UI 入口，不修改用户保存的偏好。
            probeFrameGenerationStarted=true;enhancementTesting=true;enhancementScale.SelectedIndex=0;enhancementFg.IsChecked=true;enhancementMode.SelectedIndex=0;enhancementTarget.SelectedIndex=Array.IndexOf(EnhancementTargets,60);StartInWindowFrameGeneration();
        }
        if(now-metricsTime>=1000){double seconds=(now-metricsTime)/1000d;long generated=Interlocked.Read(ref playback.GeneratedFrames);Metrics.Text=$"{VideoTransport.Label(session.ActualTransport)} · H.264 {playback.Width}×{playback.Height} · 源呈现 {(frames-previousFrames)/seconds:F1} / 生成提交 {(generated-previousGeneratedFrames)/seconds:F1} FPS · 帧延迟 {playback.FrameLatency.LastMilliseconds:F1} ms（解码 {playback.DecodeTime.LastMilliseconds:F1} / 间隔 {playback.Presented.LastMilliseconds:F1} ms） · 替换 {playback.ReplacedDecodedFrames} / 过期插值 {Interlocked.Read(ref playback.SkippedInterpolations)} · {(bytes-previousBytes)*8/seconds/1e6:F1} Mbps · {(playback.DxgiOutput?"DXGI 纹理输出":"系统原生解码")} · 队列 {playback.Queued}";previousFrames=frames;previousGeneratedFrames=generated;previousBytes=bytes;metricsTime=now;}
        if(probeReport!=null&&!connecting&&((probeSeconds==0&&frames>=30)||DateTime.UtcNow>probeDeadline)) {
            WriteProbe(frames>=30,frames>=30?null:"原生播放器未在期限内呈现足够画面");
            await DisconnectAsync();Close();
        }
    }
    private void WriteProbe(bool passed,string? error)
    {
        if(probeReport==null)return;
        File.WriteAllText(probeReport,JsonSerializer.Serialize(new{passed,error,frames=playback?.Frames??0,generated=playback?.GeneratedFrames??0,replacedDecoded=playback?.ReplacedDecodedFrames??0,skippedInterpolations=playback?.SkippedInterpolations??0,queueOverflows=playback?.QueueOverflows??0,queueHighWater=playback?.QueueHighWater??0,enhancementStatus=enhancementStatus.Text,probeFrameGenerationStarted,width=playback?.Width??0,height=playback?.Height??0,dxgiOutput=playback?.DxgiOutput??false,layout=playback?.LayoutDescription,audioPlaying=soundOutput?.PlaybackState==PlaybackState.Playing,bytes=session?.BytesReceived??0,audioBytes=Interlocked.Read(ref audioBytes),runtime=Environment.Version.ToString(),renderer="MediaFoundation+D3D11",connectionMode=session?.Direct==true?"direct":"plugin",transport=session?.ActualTransport,videoPackets=(session as DirectRemoteSession)?.VideoDiagnostics,dropped=playback?.Dropped,timings=new{received=playback?.Received.Snapshot(),presented=playback?.Presented.Snapshot(),output=playback?.OutputPresented.Snapshot(),decode=playback?.DecodeTime.Snapshot(),queueWait=playback?.QueueWait.Snapshot(),frameLatency=playback?.FrameLatency.Snapshot()},gc=new[]{GC.CollectionCount(0)-initialGc[0],GC.CollectionCount(1)-initialGc[1],GC.CollectionCount(2)-initialGc[2]},checkedUtc=DateTime.UtcNow}));
    }
}
