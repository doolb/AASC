namespace VirtualDesktopClient.Shared;

/// <summary>按系统报告的渲染时刻取样。回调可能迟到或批量投递，不能用通知到达的频率推算显示刷新率。</summary>
internal readonly record struct RenderReading(long Total,int Count,long FirstNs,long LastNs,double? Rate,long Untimed)
{
    internal string Label=>Rate.HasValue?$"渲染回报 {Rate.Value:F1} fps":
        Total==0&&Untimed>0?$"回报 {Untimed} 次 · 渲染时刻未知":"渲染回报未知";
}

internal sealed class RenderFeedback
{
    private const long Window=2_000_000_000,MinimumSpan=250_000_000;
    private readonly long[] times=new long[512];
    private int current,first,count;
    private long last,total,untimed;

    internal int Reset()
    {
        lock(times){
            first=count=0;last=total=untimed=0;
            return ++current;
        }
    }

    internal void Frame(int generation,long timeNs)
    {
        lock(times){
            if(generation!=current||timeNs==long.MaxValue)return;
            if(timeNs<=0){untimed++;return;}
            if(timeNs<=last)return;
            // 复用固定容量的环形缓冲，不为每帧创建对象。时间跳跃后需重新积累足够长的窗口。
            while(count>0&&(count==times.Length||timeNs-times[first]>Window)){
                first=(first+1)%times.Length;count--;
            }
            times[(first+count)%times.Length]=timeNs;
            last=timeNs;count++;total++;
        }
    }

    internal RenderReading Read(long nowNs)
    {
        lock(times){
            if(count==0||nowNs<last||nowNs-last>Window)return new(total,0,0,0,null,untimed);
            long span=last-times[first];
            double? rate=span>=MinimumSpan&&count>=3?(count-1)*1_000_000_000d/span:null;
            return new(total,count,times[first],last,rate,untimed);
        }
    }
}
