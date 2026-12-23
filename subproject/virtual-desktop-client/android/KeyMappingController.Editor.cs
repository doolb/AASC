using Android.Graphics;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

internal sealed partial class KeyMappingController
{
    private Spinner Choice(LinearLayout body,string title,string[] labels,int index=0)
    {
        body.AddView(ui.Text(title,12,"#66758C"));
        var input=new Spinner(owner);
        input.Adapter=new ArrayAdapter<string>(owner,global::Android.Resource.Layout.SimpleSpinnerDropDownItem,labels);
        body.AddView(input);input.SetSelection(Math.Max(0,index));return input;
    }
    private Switch Flag(LinearLayout body,string title,bool value)
    {
        var flag=new Switch(owner){Text=title,Checked=value};flag.SetTextColor(Color.ParseColor(ClientUi.Ink));body.AddView(flag);return flag;
    }
    private Func<float> Factor(LinearLayout body,string title,float value,int min=10,int max=1000,int ratio=100)
    {
        var text=ui.Text("",13);body.AddView(text);
        var seek=new SeekBar(owner){Max=max-min,Progress=Math.Clamp((int)Math.Round(value*ratio),min,max)-min};
        float Read()=>(seek.Progress+min)/(float)ratio;
        void Update()=>text.Text=$"{title}  {Read():0.###}";
        seek.ProgressChanged+=(_,_)=>Update();body.AddView(seek);Update();return Read;
    }
    private void Resize(float delta)=>view.UpdateSelected(c=>c with {Radius=Math.Clamp(c.Radius+delta,MappingControl.MinRadius,MappingControl.MaxRadius)});
    private void PickControl()
    {
        var items=view.Scheme.Controls;
        if(items.Length==0)throw new InvalidOperationException("还没有控件");
        Menu("选中控件",items.Select((c,i)=>$"{i+1} · {c.Caption}").ToArray(),i=>view.Select(items[i].Id));
    }
    private void AddControl()
    {
        Menu("添加输入控件",["键鼠组合","固定行走摇杆","自由摇杆 · 左半屏","方向轮盘","双向滚轮","3D 视角区域","宏"],index=>{
            switch(index){
                case 0:ButtonEditor(null);break;
                case 1:view.Add("stick",MappingKeys.Parse("W+A+S+D"));break;
                case 2:view.Add("freeStick",MappingKeys.Parse("W+A+S+D"));break;
                case 3:view.Add("stick",MappingKeys.Parse("UP+LEFT+DOWN+RIGHT"));break;
                case 4:view.Add("wheel",[]);break;
                case 5:view.Add("view",[]);break;
                case 6:MacroEditor(null);break;
            }
        });
    }
    private void AddHelper()
    {
        string[] kinds=["list","radial","show","zoom","right","keyboard"];
        Menu("添加辅助控件",["列表功能夹","轮盘功能夹","显隐映射","按住临时放大","按住左键转右键","系统键盘"],i=>view.Add(kinds[i],[]));
    }
    private void ButtonEditor(MappingControl? selected)
    {
        var body=ui.Column();
        var text=ui.Field(body,"按顺序输入 1–4 键，用 + 连接",selected==null?"":string.Join("+",selected.Keys.Select(k=>k.Label)));
        string[] modes=["hold","tap","toggle","drag"];
        var mode=Choice(body,"触发方式",["按住","单击","锁定或解除","按住并移动鼠标"],Array.IndexOf(modes,selected?.Mode));
        string[] keyboard=Enumerable.Range(65,26).Select(i=>((char)i).ToString()).Concat(Enumerable.Range(0,10).Select(i=>i.ToString())).ToArray();
        string[] special=["CTRL","ALT","SHIFT","WIN","TAB","ENTER","SPACE","ESC","BACKSPACE","DELETE","UP","LEFT","DOWN","RIGHT","HOME","END","PGUP","PGDN","INSERT",..Enumerable.Range(1,12).Select(i=>"F"+i)];
        string[] mouse=["LMB","RMB","MMB","X1","X2","WHEELUP","WHEELDOWN"];
        void Pick(string label,string[] keys,string[]? titles=null)=>body.AddView(ui.Button(label,()=>Menu(label,titles??keys,i=>{
            string next=string.IsNullOrWhiteSpace(text.Text)?keys[i]:text.Text+"+"+keys[i];
            MappingKeys.Parse(next);text.Text=next;
        })));
        Pick("字母与数字",keyboard);Pick("修饰键与功能键",special);Pick("鼠标与滚轮",mouse,["左键","右键","中键","侧键 1","侧键 2","向上滚动","向下滚动"]);
        body.AddView(ui.Button("清空按键",()=>text.Text=""));
        Form("按键与组合",body,selected==null?"添加":"修改",()=>{
            var keys=MappingKeys.Parse(text.Text??"");
            string trigger=modes[mode.SelectedItemPosition];
            if(trigger=="toggle"&&keys.Any(k=>k.Wheel!=0))throw new InvalidDataException("滚轮不能使用锁定模式");
            if(selected==null)view.Add("button",keys);
            view.UpdateSelected(c=>c with {Keys=keys,Mode=trigger});view.Select(view.SelectedControl.Id);
        });
    }
    private void MacroEditor(MappingControl? selected)
    {
        var body=ui.Column();
        body.AddView(ui.Text("每步按下后自动逆序抬起，不保存孤立的按下或释放。用分号分步，@ 后填写按住毫秒数和等待毫秒数。最多 32 步、总长 30 秒。",13));
        string initial=selected==null?"CTRL+A@60/100;B@80/0":string.Join(";",selected.Steps.Select(s=>string.Join("+",s.Keys.Select(k=>k.Label))+"@"+s.HoldMs+"/"+s.PauseMs));
        var source=ui.Field(body,"按键@按住/等待",initial);source.SetSingleLine(false);source.SetMinLines(3);
        Form("编辑宏",body,"确定",()=>{
            var steps=MappingKeys.ParseSteps(source.Text??"");
            if(selected==null)view.Add("macro",[],steps);
            else view.UpdateSelected(c=>c with {Steps=steps});
        });
    }
    // 自由摇杆占用左半屏的空白位置，不能同时隶属于功能夹。更新时仍由共享校验拒绝重复摇杆。
    private static MappingControl StickBinding(MappingControl control,bool free,string directions)=>control with {
        Kind=free?"freeStick":"stick",Keys=MappingKeys.Parse(directions),Group=free?"":control.Group
    };
    private void Properties()
    {
        var selected=view.SelectedControl;
        var body=ui.Column();var name=ui.Field(body,"标签（留空自动生成）",selected.Title);
        var size=Factor(body,"半径占短边比例",selected.Radius,25,250,1000);
        var opacity=Factor(body,"不透明度",selected.Opacity,10,100);
        Func<float> sx=()=>selected.SensitivityX,sy=()=>selected.SensitivityY;
        if(selected.Kind is "view" or "button")sx=Factor(body,"水平灵敏度",selected.SensitivityX);
        if(selected.Kind is "view" or "button" or "wheel")sy=Factor(body,"垂直灵敏度",selected.SensitivityY);
        EditText? stick=null;
        Switch? free=null;
        if(selected.Kind is "stick" or "freeStick"){
            free=Flag(body,"自由摇杆 · 左半屏空白处触发，独立显示",selected.Kind=="freeStick");
            stick=ui.Field(body,"方向按键（上+左+下+右）",string.Join("+",selected.Keys.Select(k=>k.Label)));
        }
        var folders=view.Scheme.Controls.Where(c=>c.IsFolder).ToArray();
        string[] groups=["",..folders.Select(c=>c.Id)];
        Spinner? group=null;
        if(folders.Length>0&&!selected.IsFolder&&selected.Kind!="show"){
            group=Choice(body,"所属功能夹",["独立显示",..folders.Select((c,i)=>$"{i+1} · {c.Caption}")],Array.IndexOf(groups,selected.Group));
            if(free!=null){
                group.Enabled=!free.Checked;
                free.CheckedChange+=(_,e)=>group.Enabled=!e.IsChecked;
            }
        }
        if(selected.IsFolder)body.AddView(ui.Text("在其他控件属性中加入此功能夹，最多 8 个。移出或删除功能夹会恢复原坐标。",12));
        var rebind=selected.Kind is "macro" or "button"?Flag(body,"应用后继续修改按键或宏",false):null;
        Form("控件属性",body,"应用",()=>{
            view.UpdateSelected(c=>{
                var next=c with {Title=name.Text?.Trim()??"",Radius=size(),Opacity=opacity(),SensitivityX=sx(),SensitivityY=sy(),
                    Group=group==null?"":groups[group.SelectedItemPosition]};
                return stick==null?next:StickBinding(next,free!.Checked,stick.Text??"");
            });
            view.Select(selected.Id);
            if(rebind?.Checked!=true)return;
            if(selected.Kind=="macro")MacroEditor(view.SelectedControl);else ButtonEditor(view.SelectedControl);
        });
    }
    private void GlobalOptions()
    {
        var body=ui.Column();var scheme=view.Scheme;
        var opacity=Factor(body,"整体不透明度",scheme.Opacity,10,100);
        var scale=Factor(body,"控件倍率",scheme.Scale,50,200);
        var x=Factor(body,"视角水平倍率",scheme.ViewX);var y=Factor(body,"视角垂直倍率",scheme.ViewY);
        var block=Flag(body,"屏蔽未映射区域的点击",scheme.BlockOutside);
        var pinch=Flag(body,"允许画面双指缩放",scheme.PinchZoom);
        var haptic=Flag(body,"触摸反馈",scheme.Haptic);
        Form("方案全局设置",body,"应用",()=>view.SetScheme(scheme with {Version=2,Opacity=opacity(),Scale=scale(),ViewX=x(),ViewY=y(),
            BlockOutside=block.Checked,PinchZoom=pinch.Checked,Haptic=haptic.Checked}));
    }
}
