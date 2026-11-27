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
    private bool left,right,middle,padConnected;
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
        if(!automatic&&token.Length==0)LoadDevice();BuildInputTools();
        Address.TextChanged+=(_,_)=>DeviceAddress.Text=Address.Text;DeviceAddress.Text=Address.Text;
        Deactivated+=(_,_)=>ReleaseInput();
        PreviewKeyDown+=(_,e)=>{if(e.Key!=System.Windows.Input.Key.Escape)return;if(drawerOpen)SetDrawer(false);else if(WorkspacePanel.Visibility==Visibility.Visible)HomeClick(this,new RoutedEventArgs());e.Handled=true;};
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
        connecting=true;ConnectButton.IsEnabled=false;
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
            ConnectionBadge.Text="已连接";DisconnectButton.IsEnabled=true;ShowWorkspace();
            Status.Text="已连接，可以开始视频或打开控制中心";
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
        ReleaseInput();credential="";Token.Clear();
        generation++;
        var current=session;session=null;await StopPlaybackAsync();
        if(current!=null)await current.DisposeAsync();
        ConnectButton.IsEnabled=Address.IsEnabled=Port.IsEnabled=true;
        AudioButton.IsEnabled=AudioEnabled.IsEnabled=DisconnectButton.IsEnabled=VideoStartButton.IsEnabled=VideoStopButton.IsEnabled=SnapshotButton.IsEnabled=TelemetryButton.IsEnabled=AutoSleep.IsEnabled=SleepButton.IsEnabled=false;
        ConnectionBadge.Text="未连接";
    }
    private async void Send(object value)
    {
        var current=session;if(current==null)return;
        try{await current.SendAsync(value);}catch(Exception ex){if(ReferenceEquals(current,session))Fail(ex);}
    }
    private void ReleaseInput()
    {
        held.Clear();virtualButtons=virtualLx=virtualLy=virtualRx=virtualRy=0;Array.Clear(sentButtons);left=right=middle=padConnected=false;previousPad=uint.MaxValue;rumbleUntil=0;GamepadInput.Vibrate(0,0);
        Send(new{type="input.release"});
    }
    private void HandleInput(int message,nint wParam,nint lParam)
    {
        if(session==null||!IsActive)return;
        switch(message) {
            case 0x100:case 0x104:case 0x101:case 0x105:
                int code=(int)wParam;bool down=message is 0x100 or 0x104;
                if(code==0)return;if(down&&!held.Add(code))return;if(!down)held.Remove(code);
                Send(new{type="input.send",kind=down?"KeyDown":"KeyUp",code});break;
            case 0x201:left=true;Pointer(lParam);break;case 0x202:left=false;Pointer(lParam);break;
            case 0x204:right=true;Pointer(lParam);break;case 0x205:right=false;Pointer(lParam);break;
            case 0x207:middle=true;Pointer(lParam);break;case 0x208:middle=false;Pointer(lParam);break;
            case 0x200:Pointer(lParam);break;
            case 0x20a:Send(new{type="input.send",kind="Scroll",y=(short)((long)wParam>>16)/120f});break;
            case 0x8:case 0x215:case 0x1f:ReleaseInput();break;
        }
    }
    private void Pointer(nint coordinates)
    {
        if(playback==null||playback.Width==0)return;
        GetClientRect(video.VideoHandle,out var rect);
        double scale=Math.Min((double)rect.Right/playback.Width,(double)rect.Bottom/playback.Height);
        double width=playback.Width*scale,height=playback.Height*scale;if(width<=0||height<=0)return;
        double px=((short)(long)coordinates-(rect.Right-width)/2)/width,py=((short)((long)coordinates>>16)-(rect.Bottom-height)/2)/height;
        if(!sentButtons.Any(value=>value)&&(px<0||px>1||py<0||py>1)){left=right=middle=false;return;}
        float x=(float)Math.Clamp(px,0,1),y=(float)Math.Clamp(py,0,1);
        Send(new{type="input.send",kind="MouseMove",x,y});
        // 按钮仅在状态切换时发送，避免每次鼠标移动重复注入按下事件。
        Button(1,left);Button(2,right);Button(3,middle);
    }
    private readonly bool[] sentButtons=new bool[4];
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
                Send(new{type="input.send",kind="Gamepad",buttons=pad.Buttons|virtualButtons,leftTrigger=pad.LeftTrigger,rightTrigger=pad.RightTrigger,leftX=virtualLx!=0?virtualLx:pad.LeftX,leftY=virtualLy!=0?virtualLy:pad.LeftY,rightX=virtualRx!=0?virtualRx:pad.RightX,rightY=virtualRy!=0?virtualRy:pad.RightY});
            }
            padConnected=true;
        }else if(padConnected){padConnected=false;Send(new{type="input.send",kind="Gamepad"});
        }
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
