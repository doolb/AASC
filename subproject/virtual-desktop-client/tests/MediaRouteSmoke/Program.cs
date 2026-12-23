using System.Diagnostics;
using System.Text.Json;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

if(!OperatingSystem.IsLinux()||!Console.IsInputRedirected||!Console.IsOutputRedirected||
    !File.ReadLines("/proc/net/dev").Any(line=>line.TrimStart().StartsWith("vdmedia:",StringComparison.Ordinal))||
    System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces().Any(n=>n.Name!="lo"&&n.Name!="vdmedia"))
    throw new InvalidOperationException("仅在隔离媒体测试命名空间内运行");
QualityTest.Verify();
using var data=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
int port=data.RootElement.GetProperty("port").GetInt32();
string token=data.RootElement.GetProperty("token").GetString()!;
await using var session=new PluginRemoteSession();
var failure=new TaskCompletionSource<Exception>(TaskCreationOptions.RunContinuationsAsynchronously);
session.Failed=e=>failure.TrySetResult(e);
session.Message=m=>{
    if(m.GetProperty("type").GetString()=="rtc.turn.ready")failure.TrySetResult(new InvalidDataException("中转凭据进入通用界面"));
};
bool ipv6=data.RootElement.TryGetProperty("ipv6",out var ipv6Test)&&ipv6Test.GetBoolean();
await session.ConnectAsync(ipv6?"fd42:254:8::2":"10.254.8.2",port,token);
if(!ClientUi.Capability(session.Capabilities,"mediaTurn")||session.Route!="direct")throw new InvalidDataException("授权或初始路径有误");
var results=new List<object>();
bool tablet=data.RootElement.TryGetProperty("tablet",out var tabletMode)&&tabletMode.GetBoolean();
var touches=new TabletTest();
if(tablet)session.Message+=touches.Receive;
bool quality=data.RootElement.TryGetProperty("quality",out var qualityMode)&&qualityMode.GetBoolean();
bool blocked=data.RootElement.TryGetProperty("blocked",out var value)&&value.GetBoolean();
var steps=new System.Collections.Concurrent.ConcurrentQueue<string>();
if(blocked){
    var received=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    session.Message+=m=>{if(m.GetProperty("type").GetString()=="rtc.answer")received.TrySetResult();};
    session.Route="auto";
    var pending=session.StartMediaAsync("webrtc","compute");
    await received.Task.WaitAsync(TimeSpan.FromSeconds(30));
    await session.StopMediaAsync();
    try{await pending;throw new InvalidOperationException("在 ICE 成功前取消却仍然开始");}catch(OperationCanceledException){}
    session.Status=msg=>{if(msg.StartsWith("正在协商 WebRTC "))steps.Enqueue(msg.Split(' ')[^1]);};
}
foreach(string mode in ipv6||quality||tablet?new[]{"direct"}:blocked?new[]{"auto"}:new[]{"direct","udp","tcp","direct"}){
    session.Route=mode;
    int samples=0,video=0,audio=0;
    long first=0;
    var timer=Stopwatch.StartNew();
    session.Sample=sample=>{
        if(!sample.KeyFrame||sample.Width!=320||sample.Height!=180)return;
        Interlocked.CompareExchange(ref first,timer.ElapsedMilliseconds,0);
        Interlocked.Increment(ref samples);
        Interlocked.Add(ref video,sample.Data.Length);
    };
    session.Audio=pcm=>{
        if(pcm.Span.ContainsAnyExcept((byte)0))Interlocked.Add(ref audio,pcm.Length);
    };
    await session.StartMediaAsync("webrtc","compute");
    string expected=mode=="direct"?"直达":mode=="auto"?"TURN / TCP":"TURN / "+mode.ToUpperInvariant();
    if(blocked&&!steps.SequenceEqual(new[]{"直达","UDP","TCP"}))throw new InvalidOperationException("自动选路尝试顺序有误");
    string family=session.MediaFamily;
    if(family!=(ipv6?"IPv6":"IPv4"))throw new InvalidDataException("收包地址族偏离指定路径");
    if(session.ActiveRoute!=expected)throw new InvalidDataException("实际路径与指定值不符");
    while(samples<24||audio<96000){
        if(timer.ElapsedMilliseconds>70000)throw new TimeoutException($"媒体不足，帧 {samples}，PCM {audio}");
        if(failure.Task.IsCompleted)throw await failure.Task;
        await Task.Delay(40);
    }
    // 启动时可能成批到达足够多的帧。计量本身还需要半秒的有效时间，不能把早期未知当作零。
    var reading=session.ReadVideoQuality();
    long until=timer.ElapsedMilliseconds+4000;
    while(reading is {Mbps:null}&&timer.ElapsedMilliseconds<until){
        if(failure.Task.IsCompleted)throw await failure.Task;
        await Task.Delay(80);
        reading=session.ReadVideoQuality();
    }
    if(reading is not {Mbps:>0,JitterMs:>=0,Packets:>1,Stalled:false})
        throw new InvalidDataException("视频接收统计缺少有效样本 "+reading?.Label());
    if(tablet)await touches.Run(session);
    var loss=quality?await QualityTest.TestLossAsync(session,failure.Task):null;
    await session.StopMediaAsync();
    if(session.ReadVideoQuality()!=null)throw new InvalidDataException("停止后遗留视频统计");
    int ended=samples;
    await Task.Delay(180);
    if(samples!=ended||session.ActualTransport.Length!=0||failure.Task.IsCompleted)throw new InvalidOperationException("媒体退出异常");
    results.Add(new{mode,family,first,samples,video,audio,reading,loss});
}
Console.WriteLine("VD_RTC_NATIVE "+JsonSerializer.Serialize(results));
