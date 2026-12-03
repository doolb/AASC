using System.Collections.Concurrent;
using System.Runtime.InteropServices;

namespace VirtualDesktopClient.Media;

/// <summary>解码器和图形资源只属于同一 MTA 线程；有界输入阻止慢解码无限占用内存。</summary>
internal sealed class NativePlayback : IDisposable
{
    private readonly VideoSampleQueue queue=new();
    private readonly CancellationTokenSource stop=new();
    private readonly FragmentedMp4Reader parser=new();
    private readonly Thread thread;
    private readonly nint window;
    public Action<Exception>? Failed;
    public long Frames;
    public readonly FrameTiming Received=new(), Presented=new(), DecodeTime=new(), QueueWait=new();
    public bool DxgiOutput;
    public int Width,Height;
    public string LayoutDescription="";
    public int Queued => queue.Count;
    public long Dropped => queue.Dropped;
    [DllImport("ole32.dll")]private static extern int CoInitializeEx(nint reserved,uint flags);
    [DllImport("ole32.dll")]private static extern void CoUninitialize();

    public NativePlayback(nint window)
    {
        this.window=window;
        parser.SampleReady+=FeedSample;
        thread=new Thread(Run){IsBackground=true,Name="AASC Native H264"};thread.SetApartmentState(ApartmentState.MTA);thread.Start();
    }
    public void Feed(ReadOnlyMemory<byte> bytes) => parser.Feed(bytes.Span);

    // 直连原协议已提供 Annex-B 样本，无需经过插件 fMP4 解析。
    public void FeedSample(EncodedVideoSample sample)
    { Received.Tick();long start=System.Diagnostics.Stopwatch.GetTimestamp();if(!stop.IsCancellationRequested)queue.Add(sample);QueueWait.Add(System.Diagnostics.Stopwatch.GetElapsedTime(start).TotalMilliseconds); }

    private void Run()
    {
        int initialized=CoInitializeEx(0,0);MediaFoundationVideoDecoder? decoder=null;D3D11VideoPresenter? presenter=null;
        try {
            Marshal.ThrowExceptionForHR(initialized);
            presenter=new D3D11VideoPresenter(window);
            int inputWidth=0,inputHeight=0;
            foreach(var frame in queue.Read(stop.Token)) {
                if(decoder==null||frame.Width!=inputWidth||frame.Height!=inputHeight) {
                    decoder?.Dispose();inputWidth=frame.Width;inputHeight=frame.Height;
                    decoder=new MediaFoundationVideoDecoder(presenter.Device,inputWidth,inputHeight,(sample,layout)=>{
                        presenter.Present(sample,layout);Width=layout.Width;Height=layout.Height;DxgiOutput=presenter.DxgiDecoded;LayoutDescription=presenter.LayoutDescription;
                        if(presenter.Presented!=Interlocked.Read(ref Frames)){Interlocked.Exchange(ref Frames,presenter.Presented);Presented.Tick();}
                    });
                }
                long started=System.Diagnostics.Stopwatch.GetTimestamp();decoder.Decode(frame);DecodeTime.Add(System.Diagnostics.Stopwatch.GetElapsedTime(started).TotalMilliseconds);
            }
        }catch(OperationCanceledException) { }
        catch(Exception ex) { if(!stop.IsCancellationRequested)Failed?.Invoke(ex);stop.Cancel(); }
        finally {
            try { decoder?.Dispose();presenter?.Dispose(); }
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
