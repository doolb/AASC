using Android.App;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>管理本地编辑事务和画面叠加层，不保存连接凭据。</summary>
internal sealed class KeyMappingController
{
    private readonly Activity owner;
    private readonly KeyMappingView view;
    private readonly Switch enabled;
    private readonly LinearLayout editing;
    private readonly string path;
    private readonly Action releaseExisting;
    private readonly Action<string> report;
    internal bool IsEditing=>view.Editing;

    internal KeyMappingController(Activity owner,NativeUi ui,FrameLayout picture,LinearLayout panel,Action<MappingKey,bool> emit,Func<bool> canInput,Action releaseExisting,Action<string> report)
    {
        this.owner=owner;this.releaseExisting=releaseExisting;this.report=report;
        path=Path.Combine(owner.FilesDir!.AbsolutePath,"key-mapping.json");
        view=new KeyMappingView(owner,emit,canInput){Visibility=ViewStates.Gone};picture.AddView(view,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));
        try{view.SetScheme(MappingStore.Load(path));}catch(Exception){view.SetScheme(MappingScheme.Empty());report("映射方案无法读取，请编辑后重新保存");}
        enabled=new Switch(owner){Text="启用按键映射"};panel.AddView(enabled);
        enabled.CheckedChange+=(_,e)=>{if(!e.IsChecked)view.ReleaseAll();view.Visibility=e.IsChecked?ViewStates.Visible:ViewStates.Gone;};
        panel.AddView(ui.Button("编辑按键映射",BeginEdit));editing=ui.Column();editing.Visibility=ViewStates.Gone;panel.AddView(editing);
        editing.AddView(ui.Text("拖动控件可调整位置；点选后可缩放或删除。",12,"#66758C"));
        editing.AddView(ui.Button("添加单键 / 组合键",AddButton));
        editing.AddView(ui.Button("添加方向摇杆（WASD）",()=>Perform(view.AddStick)));
        editing.AddView(ui.Button("放大选中控件",()=>Perform(()=>view.ResizeSelected(.01f))));
        editing.AddView(ui.Button("缩小选中控件",()=>Perform(()=>view.ResizeSelected(-.01f))));
        editing.AddView(ui.Button("删除选中控件",()=>Perform(view.DeleteSelected)));
        editing.AddView(ui.Button("保存映射",()=>Perform(()=>{view.Save(path);EndEdit();report("映射方案已保存");})));
        editing.AddView(ui.Button("取消编辑",CancelEdit));
    }
    private void BeginEdit()
    {
        releaseExisting();view.BeginEdit();enabled.Checked=true;enabled.Enabled=false;editing.Visibility=ViewStates.Visible;report("拖动或添加映射控件");
    }
    internal void CancelEdit(){if(!view.Editing)return;view.CancelEdit();EndEdit();report("已取消映射编辑");}
    private void EndEdit(){editing.Visibility=ViewStates.Gone;enabled.Enabled=true;}
    internal void ReleaseAll()=>view.ReleaseAll();
    internal void Reload(){if(view.Editing)return;try{view.SetScheme(MappingStore.Load(path));}catch(Exception){report("映射方案无法读取，请检查或重新编辑");}}
    private void Perform(Action action){try{action();}catch(Exception error){report(error.GetBaseException().Message);}}
    private void AddButton()
    {
        var input=new EditText(owner){Hint="例如 W 或 CTRL+A"};input.SetSingleLine(true);
        using var dialog=new AlertDialog.Builder(owner);dialog.SetTitle("添加单键或组合键");dialog.SetMessage("支持字母、数字、SPACE、CTRL、SHIFT、ALT、TAB、ESC、ENTER 和方向键；组合用 + 分隔，最多 4 键。");
        dialog.SetView(input);dialog.SetNegativeButton("取消",(_,_)=>{});dialog.SetPositiveButton("添加",(_,_)=>Perform(()=>view.AddButton(input.Text??"")));dialog.Show();
    }
}
