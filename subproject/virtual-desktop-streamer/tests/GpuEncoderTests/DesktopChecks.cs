using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;

internal static class DesktopChecks
{
    public static async Task Run()
    {
        Provider provider=new();using IDisposable registration=HostVideoEncoders.Register(provider);
        if(!HostVideoEncoders.DesktopAvailable)throw new Exception("desktop unavailable");
        using HostMediaHub hub=new(new Backend(),new HostConfig());using HostPluginMediaServices services=hub.CreateServices();
        IDesktopVideoSession session=services.OpenDesktopVideo(new(){MaxWidth=1024,MaxHeight=768});
        if(provider.Configuration?.MaxWidth!=1024 || provider.Configuration.MaxHeight!=768)throw new Exception("desktop bounds not forwarded");
        Task<DesktopVideoFrame?> reading=Task.Run(()=>session.ReadFrame());
        if(!provider.Entered.Wait(2000))throw new Exception("desktop read not entered");
        Task revoke=Task.Run(()=>registration.Dispose());await Task.Delay(50);
        if(revoke.IsCompleted)throw new Exception("desktop revoke did not wait");
        provider.Resume.Set();await reading;await revoke;
        if(provider.Closed!=1 || HostVideoEncoders.DesktopAvailable)throw new Exception("desktop registration leaked");
        try {session.ReadFrame();throw new Exception("stale desktop allowed");}catch(ObjectDisposedException){}
        session.Dispose();services.Dispose();
        if(provider.Closed!=1)throw new Exception("desktop closed twice");
        try {services.OpenDesktopVideo(new());throw new Exception("revoked plugin allowed desktop");}catch(ObjectDisposedException){}
        Console.WriteLine("Desktop lifecycle passed: in-flight revocation, stale proxy, service revocation, idempotent close");
    }
    private sealed class Provider:IPluginVideoEncoder,IPluginDesktopVideoEncoder
    {
        public DesktopVideoConfiguration? Configuration;
        public readonly ManualResetEventSlim Entered=new(),Resume=new();public int Closed;
        public VideoEncoderCapabilities GetEncoderCapabilities()=>new(){H264=true};
        public IPluginVideoEncoderSession CreateEncoder(VideoEncoderConfiguration config)=>throw new NotSupportedException();
        public IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration config) {Configuration=config;return new Desktop(this);}
        private sealed class Desktop(Provider owner):IDesktopVideoSession
        {
            public DesktopVideoFrame? ReadFrame(){owner.Entered.Set();if(!owner.Resume.Wait(2000))throw new TimeoutException();return null;}
            public void Configure(int bitrate,bool keyFrame){}
            public void Dispose()=>owner.Closed++;
        }
    }
    private sealed class Backend:IHostMediaBackend
    {
        public event Action? Revoked {add{} remove{}}
        public HostMediaCapabilities GetCapabilities()=>new();public void StartAudio(Action<byte[],int,int> publish){}public void StopAudio(){}
        public void SendInput(HostInputCommand command){}public void ReleaseInput(){}public void Dispose(){}
    }
}
