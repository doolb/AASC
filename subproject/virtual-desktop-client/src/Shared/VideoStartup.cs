namespace VirtualDesktopClient.Shared;

/// <summary>每次播放独有的单调时钟。首包与首帧分别计时，避免持续收到无效数据掩盖解码超时。</summary>
internal sealed class VideoStartup(Func<long>? milliseconds=null)
{
    // 仅在原协议尚未收到视频字节时允许借用已认证的辅助通道，不掩盖解码错误。
    internal static bool CanOfferStill(bool isPublic,bool snapshotReady,long? videoBytes,bool probe)=>
        isPublic && snapshotReady && videoBytes==0 && !probe;
    private readonly object gate=new();
    private long? started,data;
    private volatile bool finished;
    private long Now=>milliseconds?.Invoke()??Environment.TickCount64;

    internal void Start()
    {
        lock(gate)if(!finished)started??=Now;
    }
    internal void Data()
    {
        if(finished)return;
        lock(gate)if(!finished)data??=Now;
    }
    internal void Frame()
    {
        if(finished)return;
        lock(gate)finished=true;
    }
    internal string? Expired()
    {
        if(finished)return null;
        lock(gate){
            if(finished||started==null)return null;
            long elapsed=Now-(data??started.Value);
            if(elapsed<(data.HasValue?15000:40000))return null;
            finished=true;
            return data.HasValue?"已收到视频数据，15 秒内未输出首帧。请检查 H.264 解码器和关键帧后重试":
                "40 秒内未收到视频数据。请检查宿主采集状态和媒体路径后重试";
        }
    }
}
