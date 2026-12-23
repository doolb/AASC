using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class SessionSecurityChecks
{
    // 所有测试只在内存改变锁定和静音标志，禁止落到运行测试的实际工作站。
    internal sealed class Fake:ISessionSecurityPlatform
    {
        public bool Available {get;set;}=true;
        internal int Locks,Writes;
        internal string Default="front";
        internal bool? State=false;
        internal bool Delayed,FailLock,FailRestore,Missing;
        internal readonly Dictionary<string,bool> Devices=new(){{"front",false},{"rear",true}};
        public bool? Locked()=>State;
        public bool RequestLock(){Locks++;if(FailLock)return false;if(!Delayed)State=true;return true;}
        public OutputMute? ReadOutput(string? id)=>Missing?null:new OutputMute(id??Default,Devices[id??Default]);
        public bool SetMuted(string id,bool muted)
        {
            if(FailRestore&&!muted)throw new IOException();
            if(Devices[id]==muted)return false;
            Devices[id]=muted;Writes++;return true;
        }
    }

    internal static void Run(Action<bool,string> check)
    {
        var host=new Fake();
        var service=new SessionSecurity(host,_=>{});
        RemoteAccess Grant(bool approved,params string[] scopes)=>new(new RemoteAccessProfile{RequireConsent=approved,Allow=scopes,ExpiresAt=long.MaxValue});
        var grant=Grant(true,"workstation.lock","audio.mute");
        var lockOnly=Grant(true,"workstation.lock");
        var muteOnly=Grant(true,"audio.mute");
        bool Allows(RemoteAccess role,string action)=>role.Allows(new RemoteRequest{Type="security."+action});
        check(!Allows(Grant(true,"power","media"),"lock")&&!Allows(Grant(false,"workstation.lock"),"arm"),"普通电源和免确认委派没有锁屏权");
        check(!Allows(lockOnly,"mute")&&!Allows(muteOnly,"disarm")&&Allows(grant,"status"),"静音与锁屏不能互相授权");
        host.Available=false;
        check(service.Open(grant,()=>true)==null,"无交互桌面隐藏本机控制");
        host.Available=true;bool active=true;
        SecurityPeer Open()=>service.Open(grant,()=>active)!;
        var a=Open();var b=Open();
        SecuritySnapshot Run(SecurityPeer who,string type,bool busy=false)=>service.Execute(who,"security."+type,busy);
        check(Run(a,"mute").Owned&&host.Devices["front"]&&host.Writes==1,"首次静音记录原输出");
        check(!Run(b,"mute").Owned&&Run(b,"restore").Outcome=="denied"&&host.Writes==1,"其他连接无权还原");
        host.Default="rear";
        check(Run(a,"restore").Outcome=="restored"&&!host.Devices["front"]&&host.Devices["rear"],"输出切换只恢复旧设备");
        check(Run(a,"mute").Outcome=="already_muted"&&!Run(a,"status").Owned&&host.Writes==2,"原已静音不能认领");
        host.Default="front";Run(a,"mute");host.Devices["front"]=false;
        check(Run(a,"restore").Outcome=="restored"&&!Run(a,"status").Owned&&Run(b,"restore").Outcome=="denied"&&host.Writes==3,"用户手动恢复不再次写入");
        host.Missing=true;
        check(Run(a,"mute").Outcome=="no_output"&&Run(a,"status").Muted==null,"无设备显示未知");
        host.Missing=false;Run(a,"mute");host.FailRestore=true;
        check(!service.Close(a,true)&&Run(b,"mute").Outcome=="busy","断线恢复错误不转移归属");
        host.FailRestore=false;
        check(Run(b,"status").Muted==false&&!host.Devices["front"],"原设备恢复可用后再复核");
        check(Run(b,"arm").Armed&&!Run(b,"disarm").Armed&&service.Close(b,true)&&host.Locks==0,"撤销本轮锁屏后断开无影响");
        a=Open();Run(a,"arm");Run(a,"mute");active=false;
        check(Run(a,"lock").Outcome=="denied"&&service.Close(a,true)&&host.Locks==0&&!host.Devices["front"],"撤权后不锁屏并恢复本次静音");
        active=true;a=Open();Run(a,"arm");service.Close(a,false);
        check(host.Locks==0,"控制资源未释放不执行退出锁屏");
        a=Open();host.State=null;
        check(!Run(a,"arm").Armed&&Run(a,"lock").Outcome=="unknown"&&host.Locks==0,"锁定标记未知不发起");
        host.State=false;
        check(Run(a,"lock",true).Outcome=="busy"&&host.Locks==0,"文件或副屏占用时先处理当前任务");
        Run(a,"arm");service.Close(a,true);service.Close(a,true);
        check(host.Locks==1&&host.State==true,"会话退出锁屏只执行一次");
        a=Open();check(Run(a,"lock").Outcome=="locked"&&host.Locks==1,"已锁定时保持锁定");
        a=Open();host.State=false;host.FailLock=true;
        check(Run(a,"lock").Outcome=="lock_failed"&&!a.Finish,"系统拒绝不能冒报成功");
        host.FailLock=false;host.Delayed=true;
        check(Run(a,"lock").Outcome=="requested"&&a.Finish&&host.State==false,"锁屏异步请求和实际锁定分开");
        check(Run(a,"mute").Outcome=="denied","锁屏请求后不再执行指令");
        a=Open();Run(a,"mute");service.Stop();check(!host.Devices["front"],"停止服务恢复临时静音");
    }
}
