using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

internal sealed partial class MappingPanel
{
    private static readonly string[] Kinds=["button","stick","freeStick","wheel","macro","view","show","zoom","right","keyboard","list","radial"];
    private static readonly string[] Modes=["hold","tap","toggle","drag"];
    private readonly ComboBox controls=new(),kind=new(),mode=new(),group=new();
    private readonly TextBox title=new(){MaxLength=24},keys=new(){Text="SPACE",TextWrapping=TextWrapping.Wrap};
    private readonly Slider radius=Range(.025,.25,.07),opacity=Range(.1,1,1),sx=Range(.1,10,1),sy=Range(.1,10,1);
    private readonly Slider scale=Range(.5,2,1),alpha=Range(.1,1,1),vx=Range(.1,10,1),vy=Range(.1,10,1);
    private readonly CheckBox pinch=new(){Content="允许画面双指缩放"},haptic=new(){Content="触摸反馈（需要支持振动的已选手柄）"};
    private readonly CheckBox block=new(){Content="屏蔽空白区域点击"};
    private bool refreshing;
    private static Slider Range(double min,double max,double value)=>new(){Minimum=min,Maximum=max,Value=value,AutoToolTipPlacement=System.Windows.Controls.Primitives.AutoToolTipPlacement.TopLeft,AutoToolTipPrecision=3};
    private static string StepText(MappingStep[] steps)=>string.Join(";",steps.Select(s=>string.Join("+",s.Keys.Select(k=>k.Label))+"@"+s.HoldMs+"/"+s.PauseMs));
    private void BuildEditor()
    {
        void Field(string label,Control item){
            editor.Children.Add(new TextBlock{Text=label,Margin=new Thickness(0,5,0,0),TextWrapping=TextWrapping.Wrap});
            editor.Children.Add(item);
        }
        kind.ItemsSource=new[]{"按键 / 键鼠组合","固定摇杆","左半屏自由摇杆","双向滚轮","宏","3D 视角","一键显隐","按住放大","按住左转右","文本输入","列表功能夹","轮盘功能夹"};
        mode.ItemsSource=new[]{"按住","单击","锁定","按住移动"};
        kind.SelectedIndex=mode.SelectedIndex=0;
        Field("选中控件，或在画面上拖动调整位置",controls);
        controls.SelectionChanged+=(_,_)=>{
            if(!refreshing&&draft!=null&&controls.SelectedIndex>=0)SelectControl(draft.Controls[controls.SelectedIndex]);
        };
        Field("控件类型",kind);Field("标签",title);
        Field("组合示例 CTRL+LMB，鼠标可用 LMB、RMB、MMB、X1、X2、WHEELUP、WHEELDOWN。方向按上左下右输入。宏自动抬起，示例 A@50/100;B@80/0",keys);
        Field("按键模式",mode);Field("所属功能夹",group);
        Field("大小",radius);Field("不透明度",opacity);Field("水平灵敏度",sx);Field("垂直灵敏度",sy);
        var row=new WrapPanel();editor.Children.Add(row);
        Add(row,"添加",()=>EditControl(true));Add(row,"更新选中",()=>EditControl(false));Add(row,"移除选中",Remove);
        Add(row,"清空",()=>{if(Confirm("清空本次编辑的全部控件？")){Update(Scheme with {Controls=[]});SelectControl(null);}});
        Field("全局缩放",scale);Field("全局不透明度",alpha);Field("视角水平倍率",vx);Field("视角垂直倍率",vy);
        editor.Children.Add(block);editor.Children.Add(pinch);editor.Children.Add(haptic);
        var finish=new WrapPanel();editor.Children.Add(finish);
        Add(finish,"保存并启用",()=>{
            var next=Scheme with {Scale=(float)scale.Value,Opacity=(float)alpha.Value,ViewX=(float)vx.Value,ViewY=(float)vy.Value,BlockOutside=block.IsChecked==true,PinchZoom=pinch.IsChecked==true,Haptic=haptic.IsChecked==true};
            if(editLibrary==null)throw new InvalidOperationException("请先进入编辑");
            Save(editLibrary.Edit(next));EndEdit(true);
        });
        Add(finish,"取消编辑",()=>EndEdit(false));
    }
    private void BeginEdit(MappingLibrary candidate)
    {
        if(!readable)throw new InvalidDataException("请先恢复损坏的方案库");
        // 候选方案仅用于编辑和命中测试，取消时从已提交的库重绘。
        enabledBefore=enabled.IsChecked==true;hiddenBefore=hiddenForMouse;
        releaseAll();hiddenForMouse=false;editLibrary=candidate;draft=candidate.Current.Scheme;
        runtime.SetScheme(draft);
        scale.Value=draft.Scale;alpha.Value=draft.Opacity;block.IsChecked=draft.BlockOutside;pinch.IsChecked=draft.PinchZoom;haptic.IsChecked=draft.Haptic;vx.Value=draft.ViewX;vy.Value=draft.ViewY;
        editor.Visibility=Visibility.Visible;enabled.IsEnabled=false;enabled.IsChecked=true;
        SelectControl(null);Sync();
        hint.Text="正在编辑「"+candidate.Current.Name+"」，控件改动请点更新选中，再保存方案。";
    }
    private void EndEdit(bool saved)
    {
        draft=null;editLibrary=null;selected=null;editor.Visibility=Visibility.Collapsed;enabled.IsEnabled=true;
        hiddenForMouse=!saved&&hiddenBefore;enabled.IsChecked=saved||enabledBefore;
        Apply();
    }
    private void SelectControl(MappingControl? c)
    {
        selected=c?.Id;
        refreshing=true;
        try {
            controls.ItemsSource=Scheme.Controls.Select((a,i)=>$"{i+1} · {a.Caption}").ToArray();
            controls.SelectedIndex=Array.FindIndex(Scheme.Controls,a=>a.Id==selected);
            var folders=Scheme.Controls.Where(a=>a.IsFolder).ToArray();
            group.ItemsSource=new[]{"独立显示"}.Concat(folders.Select((a,i)=>$"{i+1} · {a.Caption}")).ToArray();
            group.SelectedIndex=Array.FindIndex(folders,a=>a.Id==c?.Group)+1;
            kind.SelectedIndex=c==null?0:Array.IndexOf(Kinds,c.Kind);
            mode.SelectedIndex=c==null?0:Array.IndexOf(Modes,c.Mode);
            title.Text=c?.Title??"";
            keys.Text=c==null?"SPACE":c.Kind=="macro"?StepText(c.Steps):string.Join("+",c.Keys.Select(k=>k.Label));
            radius.Value=c?.Radius??.07;opacity.Value=c?.Opacity??1;sx.Value=c?.SensitivityX??1;sy.Value=c?.SensitivityY??1;
        } finally{refreshing=false;}
        Draw();
    }
    private void Update(MappingScheme candidate)
    {
        var next=candidate with {Version=2};
        runtime.SetScheme(next);draft=next;Draw();
    }
    private void Remove()
    {
        if(selected==null)throw new InvalidOperationException("请先选中一个控件");
        var items=Scheme.Controls.Where(c=>c.Id!=selected).Select(c=>c.Group==selected?c with {Group=""}:c).ToArray();
        Update(Scheme with {Controls=items});SelectControl(null);
    }
    private void EditControl(bool create)
    {
        var old=create?null:Scheme.Controls.FirstOrDefault(c=>c.Id==selected);
        if(!create&&old==null)throw new InvalidOperationException("请先选中一个控件");
        var type=Kinds[kind.SelectedIndex];
        string id=old?.Id??Guid.NewGuid().ToString("N");
        var binding=type switch {
            "button"=>MappingKeys.Parse(keys.Text),
            "stick" or "freeStick"=>MappingKeys.Parse(keys.Text.Contains('+')?keys.Text:"W+A+S+D"),
            _=>Array.Empty<MappingKey>()
        };
        var folder=group.SelectedIndex>0?Scheme.Controls.Where(c=>c.IsFolder).ElementAt(group.SelectedIndex-1).Id:"";
        var item=new MappingControl(id,type,old?.X??.5f,old?.Y??.5f,(float)radius.Value,binding){
            Title=title.Text.Trim(),Mode=type=="button"?Modes[mode.SelectedIndex]:"hold",Group=folder,
            Opacity=(float)opacity.Value,SensitivityX=(float)sx.Value,SensitivityY=(float)sy.Value,
            Steps=type=="macro"?MappingKeys.ParseSteps(keys.Text):[]
        };
        MappingControl[] next=create?[..Scheme.Controls,item]:Scheme.Controls.Select(c=>c.Id==id?item:c).ToArray();
        if(!item.IsFolder&&old?.IsFolder==true)next=next.Select(c=>c.Group==id?c with {Group=""}:c).ToArray();
        Update(Scheme with {Controls=next});SelectControl(item);
    }
}
