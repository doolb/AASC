using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using VirtualDesktopClient.Enhancement;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private readonly TextBox enhancementPath=new(){MinWidth=240};
    private readonly ComboBox enhancementScale=new(){ItemsSource=new[]{"关闭上采样","LS1","FSR"},SelectedIndex=0};
    private readonly CheckBox enhancementFg=new(){Content="LSFG 帧生成",Margin=new Thickness(0,8,0,8)};
    private readonly ComboBox enhancementMode=new(){ItemsSource=new[]{"补足目标帧率","固定 ×2"},SelectedIndex=0};
    private static readonly int[] EnhancementTargets=[0,30,45,50,60,72,75,80,90,100,120,144,165,180,200,240,360];
    private readonly ComboBox enhancementTarget=new(){ItemsSource=new[]{"自动（显示器刷新率）","30 FPS","45 FPS","50 FPS","60 FPS","72 FPS","75 FPS","80 FPS","90 FPS","100 FPS","120 FPS","144 FPS","165 FPS","180 FPS","200 FPS","240 FPS","360 FPS"},SelectedIndex=4};
    private readonly CheckBox enhancementCursor=new(){Content="限制光标在增强画面",IsChecked=true};
    private readonly ComboBox enhancementCapture=new(){ItemsSource=new[]{"DXGI","WGC"},SelectedIndex=0};
    private readonly TextBlock enhancementStatus=new(){Text="增强已关闭",TextWrapping=TextWrapping.Wrap};
    private readonly Button enhancementStart=new(){Content="启动画质增强"};
    private readonly Button enhancementStop=new(){Content="停止增强",IsEnabled=false};
    private BridgeSession? enhancement;
    private CancellationTokenSource? enhancementCancel;
    private Task? enhancementStarting;
    private long enhancementGeneration;
    private long inWindowGeneration;
    private bool inWindowFrameGeneration;
    private EnhancementLayout? enhancementLayout;
    private readonly string enhancementPreferences=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","enhancement.json");
    private readonly string inWindowPreferences=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","inwindow-enhancement.json");
    private sealed record InWindowPreferences(bool Ls1, bool FrameGeneration, int TargetFps=60, bool FixedX2=false);
    private static string InWindowShaderDirectory => Path.Combine(AppContext.BaseDirectory, "shaders", "lsfg");
    private sealed record EnhancementLayout(int RootWidth,int RootHeight,int Left,int Top,int Width,int Height,int SourceWidth,int SourceHeight);
    private Window? enhancementView;
    private nint originalVideoParent;
    private EnhancementPoint originalVideoPosition;
    private int originalVideoWidth,originalVideoHeight;
    private bool restoringVideo;
    private HwndSource? enhancementHotkeys;
    private const int EnhancementStopHotkey=0x6A19;
    [StructLayout(LayoutKind.Sequential)]private struct EnhancementPoint{public int X,Y;}
    [DllImport("user32.dll")]private static extern int MapWindowPoints(nint from,nint to,ref EnhancementPoint point,uint count);
    [DllImport("user32.dll")]private static extern nint GetParent(nint window);
    [DllImport("user32.dll",SetLastError=true)]private static extern nint SetParent(nint window,nint parent);
    [DllImport("user32.dll",SetLastError=true)]private static extern bool SetWindowPos(nint window,nint after,int x,int y,int width,int height,uint flags);
    [DllImport("user32.dll",EntryPoint="SetFocus")]private static extern nint FocusEnhancementVideo(nint window);
    [DllImport("user32.dll")]private static extern bool RegisterHotKey(nint window,int id,uint modifiers,uint key);
    [DllImport("user32.dll")]private static extern bool UnregisterHotKey(nint window,int id);
    private bool VideoWindowActive=>IsActive||enhancementView?.IsActive==true;

    private void InitializeEnhancement()
    {
        var panel=new StackPanel{Margin=new Thickness(0,16,0,0)};
        panel.Children.Add(new TextBlock{Text="本机画质增强（实验）",FontWeight=FontWeights.SemiBold});
        panel.Children.Add(enhancementScale);panel.Children.Add(enhancementFg);panel.Children.Add(enhancementMode);
        panel.Children.Add(new TextBlock{Text="帧生成目标输出帧率"});panel.Children.Add(enhancementTarget);
        panel.Children.Add(new TextBlock{Text="补足目标会按源帧间隔生成多帧；固定 ×2 每对源帧生成一帧。实际输出受屏幕和设备性能限制，插值需等待下一源帧。",TextWrapping=TextWrapping.Wrap});
        panel.Children.Add(enhancementStart);panel.Children.Add(enhancementStop);panel.Children.Add(enhancementStatus);MediaTools.Children.Add(panel);
        enhancementStart.Click+=(_,_)=>StartInWindowFrameGeneration();
        enhancementStop.Click+=async(_,_)=>await StopEnhancementAsync();
        enhancementTarget.SelectionChanged+=(_,_)=>{if(inWindowFrameGeneration)StartInWindowFrameGeneration();};
        try
        {
            if(File.Exists(inWindowPreferences))
            {
                var options=JsonSerializer.Deserialize<InWindowPreferences>(File.ReadAllText(inWindowPreferences));
                if(options!=null){enhancementScale.SelectedIndex=options.Ls1?1:0;enhancementFg.IsChecked=options.FrameGeneration;enhancementMode.SelectedIndex=options.FixedX2?1:0;int index=Array.IndexOf(EnhancementTargets,options.TargetFps);enhancementTarget.SelectedIndex=index>=0?index:Array.IndexOf(EnhancementTargets,60);}
            }
        }
        catch(Exception){enhancementStatus.Text="增强偏好读取失败，请重新选择";}
        // 每次打开都保持关闭；布局或源尺寸改变后必须重新显式启动。
        SizeChanged+=(_,_)=>CheckEnhancementLayout();
        DpiChanged+=(_,_)=>{if(enhancement!=null||enhancementCancel!=null)_=StopEnhancementAsync("DPI 已变化，请重新启动增强");};
    }

    private void StartInWindowFrameGeneration()
    {
        var current = playback;
        if (current?.IsOffice == true) { enhancementStatus.Text = "办公模式直接呈现像素，不使用视频插帧或超分"; return; }
        if (current == null || current.Frames < 1) { enhancementStatus.Text = "请先播放视频"; return; }
        if (enhancementScale.SelectedIndex == 2) { enhancementStatus.Text = "播放器内 FSR 尚未接入"; return; }
        bool upscale = enhancementScale.SelectedIndex == 1;
        bool generate = enhancementFg.IsChecked == true;
        bool fixedX2 = enhancementMode.SelectedIndex == 1;
        int target=EnhancementTargets[Math.Clamp(enhancementTarget.SelectedIndex,0,EnhancementTargets.Length-1)];
        if (!upscale && !generate) { enhancementStatus.Text = "请选择上采样或帧生成"; return; }
        string directory = InWindowShaderDirectory;
        if (!Directory.Exists(directory)) { enhancementStatus.Text = "程序目录缺少着色器资源，请重新部署完整客户端"; return; }
        if (generate) for (int id = 255; id <= 302; id++)
        {
            if (!File.Exists(Path.Combine(directory, $"{id}.dxbc")))
            { enhancementStatus.Text = $"缺少帧生成资源 {id}.dxbc"; return; }
        }
        if (upscale) foreach (int id in new[] { 146, 147, 148, 149 })
        {
            if (!File.Exists(Path.Combine(directory, $"{id}.dxbc")))
            { enhancementStatus.Text = $"缺少 LS1 资源 {id}.dxbc"; return; }
        }
        if (!enhancementTesting) try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(inWindowPreferences)!);
            File.WriteAllText(inWindowPreferences, JsonSerializer.Serialize(new InWindowPreferences(upscale, generate, target, fixedX2)));
        }
        catch (Exception) { /* 偏好保存失败不应中断当前视频处理。 */ }
        long request = ++inWindowGeneration;
        inWindowFrameGeneration = true;
        enhancementStart.IsEnabled = false;
        enhancementStop.IsEnabled = true;
        enhancementScale.IsEnabled = false;
        enhancementFg.IsEnabled = false;
        enhancementMode.IsEnabled = false;
        enhancementStatus.Text = "正在启动画质增强…";
        current.ConfigureEnhancement(directory, generate, upscale, target, fixedX2, message => Dispatcher.BeginInvoke(() =>
        {
            if (request != inWindowGeneration || !ReferenceEquals(playback, current)) return;
            enhancementStatus.Text = message;
            if (message.StartsWith("画质增强不可用", StringComparison.Ordinal) || message.StartsWith("画质增强已停止", StringComparison.Ordinal))
            {
                current.ConfigureEnhancement(null, false, false, 60, false, null);
                inWindowFrameGeneration = false;
                enhancementStart.IsEnabled = true;
                enhancementStop.IsEnabled = false;
                enhancementScale.IsEnabled = true;
                enhancementFg.IsEnabled = true;
                enhancementMode.IsEnabled = true;
            }
        }));
    }

    private EnhancementLayout ReadEnhancementLayout()
    {
        nint root=new WindowInteropHelper(this).Handle;
        if(!GetClientRect(root,out var outer)||!GetClientRect(video.VideoHandle,out var inner))throw new InvalidOperationException("视频窗口尚未就绪");
        return new(outer.Right,outer.Bottom,0,0,inner.Right,inner.Bottom,playback?.Width??0,playback?.Height??0);
    }
    private nint OpenEnhancementView()
    {
        originalVideoParent=GetParent(video.VideoHandle);originalVideoPosition=new();
        MapWindowPoints(video.VideoHandle,originalVideoParent,ref originalVideoPosition,1);
        GetClientRect(video.VideoHandle,out var original);originalVideoWidth=original.Right;originalVideoHeight=original.Bottom;
        var dpi=VisualTreeHelper.GetDpi(this);var area=SystemParameters.WorkArea;
        double fit=Math.Min(1,Math.Min(area.Width*dpi.DpiScaleX/playback!.Width,area.Height*dpi.DpiScaleY/playback.Height));
        int width=Math.Max(64,(int)(playback.Width*fit)),height=Math.Max(64,(int)(playback.Height*fit));
        var view=new Window{Title="视频增强 · Ctrl+Alt+F9 停止",Owner=this,WindowStyle=WindowStyle.None,ResizeMode=ResizeMode.NoResize,
            Width=width/dpi.DpiScaleX,Height=height/dpi.DpiScaleY,WindowStartupLocation=WindowStartupLocation.CenterOwner,Background=Brushes.Black};
        enhancementView=view;
        view.Deactivated+=(_,_)=>ReleaseInput();view.PreviewKeyDown+=LocalKeyDown;
        view.Closing+=(_,e)=>{if(restoringVideo)return;e.Cancel=true;_=StopEnhancementAsync();};
        view.DpiChanged+=(_,_)=>{if(!restoringVideo)_=StopEnhancementAsync("DPI 已变化，请重新启动增强");};
        view.Show();view.UpdateLayout();nint root=new WindowInteropHelper(view).Handle;
        if(SetParent(video.VideoHandle,root)==0)throw new System.ComponentModel.Win32Exception();
        GetClientRect(root,out var client);
        if(!SetWindowPos(video.VideoHandle,0,0,0,client.Right,client.Bottom,0x14))throw new System.ComponentModel.Win32Exception();
        view.Activate();FocusEnhancementVideo(video.VideoHandle);
        var owner=new WindowInteropHelper(this).Handle;
        if(!RegisterHotKey(owner,EnhancementStopHotkey,0x4003,0x78))throw new InvalidOperationException("Ctrl+Alt+F9 已被占用，无法注册增强停止快捷键");
        enhancementHotkeys=HwndSource.FromHwnd(owner);enhancementHotkeys?.AddHook(EnhancementHotkey);
        return root;
    }
    private nint EnhancementHotkey(nint window,int message,nint wparam,nint lparam,ref bool handled)
    {
        if(message==0x312&&(int)wparam==EnhancementStopHotkey){handled=true;ReleaseInput();_=StopEnhancementAsync();}return 0;
    }
    private void RestoreEnhancementView()
    {
        var view=enhancementView;if(view==null)return;restoringVideo=true;
        try
        {
            if(enhancementHotkeys!=null){UnregisterHotKey(new WindowInteropHelper(this).Handle,EnhancementStopHotkey);enhancementHotkeys.RemoveHook(EnhancementHotkey);enhancementHotkeys=null;}
            if(originalVideoParent!=0&&video.VideoHandle!=0){SetParent(video.VideoHandle,originalVideoParent);SetWindowPos(video.VideoHandle,0,originalVideoPosition.X,originalVideoPosition.Y,originalVideoWidth,originalVideoHeight,0x14);}
            enhancementView=null;view.Close();video.InvalidateArrange();UpdateLayout();Activate();FocusEnhancementVideo(video.VideoHandle);
        }
        finally{restoringVideo=false;originalVideoParent=0;}
    }
    private async Task StartEnhancementAsync()
    {
        if(enhancement!=null||enhancementCancel!=null)return;
        if(playback==null||playback.Frames<1){enhancementStatus.Text="请先播放视频";return;}
        var cancellation=new CancellationTokenSource();enhancementCancel=cancellation;
        long request=++enhancementGeneration;enhancementStart.IsEnabled=false;enhancementStop.IsEnabled=true;
        try
        {
            SetDrawer(false);ReleaseInput();UpdateLayout();
            var options=new EnhancementOptions{DllPath=enhancementPath.Text.Trim(),Upscale=enhancementScale.SelectedIndex switch{1=>"ls1",2=>"fsr",_=>"off"},FrameGeneration=enhancementFg.IsChecked==true,ClipCursor=enhancementCursor.IsChecked==true,Capture=enhancementCapture.SelectedIndex==1?"wgc":"dxgi"};
            options.Validate();Directory.CreateDirectory(Path.GetDirectoryName(enhancementPreferences)!);
            if(!enhancementTesting)File.WriteAllText(enhancementPreferences,JsonSerializer.Serialize(options with{Left=0,Top=0,Right=0,Bottom=0}));
            nint root=OpenEnhancementView();enhancementLayout=ReadEnhancementLayout();enhancementStatus.Text="正在启动本机增强…";
            var active=await BridgeSession.StartAsync(Environment.ProcessPath!,root,options,request,value=>Dispatcher.BeginInvoke(()=>{
                if(request!=enhancementGeneration)return;
                enhancementProbeChanged?.Invoke(value);
                enhancementStatus.Text=value.State switch{
                    "active"=>$"原生状态：活动 · {value.InputWidth}×{value.InputHeight} → {value.OutputWidth}×{value.OutputHeight}",
                    "suspended"=>"原生增强已暂停（窗口焦点变化）",
                    "failed"=>"增强失败："+value.Error,
                    "disabled"=>"原生增强已停止",_=>enhancementStatus.Text};
                if(value.State=="failed")_=StopEnhancementAsync("增强失败："+value.Error);
            }),cancellation.Token);
            if(request!=enhancementGeneration||cancellation.IsCancellationRequested){await active.DisposeAsync();return;}
            enhancement=active;
        }
        catch(OperationCanceledException){}
        catch(Exception error){if(request==enhancementGeneration)enhancementStatus.Text="增强未启动："+error.GetBaseException().Message;}
        finally
        {
            if(ReferenceEquals(enhancementCancel,cancellation))enhancementCancel=null;cancellation.Dispose();
            if(enhancement==null){RestoreEnhancementView();enhancementStart.IsEnabled=true;enhancementStop.IsEnabled=false;enhancementLayout=null;}
        }
    }
    private async Task StopEnhancementAsync(string message="增强已关闭")
    {
        inWindowGeneration++;
        if (inWindowFrameGeneration)
        {
            playback?.ConfigureEnhancement(null, false, false, 60, false, null);
            inWindowFrameGeneration = false;
        }
        enhancementGeneration++;enhancementCancel?.Cancel();
        var active=enhancement;enhancement=null;enhancementLayout=null;
        if(active!=null)await active.DisposeAsync();
        if(enhancementCancel==null)RestoreEnhancementView();
        enhancementStatus.Text=message;enhancementStart.IsEnabled=enhancementCancel==null;enhancementStop.IsEnabled=false;
        enhancementScale.IsEnabled=true;enhancementFg.IsEnabled=true;enhancementMode.IsEnabled=true;
    }
    private void CheckEnhancementLayout()
    {
        if(enhancementLayout==null)return;
        try{if(enhancementLayout!=ReadEnhancementLayout())_=StopEnhancementAsync("视频尺寸已变化，请重新启动增强");}
        catch(Exception){_=StopEnhancementAsync("视频布局不可用，增强已停止");}
    }
}
