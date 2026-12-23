using Android.App;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private ShortcutEditor quick=null!;
    private void BuildShortcuts(LinearLayout panel)
    {
        var body=ui.Column();body.Visibility=ViewStates.Gone;
        panel.AddView(ui.Button("快捷应用与辅助唤醒",()=>body.Visibility=body.Visibility==ViewStates.Visible?ViewStates.Gone:ViewStates.Visible));
        panel.AddView(body);
        var entry=ui.Button("当前设备的快捷操作",()=>{
            ShowWorkspace();tools.Visibility=ViewStates.Visible;ShowTool("device");body.Visibility=ViewStates.Visible;
            body.Post(()=>body.RequestRectangleOnScreen(new global::Android.Graphics.Rect(0,0,body.Width,ui.Dp(160)),false));
        });
        home.AddView(entry);
        var hint=ui.Text("");body.AddView(hint);
        var commands=ui.Column();body.AddView(commands);
        var selected=ui.Column();body.AddView(selected);
        var searchArea=ui.Column();body.AddView(searchArea);
        var search=ui.Field(searchArea,"搜索可添加目标");
        var results=ui.Column();searchArea.AddView(results);
        void Add(LinearLayout parent,string label,Action click,bool enabled=true)
        {
            var b=ui.Button(label,click);b.Enabled=enabled;
            if(parent.Orientation==Orientation.Horizontal)parent.AddView(b,new LinearLayout.LayoutParams(0,-2,1));else parent.AddView(b);
        }
        void Confirm(string prompt,Action accept)
        {
            var current=session;
            using var dialog=new AlertDialog.Builder(this);dialog.SetTitle("当前设备");dialog.SetMessage(prompt);
            dialog.SetNegativeButton("取消",(_,_)=>{});
            dialog.SetPositiveButton("确定",(_,_)=>{if(current!=null&&current==session&&foreground)accept();});
#if VD_TEST_PROFILE
            if(idleTest&&cardProbe!=null){probeQuickDialog=dialog.Show();return;}
#endif
            dialog.Show();
        }
        void Start(QuickChoice item)=>Confirm(item.Kind=="wake"?"由当前宿主发出唤醒包给「"+item.Title+"」？":"在当前宿主启动「"+item.Title+"」？",()=>quick.Start(item));
        void Results()
        {
            results.RemoveAllViews();
            foreach(var item in quick.Search(search.Text??""))Add(results,"添加 "+item.Label,()=>quick.Change(item.Id,int.MaxValue),quick.CanEdit);
            if(quick.Editing&&results.ChildCount==0)results.AddView(ui.Text("没有匹配的可添加目标"));
        }
        void Render()
        {
            selected.RemoveAllViews();commands.RemoveAllViews();
            entry.Visibility=quick.Enabled?ViewStates.Visible:ViewStates.Gone;
            hint.Text=quick.Hint;
            searchArea.Visibility=quick.Editing?ViewStates.Visible:ViewStates.Gone;
            if(quick.Enabled){
                if(quick.Editing){
                    Add(commands,"保存顺序",quick.Save,quick.CanSave);
                    Add(commands,"放弃编辑",()=>{if(quick.Dirty)Confirm("放弃未保存的快捷列表更改？",quick.Discard);else quick.Discard();},!quick.Waiting);
                }else{
                    Add(commands,"编辑快捷列表",quick.Edit,quick.CanEdit);
                    Add(commands,"刷新快捷目标",quick.Discard,!quick.Waiting);
                }
            }
            var items=quick.Selected;
            for(int index=0;index<items.Length;index++){
                var item=items[index];int position=index;
                if(!quick.Editing){Add(selected,item.Label,()=>Start(item),item.Available&&!quick.Waiting);continue;}
                selected.AddView(ui.Text(item.Label));
                var row=ui.Row();selected.AddView(row);
                Add(row,"上移",()=>quick.Change(item.Id,position-1),position>0&&quick.CanEdit);
                Add(row,"下移",()=>quick.Change(item.Id,position+1),position+1<items.Length&&quick.CanEdit);
                Add(row,"移除",()=>quick.Change(item.Id,-1),quick.CanEdit);
            }
            if(!quick.Editing)search.Text="";
            Results();
        }
        quick=new ShortcutEditor(Send,Render);
        search.TextChanged+=(_,_)=>Results();quick.Reset(false);
    }
}
