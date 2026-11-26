using Android.Content.Res;
using System.Runtime.Loader;
using System.Reflection;

namespace VirtualDesktopClient.Android;

internal static class VendorLoader
{
    private static readonly object Gate = new();
    private static bool initialized;

    // 用户提供的程序集以资源形式放入应用，启动时解压到应用私有缓存供运行时加载。
    public static void Initialize(AssetManager assets, string cacheDirectory, string filesDirectory)
    {
        lock (Gate)
        {
            if (initialized) return;
            var directory = Path.Combine(cacheDirectory, "vdassemblies"); Directory.CreateDirectory(directory);
            foreach (var name in assets.List("vdassemblies") ?? Array.Empty<string>())
            {
                if (!name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase) || Path.GetFileName(name) != name) continue;
                using var input = assets.Open("vdassemblies/" + name);
                using var output = File.Create(Path.Combine(directory, name)); input!.CopyTo(output);
            }
            AssemblyLoadContext.Default.Resolving += (context, name) =>
            {
                var path = Path.Combine(directory, name.Name + ".dll");
                return File.Exists(path) ? context.LoadFromAssemblyPath(path) : null;
            };
            var settingsPath = Path.Combine(filesDirectory, "vd-settings"); Directory.CreateDirectory(settingsPath);
            var helper = Assembly.Load("VirtualDesktop.Core").GetType("VirtualDesktop.Core.AssemblyHelper")!;
            helper.GetField("_userAppDataPath", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, settingsPath);
            helper.GetField("_productName", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, "Virtual Desktop Client");
            initialized = true;
        }
    }
}
