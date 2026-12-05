using System.Diagnostics;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using VirtualDesktopClient.Enhancement;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient;

/// <summary>离线回放使用相同解码与呈现链路，按片段时间戳投喂，避免测试把文件解码速度当源帧率。</summary>
internal sealed class EnhancementProbeWindow : Window
{
    private readonly D3D11VideoHost video = new();
    private readonly CancellationTokenSource stop = new();
    private readonly List<object> events = [];
    private readonly string clip, optionsFile, report;
    private readonly int seconds;
    private NativePlayback? playback;
    private BridgeSession? bridge;
    private string? error;
    private bool closed;
    private long sourceFrames;
    private int keyEvents, mouseEvents;
    private long started;
    private Task? feed;

    public EnhancementProbeWindow(string clip, string optionsFile, string report, int seconds)
    {
        this.clip=clip;this.optionsFile=optionsFile;this.report=report;this.seconds=Math.Clamp(seconds,5,120);
        Title="AASC Enhancement Probe";Width=640;Height=400;WindowStyle=WindowStyle.None;ResizeMode=ResizeMode.NoResize;
        Background=Brushes.Black;Content=new Border{Child=video};WindowStartupLocation=WindowStartupLocation.CenterScreen;
        video.InputMessage=(message,wparam,lparam)=> { if(message is 0x100 or 0x101)keyEvents++;if(message is 0x201 or 0x202)mouseEvents++; };
        PreviewKeyDown+=(_,_)=>keyEvents++;
        PreviewMouseDown+=(_,_)=>mouseEvents++;
        Loaded+=async(_,_)=>await RunAsync();
        Closing+=async(_,e)=> { if(closed)return;e.Cancel=true;stop.Cancel();await CleanupAsync();closed=true;Close(); };
    }

    private async Task RunAsync()
    {
        try
        {
            // WPF 单位是 DIP；基准固定为 640×400 物理像素，独立于远端系统缩放。
            var dpi=VisualTreeHelper.GetDpi(this);Width=640/dpi.DpiScaleX;Height=400/dpi.DpiScaleY;UpdateLayout();
            var samples=new List<EncodedVideoSample>();var parser=new FragmentedMp4Reader();parser.SampleReady+=samples.Add;
            using(var input=File.OpenRead(clip)){var buffer=new byte[65536];int count;while((count=input.Read(buffer))>0)parser.Feed(buffer.AsSpan(0,count));parser.Complete();}
            if(samples.Count<30)throw new InvalidDataException("测试片段不足30帧");
            playback=new NativePlayback(video.VideoHandle);playback.Failed=ex=>{error=ex.Message;stop.Cancel();};
            started=Stopwatch.GetTimestamp();
            feed=Task.Run(async()=> {
                long duration=samples[^1].Time+samples[^1].Duration-samples[0].Time;
                long cycle=0;
                while(!stop.IsCancellationRequested)
                {
                    foreach(var sample in samples)
                    {
                        double due=(cycle*duration+sample.Time-samples[0].Time)/10000d;
                        double wait=due-Stopwatch.GetElapsedTime(started).TotalMilliseconds;
                        if(wait>0)await Task.Delay(TimeSpan.FromMilliseconds(wait),stop.Token);
                        stop.Token.ThrowIfCancellationRequested();
                        playback.FeedSample(sample with{Time=sample.Time+cycle*duration});Interlocked.Increment(ref sourceFrames);
                    }
                    cycle++;
                }
            },stop.Token);
            await Task.Delay(2500,stop.Token);
            if(optionsFile!="off")
            {
                var options=JsonSerializer.Deserialize<EnhancementOptions>(File.ReadAllText(optionsFile),new JsonSerializerOptions{PropertyNameCaseInsensitive=true})??throw new InvalidDataException("缺少测试选项");
                Activate();Focus();
                bridge=await BridgeSession.StartAsync(Environment.ProcessPath!,new WindowInteropHelper(this).Handle,options,1,value=>{lock(events)events.Add(new{utc=DateTime.UtcNow,value});});
            }
            await Task.Delay(TimeSpan.FromSeconds(seconds)-TimeSpan.FromMilliseconds(2500),stop.Token);
            stop.Cancel();try{await feed;}catch(OperationCanceledException){}
        }
        catch(OperationCanceledException){}
        catch(Exception ex){error=ex.ToString();}
        finally
        {
            stop.Cancel();
            if(feed!=null)try{await feed;}catch(OperationCanceledException){}
            object[] capturedEvents;lock(events)capturedEvents=events.ToArray();
            var result=new {error,sourceFrames,sourceFps=started==0?0:sourceFrames/Stopwatch.GetElapsedTime(started).TotalSeconds,
                frames=playback?.Frames,width=playback?.Width,height=playback?.Height,dropped=playback?.Dropped,
                timings=playback?.Presented.Snapshot(),bridgeState=bridge?.State,keyEvents,mouseEvents,
                outputFps=(double?)null,outputFpsEvidence="尚需独立呈现测量；不由源FPS推算",events=capturedEvents,checkedUtc=DateTime.UtcNow};
            await CleanupAsync();Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(report))!);
            File.WriteAllText(report,JsonSerializer.Serialize(result,new JsonSerializerOptions{WriteIndented=true,PropertyNamingPolicy=JsonNamingPolicy.CamelCase}));closed=true;Close();
        }
    }
    private async Task CleanupAsync()
    {
        var enhanced=bridge;bridge=null;if(enhanced!=null)await enhanced.DisposeAsync();
        var active=playback;playback=null;active?.Cancel();if(active!=null)await Task.Run(active.Dispose);
    }
}
