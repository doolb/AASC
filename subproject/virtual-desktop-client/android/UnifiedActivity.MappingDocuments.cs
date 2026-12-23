#if VD_TEST_PROFILE
using Android.App;
using Android.Content;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;
using DocUri=Android.Net.Uri;
using Path=System.IO.Path;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    // 当前 Activity 的原生弹窗会接管焦点。只在这一段允许本包窗口之间交接，每次操作另查真实弹窗焦点。
    private async Task ProbeMappingDocumentsAsync(string root)
    {
        CheckIdle();waitingFocus=true;
        try{
            bool Active()=>idleTest&&!interrupted&&foreground&&!IsDestroyed&&!IsFinishing&&session?.Ready==true;
            probeBindings=await keyMapping!.CheckDocumentsAsync(root,Active,Record,status);
            await WaitForTest(()=>HasWindowFocus);
        }finally{waitingFocus=false;}
    }
}

internal sealed partial class KeyMappingController
{
    private DocUri? probeDocument;
    private Task? probeOperation;
    private AlertDialog? observed;
    partial void DialogShown(AlertDialog dialog)
    {
        if(probeDocument!=null)observed=dialog;
    }

    internal async Task<MappingControl[]> CheckDocumentsAsync(string root,Func<bool> active,Action<string> record,TextView feedback)
    {
        string id=Path.GetFileName(root)["vd-map-".Length..];
        if(!Guid.TryParseExact(id,"N",out _)||Path.GetDirectoryName(path)!=root||
            owner.PackageName!="com.aasc.virtualdesktopclient.validation")throw new InvalidOperationException();
        var document=DocUri.Parse($"content://{MappingDocumentProvider.Authority}/{id}")!;
        string file=Path.Combine(root,MappingDocumentProvider.DocumentName);
        void Check(bool ok,[System.Runtime.CompilerServices.CallerLineNumber] int line=0){
            if(ok)return;
            record("map check "+line);
            throw new InvalidDataException("方案文档联验失败");
        }
        // 不使用系统坐标或系统 UI 枚举。只对本包捕获的对话框执行按钮动作。
        async Task Wait(Func<bool> condition,[System.Runtime.CompilerServices.CallerLineNumber] int line=0){
            long deadline=Environment.TickCount64+4500;
            while(!condition()){
                if(!active())throw new OperationCanceledException();
                if(Environment.TickCount64>=deadline){record("map timeout "+line);throw new TimeoutException();}
                await Task.Delay(35);
            }
            if(!active())throw new OperationCanceledException();
        }
        async Task<AlertDialog> Next([System.Runtime.CompilerServices.CallerLineNumber] int line=0){
            await Wait(()=>observed?.IsShowing==true&&observed.Window?.DecorView?.HasWindowFocus==true,line);
            var next=observed!;observed=null;return next;
        }
        static IEnumerable<T> Views<T>(AlertDialog dialog) where T:View=>
            UnifiedActivity.CardViews<T>((ViewGroup)dialog.Window!.DecorView!);
        void Press(AlertDialog dialog,Button? button){
            Check(active()&&dialog.IsShowing&&dialog.Window?.DecorView?.HasWindowFocus==true&&
                  button?.IsShown==true&&button.Enabled&&button.PerformClick());
        }
        void Named(AlertDialog dialog,string label)=>Press(dialog,Views<Button>(dialog).Single(b=>b.Text==label));
        async Task EditName(string name){
            var form=await Next();
            Views<EditText>(form).Single().Text=name;
            Press(form,form.GetButton(-1));
            await Wait(()=>!form.IsShowing&&owner.HasWindowFocus);
        }
        async Task ActionFor(string label,string item,int index){
            Manage();var manager=await Next();Named(manager,label);
            var preview=await Next();
            Check(Views<KeyMappingView>(preview).Count()==1);
            Press(preview,preview.GetButton(-1));
            await ChooseRow(item,index);
        }
        async Task ChooseRow(string item,int index){
            var menu=await Next();var list=menu.ListView!;
            await Wait(()=>list.IsShown&&list.Width>0&&list.Height>0&&list.ChildCount>0);
            Check(index>=0&&index<list.Count);
            bool Visible()=>index>=list.FirstVisiblePosition&&index<=list.LastVisiblePosition;
            // 首次展示后 Android 可能还会应用默认的第一行位置。先等待布局，仅在目标不在可见范围时滚动。
            if(!Visible()){
                record("map scroll "+index);
                // 部分设备处于触摸模式时，指定选择行不会把远处的项目滚入视野。
                // 仅滚动这一张已获焦的列表。每次最多半页，不能跳过目标或操作其他窗口。
                int prior=-1;
                await Wait(()=>{
                    if(Visible())return true;
                    if(!menu.IsShowing||menu.Window?.DecorView?.HasWindowFocus!=true)throw new OperationCanceledException();
                    if(prior!=list.FirstVisiblePosition){
                        prior=list.FirstVisiblePosition;
                        record($"map range {prior} {list.LastVisiblePosition}");
                    }
                    int direction=index<list.FirstVisiblePosition?-1:1;
                    list.ScrollListBy(direction*Math.Max(1,list.Height/2));
                    return false;
                });
            }
            // 厂商主题可给每行再包一层容器。必须在实际可见行里找到目标文字才能执行点击。
            var row=list.GetChildAt(index-list.FirstVisiblePosition);
            bool match=row switch {
                TextView text=>text.Text==item,
                ViewGroup group=>UnifiedActivity.CardViews<TextView>(group).Any(t=>t.IsShown&&t.Text==item),
                _=>false
            };
            Check(match&&row!.IsShown);
            Check(menu.Window!.DecorView!.HasWindowFocus&&active());
            Check(list.PerformItemClick(row,index,list.GetItemIdAtPosition(index)));
        }
        async Task Ready(){
            await Wait(()=>owner.HasWindowFocus&&observed==null);
        }
        // 在同一个草稿中使用实际按钮和菜单。子菜单关闭后，必须等父窗口恢复焦点再继续。
        async Task<MappingControl[]> ChooseBindings(){
            record("map opening");
            ButtonEditor(null);
            var form=await Next();
            var entry=Views<EditText>(form).Single();
            async Task Pick(string title,string label,int row,string value){
                record("map selecting "+row);
                Named(form,title);
                await ChooseRow(label,row);
                record("map returning "+row);
                await Wait(()=>form.IsShowing&&form.Window?.DecorView?.HasWindowFocus==true);
                Check(entry.Text==value);
            }
            await Pick("字母与数字","A",0,"A");
            await Pick("字母与数字","A",0,"A");
            Check(feedback.Text=="按键无效或重复");
            Named(form,"清空按键");Check(string.IsNullOrEmpty(entry.Text));
            await Pick("字母与数字","C",2,"C");
            await Pick("鼠标与滚轮","侧键 1",3,"C+X1");
            await Pick("修饰键与功能键","F6",24,"C+X1+F6");
            Press(form,form.GetButton(-1));await Ready();
            var selected=view.SelectedControl;
            Check(selected.Caption=="C+X1+F6"&&selection.Text=="已选中 "+selected.Caption);
            record("map picked");
            var baseline=view.Scheme;
            string[] known=["请输入 1–4 个按键","按键无效或重复","按住 16–5000 毫秒，间隔 0–5000 毫秒",
                "方案操作失败，请检查可用空间或文件权限","编辑期间不发送映射按键","","映射控件类型、按键或时长无效"];
            int sequence=0,failures=0;
            async Task Reject(string value,string error,bool macro=false){
                if(macro)MacroEditor(null);else ButtonEditor(null);
                var popup=await Next();
                if(macro)Check(Views<TextView>(popup).Any(t=>t.Text?.Contains("不保存孤立的按下或释放")==true));
                var field=Views<EditText>(popup).Single();
                field.Text=value;Check(field.Text==value);
                // Android 将按钮回调和关闭消息分别投递。不能用上一个菜单残留的提示判断本次拒绝。
                feedback.Text="";
                Press(popup,popup.GetButton(-1));
                await Wait(()=>!popup.IsShowing&&owner.HasWindowFocus&&observed==null);
                record($"map validation {++sequence} {Array.IndexOf(known,feedback.Text)+1}");
                Check(ReferenceEquals(baseline,view.Scheme));
                if(feedback.Text!=error)failures++;
            }
            await Reject("A+B+C+D+E","请输入 1–4 个按键");
            await Reject("F6+f6","按键无效或重复");
            await Reject("E-DOWN@60/0","按键无效或重复",true);
            await Reject("E@0/10","按住 16–5000 毫秒，间隔 0–5000 毫秒",true);
            Check(failures==0);
            ButtonEditor(null);await EditName("CTRL+LMB");
            var pair=view.SelectedControl;
            ButtonEditor(null);await EditName("CTRL+LMB+F6+C");
            var four=view.SelectedControl;
            Check(pair.Caption=="CTRL+LMB"&&four.Caption=="CTRL+LMB+F6+C");
            MacroEditor(null);await EditName("SHIFT+E@260/210;MMB@180/0");
            var macro=view.SelectedControl;
            Check(macro.Caption=="宏"&&macro.Steps.Length==2&&macro.Steps[0].PauseMs==210);
            record("map bindings");
            return [selected,pair,four,macro];
        }
        async Task OpenDocument(){
            Manage();var manager=await Next();probeOperation=null;
            Named(manager,"从文件导入");
            await Wait(()=>probeOperation?.IsCompleted==true);
            await probeOperation!;
        }

        // 文档已预创建且比预期大，可检查 wt 是否确实截断尾部，不能用另一个缓存文件代替。
        var original=library.Current;
        string imported=original.Name+" · 导入 · 1";
        var bytes=MappingStore.Encode(original.Scheme);
        using(var output=File.Open(file,FileMode.CreateNew,FileAccess.Write))output.SetLength(bytes.Length+29);
        probeDocument=document;
        try{
            record("map listing");
            Manage();var manager=await Next();
            var query=Views<EditText>(manager).Single();
            Named(manager,"本地");Check(Views<TextView>(manager).Any(t=>t.Text=="没有匹配的方案"));
            Named(manager,"导入");query.Text="找不到的方案";
            Check(Views<TextView>(manager).Any(t=>t.Text=="没有匹配的方案"));
            query.Text=original.Name;
            Check(Views<Button>(manager).Count(b=>b.Text==imported)==1);
            Press(manager,manager.GetButton(-2));await Ready();

            record("map sharing");
            await ActionFor(imported,"分享 JSON 文件",4);record("map clicked");
            await Wait(()=>probeOperation?.IsCompleted==true);await probeOperation!;await Ready();
            Check(exporting==null);
            Check(File.ReadAllBytes(file).SequenceEqual(bytes));record("map exported");
            var before=File.ReadAllBytes(path);
            exporting=bytes;
            Check(OnFile(ExportCode,Result.Canceled,null)&&exporting==null&&OnFile(ImportCode,Result.Canceled,null));
            // 未提供读取权、损坏、超限和不兼容输入都不能创建条目或打开命名页。
            var missing=DocUri.Parse($"content://{MappingDocumentProvider.Authority}/{Guid.NewGuid():N}")!;
            await HandleFile(ImportCode,missing,null);
            Check(observed==null&&library.Entries.Length==1&&before.SequenceEqual(File.ReadAllBytes(path)));
            foreach(var rejected in new byte[][]{"{"u8.ToArray(),new byte[MappingStore.MaxBytes+1],
                "{\"Version\":999,\"Controls\":[]}"u8.ToArray()}){
                File.WriteAllBytes(file,rejected);await HandleFile(ImportCode,document,null);
                Check(observed==null&&library.Selected==original.Id&&library.Entries.Length==1&&
                    before.SequenceEqual(File.ReadAllBytes(path)));
            }
            record("map documents");
            File.WriteAllBytes(file,bytes);await OpenDocument();await EditName("文件导入");
            Reload();Check(library.Selected==original.Id&&library.Entries.Length==2&&
                library.Find("文件导入",true).Single().Scheme.Controls.Single().Id==original.Scheme.Controls.Single().Id);
            record("map import");
            await ActionFor("文件导入 · 导入 · 1","应用",0);await Ready();Reload();
            Check(library.Current.Name=="文件导入"&&Enabled);
            await ActionFor("文件导入 · 导入 · 1","复制",2);await EditName("本地副本");
            Check(!library.Current.Imported&&library.Current.Name=="本地副本");
            await ActionFor("本地副本 · 本地 · 1","重命名",3);await EditName("本地重命名");
            Reload();Check(library.Current.Name=="本地重命名"&&library.Entries.Length==3);
            foreach(int choice in new[]{-2,-1}){
                await ActionFor("本地重命名 · 本地 · 1","删除",5);
                var dialog=await Next();Press(dialog,dialog.GetButton(choice));await Ready();Reload();
                Check(choice==-2?library.Entries.Length==3&&Enabled:library.Entries.Length==2&&!Enabled);
            }
            record("map menu");
            // 通过菜单进入真实编辑器，检验新建草稿不落盘、取消清空可恢复和保存后能重开。
            var stable=File.ReadAllBytes(path);
            Manage();var create=await Next();Named(create,"新建");await EditName("临时草稿");
            Check(view.Editing&&view.Scheme.Controls.Length==0);
            ButtonEditor(null);await EditName("T");
            Check(view.SelectedControl.Keys.Single().Label=="T");
            var bindings=await ChooseBindings();
            CancelEdit();Reload();
            Check(!Enabled&&library.Entries.Length==2&&stable.SequenceEqual(File.ReadAllBytes(path)));
            await ActionFor(imported,"编辑",1);await Ready();Check(view.Editing);
            view.ClearControls();Check(view.Scheme.Controls.Length==0);CancelEdit();Reload();
            Check(stable.SequenceEqual(File.ReadAllBytes(path))&&view.Scheme.Controls.Length==1);
            await ActionFor(imported,"编辑",1);await Ready();Check(view.Editing);
            view.Select(view.Scheme.Controls.Single().Id);Resize(.01f);SaveEdit();Reload();
            Check(Enabled&&library.Current.Id==original.Id&&Math.Abs(view.Scheme.Controls.Single().Radius-.09f)<.001f);
            Check(Math.Abs(library.Find("文件导入",true).Single().Scheme.Controls.Single().Radius-.08f)<.001f);
            record("map edited");
            return bindings;
        }
        finally{
            if(observed?.IsShowing==true)observed.Dismiss();
            observed=null;probeOperation=null;probeDocument=null;exporting=null;File.Delete(file);
        }
    }
}
#endif
