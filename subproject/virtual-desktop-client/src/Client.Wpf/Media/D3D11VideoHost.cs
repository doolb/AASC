using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using Vortice;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using Vortice.Mathematics;
using Vortice.MediaFoundation;
using static Vortice.Direct3D11.D3D11;

namespace VirtualDesktopClient.Media;

/// <summary>WPF 内的原生 HWND；图形对象由专用播放线程持有，界面线程只转发窗口输入与 IME 文本。</summary>
internal sealed class D3D11VideoHost : HwndHost
{
    private const string VideoClassName = "AascNativeVideoHost";
    private const int VideoWindowStyle = 0x50010000; // WS_CHILD | WS_VISIBLE | WS_TABSTOP
    private const uint CsDblClks = 0x0008;
    private const int WmGetDlgCode = 0x0087;
    // 只接管窗口内的缩放手势。其余手势继续由系统管理与关闭句柄。
    internal Func<uint,uint,bool>? ZoomGesture;
    internal bool PointerHidden;
    private int remoteCursorId;
    [DllImport("user32.dll")]private static extern nint SetCursor(nint handle);
    [DllImport("user32.dll")]private static extern bool GetCursorPos(out NativePoint point);
    [DllImport("user32.dll")]private static extern nint WindowFromPoint(NativePoint point);
    internal void HideLocalPointer(bool hidden)
    {
        if(PointerHidden==hidden)return;
        PointerHidden=hidden;
        SetCursor(hidden?0:LoadCursor(0,remoteCursorId!=0?remoteCursorId:32512));
    }
    internal void SetRemoteCursor(int cursorId)
    {
        // 只接受 14 种 Windows 标准系统光标编号（IDC_*），其余回退默认箭头 32512。
        int normalized = cursorId is (>= 32512 and <= 32516) or (>= 32642 and <= 32646) or (>= 32648 and <= 32651) ? cursorId : 0;
        if (remoteCursorId == normalized) return;
        remoteCursorId = normalized;
        if (!PointerHidden && VideoHandle != 0 && GetCursorPos(out NativePoint pt) && WindowFromPoint(pt) == VideoHandle)
            SetCursor(LoadCursor(0, normalized != 0 ? normalized : 32512));
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct GestureInfo
    {
        public uint Size,Flags,Id;
        public nint Target;
        public short X,Y;
        public uint Instance,Sequence;
        public ulong Arguments;
        public uint Extra;
    }
    [DllImport("user32.dll")]private static extern bool GetGestureInfo(nint handle,ref GestureInfo info);
    [DllImport("user32.dll")]private static extern bool CloseGestureInfoHandle(nint handle);
    private const int WmMouseLeave = 0x02A3;
    private const uint TmeLeave = 0x00000002;
    private const int DlgcWantAll = 0x0085; // DLGC_WANTALLKEYS | DLGC_WANTCHARS | DLGC_WANTARROWS
    private const int WmChar = 0x0102;
    private const int WmUniChar = 0x0109;
    private const int UnicodeNoChar = 0xFFFF;
    private const int WmImeStartComposition = 0x010D;
    private const int WmImeEndComposition = 0x010E;
    private const int WmImeComposition = 0x010F;
    private const int WmImeChar = 0x0286;
    private const int GcsResultStr = 0x0800;
    private const uint CfsPoint = 0x0002;
    private const long ImeDedupWindowMs = 150;
    internal Action? Repaint { get; set; }
    public nint VideoHandle { get; private set; }
    public Action<int, nint, nint>? InputMessage;
    public Action<int, nint, nint>? WintabMessage;
    internal Func<nint, int>? SmallWindowHitTest { get; set; }
    public new Action<string>? TextInput;
    private delegate nint NativeWndProc(nint hwnd, uint message, nint wParam, nint lParam);
    private static readonly NativeWndProc DefaultClassProc = DefWindowProc;
    private static readonly object ClassGate = new();
    private static bool videoClassRegistered;
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WndClassEx
    {
        public uint cbSize, style;
        public nint lpfnWndProc;
        public int cbClsExtra, cbWndExtra;
        public nint hInstance, hIcon, hCursor, hbrBackground;
        public string? lpszMenuName, lpszClassName;
        public nint hIconSm;
    }
    [StructLayout(LayoutKind.Sequential)] private struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct CompositionForm { public uint dwStyle; public NativePoint ptCurrentPos; public NativeRect rcArea; }
    [StructLayout(LayoutKind.Sequential)] private struct TrackMouseEventData { public uint cbSize, dwFlags; public nint hwndTrack; public uint dwHoverTime; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern nint GetModuleHandle(string? moduleName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern ushort RegisterClassEx(ref WndClassEx windowClass);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern nint DefWindowProc(nint hwnd, uint message, nint wParam, nint lParam);
    [DllImport("user32.dll")] private static extern nint LoadCursor(nint instance, nint cursorName);
    [DllImport("user32.dll")] private static extern bool TrackMouseEvent(ref TrackMouseEventData data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern nint CreateWindowEx(int ex, string kind, string name, int style, int x, int y, int width, int height, nint parent, nint menu, nint instance, nint parameter);
    [DllImport("user32.dll")] private static extern bool DestroyWindow(nint window);
    [DllImport("user32.dll")] private static extern nint SetFocus(nint window);
    [DllImport("user32.dll")] private static extern nint GetFocus();
    [DllImport("user32.dll")] private static extern nint SetCapture(nint window);
    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref MSG msg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern nint DispatchMessage(ref MSG msg);
    [DllImport("imm32.dll")] private static extern nint ImmGetContext(nint window);
    [DllImport("imm32.dll")] private static extern bool ImmReleaseContext(nint window, nint context);
    [DllImport("imm32.dll")] private static extern bool ImmSetCompositionWindow(nint context, ref CompositionForm form);
    [DllImport("imm32.dll", CharSet = CharSet.Unicode)] private static extern int ImmGetCompositionString(nint context, int index, byte[]? buffer, int length);
    private int mouseButtons, lastCursorX = 24, lastCursorY = 24;
    private bool endingCapture, imeComposing, trackingMouseLeave;
    private char pendingHighSurrogate;
    private string recentImeResult = "";
    private long recentImeTick, lastImeEndTick, lastPacketTick;

    public D3D11VideoHost()
    {
        Focusable = true;
        InputMethod.SetIsInputMethodEnabled(this, true);
    }

    private static nint EnsureVideoWindowClass()
    {
        nint instance = GetModuleHandle(null);
        lock (ClassGate)
        {
            if (videoClassRegistered) return instance;
            var wc = new WndClassEx
            {
                cbSize = (uint)Marshal.SizeOf<WndClassEx>(),
                style = CsDblClks,
                lpfnWndProc = Marshal.GetFunctionPointerForDelegate(DefaultClassProc),
                hInstance = instance,
                hCursor = LoadCursor(0, 32512),
                lpszClassName = VideoClassName
            };
            // 若进程中已注册同名类（ERROR_CLASS_ALREADY_EXISTS=1410），直接复用。
            if (RegisterClassEx(ref wc) == 0 && Marshal.GetLastWin32Error() != 1410)
                throw new System.ComponentModel.Win32Exception();
            videoClassRegistered = true;
            return instance;
        }
    }

    protected override HandleRef BuildWindowCore(HandleRef parent)
    {
        nint instance = EnsureVideoWindowClass();
        VideoHandle = CreateWindowEx(0, VideoClassName, "NativeVideo", VideoWindowStyle, 0, 0, 100, 100, parent.Handle, 0, instance, 0);
        if (VideoHandle == 0) throw new System.ComponentModel.Win32Exception();
        return new HandleRef(this, VideoHandle);
    }
    protected override void DestroyWindowCore(HandleRef window) { DestroyWindow(window.Handle); VideoHandle = 0; }

    protected override bool TabIntoCore(TraversalRequest request)
    {
        if (VideoHandle != 0) SetFocus(VideoHandle);
        return true;
    }

    protected override bool TranslateAcceleratorCore(ref MSG msg, ModifierKeys modifiers)
    {
        // 中文输入法激活时 VK_PROCESSKEY(0xE5)/VK_PACKET(0xE7) 必须经 TranslateMessage 进入系统 IME/TSF 上屏链路。
        if (msg.message is 0x100 or 0x101 or 0x104 or 0x105 && (int)msg.wParam is 0xE5 or 0xE7)
        {
            if ((int)msg.wParam == 0xE7) lastPacketTick = Environment.TickCount64;
            TranslateMessage(ref msg);
            DispatchMessage(ref msg);
            return true;
        }
        // 方向键、Tab 及导航键直接派发给视频子窗口，避免被 WPF KeyboardNavigation 截走焦点。
        if (msg.message is 0x100 or 0x101 && (modifiers & ModifierKeys.Alt) == 0 &&
            (int)msg.wParam is 0x09 or (>= 0x21 and <= 0x28) or 0x2D or 0x2E)
        {
            DispatchMessage(ref msg);
            return true;
        }
        return base.TranslateAcceleratorCore(ref msg, modifiers);
    }

    protected override bool TranslateCharCore(ref MSG msg, ModifierKeys modifiers)
    {
        if (msg.message is WmChar or WmImeChar or WmUniChar)
        {
            HandleCharacterMessage(msg.message, msg.wParam);
            return true;
        }
        return base.TranslateCharCore(ref msg, modifiers);
    }

    internal void CancelMouseCapture()
    {
        // 单窗口标题栏拖动切换为本机窗口移动时，立即静默解除子窗口鼠标捕获，不触发额外失焦。
        mouseButtons = 0;
        endingCapture = true;
        try { ReleaseCapture(); }
        finally { endingCapture = false; }
    }

    private void BeginMouseCapture(nint hwnd)
    {
        // 原生视频已持有焦点时，重复调用 WPF Focus 会先把焦点交给父窗口，
        // 触发 WM_KILLFOCUS 清掉正在按住的 Ctrl / Shift，再点击就会变成普通单击。
        // 保留真实失焦的释放路径，只避免主键、侧键和双击重复取焦。
        if (GetFocus() != hwnd)
        {
            Focus();
            SetFocus(hwnd);
        }
        SetCapture(hwnd);
    }

    protected override nint WndProc(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        // 纯 Wintab 1.4 窗口消息区间（WT_DEFBASE 0x7FF0..0x7FFF），直通给 WintabCapture 避免落入鼠标/IME 路径。
        if (message is >= 0x7FF0 and <= 0x7FFF && WintabMessage is { } onWintab)
        {
            onWintab(message, wParam, lParam);
            handled = true;
            return 0;
        }
        if (message is 0x0f or 0x05) Repaint?.Invoke(); // WM_PAINT / WM_SIZE 只通知，重绘由工作线程负责。
        // 只有小窗边缘才让顶层窗口处理移动或缩放。画面内开始的远程拖动即使经过边缘也不能丢失抬键。
        if (message == 0x84 && SmallWindowHitTest is { } hit)
        {
            handled = true;
            return mouseButtons == 0 && hit(lParam) > SmallWindowGeometry.Client ? -1 : SmallWindowGeometry.Client;
        }
        // 仅隐藏或替换当前视频窗口客户区的指针，不改系统级显示计数。
        if(message==0x20&&((long)lParam&0xffff)==1){
            if(PointerHidden){SetCursor(0);handled=true;return 1;}
            if(remoteCursorId!=0){SetCursor(LoadCursor(0,remoteCursorId));handled=true;return 1;}
        }
        if(message==0x119&&ZoomGesture!=null){
            var gesture=new GestureInfo{Size=(uint)Marshal.SizeOf<GestureInfo>()};
            if(GetGestureInfo(lParam,ref gesture)&&gesture.Id==3&&ZoomGesture(gesture.Flags,(uint)gesture.Arguments)){
                CloseGestureInfoHandle(lParam);handled=true;return 0;
            }
        }
        if (message == WmGetDlgCode)
        {
            handled = true;
            return DlgcWantAll;
        }
        // 中文输入法激活时 VK_PROCESSKEY(0xE5)/VK_PACKET(0xE7) 不能当作扫描码拦截，须交由系统 IME 合成上屏。
        if (message is 0x100 or 0x101 or 0x104 or 0x105 && (int)wParam is 0xE5 or 0xE7)
        {
            if ((int)wParam == 0xE7) lastPacketTick = Environment.TickCount64;
            return base.WndProc(hwnd, message, wParam, lParam, ref handled);
        }
        if (message == WmImeStartComposition)
        {
            imeComposing = true;
            PositionImeWindow(hwnd);
            return base.WndProc(hwnd, message, wParam, lParam, ref handled);
        }
        if (message == WmImeEndComposition)
        {
            imeComposing = false;
            lastImeEndTick = Environment.TickCount64;
            return base.WndProc(hwnd, message, wParam, lParam, ref handled);
        }
        if (message == WmImeComposition)
        {
            PositionImeWindow(hwnd);
            if (((long)lParam & GcsResultStr) != 0)
            {
                string committed = ReadImeResult(hwnd);
                if (!string.IsNullOrEmpty(committed))
                {
                    RecordRecentImeResult(committed);
                    TextInput?.Invoke(committed);
                }
            }
            return base.WndProc(hwnd, message, wParam, lParam, ref handled);
        }
        if (message is WmChar or WmImeChar or WmUniChar)
        {
            if (message == WmUniChar && (int)wParam == UnicodeNoChar) { handled = true; return 1; }
            HandleCharacterMessage(message, wParam);
            handled = true;
            return 0;
        }
        if (message == 0x200)
        {
            lastCursorX = (short)((long)lParam & 0xFFFF);
            lastCursorY = (short)(((long)lParam >> 16) & 0xFFFF);
            if (!trackingMouseLeave)
            {
                var track = new TrackMouseEventData { cbSize = (uint)Marshal.SizeOf<TrackMouseEventData>(), dwFlags = TmeLeave, hwndTrack = hwnd };
                trackingMouseLeave = TrackMouseEvent(ref track);
            }
        }
        if (message == WmMouseLeave)
        {
            trackingMouseLeave = false;
            InputMessage?.Invoke(message, wParam, lParam);
            handled = true;
            return 0;
        }
        if (message is 0x201 or 0x203 or 0x204 or 0x206 or 0x207 or 0x209)
        {
            lastCursorX = (short)((long)lParam & 0xFFFF);
            lastCursorY = (short)(((long)lParam >> 16) & 0xFFFF);
            BeginMouseCapture(hwnd);
            mouseButtons |= message is 0x201 or 0x203 ? 1 : message is 0x204 or 0x206 ? 2 : 4;
        }
        if (message is 0x20b or 0x20d)
        {
            BeginMouseCapture(hwnd);
            mouseButtons |= ((long)wParam >> 16) == 1 ? 8 : 16;
        }
        // 正常抬键结束捕获不应释放仍按住的 Ctrl/Shift；意外丢失捕获仍通知上层。
        if (message != 0x215 || !endingCapture) InputMessage?.Invoke(message, wParam, lParam);
        if (message is 0x202 or 0x205 or 0x208) { mouseButtons &= ~(message == 0x202 ? 1 : message == 0x205 ? 2 : 4); if (mouseButtons == 0) { endingCapture = true; try { ReleaseCapture(); } finally { endingCapture = false; } } }
        if (message == 0x20c) { mouseButtons &= ~(((long)wParam >> 16) == 1 ? 8 : 16); if (mouseButtons == 0) { endingCapture = true; try { ReleaseCapture(); } finally { endingCapture = false; } } }
        if (message is 0x8 or 0x1f) { mouseButtons = 0; imeComposing = false; pendingHighSurrogate = '\0'; ReleaseCapture(); }
        if (message == 0x215) mouseButtons = 0;
        if (message is 0x100 or 0x101 or 0x104 or 0x105 or 0x200 or 0x201 or 0x202 or 0x203 or 0x204 or 0x205 or 0x206 or 0x207 or 0x208 or 0x209 or 0x20a or 0x20b or 0x20c or 0x20d or 0x20e) handled = true;
        return base.WndProc(hwnd, message, wParam, lParam, ref handled);
    }

    private void PositionImeWindow(nint hwnd)
    {
        nint context = ImmGetContext(hwnd);
        if (context == 0) return;
        try
        {
            var form = new CompositionForm
            {
                dwStyle = CfsPoint,
                ptCurrentPos = new NativePoint { X = Math.Max(8, lastCursorX), Y = Math.Max(8, lastCursorY) }
            };
            ImmSetCompositionWindow(context, ref form);
        }
        finally { ImmReleaseContext(hwnd, context); }
    }

    private void RecordRecentImeResult(string committed)
    {
        long now = Environment.TickCount64;
        if (now - recentImeTick > ImeDedupWindowMs) recentImeResult = "";
        recentImeResult += committed;
        recentImeTick = now;
    }

    private bool ConsumeRecentImeEcho(string text)
    {
        if (string.IsNullOrEmpty(recentImeResult)) return false;
        if (Environment.TickCount64 - recentImeTick > ImeDedupWindowMs) { recentImeResult = ""; return false; }
        if (recentImeResult.StartsWith(text, StringComparison.Ordinal))
        {
            recentImeResult = recentImeResult.Substring(text.Length);
            return true;
        }
        return false;
    }

    private void HandleCharacterMessage(int message, nint wParam)
    {
        string text;
        if (message == WmUniChar)
        {
            int codePoint = (int)wParam;
            if (codePoint < 0x20 || codePoint > 0x10FFFF || codePoint is >= 0xD800 and <= 0xDFFF) return;
            text = char.ConvertFromUtf32(codePoint);
        }
        else
        {
            char ch = (char)((int)wParam & 0xFFFF);
            if (char.IsHighSurrogate(ch)) { pendingHighSurrogate = ch; return; }
            if (char.IsLowSurrogate(ch))
            {
                if (pendingHighSurrogate == '\0') return;
                text = new string(new[] { pendingHighSurrogate, ch });
                pendingHighSurrogate = '\0';
            }
            else
            {
                pendingHighSurrogate = '\0';
                if (ch < 0x20) return;
                text = ch.ToString();
            }
        }
        if (ConsumeRecentImeEcho(text)) return;
        long now = Environment.TickCount64;
        bool fromImeOrPacket = message == WmImeChar || text.Length > 1 || text[0] > 0x7F || imeComposing ||
                               (now - lastPacketTick) <= ImeDedupWindowMs || (now - lastImeEndTick) <= ImeDedupWindowMs;
        if (fromImeOrPacket) TextInput?.Invoke(text);
    }

    private static string ReadImeResult(nint hwnd)
    {
        nint context = ImmGetContext(hwnd);
        if (context == 0) return "";
        try
        {
            int byteCount = ImmGetCompositionString(context, GcsResultStr, null, 0);
            if (byteCount <= 0) return "";
            byte[] buffer = new byte[byteCount];
            int copied = ImmGetCompositionString(context, GcsResultStr, buffer, byteCount);
            return copied > 0 ? Encoding.Unicode.GetString(buffer, 0, copied) : "";
        }
        finally { ImmReleaseContext(hwnd, context); }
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
    private int presentFailures;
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
        VideoDiagnosticLog.Note($"D3D11 presenter 已创建 · 窗口 {width}x{height}");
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

    public void Present(IMFSample sample,VideoFrameLayout layout,FrameGenerationRequest? request,long timestamp,Func<bool> keepProcessing,Func<bool> backlogFull,float zoom=1,Shared.OfficeCropRect? crop=null,int cropDesktopWidth=0,int cropDesktopHeight=0,int rotationDegrees=0)
    {
        Shared.OfficeCropRect? frameCrop = crop is { Empty: false } desktopCrop
            ? Shared.SingleWindowGeometry.ScaleCropToFrame(desktopCrop, cropDesktopWidth, cropDesktopHeight, layout.Width, layout.Height)
            : null;
        int mx=VideoFrameLayout.ZoomMargin(layout.Width,zoom),my=VideoFrameLayout.ZoomMargin(layout.Height,zoom);
        var sourceRegion = frameCrop is { Empty: false } fc
            ? new RawRect(layout.Left + fc.X, layout.Top + fc.Y, layout.Left + fc.Right, layout.Top + fc.Bottom)
            : new RawRect(layout.Left + mx, layout.Top + my, layout.Left + layout.Width - mx, layout.Top + layout.Height - my);
        int inputWidth=layout.Width,inputHeight=layout.Height,codedWidth=layout.CodedWidth,codedHeight=layout.CodedHeight;
        int fitWidth = frameCrop is { Empty: false } fcSize ? fcSize.Width : inputWidth;
        int fitHeight = frameCrop is { Empty: false } fcSizeH ? fcSizeH.Height : inputHeight;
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
            int rot=Shared.VideoRotation.Normalize(rotationDegrees);
            VideoViewport viewport=VideoViewport.Fit(width,height,fitWidth,fitHeight,rot);
            int drawWidth=viewport.Width,drawHeight=viewport.Height,x=viewport.Left,y=viewport.Top;
            context.ClearRenderTargetView(target!,new Color4(0,0,0,1));
            bool scaled = false;
            if (ls1 != null && !frameCrop.HasValue && rot == 0)
            {
                try
                {
                    using var sourceInput = video.CreateVideoProcessorInputView(texture, sourceEnumerator!, new VideoProcessorInputViewDescription {
                        ViewDimension=VideoProcessorInputViewDimension.Texture2D,Texture2D=new Texture2DVideoProcessorInputView { ArraySlice=slice }
                    });
                    processing.VideoProcessorSetStreamSourceRect(sourceProcessor!,0,true,sourceRegion);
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
                Vortice.Direct3D11.VideoProcessorRotation vpRot = rot switch
                {
                    90 => Vortice.Direct3D11.VideoProcessorRotation.Rotation90,
                    180 => Vortice.Direct3D11.VideoProcessorRotation.Rotation180,
                    270 => Vortice.Direct3D11.VideoProcessorRotation.Rotation270,
                    _ => Vortice.Direct3D11.VideoProcessorRotation.Identity
                };
                processing.VideoProcessorSetStreamRotation(processor!,0,rot!=0,vpRot);
                processing.VideoProcessorSetStreamSourceRect(processor!,0,true,sourceRegion);
                processing.VideoProcessorSetStreamDestRect(processor!,0,true,new RawRect(x,y,x+drawWidth,y+drawHeight));
                processing.VideoProcessorSetOutputTargetRect(processor!,true,new RawRect(0,0,width,height));
                processing.VideoProcessorBlt(processor!,output!,0,new[]{new VideoProcessorStream { Enable=true,InputSurface=input }}).CheckError();
            }
            var result=PresentFrame(timestamp,keepProcessing,backlogFull);
            if(result.Code!=unchecked((int)0x887a000a))result.CheckError();
            else if(++presentFailures==1 || presentFailures%60==0)VideoDiagnosticLog.Note($"DXGI Present 忙 · 0x{result.Code:X8} · {presentFailures}");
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
