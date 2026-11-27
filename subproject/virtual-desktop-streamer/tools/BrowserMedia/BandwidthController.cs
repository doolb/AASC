namespace Aasc.Streamer.BrowserMedia;

/// <summary>已认证接收端的增量反馈驱动宿主码率；只调编码器，不能随意丢弃 H264 参考帧。</summary>
internal sealed class BandwidthController
{
    private long previousTime=-1,previousLost,previousReceived,previousFrames,previousBytes,lastKey=-10000;
    private int stable;
    public int Bitrate { get; private set; }=1500000;
    public (bool changed,bool keyFrame) Update(long lost,long received,long frames,long bytes,double jitter,double rtt,long now)
    {
        if(lost<0||received<0||frames<0||bytes<0||!double.IsFinite(jitter)||!double.IsFinite(rtt)||jitter<0||jitter>60||rtt<0||rtt>60)
            throw new InvalidDataException("接收端反馈超出范围");
        if(previousTime>=0&&now-previousTime<1500)return (false,false);
        if(previousTime<0||received<previousReceived||lost<previousLost||frames<previousFrames||bytes<previousBytes) {
            Remember();return (false,false);
        }
        long dropped=lost-previousLost,packets=received-previousReceived+dropped;
        bool stalled=frames==previousFrames&&bytes-previousBytes>10000;
        bool congested=(packets>0&&(double)dropped/packets>0.02)||jitter>0.05||rtt>0.25||stalled;
        int before=Bitrate;
        if(congested) { Bitrate=Math.Max(350000,Bitrate*75/100);stable=0; }
        else if(packets>0&&++stable>=5) { Bitrate=Math.Min(1500000,Bitrate+75000);stable=0; }
        bool key=stalled&&now-lastKey>=5000;
        if(key)lastKey=now;
        Remember();return (before!=Bitrate,key);
        void Remember(){previousTime=now;previousLost=lost;previousReceived=received;previousFrames=frames;previousBytes=bytes;}
    }
}
