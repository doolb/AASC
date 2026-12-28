using VirtualDesktopClient.Shared;
RenderFeedbackChecks.Run();
DirectPlaybackPolicy playback = new();
if (DirectPlaybackPolicy.BufferBytes(4096) != 30720 || DirectPlaybackPolicy.BufferBytes(32001) != 32004)
    throw new Exception("音轨目标缓冲或设备最小值对齐失败");
try { DirectPlaybackPolicy.BufferBytes(-2); throw new Exception("未拒绝无效音频设备"); }
catch (InvalidOperationException) { }
if (playback.SendFeedback((0, 0), 50) || !playback.SendFeedback((.25f, 1), 51)
    || playback.SendFeedback((.25f, 1), 125) || !playback.SendFeedback((.25f, 1), 126)
    || !playback.SendFeedback((.25f, .5f), 127) || !playback.SendFeedback((0, 0), 128)
    || playback.SendFeedback((0, 0), 2000)) throw new Exception("马达状态过滤、续振或停止失败");
if (playback.BeginAudio(-1) || playback.BeginAudio(0) || playback.BeginAudio(26876)
    || !playback.BeginAudio(4) || playback.BeginAudio(1920)) throw new Exception("音频实写预缓冲边界失败");
DirectPlaybackPolicy packets = new();
for (int i = 1; i <= 16; i++)
    if (packets.BeginAudio(1920) != (i == 14)) throw new Exception("连续包起播次数不正确");
DirectPlaybackPolicy chunks = new();
if (chunks.BeginAudio(16384) || !chunks.BeginAudio(16384) || chunks.BeginAudio(4))
    throw new Exception("大块音频跨越门槛时只能起播一次");
Console.WriteLine("原协议手柄静默、续振、停振与 140 ms PCM 预缓冲通过");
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
