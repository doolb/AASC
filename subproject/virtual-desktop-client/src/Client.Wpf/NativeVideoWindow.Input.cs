using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private bool inputEnabled=true,relativeMouse,relativeCursorLocked,syncPointerModeUi;
    [StructLayout(LayoutKind.Sequential)] private struct NativePoint { public int X,Y; }
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left,Top,Right,Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct RawInputDevice { public ushort usUsagePage,usUsage; public uint dwFlags; public nint hwndTarget; }
    [StructLayout(LayoutKind.Sequential)] private struct RawInputHeader { public uint dwType,dwSize; public nint hDevice,wParam; }
    [StructLayout(LayoutKind.Explicit)] private struct RawMouse
    {
        [FieldOffset(0)] public ushort usFlags;
        [FieldOffset(4)] public ushort usButtonFlags;
        [FieldOffset(6)] public ushort usButtonData;
        [FieldOffset(8)] public uint ulRawButtons;
        [FieldOffset(12)] public int lLastX;
        [FieldOffset(16)] public int lLastY;
        [FieldOffset(20)] public uint ulExtraInformation;
    }
    [StructLayout(LayoutKind.Sequential)] private struct RawInputMouse { public RawInputHeader header; public RawMouse mouse; }
    [DllImport("user32.dll")] private static extern nint GetFocus();
    [DllImport("user32.dll")] private static extern short GetKeyState(int key);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(nint window,ref NativePoint point);
    [DllImport("user32.dll")] private static extern bool ClipCursor(ref NativeRect rect);
    [DllImport("user32.dll")] private static extern bool ClipCursor(nint rect);
    [DllImport("user32.dll")] private static extern nint SetCursor(nint cursor);
    [DllImport("user32.dll")] private static extern nint LoadCursor(nint instance,nint cursorName);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(nint window,ref NativePoint point);
    [DllImport("user32.dll",SetLastError=true)] private static extern bool RegisterRawInputDevices(RawInputDevice[] devices,uint count,uint size);
    [DllImport("user32.dll",SetLastError=true)] private static extern uint GetRawInputData(nint hRawInput,uint uiCommand,out RawInputMouse data,ref uint size,uint headerSize);

    private void InputToggleClick(object sender,RoutedEventArgs e)
    {
        if(InputToggle==null)return;ReleaseInput();inputEnabled=InputToggle.IsChecked==true;SetStatus(inputEnabled?"键鼠转发已开启，Ctrl+Esc 关闭":"键鼠转发已关闭");
    }
    private void MouseModeClick(object sender,RoutedEventArgs e)
    {
        if(RelativeMode==null)return;ReleaseInput();relativeMouse=RelativeMode.IsChecked==true;
        if(AbsolutePointerModePanel!=null)AbsolutePointerModePanel.IsEnabled=!relativeMouse;
        if(windowsToolsReady)SaveWindowsPreferences();
    }
    private void AbsolutePointerModeClick(object sender,RoutedEventArgs e)
    {
        if(syncPointerModeUi||PointerMouseMode==null||PointerTouchMode==null)return;
        string mode=PointerTouchMode.IsChecked==true?"touch":"mouse";
        _=SendPluginControlAsync(new{type="config.set",scope="input.pointerMode",id="pointer-mode-"+Guid.NewGuid().ToString("N"),absolutePointerMode=mode});
    }
    internal void ApplyAuthoritativePointerMode(string? mode)
    {
        if(PointerMouseMode==null||PointerTouchMode==null||string.IsNullOrEmpty(mode))return;
        syncPointerModeUi=true;
        try { PointerTouchMode.IsChecked=mode=="touch"; PointerMouseMode.IsChecked=mode!="touch"; }
        finally { syncPointerModeUi=false; }
    }
    private void RegisterTopLevelRawMouse(nint hwnd)
    {
        // WM_INPUT 仅向顶层前台窗口投递，因此注册在 NativeVideoWindow 的 HwndSource 上。
        var devices=new[]{new RawInputDevice{usUsagePage=0x01,usUsage=0x02,dwFlags=0,hwndTarget=hwnd}};
        RegisterRawInputDevices(devices,1,(uint)Marshal.SizeOf<RawInputDevice>());
    }
    private void TryHandleRawMouseMessage(nint lParam)
    {
        if(!inputEnabled||!relativeMouse||session==null||!sessionReady||!VideoWindowActive)return;
        if(GetFocus()!=video.VideoHandle)return;
        uint size=(uint)Marshal.SizeOf<RawInputMouse>();
        uint headerSize=(uint)Marshal.SizeOf<RawInputHeader>();
        if(GetRawInputData(lParam,0x10000003,out RawInputMouse raw,ref size,headerSize)!=uint.MaxValue&&
           raw.header.dwType==0&&(raw.mouse.usFlags&0x0001)==0&&(raw.mouse.lLastX!=0||raw.mouse.lLastY!=0))
        {
            Send(new{type="input.send",kind="MouseRelative",x=(double)raw.mouse.lLastX,y=(double)raw.mouse.lLastY});
        }
    }
    private void UpdateRelativeCursorLock(bool locked)
    {
        if(!locked)
        {
            if(relativeCursorLocked||video.HideCursor)
            {
                relativeCursorLocked=false;
                video.HideCursor=false;
                ClipCursor(0);
                SetCursor(LoadCursor(0,32512));
            }
            return;
        }
        if(relativeCursorLocked||video.VideoHandle==0)return;
        VideoViewport viewport=CurrentViewport();
        if(viewport.Width<=0||viewport.Height<=0)return;
        // 锁定到视频视口中心 1×1 屏幕像素并隐藏本地光标，WM_INPUT 仍可接收无边界原始硬件位移，避免 SetCursorPos 反复回中闪动。
        NativePoint center=new(){X=viewport.Left+viewport.Width/2,Y=viewport.Top+viewport.Height/2};
        if(!ClientToScreen(video.VideoHandle,ref center))return;
        NativeRect clip=new(){Left=center.X,Top=center.Y,Right=center.X+1,Bottom=center.Y+1};
        if(ClipCursor(ref clip))
        {
            relativeCursorLocked=true;
            video.HideCursor=true;
            SetCursor(0);
        }
    }
    private void LocalKeyDown(object sender,KeyEventArgs e)
    {
        Key key=e.Key==Key.System?e.SystemKey:e.Key;
        if(key==Key.F9&&Keyboard.Modifiers==(ModifierKeys.Control|ModifierKeys.Alt)){ReleaseInput();_=StopEnhancementAsync();e.Handled=true;return;}
        if(key==Key.Escape&&(Keyboard.Modifiers&ModifierKeys.Control)!=0){ToggleInput();e.Handled=true;return;}
        // 纯控制区中的普通组合键交给远端，只有释放组合键由本地接管。
        if(inputEnabled&&session!=null&&TouchPad.IsKeyboardFocusWithin)return;
        if(key==Key.F1){MessageBox.Show(this,"画面直接点击、双击、右键、拖拽、滚轮。\nCtrl+Esc：开关键鼠转发并释放输入\nF11：全屏；Alt+I：键鼠开关；Alt+1/2：绝对/相对模式\nAlt+T：主题；Ctrl+加/减/0：界面缩放\nAlt+C：连接/断开；Alt+W：唤醒；Alt+V：保存 MAC\n无视频时点击键鼠面板的控制区后输入。","操作帮助");e.Handled=true;return;}
        if(key==Key.F11){FullscreenClick(this,new RoutedEventArgs());e.Handled=true;return;}
        if(Keyboard.Modifiers==ModifierKeys.Alt){
            Action? action=key switch {
                Key.I=>ToggleInput,Key.T=>()=>ThemeClick(this,new RoutedEventArgs()),
                Key.D1=>()=>SelectMouseMode(false),Key.D2=>()=>SelectMouseMode(true),
                Key.C=>()=>{if(session==null)ConnectClick(this,new RoutedEventArgs());else DisconnectClick(this,new RoutedEventArgs());},
                Key.W=>()=>WakeClick(this,new RoutedEventArgs()),Key.V=>()=>SaveMacClick(this,new RoutedEventArgs()),
                Key.H=>()=>{HomeClick(this,new RoutedEventArgs());Address.Focus();},
                Key.M=>()=>{HomeClick(this,new RoutedEventArgs());Mac.Focus();},
                Key.S=>()=>SleepClick(this,new RoutedEventArgs()),Key.A=>()=>{AutoSleep.IsChecked=AutoSleep.IsChecked!=true;AutoSleepClick(this,new RoutedEventArgs());},_=>null};
            if(action!=null){action();e.Handled=true;return;}
        }
        if(Keyboard.Modifiers==ModifierKeys.Control){
            double? value=key switch{Key.OemPlus or Key.Add=>uiZoom+0.1,Key.OemMinus or Key.Subtract=>uiZoom-0.1,Key.D0 or Key.NumPad0=>1,_=>null};
            if(value.HasValue){SetZoom(value.Value);e.Handled=true;return;}
        }
        if(key==Key.Escape&&drawerOpen){SetDrawer(false);e.Handled=true;}
    }
    private void SelectMouseMode(bool relative){RelativeMode.IsChecked=relative;AbsoluteMode.IsChecked=!relative;MouseModeClick(this,new RoutedEventArgs());}
    private void ToggleInput(){InputToggle.IsChecked=!inputEnabled;}
    private void HandleInput(int message,nint wParam,nint lParam)
    {
        enhancementProbeInput?.Invoke(message,wParam,lParam);
        if(message is 0x100 or 0x104 && (int)wParam==0x78 && (GetKeyState(17)&0x8000)!=0 && (GetKeyState(18)&0x8000)!=0){ReleaseInput();_=StopEnhancementAsync();return;}
        if(message is 0x8 or 0x215 or 0x1f){ReleaseInput();return;}
        if(session==null||!VideoWindowActive)return;
        if(message is 0x100 or 0x104 && (int)wParam==27 && ((GetKeyState(17)&0x8000)!=0||held.Contains(17)||held.Contains(162)||held.Contains(163))){ToggleInput();return;}
        if(!inputEnabled)return;
        switch(message){
            case 0x100:case 0x104:case 0x101:case 0x105:
                int code=(int)wParam;bool down=message is 0x100 or 0x104;
                if(code is 0 or 0xE5 or 0xE7)return;
                // 放行非修饰键的系统长按重复 KeyDown，仅修饰键去重维持按住状态。
                if(down){bool added=held.Add(code);if(!added&&IsModifierVirtualKey(code))return;}
                else if(!held.Remove(code))return;
                Send(new{type="input.send",kind=down?"KeyDown":"KeyUp",code});break;
            case 0x201:case 0x203:left=true;Pointer(lParam);break;
            case 0x202:left=false;Pointer(lParam);break;
            case 0x204:case 0x206:right=true;Pointer(lParam);break;
            case 0x205:right=false;Pointer(lParam);break;
            case 0x207:case 0x209:middle=true;Pointer(lParam);break;
            case 0x208:middle=false;Pointer(lParam);break;
            case 0x20b:case 0x20c:case 0x20d:
                if(((long)wParam>>16)==1)x1=message!=0x20c;else x2=message!=0x20c;
                Pointer(lParam);break;
            case 0x200:Pointer(lParam);break;
            case 0x20a:case 0x20e:
                // WM_MOUSEWHEEL 使用屏幕坐标，必须转换；标准一格 120 映射为 ±15，与触控板及原协议滚轮步进一致。
                NativePoint point=new(){X=(short)(long)lParam,Y=(short)((long)lParam>>16)};
                ScreenToClient(video.VideoHandle,ref point);
                if(relativeMouse||CurrentViewport().Map(point.X,point.Y,false,out _,out _))
                {
                    short rawDelta=(short)((long)wParam>>16);
                    float scaled=ScaleWheelDelta(rawDelta);
                    if(scaled!=0)Send(new{type="input.send",kind="Scroll",x=message==0x20e?scaled:0,y=message==0x20a?scaled:0});
                }
                break;
        }
    }
    private VideoViewport CurrentViewport()
    {
        GetClientRect(video.VideoHandle,out Vortice.RawRect rect);
        return VideoViewport.Fit(rect.Right,rect.Bottom,playback?.Width??0,playback?.Height??0);
    }
    private void Pointer(nint coordinates)
    {
        int px=(short)(long)coordinates,py=(short)((long)coordinates>>16);
        VideoViewport viewport=CurrentViewport();
        if(relativeMouse){
            if(GetFocus()!=video.VideoHandle){UpdateRelativeCursorLock(false);return;}
            if(!relativeCursorLocked&&!viewport.Map(px,py,false,out _,out _)){left=right=middle=x1=x2=false;return;}
            UpdateRelativeCursorLock(true);
        }else{
            UpdateRelativeCursorLock(false);
            if(!viewport.Map(px,py,sentButtons.Any(value=>value),out float x,out float y)){left=right=middle=x1=x2=false;return;}
            Send(new{type="input.send",kind="MouseMove",x,y});
        }
        Button(1,left);Button(2,right);Button(3,middle);Button(4,x1);Button(5,x2);
    }
    private static float ScaleWheelDelta(int delta)
    {
        if(delta==0)return 0;
        int scaled=(int)Math.Round(delta/120d*15d);
        if(scaled==0)scaled=Math.Sign(delta);
        return Math.Clamp(scaled,-120,120);
    }
    private static bool IsModifierVirtualKey(int code)=>code is 0x10 or 0x11 or 0x12 or 0x14 or 0x5B or 0x5C or 0x90 or 0x91 or 0xA0 or 0xA1 or 0xA2 or 0xA3 or 0xA4 or 0xA5;

    private void ControlKeyDown(object sender,KeyEventArgs e)
    {
        if(!inputEnabled||session==null||e.Handled)return;
        if(e.Key==Key.ImeProcessed){touchPadImePending=true;return;}
        int code=KeyInterop.VirtualKeyFromKey(e.Key==Key.System?e.SystemKey:e.Key);
        if(code is 0 or 0xE5 or 0xE7)return;
        bool added=held.Add(code);
        if(added||!IsModifierVirtualKey(code))Send(new{type="input.send",kind="KeyDown",code});e.Handled=true;
    }
    private void ControlKeyUp(object sender,KeyEventArgs e)
    {
        if(e.Key==Key.ImeProcessed)return;
        int code=KeyInterop.VirtualKeyFromKey(e.Key==Key.System?e.SystemKey:e.Key);
        if(code is 0 or 0xE5 or 0xE7)return;
        if(held.Remove(code))Send(new{type="input.send",kind="KeyUp",code});e.Handled=true;
    }
    private void ControlPreviewTextInput(object sender,TextCompositionEventArgs e)
    {
        if(!inputEnabled||session==null||string.IsNullOrEmpty(e.Text))return;
        if(touchPadImePending||e.Text.Any(ch=>ch>127))
        {
            touchPadImePending=false;
            SendTextInput(e.Text);
            e.Handled=true;
        }
    }
    private void WindowPreviewTextInput(object sender,TextCompositionEventArgs e)
    {
        if(!inputEnabled||session==null||e.Handled||string.IsNullOrEmpty(e.Text))return;
        if(Keyboard.FocusedElement is System.Windows.Controls.Primitives.TextBoxBase or System.Windows.Controls.PasswordBox or System.Windows.Controls.ComboBox)return;
        if(touchPadImePending||e.Text.Any(ch=>ch>127))
        {
            touchPadImePending=false;
            SendTextInput(e.Text);
            e.Handled=true;
        }
    }
    private async void SendTextInput(string text)
    {
        if(!inputEnabled||string.IsNullOrEmpty(text))return;
        if(!textInputSupported)
        {
            if(ClipboardStatus!=null)ClipboardStatus.Text="中文输入未转发：宿主或辅助插件通道未就绪";
            return;
        }
        await SendPluginControlAsync(new{type="input.send",kind="TextInput",data=text});
    }
}
