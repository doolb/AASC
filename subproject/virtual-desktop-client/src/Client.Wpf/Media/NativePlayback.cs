using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using Vortice.MediaFoundation;

namespace VirtualDesktopClient.Media;

/// <summary>解码器和图形资源只属于同一 MTA 线程；有界输入阻止慢解码无限占用内存。</summary>
internal sealed partial class NativePlayback : IDisposable
{
    private readonly VideoSampleQueue queue=new();
    private readonly LatestFrameQueue<DecodedFrame> decodedFrames=new();
    private readonly CancellationTokenSource stop=new();
    private readonly FragmentedMp4Reader parser=new();
    private readonly Thread thread;
    private readonly nint window;
    internal volatile bool TemporaryZoom;
    internal volatile float ViewScale=1;
    internal volatile int RotationDegrees;
    internal float Zoom=>Math.Min(4,ViewScale*(TemporaryZoom?2:1));
    private FrameGenerationRequest frameGeneration = new(null, false, false, 60, false, null);
    private long currentDecodeTimestamp,currentReceiveTimestamp;
    private int sampleLogged;
    public Action<Exception>? Failed;
    internal readonly Shared.VideoStartup Startup=new();
    public long Frames;
    public long GeneratedFrames;
    public long SkippedInterpolations;
    public readonly FrameTiming Received=new(), Presented=new(), OutputPresented=new(), DecodeTime=new(), QueueWait=new(), FrameLatency=new();
    public bool DxgiOutput;
    public double DisplayRefreshRate = 60;
    public int LastInterpolationSlots;
    public long LastSourceTimestamp;
    public int Width,Height;
    public string LayoutDescription="";
    public int Queued => queue.Count;
    internal long LastWaitMs=>queue.LastWaitMs;
    public long Dropped => queue.Dropped;
    public long QueueOverflows => queue.Overflows;
    public int QueueHighWater => queue.HighWater;
    public long ReplacedDecodedFrames => decodedFrames.Replaced;
    private sealed record DecodedFrame(IMFSample Sample, VideoFrameLayout Layout, long Timestamp, long ReceivedTimestamp) : IDisposable
    {
        public void Dispose() => Sample.Dispose();
    }
    [DllImport("ole32.dll")]private static extern int CoInitializeEx(nint reserved,uint flags);
    [DllImport("ole32.dll")]private static extern void CoUninitialize();

    public NativePlayback(nint window)
    {
        this.window=window;
        parser.SampleReady+=FeedSample;
        thread=new Thread(Run){IsBackground=true,Name="AASC Native H264"};thread.SetApartmentState(ApartmentState.MTA);thread.Start();
    }
    public void Feed(ReadOnlyMemory<byte> bytes){if(IsOffice)return;if(bytes.Length>0){Startup.Data();VideoDiagnosticLog.Note($"插件视频字节 · {bytes.Length} B");}parser.Feed(bytes.Span);}

    // 设置快照由播放线程在下一帧读取，图形资源始终由同一个线程创建和释放。
    public void ConfigureEnhancement(string? directory, bool generate, bool upscale, int targetFps, bool fixedX2, Action<string>? status)
    {
        Volatile.Write(ref frameGeneration, new FrameGenerationRequest(directory, generate, upscale, targetFps, fixedX2, status));
    }

    // 直连原协议已提供 Annex-B 样本，无需经过插件 fMP4 解析。
    public void FeedSample(EncodedVideoSample sample)
    {
        if(IsOffice)return;
        if(sample.Data.Length>0){Startup.Data();if(Interlocked.Exchange(ref sampleLogged,1)==0)VideoDiagnosticLog.Note($"视频样本入队 · {sample.Data.Length} B · {sample.Width}x{sample.Height}");}Received.Tick();
        long start=System.Diagnostics.Stopwatch.GetTimestamp();
        var stamped=sample.ReceivedTimestamp>0?sample:sample with { ReceivedTimestamp=start };
        if(!stop.IsCancellationRequested)queue.Add(stamped);
        QueueWait.Add(System.Diagnostics.Stopwatch.GetElapsedTime(start).TotalMilliseconds);
    }

    private long decodedCount;
    internal long DecodedCount=>Interlocked.Read(ref decodedCount);
    private void EnqueueDecoded(IMFSample sample, VideoFrameLayout layout)
    {
        // 解码器回调结束即释放自己的引用，呈现线程需独立持有采样。
        nint pointer=sample.NativePointer;Marshal.AddRef(pointer);
        IMFSample retained;
        try { retained=new IMFSample(pointer); }
        catch { Marshal.Release(pointer);throw; }
        long timestamp;
        try { timestamp=sample.SampleTime; }
        catch(Exception) { timestamp=currentDecodeTimestamp; } // 部分解码器不向输出采样携带时间戳。
        Interlocked.Increment(ref decodedCount);
        decodedFrames.Put(new DecodedFrame(retained,layout,timestamp,currentReceiveTimestamp));
    }

