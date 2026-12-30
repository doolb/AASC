using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Threading;
using VirtualDesktopClient;

internal static partial class FusionSmoke
{
    // 本组只检查 WPF 请求和回执时序。真实宿主的前台与办公像素在双桌面和办公用例中另行验证。
    private sealed class BurstScene : IDisposable
    {
        internal readonly List<JsonElement> Requests = [];
        internal readonly List<string> Notices = [];
        internal readonly string[] Ids = [NewId(), NewId(), NewId()];
        internal readonly TaskbarFusion Fusion;
        internal int Focus;
        internal long Clock = 5000;
        internal bool Front = true;
        internal Func<Task<bool>> Prepare = () => Task.FromResult(true);

        private static string NewId() => Guid.NewGuid().ToString("N");
        internal string LastId => Requests.Last().GetProperty("id").GetString()!;
        internal string Target => Requests.Last().GetProperty("target").GetString()!;
        internal int Activations => Requests.Count(r => r.GetProperty("type").GetString() == "window.activate");

        internal BurstScene()
        {
            Fusion = new TaskbarFusion(request =>
            {
                Requests.Add(JsonSerializer.SerializeToElement(request));
                return Task.CompletedTask;
            }, () => Prepare(), () => Focus++, Notices.Add, () => Clock) { PlayerInFront = () => Front };
            Fusion.Start();
            List(0, 1, 2);
        }

        internal void List(params int[] indexes) => Receive(new
        {
            type = "window.current", id = LastId, windowRevision = NewId(),
            windows = indexes.Select(i => new { id = Ids[i], title = "Burst-" + i }).ToArray()
        });
        internal TaskbarEntry Entry(int i) => Entries().Single(e => e.Title == "[远程] Burst-" + i);
        internal void Select(int i)
        {
            // 从真实任务栏入口取构造时绑定的回调，精确控制时钟，不依赖操作系统消息队列的调度速度。
            TaskbarEntry proxy = Entry(i);
            ReadField<Action<string>>(proxy, "selected")(ReadField<string>(proxy, "id"));
        }
        internal void Receive(object packet) => TaskbarFusion.Route(Fusion, JsonSerializer.SerializeToElement(packet));
        internal void Success(string? id = null) => Receive(new { type = "window.activated", id = id ?? LastId, maximized = true });
        internal void Fail(string error) => Receive(new { type = "operation.error", id = LastId, error });
        public void Dispose() => Fusion.Stop(false);
    }

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern nint SendMessageW(nint window, uint message, nint wparam, nint lparam);

