using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>宿主设置只接受服务端回执；草稿不写入设备记录，多个客户端共享同一权威值。</summary>
internal sealed record VideoOptions(string MediaSource="auto",string Resolution="720p",int Width=0,int Height=0,string Bandwidth="low300")
{
    public static readonly string[] Sources={"auto","compute","native"};
    public static readonly string[] Resolutions={"source","1080p","900p","720p","540p","360p","custom"};
    public static readonly string[] Bandwidths={"low300","standard"};
    public void Validate()
    {
        if(!Sources.Contains(MediaSource)||!Resolutions.Contains(Resolution)||!Bandwidths.Contains(Bandwidth))throw new ArgumentException("不支持的编码设置");
        if(Resolution=="custom"&&(Width<16||Height<16||Width>4096||Height>4096||(Width&1)!=0||(Height&1)!=0||(long)Width*Height>4194304))
            throw new ArgumentException("自定义宽高须为 16–4096 的偶数，总像素不超过 4194304");
    }
}

internal sealed class VideoOptionsState
{
    public VideoOptions Current { get; private set; }=new();
    public bool NativeSupported { get; private set; }
    public bool NativeEnabled { get; private set; }=false;
    public string NativeStatus { get; private set; }="等待宿主编码器配置";
    public bool Supported { get; private set; }
    public bool Busy { get; private set; }
    private string? pendingId,pendingScope;
    private TaskCompletionSource? pending;
    private int generation;

    // 在界面线程处理消息；匹配请求回执才能解除等待，其他客户端广播只更新权威配置。
    public bool Receive(JsonElement message)
    {
        string? type=message.GetProperty("type").GetString();
        string? id=message.TryGetProperty("id",out var key)?key.GetString():null;
        if(type=="operation.error"&&id?.StartsWith("video-options-",StringComparison.Ordinal)==true){if(id==pendingId)pending?.TrySetException(new InvalidOperationException(message.GetProperty("error").GetString()));return true;}
        if(type!="config.current")return false;
        string? scope=message.TryGetProperty("scope",out var area)?area.GetString():null;
        if(scope=="video.nativeEncoder") {
            using var native=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}");var value=native.RootElement;
            NativeSupported=value.TryGetProperty("supported",out var supported)&&supported.ValueKind==JsonValueKind.True;
            NativeEnabled=value.TryGetProperty("nativeComputeEnabled",out var enabled)&&enabled.GetBoolean();
            string last=value.TryGetProperty("lastEncoder",out var encoder)?encoder.GetString()??"unknown":"unknown";
            string reason=value.TryGetProperty("fallbackReason",out var fallback)?fallback.GetString()??"":"";
            NativeStatus="最近实际选择："+(last switch{"compute"=>"自研 Compute","native"=>"原厂编码器",_=>"尚无记录"})+(reason.Length>0?"；回退："+reason:"");
            if(id!=null&&id==pendingId&&scope==pendingScope)pending?.TrySetResult();
            return false;
        }
        if(!string.IsNullOrEmpty(scope)&&scope!="video.source"&&scope!="video.resolution"&&scope!="browser.media")return false;
        using var data=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}");var c=data.RootElement;
        string Text(string name,string fallback)=>c.TryGetProperty(name,out var v)&&v.ValueKind==JsonValueKind.String?v.GetString()??fallback:fallback;
        int Number(string name,int fallback)=>c.TryGetProperty(name,out var v)&&v.TryGetInt32(out int n)?n:fallback;
        var next=Current with {MediaSource=Text("mediaSource",Current.MediaSource),Resolution=Text("encodingResolution",Current.Resolution),Width=Number("maxWidth",Current.Width),Height=Number("maxHeight",Current.Height),Bandwidth=Text("browserBandwidth",Current.Bandwidth)};
        next.Validate();Current=next;
        if(c.TryGetProperty("encodingResolution",out _)&&c.TryGetProperty("mediaSource",out _))Supported=true;
        if(id!=null&&id==pendingId&&scope==pendingScope)pending?.TrySetResult();
        return false;
    }
    public async Task SaveAsync(VideoOptions draft,Func<object,Task> send)
    {
        draft.Validate();if(!Supported||Busy)throw new InvalidOperationException("请等待宿主当前配置或上一次保存完成");
        Busy=true;int attempt=generation;
        try {
            // 现有协议按 scope 保存，分步确认；失败不能声称已回滚前面成功的设置。
            await Request("video.source",id=>new{type="config.set",scope="video.source",id,mediaSource=draft.MediaSource},send);
            if(attempt!=generation)throw new OperationCanceledException();
            await Request("video.resolution",id=>new{type="config.set",scope="video.resolution",id,encodingResolution=draft.Resolution,maxWidth=draft.Resolution=="custom"?draft.Width:0,maxHeight=draft.Resolution=="custom"?draft.Height:0},send);
            if(attempt!=generation)throw new OperationCanceledException();
            await Request("browser.media",id=>new{type="config.set",scope="browser.media",id,browserBandwidth=draft.Bandwidth},send);
        }finally{if(attempt==generation){Busy=false;pending=null;pendingId=pendingScope=null;}}
    }
    public async Task SaveNativeAsync(bool enabled,Func<object,Task> send)
    {
        if(!NativeSupported||Busy)throw new InvalidOperationException("请等待宿主原协议编码器配置");
        Busy=true;int attempt=generation;
        try {await Request("video.nativeEncoder",id=>new{type="config.set",scope="video.nativeEncoder",id,nativeComputeEnabled=enabled},send);}
        finally {if(attempt==generation){Busy=false;pending=null;pendingId=pendingScope=null;}}
    }
    private async Task Request(string scope,Func<string,object> make,Func<object,Task> send)
    {
        pendingId="video-options-"+Guid.NewGuid().ToString("N");pendingScope=scope;
        var response=pending=new(TaskCreationOptions.RunContinuationsAsynchronously);
        await send(make(pendingId));await response.Task.WaitAsync(TimeSpan.FromSeconds(8));
    }
    public void Reset(){generation++;pending?.TrySetCanceled();pending=null;pendingId=pendingScope=null;Busy=Supported=NativeSupported=false;NativeEnabled=false;NativeStatus="等待宿主编码器配置";Current=new();}
    public static string Statistics(JsonElement message)
    {
        using var document=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}");var c=document.RootElement;
        string Text(string name)=>c.TryGetProperty(name,out var v)?v.ToString():"--";
        string Number(string name,double divisor,string format)=>c.TryGetProperty(name,out var v)&&v.TryGetDouble(out double n)?(n/divisor).ToString(format):"--";
        if(Text("source")=="desktop")
        {
            string transport=Text("transport")=="webrtc"?"实时媒体":"fMP4";
            return $"{Text("backend")} · {transport} · {Text("width")}×{Text("height")}\n{Number("fps",1,"F1")} FPS · {Number("actualBitrate",1e6,"F2")} Mbps · 预算 {Number("bitrateKbps",1000,"F2")} Mbps";
        }
        return $"当前：{Text("source")} · {Text("width")}×{Text("height")} · QP {Text("qp")}\n编码 {Number("encodeMilliseconds",1,"F1")} ms · 产码率 {Number("actualBitrate",1e6,"F2")} Mbps"+(c.TryGetProperty("budgetExceeded",out var exceeded)&&exceeded.ValueKind==JsonValueKind.True?" · 超出预算":"");
    }
}
