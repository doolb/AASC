using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktopClient.Media;

internal static class DirectVideoChecks
{
    public static async Task Run(Action<bool,string> check,string root)
    {
        CheckNativeSwitch(check,Path.Combine(root,"native-switch"));
        byte[] sps={0,0,0,1,0x67,0x42,0xc0,0x28,1,2};
        byte[] pps={0,0,0,1,0x68,3,4};byte[] slice={0,0,0,1,0x65,5,6,7};
        byte[] source=sps.Concat(pps).Concat(slice).ToArray();
        Fmp4Muxer mux=new();FragmentedMp4Reader reader=new();List<EncodedVideoSample> decoded=[];reader.SampleReady+=decoded.Add;
        for(int i=0;i<8;i++) {
            DesktopVideoFrame frame=new(){AnnexB=source,Width=i<4?1920:1280,Height=i<4?1080:720,KeyFrame=true,Timestamp100ns=10000000L*i/30,Duration100ns=333333,Generation=i<4?1:2};
            foreach(byte[] packet in mux.Push(frame)) for(int j=0;j<packet.Length;j+=7)reader.Feed(packet.AsSpan(j,Math.Min(7,packet.Length-j)));
        }
        reader.Complete();check(decoded.Count==8,"直接fMP4跨网络分块完整回读");
        check(decoded.All(s=>s.Data.SequenceEqual(source)),"fMP4参数集及NAL逐字节一致");
        check(decoded[4].Width==1280 && decoded[3].Width==1920,"fMP4显示模式变更更新初始化段");
        check(decoded.Skip(1).Select((s,i)=>s.Time==decoded[i].Time+decoded[i].Duration && s.KeyFrame).All(v=>v),"fMP4时间轴连续且保留关键帧");
        CheckPacing(check,source);
        var wire=new Aasc.Streamer.Media.DirectVideoPacket {Data=source,Width=1920,Height=1080,Time=1234567,Duration=333333,Generation=1,KeyFrame=true};
        var copy=Aasc.Streamer.Media.DirectVideoPacket.Parse(wire.Pack());check(copy.Data.SequenceEqual(source)&&copy.Time==wire.Time,"直接AnnexB管道契约无损");
        bool rejected=false;try{Aasc.Streamer.Media.DirectVideoPacket.Parse(new byte[40]);}catch(InvalidDataException){rejected=true;}check(rejected,"直接包拒绝错误版本");
        Directory.CreateDirectory(root);OptionStore options=new(root);check(options.Read().MediaSource=="auto","媒体源默认auto");options.SetMediaSource("compute");check(new OptionStore(root).Read().MediaSource=="compute","媒体源持久化");
        rejected=false;try{options.SetMediaSource("unknown");}catch(ArgumentException){rejected=true;}check(rejected&&options.Read().MediaSource=="compute","媒体源拒绝无效值并保留权威状态");
        check(options.Read().EncodingResolution=="720p","旧配置缺省720p");
        foreach(string name in new[]{"source","1080p","900p","720p","540p","360p"}) {
            options.SetResolution(name,333,777);RemoteOptions saved=new OptionStore(root).Read();
            check(saved.EncodingResolution==name && saved.MaxWidth==0 && saved.MaxHeight==0,"档位持久化并清除自定义边界 "+name);
        }
        options.SetResolution("custom",1024,768);
        check(new OptionStore(root).Read().MaxWidth==1024 && !OptionStore.Resolution("custom",1024,768).OrientBounds,"自定义边界保持方向");
        foreach((int w,int h) in new[]{(0,720),(1281,720),(4096,4096),(8192,720),(16,0)}) {
            rejected=false;try{options.SetResolution("custom",w,h);}catch(ArgumentException){rejected=true;}
            check(rejected && options.Read().EncodingResolution=="custom" && options.Read().MaxWidth==1024,"非法边界保留权威配置");
        }
        rejected=false;try{options.SetResolution("unknown",0,0);}catch(ArgumentException){rejected=true;}check(rejected,"拒绝未知尺寸档位");
        FakeMedia media=new();FakeProvider provider=new(source);using DirectVideoBridge bridge=new(provider,media,false,false);using CancellationTokenSource stop=new();int frames=0;List<byte> packetKinds=[];string mime="";
        await bridge.StartAsync(new(),"","",async(kind,bytes)=> {packetKinds.Add(kind);if(kind==6)mime=System.Text.Encoding.UTF8.GetString(bytes);if(kind==2){Interlocked.Increment(ref frames);await Task.Delay(40,stop.Token);}},stop.Token,false,"low300");
        await Task.Delay(200);stop.Cancel();bridge.Dispose();
        check(provider.Configuration?.MaxWidth==1280 && provider.Configuration.MaxHeight==720 && provider.Configuration.OrientBounds,"直接源传递默认720p边界");
        check(packetKinds[0]==6 && packetKinds[1]==2 && mime=="video/mp4; codecs=\"avc1.42C028\"","浏览器先收到真实SPS派生的MIME再收到fMP4初始化段");
        check(provider.Configuration?.FrameRate==30 && provider.Configuration.TargetBitrate==1500000,"Compute原生fMP4源使用传入的低带宽预算");
        check(frames>1&&provider.Closed==1,"直接源消费后停止归还编码会话");
        check(provider.Reads>frames/2&&media.Released>0,"直接源采集独立推进并释放输入");
        check(MediaLease.Gate.CurrentCount==1,"直接源停止归还共享媒体租约");
    }
    private static void CheckNativeSwitch(Action<bool,string> check,string root)
    {
        Directory.CreateDirectory(root);var options=new OptionStore(root);
        check(!options.Read().NativeComputeEnabled,"原协议新配置默认原厂编码");
        File.WriteAllText(Path.Combine(root,"remote-options.json"),"{}");
        check(!options.Read().NativeComputeEnabled,"旧配置反序列化缺字段默认原厂编码");
        options.SetNativeCompute(false);options.SetMediaSource("compute");
        check(!new OptionStore(root).Read().NativeComputeEnabled,"显式关闭跨存储实例保留且不受媒体来源影响");
        options.SetNativeCompute(true);check(new OptionStore(root).Read().NativeComputeEnabled,"显式开启跨存储实例保留");
        var original=Aasc.Streamer.Plugin.Host.NativeEncoderBridge.GetState();
        try {
            var disabled=Aasc.Streamer.Plugin.Host.NativeEncoderBridge.Configure(false);
            check(!disabled.Enabled,"宿主策略接受关闭");disabled.Enabled=true;
            check(!Aasc.Streamer.Plugin.Host.NativeEncoderBridge.GetState().Enabled,"状态快照修改不影响宿主权威配置");
            check(Aasc.Streamer.Plugin.Host.NativeEncoderBridge.Configure(true).Enabled,"宿主策略接受开启");
        }finally{Aasc.Streamer.Plugin.Host.NativeEncoderBridge.Configure(original.Enabled);}
    }
    private static void CheckPacing(Action<bool,string> check,byte[] source)
    {
        var mux=new Fmp4Muxer();var reader=new FragmentedMp4Reader();List<EncodedVideoSample> frames=[];reader.SampleReady+=frames.Add;
        foreach(long time in new[]{1000000L,1333333L,2000000L,2333333L})foreach(var bytes in mux.Push(new(){AnnexB=source,Width=640,Height=360,Generation=1,KeyFrame=true,Timestamp100ns=time,Duration100ns=333333}))reader.Feed(bytes);
        check(frames.Skip(1).Select((f,i)=>f.Time==frames[i].Time+frames[i].Duration).All(v=>v)&&frames[2].Duration==666667,"编码抖动/跳帧后容器无时间空隙且保留流逝时间");
        var big=source.Concat(Enumerable.Repeat((byte)0x55,512*1024)).ToArray();long before=GC.GetAllocatedBytesForCurrentThread();
        foreach(var bytes in mux.Push(new(){AnnexB=big,Width=640,Height=360,Generation=1,KeyFrame=true,Timestamp100ns=2666666,Duration100ns=333333}))GC.KeepAlive(bytes);
        long allocated=GC.GetAllocatedBytesForCurrentThread()-before;
        check(allocated<big.Length*2,"512 KiB 样本封装分配小于两倍输入："+allocated);
    }
    private sealed class FakeProvider(byte[] bytes):IHostDesktopVideoServices
    {
        public DesktopVideoConfiguration? Configuration;
        public int Reads,Closed;public bool DesktopVideoAvailable=>true;
        public IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration configuration) {Configuration=configuration;return new Session(this,bytes);}
        private sealed class Session(FakeProvider owner,byte[] bytes):IDesktopVideoSession
        {
            public DesktopVideoFrame ReadFrame()=>new(){AnnexB=bytes,Width=1920,Height=1080,Timestamp100ns=Interlocked.Increment(ref owner.Reads)*333333L,Duration100ns=333333,Generation=1,KeyFrame=true};
            public void Configure(int bitrate,bool keyFrame){}
            public void Dispose()=>owner.Closed++;
        }
    }
    private sealed class FakeMedia:IHostMediaSession
    {
        public int Released;
        public HostAudioFormat StartAudio()=>throw new Exception("测试不应启动音频");public byte[]? ReadAudio(int timeout)=>null;
        public void StopAudio(){}public void SendInput(HostInputCommand command){}public void ReleaseInput()=>Released++;public void Close(){}
    }
}
