using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media.Imaging;
using VirtualDesktopClient;

internal static partial class WindowSmoke
{
    // 仅限独立用户、独立窗口桌面与本轮合成的服务。验证整合至主窗体手动连接与工作台的原生协议流程。
    private static async Task TestNativeAsync(NativeVideoWindow window,string dir,string state)
    {
        string Local(string key)=>Path.Combine(dir,key);
        string Env(string key)=>Environment.GetEnvironmentVariable("VD_NATIVE_WINDOW_"+key)??throw new InvalidOperationException(key);
        string mode=Env("KIND");
        if(!window.IsVisible || mode is not ("vnc" or "rdp" or "nla" or "phone" or "cross") ||
            !Path.GetFileName(dir).StartsWith("vd-window-") || File.ReadAllText(Local("permit"))!=Env("PERMIT"))
            throw new InvalidOperationException("独立窗口夹具不可用");
        if(File.Exists(Local("device.pfx")))
        {
            string profile=Directory.CreateDirectory(Path.Combine(state,"lan-forward-identity")).FullName;
            foreach(string file in new[]{"device.pfx","device.pwd"})File.Copy(Local(file),Path.Combine(profile,file));
        }
        bool vnc=mode=="vnc";
        string secret=Env("PASSWORD");
        void Click(object target,string handler)=>Invoke(target,handler,target,new RoutedEventArgs());
        T Control<T>(string name) where T:FrameworkElement=>(T)Get(window,name);
        var connectionMode=Control<ComboBox>("ConnectionMode");
        Check(connectionMode.Items.Count==6,"连接方式应包含原协议/插件与 VNC/RDP/Android 手机");
        connectionMode.SelectedIndex=3; // VNC
        var port=Control<TextBox>("NativePort");
        var password=Control<PasswordBox>("NativeSecret");
        var lane=Control<ComboBox>("NativeRouteBox");
        bool Routes(params string[] names)=>lane.Items.Cast<string>().SequenceEqual(names);
        Check(Control<FrameworkElement>("NativeManualPanel").IsVisible &&
            !Control<FrameworkElement>("VdManualHostFields").IsVisible &&
            port.Text=="5900" && lane.SelectedIndex==0 &&
            Routes("TCP 直连","公网反向网关"),"VNC 线路与内嵌表单状态");
        if(vnc)
        {
            window.UpdateLayout();
            var form=new RenderTargetBitmap((int)window.ActualWidth,(int)window.ActualHeight,96,96,System.Windows.Media.PixelFormats.Pbgra32);
            form.Render(window);
            var picture=new PngBitmapEncoder();
            picture.Frames.Add(BitmapFrame.Create(form));
            using var file=File.Create(Local("native-form.png"));
            picture.Save(file);
            Check(file.Length>2000,"内嵌连接表单");
        }
        Control<TextBox>("NativeDisplayNumber").Text="1";
        Click(window,"NativeConvertDisplayClick");
        Check(port.Text=="5901","显示号换算");
        password.Password="仅用一次";
        connectionMode.SelectedIndex=4; // RDP
        Check(password.Password=="" && port.Text=="3389" && Control<CheckBox>("NativeNla").IsChecked==true &&
            Routes("TCP 直连","公网反向网关"),"RDP 线路、切换密码和默认 NLA");
        connectionMode.SelectedIndex=5; // Android 手机 · scrcpy
        var phoneToken=Control<PasswordBox>("NativePhoneToken");
        Check(lane.SelectedIndex==2 && Routes("TCP 直连","公网反向网关","手机自带网关") && Control<FrameworkElement>("NativeGatewayPanel").IsVisible &&
            !Control<FrameworkElement>("NativeDesktopPanel").IsVisible && Control<FrameworkElement>("NativePhonePanel").IsVisible &&
            phoneToken.IsVisible && !Control<FrameworkElement>("NativeCertificatePanel").IsVisible &&
            !Control<FrameworkElement>("NativeTarget").IsVisible && Control<TextBox>("NativeGatewayPort").Text=="38443" &&
            lane.SelectedItem?.ToString()=="手机自带网关" && Control<TextBlock>("NativeHint").Text.Contains("读取屏幕"),
            "手机默认使用自带网关和令牌");
        if(vnc)
        {
            window.UpdateLayout();
            var form=new RenderTargetBitmap((int)window.ActualWidth,(int)window.ActualHeight,96,96,System.Windows.Media.PixelFormats.Pbgra32);
            form.Render(window);
            var picture=new PngBitmapEncoder();
            picture.Frames.Add(BitmapFrame.Create(form));
            using var file=File.Create(Local("phone-form.png"));
            picture.Save(file);
            Check(file.Length>2000,"内嵌手机表单");
        }
        void LoadLegacy()
        {
            var old=System.Text.Json.JsonSerializer.Deserialize(
                """{"Protocol":"scrcpy","Route":4,"Gateway":"192.168.226.10"}""",Get(window,"nativeCurrent").GetType())!;
            Invoke(window,"FillNativeProfile",old,true);
            Check(lane.SelectedIndex<0 && Routes("TCP 直连","公网反向网关","手机自带网关") &&
                Control<TextBlock>("NativeLegacyRoute").Text.Contains("手机主动共享") &&
                Control<TextBlock>("NativeHint").Text.Contains("主动共享给 VD"),"旧收藏保留原方式且不增加菜单项");
        }
        Control<TextBox>("NativeGatewayAddress").Text="192.168.226.10";
        Click(window,"NativeConnectClick");
        Check(Control<TextBlock>("NativeFormStatus").Text.Contains("请输入连接令牌"),"空令牌不能发起连接");
        Check(!Control<FrameworkElement>("NativeScreenOptions").IsVisible,"未读取时折叠高级选项");
        if(mode is "phone" or "cross")
        {
            bool real=mode=="cross";
            if(real)LoadLegacy();
            Control<TextBox>("NativeGatewayPort").Text=Env("PORT");
            var screens=Control<ComboBox>("NativeScreens");
            async Task Submit(string value)
            {
                phoneToken.Password=value;
                Click(window,"NativeScreensClick");
                long until=Environment.TickCount64+55000;
                while((bool)Get(window,"nativeBusy") && Environment.TickCount64<until)await Task.Delay(80);
                Check(!(bool)Get(window,"nativeBusy") && phoneToken.Password=="","读屏后清除输入，不能永久等待");
            }
            await Submit("previous");
            Check(screens.Items.Count==0 && !screens.IsVisible && Control<TextBlock>("NativeFormStatus").Text.Contains("认证未通过"),
                "旧令牌未被正确拒绝 "+Control<TextBlock>("NativeFormStatus").Text);
            await Submit(secret);
            string note=Control<TextBlock>("NativeFormStatus").Text;
            Check(screens.Items.Count==(real?1:2) && screens.IsVisible &&
                Control<ComboBox>("NativePreview").Items.Count==(real?1:2),"令牌登录与屏幕列表 "+note);
            screens.SelectedIndex=real?0:1;
            Check(screens.Text.Contains(real?"VD fixture":"DeX") && Control<ComboBox>("NativeMode").SelectedIndex==0,
                "默认仅观看 "+screens.Text);
            Control<TextBox>("NativeAlias").Text="VD fixture";
            Click(window,"NativeSaveClick");
            var savedFile=File.ReadAllText(Path.Combine(state,"native-desktops.json"));
            Check(savedFile.Contains("VD fixture") && !savedFile.Contains(secret.Trim()) &&
                !savedFile.Contains("PhoneLogin"),"令牌不能进历史");
            Check(Control<ListBox>("PublicHostsList").Items.Count>=1,"原生收藏应合入设备列表");
            if(real)
            {
                Click(window,"NativeConnectClick");
                await ReceiveFixture(window,dir);
                Click(window,"NativeConnectClick");
                Check(Control<TextBlock>("NativeFormStatus").Text.Contains("请输入连接令牌"),"下次连接需要重新输入");
                Console.WriteLine("PASS WPF native cross, old token refused, real phone, first frame and login reset");
            }
            else
            {
                Control<TextBox>("NativeGatewayAddress").Text="192.168.226.11";
                Check(screens.Items.Count==0 && !screens.IsVisible,"地址改变应重新认证");
                Console.WriteLine("PASS WPF native phone login, old token refused, screens, preview and history");
            }
        }
        if(mode=="cross")lane.SelectedIndex=2;
        phoneToken.Password="  仅用一次 🌏  ";
        LoadLegacy();
        Check(phoneToken.Password=="" && phoneToken.IsVisible && Control<TextBox>("NativeIdentity").Text.Length==0 &&
            !Control<FrameworkElement>("NativeDirectoryPanel").IsVisible && !Control<FrameworkElement>("NativeGatewayPin").IsVisible &&
            Control<TextBlock>("NativeHint").Text.Contains("主动共享给 VD"),"两种手机线路都只用令牌");
        phoneToken.Password="临时令牌";
        var sharedPort=Control<TextBox>("NativeGatewayPort");
        sharedPort.Text="39712";
        lane.SelectedIndex=0;
        Check(!phoneToken.IsVisible && phoneToken.Password=="" && Control<TextBox>("NativeGatewayPort").Text=="5555" &&
            !Control<FrameworkElement>("NativeCertificatePanel").IsVisible && Control<TextBlock>("NativeHint").Text.Contains("ADB"),
            "ADB 直连不显示 VD 令牌或证书");
        lane.SelectedIndex=1;
        Check(sharedPort.Text=="39712","切换 ADB 线路不覆盖自定义网关端口");
        Check(!phoneToken.IsVisible && phoneToken.Password=="" && Control<FrameworkElement>("NativeDirectoryPanel").IsVisible &&
            Control<FrameworkElement>("NativeGatewayPin").IsVisible,"反向网关使用证书和公网宿主标识");
        Console.WriteLine("PASS WPF mobile phone token, defaults, no manual pins and clear on route change");
        if(mode is "phone" or "cross")return;
        connectionMode.SelectedIndex=vnc?3:4;
        lane.SelectedIndex=0;
        Control<TextBox>("NativeHostAddress").Text="127.0.0.1";
        port.Text=Env("PORT");
        Control<TextBox>("NativeAlias").Text="VD fixture";
        if(vnc)Check(Control<ComboBox>("NativeSecurity").SelectedIndex==3,"新 VNC 默认自动识别");
        else
        {
            Control<ComboBox>("NativeResolution").SelectedItem=mode=="nla"?"1600×900":"1280×720";
            Control<TextBox>("NativeUsername").Text="vd-test";
            Control<TextBox>("NativeServerPin").Text=mode=="nla"?Env("PIN"):"";
            Control<CheckBox>("NativeNla").IsChecked=mode=="nla";
        }
        var remember=Control<CheckBox>("NativeRememberPassword");
        Check(remember.IsVisible && remember.IsChecked!=true,"记住密码默认关闭");
        remember.IsChecked=true;
        password.Password=secret;
        Click(window,"NativeSaveClick");
        string history=Path.Combine(state,"native-desktops.json");
        bool Stored()=>File.ReadAllText(history).Contains("\"RememberPassword\":true");
        Check(!Stored(),"仅收藏不保存密码");
        Check(Control<ListBox>("PublicHostsList").Items.Count>=1,"收藏记录应显示在统一设备列表");
        Click(window,"NativeConnectClick");
        if(password.Password!="")throw new InvalidOperationException("无法进入工作台 "+Control<TextBlock>("NativeFormStatus").Text);
        Check(Control<FrameworkElement>("WorkspacePanel").IsVisible && Control<FrameworkElement>("NativeDesktopLayer").IsVisible,
            "原生连接应复用统一工作台显示画面");
        window.Activate();
        string Status()=>Control<TextBlock>("NativeSessionState").Text;
        async Task Wait(Func<bool> condition,string error)
        {
            long end=Environment.TickCount64+35000;
            while(!condition())
            {
                if(Environment.TickCount64>end)throw new TimeoutException(error+" "+Status());
                await Task.Delay(90);
            }
        }
        if(mode=="rdp")
        {
            Window? Prompt()=>window.OwnedWindows.OfType<Window>().SingleOrDefault(w=>w.GetType().Name=="NativeCertificateWindow");
            await Wait(()=>Prompt()?.IsVisible==true,"没有弹出证书确认框");
            var dialog=Prompt()!;
            string text=((TextBox)Get(dialog,"Details")).Text;
            Check(text.Contains(Env("PIN"),StringComparison.OrdinalIgnoreCase) && text.Contains("127.0.0.1") &&
                ((Button)Get(dialog,"Cancel")).IsCancel,"只允许确认本轮测试服务器");
            Click(dialog,"RememberClick");
        }
        await Wait(()=>window.IsActive && Control<Image>("NativeDesktopImage").Source is BitmapSource,"没有首帧");
        var image=(BitmapSource)Control<Image>("NativeDesktopImage").Source;
        string expected=vnc?"640×480":mode=="nla"?"1600×900":"1280×720";
        Check($"{image.PixelWidth}×{image.PixelHeight}"==expected,$"目标桌面尺寸应为 {expected}，收到 {image.PixelWidth}×{image.PixelHeight}");
        var clipboardMenu=Control<Button>("NativeClipboardMode");
        Check(clipboardMenu.Visibility==(vnc?Visibility.Visible:Visibility.Collapsed),"按协议显示剪贴板");
        if(vnc)Check(clipboardMenu.Content.ToString()!.Contains("双向") && clipboardMenu.ContextMenu.Items.Count==7,"双向默认开启且手动命令收进菜单");
        Click(window,"NativePauseClick");
        Check(Control<Button>("NativePauseButton").Content as string=="恢复输入","暂停");
        Click(window,"NativePauseClick");
        var session=Get(window,"nativeSession");
        Invoke(session,"Pointer",45,55,1,0);
        Invoke(session,"Pointer",45,55,0,0);
        Invoke(session,"Chord",new int[]{65});
        if(vnc)
        {
            var pixel=new byte[4];
            image.CopyPixels(new Int32Rect(5,5,1,1),pixel,4,0);
            Check(pixel[0]==0x86 && pixel[1]==0x5a && pixel[2]==0x35,"已知背景色");
            var box=Control<TextBox>("NativeDesktopIme");
            Keyboard.Focus(box);
            Check(box.IsKeyboardFocusWithin,"输入法焦点");
            box.RaiseEvent(new TextCompositionEventArgs(Keyboard.PrimaryDevice,new TextComposition(InputManager.Current,box,"中文𠮷")){
                RoutedEvent=TextCompositionManager.PreviewTextInputEvent});
            Clipboard.SetText("中文🌏𠮷\r\n发往电脑\t  ",TextDataFormat.UnicodeText);
            File.WriteAllText(Local("offered"),"1");
            await Wait(()=>File.Exists(Local("changed")),"等待远端测试文本");
            await Wait(()=>Clipboard.GetText(TextDataFormat.UnicodeText)=="繁體🌏𠮷\r\n发往窗口\t  ","双向中文剪贴板");
            Console.WriteLine("PASS WPF clipboard UnicodeText both ways");
        }
        await Task.Delay(1200);
        string saved=File.ReadAllText(Path.Combine(state,"native-desktops.json"));
        Check(!saved.Contains(secret) && !saved.Contains("发往") && saved.Contains("VD fixture"),"收藏和最近记录没有泄漏内容");
        Check(Stored(),"成功连接后系统保存密码 "+Status());
        object profiles=Get(window,"nativeProfiles");
        object record=((Array)Invoke(profiles,"Load")!).GetValue(0)!;
        Check((string)Invoke(profiles,"Password",record,"")! == secret,"从本轮隔离用户的凭据管理器回读密码");
        if(mode=="rdp")Check(saved.Contains(Env("PIN"),StringComparison.OrdinalIgnoreCase),"保存本次确认的指纹");
        await ((Task)Invoke(window,"DisconnectNativeAsync")!);
        remember.IsChecked=false;
        Check(remember.IsChecked==false && !Stored(),"取消记住后立即清除");
        Console.WriteLine("PASS WPF native "+mode+" "+image.PixelWidth+"x"+image.PixelHeight);
    }

