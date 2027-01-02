using System.IO;
using System.Threading.Channels;

namespace VirtualDesktopClient.Native;

internal sealed record PhoneSample(byte[] Data,long TimeUs,bool KeyFrame,int Width,int Height,int Generation,bool Preview);
internal sealed record PhoneRequest(string Screen,string? Preview,string Mode,bool Audio,int MaxSize,int Fps,int Bitrate);

// 一次观看对应一条网关会话。两路视频独立解析、独立等待关键帧，只有主画面能取得输入权。
internal sealed class ScrcpyClient(NativeGatewaySession gateway,NativeTarget target,Action<string> status) : IDisposable
{
    private readonly CancellationTokenSource stop=new();
    private readonly object gate=new();
    private readonly Channel<PhoneInput> outbound=Channel.CreateBounded<PhoneInput>(256);
    private NativeLink Link=>gateway.Link;
    private Guid stream;
    private volatile bool changingScreen;
    internal void RequestSwitch()=>changingScreen=gateway.IsPhoneGateway;
    private int width,height,generation,presented,buttons;
    private bool paused,enabled,calibrating,keyboard;
    internal bool ClosedByGateway {get;private set;}
    private string mode="view";
    private long frames,previewFrames;
    private NativeNotice? list;
    internal event Action<PhoneSample>? Video;
    internal event Action<byte[]>? Audio;
    internal event Action? PreviewEnded;
    internal event Action<bool,int,int,int>? Format;
    internal long Frames=>Interlocked.Read(ref frames);
    internal long PreviewFrames=>Interlocked.Read(ref previewFrames);
    internal long Received=>((NativeDataStream)Link.Video).Received+((NativeDataStream)Link.Audio).Received+
        ((NativeDataStream)Link.Preview).Received;
    internal string Mode=>mode;
    internal bool Enabled {get{lock(gate)return enabled && !paused;}}
    internal bool Calibrating {get{lock(gate)return calibrating && !paused;}}
    internal bool Keyboard {get{lock(gate)return keyboard && enabled && !paused;}}

    internal async Task<NativeNotice> InspectAsync(CancellationToken token)
    {
        if(target.Protocol!="scrcpy" || !gateway.Targets.Contains(target))throw new UnauthorizedAccessException();
        await Link.SendAsync(new("displays",target.Id,"scrcpy"),token).ConfigureAwait(false);
        var reply=await gateway.ExpectAsync("displays",token).ConfigureAwait(false);
        if(reply.Target!=target.Id || string.IsNullOrEmpty(reply.Revision) || reply.Screens is not {Length:>=1 and <=32}
           || reply.Screens.Any(s=>s==null || s.Name is not {Length:>=1 and <=80} || s.Name.Any(char.IsControl) ||
               s.Id is not {Length:>=1 and <=64} || s.Modes is not {Length:>=1 and <=7} ||
               s.Modes.Any(m=>!PhoneModes.Valid(m))))
            throw new InvalidDataException("网关返回的手机显示器列表无效");
        if(gateway.IsPhoneGateway && (reply.Protocol!="scrcpy" || (reply.Audio && !target.Audio) ||
            reply.Preview!=(target.Preview?"available":null) ||
            (!target.Control && reply.Screens.Any(s=>s.Modes is not ["view"])) ||
            reply.Screens.Select(s=>s.Id).Distinct().Count()!=reply.Screens.Length))
            throw new InvalidDataException("手机网关报告了超出本轮授权的功能");
        if(gateway.IsMobile && !gateway.IsPhoneGateway && (reply.Audio || reply.Preview!=null ||
            reply.Screens is not [{Id:"screen",Modes:["view"]}]))
            throw new InvalidDataException("手机主动共享只能观看单个画面");
        list=reply;
        return reply;
    }

