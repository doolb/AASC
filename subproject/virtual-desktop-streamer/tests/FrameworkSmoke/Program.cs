using System;
using System.IO;
using System.Linq;
using Aasc.Streamer.Plugin.Host;

internal static class Program
{
    private static int Main(string[] args)
    {
        string root = Path.Combine(Path.GetTempPath(), "aasc-framework-smoke-" + Guid.NewGuid().ToString("N"));
        try
        {
            if (args.Length != 1) throw new ArgumentException("需要诊断插件 DLL 路径");
            byte[] dll = File.ReadAllBytes(args[0]);
            using (PluginManager manager = new PluginManager(root))
            {
                manager.Upload("diagnostics", dll, Storage.Hash(dll), dll.Length);
                manager.Enable("diagnostics");
                if (!manager.List().Single().Running) throw new Exception("独立域未启动");
            }
            using (PluginManager manager = new PluginManager(root))
            {
                manager.Restore();
                if (!manager.List().Single().Running) throw new Exception("重启恢复失败");
                manager.Disable("diagnostics");
                if (manager.List().Single().Running || manager.List().Single().Enabled) throw new Exception("停用失败");
                // 验证影子复制及域卸载没有保留原 DLL 文件锁。
                manager.Upload("diagnostics", dll, Storage.Hash(dll), dll.Length);
            }
            string[] log = File.ReadAllLines(Path.Combine(root, "data", "diagnostics", "lifecycle.log"));
            if (log.Length != 4 || !log[0].Contains("Start") || !log[1].Contains("Stop") ||
                !log[2].Contains("Start") || !log[3].Contains("Stop")) throw new Exception("真实插件生命周期不匹配");
            Console.WriteLine("通过：真实 AppDomain 加载、Start/Stop、重启恢复、停用及 DLL 替换。");
            return 0;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }
}
