using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;

static class Program
{
    static void Check(bool condition,string message) { if(!condition) throw new Exception(message); }
    static void Throws<T>(Action action) where T:Exception
    {
        try { action(); } catch(T) { return; }
        throw new Exception("Expected "+typeof(T).Name);
    }
    static async Task Main()
    {
        await DesktopChecks.Run();
        Throws<NotSupportedException>(()=>HostVideoEncoders.Open(new()));
        Throws<NotSupportedException>(()=>HostVideoEncoders.Register(new Provider { H264=false }));
        var provider=new Provider();
        var registration=HostVideoEncoders.Register(provider);
        var session=HostVideoEncoders.Open(new());
        // 撤销必须等待正在执行的编码，之后所有旧句柄均拒绝输入。
        var encoding=Task.Run(()=>session.Encode(new() { Timestamp=123 }));
        Check(provider.Entered.Wait(2000),"encoding did not start");
        var revoking=Task.Run(()=>registration.Dispose());
        await Task.Delay(50);
        Check(!revoking.IsCompleted,"revocation raced active encoding");
        provider.Resume.Set();
        Check((await encoding).Timestamp==123,"timestamp changed");
        await revoking;
        Check(provider.Closed==1 && !HostVideoEncoders.Available,"registration leaked");
        Throws<ObjectDisposedException>(()=>session.Encode(new()));
        session.Dispose(); registration.Dispose(); Check(provider.Closed==1,"double close");
        var failing=new Provider { FailClose=true }; failing.Resume.Set();
        var failureRegistration=HostVideoEncoders.Register(failing);
        HostVideoEncoders.Open(new()); HostVideoEncoders.Open(new());
        Throws<InvalidOperationException>(()=>failureRegistration.Dispose());
        Check(failing.Closed==2 && !HostVideoEncoders.Available,"failure skipped remaining sessions");
        Console.WriteLine("Encoder lifecycle passed: missing/incompatible provider, in-flight revoke, stale session, idempotent close, failing-close cleanup");
    }
    sealed class Provider:IPluginVideoEncoder
    {
        public bool H264=true,FailClose;
        public int Closed;
        public readonly ManualResetEventSlim Entered=new(),Resume=new();
        public VideoEncoderCapabilities GetEncoderCapabilities()=>new() { H264=H264 };
        public IPluginVideoEncoderSession CreateEncoder(VideoEncoderConfiguration configuration)=>new Session(this);
        sealed class Session(Provider owner):IPluginVideoEncoderSession
        {
            public VideoEncoderPacket Encode(VideoEncoderInput input)
            {
                owner.Entered.Set(); if(!owner.Resume.Wait(2000))throw new TimeoutException();
                return new() { Timestamp=input.Timestamp };
            }
            public void Dispose() { ++owner.Closed; if(owner.FailClose)throw new IOException("test close failure"); }
        }
    }
}
