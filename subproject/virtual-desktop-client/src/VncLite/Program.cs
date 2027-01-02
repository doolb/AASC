using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace VirtualDesktopClient.VncLite
{
    internal static class LiteBuildInfo
    {
        // 构建脚本可在打包时覆盖版本序号；默认采用固定基线。
        internal const long Serial = 2027010202;
        internal const string Version = "0.1.1";
    }

    internal static class Program
    {
        private static Assembly? cachedBouncyCastle;
        private static readonly object loadGate = new object();

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static int Main(string[] args)
        {
            // 必须在进入任何引用 BouncyCastle 类型的方法前注册程序集解析。
            AppDomain.CurrentDomain.AssemblyResolve += ResolveEmbeddedAssembly;
            TryCleanupOldBinary(args);
            try { SetProcessDPIAware(); } catch { }
            System.Net.ServicePointManager.SecurityProtocol |=
                System.Net.SecurityProtocolType.Tls12 | (System.Net.SecurityProtocolType)12288;

            if (args.Length > 0 && string.Equals(args[0], "--self-check", StringComparison.OrdinalIgnoreCase))
            {
                return SelfCheck.Run();
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
            return 0;
        }

        private static Assembly? ResolveEmbeddedAssembly(object? sender, ResolveEventArgs args)
        {
            string requested = new AssemblyName(args.Name).Name ?? "";
            if (!string.Equals(requested, "BouncyCastle.Cryptography", StringComparison.OrdinalIgnoreCase))
                return null;
            lock (loadGate)
            {
                if (cachedBouncyCastle != null) return cachedBouncyCastle;
                using Stream? raw = Assembly.GetExecutingAssembly()
                    .GetManifestResourceStream("embedded/BouncyCastle.Cryptography.dll.gz");
                if (raw == null) return null;
                using var gz = new GZipStream(raw, CompressionMode.Decompress);
                using var ms = new MemoryStream(5 * 1024 * 1024);
                gz.CopyTo(ms);
                cachedBouncyCastle = Assembly.Load(ms.ToArray());
                return cachedBouncyCastle;
            }
        }

        private static void TryCleanupOldBinary(string[] args)
        {
            bool cleanup = false;
            foreach (string arg in args)
                if (string.Equals(arg, "--cleanup-old", StringComparison.OrdinalIgnoreCase))
                    cleanup = true;
            if (!cleanup) return;
            string oldPath = Application.ExecutablePath + ".old";
            for (int i = 0; i < 8; i++)
            {
                try
                {
                    if (!File.Exists(oldPath)) return;
                    File.Delete(oldPath);
                    return;
                }
                catch { Thread.Sleep(250); }
            }
        }
    }
}
