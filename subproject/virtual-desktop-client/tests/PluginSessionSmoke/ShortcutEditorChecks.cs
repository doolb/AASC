using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class ShortcutEditorChecks
{
    internal static void Run()
    {
        JsonElement last=default;
        var editor=new ShortcutEditor(value=>last=JsonSerializer.SerializeToElement(value),()=>{});
        void Check(bool ok,string message){if(!ok)throw new Exception(message);}
        void Current(char rev,string[] order,string? id=null,bool busy=false){
            var state=new QuickState([new("app","画板","app",true),new("pc","电脑","wake",true)],order,new string(rev,64),busy);
            editor.Receive(JsonSerializer.SerializeToElement(new{type="config.current",scope="access.shortcuts",data=JsonSerializer.Serialize(state),id}));
        }
        editor.Receive(JsonSerializer.SerializeToElement(new{type="session.ready"}));
        Check(!editor.Enabled&&!editor.CanEdit,"旧版禁用快捷目标");
        editor.Receive(JsonSerializer.SerializeToElement(new{type="session.ready",shortcuts=true}));
        Current('a',[],busy:true);editor.Edit();Check(!editor.Editing,"设备占用不能编辑");
        Current('a',[]);editor.Edit();Check(editor.Search("电").Single().Id=="pc","搜索失败");
        editor.Change("pc",0);editor.Change("app",0);editor.Change("pc",0);
        Check(editor.Selected[0].Id=="pc"&&editor.CanSave,"原生快捷顺序");
        Current('b',["app"]);Check(!editor.CanSave&&editor.Dirty&&editor.Selected[0].Id=="pc","旧版本草稿被覆盖");
        editor.Discard();Current('b',["app"],last.GetProperty("id").GetString());
        editor.Edit();editor.Change("app",-1);editor.Change("pc",0);editor.Save();
        Check(last.GetProperty("data").GetString()=="[\"pc\"]"&&last.GetProperty("scope").GetString()=="access.shortcuts","只提交快捷 id");
        Current('c',["pc"],last.GetProperty("id").GetString());
        editor.Start(editor.Selected.Single());Check(last.GetProperty("type").GetString()=="shortcut.wake","唤醒目标发送错误");
        editor.Reset(false);Check(editor.Selected.Length==0&&!editor.Editing,"断开未清理");
        Console.WriteLine("原生快捷列表过滤、排序、占用、异端冲突与撤销通过");
    }
}
