using System.Diagnostics;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;

internal static class QualityTest
{
    internal static void Verify()
    {
        long Tick(int ms)=>Stopwatch.Frequency*ms/1000;
        var health=new RtcVideoHealth();
        if(health.Read(0)!=default)throw new InvalidDataException("没有视频时不应有统计");
        health.Packet(7,uint.MaxValue-899,1000,0);
        health.Packet(7,0,1000,Tick(10));
        health.Report(8,64,Tick(11));
        var first=health.Read(Tick(1000));
        if(first is not {Packets:2,LossPercent:null,Mbps:.016,JitterMs:0})
            throw new InvalidDataException("回绕、异源报告或速率计算有误");
        health.Packet(7,91800,250,Tick(1046));
        health.Report(7,8,Tick(1050));
        var sample=health.Read(Tick(1500));
        if(sample is not {LossPercent:3.125,Mbps:.004,JitterMs:1,WarnLoss:true}||!sample.Label().Contains("近期丢包"))
            throw new InvalidDataException("丢包、提示或抖动不符");
        if(health.Read(Tick(3045)).Stalled)throw new InvalidDataException("未满两秒误报停顿");
        var stalled=health.Read(Tick(3046));
        if(stalled is not {Stalled:true,JitterMs:null,LossPercent:null,WarnLoss:false})
            throw new InvalidDataException("停顿时保留旧结论");
        health.Packet(7,270000,2000,Tick(3050));
        if(health.Read(Tick(3060)) is not {Packets:1,JitterMs:null,LossPercent:null,Stalled:false})
            throw new InvalidDataException("停顿后遗留旧报告");
        health.Report(7,8,Tick(3100));
        for(int i=1;i<=15;i++)health.Packet(7,(uint)(270000+90000*i),2000,Tick(3050+1000*i));
        if(!health.Read(Tick(18100)).WarnLoss||health.Read(Tick(18101)).LossPercent!=null)
            throw new InvalidDataException("过期丢包未清除");
        health.Packet(9,90,1200,Tick(18110));
        if(health.Read(Tick(18150)) is not {Packets:1,Mbps:null,JitterMs:null,LossPercent:null})
            throw new InvalidDataException("切源后使用旧统计");
    }

    internal static async Task<object> TestLossAsync(PluginRemoteSession session,Task<Exception> failure)
    {
        async Task<RtcVideoReading> Wait(bool loss)
        {
            var timer=Stopwatch.StartNew();
            RtcVideoReading last=default;
            while(timer.Elapsed.TotalSeconds<42){
                if(failure.IsCompleted)throw await failure;
                await Task.Delay(780);
                last=session.ReadVideoQuality()??throw new InvalidOperationException("无当前接收器");
                if(last.Mbps is >0&&last.JitterMs>=0&&(loss?last.WarnLoss:last.LossPercent==0))return last;
            }
            throw new TimeoutException($"等待视频丢包状态 {loss} 超时，包 {last.Packets}，{last.Label()}");
        }
        async Task Next(string stage){
            Console.WriteLine("VD_RTC_STAGE "+stage);
            if(await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(12))!="ok")
                throw new IOException("没有收到隔离测试端确认");
        }
        var before=await Wait(false);
        await Next("baseline");
        var impaired=await Wait(true);
        await Next("impaired");
        var recovered=await Wait(false);
        if(impaired.Packets<=before.Packets||recovered.Packets<=impaired.Packets||session.ActiveRoute!="直达")
            throw new InvalidOperationException("接收计数或路径不连续");
        return new[]{before,impaired,recovered};
    }
}
