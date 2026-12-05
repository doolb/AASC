using Aasc.Streamer.FrameSignals;
using Aasc.Streamer.Plugin.Host;
using System.IO.MemoryMappedFiles;

internal static class FrameSequenceChecks
{
    internal static void Run(Action<bool,string> check)
    {
        var first=new SourceFrame(1,2,1);
        check(NativeMediaBackend.IsAuditedInputServer("a988f15dad6735d1c0c61a65fe83eb8b33bedc74b24fba804e97826c8c163a9c"),"输入继续接受已审计采集原件");
        check(NativeMediaBackend.IsAuditedInputServer("0f19d2a20abe608197cae60aad5224e13f8b5b77fa9cc002407d15bad75a260b"),"输入接受保留全部布局的采集序号补丁");
        check(!NativeMediaBackend.IsAuditedInputServer(new string('0',64)),"未知采集服务摘要仍被拒绝");
        var next=new SourceFrame(1,2,2);
        var policy=new FrameSubmissionPolicy(200);
        check(policy.Evaluate(first,false,false,0)==FrameSubmissionReason.Changed,"采集首帧提交");
        check(policy.Evaluate(first,false,false,20)==FrameSubmissionReason.Changed,"编码失败不消费帧序号");
        policy.Commit(first,30);
        check(policy.Evaluate(first,false,false,31)==FrameSubmissionReason.Duplicate,"相同代次及序号跳过编码");
        check(policy.Evaluate(next,false,false,32)==FrameSubmissionReason.Changed,"新帧序号允许编码");
        check(policy.Evaluate(next,false,false,33)==FrameSubmissionReason.Changed,"新帧失败可用同序号重试");
        check(policy.Evaluate(first,true,false,34)==FrameSubmissionReason.KeyFrame,"重复帧仍响应关键帧");
        check(policy.Evaluate(first,false,true,34)==FrameSubmissionReason.Vibration,"重复帧仍传递振动反馈");
        check(policy.Evaluate(first,false,false,229)==FrameSubmissionReason.Duplicate,"保活前不重复提交");
        check(policy.Evaluate(first,false,false,230)==FrameSubmissionReason.KeepAlive,"保活期限按成功编码时间计算");
        check(policy.Evaluate(new SourceFrame(3,4,1),false,false,35)==FrameSubmissionReason.Changed,"捕获重建同序号用新代次区分");
        check(policy.Evaluate(default,false,false,35)==FrameSubmissionReason.Fallback,"信号缺失恢复原提交");
        check(policy.Evaluate(new SourceFrame(1,2,0),false,false,35)==FrameSubmissionReason.Fallback,"未发布的零序号不可作为有效帧");
        policy.Commit(next,40);
        check(policy.Evaluate(next,false,false,41)==FrameSubmissionReason.Duplicate,"成功后消费当前序号");
        using var mapping=MemoryMappedFile.CreateNew(null,FrameSignalWire.Size);
        using var view=mapping.CreateViewAccessor();
        check(!FrameSignalWire.Read(view).Valid,"共享映射初始化期间不读取身份");
        view.Write(8,3L);view.Write(16,4L);view.Write(24,5L);view.Write(0,FrameSignalWire.Magic);
        check(FrameSignalWire.Read(view).Equals(new SourceFrame(3,4,5)),"共享身份只读取固定32字节布局");
        view.Write(0,FrameSignalWire.Magic+1);
        check(!FrameSignalWire.Read(view).Valid,"未知共享协议版本降级");
        using(var gate=new NativeFrameGate(_=>{}))
        {
            check(!gate.Vibrating(new TestMetadata()),"带Point的双振动结构零幅度识别");
            check(gate.Vibrating(new TestMetadata {Left=new TestVibration {Amplitude=.5f,Point=new Xenko.Core.Mathematics.Point {X=1,Y=2}}}),"振动幅度不因额外Point字段而丢失");
            check(gate.Vibrating(new TestMetadata {Right=new TestVibration {Amplitude=.3f}}),"右侧振动幅度单独识别");
        }
        using(var gate=new NativeFrameGate(_=>{}))
        {
            for(int attempt=0;attempt<2;attempt++)
            {
                bool rejected=false;try{gate.Vibrating(new object());}catch(NotSupportedException){rejected=true;}
                check(rejected,"元数据校验失败不能缓存为无振动："+attempt);
            }
        }
        bool old=NativeFrameGate.Supported;string? setting=Environment.GetEnvironmentVariable("AASC_STREAMER_FRAME_GATE");
        try
        {
            NativeFrameGate.Supported=false;
            check(!NativeFrameGate.Available,"旧Streamer无身份挂钩不包装原厂编码器");
            NativeFrameGate.Supported=true;Environment.SetEnvironmentVariable("AASC_STREAMER_FRAME_GATE","0");
            check(!NativeFrameGate.Available,"诊断关闭恢复原厂提交");
        }
        finally { NativeFrameGate.Supported=old;Environment.SetEnvironmentVariable("AASC_STREAMER_FRAME_GATE",setting); }
    }
    public struct TestVibration { public float Amplitude; public Xenko.Core.Mathematics.Point Point; }
    public struct TestMetadata { public TestVibration Left,Right; }
}

namespace Xenko.Core.Mathematics { public struct Point { public int X,Y; } }
