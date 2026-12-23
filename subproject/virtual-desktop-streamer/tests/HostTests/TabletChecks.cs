using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;

internal static partial class MediaChecks
{
    // 替身只接收当前测试的合成坐标，不调用 Windows，也不申请显示或触控权限。
    private sealed class TabletRecorder:ITabletOutput
    {
        public bool Available {get;set;}=true;
        internal bool Fail;
        internal readonly List<WindowsTabletOutput.Touch[]> Log=new();
        internal readonly TaskCompletionSource Cancelled=new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Send(int[] before,int[] after,bool cancel)
        {
            if(Fail&&!cancel)throw new InvalidOperationException("fake_delivery_failed");
            lock(Log)Log.Add(WindowsTabletOutput.Frame(before,after,1920,1080,cancel));
            if(cancel)Cancelled.TrySetResult();
        }
    }

    private static async Task TabletChecks(HostConfig config,Action<bool,string> check)
    {
        bool Allows(params string[] allow)=>new RemoteAccess(new RemoteAccessProfile{
            ExpiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+90,Allow=allow
        }).Allows(new RemoteRequest{Type="input.touch"});
        check(!Allows("input","media")&&!Allows("input.touch","media")&&!Allows("input.touch","input")&&
            Allows("media","input","input.touch"),"触点须同时有三项授权");
        foreach(var access in new[]{RemoteAccess.Local,RemoteAccess.Account,RemoteAccess.Administrator})
            check(!access.Allows(new RemoteRequest{Type="input.touch"}),"旧免认证与兼容账户不授予触点");
        check(Marshal.SizeOf<WindowsTabletOutput.Touch>()==(IntPtr.Size==8?144:136),"系统触点结构布局");
        var recorder=new TabletRecorder();
        using var backend=new FakeBackend();
        using var hub=new HostMediaHub(backend,config,recorder);
        using var services=hub.CreateServices();
        var a=services.OpenSession();var b=services.OpenSession();
        var one=(IHostTabletSession)a;var two=(IHostTabletSession)b;
        int[] left=[1,0,0],both=[1,0,0,2,65535,65535],right=[2,32768,32768];
        bool Rejected(Action send)
        {
            try{send();return false;}
            catch(Exception error)when(error is InvalidOperationException or ArgumentException){return true;}
        }
        foreach(int[] invalid in new int[][]{[],[0,0,0],[11,1,1],[1,-1,1],[1,0,65536],[1,2],[1,0,0,1,1,2],new int[33]})
            check(Rejected(()=>one.SendTablet("start",invalid)),"拒绝触点编号、重复、坐标或长度异常");
        check(Rejected(()=>one.SendTablet("frame",left))&&recorder.Log.Count==0,"无按下不移动");
        one.SendTablet("start",left);
        check(Rejected(()=>two.SendTablet("start",right))&&Rejected(()=>two.SendTablet("cancel",[])),"其他会话不能占用或取消触点");
        b.ReleaseInput();
        check(Rejected(()=>a.SendInput(new HostInputCommand{Kind=HostInputKind.MouseDown,Code=1})),"触点期间阻止鼠标重复按下");
        one.SendTablet("frame",both);
        one.SendTablet("frame",right);
        one.SendTablet("end",[]);
        lock(recorder.Log){
            check(recorder.Log.Any(row=>row.Length==2&&row[0].Pointer.Flags==0x20006&&row[1].Pointer.Flags==0x10006&&
                row[1].Pointer.Position is {X:1919,Y:1079}),"一指移动、另一指接入并定位右下角");
            check(recorder.Log.Any(row=>row.Length==2&&row[0].Pointer.Flags==0x40000&&row[0].Pointer.Position.X==0&&
                row[1].Pointer.Flags==0x20006),"先抬一指保留另一指");
            check(recorder.Log.Last()[0].Pointer is {Flags:0x40000,Position:{X:960,Y:540}},"最后抬起保持上个像素位置");
        }
        two.SendTablet("start",both);
        await recorder.Cancelled.Task.WaitAsync(TimeSpan.FromSeconds(6));
        check(recorder.Log.Last().All(p=>p.Pointer.Flags==0x48000)&&
            Rejected(()=>two.SendTablet("frame",right)),"停止心跳取消所有触点，迟到移动无效");
        one.SendTablet("start",left);a.ReleaseInput();
        check(recorder.Log.Last()[0].Pointer.Flags==0x48000,"统一释放归还触控");
        a.SendInput(new HostInputCommand{Kind=HostInputKind.KeyDown,Code=65});
        one.SendTablet("start",left);one.SendTablet("end",[]);
        check(Rejected(()=>two.SendTablet("start",right)),"手势结束不能代替另一输入释放");
        a.ReleaseInput();two.SendTablet("start",right);backend.Revoke();
        check(recorder.Log.Last()[0].Pointer.Flags==0x48000,"撤权取消触控");
        one.SendTablet("start",left);recorder.Fail=true;
        check(Rejected(()=>one.SendTablet("frame",both))&&recorder.Log.Last()[0].Pointer.Flags==0x48000,"更新失败清理旧触点");
        recorder.Fail=false;two.SendTablet("start",right);b.Close();
        check(recorder.Log.Last()[0].Pointer.Flags==0x48000,"关闭取消触控");
        recorder.Available=false;
        check(!one.TabletAvailable&&Rejected(()=>one.SendTablet("start",left)),"无当前桌面时拒绝");
        a.Close();
    }
}
