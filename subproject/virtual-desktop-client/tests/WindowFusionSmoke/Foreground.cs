extern alias Host;

using System.Diagnostics;
using System.Text.Json;
using System.Windows;
using Host::Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Media;

internal static partial class FusionSmoke
{
    private static async Task TestInterruptedFocusAsync()
    {
        // 先让异进程窗口暂时不处理消息，在宿主等待恢复时把前台交给另一个测试窗口。
        // 只看错误回执会漏掉后台积压的显示命令，因此还要等到 UI 线程恢复后再验一次。
        string stamp = Guid.NewGuid().ToString("N");
        using Process fixture = Launch(stamp, allowSlow:true);
        Scoped platform = new(fixture,stamp);
        Window owner = new() { Width=400, Height=245, Title="VD focus check" };
        Window other = new() { Width=320, Height=205, Title="VD interruption" };
        nint control = 0;
        try
        {
            owner.Show();
            await Until(() => platform.List().Count==2,"取得临时窗口身份",9000);
            DesktopWindow target = platform.List().Single(row => row.Title==stamp+"Editor");
            control = platform.List().Single(row => row.Title==stamp+"Fixed").Handle;
            Check(IsIconic(target.Handle) && GetForegroundWindow()==Handle(owner),"中断测试的目标在后台且最小化");
            using EventWaitHandle paused = new(false,EventResetMode.AutoReset,"Local\\VD.Restore."+stamp);
            SendStep(control,fixture,Step.SlowRestore);
            Check(await Task.Run(() => paused.WaitOne(3000)), "慢窗口已暂停消息处理");
            Task<bool> activation = platform.ActivateAsync(target,()=>true,default);
            await Task.Delay(60);
            other.Owner=owner;
            other.Show();
            Check(GetForegroundWindow()==Handle(other), "独立提示窗口在等待还原时进入前台");
            try
            {
                await activation;
                throw new InvalidOperationException("切换被打断后不能报告成功");
            }
            catch (WindowFailure failure)
            {
                Check(failure.Message=="window_focus" && failure.FocusReason=="interrupted","返回固定的中断原因");
            }
            await Task.Delay(720);
            Check(GetForegroundWindow()==Handle(other) && IsIconic(target.Handle),
                "应用恢复处理消息后仍未执行过期的还原命令");
            SendStep(control,fixture,Step.SlowRestore);
            Check(await Task.Run(() => paused.WaitOne(3000)), "同一目标再次暂停消息处理");
            Check(await platform.ActivateAsync(target,()=>true,default) && GetForegroundWindow()==target.Handle &&
                IsZoomed(target.Handle),"明确重新选择后可以等待慢窗口恢复并最大化");
        }
        finally
        {
            other.Close();
            owner.Close();
            if (!fixture.HasExited && control!=0) SendStep(control,fixture,Step.Exit);
            if (!fixture.WaitForExit(3000)) fixture.Kill();
        }
    }

    // 宿主、先前的前台和新目标属于不同进程。只从当前认证目录提取两个随机标题，
    // 每次操作前再核对窗口句柄和所属进程，日志只留颜色、耗时和实际结果。
    private static async Task CheckVisibleWindowsAsync(Func<string,string?,Task<JsonElement>> request,
        NativePlayback player, OfficeCanvas canvas, nint initial)
    {
        string redName = Guid.NewGuid().ToString("N"), blueName = Guid.NewGuid().ToString("N");
        using Process red = Launch(redName,"--red-window");
        Process? blue = null;
        try
        {
            blue = Launch(blueName,"--blue-window");
            bool Ready(Process process,string title)
            {
                process.Refresh();
                return !process.HasExited && process.MainWindowHandle != 0 && process.MainWindowTitle==title;
            }
            await Until(() => Ready(red,redName) && Ready(blue,blueName), "两个独立进程创建可见的普通窗口", 9000);
            await Task.Delay(520);
            JsonElement list = await request("window.list",null);
            string Id(string title) => list.GetProperty("windows").EnumerateArray()
                .Single(item => item.GetProperty("title").GetString()==title).GetProperty("id").GetString()!;
            string redId = Id(redName), blueId = Id(blueName);
            nint expected = initial;
            for (int index=0; index<4; index++)
            {
                bool isRed = index%2==0;
                Process target = isRed ? red : blue;
                string label = isRed ? "红色" : "蓝色";
                await Task.Delay(155);
                if (!Ready(target,isRed ? redName : blueName)) throw new InvalidOperationException("测试窗口已关闭");
                nint handle = target.MainWindowHandle;
                GetWindowThreadProcessId(handle,out uint pid);
                Check(pid==target.Id && GetForegroundWindow()==expected && handle!=expected &&
                    !IsIconic(handle) && IsZoomed(handle)==(index>=2), "切换前核对前台及目标初始状态 "+label);
                long before = player.DecodedCount;
                Stopwatch clock = Stopwatch.StartNew();
                JsonElement reply = await request("window.activate",isRed ? redId : blueId);
                long activation = clock.ElapsedMilliseconds;
                Check(reply.GetProperty("type").GetString()=="window.activated" &&
                    reply.GetProperty("maximized").GetBoolean() && IsZoomed(handle) &&
                    GetForegroundWindow()==handle, "宿主回执与实际前台、最大化一致 "+label);
                bool Updated()
                {
                    // 确认解码到新画面的多个区域，排除上一帧、任务栏图标或尚未最大化的小窗口。
                    if (player.DecodedCount<=before || GetForegroundWindow()!=handle) return false;
                    byte[] pixels = canvas.Pixels;
                    foreach (int x in new[]{1,3})
                    {
                        int pos = (canvas.Width*x/4+canvas.Width*(canvas.Height/2))*4;
                        if (pos+3>=pixels.Length || pixels[pos+(isRed ? 2 : 0)] < pixels[pos+(isRed ? 0 : 2)]+70)
                            return false;
                    }
                    return true;
                }
                await Until(Updated,"当前办公画布收到前台进程的真实画面 "+label,4500);
                Console.WriteLine($"前台切换 {index+1} 确认 {activation} ms 画布 {clock.ElapsedMilliseconds} ms");
                expected = handle;
            }
        }
        finally
        {
            // 只关闭本轮启动的测试进程。异常场景同样回收，不能波及同名程序或用户文档。
            foreach (Process? process in new[]{blue,red})
            {
                if (process==null || process.HasExited) continue;
                process.CloseMainWindow();
                if (!process.WaitForExit(2500)) process.Kill();
            }
            blue?.Dispose();
        }
    }
}