    private void PresentLoop(D3D11VideoPresenter presenter)
    {
        int initialized=CoInitializeEx(0,0);
        try
        {
            Marshal.ThrowExceptionForHR(initialized);
            while (!stop.IsCancellationRequested)
            {
                using var frame=decodedFrames.Take(stop.Token);
                if(frame==null)break;
                var request=Volatile.Read(ref frameGeneration);
                GetWindowCrop(out Shared.OfficeCropRect? crop, out int cropDesktopW, out int cropDesktopH);
                presenter.Present(frame.Sample,frame.Layout,request,frame.Timestamp,()=>!stop.IsCancellationRequested&&ReferenceEquals(request,Volatile.Read(ref frameGeneration)),()=>decodedFrames.IsFull,Zoom,crop,cropDesktopW,cropDesktopH,RotationDegrees);
                Width=frame.Layout.Width;Height=frame.Layout.Height;DxgiOutput=presenter.DxgiDecoded;DisplayRefreshRate=presenter.RefreshRate;LastInterpolationSlots=presenter.LastInterpolationSlots;LastSourceTimestamp=presenter.LastSourceTimestamp;LayoutDescription=presenter.LayoutDescription;
                Interlocked.Exchange(ref GeneratedFrames,presenter.Generated);
                if(presenter.Presented!=Interlocked.Read(ref Frames))
                {
                    Startup.Frame();Interlocked.Exchange(ref Frames,presenter.Presented);
                    Presented.Tick();OutputPresented.Tick();
                    if(frame.ReceivedTimestamp>0)FrameLatency.Add(System.Diagnostics.Stopwatch.GetElapsedTime(frame.ReceivedTimestamp).TotalMilliseconds);
                }
            }
        }
        catch(Exception ex) { if(!stop.IsCancellationRequested) { VideoDiagnosticLog.Note($"视频呈现异常 · {ex.GetType().Name} · 0x{ex.HResult:X8}");try { Failed?.Invoke(ex); } finally { stop.Cancel(); } } }
        finally { if(initialized>=0)CoUninitialize(); }
    }

    private void Run()
    {
        int initialized=CoInitializeEx(0,0);MediaFoundationVideoDecoder? decoder=null;D3D11VideoPresenter? presenter=null;Thread? displayThread=null;
        try {
            Marshal.ThrowExceptionForHR(initialized);
            presenter=new D3D11VideoPresenter(window);
            presenter.GeneratedChanged=value=>{Interlocked.Exchange(ref GeneratedFrames,value);OutputPresented.Tick();};
            presenter.SkippedChanged=value=>Interlocked.Exchange(ref SkippedInterpolations,value);
            var activePresenter=presenter;
            displayThread=new Thread(()=>PresentLoop(activePresenter)){IsBackground=true,Name="AASC Native Present"};displayThread.SetApartmentState(ApartmentState.MTA);displayThread.Start();
            int inputWidth=0,inputHeight=0;
            foreach(var frame in queue.Read(stop.Token)) {
                if(decoder==null||frame.Width!=inputWidth||frame.Height!=inputHeight) {
                    decoder?.Dispose();inputWidth=frame.Width;inputHeight=frame.Height;
                    VideoDiagnosticLog.Note($"初始化 Media Foundation · {inputWidth}x{inputHeight}");
                    decoder=new MediaFoundationVideoDecoder(presenter.Device,inputWidth,inputHeight,EnqueueDecoded);
                }
                currentDecodeTimestamp=frame.Time;currentReceiveTimestamp=frame.ReceivedTimestamp;long started=System.Diagnostics.Stopwatch.GetTimestamp();decoder.Decode(frame);DecodeTime.Add(System.Diagnostics.Stopwatch.GetElapsedTime(started).TotalMilliseconds);
            }
        }catch(OperationCanceledException) { }
        catch(Exception ex) { if(!stop.IsCancellationRequested){VideoDiagnosticLog.Note($"视频解码线程异常 · {ex.GetType().Name} · 0x{ex.HResult:X8}");Failed?.Invoke(ex);}stop.Cancel(); }
        finally {
            stop.Cancel();
            try {
                if(displayThread!=null&&!displayThread.Join(5000))throw new TimeoutException("视频呈现线程尚未退出");
                decodedFrames.Dispose();decoder?.Dispose();presenter?.Dispose();
            }
            catch(Exception ex) { if(!stop.IsCancellationRequested)Failed?.Invoke(ex); }
            finally { if(initialized>=0)CoUninitialize(); }
        }
    }

    public void Cancel() => stop.Cancel();
    public void Dispose()
    {
        stop.Cancel();
        if(Thread.CurrentThread!=thread&&!thread.Join(5000))throw new TimeoutException("原生解码线程尚未退出");
        queue.Dispose();stop.Dispose();
    }
}