    internal async Task RunAsync(PhoneRequest request,CancellationToken token)
    {
        var screens=list?.Screens??throw new InvalidOperationException("请先读取屏幕列表");
        if(!screens.Any(s=>s.Id==request.Screen && s.Available && s.Modes.Contains(request.Mode)) ||
            (request.Preview!=null && (request.Preview==request.Screen || !target.Preview ||
                !screens.Any(s=>s.Id==request.Preview && s.Available))) || (request.Audio && !list!.Audio))
            throw new InvalidOperationException("屏幕或输入模式不可用，请重新选择");
        using var live=CancellationTokenSource.CreateLinkedTokenSource(token,stop.Token,Link.Token);
        var ct=live.Token;
        var opening=new NativeNotice("open",target.Id,target.Protocol,Revision:list!.Revision,
            Screen:request.Screen,Preview:request.Preview,Mode:request.Mode,Audio:request.Audio,
            MaxSize:request.MaxSize,Fps:request.Fps,Bitrate:request.Bitrate);
        await Link.SendAsync(opening,ct).ConfigureAwait(false);
        var start=await gateway.ExpectAsync("opened",ct).ConfigureAwait(false);
        if(start.Target!=target.Id || start.Mode!=request.Mode || start.Screen!=request.Screen ||
            start.Revision!=list.Revision || start.Audio!=request.Audio || start.Preview!=request.Preview ||
            !Guid.TryParseExact(start.Stream,"N",out stream))throw new InvalidDataException("手机会话确认不符");
        mode=request.Mode;
        status("正在等待手机画面");
        using var previewStop=CancellationTokenSource.CreateLinkedTokenSource(ct);
        using var listening=CancellationTokenSource.CreateLinkedTokenSource(Link.Token);
        async Task Watch()
        {
            while(true)
            {
                var notice=await Link.ReadAsync(listening.Token).ConfigureAwait(false);
                if(notice.Type=="error")throw NativeGatewaySession.Error(notice.Code);
                if(notice.Stream!=start.Stream)throw new InvalidDataException("手机会话不匹配");
                if(notice.Type=="closed")
                {
                    if(!ct.IsCancellationRequested)throw new IOException("手机会话已结束");
                    ClosedByGateway=true;
                    return;
                }
                if(ct.IsCancellationRequested)continue;
                if(notice.Type=="preview.closed")
                {
                    previewStop.Cancel();
                    continue;
                }
                if(notice.Type!="input" || notice.Mode!=mode)throw new InvalidDataException("手机控制响应无效");
                lock(gate)
                {
                    if(notice.Generation!=generation || generation!=presented || paused)continue;
                    enabled=notice.Code=="ready" && mode!="view";
                    calibrating=notice.Code=="calibrate" && PhoneModes.Relative(mode);
                    keyboard=notice.Keyboard && PhoneModes.Keys(mode);
                }
                status(notice.Code switch{
                    "rotating"=>"屏幕方向或尺寸变化，等待新画面后恢复输入",
                    "calibrate"=>"仅移动鼠标，确认光标在目标屏后再点「确认校准」",
                    "ready" when mode=="uhid-keyboard" && keyboard=>"系统键鼠已启用 · 鼠标可能跨屏 · 按键跟随系统焦点",
                    "ready" when mode=="uhid-dex" && keyboard=>"系统鼠标和 DeX 定屏键盘已启用 · 鼠标可能跨屏",
                    "ready" when mode=="dex-keys"=>keyboard?"DeX 定位与定屏键盘已启用":"DeX 定位已启用 · 键盘已锁定",
                    "ready" when PhoneModes.Relative(mode)=>"系统鼠标已启用 · 可能跨屏 · 键盘已锁定",
                    "ready" when mode=="dex"=>"DeX 定位已启用 · 仅移动和点击",
                    "ready"=>keyboard?"手机触控和键盘已启用":"手机触控已启用 · 键盘已锁定",
                    _=>"手机画面已连接 · 仅观看"});
            }
        }
        async Task SendInputs()
        {
            await foreach(var message in outbound.Reader.ReadAllAsync(ct).ConfigureAwait(false))
                await Link.Input.WriteAsync(message.Encode(),ct).ConfigureAwait(false);
        }
        async Task Preview()
        {
            if(request.Preview==null)return;
            try {await PlayVideo(Link.Preview,true,previewStop.Token).ConfigureAwait(false);}
            catch(Exception)when(!ct.IsCancellationRequested)
            {
                PreviewEnded?.Invoke();
                status("预览不可用，保留主画面");
            }
        }
        async Task FirstFrame()
        {
            await Task.Delay(15000,ct).ConfigureAwait(false);
            lock(gate)if(presented==0)throw new TimeoutException("手机画面未在 15 秒内呈现，请降低分辨率后重试");
            await Task.Delay(Timeout.Infinite,ct).ConfigureAwait(false);
        }
        var watcher=Watch();
        var tasks=new List<Task>{PlayVideo(Link.Video,false,ct),watcher,SendInputs(),FirstFrame()};
        if(request.Audio)tasks.Add(PlayAudio(ct));
        var previewTask=Preview();
        try{await await Task.WhenAny(tasks).ConfigureAwait(false);}
        finally
        {
            live.Cancel();
            lock(gate){enabled=keyboard=calibrating=false;buttons=0;}
            using var deadline=CancellationTokenSource.CreateLinkedTokenSource(Link.Token);
            deadline.CancelAfter(8000);
            try
            {
                await Link.SendAsync(new("stop",Stream:start.Stream,Code:changingScreen?"switch":null),deadline.Token).ConfigureAwait(false);
                await watcher.WaitAsync(deadline.Token).ConfigureAwait(false);
                if(ClosedByGateway)
                {
                    await Link.SendAsync(new("ack",Stream:start.Stream),deadline.Token).ConfigureAwait(false);
                    // 手机直连由发送端先关闭 TLS。接收端抢先关闭会令手机丢弃还在队列中的 ack，导致切屏授权失效。
                    if(gateway.IsMobile)
                    {
                        deadline.CancelAfter(3500);
                        try{await Task.Delay(Timeout.Infinite,deadline.Token).ConfigureAwait(false);}
                        catch(OperationCanceledException){}
                    }
                }
            }
            catch(Exception){}
            finally{listening.Cancel();}
            try{await Task.WhenAll(tasks.Append(previewTask)).ConfigureAwait(false);}catch(Exception){}
        }
    }

