using System.Diagnostics;

namespace VirtualDesktopClient.Media;

// 一个接收器只有一路 H.264。只记录当前源的累计数与最近一次接收报告，不保留包、信令和端点。
internal sealed class RtcVideoHealth
{
    private readonly object gate=new();
    private uint? source;
    private uint lastRtp;
    private long last,window,bytes,packets,report;
    private double jitter;
    private double? loss;

    internal void Packet(uint ssrc,uint rtp,int payloadBytes,long? arrival=null)
    {
        if(payloadBytes<=0)return;
        lock(gate){
            long now=arrival??Stopwatch.GetTimestamp();
            if(source!=ssrc||Stopwatch.GetElapsedTime(last,now).TotalSeconds>=2){
                // 新源或长时间停顿后不复用旧的采样起点、时间戳或丢包结论。同一接收器内切源也必须重置。
                source=ssrc;window=now;bytes=packets=0;jitter=0;loss=null;
            }else{
                // RFC 3550 的到达抖动。视频时间戳为 90 kHz，有符号环形差兼容回绕和乱序。
                double arrivalMs=Stopwatch.GetElapsedTime(last,now).TotalMilliseconds;
                double mediaMs=unchecked((int)(rtp-lastRtp))/90d;
                jitter+=(Math.Abs(arrivalMs-mediaMs)-jitter)/16d;
            }
            lastRtp=rtp;last=now;packets++;bytes+=payloadBytes;
        }
    }

    internal void Report(uint ssrc,byte fraction,long? sent=null)
    {
        lock(gate){
            if(source!=ssrc)return;
            report=sent??Stopwatch.GetTimestamp();
            loss=100d*fraction/256;
        }
    }

    // 窗口只在读取时推进。回调和 UI 共用一个临界区，格式化、界面更新在锁外完成。
    internal RtcVideoReading Read(long? stamp=null)
    {
        lock(gate){
            if(!source.HasValue)return default;
            long now=stamp??Stopwatch.GetTimestamp();
            double seconds=Stopwatch.GetElapsedTime(window,now).TotalSeconds;
            double? rate=seconds>=.5?bytes*8d/seconds/1e6:null;
            if(rate.HasValue){bytes=0;window=now;}
            bool stalled=Stopwatch.GetElapsedTime(last,now).TotalSeconds>=2;
            bool recent=loss.HasValue&&Stopwatch.GetElapsedTime(report,now).TotalSeconds<=15;
            return new(rate,stalled||packets<2?null:jitter,stalled||!recent?null:loss,stalled,packets);
        }
    }
}

internal readonly record struct RtcVideoReading(double? Mbps,double? JitterMs,double? LossPercent,bool Stalled,long Packets)
{
    internal bool WarnLoss=>LossPercent>=2;
    internal string Label()
    {
        static string Unit(double? value,string unit)=>value is double n?$"{n:F2}{unit}":"未知";
        string hint=Stalled?" · 近两秒未收到视频包":WarnLoss?" · 近期丢包较多，可尝试降低画质":"";
        return $"视频净荷 {Unit(Mbps," Mbps")} · 到达抖动 {Unit(JitterMs," ms")} · RTCP 区间丢包 {Unit(LossPercent,"%")}{hint}";
    }
}
