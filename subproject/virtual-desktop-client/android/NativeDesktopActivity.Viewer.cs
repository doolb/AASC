using Android.Content;
using Android.Graphics;
using Android.Media;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Native;
using Button=Android.Widget.Button;
using Color=Android.Graphics.Color;
using View=Android.Views.View;

namespace VirtualDesktopClient.Android;

public sealed partial class NativeDesktopActivity
{
    private NativeSession? session;
    private CancellationTokenSource? viewing;
    private PhoneRequest? nextScreen;
    private TextView line=null!,stats=null!;
    private Button pauseButton=null!,calibration=null!;
    private ImageView? desktopImage;
    private Bitmap? bitmap;
    private int[] pixelBuffer=[];
    private AudioTrack? speaker;
    private int remoteWidth,remoteHeight;
    private long draws;
    private bool resumed;
    private static byte[] DecodeJpeg(byte[] data,int w,int h)
    {
        int area=PixelSurface.Area(w,h);
        using var bounds=new BitmapFactory.Options{InJustDecodeBounds=true};
        BitmapFactory.DecodeByteArray(data,0,data.Length,bounds)?.Dispose();
        if(bounds.OutWidth!=w || bounds.OutHeight!=h || bounds.OutMimeType!="image/jpeg")
            throw new InvalidDataException("VNC JPEG 尺寸或格式不符");
        using var map=BitmapFactory.DecodeByteArray(data,0,data.Length);
        if(map==null || map.Width!=w || map.Height!=h)throw new InvalidDataException("VNC JPEG 解码失败");
        var words=new int[area];
        map.GetPixels(words,0,w,0,0,w,h);
        var bytes=new byte[area*4];
        System.Buffer.BlockCopy(words,0,bytes,0,bytes.Length);
        return bytes;
    }

