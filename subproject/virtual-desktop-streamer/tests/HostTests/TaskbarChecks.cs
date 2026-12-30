using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class TaskbarChecks
{
    // 这里精确控制时间、窗口身份和写入失败。真实 Explorer 的工作区和恢复行为另在 Windows 检查。
    private sealed class Bar : ITaskbar
    {
        internal uint Flags=2, Process=1;
        internal int Reads, Writes, Failures;
        internal bool ThrowAfterWrite, Revealed;
        public bool Interactive { get; set; } = true;
        public TaskbarState Read()
        {
            Reads++;
            return new TaskbarState((IntPtr)7,Process,Flags,Revealed);
        }
        public bool SetAutoHide(TaskbarState expected, bool enabled)
        {
            Writes++;
            if (Failures>0) { Failures--; return false; }
            if (expected.Process!=Process || Flags!=expected.Flags) throw new InvalidOperationException();
            Flags=enabled ? Flags|1u : Flags&~1u;
            if (ThrowAfterWrite) { ThrowAfterWrite=false; throw new IOException("外壳回读失败"); }
            return true;
        }
    }

    internal static async Task RunAsync(Action<bool,string> check)
    {
        long time=0;
        Bar bar=new();
        using TaskbarAutoHide host=new(bar,()=>time);
        TaskbarAutoHide.Lease first=host.Open(), other=host.Open();
        check(first.Update(null)==null && bar.Reads==0 && bar.Writes==0,"不勾选时对外壳零访问");
        check(first.Update(true)=="enabled" && bar.Flags==3 && bar.Writes==1,"首连接只开启自动隐藏位");
        bar.Revealed=true;
        check(first.Update(null)=="visible" && bar.Writes==1,"开启后任务栏仍可见时仅回执提示，不干预提醒");
        bar.Revealed=false;
        check(other.Update(true)=="enabled" && first.Update(true)=="enabled" && bar.Writes==1,
            "同时使用只设置一次，同一连接不重复计数");
        check(first.Update(false)=="shared" && bar.Flags==3,"取消一条不影响另一条");
        bar.Flags=5;
        check(other.Update(false)=="released" && bar.Flags==4 && bar.Writes==2,"最后一位恢复，保留用户刚修改的其他位");
        bar.Flags=3;
        check(first.Update(true)=="existing" && first.Update(false)=="kept" && bar.Flags==3 && bar.Writes==2,
            "原本自动隐藏则不改动");
        bar.Flags=2;
        first.Update(true);
        other.Update(true);
        bar.Flags=2;
        host.Sweep();
        check(first.Update(null)=="changed" && other.Update(null)=="changed" && bar.Flags==2 && bar.Writes==3,
            "手动关闭后两个普通轮询都不能重开");
        first.Update(true);
        bar.Process++;
        first.Release();
        check(bar.Flags==3 && bar.Writes==4,"外壳替换后不覆盖新任务栏");
        bar.Flags=2;
        first.Update(true);
        other.Update(true);
        time=TaskbarAutoHide.TimeoutMs-1;
        other.Update(null);
        time+=1;
        host.Sweep();
        check(first.Update(null)=="expired" && bar.Flags==3,"按连接独立续期，超时者不能无意重开");
        time+=TaskbarAutoHide.TimeoutMs;
        host.Sweep();
        check(other.Update(null)=="expired" && bar.Flags==2,"无后续清单也会恢复");
        first.Update(true);
        bar.Interactive=false;
        host.Sweep();
        check(first.Update(null)=="unavailable" && first.Update(true)=="unavailable" && bar.Flags==2,
            "退到安全桌面撤销且不允许申请");
        bar.Interactive=true;
        bar.Failures=1;
        check(first.Update(true)=="unavailable" && bar.Flags==2,"未确认开启时不报告成功");
        bar.ThrowAfterWrite=true;
        check(first.Update(true)=="unavailable" && bar.Flags==2,"写后回读抛错仍尝试恢复");
        first.Update(true);
        bar.Failures=1;
        check(first.Update(false)=="restoreFailed" && bar.Flags==3,"恢复失败不会报告成功");
        host.Sweep();
        check(bar.Flags==2,"下一轮按任务栏身份和现值复核后恢复");
        await CheckCatalog(checkedTime=>time+=checkedTime,()=>time,host,bar,check);

        // 释放与插件停用可能和清单交错。只允许开始和结束两次外壳写入。
        TaskbarAutoHide.Lease[] peers=Enumerable.Range(0,16).Select(_=>host.Open()).ToArray();
        int before=bar.Writes;
        await Task.WhenAll(peers.Select(peer=>Task.Run(()=>peer.Update(true))));
        await Task.WhenAll(peers.Take(15).Select(peer=>Task.Run(peer.Release)));
        check(bar.Flags==3 && bar.Writes==before+1,"并发加入与释放共用同一份初值");
        host.Dispose();
        peers.Last().Release();
        check(bar.Flags==2 && bar.Writes==before+2 && first.Update(true)=="unavailable",
            "插件停止同步恢复，迟到的请求不再写入");
    }

    private static async Task CheckCatalog(Action<int> advance, Func<long> now, TaskbarAutoHide host, Bar bar,
        Action<bool,string> check)
    {
        bool granted=true;
        WindowCatalogChecks.Platform desktop=new();
        WindowCatalog catalog=new(desktop,()=>granted,now,host);
        WindowCatalog limited=new(desktop,()=>true,now);
        Task<RemoteReply> List(WindowCatalog target, bool? enable, string? revision=null) =>
            target.ExecuteAsync(new RemoteRequest { Type="window.list", Id=WindowCatalogChecks.Id(),
                TaskbarAutoHide=enable, Revision=revision },CancellationToken.None);
        RemoteReply denied=await List(limited,true);
        check(!limited.CanHideTaskbar && denied.Type=="window.current" && denied.TaskbarStatus==null && bar.Flags==2,
            "无能力连接即使手写字段也不能改变系统设置");
        RemoteReply normal=await List(catalog,null);
        check(catalog.CanHideTaskbar && normal.TaskbarStatus==null && bar.Flags==2,"老客户端不触发任务栏功能");
        check((await List(catalog,true)).Error=="window_busy" && bar.Flags==2,"限速发生在修改之前");
        advance(450);
        RemoteReply enabled=await List(catalog,true,normal.WindowRevision);
        check(enabled.Windows==null && enabled.TaskbarStatus=="enabled" && bar.Flags==3,"窗口未变也回传真实开关状态");
        granted=false;
        check((await List(catalog,null)).Error=="access_denied" && bar.Flags==2,"撤权立即释放任务栏");
        granted=true;
        advance(450);
        await List(catalog,true);
        RemoteReply release=await catalog.ExecuteAsync(new RemoteRequest {Type="window.release",Id=WindowCatalogChecks.Id()},
            CancellationToken.None);
        check(release.Type=="window.released" && bar.Flags==2,"关闭融合立即恢复");
        advance(450);
        await List(catalog,true);
        catalog.Reset();
        catalog.Reset();
        check(bar.Flags==2,"连接清理可以重复调用");
    }
}
