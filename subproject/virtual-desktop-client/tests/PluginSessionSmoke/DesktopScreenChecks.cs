using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class DesktopScreenChecks
{
    internal static async Task RunAsync()
    {
        int count = 0;
        void Check(bool ok, string label)
        {
            if (!ok) throw new Exception("切屏 " + label);
            count++;
        }
        DesktopDisplays chooser = new();
        object[] screens = [
            new { index = 0, primary = true, width = 1920, height = 1080 },
            new { index = 1, primary = false, width = 800, height = 600 }
        ];
        JsonElement Ready() => JsonSerializer.SerializeToElement(new { desktop = true, access = new[] { "display" }, screens, monitor = 0 });
        JsonElement Current(string? id, int monitor, string scope = "desktop.monitor") =>
            JsonSerializer.SerializeToElement(new { type = "config.current", id, scope, data = JsonSerializer.Serialize(new { monitor }) });
        string Id(object message)
        {
            JsonElement request = JsonSerializer.SerializeToElement(message);
            Check(request.GetProperty("scope").GetString() == "desktop.monitor" && request.GetProperty("target").GetString() == "1",
                "发送序号和独立作用域");
            return request.GetProperty("id").GetString()!;
        }

        chooser.Bind(JsonSerializer.SerializeToElement(new { desktop = true, screens }));
        Check(!chooser.CanSelect, "缺少权限时禁用");
        chooser.Bind(JsonSerializer.SerializeToElement(new { desktop = true, screens, access = new[] { "settings" } }));
        Check(!chooser.CanSelect, "编码设置不能代替显示授权");
        foreach (object item in new object[] { new { index = 0 }, new { index = 1, width = 1, height = 100 }, screens[0], new { width = "128", height = 800, index = 1 } })
        {
            chooser.Bind(JsonSerializer.SerializeToElement(new { desktop = true, access = new[] { "display" }, screens = new[] { screens[0], item } }));
            Check(chooser.Labels.Length == 0 && !chooser.CanSelect, "整组禁用无效屏幕");
        }
        chooser.Bind(Ready());
        Check(chooser.CanSelect && chooser.Selected == 0 && chooser.Labels[0].Contains("主屏") && chooser.Labels[1].Contains("800 × 600"),
            "授权列表与当前屏幕");
        string ack = "";
        Task changed = chooser.ChangeAsync(1, message => { ack = Id(message); return Task.CompletedTask; });
        chooser.Receive(Current(null, 1));
        Check(chooser.Selected == 1 && !changed.IsCompleted && chooser.Busy, "广播只更新选择");
        chooser.Receive(Current(ack, 0, "browser.media"));
        chooser.Receive(Current(ack, 64));
        Check(chooser.Selected == 1 && !changed.IsCompleted, "无关或越界数据不能确认");
        chooser.Receive(Current(ack, 1));
        await changed;
        Check(!chooser.Busy && chooser.Selected == 1, "确认本次切屏");
        chooser.Bind(Ready());
        chooser.Receive(Current(ack, 1));
        Check(chooser.Selected == 0, "过期回执不能覆盖重连");
        try
        {
            await chooser.ChangeAsync(1, message =>
            {
                Check(chooser.Receive(JsonSerializer.SerializeToElement(new { type = "operation.error", id = Id(message) })), "消费本次拒绝");
                return Task.CompletedTask;
            });
            throw new Exception("切屏错误未报告");
        }
        catch (InvalidOperationException) { Check(!chooser.Busy && chooser.Selected == 0, "失败保留权威值"); }
        Task pending = chooser.ChangeAsync(1, _ => Task.CompletedTask);
        chooser.Bind(default);
        try { await pending; throw new Exception("切屏未随断线取消"); }
        catch (OperationCanceledException) { Check(!chooser.Busy && !chooser.CanSelect, "断线取消"); }
        Console.WriteLine("独立桌面切屏检查通过 " + count);
    }
}
