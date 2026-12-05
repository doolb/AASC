using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.Host
{
    public static class PluginBootstrap
    {
        private static int started;
        private static readonly object gate = new object();
        private static PluginManager? manager;
        private static ManagementServer? server;
        private static HostMediaHub? media;
        private static bool stopped;

        public static void Start()
        {
            if (Interlocked.Exchange(ref started, 1) != 0) return;
            try
            {
                AppDomain.CurrentDomain.ProcessExit += (sender, args) => Stop();
                Task.Run((Action)Initialize);
            }
            catch (Exception ex) { Trace.TraceError("插件宿主引导失败：{0}", ex.GetType().Name); }
        }

        private static void Initialize()
        {
            lock (gate)
            {
                if (stopped) return;
                try
                {
                    string root = Environment.GetEnvironmentVariable("VD_PLUGIN_HOME") ??
                        Environment.GetEnvironmentVariable("VD_PLUGIN_HOME",EnvironmentVariableTarget.User) ??
                        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AASC", "VirtualDesktopStreamer");
                    root = Storage.ResolveRoot(root);
                    Directory.CreateDirectory(root);
                    string configPath = Path.Combine(root, "host.json");
                    HostConfig config = File.Exists(configPath) ? Storage.Read<HostConfig>(configPath) : new HostConfig();
                    config.Validate();
                    media = new HostMediaHub(new NativeMediaBackend(), config,
                        new HostAuthenticationSettings(config, configPath, Path.Combine(root, "admin-token.txt")));
                    manager = new PluginManager(root, () => new PluginRuntime(media));
                    manager.Restore();
                    if (!config.Enabled) return;
                    server = new ManagementServer(config, manager, Path.Combine(root, "admin-token.txt"));
                    server.Start();
                }
                catch (Exception ex)
                {
                    Trace.TraceError("插件宿主初始化失败：{0}", ex.GetType().Name);
                    server?.Dispose();
                    manager?.Dispose();
                    media?.Dispose();
                    media = null;
                    server = null;
                    manager = null;
                }
            }
        }

        public static void Stop()
        {
            lock (gate)
            {
                stopped = true;
                server?.Dispose();
                manager?.Dispose();
                media?.Dispose();
                media = null;
                server = null;
                manager = null;
            }
        }
    }
}
