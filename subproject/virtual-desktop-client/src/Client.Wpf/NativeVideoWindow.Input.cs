using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private bool hostInputAllowed=true;
    private bool inputEnabled=true,relativeMouse,syncPointerModeUi;
    private (int X,int Y)? relativePoint;
    private (int X,int Y,nint LParam)? pendingTitleDrag;
    private void ClearPendingTitleDrag()=>pendingTitleDrag=null;
    [StructLayout(LayoutKind.Sequential)] private struct NativePoint { public int X,Y; }
    [DllImport("user32.dll")] private static extern short GetKeyState(int key);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(nint window,ref NativePoint point);

    private void InputToggleClick(object sender,RoutedEventArgs e)
    {
        if(InputToggle==null)return;ReleaseInput();inputEnabled=hostInputAllowed&&InputToggle.IsChecked==true;UpdateTextClipboardControls();
        if(fusionAvailable)TickFusion();
        if(sessionReady)SetStatus(inputEnabled?"输入已开启，Ctrl+Esc 关闭":"仅观看，已释放键鼠和手柄");
    }
    private void MouseModeClick(object sender,RoutedEventArgs e)
    {
        if(RelativeMode==null)return;ReleaseInput();mappingPanel?.MouseVisibility(false);relativeMouse=RelativeMode.IsChecked==true;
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
    private void LocalKeyDown(object sender,KeyEventArgs e)
    {
        Key key=e.Key==Key.System?e.SystemKey:e.Key;
        if(annotations?.Drawing==true&&key==Key.Escape){annotations.SetDrawing(false,true);e.Handled=true;return;}
        if(SmallWindow&&key==Key.F11){if(!e.IsRepeat)RestoreWindow(userInitiated:true);e.Handled=true;return;}
        if(SingleWindowSmallActive&&key==Key.T&&Keyboard.Modifiers==(ModifierKeys.Control|ModifierKeys.Shift)){if(!e.IsRepeat)ToggleSingleTopmost();e.Handled=true;return;}
        if((immersive||tablet?.Enabled==true||penEnabled)&&key==Key.Escape){ReleaseInput();e.Handled=true;return;}
        if(key==Key.Enter&&Keyboard.Modifiers==(ModifierKeys.Control|ModifierKeys.Alt)&&
            (immersive||video.IsKeyboardFocusWithin||ImmersiveMode.IsKeyboardFocusWithin)){
            if(!e.IsRepeat)ImmersiveClick(this,new RoutedEventArgs());e.Handled=true;return;
        }
        if(key==Key.F9&&Keyboard.Modifiers==(ModifierKeys.Control|ModifierKeys.Alt)){ReleaseInput();_=StopEnhancementAsync();e.Handled=true;return;}
        if(nativeSession!=null&&pages.Current==ClientPage.Workspace)
        {
            if(key==Key.Escape&&nativeCaptured){ReleaseNativeCapture();e.Handled=true;return;}
            if(key==Key.F11){if(!e.IsRepeat)FullscreenClick(this,new RoutedEventArgs());e.Handled=true;return;}
            if(HandleNativeDesktopKey(e,true))return;
        }
        if(key==Key.Escape&&(Keyboard.Modifiers&ModifierKeys.Control)!=0){ToggleInput();e.Handled=true;return;}
        // 纯控制区中的普通组合键交给远端，只有释放组合键由本地接管。
        if(inputEnabled&&session!=null&&TouchPad.IsKeyboardFocusWithin)return;
        if(key==Key.F1){MessageBox.Show(this,"画面直接点击、双击、右键、拖拽、滚轮。\nCtrl+Esc：开关键鼠转发并释放输入\nF11：全屏；Alt+I：键鼠开关；Alt+1/2：绝对/相对模式\nAlt+T：主题；Ctrl+加/减/0：界面缩放\n设备页可用 Alt+C 连接、Alt+W 唤醒、Alt+V 保存 MAC\n有连接时按 Alt+C 断开\n小窗画面可操作远端，拖上沿中央移动，拖边角等比缩放，双击上沿中央或按 F11 还原\n无视频时点击键鼠面板的控制区后输入。","操作帮助");e.Handled=true;return;}
        if(key==Key.F11){if(!e.IsRepeat)FullscreenClick(this,new RoutedEventArgs());e.Handled=true;return;}
        if(Keyboard.Modifiers==ModifierKeys.Alt){
            Action? action=key switch {
                Key.I=>ToggleInput,Key.T=>()=>ThemeClick(this,new RoutedEventArgs()),
                Key.D1=>()=>SelectMouseMode(false),Key.D2=>()=>SelectMouseMode(true),
                // 当前页可能是公网或转发，不能让快捷键误用隐藏的设备地址或凭据。
                Key.C when session!=null=>()=>DisconnectClick(this,new RoutedEventArgs()),
                Key.C when pages.Current==ClientPage.Devices=>()=>ConnectClick(this,new RoutedEventArgs()),
                Key.W when pages.Current==ClientPage.Devices=>()=>WakeClick(this,new RoutedEventArgs()),
                Key.V when pages.Current==ClientPage.Devices=>()=>SaveMacClick(this,new RoutedEventArgs()),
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
    private void ToggleInput(){if(hostInputAllowed)InputToggle.IsChecked=!inputEnabled;}
    private void HandleInput(int message,nint wParam,nint lParam)
    {
        // 原生视频获得键盘焦点后可能直接收到按键。小窗仅保留 F11 还原，普通 Esc 照常发给远端。
        if((message is 0x100 or 0x104) && (int)wParam==122){
            // 还原后小窗标记已经清除，长按产生的后续消息仍属于同一次本地按键。
            // 如果原本就向远端发过 F11，则保留正常的按键重复行为。
            bool repeat=((long)lParam&0x40000000)!=0;
            if(SmallWindow){if(!repeat)RestoreWindow(userInitiated:true);return;}
            if(repeat&&!held.Contains(122))return;
        }
        if((message is 0x100 or 0x104) && (int)wParam==0x54 && SingleWindowSmallActive &&
            (GetKeyState(17)&0x8000)!=0 && (GetKeyState(16)&0x8000)!=0)
        {
            if(((long)lParam&0x40000000)==0)ToggleSingleTopmost();
            return;
        }
        if(nativeSession!=null&&nativeChoice!=null){HandleNativePhoneHostInput(message,wParam,lParam);return;}
        enhancementProbeInput?.Invoke(message,wParam,lParam);
        if(message is 0x100 or 0x104 && (int)wParam==0x78 && (GetKeyState(17)&0x8000)!=0 && (GetKeyState(18)&0x8000)!=0){ReleaseInput();_=StopEnhancementAsync();return;}
        if(message is 0x100 or 0x104&&(immersive||penEnabled)&&(int)wParam==27){ReleaseInput();return;}
        if(message is 0x100 or 0x104&&(int)wParam==13&&(GetKeyState(17)&0x8000)!=0&&(GetKeyState(18)&0x8000)!=0){
            if(((long)lParam&0x40000000)==0)ImmersiveClick(this,new RoutedEventArgs());
            return;
        }
        if(message is 0x8 or 0x215 or 0x1f){ClearPendingTitleDrag();ReleaseInput();return;}
        if(session==null||!VideoWindowActive)return;
        if(message is 0x100 or 0x104 && (int)wParam==27 && ((GetKeyState(17)&0x8000)!=0||held.Contains(17)||held.Contains(162)||held.Contains(163))){ToggleInput();return;}
        if(!AllowInput)return;
        // Wintab 笔在画布悬停/绘制期间抑制驱动同步产生的模拟鼠标事件，保留键盘快捷键与滚轮。
        if(PenSuppressingMouse&&message is >=0x200 and <=0x20D)return;
        switch(message){
            case 0x100:case 0x104:case 0x101:case 0x105:
                int code=(int)wParam;bool down=message is 0x100 or 0x104;
                if(code is 0 or 0xE5 or 0xE7)return;
                // 放行非修饰键的系统长按重复 KeyDown，仅修饰键去重维持按住状态。
                if(down){bool added=held.Add(code);if(!added&&IsModifierVirtualKey(code))return;}
                else if(!held.Remove(code))return;
                keyboardSources?.Set("physical",code,down,!IsModifierVirtualKey(code));break;
            case 0x201:
                // 单窗口小窗下在远程标题栏热区按下左键时先暂存，拖动 ≥ 6px 改为移动本机窗口，点击直接补发远端。
                if(TryStartPendingTitleDrag(lParam))break;
                if(!left)overrideLeft=mappingPanel?.RightMode==true;left=true;Pointer(lParam);break;
            case 0x203:ClearPendingTitleDrag();if(!left)overrideLeft=mappingPanel?.RightMode==true;left=true;Pointer(lParam);break;
            case 0x202:
                if(pendingTitleDrag is {} pendingClick)
                {
                    pendingTitleDrag=null;
                    overrideLeft=false;left=true;Pointer(pendingClick.LParam);
                    left=false;Pointer(lParam);
                    break;
                }
                left=false;Pointer(lParam);break;
            case 0x204:case 0x206:ClearPendingTitleDrag();right=true;Pointer(lParam);break;
            case 0x205:right=false;Pointer(lParam);break;
            case 0x207:case 0x209:ClearPendingTitleDrag();middle=true;Pointer(lParam);break;
            case 0x208:middle=false;Pointer(lParam);break;
            case 0x20b:case 0x20c:case 0x20d:
                ClearPendingTitleDrag();
                if(((long)wParam>>16)==1)x1=message!=0x20c;else x2=message!=0x20c;
                Pointer(lParam);break;
            case 0x200:
                if(HandlePendingTitleDragMove(lParam))break;
                Pointer(lParam);break;
            case 0x02A3:ClearPendingTitleDrag();LeaveVideo();break;
            case 0x20a:case 0x20e:
                // WM_MOUSEWHEEL 使用屏幕坐标，必须转换；标准一格 120 映射为 ±15，与触控板及原协议滚轮步进一致。
                NativePoint point=new(){X=(short)(long)lParam,Y=(short)((long)lParam>>16)};
                ScreenToClient(video.VideoHandle,ref point);
                bool hitWheel;
                if(immersive||relativeMouse) hitWheel=true;
                else if(playback is { OfficeCrop: { } wheelCrop })
                {
                    GetClientRect(video.VideoHandle,out Vortice.RawRect wRect);
                    int dw = playback.CropDesktopWidth > 0 ? playback.CropDesktopWidth : playback.Width;
                    int dh = playback.CropDesktopHeight > 0 ? playback.CropDesktopHeight : playback.Height;
                    hitWheel=SingleWindowGeometry.MapClientToDesktop(point.X,point.Y,wRect.Right,wRect.Bottom,wheelCrop,dw,dh,false,out _,out _);
                }
                else hitWheel=CurrentViewport().Map(point.X,point.Y,false,out _,out _);
                if(hitWheel)
                {
                    short rawDelta=(short)((long)wParam>>16);
                    float scaled=ScaleWheelDelta(rawDelta);
                    if(scaled!=0)Send(new{type="input.send",kind="Scroll",x=message==0x20e?scaled:0,y=message==0x20a?scaled:0});
                }
                break;
        }
    }
    private bool TryStartPendingTitleDrag(nint lParam)
    {
        // 宿主支持真实标题栏拖动监听（windowMove）时，关闭客户端硬编码顶栏拦截，所有自定义按钮/标签页 100% 透传远端。
        if(windowMoveAvailable||!SingleWindowSmallActive||immersive||relativeMouse||left||mappingPanel?.RightMode==true)return false;
        if(playback is not { OfficeCrop: { } titleCrop } || video.VideoHandle==0)return false;
        int px=(short)(long)lParam,py=(short)((long)lParam>>16);
        GetClientRect(video.VideoHandle,out Vortice.RawRect rect);
        if(!SingleWindowGeometry.IsRemoteTitleBarDragZone(px,py,rect.Right,rect.Bottom,titleCrop))return false;
        pendingTitleDrag=(px,py,lParam);
        return true;
    }

    private bool HandlePendingTitleDragMove(nint lParam)
    {
        if(pendingTitleDrag is not {} drag)return false;
        int px=(short)(long)lParam,py=(short)((long)lParam>>16);
        if(SingleWindowGeometry.ExceedsDragThreshold(drag.X,drag.Y,px,py))
        {
            pendingTitleDrag=null;
            left=false;
            BeginTitleBarDragMove();
        }
        return true;
    }

    private VideoViewport CurrentViewport()
    {
        GetClientRect(video.VideoHandle,out Vortice.RawRect rect);
        return VideoViewport.Fit(rect.Right,rect.Bottom,playback?.Width??0,playback?.Height??0,playback?.RotationDegrees??0);
    }
    private void Pointer(nint coordinates)
    {
        int px=(short)(long)coordinates,py=(short)((long)coordinates>>16);
        bool dragging=sentButtons.Any(value=>value);
        // 单窗口裁剪模式下（兼容办公模式与原协议视频）直接在当前主窗口将客户区坐标精确换算回远端目标窗口坐标。
        if(playback is { OfficeCrop: { } singleCrop } && !immersive && !relativeMouse)
        {
            GetClientRect(video.VideoHandle,out Vortice.RawRect rect);
            int dw = playback.CropDesktopWidth > 0 ? playback.CropDesktopWidth : playback.Width;
            int dh = playback.CropDesktopHeight > 0 ? playback.CropDesktopHeight : playback.Height;
            if(!SingleWindowGeometry.MapClientToDesktop(px,py,rect.Right,rect.Bottom,singleCrop,dw,dh,dragging,out float sx,out float sy))
            {
                LeaveVideo();left=right=middle=x1=x2=false;
                for(int code=1;code<=5;code++)Button(code,false);
                return;
            }
            relativePoint=null;
            Send(new{type="input.send",kind="MouseMove",x=sx,y=sy});
            Button(1,left&&!overrideLeft);Button(2,right||left&&overrideLeft);Button(3,middle);Button(4,x1);Button(5,x2);
            return;
        }
        VideoViewport viewport=CurrentViewport();
        if(!viewport.Map(px,py,dragging,out float x,out float y)){
            LeaveVideo();left=right=middle=x1=x2=false;
            for(int code=1;code<=5;code++)Button(code,false);
            return;
        }
        if(immersive){
            if(!ImmersiveMove(viewport,px,py))return;
        }else if(relativeMouse){
            if(relativePoint is {} previous)MoveRelative(pointerMotion,px-previous.X,py-previous.Y);
            relativePoint=(px,py);
        }else{
            if(VirtualMode.IsChecked==true)VirtualPosition(viewport,px,py,out x,out y);
            else relativePoint=null;
            if(playback is {} current){
                float factor=current.Zoom;
                x=VideoFrameLayout.MapZoom(x,current.Width,factor);
                y=VideoFrameLayout.MapZoom(y,current.Height,factor);
                if(current.RotationDegrees!=0)VideoRotation.InverseMap(x,y,current.RotationDegrees,out x,out y);
            }
            Send(new{type="input.send",kind="MouseMove",x,y});
        }
        Button(1,left&&!overrideLeft);Button(2,right||left&&overrideLeft);Button(3,middle);Button(4,x1);Button(5,x2);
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
        if(!AllowInput||session==null||e.Handled)return;
        if(e.Key==Key.ImeProcessed){touchPadImePending=true;return;}
        int code=KeyInterop.VirtualKeyFromKey(e.Key==Key.System?e.SystemKey:e.Key);
        if(code is 0 or 0xE5 or 0xE7)return;
        bool added=held.Add(code);
        if(added||!IsModifierVirtualKey(code))keyboardSources?.Set("physical",code,true,!IsModifierVirtualKey(code));e.Handled=true;
    }
    private void ControlKeyUp(object sender,KeyEventArgs e)
    {
        if(e.Key==Key.ImeProcessed)return;
        int code=KeyInterop.VirtualKeyFromKey(e.Key==Key.System?e.SystemKey:e.Key);
        if(code is 0 or 0xE5 or 0xE7)return;
        if(held.Remove(code))keyboardSources?.Set("physical",code,false);e.Handled=true;
    }
    private void ControlPreviewTextInput(object sender,TextCompositionEventArgs e)
    {
        if(!AllowInput||session==null||string.IsNullOrEmpty(e.Text))return;
        if(touchPadImePending||e.Text.Any(ch=>ch>127))
        {
            touchPadImePending=false;
            SendTextInput(e.Text);
            e.Handled=true;
        }
    }
    private void WindowPreviewTextInput(object sender,TextCompositionEventArgs e)
    {
        if(!AllowInput||session==null||e.Handled||string.IsNullOrEmpty(e.Text))return;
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
        if(!AllowInput||string.IsNullOrEmpty(text))return;
        if(!textInputSupported)
        {
            if(ClipboardStatus!=null)ClipboardStatus.Text="中文输入未转发：宿主或辅助插件通道未就绪";
            return;
        }
        await SendPluginControlAsync(new{type="input.send",kind="TextInput",data=text});
    }
}
