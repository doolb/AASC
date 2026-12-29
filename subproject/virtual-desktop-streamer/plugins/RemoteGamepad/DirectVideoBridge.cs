using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;
using Aasc.Streamer.Media;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>直接桌面源：采集编码独立推进，消费者只取最新完整IDR；慢网络不积累旧画面。</summary>
    internal sealed class DirectVideoBridge : IMediaSource
    {
        private readonly IHostDesktopVideoServices provider;
        private readonly IHostMediaSession media;
        private readonly Func<DesktopVideoConfiguration, IDesktopVideoSession>? platform;
        // 全帧内编码可直接替换待发帧，平台 H264 不能跳过参考帧。以单槽背压保证解码顺序。
        private readonly SemaphoreSlim writable = new SemaphoreSlim(1,1);
        private readonly bool rtc, audioAvailable;
        private readonly DesktopVideoConfiguration encoding;
        private readonly string resolution;
        private readonly object gate=new object();
        private readonly SemaphoreSlim available=new SemaphoreSlim(0,1);
        private IDesktopVideoSession? encoder;
        private DesktopVideoFrame? latest;
        private CancellationTokenSource? stop;
        private Task? capture,audio,output;
        private bool owned,audioOwned;
        private int disposed;
        private Exception? captureError;
        private volatile bool active;
        private double captureGapMax,readMax,sendMax;
        public bool Active => active;
        public string Source => platform == null ? "compute" : "native";
        public Task Completion => output ?? Task.CompletedTask;
        public DirectVideoBridge(IHostDesktopVideoServices provider,IHostMediaSession media,bool rtc,bool audioAvailable,RemoteOptions? options=null,Func<DesktopVideoConfiguration, IDesktopVideoSession>? platform=null)
        {
            this.provider=provider;this.platform=platform;this.media=media;this.rtc=rtc;this.audioAvailable=audioAvailable;
            options=options??new RemoteOptions();resolution=options.EncodingResolution;
            encoding=OptionStore.Resolution(resolution,options.MaxWidth,options.MaxHeight);
        }
        public async Task StartAsync(RemoteConfig config,string address,string directory,Func<byte,byte[],Task> packet,CancellationToken token,bool screenshot,string? browserBandwidth=null)
        {
            if(!MediaLease.Gate.Wait(0)) throw new InvalidOperationException("媒体会话已被占用"); owned=true;
            try
            {
                stop=CancellationTokenSource.CreateLinkedTokenSource(token); CancellationToken current=stop.Token;
                VirtualDesktopClient.Shared.BrowserBandwidth profile=VirtualDesktopClient.Shared.BrowserBandwidth.Parse(browserBandwidth??"standard");
                encoding.FrameRate=profile.FrameRate;encoding.TargetBitrate=profile.VideoBitrate;
                encoder=platform?.Invoke(encoding) ?? provider.OpenDesktopVideo(encoding);
                TaskCompletionSource<bool> started=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                capture=Task.Factory.StartNew(()=>{
                    Stopwatch clock=Stopwatch.StartNew(); long next=0,lastCapture=0; bool first=true;
                    try {
                        while(!current.IsCancellationRequested) {
                            long before=Stopwatch.GetTimestamp();DesktopVideoFrame? frame=encoder.ReadFrame();long after=Stopwatch.GetTimestamp();
                            lock(gate){readMax=Math.Max(readMax,(after-before)*1000d/Stopwatch.Frequency);if(lastCapture!=0)captureGapMax=Math.Max(captureGapMax,(after-lastCapture)*1000d/Stopwatch.Frequency);lastCapture=after;}
                            if(frame==null) {
                                if(first && clock.ElapsedMilliseconds>10000) throw new TimeoutException("first_frame_unavailable");
                                current.WaitHandle.WaitOne(20); continue;
                            }
                            first=false;
                            if (platform != null) writable.Wait(current);
                            lock(gate) { latest=frame; if(available.CurrentCount==0)available.Release(); }
                            if (platform != null) continue;
                            next=Math.Max(next+10000000/profile.FrameRate,clock.Elapsed.Ticks);
                            int delay=(int)((next-clock.Elapsed.Ticks)/10000);
                            if(delay>0)current.WaitHandle.WaitOne(delay);
                        }
                    } catch(Exception ex) { if(!current.IsCancellationRequested) { lock(gate)captureError=ex; started.TrySetException(ex); } }
                    finally { lock(gate)if(available.CurrentCount==0)available.Release(); }
                },CancellationToken.None,TaskCreationOptions.LongRunning,TaskScheduler.Default);
                if(audioAvailable) {
                    media.StartAudio();audioOwned=true;
                    audio=Task.Factory.StartNew(()=>{
                        try { while(!current.IsCancellationRequested) { byte[]? pcm=media.ReadAudio(100);if(pcm!=null)packet(1,pcm).GetAwaiter().GetResult(); } }
                        catch(Exception ex) { if(!current.IsCancellationRequested) { lock(gate)captureError=ex;stop.Cancel();started.TrySetException(ex); } }
                    },CancellationToken.None,TaskCreationOptions.LongRunning,TaskScheduler.Default);
                }
                output=Task.Run(async()=>{
                    Fmp4Muxer muxer=new Fmp4Muxer();string sentMime="";long lastStats=-10000000;
                    try {
                        while(!current.IsCancellationRequested) {
                            await available.WaitAsync(current).ConfigureAwait(false);
                            DesktopVideoFrame? frame;lock(gate) { if(captureError!=null)throw new IOException("直接媒体采集失败",captureError);frame=latest;latest=null; }
                            if(frame==null)continue;
                            long sending=Stopwatch.GetTimestamp();
                            if(rtc) {
                                byte[] bytes=new DirectVideoPacket {Data=frame.AnnexB,Time=frame.Timestamp100ns,Duration=frame.Duration100ns,Width=frame.Width,Height=frame.Height,Generation=frame.Generation,KeyFrame=frame.KeyFrame}.Pack();
                                await packet(4,bytes).ConfigureAwait(false);
                            } else foreach(byte[] bytes in muxer.Push(frame)) {
                                if(sentMime!=muxer.Mime) {await packet(6,Encoding.UTF8.GetBytes(muxer.Mime)).ConfigureAwait(false);sentMime=muxer.Mime;}
                                await packet(2,bytes).ConfigureAwait(false);
                            }
                            if (platform != null) writable.Release();
                            sendMax=Math.Max(sendMax,(Stopwatch.GetTimestamp()-sending)*1000d/Stopwatch.Frequency);
                            active=true;started.TrySetResult(true);
                            if(frame.Timestamp100ns-lastStats>=10000000) {
                                lastStats=frame.Timestamp100ns;
                                string backend = platform == null ? "d3d12-compute" : "ffmpeg";
                                string stats="{\"source\":\""+Source+"\",\"backend\":\""+backend+"\",\"width\":"+frame.Width+",\"height\":"+frame.Height+",\"qp\":"+frame.Qp+",\"actualBitrate\":"+((long)frame.ActualBitrate)+",\"budgetExceeded\":"+(frame.BudgetExceeded?"true":"false")+",\"generation\":"+frame.Generation+",\"cursorComposited\":"+(platform == null ? "false" : "true")+"}";
                                stats=stats.Substring(0,stats.Length-1)+",\"encodingResolution\":\""+resolution+"\",\"encodeMilliseconds\":"+frame.EncodeMilliseconds.ToString(System.Globalization.CultureInfo.InvariantCulture)+"}";
                                lock(gate)stats=stats.Substring(0,stats.Length-1)+",\"captureGapMaxMs\":"+captureGapMax.ToString(System.Globalization.CultureInfo.InvariantCulture)+",\"readMaxMs\":"+readMax.ToString(System.Globalization.CultureInfo.InvariantCulture)+",\"sendMaxMs\":"+sendMax.ToString(System.Globalization.CultureInfo.InvariantCulture)+"}";
                                await packet(8,Encoding.UTF8.GetBytes(stats)).ConfigureAwait(false);
                            }
                        }
                        lock(gate)if(captureError!=null)throw new IOException("直接音频采集失败",captureError);
                    } catch(Exception ex) { started.TrySetException(ex);throw; }
                    finally { active=false;stop.Cancel(); }
                });
                using(CancellationTokenRegistration registration=current.Register(()=>started.TrySetCanceled())) await started.Task.ConfigureAwait(false);
            } catch { Dispose(); throw; }
        }
        public void ConfigureMedia(int bitrate,bool keyFrame) { encoder?.Configure(bitrate,keyFrame); }
        public void Send(RemoteRequest request)
        {
            if(!active)throw new InvalidOperationException("直接视频尚未就绪");
            if(request.Type=="input.release") {media.ReleaseInput();return;}
            if(!Enum.TryParse(request.Kind,false,out HostInputKind kind) || !Enum.IsDefined(typeof(HostInputKind),kind)) throw new ArgumentException("未知输入类型");
            media.SendInput(new HostInputCommand {Kind=kind,Code=request.Code,X=request.X,Y=request.Y,VirtualDesktop=request.VirtualDesktop,
                Buttons=request.Buttons,LeftTrigger=request.LeftTrigger,RightTrigger=request.RightTrigger,LeftX=request.LeftX,LeftY=request.LeftY,RightX=request.RightX,RightY=request.RightY});
        }
        public void Dispose()
        {
            if(Interlocked.Exchange(ref disposed,1)!=0)return;
            active=false;stop?.Cancel();
            try {
                foreach(Task? task in new[]{capture,audio,output})try{task?.GetAwaiter().GetResult();}catch(Exception){}
                try { encoder?.Dispose(); } finally { try { if(audioOwned)media.StopAudio(); } finally { media.ReleaseInput(); } }
            } finally { encoder=null;stop?.Dispose();writable.Dispose();available.Dispose();if(owned){owned=false;MediaLease.Gate.Release();} }
        }
    }
}
