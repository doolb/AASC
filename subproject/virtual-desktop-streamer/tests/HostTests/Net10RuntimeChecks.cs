using Aasc.Streamer.Plugin.Dashboard;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;

internal static class Net10RuntimeChecks
{
    internal static void Run(string root, Action<bool, string> check)
    {
        // 使用实际 Dashboard 的嵌入式页面，避免普通替身掩盖 LoadContext 的 SDK 类型不一致问题。
        HostConfig local = new() { ListenAddress = "127.0.0.1", Port = 39890, UseReservedLoopbackPrefix = true };
        check(local.GetPrefixes().Single() == "http://+:39890/" && local.EffectiveAddress == "127.0.0.1",
            "HTTP.sys 保留前缀不改变回环地址");
        local.ListenAddress = "192.168.1.20";
        bool denied = false;
        try { local.GetPrefixes(); }
        catch (ArgumentException) { denied = true; }
        check(denied, "回环保留项拒绝绑定到局域网配置");
        const string id = "plugin-dashboard";
        string home = Path.Combine(root, "net10-runtime");
        byte[] bytes = File.ReadAllBytes(typeof(DashboardPlugin).Assembly.Location);
        using (PluginManager manager = new(home))
        {
            manager.Upload(id, bytes, Storage.Hash(bytes), bytes.Length);
            manager.Enable(id);
            check(manager.List().Single() is { Enabled: true, Running: true }, "NET10 实际插件启动");
            check(manager.GetPage(id, "/") is { Content.Length: > 200 }, "NET10 跨上下文页面回传");
            manager.Disable(id);
            check(manager.GetPage(id, "/") == null && !manager.List().Single().Running, "NET10 停用移除页面");
            manager.Upload(id, bytes, Storage.Hash(bytes), bytes.Length);
            manager.Enable(id);
        }
        using (PluginManager manager = new(home))
        {
            manager.Restore();
            check(manager.List().Single().Running && manager.GetPage(id, "/") != null, "NET10 恢复与重载");
        }
        using PluginRuntime invalid = new();
        try { invalid.Start(typeof(IStreamerPlugin).Assembly.Location, new PluginContext { Id = id, DataDirectory = home }); }
        catch (InvalidDataException)
        {
            check(invalid.GetPage("/") == null, "NET10 无有效入口时回收加载上下文");
            return;
        }
        throw new InvalidOperationException("缺少插件实现的 SDK 不能作为插件启动");
    }
}