    private async Task PlayVideo(Stream source,bool preview,CancellationToken token)
    {
        if(await ScrcpyWire.ReadCodec(source,null,token).ConfigureAwait(false)!=ScrcpyWire.VideoCodec)
            throw new InvalidDataException("手机没有提供 H.264 视频");
        byte[] header=new byte[12],config=[];
        int gen=0,w=0,h=0;
        bool first=true;
        while(true)
        {
            await source.ReadExactlyAsync(header,token).ConfigureAwait(false);
            var p=ScrcpyWire.Header(header,false);
            if(p.Session)
            {
                gen=checked(gen+1);w=p.Width;h=p.Height;config=[];first=true;
                if(!preview)lock(gate)
                {
                    generation=gen;width=w;height=h;buttons=0;
                    presented=0;enabled=keyboard=calibrating=false;
                }
                Format?.Invoke(preview,gen,w,h);
                continue;
            }
            if(gen==0)throw new InvalidDataException("手机未报告视频尺寸");
            byte[] data=new byte[p.Length];
            await source.ReadExactlyAsync(data,token).ConfigureAwait(false);
            if(p.Config)
            {
                if(p.Length>262144)throw new InvalidDataException("H.264 配置异常");
                config=data;first=true;continue;
            }
            if(first && !p.KeyFrame)continue;
            if(p.KeyFrame)
            {
                if(config.Length==0)throw new InvalidDataException("缺少 H.264 编码配置");
                data=[..config,..data];
                first=false;
            }
            if(preview)Interlocked.Increment(ref previewFrames);else Interlocked.Increment(ref frames);
            Video?.Invoke(new(data,p.Pts,p.KeyFrame,w,h,gen,preview));
        }
    }
    private async Task PlayAudio(CancellationToken token)
    {
        if(await ScrcpyWire.ReadCodec(Link.Audio,null,token).ConfigureAwait(false)!=ScrcpyWire.AudioCodec)
            throw NativeGatewaySession.Error("audio");
        byte[] header=new byte[12];
        while(true)
        {
            await Link.Audio.ReadExactlyAsync(header,token).ConfigureAwait(false);
            var p=ScrcpyWire.Header(header,true);
            byte[] data=new byte[p.Length];
            await Link.Audio.ReadExactlyAsync(data,token).ConfigureAwait(false);
            if(!p.Config)Audio?.Invoke(data);
        }
    }

