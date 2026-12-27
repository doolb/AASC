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
Console.WriteLine(JsonSerializer.Serialize(new{passed=true,checks}));