    private void DrawDesktop(NativeSession item)
    {
        try
        {
            item.Surface.Drain((pixels,w,h,region)=>{
                if(bitmap==null || bitmap.Width!=w || bitmap.Height!=h)
                {
                    remoteWidth=w;remoteHeight=h;
                    var old=bitmap;
                    bitmap=Bitmap.CreateBitmap(w,h,Bitmap.Config.Argb8888!);
                    bitmap.Density=0;
                    desktopImage!.SetImageBitmap(bitmap);
                    UpdateScale();
                    old?.Dispose();
                    ResetPointer();
                }
                int offset=region.Y*w+region.X,area=region.Width*region.Height;
                if(area<=262144 && area*2<pixels.Length)
                {
                    // JNI 可能复制整个托管数组。小范围变化只交给它当前会话的局部缓存。
                    if(pixelBuffer.Length<area || pixelBuffer.Length>Math.Max(1024,4*area))
                        pixelBuffer=new int[(area+1023)&~1023];
                    for(int row=0;row<region.Height;row++)
                        Array.Copy(pixels,offset+row*w,pixelBuffer,row*region.Width,region.Width);
                    bitmap.SetPixels(pixelBuffer,0,region.Width,region.X,region.Y,region.Width,region.Height);
                }
                else bitmap.SetPixels(pixels,offset,w,region.X,region.Y,region.Width,region.Height);
                desktopImage!.Invalidate();
                item.Shown();draws++;
            });
        }
        catch(Exception e){item.Fail(e);}
    }
    private void StopViewer()
    {
        nextScreen=null;
        session?.Dispose();viewing?.Cancel();
    }
    private async void StartViewer(NativeProfile p,string secret,PhoneRequest? choice)
    {
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(closed.Token);
        var token=lifetime.Token;
        viewing=lifetime;
        NativeSession item=null!;
        bool Current()=>session==item && !token.IsCancellationRequested;
        void Post(Action action)=>RunOnUiThread(()=>{if(Current())action();});
        void Status(string text)=>Post(()=>line.Text=text);
        item=new NativeSession(profiles,p,Status,DecodeJpeg){ConfirmRdp=ConfirmCertificate};
        session=item;
        nextScreen=null;draws=remoteWidth=remoteHeight=0;
        NativeVideoPane? main=null,small=null;
        string message="连接已断开";
        bool failed=false;
        try
        {
            var outer=ui.Column();
            outer.SetBackgroundColor(Color.ParseColor("#0C1423"));
            outer.SetPadding(ui.Dp(4),0,ui.Dp(4),0);
            line=ui.Text("正在连接 "+p.Label,13,"#F1F5FC");
            line.SetMaxLines(2);outer.AddView(line);
            stats=ui.Text(p.ProtocolLabel,12,"#A9BCDD");
            stats.SetMaxLines(2);
            bool expanded=false;
            stats.Click+=(_,_)=>{expanded=!expanded;stats.SetMaxLines(expanded?8:2);};
            outer.AddView(stats);
            var stage=new FrameLayout(this);
            stage.SetBackgroundColor(Color.Black);
            outer.AddView(stage,new LinearLayout.LayoutParams(-1,0,1));
            if(choice==null)
            {
                desktopImage=new ImageView(this);
                desktopImage.SetScaleType(ImageView.ScaleType.FitCenter);
                desktopImage.LayoutChange+=(_,_)=>UpdateScale();
                stage.AddView(desktopImage,new FrameLayout.LayoutParams(-1,-1));
                int pending=0;
                item.Surface.Changed+=()=>{
                    if(Interlocked.Exchange(ref pending,1)==0)Post(()=>{
                        Volatile.Write(ref pending,0);
                        DrawDesktop(item);
                    });
                };
                AttachPointer(desktopImage,item,false);
            }
            else
            {
                main=new NativeVideoPane(stage,gen=>{if(Current()){item.Shown();item.Phone?.Presented(gen);}},item.Fail,Status);
                AttachPointer(main.View,item,PhoneModes.Relative(choice.Mode));
                if(choice.Preview!=null)
                {
                    var picture=new FrameLayout(this){Clickable=true};
                    picture.SetBackgroundColor(Color.Black);
                    stage.AddView(picture,new FrameLayout.LayoutParams(ui.Dp(128),ui.Dp(76),GravityFlags.Top|GravityFlags.End));
                    void Hide()=>Post(()=>{Visible(picture,false);line.Text="预览已关闭，保留主画面";});
                    small=new NativeVideoPane(picture,_=>{},_=>Hide(),_=>{});
                    item.PreviewEnded+=Hide;
                }
                item.Format+=(preview,gen,w,h)=>{
                    if(!preview)Post(()=>{remoteWidth=w;remoteHeight=h;ResetPointer();});
                    (preview?small:main)?.Format(gen,w,h);
                };
                item.Video+=s=>(s.Preview?small:main)?.Feed(s);
                if(choice.Audio)
                {
                    using var formatBuilder=new AudioFormat.Builder();
                    formatBuilder.SetSampleRate(48000);
                    formatBuilder.SetEncoding(global::Android.Media.Encoding.Pcm16bit);
                    formatBuilder.SetChannelMask(ChannelOut.Stereo);
                    using var format=formatBuilder.Build()??throw new IOException("无法初始化 PCM 格式");
                    using var builder=new AudioTrack.Builder();
                    builder.SetAudioFormat(format);
                    builder.SetBufferSizeInBytes(38400);
                    builder.SetTransferMode(AudioTrackMode.Stream);
                    speaker=builder.Build()??throw new IOException("无法初始化手机音频播放");
                    speaker.Play();
                    item.Audio+=pcm=>{if(item.Active)speaker?.Write(pcm,0,pcm.Length,WriteMode.NonBlocking);};
                }
            }
            BuildTools(outer,item,choice);
            Window?.AddFlags(WindowManagerFlags.KeepScreenOn);
            SetContentView(outer);
            item.Focus(resumed && HasWindowFocus);
            if(main!=null)
            {
                await Task.WhenAll(main.Ready,small?.Ready??Task.CompletedTask).WaitAsync(TimeSpan.FromSeconds(8),token);
            }
            token.ThrowIfCancellationRequested();
            _=MonitorViewer(item,main,token);
            // 解析 RFB 和原生回调不能占用 Android 主线程。
            string? revision=topology?.Revision;
            await Task.Run(()=>item.RunAsync(secret,choice,revision),token);
        }
        catch(Exception)when(token.IsCancellationRequested){}
        catch(Exception e)
        {
            failed=true;nextScreen=null;
#if VD_TEST_PROFILE
            nativeError=e.GetType().Name;
#endif
            message=e.Message;
            if(item.Certificate.Length>0)message+="\n证书 SHA-256 · "+item.Certificate;
        }
        finally
        {
            item.Dispose();lifetime.Cancel();viewing=null;
            RestoreBars();StopInput();
            try{if(main!=null)await main.StopAsync();}catch(Exception){}
            try{if(small!=null)await small.StopAsync();}catch(Exception){}
            try{speaker?.Stop();speaker?.Release();speaker?.Dispose();}catch(Exception){}
            speaker=null;
            desktopImage?.SetImageDrawable(null);desktopImage=null;
            bitmap?.Dispose();bitmap=null;pixelBuffer=[];
            session=null;
            Window?.ClearFlags(WindowManagerFlags.KeepScreenOn);
        }
        if(IsFinishing || IsDestroyed || closed.IsCancellationRequested){p.PhoneLogin?.Dispose();return;}
        if(resumed && nextScreen is {} next)
        {
            StartViewer(p,"",next);
            return;
        }
        p.PhoneLogin?.Dispose();
        SetContentView(form);
        result.Text=message;
        if(choice!=null)ResetScreens();
        if(failed){Notice(message);form.Post(()=>form.FullScroll(FocusSearchDirection.Down));}
    }
    private async Task MonitorViewer(NativeSession item,NativeVideoPane? pane,CancellationToken token)
    {
        bool saved=false;
        long tick=Environment.TickCount64,bytes=0,frames=0;
        try
        {
            while(!token.IsCancellationRequested)
            {
                await Task.Delay(500,token);
                if(session!=item || token.IsCancellationRequested)return;
                item.Clipboard?.Poll();
                if(!saved && (pane?.Displayed??draws)>0)
                {
                    saved=true;
                    try
                    {
                        if(item.SaveConnected() && current.Id==item.Profile.Id)
                        {
                            current=item.Profile;
                            if(current.Protocol=="rdp")serverPin.Text=current.ServerPin;
                            UpdatePasswordHint();
                        }
                    }
                    catch(Exception){Notice(item.Profile.RememberPassword?"已连接，但本机密码保存失败":"无法保存最近设备");}
                }
                if(calibration!=null)Visible(calibration,item.Phone?.Calibrating==true);
                long now=Environment.TickCount64;
                if(now-tick<950)continue;
                long received=item.Bytes,n=pane?.Displayed??draws;
                string info=item.Profile.Protocol switch{
                    "scrcpy"=>NativeChoices.ModeName(item.Phone?.Mode??"view"),
                    "vnc"=>item.SecurityLabel+" · "+(item.Clipboard?.Label??"等待剪贴板"),
                    _=>item.Profile.Nla?"NLA":"TLS"};
                string rtt=item.Rtt is long ms?$" · {ms} ms":"";
                string rates=item.Rates(now-tick,n-frames,pane?.QueueInfo??"");
                stats.Text=$"{remoteWidth}×{remoteHeight} · {(received-bytes)*0.008/(now-tick):F2} Mbps · {rates} · {info} · {item.Route}{rtt}";
                bytes=received;frames=n;tick=now;
            }
        }
        catch(Exception)when(token.IsCancellationRequested){}
        catch(Exception e){item.Fail(e);}
    }
    public override void OnWindowFocusChanged(bool hasFocus)
    {
        base.OnWindowFocusChanged(hasFocus);
        if(!hasFocus && session!=null)ClearInteraction();
        session?.Focus(resumed && hasFocus);
        if(hasFocus && resumed && session is {} item)SyncAndroidClipboardOnResume(item);
    }
    protected override void OnResume(){base.OnResume();resumed=true;session?.Focus(HasWindowFocus);}
    protected override void OnPause()
    {
        resumed=false;password.Text="";
        session?.Focus(false);
        if(session!=null)ClearInteraction();
        base.OnPause();
    }
    protected override void OnStop()
    {
        if(session==null && NativeChoices.IsPhone(Route)){InvalidatePhone();phoneToken.Text="";}
        StopViewer();base.OnStop();
    }
    public override void OnBackPressed()
    {
        if(expanded){ToggleBars();return;}
        if(session!=null){StopViewer();return;}
        Finish();
    }
    protected override void OnDestroy(){closed.Cancel();profiles.ReleaseAdb();phoneLogin?.Dispose();StopViewer();base.OnDestroy();}
}
