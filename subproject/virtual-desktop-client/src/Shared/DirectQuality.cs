using System.Reflection;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal sealed record StreamTarget(int Mbps,int Fps)
{
    internal static readonly int[] Rates=Enumerable.Range(1,100).ToArray();
    internal static readonly int[] Frames=[30,60];
    internal bool Valid=>Mbps is >=1 and <=100 && Fps is 30 or 60;
    public override string ToString()=>$"{Mbps} Mbps · {Fps} FPS";
}

// 按最终协商出的线路隔离本机偏好，避免把局域网预算带到中转线路。
internal sealed class DirectQuality
{
    private readonly string file;
    private bool legacyLan;
    private readonly object user,mobile;
    private readonly PropertyInfo limit,framerate,bandwidth;
    internal string Route { get; }
    internal StreamTarget Target { get; private set; }
    internal DirectQuality(string folder,bool? relayed,object user,object mobile)
    {
        this.user=user;
        this.mobile=mobile;
        (string key,string label,StreamTarget defaults)=relayed switch
        {
            null=>("lan","局域网",new StreamTarget(100,60)),
            false=>("direct","公网直达",new StreamTarget(6,30)),
            true=>("turn","中转",new StreamTarget(2,30))
        };
        Route=label;
        file=Path.Combine(folder,"quality-"+key+".json");
        limit=user.GetType().GetProperty("DesktopBitrateLimit")??throw new MissingMemberException("DesktopBitrateLimit");
        framerate=mobile.GetType().GetProperty("DesktopFramerate")??throw new MissingMemberException("DesktopFramerate");
        bandwidth=mobile.GetType().GetProperty("MeasuredBandwidth")??throw new MissingMemberException("MeasuredBandwidth");
        StreamTarget? saved=Read();
        Target=saved??defaults;
        legacyLan=relayed==null && saved==null;
    }

    private StreamTarget? Read()
    {
        try
        {
            if (!File.Exists(file)) return null;
            StreamTarget? saved=JsonSerializer.Deserialize<StreamTarget>(File.ReadAllText(file));
            return saved is {Valid:true} ? saved : null;
        }
        catch(Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return null; }
    }

    // 协议设置是单例。首连时相同值也要触发通知，实时切换则避免无谓地重置带宽。
    internal void Start()=>Send(Target,true);

    private void Send(StreamTarget value,bool starting)
    {
        if (!value.Valid) throw new ArgumentOutOfRangeException(nameof(value));
        int bps=value.Mbps*1_000_000;
        float cap=value.Mbps<=4?0f:Math.Clamp((value.Mbps-4f)/116f+0.01f,0f,1f);
        // 首次局域网连接保留原协议的初始上限，用户显式选择后按所选值下发。
        if (legacyLan && starting) cap=0.17f;
        if (starting && limit.GetValue(user) is float prior && Math.Abs(prior-cap)<0.0001f)
            limit.SetValue(user,cap>0?0f:0.01f);
        limit.SetValue(user,cap);
        framerate.SetValue(mobile,value.Fps);
        if (starting && bandwidth.GetValue(mobile) is int current && current==bps)
            bandwidth.SetValue(mobile,0);
        bandwidth.SetValue(mobile,bps);
    }

    internal string Apply(StreamTarget value)
    {
        if (!value.Valid) throw new ArgumentOutOfRangeException(nameof(value));
        try { Send(value,false); }
        catch
        {
            // 部分属性写入失败时，尽力恢复上一次完整下发的目标。
            Send(Target,false);
            throw;
        }
        Target=value;
        legacyLan=false;
        string temp=file+"."+Guid.NewGuid().ToString("N");
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            File.WriteAllText(temp,JsonSerializer.Serialize(value));
            File.Move(temp,file,true);
            return $"{Route}已应用并保存 · {value}";
        }
        catch(Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return $"本次已应用，偏好保存失败 · {error.Message}";
        }
        finally
        {
            try { if (File.Exists(temp)) File.Delete(temp); }
            catch(Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
    }
}

// 仅在原协议视频帧和切片回调中累加。每个会话单独采样，不受 PCM、Opus 和输入流量影响。
internal sealed class VideoRate
{
    private long bytes;
    private readonly Queue<(long Time,long Bytes)> samples=new();
    internal void Add(int count)
    {
        if (count>0) Interlocked.Add(ref bytes,count);
    }
    internal string Sample(long now)
    {
        long current=Interlocked.Read(ref bytes);
        if (samples.Count==0)
        {
            samples.Enqueue((now,current));
            return "采样中";
        }
        (long start,long prior)=samples.Peek();
        if (now<=start) return "采样中";
        if (samples.Count==3) samples.Dequeue();
        samples.Enqueue((now,current));
        double bps=(current-prior)*8000d/(now-start);
        return bps switch
        {
            <=0=>"暂无视频数据",
            <1000=>$"{Math.Max(1,Math.Round(bps))} bps",
            <1_000_000=>$"{bps/1000:F2} kbps",
            _=>$"{bps/1_000_000:F2} Mbps"
        };
    }
}