    // 专用 APK 只绘制固定的测试色块。只保存一帧到本轮隔离工作目录，交给本地解码器核对后随目录清除。
    private static async Task ReceiveFixture(NativeVideoWindow owner,string dir)
    {
        var ready=new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
        long end=Environment.TickCount64+30000;
        while(Get(owner,"nativeSession")==null && Environment.TickCount64<end)await Task.Delay(35);
        object session=Get(owner,"nativeSession")??throw new InvalidOperationException("测试画面未连接");
        void Sample(object frame)
        {
            T Value<T>(string name)=>(T)frame.GetType().GetProperty(name)!.GetValue(frame)!;
            if(!Value<bool>("KeyFrame") || Value<bool>("Preview"))return;
            byte[] bytes=Value<byte[]>("Data");
            if(Value<int>("Width")==384 && Value<int>("Height")==216 && bytes.Length is >0 and <1048576)
                ready.TrySetResult(bytes);
        }
        var video=session.GetType().GetEvent("Video",Access)!;
        Action<object> handler=Sample;
        video.GetAddMethod(true)!.Invoke(session,[handler.Method.CreateDelegate(video.EventHandlerType!,handler.Target)]);
        try
        {
            var play=(Task)Get(owner,"nativeRunning");
            await Task.WhenAny(play,ready.Task).WaitAsync(TimeSpan.FromSeconds(40));
            if(!ready.Task.IsCompletedSuccessfully)throw new IOException("未收到测试色块 "+((TextBlock)Get(owner,"NativeSessionState")).Text);
            await File.WriteAllBytesAsync(Path.Combine(dir,"fixture.h264"),await ready.Task);
            long until=Environment.TickCount64+6000;
            while((long)Get(owner,"nativeDrawn")==0 && !play.IsCompleted && Environment.TickCount64<until)await Task.Delay(80);
            if((long)Get(owner,"nativeDrawn")>0)Console.WriteLine("PASS WPF native mobile displayed");
            else Console.WriteLine("WPF fixture presentation "+(play.IsCompleted?"closed":"waiting"));
            await ((Task)Invoke(owner,"DisconnectNativeAsync")!);
            await play.WaitAsync(TimeSpan.FromSeconds(20));
        }
        finally{await ((Task)Invoke(owner,"DisconnectNativeAsync")!);}
    }
}
