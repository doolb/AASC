using System.Runtime.InteropServices;
using System.Windows.Interop;
using Vortice;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using Vortice.Mathematics;
using Vortice.MediaFoundation;
using static Vortice.Direct3D11.D3D11;

namespace VirtualDesktopClient.Media;

/// <summary>WPF 内的原生 HWND；图形对象由专用播放线程持有，界面线程只转发窗口输入。</summary>
internal sealed class D3D11VideoHost : HwndHost
{
    // STATIC 默认返回 HTTRANSPARENT，真实鼠标会穿过视频；SS_NOTIFY 让其命中客户区。
    // 保留原有子窗口、可见和 Tab 焦点样式，输入仍沿现有 HWND 消息与视口映射转发。
    private const int StaticNotify = 0x00000100;
    private const int VideoWindowStyle = 0x50010000 | StaticNotify;
    public nint VideoHandle { get; private set; }
    public Action<int, nint, nint>? InputMessage;
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern nint CreateWindowEx(int ex, string kind, string name, int style, int x, int y, int width, int height, nint parent, nint menu, nint instance, nint parameter);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(nint window);
    [DllImport("user32.dll")] private static extern nint SetFocus(nint window);
    [DllImport("user32.dll")] private static extern nint SetCapture(nint window);
    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    private int mouseButtons;
    private bool endingCapture;
    protected override HandleRef BuildWindowCore(HandleRef parent)
    {
        VideoHandle = CreateWindowEx(0, "static", "NativeVideo", VideoWindowStyle, 0, 0, 100, 100, parent.Handle, 0, 0, 0);
        if (VideoHandle == 0) throw new System.ComponentModel.Win32Exception();
        return new HandleRef(this, VideoHandle);
    }
    protected override void DestroyWindowCore(HandleRef window) { DestroyWindow(window.Handle); VideoHandle=0; }
    protected override nint WndProc(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        if (message is 0x201 or 0x203 or 0x204 or 0x206 or 0x207 or 0x209) { SetFocus(hwnd);SetCapture(hwnd);mouseButtons|=message is 0x201 or 0x203?1:message is 0x204 or 0x206?2:4; }
        if(message is 0x20b or 0x20d){SetFocus(hwnd);SetCapture(hwnd);mouseButtons|=((long)wParam>>16)==1?8:16;}
        // 正常抬键结束捕获不应释放仍按住的 Ctrl/Shift；意外丢失捕获仍通知上层。
        if(message!=0x215||!endingCapture)InputMessage?.Invoke(message, wParam, lParam);
        if(message is 0x202 or 0x205 or 0x208){mouseButtons&=~(message==0x202?1:message==0x205?2:4);if(mouseButtons==0){endingCapture=true;try{ReleaseCapture();}finally{endingCapture=false;}}}
        if(message==0x20c){mouseButtons&=~(((long)wParam>>16)==1?8:16);if(mouseButtons==0){endingCapture=true;try{ReleaseCapture();}finally{endingCapture=false;}}}
        if(message is 0x8 or 0x1f){mouseButtons=0;ReleaseCapture();}
        if(message==0x215)mouseButtons=0;
        if (message is 0x100 or 0x101 or 0x104 or 0x105 or 0x200 or 0x201 or 0x202 or 0x203 or 0x204 or 0x205 or 0x206 or 0x207 or 0x208 or 0x209 or 0x20a or 0x20b or 0x20c or 0x20d or 0x20e) handled=true;
        return base.WndProc(hwnd,message,wParam,lParam,ref handled);
    }
}

