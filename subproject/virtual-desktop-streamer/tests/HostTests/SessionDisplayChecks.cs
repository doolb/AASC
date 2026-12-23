using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;

internal static partial class VirtualMonitorChecks
{
    // 供独立回环客户端验证，始终是内存拓扑。在 Windows 上运行本测试同样不会接触系统显示设置。
    internal static IHostVirtualMonitorServices Fixture()=>
        new HostVirtualMonitors(new FakeDisplays{Outputs=[Output("测试显示器")]},_=>{});

    private static async Task CheckTemporary(Action<bool,string> check)
    {
        var driver=new FakeDisplays{Outputs=[Output("primary")]};
        var host=new HostVirtualMonitors(driver,_=>{});
        var owner=new SessionDisplay();var other=new SessionDisplay();
        using var ctrl=new VirtualMonitorControl(host,()=>new VirtualMonitorOptions(),_=>Task.CompletedTask);
        Task<VirtualMonitorState> Command(SessionDisplay who,string action,int width=1280,int height=720,string? target=null)=>
            ctrl.ExecuteSessionAsync(who,new RemoteRequest{Type="monitor.session."+action,Target=target??who.Target,Width=width,Height=height},CancellationToken.None);
        check((await Command(owner,"add",641,480)).Error=="invalid_monitor_size"&&driver.Adds==0,"临时副屏非法尺寸不调用驱动");
        driver.Supported=false;
        check((await Command(owner,"add")).Error=="unsupported"&&!owner.Active,"无显示服务不新建副屏");
        driver.Supported=true;driver.IgnoreMode=true;
        check((await Command(owner,"add")).Error=="monitor_mode_unconfirmed"&&driver.Removes==1&&!owner.Active&&!owner.Recover,
            "添加后驱动拒绝分辨率，回收本次副屏");
        driver.IgnoreMode=false;
        var result=await Command(owner,"add");
        check(result.Error==null&&owner.Active&&result.Outputs.Single(o=>o.Owned).Width==1280,"会话副屏回显真实尺寸");
        check((await Command(other,"add")).Error=="monitor_busy"&&driver.Adds==2,"其他连接不能重复建屏");
        check((await Command(other,"end",target:owner.Target)).Error=="monitor_ownership_conflict"&&owner.Active,
            "其他连接不能借用同名目标结束副屏");
        check((await Command(owner,"mode",target:"primary")).Error=="monitor_ownership_conflict",
            "临时显示协议不改实体屏模式");
        check((await ctrl.ExecuteAsync("monitor.remove",owner.Target,0,0,CancellationToken.None)).Error=="monitor_busy",
            "临时副屏占用时旧移除入口不能插入");
        var changed=await Command(owner,"mode",720,1280);
        check(changed.Error==null&&changed.Outputs.Any(o=>o.Owned&&o.Width==720&&o.Height==1280),"临时屏纵向尺寸以实际回读确认 "+changed.Error);
        var connected=driver.Outputs;
        driver.DropExternalIn=3;
        check((await Command(owner,"end")).Error=="monitor_last_output"&&owner.Active&&driver.Removes==1,
            "插件初检通过后外屏突然消失，驱动最后复查拦截删除");
        driver.Outputs=connected;driver.DropExternalIn=2;
        check((await Command(owner,"mode")).Error=="monitor_last_output"&&owner.Active&&connected.Single(o=>o.VendorMonitor).Width==720,
            "调整模式时外屏热拔插不能改动最后一屏");
        driver.Outputs=connected.Where(o=>o.VendorMonitor).ToArray();
        check((await Command(owner,"end")).Error=="monitor_last_output"&&owner.Active,"外屏已拔出时保留最后一屏");
        driver.Outputs=connected.Append(Output("vendor2",true)).ToArray();
        await ctrl.ReleaseSessionAsync(owner);
        check(owner.Active&&owner.Recover&&driver.Removes==1,"断线遇多原厂屏时保护现场");
        driver.Outputs=connected;driver.FailRead=true;
        await ctrl.ReleaseSessionAsync(owner);
        check(owner.Active&&driver.Removes==1,"拓扑未知不能删除");
        driver.FailRead=false;
        await ctrl.ExecuteAsync("monitor.auto",null,0,0,CancellationToken.None);
        check(driver.Removes==2&&!owner.Active&&driver.Outputs.Single().Target=="primary","拓扑恢复后仅清理原会话所属副屏");
        await Command(owner,"add");
        await ctrl.ReleaseSessionAsync(owner);await ctrl.ReleaseSessionAsync(owner);
        check(driver.Removes==3&&!owner.Active&&driver.Outputs.Length==1,"断线释放幂等");
        await Command(owner,"add");
        driver.Outputs=[Output("primary")];
        await Command(owner,"status");
        check(!owner.Active&&driver.Removes==3,"目标已经消失直接消除归属，不重复调用无参数移除");
        await Command(other,"add");
        ctrl.Dispose();
        check(!other.Active&&driver.Removes==4,"宿主停止时回收临时副屏");
        foreach(string type in new[]{"monitor.session.add","monitor.session.mode"})
            check(FileTransferSession.Conflicts(new RemoteRequest{Type=type}),"未暂停的文件阻止副屏变更");
    }
}
