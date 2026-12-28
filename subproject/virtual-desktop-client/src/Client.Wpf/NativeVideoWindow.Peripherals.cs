using System.Windows;
using System.Windows.Controls;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    // 保留已有 XInput 槽位偏好。输入模式每次启动从普通模式开始，防止误操作桌面。
    private sealed record PeripheralSettings(string Shortcuts,float Speed,bool Rumble,bool Mirror);
    private readonly List<Action> holdCancellations=[];
    private GamepadRouter? padRouter;
    private KeyboardComposer? composer;
    private Action? refreshPending;
    private bool resettingPad,enableRumble=true;
    private long lastPadTick;
    // 小窗和工作台共用输入许可。仅在本地移动、缩放的过程中暂停，不能绕过宿主的只读授权。
    private bool AllowInput=>fusion?.Switching!=true&&StillPanel.Visibility!=Visibility.Visible&&annotations?.Drawing!=true&&!movingSmallWindow&&
        sessionReady&&session!=null&&hostInputAllowed&&inputEnabled&&VideoWindowActive&&mappingPanel?.IsEditing!=true&&!closing;
    private Task PulseComputerKey(string name)=>composer?.PulseAsync(MappingKeys.Parse(name))??Task.CompletedTask;

    private void InitializePeripherals()
    {
        string path=Path.Combine(Path.GetDirectoryName(preferences)!,"peripherals.json");
        var settings=new PeripheralSettings(KeyboardShortcut.Defaults,1,true,false);
        try {
            if(File.Exists(path)){
                if(new FileInfo(path).Length>32768)throw new InvalidDataException();
                var saved=JsonSerializer.Deserialize<PeripheralSettings>(File.ReadAllBytes(path))??throw new InvalidDataException();
                if(saved.Shortcuts==null||!float.IsFinite(saved.Speed))throw new InvalidDataException();
                KeyboardShortcut.Parse(saved.Shortcuts);
                settings=saved with {Speed=Math.Clamp(saved.Speed,.25f,4)};
            }
        } catch(Exception){SetStatus("外设偏好无法读取，已使用默认值");}
        bool Save(PeripheralSettings next)
        {
            string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllBytes(temp,JsonSerializer.SerializeToUtf8Bytes(next));
                File.Move(temp,path,true);settings=next;return true;
            }catch(Exception){SetStatus("外设偏好未保存，检查目录写入权限");return false;}
            finally{try{File.Delete(temp);}catch(IOException){}catch(UnauthorizedAccessException){}}
        }
        composer=new KeyboardComposer((source,key,down)=>keyboardSources?.Set(source,key.VirtualKey,down),()=>AllowInput);
        var keyboard=new StackPanel();
        var expander=new Expander {Header="电脑键盘 · 组合与快捷键",Content=keyboard,Margin=new Thickness(0,12,0,8)};
        InputTools.Children.Add(expander);
        expander.Collapsed+=(_,_)=>ReleaseInput();
        var combo=new CheckBox{Content="组合模式 · 最多选择 4 键",Margin=new Thickness(2,8,0,4)};
        keyboard.Children.Add(combo);
        var commands=new WrapPanel();keyboard.Children.Add(commands);
        var commit=new Button();var cancel=new Button{Content="清空选择"};
        commands.Children.Add(commit);commands.Children.Add(cancel);
        refreshPending=()=>{
            commands.Visibility=combo.IsChecked==true?Visibility.Visible:Visibility.Collapsed;
            commit.Content="发送 "+composer.Pending;commit.IsEnabled=composer.Pending.Length!=0;
        };
        refreshPending();
        combo.Click+=(_,_)=>ReleaseInput();
        cancel.Click+=(_,_)=>{composer.Cancel();refreshPending();};
        commit.Click+=async(_,_)=>{try{await composer.CommitAsync();}catch(ArgumentException e){SetStatus(e.Message);}finally{refreshPending();}};
        var shortcuts=new WrapPanel();keyboard.Children.Add(shortcuts);
        void Render(KeyboardShortcut[] items)
        {
            shortcuts.Children.Clear();
            foreach(var item in items){
                var button=new Button{Content=item.Name,ToolTip=string.Join("+",item.Keys.Select(k=>k.Label))};
                button.Click+=async(_,_)=>await composer.PulseAsync(item.Keys);
                shortcuts.Children.Add(button);
            }
        }
        Render(KeyboardShortcut.Parse(settings.Shortcuts));
        foreach(string row in KeyboardShortcut.Rows){
            var keys=new WrapPanel{Margin=new Thickness(0,3,0,0)};
            keyboard.Children.Add(keys);
            foreach(string name in row.Split(' ')){
                var key=MappingKeys.Parse(name)[0];
                var button=new Button{Content=name,MinWidth=32,MinHeight=34,Padding=new Thickness(5),Margin=new Thickness(1)};
                string source="computer-"+name;
                Hold(button,()=>{
                    if(!AllowInput)return;
                    if(combo.IsChecked!=true){composer.Hold(source,key,true);return;}
                    try{composer.Toggle(key);refreshPending();}catch(ArgumentException e){SetStatus(e.Message);}
                },()=>composer.Hold(source,key,false));
                keys.Children.Add(button);
            }
        }
        keyboard.Children.Add(new TextBlock{Text="自定义快捷键，例如 复制=CTRL+C;桌面=WIN+D",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,10,0,4)});
        var editor=new TextBox{Text=settings.Shortcuts,TextWrapping=TextWrapping.Wrap,MaxLength=2048};
        keyboard.Children.Add(editor);
        var save=new Button{Content="保存快捷键"};keyboard.Children.Add(save);
        save.Click+=(_,_)=>{
            try{
                var items=KeyboardShortcut.Parse(editor.Text);
                if(!Save(settings with {Shortcuts=editor.Text}))return;
                ReleaseInput();Render(items);SetStatus("已保存本机快捷键");
            }catch(ArgumentException e){SetStatus(e.Message);}
        };

        padRouter=new GamepadRouter(pad=>Send(pad.Message()),(key,down)=>{
            if(key.MouseButton!=0)mouseSources?.Set("pad",key.MouseButton,down);
            else keyboardSources?.Set("pad",key.VirtualKey,down);
        },(x,y,z)=>{
            if(x!=0||y!=0)Send(new{type="input.send",kind="MouseRelative",x,y});
            if(z!=0)Send(new{type="input.send",kind="Scroll",x=0,y=z});
        }){Speed=settings.Speed};
        var mode=new CheckBox{Content="手柄操作桌面",Margin=new Thickness(0,8,0,4)};
        GamepadTools.Children.Add(mode);
        mode.Click+=(_,_)=>{ReleaseInput();padRouter.SetMode(mode.IsChecked==true);};
        GamepadTools.Children.Add(new TextBlock{Text="左摇杆移动，右摇杆上下滚动，A / B 控制鼠标左 / 右键，X 回车，Y 空格，Start 退出，Back 切换焦点。",TextWrapping=TextWrapping.Wrap});
        var caption=new TextBlock{Text=$"手柄鼠标灵敏度 {settings.Speed:0.##}×"};
        GamepadTools.Children.Add(caption);
        var speed=new Slider{Minimum=.25,Maximum=4,TickFrequency=.25,IsSnapToTickEnabled=true,Value=settings.Speed,Margin=new Thickness(0,8,0,8)};
        GamepadTools.Children.Add(speed);
        speed.ValueChanged+=(_,_)=>{padRouter.Speed=(float)speed.Value;caption.Text=$"手柄鼠标灵敏度 {speed.Value:0.##}×";};
        speed.LostKeyboardFocus+=(_,_)=>Save(settings with {Speed=padRouter.Speed});
        speed.PreviewMouseLeftButtonUp+=(_,_)=>Save(settings with {Speed=padRouter.Speed});
        enableRumble=settings.Rumble;
        var rumble=new CheckBox{Content="所选手柄振动",IsChecked=enableRumble};
        GamepadTools.Children.Add(rumble);
        rumble.Click+=(_,_)=>{enableRumble=rumble.IsChecked==true;GamepadInput.Vibrate(0,0);Save(settings with {Rumble=enableRumble});};
        var mirror=new CheckBox{Content="镜像排列虚拟按键和摇杆",IsChecked=settings.Mirror,Margin=new Thickness(0,6,0,4)};
        GamepadTools.Children.Add(mirror);
        void LayoutPad()=>PadButtons.FlowDirection=StickButtons.FlowDirection=mirror.IsChecked==true?FlowDirection.RightToLeft:FlowDirection.LeftToRight;
        LayoutPad();
        mirror.Click+=(_,_)=>{ReleaseInput();LayoutPad();Save(settings with {Mirror=mirror.IsChecked==true});};
    }

    private void ResetPeripherals()
    {
        if(resettingPad)return;
        resettingPad=true;
        try {
            foreach(var cancel in holdCancellations)cancel();
            composer?.Cancel();refreshPending?.Invoke();padRouter?.Reset();lastPadTick=0;
            if(LeftTrigger!=null)LeftTrigger.Value=0;
            if(RightTrigger!=null)RightTrigger.Value=0;
        }finally{resettingPad=false;}
    }

    private void PollPeripherals()
    {
        if(padRouter==null)return;
        if(AllowInput&&GamepadInput.TryRead(out var state)){
            if(!padConnected||state.Packet!=previousPad){
                previousPad=state.Packet;var pad=state.Pad;
                padRouter.Physical(new(pad.Buttons,pad.LeftX,pad.LeftY,pad.RightX,pad.RightY,pad.LeftTrigger,pad.RightTrigger));
            }
            padConnected=true;
        }else if(padConnected){
            padConnected=false;padRouter.Physical(default);GamepadInput.Vibrate(0,0);
        }
        long now=Environment.TickCount64;
        if(AllowInput&&padRouter.Moving&&lastPadTick!=0)padRouter.Advance((int)Math.Clamp(now-lastPadTick,0,50));
        lastPadTick=now;
    }
}