/// <summary>NV12 原生纹理经视频处理器转换与缩放，直接呈现到窗口交换链。</summary>
internal sealed class D3D11VideoPresenter : IDisposable
{
    private readonly nint window;
    public ID3D11Device Device { get; }
    private readonly ID3D11DeviceContext context;
    private readonly ID3D11VideoDevice video;
    private readonly ID3D11VideoContext processing;
    private readonly IDXGISwapChain1 swap;
    private ID3D11VideoProcessorEnumerator? enumerator;
    private ID3D11VideoProcessor? processor;
    private ID3D11Texture2D? backBuffer, upload;
    private ID3D11VideoProcessorOutputView? output;
    private ID3D11RenderTargetView? target;
    private int width, height, frameWidth, frameHeight, visibleWidth, visibleHeight;
    private VideoFrameLayout? lastLayout;
    private uint lastTextureWidth,lastTextureHeight;
    private bool lastDxgiDecoded;
    private NativeFrameGeneration? frameGeneration;
    private Task<NativeFrameGeneration>? pendingFrameGeneration;
    private NativeLs1Scaling? ls1;
    private ID3D11Texture2D? sourceColor;
    private ID3D11VideoProcessorEnumerator? sourceEnumerator;
    private ID3D11VideoProcessor? sourceProcessor;
    private ID3D11VideoProcessorOutputView? sourceOutput;
    private FrameGenerationRequest? appliedFrameGeneration;
    private bool frameGenerationReported;
    private readonly FrameGenerationPacer framePacer=new();
    private readonly FrameInterpolationScheduler interpolationScheduler=new();
    private bool scalingReported;
    private int refreshCheck;
    public double RefreshRate { get; private set; } = 60;
    public bool DxgiDecoded { get; private set; }
    public long Presented { get; private set; }
    public long Generated { get; private set; }
    public long SkippedInterpolations { get; private set; }
    public int LastInterpolationSlots { get; private set; }
    public long LastSourceTimestamp { get; private set; }
    public Action<long>? GeneratedChanged;
    public Action<long>? SkippedChanged;
    public string LayoutDescription { get; private set; }="";
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint window, out RawRect rect);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    private struct MonitorInfo
    {
        public uint Size;
        public RawRect Monitor, Work;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string Device;
    }
    [DllImport("user32.dll")] private static extern nint MonitorFromWindow(nint window, uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, EntryPoint="GetMonitorInfoW")] private static extern bool GetMonitorInfo(nint monitor, ref MonitorInfo info);
    [DllImport("gdi32.dll", CharSet=CharSet.Unicode, EntryPoint="CreateDCW")] private static extern nint CreateDisplayDC(string driver, string device, nint output, nint init);
    [DllImport("gdi32.dll")] private static extern int GetDeviceCaps(nint dc, int index);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(nint dc);

    private void UpdateRefreshRate()
    {
        // 使用视频窗口所在显示器；查询失败时按 60 Hz 保守处理。
        var info=new MonitorInfo { Size=(uint)Marshal.SizeOf<MonitorInfo>(), Device=string.Empty };
        nint monitor=MonitorFromWindow(window,2);
        if(monitor==0||!GetMonitorInfo(monitor,ref info)) { RefreshRate=60; return; }
        nint dc=CreateDisplayDC("DISPLAY",info.Device,0,0);
        if(dc==0) { RefreshRate=60; return; }
        try { int rate=GetDeviceCaps(dc,116);RefreshRate=rate is >=24 and <=360?rate:60; }
        finally { DeleteDC(dc); }
    }

    public D3D11VideoPresenter(nint window)
    {
        this.window=window;
        D3D11CreateDevice(null,DriverType.Hardware,DeviceCreationFlags.BgraSupport | DeviceCreationFlags.VideoSupport,
            new[]{FeatureLevel.Level_11_1,FeatureLevel.Level_11_0},out ID3D11Device device,out _,out ID3D11DeviceContext immediate).CheckError();
        Device=device; context=immediate;
        using(var multithread=context.QueryInterface<ID3D11Multithread>()) multithread.SetMultithreadProtected(true);
        video=Device.QueryInterface<ID3D11VideoDevice>(); processing=context.QueryInterface<ID3D11VideoContext>();
        using var factory=Vortice.DXGI.DXGI.CreateDXGIFactory1<IDXGIFactory2>();
        GetClientRect(window,out var rect);width=Math.Max(1,rect.Right);height=Math.Max(1,rect.Bottom);
        swap=factory.CreateSwapChainForHwnd(Device,window,new SwapChainDescription1 {
            Width=(uint)width,Height=(uint)height,Format=Format.B8G8R8A8_UNorm,BufferCount=2,
            BufferUsage=Usage.RenderTargetOutput,SampleDescription=new SampleDescription(1,0),
            SwapEffect=SwapEffect.FlipDiscard,Scaling=Scaling.Stretch,AlphaMode=AlphaMode.Ignore
        });
        using var dxgi=Device.QueryInterface<IDXGIDevice1>();dxgi.MaximumFrameLatency=1;
        UpdateRefreshRate();
    }

    private void Prepare(int inputWidth,int inputHeight,int nextVisibleWidth,int nextVisibleHeight)
    {
        GetClientRect(window,out var rect);int nextWidth=Math.Max(1,rect.Right),nextHeight=Math.Max(1,rect.Bottom);
        if(processor!=null && nextWidth==width && nextHeight==height && frameWidth==inputWidth && frameHeight==inputHeight && visibleWidth==nextVisibleWidth && visibleHeight==nextVisibleHeight)return;
        // 源尺寸或输出窗口变化时，历史纹理不能继续用于插帧。
        ReleaseEnhancement();appliedFrameGeneration=null;frameGenerationReported=false;scalingReported=false;
        output?.Dispose();target?.Dispose();backBuffer?.Dispose();processor?.Dispose();enumerator?.Dispose();
        if(nextWidth!=width||nextHeight!=height){width=nextWidth;height=nextHeight;swap.ResizeBuffers(2,(uint)width,(uint)height,Format.Unknown,SwapChainFlags.None).CheckError();}
        frameWidth=inputWidth;frameHeight=inputHeight;visibleWidth=nextVisibleWidth;visibleHeight=nextVisibleHeight;
        enumerator=video.CreateVideoProcessorEnumerator(new VideoProcessorContentDescription {
            InputFrameFormat=VideoFrameFormat.Progressive,InputWidth=(uint)inputWidth,InputHeight=(uint)inputHeight,
            OutputWidth=(uint)width,OutputHeight=(uint)height,InputFrameRate=new Rational(60,1),OutputFrameRate=new Rational(60,1),Usage=VideoUsage.PlaybackNormal
        });
        processor=video.CreateVideoProcessor(enumerator,0);backBuffer=swap.GetBuffer<ID3D11Texture2D>(0);
        target=Device.CreateRenderTargetView(backBuffer);
        output=video.CreateVideoProcessorOutputView(backBuffer,enumerator,new VideoProcessorOutputViewDescription { ViewDimension=VideoProcessorOutputViewDimension.Texture2D });
        processing.VideoProcessorSetStreamFrameFormat(processor,0,VideoFrameFormat.Progressive);
    }

    public void Present(IMFSample sample,VideoFrameLayout layout,FrameGenerationRequest? request,long timestamp,Func<bool> keepProcessing,Func<bool> backlogFull)
    {
        int inputWidth=layout.Width,inputHeight=layout.Height,codedWidth=layout.CodedWidth,codedHeight=layout.CodedHeight;
        using var buffer=sample.GetBufferByIndex(0);
        using var gpu=buffer.QueryInterfaceOrNull<IMFDXGIBuffer>();
        ID3D11Texture2D texture; uint slice=0;bool owned=false;
        if(gpu!=null) { texture=new ID3D11Texture2D(gpu.GetResource(typeof(ID3D11Texture2D).GUID));slice=gpu.SubresourceIndex;owned=true;DxgiDecoded=true; }
        else {
            // 系统软件解码的 NV12 仍用原生显示；不会回退到 FFmpeg 或 JPEG。
            if(upload==null||upload.Description.Width!=codedWidth||upload.Description.Height!=codedHeight){upload?.Dispose();upload=Device.CreateTexture2D(new Texture2DDescription {
                Width=(uint)codedWidth,Height=(uint)codedHeight,MipLevels=1,ArraySize=1,Format=Format.NV12,SampleDescription=new SampleDescription(1,0),Usage=ResourceUsage.Default,BindFlags=BindFlags.None
            });}
            Upload(sample,buffer,layout);texture=upload;DxgiDecoded=false;
        }
        try {
            if(++refreshCheck>=120){refreshCheck=0;UpdateRefreshRate();}
            var description=texture.Description;layout.ValidateSurface((int)description.Width,(int)description.Height);
            // 视频处理器描述实际存储表面，源矩形单独描述有效画面，避免对齐行被缩放进底部。
            Prepare((int)description.Width,(int)description.Height,inputWidth,inputHeight);
            ApplyFrameGeneration(request);
            if(lastLayout!=layout||lastTextureWidth!=description.Width||lastTextureHeight!=description.Height||lastDxgiDecoded!=DxgiDecoded) {
            string descriptionText=$"{(DxgiDecoded?"DXGI":"NV12")} texture={description.Width}x{description.Height}; coded={codedWidth}x{codedHeight}; visible={layout.Left},{layout.Top},{inputWidth}x{inputHeight}; stride={layout.Stride}; slice={slice}";
            LayoutDescription=descriptionText;lastLayout=layout;lastTextureWidth=description.Width;lastTextureHeight=description.Height;lastDxgiDecoded=DxgiDecoded;
            }
            VideoViewport viewport=VideoViewport.Fit(width,height,inputWidth,inputHeight);
            int drawWidth=viewport.Width,drawHeight=viewport.Height,x=viewport.Left,y=viewport.Top;
            context.ClearRenderTargetView(target!,new Color4(0,0,0,1));
            bool scaled = false;
            if (ls1 != null)
            {
                try
                {
                    using var sourceInput = video.CreateVideoProcessorInputView(texture, sourceEnumerator!, new VideoProcessorInputViewDescription {
                        ViewDimension=VideoProcessorInputViewDimension.Texture2D,Texture2D=new Texture2DVideoProcessorInputView { ArraySlice=slice }
                    });
                    processing.VideoProcessorSetStreamSourceRect(sourceProcessor!,0,true,new RawRect(layout.Left,layout.Top,layout.Left+inputWidth,layout.Top+inputHeight));
                    processing.VideoProcessorSetStreamDestRect(sourceProcessor!,0,true,new RawRect(0,0,inputWidth,inputHeight));
                    processing.VideoProcessorSetOutputTargetRect(sourceProcessor!,true,new RawRect(0,0,inputWidth,inputHeight));
                    processing.VideoProcessorBlt(sourceProcessor!,sourceOutput!,0,new[]{new VideoProcessorStream { Enable=true,InputSurface=sourceInput }}).CheckError();
                    using var resultTexture = ls1.Process();
                    context.CopySubresourceRegion(backBuffer!,0,checked((uint)x),checked((uint)y),0,resultTexture,0,null);
                    scaled = true;
                    if (!scalingReported && request?.FrameGeneration != true) { scalingReported = true; NotifyFrameGeneration("上采样运行中"); }
                }
                catch (Exception error)
                {
                    ReleaseEnhancement();
                    NotifyFrameGeneration("画质增强已停止：" + error.GetBaseException().Message);
                }
            }
            if (!scaled)
            {
                using var input=video.CreateVideoProcessorInputView(texture,enumerator!,new VideoProcessorInputViewDescription {
                    ViewDimension=VideoProcessorInputViewDimension.Texture2D,Texture2D=new Texture2DVideoProcessorInputView { ArraySlice=slice }
                });
                processing.VideoProcessorSetStreamSourceRect(processor!,0,true,new RawRect(layout.Left,layout.Top,layout.Left+inputWidth,layout.Top+inputHeight));
                processing.VideoProcessorSetStreamDestRect(processor!,0,true,new RawRect(x,y,x+drawWidth,y+drawHeight));
                processing.VideoProcessorSetOutputTargetRect(processor!,true,new RawRect(0,0,width,height));
                processing.VideoProcessorBlt(processor!,output!,0,new[]{new VideoProcessorStream { Enable=true,InputSurface=input }}).CheckError();
            }
            var result=PresentFrame(timestamp,keepProcessing,backlogFull);
            if(result.Code!=unchecked((int)0x887a000a))result.CheckError();
            if(result.Success)Presented++;
        } finally { if(owned)texture.Dispose(); }
    }

    private void ApplyFrameGeneration(FrameGenerationRequest? request)
    {
        if (ReferenceEquals(request, appliedFrameGeneration)) return;
        if (request != null && appliedFrameGeneration != null && request.Directory == appliedFrameGeneration.Directory &&
            request.FrameGeneration == appliedFrameGeneration.FrameGeneration && request.Ls1 == appliedFrameGeneration.Ls1)
        {
            // 单独调整目标不销毁纹理和历史；下一次呈现直接采用新目标。
            appliedFrameGeneration=request;
            if(request.FrameGeneration&&frameGenerationReported)NotifyFrameGeneration(GenerationRunningStatus());
            else if(!request.FrameGeneration&&scalingReported)NotifyFrameGeneration("上采样运行中");
            else NotifyFrameGeneration("正在准备画质增强，原视频继续播放");
            return;
        }
        ReleaseEnhancement();
        appliedFrameGeneration = request;
        frameGenerationReported = false;
        scalingReported = false;
        if (string.IsNullOrWhiteSpace(request?.Directory)) return;
        try
        {
            if (request.Ls1)
            {
                var viewport = VideoViewport.Fit(width, height, visibleWidth, visibleHeight);
                sourceEnumerator = video.CreateVideoProcessorEnumerator(new VideoProcessorContentDescription {
                    InputFrameFormat=VideoFrameFormat.Progressive,InputWidth=(uint)frameWidth,InputHeight=(uint)frameHeight,
                    OutputWidth=(uint)visibleWidth,OutputHeight=(uint)visibleHeight,
                    InputFrameRate=new Rational(60,1),OutputFrameRate=new Rational(60,1),Usage=VideoUsage.PlaybackNormal
                });
                sourceProcessor = video.CreateVideoProcessor(sourceEnumerator, 0);
                processing.VideoProcessorSetStreamFrameFormat(sourceProcessor, 0, VideoFrameFormat.Progressive);
                sourceColor = Device.CreateTexture2D(new Texture2DDescription {
                    Width=(uint)visibleWidth,Height=(uint)visibleHeight,MipLevels=1,ArraySize=1,Format=Format.B8G8R8A8_UNorm,
                    SampleDescription=new SampleDescription(1,0),Usage=ResourceUsage.Default,BindFlags=BindFlags.RenderTarget|BindFlags.ShaderResource
                });
                sourceOutput = video.CreateVideoProcessorOutputView(sourceColor, sourceEnumerator,
                    new VideoProcessorOutputViewDescription { ViewDimension=VideoProcessorOutputViewDimension.Texture2D });
                ls1 = new NativeLs1Scaling(Device, context, request.Directory, sourceColor, viewport.Width, viewport.Height);
            }
            NotifyFrameGeneration("画质增强已就绪，正在等待画面");
        }
        catch (Exception error)
        {
            ReleaseEnhancement();
            NotifyFrameGeneration("画质增强不可用：" + error.GetBaseException().Message);
        }
    }

    private void NotifyFrameGeneration(string message)
    {
        try { appliedFrameGeneration?.Status?.Invoke(message); }
        catch (Exception) { /* 界面关闭时，状态通知不能中断播放。 */ }
    }

    private SharpGen.Runtime.Result PresentFrame(long timestamp,Func<bool> keepProcessing,Func<bool> backlogFull)
    {
        if (appliedFrameGeneration?.FrameGeneration != true || backBuffer == null) return swap.Present(0, PresentFlags.DoNotWait);
        try
        {
            if (frameGeneration == null)
            {
                if (pendingFrameGeneration == null)
                {
                    pendingFrameGeneration=CreateFrameGenerationAsync(appliedFrameGeneration.Directory!);
                    NotifyFrameGeneration("正在准备帧生成，原视频继续播放");
                }
                if (!pendingFrameGeneration.IsCompleted) return swap.Present(0, PresentFlags.DoNotWait);
                frameGeneration=pendingFrameGeneration.GetAwaiter().GetResult();pendingFrameGeneration=null;
            }
            int requestedTarget=appliedFrameGeneration.TargetFps;
            double target=requestedTarget<=0?RefreshRate:Math.Min(requestedTarget,RefreshRate);
            int slots=interpolationScheduler.Next(timestamp,target,appliedFrameGeneration.FixedX2);
            LastInterpolationSlots=slots;LastSourceTimestamp=timestamp;
            if (!frameGeneration.TryAdvance(backBuffer, out var current))
                return swap.Present(0, PresentFlags.DoNotWait);
            using (current)
            {
                if (current == null) throw new InvalidOperationException("帧生成源纹理不可用");
                try
                {
                    // 同一对源帧在每个目标时间位置分别执行光流重建，不重复提交同一张生成画面。
                    for(int index=1;index<slots&&keepProcessing();index++)
                    {
                        if(!appliedFrameGeneration.FixedX2&&slots>2&&backlogFull())
                        {
                            // 后续源画面已排满时，旧时间段已过期；保留模式并记录未提交的位置。
                            SkippedInterpolations+=(long)slots-index;SkippedChanged?.Invoke(SkippedInterpolations);break;
                        }
                        float fraction=(float)(index/(double)slots);
                        if(fraction>=1)fraction=MathF.BitDecrement(1);
                        using var generated=frameGeneration.Interpolate(fraction);
                        context.CopyResource(backBuffer,generated);
                        PresentGeneratedFrame().CheckError();Generated++;GeneratedChanged?.Invoke(Generated);
                    }
                }
                finally { context.CopyResource(backBuffer, current); }
                var result = keepProcessing()?PresentGeneratedFrame():swap.Present(0,PresentFlags.DoNotWait);
                if (!frameGenerationReported && result.Success)
                {
                    frameGenerationReported = true;
                    NotifyFrameGeneration(GenerationRunningStatus());
                }
                return result;
            }
        }
        catch (Exception error)
        {
            ReleaseEnhancement();
            NotifyFrameGeneration("画质增强已停止：" + error.GetBaseException().Message);
            return swap.Present(0, PresentFlags.DoNotWait);
        }
    }

    private SharpGen.Runtime.Result PresentGeneratedFrame()
    {
        var timing=framePacer.Next(RefreshRate,appliedFrameGeneration?.TargetFps??60);
        if(timing.ExtraDelayMilliseconds>0)Thread.Sleep(TimeSpan.FromMilliseconds(timing.ExtraDelayMilliseconds));
        return swap.Present((uint)timing.SyncInterval,PresentFlags.None);
    }

    private string GenerationRunningStatus()
    {
        string status=ls1==null?"帧生成运行中":"上采样及帧生成运行中";
        int target=appliedFrameGeneration?.TargetFps??0;
        return target>RefreshRate?status+$"（屏幕 {RefreshRate:F0} Hz，目标受屏幕刷新率限制）":status;
    }

    private Task<NativeFrameGeneration> CreateFrameGenerationAsync(string directory)
    {
        // D3D11 设备创建接口可并行使用；独立 COM 引用保证关闭和尺寸变化时后台任务仍安全。
        nint devicePointer=Device.NativePointer, contextPointer=context.NativePointer;
        Marshal.AddRef(devicePointer);Marshal.AddRef(contextPointer);
        int targetWidth=width,targetHeight=height;
        try
        {
            return Task.Run(() =>
            {
                using var retainedDevice=new ID3D11Device(devicePointer);
                using var retainedContext=new ID3D11DeviceContext(contextPointer);
                return new NativeFrameGeneration(retainedDevice,retainedContext,directory,targetWidth,targetHeight,Format.B8G8R8A8_UNorm);
            });
        }
        catch { Marshal.Release(contextPointer);Marshal.Release(devicePointer);throw; }
    }

    private void ReleaseEnhancement()
    {
        interpolationScheduler.Reset();
        var pending=pendingFrameGeneration;pendingFrameGeneration=null;
        if(pending!=null) _=pending.ContinueWith(task=>
        {
            if(task.IsCompletedSuccessfully)task.Result.Dispose();
            else _=task.Exception; // 已取消的实例不得影响当前播放或留下未观察异常。
        },CancellationToken.None,TaskContinuationOptions.ExecuteSynchronously,TaskScheduler.Default);
        frameGeneration?.Dispose(); frameGeneration = null;
        ls1?.Dispose(); ls1 = null;
        sourceOutput?.Dispose(); sourceOutput = null;
        sourceColor?.Dispose(); sourceColor = null;
        sourceProcessor?.Dispose(); sourceProcessor = null;
        sourceEnumerator?.Dispose(); sourceEnumerator = null;
    }

    private void Upload(IMFSample sample,IMFMediaBuffer buffer,VideoFrameLayout layout)
    {
        using var surface=buffer.QueryInterfaceOrNull<IMF2DBuffer2>();
        if(surface!=null) {
            surface.Lock2DSize(Buffer2DLockFlags.Read,out nint scanline,out int pitch,out nint start,out int length);
            try {
                long offset=scanline.ToInt64()-start.ToInt64();
                if(offset<0||offset>length||layout.RequiredBytes(pitch)>length-offset)throw new System.IO.InvalidDataException("NV12 二维缓冲边界无效");
                context.UpdateSubresource(upload!,0,null,scanline,(uint)pitch,0);
            }finally{surface.Unlock2D();}
            return;
        }
        using var contiguous=sample.ConvertToContiguousBuffer();contiguous.Lock(out nint pointer,out _,out int size);
        try {
            if(layout.RequiredBytes(layout.Stride)>size)throw new System.IO.InvalidDataException("NV12 输出缓冲尺寸无效");
            context.UpdateSubresource(upload!,0,null,pointer,(uint)layout.Stride,0);
        }finally{contiguous.Unlock();}
    }

    public void Dispose()
    {
        ReleaseEnhancement();
        output?.Dispose();target?.Dispose();backBuffer?.Dispose();upload?.Dispose();processor?.Dispose();enumerator?.Dispose();
        swap.Dispose();processing.Dispose();video.Dispose();context.Dispose();Device.Dispose();
    }
}
