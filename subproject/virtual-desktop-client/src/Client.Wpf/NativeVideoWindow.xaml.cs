using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Threading;
using VirtualDesktopClient.Shared;
using NAudio.Wave;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow : Window
{
    private readonly D3D11VideoHost video=new();
    private readonly DispatcherTimer poll=new(){Interval=TimeSpan.FromMilliseconds(16)};
    private readonly HashSet<int> held=[];
    private PluginSessionClient? session;
    private NativePlayback? playback;
    private BufferedWaveProvider? sound;
    private WaveOutEvent? soundOutput;
    private bool closing,closed,connecting;
    private int generation;
    private bool left,right,middle,x1,x2,padConnected;
    private uint previousPad=uint.MaxValue;
    private long rumbleUntil,metricsTime,previousFrames,previousBytes;
    private string credential;
    private readonly bool automatic;
    private readonly string? probeReport;
    private DateTime probeDeadline;
    [DllImport("user32.dll")]private static extern uint MapVirtualKey(uint key,uint mode);
    [DllImport("user32.dll")]private static extern bool GetClientRect(nint window,out Vortice.RawRect rect);

    public NativeVideoWindow(string address="192.168.1.101",int port=38960,string token="",bool automatic=false,string? probeReport=null)
    {
        InitializeComponent();Address.Text=address;Port.Text=port.ToString();Token.Password=token;credential=token;
        this.automatic=automatic;this.probeReport=probeReport;
        VideoContainer.Child=video;video.InputMessage=HandleInput;
        if(!automatic&&token.Length==0)LoadDevice();BuildInputTools();InitializeWindowsTools();InitializeVideoOptions();
        Address.TextChanged+=(_,_)=>DeviceAddress.Text=Address.Text;DeviceAddress.Text=Address.Text;
        Deactivated+=(_,_)=>ReleaseInput();
        PreviewKeyDown+=LocalKeyDown;
        Loaded+=async(_,_)=>{poll.Tick+=Poll;poll.Start();if(automatic)await ConnectAsync();};
        Closing+=async(_,e)=>{
            if(closed)return;e.Cancel=true;if(closing)return;closing=true;poll.Stop();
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
        if(!IPAddress.TryParse(Address.Text,out var address)||!int.TryParse(Port.Text,out int port)||port<1||port>65535){Status.Text="请填写有效宿主 IP 和端口";return;}
        credential=Token.Password;
        if(!IPAddress.IsLoopback(address)&&credential.Length==0){Status.Text="请填写你在宿主设置的 Token";return;}
        connecting=true;ConnectButton.IsEnabled=false;SetDeviceConnected(false);
        int attempt=++generation;
        try {
            session=new PluginSessionClient();var current=session;
            current.Video=bytes=>playback?.Feed(bytes);
            current.Audio=bytes=>{var output=sound;if(output!=null){var copy=bytes.ToArray();output.AddSamples(copy,0,copy.Length);}};
            current.Status=text=>Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))Status.Text=text;});
            current.Feedback=(a,b)=>Dispatcher.BeginInvoke(()=>{if(IsActive){GamepadInput.Vibrate(a,b);rumbleUntil=Environment.TickCount64+150;}});
            current.Message=message=>Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))OnMessage(message);});
            current.Snapshot=bytes=>{var copy=bytes.ToArray();Dispatcher.BeginInvoke(()=>{if(ReferenceEquals(session,current))ShowSnapshot(copy);});};
            current.Failed=error=>Fail(error,attempt);Status.Text="正在认证插件…";
            await current.ConnectAsync(Address.Text,port,credential,startVideo:false);
            OnMessage(current.Capabilities);Token.Clear();credential="";SaveDevice();Address.IsEnabled=Port.IsEnabled=false;
            ConnectionBadge.Text="已连接";DisconnectButton.IsEnabled=true;SetDeviceConnected(true);ShowWorkspace();
            SetStatus("已连接，可以开始视频或打开控制中心");
            if(TelemetryButton.IsEnabled)Send(new{type="telemetry.start"});
            if(automatic)await StartVideoAsync();
        }catch(Exception ex){Status.Text="连接失败："+ex.Message;WriteProbe(false,ex.GetType().Name+": "+ex.Message);await DisconnectAsync();}
        finally{connecting=false;ConnectButton.IsEnabled=session==null;}
    }

    private void Fail(Exception error,int expected=-1)=>Dispatcher.BeginInvoke(async()=>{
        if(closed||(expected>=0&&generation!=expected)||(session==null&&playback==null))return;
        Status.Text="播放失败："+error.Message;WriteProbe(false,error.ToString());
        await DisconnectAsync();if(probeReport!=null)Close();
    });
    private async void DisconnectClick(object sender,RoutedEventArgs e)=>await DisconnectAsync();
    private async Task DisconnectAsync()
    {
        SetDeviceConnected(false);
        videoOptions.Reset();RenderVideoOptions();EncodingNotice.Text="等待宿主配置；旧宿主需升级才能设置";EncodingStats.Text="尚未收到当前编码统计";
        ReleaseInput();credential="";Token.Clear();
        generation++;
        var current=session;session=null;await StopPlaybackAsync();
        if(current!=null)await current.DisposeAsync();
        ConnectButton.IsEnabled=Address.IsEnabled=Port.IsEnabled=true;
        AudioButton.IsEnabled=AudioEnabled.IsEnabled=DisconnectButton.IsEnabled=VideoStartButton.IsEnabled=VideoStopButton.IsEnabled=SnapshotButton.IsEnabled=TelemetryButton.IsEnabled=AutoSleep.IsEnabled=SleepButton.IsEnabled=false;
        ConnectionBadge.Text="未连接";SetStatus("已断开连接");
    }
    private async void Send(object value)
    {
        var current=session;if(current==null)return;
        try{await current.SendAsync(value);}catch(Exception ex){if(ReferenceEquals(current,session))Fail(ex);}
    }
    private void ReleaseInput()
    {
        relativePoint=null;virtualLt=virtualRt=0;held.Clear();virtualButtons=virtualLx=virtualLy=virtualRx=virtualRy=0;Array.Clear(sentButtons);left=right=middle=x1=x2=padConnected=false;previousPad=uint.MaxValue;rumbleUntil=0;GamepadInput.Vibrate(0,0);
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
        if(session==null)return;
        if(IsActive&&GamepadInput.TryRead(out var state)) {
            if(!padConnected||state.Packet!=previousPad) {
                previousPad=state.Packet;var pad=state.Pad;
                Send(new{type="input.send",kind="Gamepad",buttons=pad.Buttons|virtualButtons,leftTrigger=Math.Max(pad.LeftTrigger,virtualLt),rightTrigger=Math.Max(pad.RightTrigger,virtualRt),leftX=virtualLx!=0?virtualLx:pad.LeftX,leftY=virtualLy!=0?virtualLy:pad.LeftY,rightX=virtualRx!=0?virtualRx:pad.RightX,rightY=virtualRy!=0?virtualRy:pad.RightY});
            }
            padConnected=true;
        }else if(padConnected){padConnected=false;Send(new{type="input.send",kind="Gamepad"});
        }
        DeviceConnection.Text=$"手柄 {(padConnected?"已连接":"未检测到")} · 声音 {(soundOutput!=null?"播放中":"静音")} · 键鼠 {(inputEnabled?"已开启":"已关闭")}";
        if(playback==null)return;
        long now=Environment.TickCount64,frames=Interlocked.Read(ref playback.Frames),bytes=session.BytesReceived;
        if(now-metricsTime>=1000){double seconds=(now-metricsTime)/1000d;Metrics.Text=$"H.264 {playback.Width}×{playback.Height} · {(frames-previousFrames)/seconds:F1} FPS · {(bytes-previousBytes)*8/seconds/1e6:F1} Mbps · {(playback.DxgiOutput?"DXGI 纹理输出":"系统原生解码")} · 队列 {playback.Queued}";previousFrames=frames;previousBytes=bytes;metricsTime=now;}
        if(probeReport!=null&&!connecting&&(frames>=30||DateTime.UtcNow>probeDeadline)) {
            WriteProbe(frames>=30,frames>=30?null:"原生播放器未在期限内呈现足够画面");
            await DisconnectAsync();Close();
        }
    }
    private void WriteProbe(bool passed,string? error)
    {
        if(probeReport==null)return;
        File.WriteAllText(probeReport,JsonSerializer.Serialize(new{passed,error,frames=playback?.Frames??0,width=playback?.Width??0,height=playback?.Height??0,dxgiOutput=playback?.DxgiOutput??false,audioPlaying=soundOutput?.PlaybackState==PlaybackState.Playing,bytes=session?.BytesReceived??0,runtime=Environment.Version.ToString(),renderer="MediaFoundation+D3D11",checkedUtc=DateTime.UtcNow}));
    }
}
