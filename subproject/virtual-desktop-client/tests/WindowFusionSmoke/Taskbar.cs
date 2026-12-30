extern alias Host;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient;
using WindowsTaskbar = Host::Aasc.Streamer.Plugin.RemoteGamepad.WindowsTaskbar;

internal static partial class FusionSmoke
{
    private static void CheckTaskbarReplies()
    {
        long time=100;
        List<JsonElement> sent=[];
        TaskbarFusion fusion=new(message=>
        {
            sent.Add(JsonSerializer.SerializeToElement(message));
            return Task.CompletedTask;
        },()=>Task.FromResult(true),()=>{},_=>{},()=>time) { CanAutoHide=true };
        string revision=Guid.NewGuid().ToString("N");
        string Last()=>sent.Last().GetProperty("id").GetString()!;
        void Reply(string? status,string? id=null) =>
            TaskbarFusion.Route(fusion,JsonSerializer.SerializeToElement(new {
                type="window.current",id=id??Last(),windowRevision=revision,taskbarStatus=status
            }));
        void Step(long ms) { time+=ms; fusion.Tick(); }
        fusion.Start();
        TaskbarFusion.Route(fusion,JsonSerializer.SerializeToElement(new {
            type="window.current",id=Last(),windowRevision=revision,windows=Array.Empty<object>()
        }));
        Check(!fusion.AutoHide && !sent.Single().TryGetProperty("taskbarAutoHide",out _),"空闲清单不影响任务栏");
        fusion.SetAutoHide(true);
        Step(399);
        Check(sent.Count==1,"复用清单节流");
        Step(101);
        string old=Last();
        Check(sent.Last().GetProperty("taskbarAutoHide").GetBoolean(),"合并开启请求");
        fusion.SetAutoHide(false);
        Reply("enabled");
        Check(!fusion.AutoHide && fusion.TaskbarNotice.Contains("取消"),"迟到的确认不能覆盖最新选择");
        Step(500);
        Check(!sent.Last().GetProperty("taskbarAutoHide").GetBoolean(),"明确发送取消");
        Reply("shared");
        Reply("enabled",old);
        Check(!fusion.AutoHide && fusion.TaskbarNotice.Contains("其他连接"),"其他连接仍使用，忽略旧回执");
        fusion.SetAutoHide(true);
        Step(500);
        TaskbarFusion.Route(fusion,JsonSerializer.SerializeToElement(new { type="operation.error",id=Last(),error="window_busy" }));
        Step(1500);
        Check(sent.Last().GetProperty("taskbarAutoHide").GetBoolean(),"限速未执行的申请保留一次意愿");
        Reply("enabled");
        Check(fusion.AutoHide && fusion.TaskbarNotice.Contains("自动隐藏已开启"),"清单版本未变仍处理任务栏状态");
        Step(1500);
        Check(!sent.Last().TryGetProperty("taskbarAutoHide",out _),"已确认状态只保活，不重复开启");
        Reply("visible");
        Check(fusion.AutoHide && fusion.TaskbarNotice.Contains("仍可见"),"应用提醒不会被误报为任务栏已收起");
        Step(1500);
        Reply("changed");
        Step(1500);
        Check(!fusion.AutoHide && !sent.Last().TryGetProperty("taskbarAutoHide",out _),"手动设置优先");
        Reply(null);
        fusion.SetAutoHide(true);
        Step(500);
        Reply("existing");
        Check(fusion.AutoHide && fusion.TaskbarNotice.Contains("原已开启"),"保留原已开启的设置");
        Step(1500);
        Reply("private-text");
        Step(500);
        Check(!fusion.AutoHide && !fusion.TaskbarNotice.Contains("private-text") &&
            !sent.Last().GetProperty("taskbarAutoHide").GetBoolean(),"未知状态只显示本地提示，主动撤销");
        Reply(null);
        Step(1500);
        Check(!sent.Last().TryGetProperty("taskbarAutoHide",out _),"撤销确认缺失不循环重试");
        fusion.Stop(true);
        Check(!fusion.AutoHide && sent.Last().GetProperty("type").GetString()=="window.release","停用融合释放设置");
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WorkRect { internal int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    private static extern bool SystemParametersInfoW(uint action,uint param,out WorkRect area,uint flags);

    private static (int Width,int Height) WorkArea()
    {
        if (!SystemParametersInfoW(48,0,out WorkRect rect,0)) throw new InvalidOperationException("无法读取工作区");
        return (rect.Right-rect.Left,rect.Bottom-rect.Top);
    }

    // 仅显式启用的同机 Windows 隔离测试读取实际外壳。所有变更都从已连接的 WPF 开关触发，
    // 观察端只读取并核对，不替远端插件写入。测试结束前必须看到系统设置和工作区都已恢复。
    private static async Task ExerciseWindowsTaskbarAsync(NativeVideoWindow window)
    {
        Check(Environment.GetEnvironmentVariable("VD_ISOLATED_DESKTOP_TEST")=="1","已确认隔离桌面");
        WindowsTaskbar local=new();
        Host::Aasc.Streamer.Plugin.RemoteGamepad.TaskbarState before=local.Read();
        (int Width,int Height) initial=WorkArea();
        CheckBox fusion=ReadField<CheckBox>(window,"FusionToggle");
        CheckBox option=ReadField<CheckBox>(window,"RemoteTaskbarToggle");
        TextBlock hint=ReadField<TextBlock>(window,"RemoteTaskbarNotice");
        void Drawer(bool show)=>window.GetType().GetMethod("SetDrawer",Members)!.Invoke(window,[show]);
        Drawer(true);
        try
        {
            await Until(()=>fusion.IsVisible && fusion.IsEnabled,"融合已就绪");
            Toggle(fusion,true);
            await Until(()=>ReadField<TaskbarFusion>(window,"fusion").HasList,"真实窗口清单");
            if (Environment.GetEnvironmentVariable("VD_ISOLATED_TASKBAR_TEST")=="denied")
            {
                Check(!option.IsVisible && before.Flags==local.Read().Flags,"无设置授权时仍可融合，自动隐藏不可见");
                return;
            }
            option.BringIntoView();
            window.UpdateLayout();
            Check(option.IsVisible && option.ActualWidth>100 && option.IsChecked==false && local.Read().Flags==before.Flags,
                "真实界面可见且默认关闭");
            Stopwatch timer=Stopwatch.StartNew();
            Toggle(option,true);
            await Until(()=>option.IsChecked==true && local.Read().Hidden &&
                hint.Text.Contains(before.Hidden?"原已开启":"自动隐藏已开启"),"WPF 和 Windows 均确认启用",8000);
            if (!before.Hidden)
                await Until(()=>WorkArea().Height>initial.Height || WorkArea().Width>initial.Width,"Windows 扩大工作区");
            Console.WriteLine($"TASKBAR initial={initial} enabled={WorkArea()} ms={timer.ElapsedMilliseconds}");
            if (Environment.GetEnvironmentVariable("VD_ISOLATED_FUSION_EVIDENCE")=="1")
            {
                // 不截取整屏。等待一次真实保活，以外壳当时是否展开核对回执，只保留融合面板。
                await Task.Delay(2000);
                await Until(()=>option.IsChecked==true && (before.Hidden ||
                    (local.Read().Revealed ? hint.Text.Contains("仍可见") : hint.Text.Contains("屏幕边缘"))),
                    "开关提示与远程任务栏当前可见状态一致");
                RecordDrawer(ReadField<Border>(window,"FusionPanel"));
            }
            timer.Restart();
            Toggle(option,false);
            await Until(()=>option.IsChecked==false && hint.Text.Contains("已取消") &&
                before.Flags==local.Read().Flags && WorkArea()==initial,"取消后工作区恢复",8000);
            Console.WriteLine($"TASKBAR cancelled={WorkArea()} ms={timer.ElapsedMilliseconds}");
            Toggle(option,true);
            await Until(()=>local.Read().Hidden && hint.Text.Contains(before.Hidden?"原已开启":"自动隐藏已开启"),
                "允许再次申请",8000);
            timer.Restart();
            Toggle(fusion,false);
            await Until(()=>!option.IsVisible && option.IsChecked==false && local.Read().Flags==before.Flags &&
                WorkArea()==initial,"停用融合回收自动隐藏并恢复工作区",8000);
            Console.WriteLine($"TASKBAR released={WorkArea()} ms={timer.ElapsedMilliseconds}");
        }
        finally
        {
            if (fusion.IsChecked==true) Toggle(fusion,false);
            Drawer(false);
        }
    }
}
