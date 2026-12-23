using VirtualDesktopClient.Shared;
RenderFeedbackChecks.Run();
byte[] source = {1,2,3,4,5};
using (var stream = new ShortStream(source)) {
    byte[] data = new byte[5];StreamRead.Exactly(stream,data);
    if(!data.SequenceEqual(source))throw new Exception("同步短读失败");
}
using (var stream = new ShortStream(source)) {
    byte[] data = new byte[5];await StreamRead.ExactlyAsync(stream,data,CancellationToken.None);
    if(!data.SequenceEqual(source))throw new Exception("异步短读失败");
}
using (var stream = new ShortStream(source)) {
    try {StreamRead.Exactly(stream,new byte[6]);throw new Exception("同步未拒绝截断");}catch(EndOfStreamException){}
}
using (var stream = new ShortStream(source)) {
    try {await StreamRead.ExactlyAsync(stream,new byte[6],CancellationToken.None);throw new Exception("异步未拒绝截断");}catch(EndOfStreamException){}
}
using (var stream = new ShortStream(source)) using(var cancel = new CancellationTokenSource()) {
    cancel.Cancel();
    try {await StreamRead.ExactlyAsync(stream,new byte[5],cancel.Token);throw new Exception("未响应取消");}catch(OperationCanceledException){}
}
var result=FrameFeedback.Read(new Metadata{LeftVibration=new Motor{Amplitude=.6f},RightVibration=new Motor{Amplitude=float.NaN}});
if(result.Left!=.6f||result.Right!=0)throw new Exception("元数据振动提取失败");
if(FrameFeedback.Read(new object())!=(0,0))throw new Exception("旧元数据默认值失败");
byte[] packet=WakeOnLan.Packet("01:23:45:67:89:AB");
if(packet.Length!=102||packet.Take(6).Any(v=>v!=255)||packet[6]!=1||packet[101]!=171)throw new Exception("唤醒包格式错误");
try{WakeOnLan.Packet("invalid");throw new Exception("未拒绝非法 MAC");}catch(ArgumentException){}
Console.WriteLine("统一客户端：.NET 6 短读/截断/取消、原协议震动、缺失字段、无效振幅、WOL 格式与非法 MAC 检查通过");
public struct Motor { public float Amplitude; }
public class Metadata { public Motor LeftVibration,RightVibration; }
internal sealed class ShortStream : MemoryStream {
    public ShortStream(byte[] data):base(data){}
    public override int Read(byte[] buffer,int offset,int count)=>base.Read(buffer,offset,Math.Min(count,2));
    public override ValueTask<int> ReadAsync(Memory<byte> buffer,CancellationToken cancel=default)=>base.ReadAsync(buffer.Slice(0,Math.Min(buffer.Length,2)),cancel);
}
