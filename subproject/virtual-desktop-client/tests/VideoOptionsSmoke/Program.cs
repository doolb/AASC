using System.Text.Json;
using VirtualDesktopClient.Shared;

int checks=0;
void Check(bool value,string reason){if(!value)throw new Exception(reason);checks++;}
JsonElement Json(object value)=>JsonSerializer.SerializeToElement(value);
var state=new VideoOptionsState();
Check(!state.Supported&&state.Current.Resolution=="720p","未收到配置时不得可编辑");
state.Receive(Json(new{type="config.current",data="{\"autoSleep\":true}"}));Check(!state.Supported,"旧服务端不应假装支持");
void Current(string? id=null,string? scope=null)=>state.Receive(Json(new{type="config.current",id,scope,data="{\"mediaSource\":\"compute\",\"encodingResolution\":\"540p\",\"maxWidth\":0,\"maxHeight\":0,\"browserBandwidth\":\"low300\"}"}));
Current();Check(state.Supported&&state.Current.Resolution=="540p","读取服务器规范值");
foreach(string preset in VideoOptions.Resolutions){new VideoOptions(Resolution:preset,Width:1024,Height:768).Validate();checks++;}
foreach(var bounds in new[]{(15,720),(4098,720),(1023,768),(2048,4096),(0,0)}){try{new VideoOptions(Resolution:"custom",Width:bounds.Item1,Height:bounds.Item2).Validate();throw new Exception("非法边界被接受");}catch(ArgumentException){checks++;}}
var sent=new List<string>();
await state.SaveAsync(new("compute","custom",1024,768,"standard"),message=>{
 var root=Json(message);string id=root.GetProperty("id").GetString()!,scope=root.GetProperty("scope").GetString()!;sent.Add(scope);
 Check(state.Busy,"保存期间需锁定编辑");Current("other-client",scope);Check(state.Busy,"他端广播不得完成当前保存");Current(id,scope);return Task.CompletedTask;
});Check(sent.SequenceEqual(new[]{"video.source","video.resolution","browser.media"})&&!state.Busy,"逐项等待确认");
try{await state.SaveAsync(new(),message=>{var root=Json(message);Check(state.Receive(Json(new{type="operation.error",id=root.GetProperty("id").GetString(),error="test rejection"})),"设置错误应被单独消费");return Task.CompletedTask;});throw new Exception("忽略拒绝");}catch(InvalidOperationException){checks++;}
Check(!state.Busy&&state.Current.Resolution=="540p","拒绝后保留权威值");
var gate=new TaskCompletionSource();var task=state.SaveAsync(new(),message=>{gate.SetResult();return Task.CompletedTask;});await gate.Task;state.Reset();try{await task;throw new Exception("断线未取消");}catch(OperationCanceledException){checks++;}Check(!state.Supported&&!state.Busy,"重连前必须重新接收配置");
Check(!state.NativeEnabled&&!state.NativeSupported,"本地默认原厂且旧宿主不允许编辑");
void Native(bool enabled,string? id=null)=>state.Receive(Json(new{type="config.current",scope="video.nativeEncoder",id,data=JsonSerializer.Serialize(new{supported=true,nativeComputeEnabled=enabled,lastEncoder="compute",fallbackReason=""})}));
Native(false);Check(state.NativeSupported&&!state.NativeEnabled,"显式关闭使用宿主权威值");
await state.SaveNativeAsync(true,message=>{
 var request=Json(message);Check(request.GetProperty("nativeComputeEnabled").GetBoolean(),"原协议开关只发送独立作用域");
 Native(false,"other");Check(state.Busy,"其他控制端广播不能完成当前保存");Native(true,request.GetProperty("id").GetString());return Task.CompletedTask;
});Check(state.NativeEnabled&&!state.Busy,"原协议开关等待权威回执后成功");
state.Receive(Json(new{type="config.current",scope="video.nativeEncoder",data="{\"supported\":true}"}));
Check(!state.NativeEnabled,"旧消息缺少开关字段恢复原厂默认");
Native(true);state.Reset();Check(!state.NativeEnabled&&!state.NativeSupported,"重连恢复原厂默认且等待能力");
foreach(string transport in new[]{"webrtc","fmp4"})
{
    string summary=VideoOptionsState.Statistics(Json(new {data=JsonSerializer.Serialize(new
        { source="desktop",backend="libx264",width=1024,height=768,transport,fps=29.8,actualBitrate=2500000,bitrateKbps=3600 })}));
    Check(summary.Contains("libx264")&&summary.Contains(transport=="webrtc"?"实时媒体":"fMP4")&&summary.Contains("1024×768")&&
        summary.Contains(29.8.ToString("F1")+" FPS")&&summary.Contains(2.5.ToString("F2")+" Mbps")&&summary.Contains("预算 "+3.6.ToString("F2")),"独立桌面实际输出统计");
}
Check(VideoOptionsState.Statistics(Json(new{data="{\"source\":\"native\",\"qp\":24}"})).Contains("QP 24"),"保留原插件编码统计");
// 模拟原协议设置，整个测试沿用同一组对象，实际写值不能依赖重新连接。
string folder=Directory.CreateTempSubdirectory("quality-test-").FullName;
try
{
    QualityProbe probe=new();
    DirectQuality Connect(bool? turn)
    {
        DirectQuality quality=new(folder,turn,probe,probe);
        quality.Start();
        return quality;
    }
    DirectQuality lan=Connect(null);
    Check(lan.Target==new StreamTarget(100,60) && probe.DesktopBitrateLimit==0.17f,"局域网沿用原始初值");
    lan.Apply(new(48,30));
    DirectQuality direct=Connect(false);
    Check(direct.Target==new StreamTarget(6,30),"直达初值");
    foreach(int rate in StreamTarget.Rates)
    foreach(int fps in StreamTarget.Frames)
    {
        direct.Apply(new(rate,fps));
        Check(probe.MeasuredBandwidth==rate*1_000_000 && probe.DesktopFramerate==fps &&
              probe.DesktopBitrateLimit is >=0 and <=1,"独立选择并即时写入");
    }
    direct.Apply(new(1,60));
    Check(probe.DesktopBitrateLimit==0 && probe.MeasuredBandwidth==1_000_000,"低带宽上限");
    direct.Apply(new(1,60));
    foreach(StreamTarget invalid in new StreamTarget[]{new(0,30),new(101,60),new(2,50)})
    {
        try { direct.Apply(invalid); throw new Exception("非法选择生效"); }
        catch(ArgumentOutOfRangeException) { checks++; }
    }
    probe.Reject30=true;
    try { direct.Apply(new(30,30)); throw new Exception("未报告下发失败"); }
    catch(System.Reflection.TargetInvocationException)
    {
        Check(direct.Target==new StreamTarget(1,60) && probe.DesktopBitrateLimit==0 &&
            probe.DesktopFramerate==60 && probe.MeasuredBandwidth==1_000_000,"部分写入失败后恢复原目标");
    }
    probe.Reject30=false;
    DirectQuality relay=Connect(true);
    Check(relay.Target==new StreamTarget(2,30),"中转初值");
    relay.Apply(new(3,30));
    Check(Connect(false).Target==new StreamTarget(1,60) && Connect(true).Target==new StreamTarget(3,30)
          && Connect(null).Target==new StreamTarget(48,30),"按实际路径分别记忆");
    File.WriteAllText(Path.Combine(folder,"quality-direct.json"),"bad");
    Check(Connect(false).Target==new StreamTarget(6,30),"损坏的偏好回退默认");
    string blocked=Path.Combine(folder,"blocked");
    File.WriteAllText(blocked,"");
    DirectQuality transient=new(blocked,true,probe,probe);
    transient.Start();
    Check(transient.Apply(new(5,60)).Contains("保存失败") && probe.MeasuredBandwidth==5_000_000,
        "本机无法保存时保留会话内切换并明确提示");
    VideoRate meter=new();
    Check(meter.Sample(0)=="采样中","首个采样不显示假零值");
    meter.Add(1);
    Check(meter.Sample(1000)=="8 bps","极低流量不舍入到零");
    meter.Add(1999);
    Check(meter.Sample(2000)==8d.ToString("F2")+" kbps","低码率自动换单位");
    meter.Add(748000);
    Check(meter.Sample(3000)==2d.ToString("F2")+" Mbps","三秒视频平均速率");
    meter.Sample(4000);meter.Sample(5000);
    Check(meter.Sample(6000)=="暂无视频数据","静止后过期样本退出窗口");
}
finally { Directory.Delete(folder,true); }
Console.WriteLine(JsonSerializer.Serialize(new{passed=true,checks}));

sealed class QualityProbe
{
    public float DesktopBitrateLimit { get; set; }
    public bool Reject30 { get; set; }
    private int fps;
    public int DesktopFramerate
    {
        get=>fps;
        set=>fps=Reject30 && value==30?throw new IOException("模拟宿主设置异常"):value;
    }
    public int MeasuredBandwidth { get; set; }
}
