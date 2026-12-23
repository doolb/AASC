using Android.App;
using Android.Content;
using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>本地方案管理、文件选择与编辑事务。导入方案需手动应用，切换前统一释放上一组输入。</summary>
internal sealed partial class KeyMappingController
{
    private const int ImportCode=6401,ExportCode=6402;
    private readonly Activity owner;
    private readonly NativeUi ui;
    private readonly KeyMappingView view;
    private readonly Switch enabled;
    private readonly LinearLayout editing;
    private readonly TextView current,selection;
    private string path;
    private readonly Action releaseExisting;
    private readonly Action<string> report;
    private MappingLibrary library=MappingLibrary.Initial(MappingScheme.Empty());
    private byte[]? exporting;
    private bool enabledBefore,hiddenBefore,readable;
    private MappingLibrary? editLibrary;
    internal bool IsEditing=>view.Editing;
    internal bool RightMode=>Enabled&&view.RightMode;
    internal bool PinchZoom=>!Enabled||view.Scheme.PinchZoom;
    private bool hiddenForMouse;
    internal bool Enabled=>enabled.Checked&&!hiddenForMouse;
    internal void MouseVisibility(bool hide)
    {
        hiddenForMouse=hide&&!view.Editing;
        view.ReleaseAll();
        view.Visibility=Enabled||view.Editing?ViewStates.Visible:ViewStates.Gone;
        Changed?.Invoke(Enabled);
    }
    internal Action<bool>? Changed {get;set;}

