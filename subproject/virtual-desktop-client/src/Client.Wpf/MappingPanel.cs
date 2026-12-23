using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;
using Microsoft.Win32;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>原画面仍由 D3D 子窗口呈现，透明弹出层仅负责可命中的按键和编辑手柄。</summary>
internal sealed partial class MappingPanel
{
    private readonly Window owner;
    private readonly FrameworkElement target;
    private readonly Popup overlay;
    private readonly Canvas canvas=new(){ClipToBounds=true,Focusable=false};
    private readonly CheckBox enabled=new(){Content="显示按键映射"};
    private readonly TextBox search=new(){ToolTip="按名称搜索方案"};
    private readonly ComboBox category=new(){ItemsSource=new[]{"全部方案","本地方案","导入方案"},SelectedIndex=0},entries=new();
    private readonly StackPanel editor=new(){Visibility=Visibility.Collapsed};
    private readonly TextBlock hint=new(){TextWrapping=TextWrapping.Wrap};
    private readonly DispatcherTimer timer=new(){Interval=TimeSpan.FromMilliseconds(16)};
    private readonly MappingRuntime runtime;
    private readonly Func<bool> canInput;
    private readonly Action releaseAll;
    private readonly Action<string> report;
    private readonly string path;
    private MappingLibrary library=MappingLibrary.Initial(MappingScheme.Empty());
    private MappingScheme? draft;
    private MappingLibrary? editLibrary;
    internal bool IsEditing=>draft!=null;
    private bool hiddenForMouse;
    internal bool Enabled=>enabled.IsChecked==true&&!hiddenForMouse;
    internal void MouseVisibility(bool hide)
    {
        hiddenForMouse=hide&&!IsEditing;
        Release();Sync();
    }
    internal bool PinchZoom=>!Enabled||Scheme.PinchZoom;
    internal Action? TouchFeedback {get;set;}
    internal Action? StateChanged {get;set;}
    private bool readable,enabledBefore,hiddenBefore;
    private string? selected;
    private int dragging=-1;
    internal bool RightMode=>runtime.RightMode;
    private MappingScheme Scheme=>draft??library.Current.Scheme;
    internal MappingPanel(Window owner,FrameworkElement target,Panel tools,string path,
        Action<MappingKey,bool> emit,Action<int,int> motion,Action<string,bool> local,
        Func<bool> canInput,Action releaseAll,Action<string> report)
    {
        this.owner=owner;this.target=target;this.path=path;this.canInput=canInput;this.releaseAll=releaseAll;this.report=report;
        runtime=new MappingRuntime(emit,motion,local);
        overlay=new Popup{AllowsTransparency=true,StaysOpen=true,Placement=PlacementMode.Relative,PlacementTarget=target,Child=canvas,Focusable=false};
        // 绑定到窗口生命周期，避免切换到其他应用时仍挡住桌面。
        owner.Activated+=(_,_)=>Sync();
        owner.Deactivated+=(_,_)=>{Release();overlay.IsOpen=false;};
        owner.Closed+=(_,_)=>{Release();overlay.IsOpen=false;};
        owner.LocationChanged+=(_,_)=>Sync();
        target.SizeChanged+=(_,_)=>{Release();Sync();};
        target.IsVisibleChanged+=(_,_)=>{if(!target.IsVisible)Release();Sync();};
        enabled.Click+=(_,_)=>{releaseAll();MouseVisibility(false);};
        timer.Tick+=(_,_)=>{
            if(!canInput()){Release();return;}
            runtime.Advance();if(!runtime.HasTimers)timer.Stop();Draw();
        };
        canvas.MouseLeftButtonDown+=(_,e)=>{
            if(e.StylusDevice==null&&Down(0,e.GetPosition(canvas))){e.Handled=true;canvas.CaptureMouse();}
        };
        canvas.MouseMove+=(_,e)=>{if(e.StylusDevice==null&&canvas.IsMouseCaptured)Move(0,e.GetPosition(canvas));};
        canvas.MouseLeftButtonUp+=(_,e)=>{if(canvas.IsMouseCaptured){Up(0);canvas.ReleaseMouseCapture();e.Handled=true;}};
        canvas.LostMouseCapture+=(_,_)=>Up(0);
        canvas.TouchDown+=(_,e)=>{if(Down(e.TouchDevice.Id+1,e.GetTouchPoint(canvas).Position)){canvas.CaptureTouch(e.TouchDevice);e.Handled=true;}};
        canvas.TouchMove+=(_,e)=>{Move(e.TouchDevice.Id+1,e.GetTouchPoint(canvas).Position);e.Handled=true;};
        canvas.TouchUp+=(_,e)=>{Up(e.TouchDevice.Id+1);canvas.ReleaseTouchCapture(e.TouchDevice);e.Handled=true;};
        canvas.LostTouchCapture+=(_,e)=>Up(e.TouchDevice.Id+1);
        Build(tools);
        try {library=MappingLibrary.Load(path);readable=true;Apply();}
        catch(Exception){hint.Text="无法读取映射方案库，已保护原文件";enabled.IsEnabled=false;}
    }
    private void Build(Panel tools)
    {
        var panel=new StackPanel{Margin=new Thickness(0,6,0,12)};
        tools.Children.Insert(Math.Min(2,tools.Children.Count),panel);
        panel.Children.Add(enabled);panel.Children.Add(hint);
        panel.Children.Add(category);panel.Children.Add(new TextBlock{Text="方案搜索"});panel.Children.Add(search);panel.Children.Add(entries);
        search.TextChanged+=(_,_)=>Refresh();category.SelectionChanged+=(_,_)=>Refresh();
        var toolbar=new WrapPanel();panel.Children.Add(toolbar);
        void Command(string text,Action run)=>Add(toolbar,text,()=>{if(draft!=null)throw new InvalidOperationException("请先保存或取消当前编辑");run();});
        Command("预览",Preview);
        Command("应用",()=>{Save(library.Select(Picked.Id));enabled.IsChecked=true;Sync();});
        Command("新建",()=>EnterName("新建方案","",n=>BeginEdit(library.Add(n,MappingScheme.Empty())),"开始编辑"));
        Command("编辑",()=>BeginEdit(library.Select(Picked.Id)));
        Command("复制",()=>{var item=Picked;EnterName("复制方案",item.Name+" 副本",n=>Save(library.Add(n,item.Scheme)));});
        Command("重命名",()=>{var item=Picked;EnterName("重命名",item.Name,n=>Save(library.Rename(item.Id,n)));});
        Command("删除",()=>{var item=Picked;if(Confirm("删除「"+item.Name+"」？"))Save(library.Delete(item.Id));});
        Command("导入",Import);Command("导出",Export);
        panel.Children.Add(editor);BuildEditor();
    }
    private void Add(Panel row,string text,Action run)
    {
        var button=new Button{Content=text,Padding=new Thickness(9,5,9,5),Margin=new Thickness(1)};
        button.Click+=(_,_)=>Guard(run);row.Children.Add(button);
    }
    private void Guard(Action run)
    {
        try {run();}
        catch(Exception error) when(error is ArgumentException or InvalidOperationException or InvalidDataException){hint.Text=error.Message;report(error.Message);}
        catch(Exception){hint.Text="映射操作未完成，请检查文件、大小或读写权限";report(hint.Text);}
    }
    private bool Confirm(string text)=>MessageBox.Show(owner,text,"按键映射",MessageBoxButton.YesNo,MessageBoxImage.Question)==MessageBoxResult.Yes;
    private MappingEntry Picked=>entries.SelectedItem as MappingEntry??throw new InvalidOperationException("请选择一个方案");
    private void Refresh()
    {
        bool? imported=category.SelectedIndex switch {1=>false,2=>true,_=>null};
        var visible=library.Find(search.Text,imported).ToArray();
        entries.DisplayMemberPath="Name";entries.ItemsSource=visible;
        entries.SelectedItem=visible.FirstOrDefault(e=>e.Id==library.Selected)??visible.FirstOrDefault();
        hint.Text=visible.Length==0?"没有匹配方案":"当前方案 · "+library.Current.Name;
    }
    private void Save(MappingLibrary next)
    {
        if(!readable)throw new InvalidDataException("原方案库损坏，已阻止覆盖");
        next.Save(path);releaseAll();
        bool removed=!next.CanKeepEnabled(library);
        if(removed)enabled.IsChecked=false;
        library=next;search.Text="";category.SelectedIndex=0;Apply();
        if(removed)report("已删除当前方案，映射已关闭。如需使用其他方案，请重新启用");
    }
    private void Apply(){runtime.SetScheme(library.Current.Scheme);Refresh();Sync();}
    private void EnterName(string title,string value,Action<string> accept,string button="保存")
    {
        var dialog=new Window{Owner=owner,Title=title,Width=350,SizeToContent=SizeToContent.Height,WindowStartupLocation=WindowStartupLocation.CenterOwner,ResizeMode=ResizeMode.NoResize};
        var stack=new StackPanel{Margin=new Thickness(16)};dialog.Content=stack;
        var input=new TextBox{Text=value,MaxLength=32};
        stack.Children.Add(input);var ok=new Button{Content=button,IsDefault=true,Margin=new Thickness(0,8,0,0)};stack.Children.Add(ok);
        ok.Click+=(_,_)=>dialog.DialogResult=true;
        dialog.Loaded+=(_,_)=>{input.Focus();input.SelectAll();};
        if(dialog.ShowDialog()==true)accept(input.Text);
    }
    private void Preview()
    {
        var item=Picked;
        string Summary(MappingControl c)=>c.Caption+" · "+c.Kind+" · "+c.Mode+"  "+string.Join("+",c.Keys.Select(k=>k.Label))+
            (c.Steps.Length==0?"":"  "+StepText(c.Steps));
        var text=new TextBlock{Text=item.Scheme.Controls.Length==0?"空方案":string.Join("\n",item.Scheme.Controls.Select(Summary)),TextWrapping=TextWrapping.Wrap,Margin=new Thickness(16)};
        var dialog=new Window{Owner=owner,Title="预览 · "+item.Name,Width=510,Height=370,WindowStartupLocation=WindowStartupLocation.CenterOwner,
            Content=new ScrollViewer{Content=text,VerticalScrollBarVisibility=ScrollBarVisibility.Auto}};
        dialog.ShowDialog();
    }
    private void Import()
    {
        var dialog=new OpenFileDialog{Filter="映射方案 (*.json)|*.json"};
        if(dialog.ShowDialog(owner)!=true)return;
        if(!File.Exists(dialog.FileName))throw new InvalidDataException("映射文件不存在");
        var scheme=MappingStore.Load(dialog.FileName);
        EnterName("导入方案","",n=>Save(library.Add(n,scheme,true)));
    }
    private void Export()
    {
        var item=Picked;
        var dialog=new SaveFileDialog{FileName="virtual-desktop-mapping.json",Filter="映射方案 (*.json)|*.json",OverwritePrompt=true};
        if(dialog.ShowDialog(owner)!=true)return;
        if(string.Equals(System.IO.Path.GetFullPath(dialog.FileName),System.IO.Path.GetFullPath(path),StringComparison.OrdinalIgnoreCase))throw new InvalidDataException("不能覆盖方案库");
        MappingStore.Save(dialog.FileName,item.Scheme);
    }
    private void Sync()
    {
        bool show=(Enabled||IsEditing)&&target.IsVisible&&owner.IsActive&&target.ActualWidth>1&&target.ActualHeight>1;
        if(!show){overlay.IsOpen=false;StateChanged?.Invoke();return;}
        canvas.Width=target.ActualWidth;canvas.Height=target.ActualHeight;
        overlay.IsOpen=true;
        // Popup 不自动跟随顶级窗口移动，位置发生变化时重新请求布局。
        overlay.HorizontalOffset=.01;overlay.HorizontalOffset=0;StateChanged?.Invoke();
        Draw();
    }
    private float Width=>(float)canvas.Width;
    private float Height=>(float)canvas.Height;
    private void Draw()
    {
        if(!overlay.IsOpen||!double.IsFinite(canvas.Width)||!double.IsFinite(canvas.Height))return;
        canvas.Children.Clear();
        var background=new SolidColorBrush(Color.FromArgb(1,0,0,0));
        canvas.Background=draft!=null||runtime.BlockBackground?background:null;
        if(draft==null&&runtime.CaptureLeft){
            canvas.Children.Add(new Rectangle{Width=Width/2,Height=Height,Fill=background});
        }
        foreach(var (area,thumb) in runtime.Display(Width,Height,draft!=null)){
            var control=area.Control;
            bool active=draft!=null?control.Id==selected:runtime.IsActive(control.Id);
            var circle=new Border{Width=2*area.Radius,Height=2*area.Radius,CornerRadius=new CornerRadius(area.Radius),
                IsHitTestVisible=draft!=null||control.Kind!="freeStick",
                BorderBrush=Brushes.White,BorderThickness=new Thickness(active?3:1),Opacity=draft==null?Scheme.Opacity*control.Opacity:1,
                Background=new SolidColorBrush(active?Color.FromArgb(210,23,101,195):Color.FromArgb(155,25,35,54)),
                Child=new Viewbox{Margin=new Thickness(area.Radius*.2),Child=new TextBlock{Text=control.Caption,Foreground=Brushes.White}}};
            Canvas.SetLeft(circle,area.X-area.Radius);Canvas.SetTop(circle,area.Y-area.Radius);
            canvas.Children.Add(circle);
            if(thumb is {} at){
                double r=area.Radius*.24;
                var knob=new Ellipse{Width=r*2,Height=r*2,Fill=Brushes.LightCyan,Opacity=.8*circle.Opacity,IsHitTestVisible=false};
                Canvas.SetLeft(knob,at.X-r);Canvas.SetTop(knob,at.Y-r);canvas.Children.Add(knob);
            }
        }
    }
    private bool Down(int id,Point point)
    {
        if(draft!=null){
            if(dragging>=0)return false;
            dragging=id;SelectControl(runtime.Layout(Width,Height,true).LastOrDefault(a=>a.Contains((float)point.X,(float)point.Y)).Control);
            return true;
        }
        if(!canInput()||!runtime.Down(id,(float)point.X/Width,(float)point.Y/Height,Width,Height))return false;
        if(id>0&&Scheme.Haptic)TouchFeedback?.Invoke();
        if(runtime.HasTimers)timer.Start();Draw();return true;
    }
    private void Move(int id,Point point)
    {
        float x=Math.Clamp((float)point.X/Width,0,1),y=Math.Clamp((float)point.Y/Height,0,1);
        if(draft!=null){
            if(id!=dragging||selected==null)return;
            Update(draft with {Controls=draft.Controls.Select(c=>c.Id==selected?c with {X=x,Y=y}:c).ToArray()});
            return;
        }
        if(canInput()){runtime.Move(id,x,y,Width,Height);Draw();}else Release();
    }
    private void Up(int id){if(dragging==id)dragging=-1;runtime.Up(id);Draw();}
    internal void Release()
    {
        timer.Stop();dragging=-1;runtime.ReleaseAll();
        if(canvas.IsMouseCaptured)canvas.ReleaseMouseCapture();
        canvas.ReleaseAllTouchCaptures();Draw();
    }
}
