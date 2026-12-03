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
    private int width, height, frameWidth, frameHeight;
    private VideoFrameLayout? lastLayout;
    private uint lastTextureWidth,lastTextureHeight;
    private bool lastDxgiDecoded;
    public bool DxgiDecoded { get; private set; }
    public long Presented { get; private set; }
    public string LayoutDescription { get; private set; }="";
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint window, out RawRect rect);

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
    }

    private void Prepare(int inputWidth,int inputHeight)
    {
        GetClientRect(window,out var rect);int nextWidth=Math.Max(1,rect.Right),nextHeight=Math.Max(1,rect.Bottom);
        if(processor!=null && nextWidth==width && nextHeight==height && frameWidth==inputWidth && frameHeight==inputHeight)return;
        output?.Dispose();target?.Dispose();backBuffer?.Dispose();processor?.Dispose();enumerator?.Dispose();
        if(nextWidth!=width||nextHeight!=height){width=nextWidth;height=nextHeight;swap.ResizeBuffers(2,(uint)width,(uint)height,Format.Unknown,SwapChainFlags.None).CheckError();}
        frameWidth=inputWidth;frameHeight=inputHeight;
        enumerator=video.CreateVideoProcessorEnumerator(new VideoProcessorContentDescription {
            InputFrameFormat=VideoFrameFormat.Progressive,InputWidth=(uint)inputWidth,InputHeight=(uint)inputHeight,
            OutputWidth=(uint)width,OutputHeight=(uint)height,InputFrameRate=new Rational(60,1),OutputFrameRate=new Rational(60,1),Usage=VideoUsage.PlaybackNormal
        });
        processor=video.CreateVideoProcessor(enumerator,0);backBuffer=swap.GetBuffer<ID3D11Texture2D>(0);
        target=Device.CreateRenderTargetView(backBuffer);
        output=video.CreateVideoProcessorOutputView(backBuffer,enumerator,new VideoProcessorOutputViewDescription { ViewDimension=VideoProcessorOutputViewDimension.Texture2D });
        processing.VideoProcessorSetStreamFrameFormat(processor,0,VideoFrameFormat.Progressive);
    }

    public void Present(IMFSample sample,VideoFrameLayout layout)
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
            var description=texture.Description;layout.ValidateSurface((int)description.Width,(int)description.Height);
            // 视频处理器描述实际存储表面，源矩形单独描述有效画面，避免对齐行被缩放进底部。
            Prepare((int)description.Width,(int)description.Height);
            if(lastLayout!=layout||lastTextureWidth!=description.Width||lastTextureHeight!=description.Height||lastDxgiDecoded!=DxgiDecoded) {
            string descriptionText=$"{(DxgiDecoded?"DXGI":"NV12")} texture={description.Width}x{description.Height}; coded={codedWidth}x{codedHeight}; visible={layout.Left},{layout.Top},{inputWidth}x{inputHeight}; stride={layout.Stride}; slice={slice}";
            LayoutDescription=descriptionText;lastLayout=layout;lastTextureWidth=description.Width;lastTextureHeight=description.Height;lastDxgiDecoded=DxgiDecoded;
            }
            using var input=video.CreateVideoProcessorInputView(texture,enumerator!,new VideoProcessorInputViewDescription {
                ViewDimension=VideoProcessorInputViewDimension.Texture2D,Texture2D=new Texture2DVideoProcessorInputView { ArraySlice=slice }
            });
            VideoViewport viewport=VideoViewport.Fit(width,height,inputWidth,inputHeight);
            int drawWidth=viewport.Width,drawHeight=viewport.Height,x=viewport.Left,y=viewport.Top;
            context.ClearRenderTargetView(target!,new Color4(0,0,0,1));
            processing.VideoProcessorSetStreamSourceRect(processor!,0,true,new RawRect(layout.Left,layout.Top,layout.Left+inputWidth,layout.Top+inputHeight));
            processing.VideoProcessorSetStreamDestRect(processor!,0,true,new RawRect(x,y,x+drawWidth,y+drawHeight));
            processing.VideoProcessorSetOutputTargetRect(processor!,true,new RawRect(0,0,width,height));
            processing.VideoProcessorBlt(processor!,output!,0,new[]{new VideoProcessorStream { Enable=true,InputSurface=input }}).CheckError();
            var result=swap.Present(0,PresentFlags.DoNotWait);
            if(result.Code!=unchecked((int)0x887a000a))result.CheckError();
            if(result.Success)Presented++;
        } finally { if(owned)texture.Dispose(); }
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
        output?.Dispose();target?.Dispose();backBuffer?.Dispose();upload?.Dispose();processor?.Dispose();enumerator?.Dispose();
        swap.Dispose();processing.Dispose();video.Dispose();context.Dispose();Device.Dispose();
    }
}