    private void Queue(PhoneAction action,byte[]? payload=null)
    {
        if(generation==0 || stop.IsCancellationRequested)return;
        if(!outbound.Writer.TryWrite(new(stream,generation,action,payload??[])))
        {
            status("输入排队过多，连接已停止");
            stop.Cancel();
        }
    }
    internal void Presented(int gen)
    {
        lock(gate)
        {
            if(gen!=generation || presented==gen)return;
            presented=gen;
            Queue(PhoneAction.Frame);
            if(paused)Queue(PhoneAction.Pause);
        }
    }
    internal void Pause(bool value)
    {
        lock(gate)
        {
            if(paused==value)return;
            paused=value;buttons=0;enabled=calibrating=keyboard=false;
            if(generation==presented)Queue(value?PhoneAction.Pause:PhoneAction.Resume);
        }
    }
    internal void Calibrate(){lock(gate)if(calibrating && !paused)Queue(PhoneAction.Calibrate);}
    internal void Key(int code,bool down)
    {
        lock(gate)if(keyboard && enabled && !paused && ScrcpyWire.ValidKey(code))Queue(PhoneAction.Event,ScrcpyWire.Key(code,down));
    }
    internal void Pointer(int x,int y,int mask,int wheel)
    {
        lock(gate)
        {
            if(!enabled || paused || (uint)x>=width || (uint)y>=height)return;
            bool was=(buttons&1)!=0,now=(mask&1)!=0;
            if(mode=="sdk")
            {
                if(now || was)Queue(PhoneAction.Event,ScrcpyWire.Touch(!now?(byte)1:was?(byte)2:(byte)0,x,y,width,height));
                if(wheel!=0)Queue(PhoneAction.Event,ScrcpyWire.Scroll(wheel,x,y,width,height));
            }
            else if(PhoneModes.Point(mode))
            {
                if(now!=was && now)Queue(PhoneAction.Event,ScrcpyWire.Dex(true,x,y,width,height));
                else if(!now && !was && wheel==0)Queue(PhoneAction.Event,ScrcpyWire.Dex(false,x,y,width,height));
            }
            buttons=mask;
        }
    }
    internal void Relative(int dx,int dy,int mask,int wheel)
    {
        lock(gate)
        {
            if(paused || !PhoneModes.Relative(mode) || (!calibrating && !enabled))return;
            if(Math.Abs((long)dx)>16384 || Math.Abs((long)dy)>16384)return;
            int flags=calibrating?0:(mask&1)|((mask&2)<<1)|((mask&4)>>1);
            int ticks=calibrating?0:Math.Clamp(wheel,-127,127);
            do
            {
                int sx=Math.Clamp(dx,-127,127),sy=Math.Clamp(dy,-127,127);
                Queue(PhoneAction.Event,ScrcpyWire.Mouse(flags,sx,sy,ticks));
                ticks=0;dx-=sx;dy-=sy;
            }while(dx!=0 || dy!=0);
        }
    }
    public void Dispose()=>stop.Cancel();
}