    private static async Task TestBurstAsync()
    {
        CheckTaskbarReplies();
        foreach ((object? reason,string expected) in new (object?,string)[] {
            ("interrupted","其他操作"), ("restore_timeout","尚未还原"), ("rejected","Windows 未允许"),
            ("unconfirmed","未能确认"), (null,"宿主未将"), ("unknown-private-text","宿主未将"), (12,"宿主未将")
        })
        {
            using BurstScene scene = new();
            scene.Select(0);
            scene.Receive(new { type="operation.error",id=scene.LastId,error="window_focus",data=reason });
            scene.Clock += 500;
            scene.Fusion.Tick();
            Check(!scene.Fusion.Switching && scene.Focus==0 && scene.Activations==1 &&
                scene.Notices.Last().Contains(expected) && !scene.Notices.Last().Contains("private"),
                "前台失败仅显示本地提示，不自动重试 " + expected);
        }
        using (BurstScene scene = new())
        {
            TaskCompletionSource<bool> first = new(TaskCreationOptions.RunContinuationsAsynchronously);
            scene.Prepare = () => first.Task;
            scene.Select(0);
            scene.Prepare = () => Task.FromResult(true);
            scene.Select(1);
            scene.Select(1);
            first.SetResult(true);
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            Check(scene.Activations == 1 && scene.Target == scene.Ids[1], "只发送准备阶段最后一次点击，忽略过时的本机准备结果");
            scene.Success();
            Check(scene.Focus == 1 && !scene.Fusion.Switching, "重复激活合并，完成后恢复输入");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            string old = scene.LastId;
            scene.Select(1);
            scene.Select(2);
            scene.Select(2);
            Check(scene.Activations == 1 && scene.Fusion.Switching, "连续四次选择只有一条命令在途");
            scene.Clock += 200;
            scene.Success(old);
            Check(scene.Activations == 2 && scene.Target == scene.Ids[2] && scene.Focus == 0 &&
                scene.Fusion.Switching && !scene.Notices.Any(n => n.StartsWith("已切换")), "仅补发最后目标，中间回执不释放输入也不显示旧成功");
            scene.Success(old);
            Check(scene.Focus == 0 && scene.Fusion.Switching, "过时的重复回执不抢焦点");
            scene.Success();
            Check(scene.Focus == 1 && !scene.Fusion.Switching, "最终目标成功才交还焦点");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            scene.Select(1);
            scene.Select(0);
            scene.Success();
            Check(scene.Activations == 1 && scene.Focus == 1 && !scene.Fusion.Switching, "点击 A、B、A 时复用尚在途的 A");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            scene.Select(1);
            scene.Fail("window_focus");
            scene.Select(2);
            await Until(() => scene.Activations == 2, "前一个应用拒绝切换后按间隔继续");
            Check(scene.Target == scene.Ids[2] && !scene.Notices.Any(n => n.Contains("宿主未将")), "发送间隔内新点击覆盖旧目标和旧失败提示");
            string busy = scene.LastId;
            scene.Fail("window_busy");
            await Until(() => scene.Activations == 3, "收到明确的限速回执后补发一次");
            Check(scene.Target == scene.Ids[2] && scene.LastId != busy, "补发保留目标并分配新请求标识");
            scene.Fail("window_busy");
            await Task.Delay(160);
            Check(scene.Activations == 3 && scene.Focus == 0 && !scene.Fusion.Switching, "持续限速不循环发送");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            scene.Select(1);
            scene.Success();
            scene.Front = false;
            await Until(() => !scene.Fusion.Switching, "等待期间切回本地时取消末次选择");
            Check(scene.Activations == 1 && scene.Focus == 0, "失去前台后不发送也不激活播放器");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            scene.Front = false;
            scene.Success();
            Check(scene.Focus == 0 && !scene.Fusion.Switching, "回执抵达前用户切到本地时不交还焦点");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            scene.Select(1);
            scene.Entry(1).Close();
            scene.Success();
            Check(!scene.Fusion.Switching && scene.Focus == 0 && scene.Activations == 1, "关闭本地待切换入口后不激活旧目标");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            string active = scene.LastId;
            scene.Select(1);
            scene.Clock += 1500;
            scene.Fusion.Tick();
            scene.List(0, 2);
            scene.Success(active);
            Check(!scene.Fusion.Switching && scene.Focus == 0 && scene.Activations == 1, "目录刷新移除末次选择后只回收旧回执");
        }
        foreach (string error in new[] { "access_denied", "window_desktop", "window_unavailable" })
        {
            using BurstScene scene = new();
            scene.Select(0);
            scene.Select(1);
            scene.Fail(error);
            Check(!scene.Fusion.Running && !scene.Fusion.Switching && scene.Activations == 1 && Entries().Length == 0,
                "权限或桌面失效时清理在途和待发目标 " + error);
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            scene.Select(1);
            scene.Success();
            scene.Fusion.Stop(true);
            scene.Fusion.Start();
            scene.List(0, 1, 2);
            await Task.Delay(180);
            Check(scene.Activations == 1 && !scene.Fusion.Switching && scene.Focus == 0,
                "停用后立即重开，上一轮的等待动作不得发送到新会话");
        }
        using (BurstScene scene = new())
        {
            scene.Select(0);
            scene.Select(1);
            scene.Clock += 4100;
            scene.Fusion.Tick();
            Check(!scene.Fusion.Running && scene.Activations == 1 && scene.Focus == 0, "超时撤销所有待处理选择");
        }
        using (BurstScene scene = new())
        {
            // 同一次消息循环的 A、B、A。消息只发给本次创建的 WPF 入口，第三条必须排在 B 后。
            foreach (int index in new[] { 0, 1, 0 })
                SendMessageW(Handle(scene.Entry(index)), 0x0112, 0xf120, 0);
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            Check(scene.Activations > 0, "真实任务栏还原消息触发切换");
            scene.Clock += 200;
            scene.Success();
            if (scene.Fusion.Switching) scene.Success();
            Check(scene.Target == scene.Ids[0] && scene.Focus == 1 && !scene.Fusion.Switching, "同一消息循环的第三次还原最终选择 A");
        }
        using (BurstScene scene = new())
        {
            // Windows 11 的快速连点可以先送达 A、B 两条系统还原命令，再让 A 获得激活。
            // 这里单独投递最后的 WPF 激活回调，复现末次 A 没有伴随第二条 SC_RESTORE 的顺序。
            TaskbarEntry final = scene.Entry(0);
            SendMessageW(Handle(final), 0x0112, 0xf120, 0);
            SendMessageW(Handle(scene.Entry(1)), 0x0112, 0xf120, 0);
            typeof(TaskbarEntry).GetMethod("OnActivated", Members)!.Invoke(final, [EventArgs.Empty]);
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            scene.Clock += 200;
            scene.Success();
            if (scene.Fusion.Switching) scene.Success();
            Check(scene.Target == scene.Ids[0] && scene.Focus == 1 && !scene.Fusion.Switching,
                "还原 A、还原 B 后只激活 A，最终仍选择 A");
        }
        Check(Entries().Length == 0, "连续切换测试结束无任务栏入口残留");
    }
}
