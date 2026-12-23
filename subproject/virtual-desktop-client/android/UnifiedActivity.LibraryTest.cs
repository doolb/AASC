#if VD_TEST_PROFILE
using Android.Views;
using VirtualDesktopClient.Shared;
using SystemClock=Android.OS.SystemClock;
using Path=System.IO.Path;

namespace VirtualDesktopClient.Android;

// 与日常使用共用实际编辑器和提交方法，所有读写只指向本轮新建的缓存子目录。
internal sealed partial class KeyMappingController
{
    internal async Task ProbeLibraryAsync(Func<KeyMappingView,Task> drag,Func<string,Task> documents)
    {
        static void Check(bool ok){if(!ok)throw new InvalidOperationException("方案库回读不匹配");}
        Check(!view.Editing&&editLibrary==null);
        var previous=library;var previousScheme=view.Scheme;var previousText=current.Text;
        bool was=enabled.Checked,hidden=hiddenForMouse,valid=readable;
        string original=path;
        string root=Path.Combine(owner.CacheDir!.AbsolutePath,"vd-map-"+Guid.NewGuid().ToString("N"));
        string target=Path.Combine(root,"mapping-library.json"),legacy=Path.Combine(root,"key-mapping.json");
        Directory.CreateDirectory(root);
        try{
            path=target;
            var old=new MappingScheme(1,[new MappingControl("old","button",.2f,.5f,.06f,MappingKeys.Parse("A"))]);
            MappingStore.Save(legacy,old);var bytes=File.ReadAllBytes(legacy);
            Reload();Check(readable&&library.Current.Scheme.Version==1&&library.Selected=="local");
            enabled.Checked=false;BeginNew("临时");
            Check(view.Editing&&view.Scheme.Controls.Length==0&&library.Selected=="local"&&!File.Exists(target));
            view.Add("button",MappingKeys.Parse("Q"));await drag(view);Resize(.01f);
            Check(Math.Abs(view.SelectedControl.Radius-.08f)<.001f);
            CancelEdit();
            Check(!Enabled&&!view.Editing&&library.Entries.Length==1&&!File.Exists(target)&&view.Scheme.Controls.Single().Id=="old");

            // 同名目录使原子替换失败。此时不切换当前方案，排除错误后仍能提交原草稿。
            BeginNew("实机");view.Add("button",MappingKeys.Parse("Q"));await drag(view);Resize(.01f);
            Directory.CreateDirectory(target);
            bool failed=false;
            try{SaveEdit();}
            catch(Exception error) when(error is IOException or UnauthorizedAccessException){failed=true;}
            finally{Directory.Delete(target);}
            Check(failed&&view.Editing&&library.Selected=="local"&&view.SelectedControl.Keys.Single().Label=="Q");
            SaveEdit();Reload();
            var saved=view.Scheme.Controls.Single();
            Check(readable&&Enabled&&library.Current.Name=="实机"&&Math.Abs(saved.X-.7f)<.001f&&Math.Abs(saved.Radius-.08f)<.001f);
            string chosen=library.Selected;
            Commit(library.Add("外部",MappingStore.Decode(MappingStore.Encode(view.Scheme)),true));
            var imported=library.Find("外",true).Single();Check(library.Selected==chosen);
            var before=File.ReadAllBytes(target);
            MouseVisibility(true);BeginEdit(library.Select(imported.Id));view.ClearControls();CancelEdit();
            Check(!Enabled&&enabled.Checked&&hiddenForMouse&&library.Selected==chosen&&view.Scheme.Controls.Single().Id==saved.Id);
            Check(before.SequenceEqual(File.ReadAllBytes(target))&&library.Find("",true).Single().Scheme.Controls.Length==1);
            MouseVisibility(false);
            Commit(library.Add("副本",imported.Scheme));Commit(library.Rename(library.Selected,"重命名"));
            Check(library.Find("重命名",false).Single()==library.Current);
            Check(Enabled);
            Commit(library.Delete(library.Selected));Check(!enabled.Checked&&view.Visibility==ViewStates.Gone);
            Commit(library.Select(chosen));Reload();
            enabled.Checked=true;
            Check(library.Entries.Length==3&&library.Selected==chosen&&File.ReadAllBytes(legacy).SequenceEqual(bytes));
            BeginEdit();view.Add("stick",MappingKeys.Parse("W+A+S+D"));
            view.UpdateSelected(c=>StickBinding(c,true,"UP+LEFT+DOWN+RIGHT"));
            Check(view.SelectedControl.Kind=="freeStick"&&view.SelectedControl.Keys[0].VirtualKey==38);
            view.UpdateSelected(c=>StickBinding(c,false,"I+J+K+L"));
            Check(view.SelectedControl.Kind=="stick"&&view.SelectedControl.Keys[3].VirtualKey==76);
            CancelEdit();Check(view.Scheme.Controls.Single().Id==saved.Id);
            // 删除其他项不影响当前方案，删除活动项失败时不能先关闭开关或套用剩下的导入方案。
            Commit(library.Delete("local"));Check(Enabled&&library.Selected==chosen);
            var other=library.Delete(chosen);
            Check(other.Entries.Length==1&&other.Current.Imported);
            byte[] intact=File.ReadAllBytes(target);
            string originalTarget=path;
            failed=false;
            try{
                path=System.IO.Path.Combine(target,"unwritable.json");
                Commit(other);
            }catch(Exception error) when(error is IOException or UnauthorizedAccessException){failed=true;}
            finally{path=originalTarget;}
            Check(failed&&enabled.Checked&&Enabled&&library.Selected==chosen&&File.ReadAllBytes(target).SequenceEqual(intact));
            Commit(other);Reload();
            Check(!enabled.Checked&&view.Visibility==ViewStates.Gone&&library.Current.Id==imported.Id);
            enabled.Checked=true;Check(Enabled&&view.Visibility==ViewStates.Visible);
            bool rejectedLast=false;
            try{Commit(library.Delete(imported.Id));}
            catch(InvalidDataException){rejectedLast=true;}
            Check(rejectedLast&&Enabled&&library.Selected==imported.Id);
            await documents(root);
            File.WriteAllText(target,"{");Reload();Check(!readable&&!Enabled);
            bool rejected=false;
            try{Commit(library);}
            catch(InvalidDataException){rejected=true;}
            Check(rejected&&File.ReadAllText(target)=="{");
        }
        finally{
            path=original;
            try{
                if(view.Editing)CancelEdit();
                library=previous;readable=valid;view.SetScheme(previousScheme);current.Text=previousText;
                enabled.Checked=was;MouseVisibility(hidden);
            }
            finally{
                File.Delete(legacy);File.Delete(target);Directory.Delete(root);
            }
        }
    }
}

public sealed partial class UnifiedActivity
{
    private async Task DragLibraryControlAsync(KeyMappingView view)
    {
        await WaitForTest(()=>view.IsShown&&view.Width>100&&view.Height>64);
        long start=SystemClock.UptimeMillis();
        RequireTest(MappingContacts(view,start,MotionEventActions.Down,.5f));
        RequireTest(MappingContacts(view,start,MotionEventActions.Move,.7f));
        RequireTest(MappingContacts(view,start,MotionEventActions.Up,.7f));
        RequireTest(Math.Abs(view.SelectedControl.X-.7f)<.001f);
    }
}
#endif
