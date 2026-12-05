using System.Text.Json;
using System.Windows;
using VirtualDesktopClient.Enhancement;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private bool enhancementTesting;
    private Action<BridgeEvent>? enhancementProbeChanged;
    private Action<int,nint,nint>? enhancementProbeInput;

    internal async Task RunLocalEnhancementProbe(string clip,string config,string report,int seconds)
    {
        enhancementTesting=true;var stop=new CancellationTokenSource();var replay=new LocalVideoReplay();Task? feed=null;
        string? error=null;var events=new List<BridgeEvent>();var input=new List<object>();long beforeStop=0,afterStop=0;
        nint original=0;bool detached=false,restored=false;int sourceWidth=0,sourceHeight=0;
        try
        {
            enhancementProbeChanged=events.Add;
            enhancementProbeInput=(message,wparam,lparam)=>{
                if(message is not (0x100 or 0x101 or 0x201 or 0x202))return;
                var viewport=CurrentViewport();bool mapped=viewport.Map((short)(long)lparam,(short)((long)lparam>>16),false,out float x,out float y);
                input.Add(new{message,key=(long)wparam,x,y,mapped,active=VideoWindowActive});
            };
            ShowWorkspace();VideoContainer.Visibility=Visibility.Visible;VideoPlaceholder.Visibility=Visibility.Collapsed;UpdateLayout();
            original=video.VideoHandle;playback=new NativePlayback(original);playback.Failed=ex=>{error=ex.Message;stop.Cancel();};
            var active=playback;feed=Task.Run(()=>replay.RunAsync(active,clip,stop.Token));
            await Task.Delay(2500,stop.Token);
            sourceWidth=playback.Width;sourceHeight=playback.Height;
            var options=JsonSerializer.Deserialize<EnhancementOptions>(File.ReadAllText(config),new JsonSerializerOptions{PropertyNameCaseInsensitive=true})??throw new InvalidDataException("缺少测试选项");
            enhancementPath.Text=options.DllPath;enhancementScale.SelectedIndex=options.Upscale switch{"ls1"=>1,"fsr"=>2,_=>0};enhancementFg.IsChecked=options.FrameGeneration;enhancementCursor.IsChecked=options.ClipCursor;enhancementCapture.SelectedIndex=options.Capture=="wgc"?1:0;
            enhancementStarting=StartEnhancementAsync();await enhancementStarting;
            detached=enhancementView!=null&&GetParent(original)==new System.Windows.Interop.WindowInteropHelper(enhancementView).Handle;
            if(enhancement==null)throw new InvalidOperationException(enhancementStatus.Text);
            await Task.Delay(TimeSpan.FromSeconds(Math.Clamp(seconds,5,90)),stop.Token);
            beforeStop=playback.Frames;await StopEnhancementAsync();restored=video.VideoHandle==original&&GetParent(original)==new System.Windows.Interop.WindowInteropHelper(this).Handle;
            await Task.Delay(2000,stop.Token);afterStop=playback.Frames;
        }
        catch(OperationCanceledException){}
        catch(Exception ex){error=ex.ToString();}
        finally
        {
            stop.Cancel();if(feed!=null)try{await feed;}catch(OperationCanceledException){}
            await StopEnhancementAsync();
            bool activated=events.Any(value=>value.Type=="state"&&value.State=="active");
            File.WriteAllText(report,JsonSerializer.Serialize(new{error,activated,detached,restored,sourceWidth,sourceHeight,sourceFrames=replay.Frames,sourceFps=replay.Fps,
                frames=playback?.Frames,dropped=playback?.Dropped,beforeStop,afterStop,continued=afterStop>beforeStop,
                events,input,outputFps=(double?)null,outputFpsVerified=false,checkedUtc=DateTime.UtcNow},new JsonSerializerOptions{WriteIndented=true,PropertyNamingPolicy=JsonNamingPolicy.CamelCase}));
            enhancementProbeChanged=null;enhancementProbeInput=null;stop.Dispose();Close();
        }
    }
}