    internal KeyMappingController(Activity owner,NativeUi ui,FrameLayout picture,LinearLayout panel,Action<MappingKey,bool> emit,
        Func<bool> canInput,Action releaseExisting,Action<string> report,Action<int,int> motion,Action<string,bool> local)
    {
        this.owner=owner;this.ui=ui;this.releaseExisting=releaseExisting;this.report=report;
        path=System.IO.Path.Combine(owner.FilesDir!.AbsolutePath,"mapping-library.json");
        view=new KeyMappingView(owner,emit,canInput,motion,local){Visibility=ViewStates.Gone};
        picture.AddView(view,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));
        enabled=new Switch(owner){Text="启用按键映射"};enabled.SetTextColor(Color.ParseColor(ClientUi.Ink));panel.AddView(enabled);
        enabled.CheckedChange+=(_,e)=>{
            releaseExisting();
            hiddenForMouse=false;
            view.Visibility=e.IsChecked?ViewStates.Visible:ViewStates.Gone;
            Changed?.Invoke(e.IsChecked);
        };
        current=ui.Text("",13);panel.AddView(current);
        panel.AddView(ui.Button("管理方案 · 导入与分享",()=>Perform(Manage)));
        panel.AddView(ui.Button("编辑按键映射",()=>Perform(BeginEdit)));
        editing=ui.Column();editing.Visibility=ViewStates.Gone;panel.AddView(editing);
        selection=ui.Text("拖动控件调整位置，点选后可修改属性",12,"#66758C");editing.AddView(selection);
        view.SelectionChanged=()=>{try{selection.Text="已选中 "+view.SelectedControl.Caption;}catch(InvalidOperationException){selection.Text="请选择控件或添加新控件";}};
        void Tool(string name,Action run)=>editing.AddView(ui.Button(name,()=>Perform(run)));
        Tool("添加单键 / 组合键",()=>ButtonEditor(null));
        Tool("摇杆、鼠标、视角与宏",AddControl);
        Tool("添加功能夹或辅助键",AddHelper);
        Tool("从列表选中控件",PickControl);
        Tool("选中控件属性",Properties);
        Tool("放大选中控件",()=>Resize(.01f));
        Tool("缩小选中控件",()=>Resize(-.01f));
        Tool("删除选中控件",view.DeleteSelected);
        Tool("全局设置",GlobalOptions);
        Tool("清空控件",()=>Confirm("清空本次编辑的控件？取消编辑仍可恢复。",view.ClearControls));
        Tool("保存映射并启用",SaveEdit);
        Tool("取消编辑",CancelEdit);
        Reload();
    }
    internal void Reload()
    {
        if(view.Editing)return;
        try{library=MappingLibrary.Load(path);readable=true;Apply();}
        catch(Exception){readable=false;enabled.Checked=false;current.Text="方案库无法读取，原文件已保留";report(current.Text);}
    }
    private void ShowCurrent()=>current.Text=$"{library.Current.Name} · {library.Current.Scheme.Controls.Length} 个控件";
    private void Apply(){view.SetScheme(library.Current.Scheme);ShowCurrent();}
    private void Commit(MappingLibrary next)
    {
        if(!readable)throw new InvalidDataException("方案库无法读取，已阻止覆盖原文件");
        next.Save(path);
        // CheckedChange 会先释放旧输入并刷新可见性，避免同一次删除重复发送释放。
        bool removed=!next.CanKeepEnabled(library);
        if(removed&&enabled.Checked)enabled.Checked=false;
        else releaseExisting();
        library=next;Apply();
        if(removed)report("已删除当前方案，映射已关闭。如需使用其他方案，请重新启用");
    }
    // 候选库仅供编辑器使用，直至原子保存成功，当前库和磁盘都指向原来的方案。
    private void BeginNew(string name)=>BeginEdit(library.Add(name,MappingScheme.Empty()));
    private void BeginEdit()=>BeginEdit(library);
    private void BeginEdit(MappingLibrary candidate)
    {
        if(view.Editing)return;
        if(!readable)throw new InvalidDataException("请先恢复损坏的方案库");
        enabledBefore=enabled.Checked;hiddenBefore=hiddenForMouse;
        releaseExisting();MouseVisibility(false);view.BeginEdit();
        editLibrary=candidate;view.SetScheme(candidate.Current.Scheme);current.Text="正在编辑 · "+candidate.Current.Name;
        enabled.Checked=true;enabled.Enabled=false;editing.Visibility=ViewStates.Visible;view.Select(null);
        Changed?.Invoke(true);report("编辑期间不发送映射按键");
    }
    private void SaveEdit()
    {
        if(editLibrary==null||!view.Editing)throw new InvalidOperationException("请先进入编辑");
        Commit(editLibrary.Edit(view.Scheme));EndEdit(true);report("映射方案已保存并启用");
    }
    internal void CancelEdit(){if(!view.Editing)return;EndEdit(false);report("已取消映射编辑");}
    private void EndEdit(bool saved)
    {
        view.FinishEdit(saved);editLibrary=null;ShowCurrent();editing.Visibility=ViewStates.Gone;enabled.Enabled=true;
        enabled.Checked=saved||enabledBefore;MouseVisibility(!saved&&hiddenBefore);
    }
    internal void ReleaseAll()=>view.ReleaseAll();
    private void Perform(Action action)
    {
        try {action();}
        catch(Exception e) when(e is InvalidDataException or InvalidOperationException or ArgumentException){report(e.Message);}
        catch(Exception){report("方案操作失败，请检查可用空间或文件权限");}
    }
    // 在原生对话框真正显示后通知独立验收包。普通构建不实现此分部方法，不保留窗口引用。
    partial void DialogShown(AlertDialog dialog);
    private void ShowDialog(AlertDialog.Builder builder)
    {
        var shown=builder.Show()!;
        DialogShown(shown);
    }
    private void Confirm(string text,Action accepted)
    {
        using var dialog=new AlertDialog.Builder(owner);
        dialog.SetMessage(text);dialog.SetNegativeButton("取消",(_,_)=>{});dialog.SetPositiveButton("确定",(_,_)=>Perform(accepted));ShowDialog(dialog);
    }
    private void Form(string title,LinearLayout body,string button,Action accepted)
    {
        var scroll=new ScrollView(owner);
        body.SetBackgroundColor(Color.White);body.SetPadding(ui.Dp(16),ui.Dp(8),ui.Dp(16),ui.Dp(12));scroll.AddView(body);
        using var dialog=new AlertDialog.Builder(owner);
        dialog.SetTitle(title);dialog.SetView(scroll);dialog.SetNegativeButton("取消",(_,_)=>{});
        dialog.SetPositiveButton(button,(_,_)=>Perform(accepted));ShowDialog(dialog);
    }
    private void AskName(string title,string initial,Action<string> apply,string button="保存")
    {
        var body=ui.Column();var name=ui.Field(body,"方案名称",initial);
        Form(title,body,button,()=>apply(name.Text??""));
    }
    private void Menu(string title,string[] items,Action<int> choose)
    {
        using var dialog=new AlertDialog.Builder(owner);
        dialog.SetTitle(title);dialog.SetItems(items,(_,e)=>Perform(()=>choose(e.Which)));ShowDialog(dialog);
    }
    private void Manage()
    {
        if(view.Editing)throw new InvalidOperationException("请先保存或取消编辑");
        releaseExisting();
        var body=ui.Column();var query=ui.Field(body,"按名称搜索");
        bool? imported=null;
        var tabs=ui.Grid(body,3);var list=ui.Column();
        using var builder=new AlertDialog.Builder(owner);
        builder.SetTitle("按键方案");var scroll=new ScrollView(owner);scroll.AddView(body);
        body.SetBackgroundColor(Color.White);body.SetPadding(ui.Dp(14),ui.Dp(6),ui.Dp(14),ui.Dp(14));
        builder.SetView(scroll);builder.SetNegativeButton("关闭",(_,_)=>{});
        var dialog=builder.Create()!;
        void Refresh(){
            list.RemoveAllViews();
            var found=library.Find(query.Text??"",imported).ToArray();
            list.AddView(ui.Text(found.Length==0?"没有匹配的方案":$"{found.Length} 个方案 · 点按预览与管理",12));
            foreach(var entry in found){
                string source=entry.Imported?"导入":"本地";
                list.AddView(ui.Button($"{entry.Name} · {source} · {entry.Scheme.Controls.Length}",()=>{
                    dialog.Dismiss();Perform(()=>Preview(entry));
                },entry.Id==library.Selected));
            }
        }
        foreach(var pair in new (string,bool?)[]{("全部",null),("本地",false),("导入",true)})
            ui.Cell(tabs,ui.Button(pair.Item1,()=>{imported=pair.Item2;Refresh();}),76);
        body.AddView(ui.Button("新建",()=>{dialog.Dismiss();AskName("新建方案","",BeginNew,"开始编辑");}));
        body.AddView(ui.Button("从文件导入",()=>{dialog.Dismiss();Perform(()=>ChooseFile(true));}));
        body.AddView(list);query.TextChanged+=(_,_)=>Refresh();Refresh();dialog.Show();DialogShown(dialog);
    }
    private void Preview(MappingEntry entry)
    {
        var body=ui.Column();
        var preview=new KeyMappingView(owner,(_,_)=>{},()=>false,(_,_)=>{},(_,_)=>{});
        preview.SetBackgroundColor(Color.Rgb(37,51,70));preview.SetScheme(entry.Scheme);
        body.AddView(preview,new LinearLayout.LayoutParams(-1,ui.Dp(155)));
        body.AddView(ui.Text(entry.Scheme.Controls.Length==0?"空方案":string.Join(" · ",entry.Scheme.Controls.Select(c=>c.Caption)),13));
        Form(entry.Name,body,"管理",()=>Menu(entry.Name,["应用","编辑","复制","重命名","分享 JSON 文件","删除"],index=>{
            switch(index){
                case 0:Commit(library.Select(entry.Id));enabled.Checked=true;break;
                case 1:BeginEdit(library.Select(entry.Id));break;
                case 2:AskName("复制方案",entry.Name+" 副本",name=>Commit(library.Add(name,entry.Scheme)));break;
                case 3:AskName("重命名",entry.Name,name=>Commit(library.Rename(entry.Id,name)));break;
                case 4:exporting=MappingStore.Encode(entry.Scheme);ChooseFile(false);break;
                case 5:Confirm("删除方案「"+entry.Name+"」？",()=>Commit(library.Delete(entry.Id)));break;
            }
        }));
    }
    private void ChooseFile(bool import)
    {
        // 仅使用用户此次选中的文档，不索要存储目录或长期访问权。
        var intent=new Intent(import?Intent.ActionOpenDocument:Intent.ActionCreateDocument);
        intent.AddCategory(Intent.CategoryOpenable);intent.SetType(import?"*/*":"application/json");
        if(!import)intent.PutExtra(Intent.ExtraTitle,"virtual-desktop-mapping.json");
#if VD_TEST_PROFILE
        // 仅临时方案库验收时替代系统选择结果，仍由同一文档处理器读取。不能打开系统最近文件或访问个人目录。
        if(probeDocument!=null){
            using var answer=new Intent();
            answer.SetData(probeDocument);
            OnFile(import?ImportCode:ExportCode,Result.Ok,answer);
            return;
        }
#endif
        owner.StartActivityForResult(intent,import?ImportCode:ExportCode);
    }
    internal bool OnFile(int code,Result result,Intent? data)
    {
        if(code is not (ImportCode or ExportCode))return false;
        var bytes=exporting;exporting=null;
        if(result==Result.Ok&&data?.Data!=null){
            var operation=HandleFile(code,data.Data,bytes);
#if VD_TEST_PROFILE
            if(probeDocument!=null)probeOperation=operation;
#endif
        }
        return true;
    }
    private async Task HandleFile(int code,global::Android.Net.Uri uri,byte[]? bytes)
    {
        try {
            if(uri.Scheme!="content")throw new InvalidDataException();
            if(code==ExportCode){
                if(bytes==null)throw new InvalidDataException();
                using var output=owner.ContentResolver?.OpenOutputStream(uri,"wt")??throw new IOException();
                await output.WriteAsync(bytes);await output.FlushAsync();report("已导出方案");return;
            }
            using var input=owner.ContentResolver?.OpenInputStream(uri)??throw new IOException();
            byte[] buffer=new byte[MappingStore.MaxBytes+1];
            int count=await input.ReadAtLeastAsync(buffer,buffer.Length,false);
            var scheme=MappingStore.Decode(buffer.AsSpan(0,count));
            if(owner.IsFinishing||owner.IsDestroyed||view.Editing)return;
            AskName("导入方案 · 应用前请预览按键与宏","",name=>{
                Commit(library.Add(name,scheme,true));report("导入成功，可在方案列表中预览和应用");
            });
        } catch(Exception error){
#if VD_TEST_PROFILE
            // 限本轮临时文档，只记异常类型，绝不记录内容、用户路径或 URI。
            if(probeDocument!=null)global::Android.Util.Log.Info("VDIdle","map rejected "+error.GetType().Name);
#else
            _=error;
#endif
            if(!owner.IsDestroyed)report("文件权限、大小或方案内容无效，当前方案未改变");
        }
    }
}
