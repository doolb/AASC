using VirtualDesktopClient.Shared;
var result=FrameFeedback.Read(new Metadata{LeftVibration=new Motor{Amplitude=.6f},RightVibration=new Motor{Amplitude=float.NaN}});
if(result.Left!=.6f||result.Right!=0)throw new Exception("元数据振动提取失败");
if(FrameFeedback.Read(new object())!=(0,0))throw new Exception("旧元数据默认值失败");
byte[] packet=WakeOnLan.Packet("01:23:45:67:89:AB");
if(packet.Length!=102||packet.Take(6).Any(v=>v!=255)||packet[6]!=1||packet[101]!=171)throw new Exception("唤醒包格式错误");
try{WakeOnLan.Packet("invalid");throw new Exception("未拒绝非法 MAC");}catch(ArgumentException){}
Console.WriteLine("统一客户端：原协议震动、缺失字段、无效振幅、WOL 格式与非法 MAC 检查通过");
public struct Motor { public float Amplitude; }
public class Metadata { public Motor LeftVibration,RightVibration; }
