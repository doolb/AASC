using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>读取活动DisplayConfig路径和物理显示模式，不改变宿主进程的DPI设置。</summary>
    internal static class DisplayTopology
    {
        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        private struct DisplayDevice
        {
            public int Size;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string Name;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Description;
            public uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Id;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Key;
        }
        [DllImport("user32.dll")] private static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
        [DllImport("user32.dll")] private static extern int QueryDisplayConfig(uint flags, ref uint paths, [Out] byte[] pathData, ref uint modes, [Out] byte[] modeData, IntPtr topology);
        [DllImport("user32.dll")] private static extern int DisplayConfigGetDeviceInfo([In, Out] byte[] request);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern bool EnumDisplayDevices(string? device, uint index, ref DisplayDevice data, uint flags);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern bool EnumDisplaySettingsEx(string? device, int index, [In, Out] byte[] mode, uint flags);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int ChangeDisplaySettingsEx(string device, [In] byte[] mode, IntPtr window, uint flags, IntPtr parameter);

        private static byte[] DeviceInfo(uint type, int size, byte[] paths, int adapterOffset, int idOffset)
        {
            var value = new byte[size];
            Buffer.BlockCopy(BitConverter.GetBytes(type), 0, value, 0, 4);
            Buffer.BlockCopy(BitConverter.GetBytes(size), 0, value, 4, 4);
            Buffer.BlockCopy(paths, adapterOffset, value, 8, 8);
            Buffer.BlockCopy(paths, idOffset, value, 16, 4);
            int result = DisplayConfigGetDeviceInfo(value);
            if (result != 0) throw new Win32Exception(result, "display_device_query_failed");
            return value;
        }
        private static string Text(byte[] value, int offset, int length) => Encoding.Unicode.GetString(value, offset, length).TrimEnd('\0');
        internal static byte[]? Mode(string? device, int index)
        {
            var value = new byte[220]; value[68] = 220;
            return EnumDisplaySettingsEx(device, index, value, 0) ? value : null;
        }
        internal static VirtualMonitorOutput[] Read()
        {
            // Windows路径结构为固定布局：PATH_INFO=72、MODE_INFO=64；只读取已核对的字段。
            for (int attempt = 0; attempt < 3; attempt++)
            {
                int result = GetDisplayConfigBufferSizes(2, out uint paths, out uint modes);
                if (result != 0) throw new Win32Exception(result, "display_topology_unknown");
                if (paths > 128 || modes > 384) throw new InvalidOperationException("display_topology_too_large");
                var pathData = new byte[Math.Max(1, paths) * 72];
                var modeData = new byte[Math.Max(1, modes) * 64];
                result = QueryDisplayConfig(2, ref paths, pathData, ref modes, modeData, IntPtr.Zero);
                if (result == 122) continue;
                if (result != 0) throw new Win32Exception(result, "display_topology_unknown");
                var outputs = new List<VirtualMonitorOutput>();
                for (int index = 0; index < paths; index++)
                {
                    int offset = index * 72;
                    var source = DeviceInfo(1, 84, pathData, offset, offset + 8);
                    var target = DeviceInfo(2, 420, pathData, offset + 20, offset + 28);
                    string name = Text(source, 20, 64);
                    string targetPath = Text(target, 164, 256);
                    var driver = Driver(name);
                    var mode = Mode(name, -1) ?? throw new InvalidOperationException("display_mode_unknown");
                    bool available = BitConverter.ToInt32(pathData, offset + 60) != 0;
                    bool forced = (BitConverter.ToUInt32(target, 20) & 2) != 0;
                    outputs.Add(new VirtualMonitorOutput {
                        Target = targetPath.Length > 0 ? targetPath : "forced:" + name,
                        Source = name, Name = Text(target, 36, 128), Driver = driver.Description,
                        VendorMonitor = driver.Id.StartsWith("Root\\vdvmd", StringComparison.OrdinalIgnoreCase),
                        Valid = available && !forced && targetPath.Length > 0 && (driver.Flags & 1) != 0,
                        Width = BitConverter.ToInt32(mode, 172), Height = BitConverter.ToInt32(mode, 176), RefreshRate = BitConverter.ToInt32(mode, 184)
                    });
                }
                return outputs.ToArray();
            }
            throw new InvalidOperationException("display_topology_changing");
        }
        private static DisplayDevice Driver(string name)
        {
            for (uint index = 0; index < 128; index++)
            {
                var device = new DisplayDevice { Size = Marshal.SizeOf(typeof(DisplayDevice)) };
                if (!EnumDisplayDevices(null, index, ref device, 0)) break;
                if (device.Name == name) return device;
            }
            throw new InvalidOperationException("display_driver_unknown");
        }
        internal static void SetMode(VirtualMonitorOutput output, int width, int height)
        {
            // 应用前再次确认目标；不能把热插拔后重用的DISPLAY编号指向第三方屏幕。
            var current = Read().SingleOrDefault(o => o.Target == output.Target && o.Source == output.Source && o.VendorMonitor && o.Valid)
                ?? throw new InvalidOperationException("vendor_monitor_not_found");
            var candidates = new List<byte[]>();
            for (int index = 0; index < 4096; index++)
            {
                var mode = Mode(current.Source, index);
                if (mode == null) break;
                if (BitConverter.ToInt32(mode, 172) == width && BitConverter.ToInt32(mode, 176) == height && BitConverter.ToInt32(mode, 168) == 32)
                    candidates.Add(mode);
            }
            var selected = candidates.OrderBy(m => Math.Abs(BitConverter.ToInt32(m, 184) - 60)).FirstOrDefault()
                ?? throw new ArgumentException("monitor_mode_unsupported");
            if (ChangeDisplaySettingsEx(current.Source, selected, IntPtr.Zero, 2, IntPtr.Zero) != 0)
                throw new InvalidOperationException("monitor_mode_rejected");
#if VD_SERVER
            const uint changeFlags = 0; // 会话副屏临时改分辨率，不写入注册表。
#else
            const uint changeFlags = 1;
#endif
            if (ChangeDisplaySettingsEx(current.Source, selected, IntPtr.Zero, changeFlags, IntPtr.Zero) != 0)
                throw new InvalidOperationException("monitor_mode_apply_failed");
        }
    }
}
