using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class MediaChecks
{
    private static void WriteShortcuts(string path)
    {
        var only=new[]{"quick"};
        // 假目标只由注入的模拟器处理。没有真实程序、真实网卡或网络发送。
        File.WriteAllText(Path.Combine(path,"remote-shortcuts.json"),JsonSerializer.Serialize(new{version=1,items=new object[]{
            new{id="desk",title="示例应用",kind="app",profiles=only,executable=@"C:\Mock\sample.exe",sha256=new string('f',64)},
            new{id="test",title="画板",kind="app",profiles=only,executable=@"C:\Mock\paint.exe",sha256=new string('a',64)},
            new{id="other",title="其他设备",kind="app",profiles=new[]{"different"},executable=@"C:\Mock\other.exe",sha256=new string('f',64)},
            new{id="desktop",title="测试电脑",kind="wake",profiles=only,mac="02:00:00:00:00:01"}
        }}));
    }
    private static void CheckShortcuts(string data,Action<bool,string> check)
    {
        string directory=Directory.CreateDirectory(Path.Combine(data,"shortcuts-test")).FullName;
        string policy=Path.Combine(directory,"remote-access.json");
        void Configure(params string[] allow)=>File.WriteAllText(policy,JsonSerializer.Serialize(new{version=1,profiles=new[]{
            new{id="quick",tokenSha256=new string('c',64),expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+120,allow}}}));
        Configure("apps","wake");
        var grant=new RemoteAccess(RemoteAccessPolicy.Read(directory)!.Profiles[0]);
        var trace=new List<string>();
        bool busy=false;
        var catalog=new ShortcutCatalog(directory,item=>trace.Add(item.Id));
        ShortcutState Run(string type,string? revision=null,string? target=null,string? data=null)=>catalog.Execute(grant,
            new RemoteRequest{Type=type,Revision=revision,Target=target,Data=data,Scope="access.shortcuts"},()=>busy,CancellationToken.None);
        void Deny(Action act,string code){
            string? reason=null;try{act();}catch(ShortcutFailure error){reason=error.Message;}
            check(reason==code,"快捷拒绝 "+code);
        }
        check(Run("shortcut.list").Items.Length==0,"未配置目标时没有伪造设备");
        WriteShortcuts(directory);
        var list=Run("shortcut.list");
        check(list.Items.Length==3&&list.Items.All(x=>x.Id!="other"),"按当前委派过滤应用");
        var rev=list.Revision;
        Deny(()=>Run("config.set",rev,data:"[\"desk\",\"desk\"]"),"shortcut_invalid");
        Deny(()=>Run("config.set",rev,data:"[\"other\"]"),"shortcut_invalid");
        Deny(()=>Run("shortcut.launch",rev,"desk"),"access_denied");
        busy=true;Deny(()=>Run("config.set",rev,data:"[]"),"shortcut_busy");busy=false;
        var saved=Run("config.set",rev,data:"[\"desktop\",\"desk\"]");
        check(saved.Selected.SequenceEqual(new[]{"desktop","desk"})&&Run("shortcut.list").Revision==saved.Revision,"保存顺序与读回一致");
        Deny(()=>Run("shortcut.launch",rev,"desk"),"shortcut_stale");
        rev=saved.Revision;
        Deny(()=>Run("shortcut.launch",rev,"desktop"),"access_denied");
        Deny(()=>Run("shortcut.wake",rev,"02:00:00:00:00:01"),"access_denied");
        busy=true;Deny(()=>Run("shortcut.launch",rev,"desk"),"shortcut_busy");busy=false;
        Run("shortcut.launch",rev,"desk");Run("shortcut.wake",rev,"desktop");
        Deny(()=>Run("shortcut.wake",rev,"desktop"),"shortcut_frequent");
        check(trace.SequenceEqual(new[]{"desk","desktop"}),"仅执行明确授权并已保存的测试目标");
        var packet=ShortcutCatalog.Packet("02:00:00:00:00:01");
        check(packet.Length==102&&packet.Take(6).All(b=>b==255)&&Enumerable.Range(0,16).All(n=>packet.AsSpan(6+n*6,6)
            .SequenceEqual(new byte[]{2,0,0,0,0,1})),"唤醒魔术包完整内容");
        Deny(()=>ShortcutCatalog.Packet("ff:ff:ff:ff:ff:ff"),"shortcut_config");
        var stored=Run("config.set",rev,data:"[\"desk\"]");
        check(stored.Selected.SequenceEqual(new[]{"desk"}),"移除唤醒项");
        File.AppendAllText(Path.Combine(directory,"remote-shortcuts.json")," ");
        Deny(()=>Run("shortcut.launch",stored.Revision,"desk"),"shortcut_stale");
        Configure("wake");Deny(()=>Run("shortcut.list"),"access_denied");
        grant=new RemoteAccess(RemoteAccessPolicy.Read(directory)!.Profiles[0]);
        check(Run("shortcut.list").Items.Single().Kind=="wake"&&!grant.Allows(new RemoteRequest{Type="shortcut.launch"}),"唤醒权限不含启动权限");
        foreach(var role in new[]{RemoteAccess.Local,RemoteAccess.Account,RemoteAccess.Administrator}){
            check(!role.Allows(new RemoteRequest{Type="shortcut.launch"})&&!role.Allows(new RemoteRequest{Type="shortcut.wake"}),"旧兼容身份不启用新的敏感操作");
        }
    }
}
