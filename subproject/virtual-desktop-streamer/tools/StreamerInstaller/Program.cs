using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Aasc.Streamer.Installer
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                if (args.Length == 1 && args[0] == "--verify")
                {
                    // 只在内存中解压并验证所有条目，不申请 UAC 或启动原安装程序。
                    InstallBundle.Open(null, _ => { });
                    return 0;
                }
                if (args.Length > 0) return args[0] == "--worker" ? InstallerSession.Work(args) : 2;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new SetupWindow());
                return 0;
            }
            catch (Exception ex)
            {
                if (args.Length == 0) MessageBox.Show(ex.Message, "安装程序", MessageBoxButtons.OK, MessageBoxIcon.Error);
                else Console.Error.WriteLine(ex.Message);
                return 1;
            }
        }

        internal static string ExistingInstall()
        {
            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            {
                using (RegistryKey machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view))
                using (RegistryKey? product = machine.OpenSubKey(@"SOFTWARE\Virtual Desktop, Inc.\Virtual Desktop Streamer"))
                {
                    string? registered = product?.GetValue("Path") as string;
                    if (!string.IsNullOrWhiteSpace(registered)) return registered!.TrimEnd('\\');
                }
            }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Virtual Desktop Streamer");
        }

        internal static string ExistingHome()
        {
            string? configured = Environment.GetEnvironmentVariable("VD_PLUGIN_HOME", EnvironmentVariableTarget.User);
            if (string.IsNullOrWhiteSpace(configured)) configured = Environment.GetEnvironmentVariable("VD_PLUGIN_HOME");
            if (!string.IsNullOrWhiteSpace(configured)) return ResolveExisting(configured!);

            List<string> locations = new List<string>();
            string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AASC", "VirtualDesktopStreamer");
            foreach (string path in new[] { local, InstallerPaths.DefaultHome, InstallerPaths.SteamDeckHome })
                if (InstallerPaths.HasSettings(path)) locations.Add(ResolveExisting(path));
            return InstallerPaths.SelectHome(null, locations);
        }

        // 仅在普通用户桌面探测已配置的根目录。历史机器用目录联接把 AppData 迁到了 D 盘，
        // 预填时解析一次真实位置，安装时继续拒绝新选路径和内部文件中的联接。
        private static string ResolveExisting(string path)
        {
            path = Environment.ExpandEnvironmentVariables(path).TrimEnd('\\');
            if (!Directory.Exists(path)) return path;
            using (SafeFileHandle handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero))
            {
                if (handle.IsInvalid) return path;
                StringBuilder actual = new StringBuilder(32768);
                uint count = GetFinalPathNameByHandle(handle, actual, (uint)actual.Capacity, 0);
                if (count == 0 || count >= actual.Capacity) return path;
                string result = actual.ToString();
                return result.StartsWith(@"\\?\", StringComparison.Ordinal) ? result.Substring(4) : result;
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
            uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint size, uint flags);
    }
}
