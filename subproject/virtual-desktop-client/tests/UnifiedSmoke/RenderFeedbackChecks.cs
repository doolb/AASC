using VirtualDesktopClient.Shared;

internal static class RenderFeedbackChecks
{
    internal static void Run()
    {
        var samples=new RenderFeedback();
        int first=samples.Reset();
        const long start=3_670_000_000_000_000;
        void Check(bool ok){if(!ok)throw new InvalidOperationException("渲染回报窗口错误");}
        Check(!samples.Read(start).Rate.HasValue);
        samples.Frame(first,0);samples.Frame(first,-1);samples.Frame(first,long.MaxValue);
        Check(samples.Read(start) is {Total:0,Untimed:2,Rate:null,Label:"回报 2 次 · 渲染时刻未知"});
        samples.Frame(first,start);samples.Frame(first,start);samples.Frame(first,start-1);
        Check(samples.Read(start) is {Total:1,Rate:null});
        // 批量调用没有任何实际等待，渲染时间为 25 FPS。重复、乱序和过期数据不产生额外帧。
        for(int n=1;n<=75;n++)samples.Frame(first,start+n*40_000_000L);
        var current=samples.Read(start+3_000_000_000);
        Check(current is {Total:76,Count:51,Rate:25}&&current.LastNs-current.FirstNs==2_000_000_000);
        Check(samples.Read(start+6_000_000_000).Rate==null);
        int second=samples.Reset();samples.Frame(first,start+7_000_000_000);
        samples.Frame(first,0);
        Check(samples.Read(start+7_000_000_000) is {Total:0,Untimed:0,Label:"渲染回报未知"});
        for(int n=0;n<1600;n++)samples.Frame(second,start+n*1_000_000L);
        Check(samples.Read(start+1_600_000_000) is {Total:1600,Count:512,Rate:1000});
        samples.Frame(second,start+7_000_000_000);
        Check(samples.Read(start+7_000_000_000) is {Count:1,Rate:null});
        Console.WriteLine("渲染回报时钟、批量、重建、乱序、过期和容量通过");
    }
}
