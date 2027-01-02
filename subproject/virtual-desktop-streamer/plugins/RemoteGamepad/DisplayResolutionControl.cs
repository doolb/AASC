using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>单个 32 位物理显示模式快照（宽、高、刷新率）。</summary>
    internal readonly struct DisplayModeInfo : IEquatable<DisplayModeInfo>
    {
        internal readonly int Width, Height, RefreshRate;
        internal DisplayModeInfo(int width, int height, int refreshRate)
        {
            Width = width;
            Height = height;
            RefreshRate = refreshRate;
        }
        internal bool Valid => Width > 0 && Height > 0;
        public bool Equals(DisplayModeInfo other) => Width == other.Width && Height == other.Height && RefreshRate == other.RefreshRate;
        public override bool Equals(object? obj) => obj is DisplayModeInfo other && Equals(other);
        public override int GetHashCode() => ((Width * 397) ^ Height) * 397 ^ RefreshRate;
    }

    /// <summary>返回给客户端的权威远程分辨率状态（JSON 序列化载荷）。</summary>
    [DataContract]
    public sealed class DisplayResolutionState
    {
        [DataMember(Name = "supported")] public bool Supported { get; set; }
        [DataMember(Name = "active", EmitDefaultValue = false)] public bool Active { get; set; }
        [DataMember(Name = "exact", EmitDefaultValue = false)] public bool Exact { get; set; }
        [DataMember(Name = "source", EmitDefaultValue = false)] public string? Source { get; set; }
        [DataMember(Name = "width")] public int Width { get; set; }
        [DataMember(Name = "height")] public int Height { get; set; }
        [DataMember(Name = "refreshRate", EmitDefaultValue = false)] public int RefreshRate { get; set; }
        [DataMember(Name = "originalWidth", EmitDefaultValue = false)] public int OriginalWidth { get; set; }
        [DataMember(Name = "originalHeight", EmitDefaultValue = false)] public int OriginalHeight { get; set; }
        [DataMember(Name = "maxWidth", EmitDefaultValue = false)] public int MaxWidth { get; set; }
        [DataMember(Name = "maxHeight", EmitDefaultValue = false)] public int MaxHeight { get; set; }
        [DataMember(Name = "error", EmitDefaultValue = false)] public string? Error { get; set; }
    }

    /// <summary>可替换的操作系统显示模式读写边界，便于 HostTests 在非 Windows/无交互桌面下验证策略 A。</summary>
    internal interface IDisplayResolutionBackend
    {
        bool Supported { get; }
        bool TryReadPrimary(out string deviceName, out DisplayModeInfo current, out DisplayModeInfo[] modes);
        DisplayModeInfo[] EnumerateModes(string deviceName);
        bool ApplyDynamicMode(string deviceName, DisplayModeInfo target, out DisplayModeInfo actual);
        bool SetPrimaryDisplay(string targetDeviceName);
    }

    /// <summary>可选动态自定义模式扩展（如 Linux X11 XRandR --newmode/--addmode），仅在内存生效，恢复时自动清理。</summary>
    internal interface ICustomDisplayResolutionBackend : IDisplayResolutionBackend
    {
        bool TryApplyCustomMode(string deviceName, int width, int height, out DisplayModeInfo actual);
        void CleanupUnusedModes();
    }

    /// <summary>Windows 原生动态显示模式后端：全程使用动态模式切换与纯内存主屏平移，绝不写入系统注册表。</summary>
    internal sealed class WindowsDisplayResolutionBackend : IDisplayResolutionBackend
    {
        internal static bool IsSupported =>
            Environment.OSVersion.Platform == PlatformID.Win32NT && Environment.UserInteractive;

        public bool Supported => IsSupported;

        private const int EnumCurrentSettings = -1;
        private const uint DisplayDeviceAttached = 0x1;
        private const uint DisplayDevicePrimary = 0x4;
        private const uint EdsRotatedMode = 0x4;
        private const uint DmDisplayOrientationFlag = 0x00000080u;
        private const uint CdsDynamic = 0x0;
        private const uint CdsTest = 0x2;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct DisplayDeviceW
        {
            public int Size;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Name;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
            public uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Id;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Key;
        }

        private const uint QdcOnlyActivePaths = 2;
        private const uint SdcApply = 0x00000080u;
        private const uint SdcUseSuppliedDisplayConfig = 0x00000020u;
        private const uint SdcAllowChanges = 0x00000400u;

        [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool EnumDisplayDevicesW(string? device, uint index, ref DisplayDeviceW data, uint flags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool EnumDisplaySettingsExW(string? device, int modeNum, [In, Out] byte[] mode, uint flags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int ChangeDisplaySettingsExW(string? device, [In] byte[]? mode, IntPtr hwnd, uint flags, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern int GetDisplayConfigBufferSizes(uint flags, out uint pathCount, out uint modeCount);

        [DllImport("user32.dll")]
        private static extern int QueryDisplayConfig(uint flags, ref uint pathCount, [Out] byte[] paths, ref uint modeCount, [Out] byte[] modes, IntPtr topology);

        [DllImport("user32.dll")]
        private static extern int DisplayConfigGetDeviceInfo([In, Out] byte[] request);

        [DllImport("user32.dll")]
        private static extern int SetDisplayConfig(uint pathCount, [In] byte[] paths, uint modeCount, [In] byte[] modes, uint flags);

        private static byte[]? ReadRawMode(string deviceName, int index, uint flags = 0)
        {
            byte[] mode = new byte[220];
            mode[68] = 220; // dmSize = 220 (DEVMODEW)
            return EnumDisplaySettingsExW(deviceName, index, mode, flags) ? mode : null;
        }

        /// <summary>读取 DEVMODEW 的当前旋转方向（offset 84），用于在旋转屏（如 Steam Deck）上保持方向不翻转。</summary>
        internal static int ReadOrientation(byte[] raw) =>
            raw != null && raw.Length >= 88 && (BitConverter.ToUInt32(raw, 72) & DmDisplayOrientationFlag) != 0
                ? BitConverter.ToInt32(raw, 84)
                : 0;

        private static DisplayModeInfo ParseMode(byte[] raw) =>
            new DisplayModeInfo(
                BitConverter.ToInt32(raw, 172),
                BitConverter.ToInt32(raw, 176),
                BitConverter.ToInt32(raw, 184));

        public bool TryReadPrimary(out string deviceName, out DisplayModeInfo current, out DisplayModeInfo[] modes)
        {
            deviceName = "";
            current = default;
            modes = Array.Empty<DisplayModeInfo>();
            if (!Supported) return false;
            try
            {
                for (uint i = 0; i < 64; i++)
                {
                    var dev = new DisplayDeviceW { Size = Marshal.SizeOf(typeof(DisplayDeviceW)) };
                    if (!EnumDisplayDevicesW(null, i, ref dev, 0)) break;
                    if ((dev.Flags & (DisplayDeviceAttached | DisplayDevicePrimary)) != (DisplayDeviceAttached | DisplayDevicePrimary))
                        continue;
                    byte[]? curRaw = ReadRawMode(dev.Name, EnumCurrentSettings);
                    if (curRaw == null) return false;
                    deviceName = dev.Name;
                    current = ParseMode(curRaw);
                    modes = EnumerateModes(dev.Name);
                    return current.Valid;
                }
            }
            catch (Exception) { }
            return false;
        }

        private static DisplayModeInfo[] ScanModes(string deviceName, uint flags, int wantOrient, bool requireOrient)
        {
            List<DisplayModeInfo> list = new List<DisplayModeInfo>();
            HashSet<long> seen = new HashSet<long>();
            for (int index = 0; index < 4096; index++)
            {
                byte[]? raw = ReadRawMode(deviceName, index, flags);
                if (raw == null) break;
                if (BitConverter.ToInt32(raw, 168) != 32) continue; // 仅接受 32 位色深
                if (requireOrient && ReadOrientation(raw) != wantOrient) continue;
                DisplayModeInfo info = ParseMode(raw);
                if (info.Width < 640 || info.Height < 480 || info.Width > 7680 || info.Height > 4320 ||
                    (info.Width & 1) != 0 || (info.Height & 1) != 0) continue;
                long key = ((long)info.Width << 32) | ((long)info.Height << 12) | (uint)(info.RefreshRate & 0xFFF);
                if (seen.Add(key)) list.Add(info);
            }
            return list.ToArray();
        }

        public DisplayModeInfo[] EnumerateModes(string deviceName)
        {
            if (!Supported || string.IsNullOrEmpty(deviceName)) return Array.Empty<DisplayModeInfo>();
            byte[]? curRaw = ReadRawMode(deviceName, EnumCurrentSettings);
            int wantOrient = curRaw != null ? ReadOrientation(curRaw) : 0;
            // 优先使用 EDS_ROTATEDMODE (0x4) 枚举当前旋转方向下的全部受支持模式，避免掌机/竖屏漏掉横屏分辨率。
            DisplayModeInfo[] rotated = ScanModes(deviceName, EdsRotatedMode, wantOrient, requireOrient: true);
            if (rotated.Length > 0) return rotated;
            DisplayModeInfo[] fallback = ScanModes(deviceName, 0, wantOrient, requireOrient: wantOrient != 0);
            return fallback.Length > 0 || wantOrient != 0 ? fallback : ScanModes(deviceName, 0, 0, requireOrient: false);
        }

        private static byte[]? FindBestRawMode(string deviceName, uint flags, int wantOrient, bool requireOrient, DisplayModeInfo target)
        {
            byte[]? bestRaw = null;
            int bestDiff = int.MaxValue;
            int wantHz = target.RefreshRate > 0 ? target.RefreshRate : 60;
            for (int index = 0; index < 4096; index++)
            {
                byte[]? raw = ReadRawMode(deviceName, index, flags);
                if (raw == null) break;
                if (BitConverter.ToInt32(raw, 168) != 32) continue;
                if (requireOrient && ReadOrientation(raw) != wantOrient) continue;
                int w = BitConverter.ToInt32(raw, 172);
                int h = BitConverter.ToInt32(raw, 176);
                if (w != target.Width || h != target.Height) continue;
                int hz = BitConverter.ToInt32(raw, 184);
                int diff = Math.Abs(hz - wantHz);
                if (bestRaw == null || diff < bestDiff)
                {
                    bestRaw = raw;
                    bestDiff = diff;
                }
            }
            return bestRaw;
        }

        public bool ApplyDynamicMode(string deviceName, DisplayModeInfo target, out DisplayModeInfo actual)
        {
            actual = default;
            if (!Supported || string.IsNullOrEmpty(deviceName) || !target.Valid) return false;
            try
            {
                byte[]? curRaw = ReadRawMode(deviceName, EnumCurrentSettings);
                int wantOrient = curRaw != null ? ReadOrientation(curRaw) : 0;
                byte[]? bestRaw = FindBestRawMode(deviceName, EdsRotatedMode, wantOrient, requireOrient: true, target)
                    ?? FindBestRawMode(deviceName, 0, wantOrient, requireOrient: wantOrient != 0, target)
                    ?? (wantOrient == 0 ? FindBestRawMode(deviceName, 0, 0, requireOrient: false, target) : null);
                if (bestRaw == null) return false;
                if (ChangeDisplaySettingsExW(deviceName, bestRaw, IntPtr.Zero, CdsTest, IntPtr.Zero) != 0) return false;
                if (ChangeDisplaySettingsExW(deviceName, bestRaw, IntPtr.Zero, CdsDynamic, IntPtr.Zero) != 0) return false;
                byte[]? after = ReadRawMode(deviceName, EnumCurrentSettings);
                if (after == null) return false;
                actual = ParseMode(after);
                return actual.Width == target.Width && actual.Height == target.Height;
            }
            catch (Exception) { return false; }
        }

        /// <summary>
        /// 通过 Windows DisplayConfig (SetDisplayConfig，不含 SDC_SAVE_TO_DATABASE) 纯内存动态切换主屏，绝不写注册表。
        /// </summary>
        public bool SetPrimaryDisplay(string targetDeviceName)
        {
            if (!Supported || string.IsNullOrEmpty(targetDeviceName)) return false;
            try
            {
                for (int attempt = 0; attempt < 3; attempt++)
                {
                    if (GetDisplayConfigBufferSizes(QdcOnlyActivePaths, out uint pathCount, out uint modeCount) != 0)
                        return false;
                    if (pathCount == 0 || pathCount > 128 || modeCount == 0 || modeCount > 384)
                        return false;
                    byte[] pathData = new byte[pathCount * 72];
                    byte[] modeData = new byte[modeCount * 64];
                    int qRes = QueryDisplayConfig(QdcOnlyActivePaths, ref pathCount, pathData, ref modeCount, modeData, IntPtr.Zero);
                    if (qRes == 122) continue; // ERROR_INSUFFICIENT_BUFFER
                    if (qRes != 0) return false;

                    int targetModeIdx = -1;
                    for (int p = 0; p < pathCount; p++)
                    {
                        int pOff = p * 72;
                        byte[] srcReq = new byte[84];
                        Buffer.BlockCopy(BitConverter.GetBytes(1u), 0, srcReq, 0, 4); // GET_SOURCE_NAME
                        Buffer.BlockCopy(BitConverter.GetBytes(84u), 0, srcReq, 4, 4);
                        Buffer.BlockCopy(pathData, pOff, srcReq, 8, 8);               // adapterId
                        Buffer.BlockCopy(pathData, pOff + 8, srcReq, 16, 4);          // sourceId
                        if (DisplayConfigGetDeviceInfo(srcReq) != 0) continue;
                        string gdiName = System.Text.Encoding.Unicode.GetString(srcReq, 20, 64).TrimEnd('\0');
                        if (!string.Equals(gdiName, targetDeviceName, StringComparison.OrdinalIgnoreCase)) continue;
                        uint mIdx = BitConverter.ToUInt32(pathData, pOff + 12);
                        if (mIdx < modeCount && BitConverter.ToInt32(modeData, (int)mIdx * 64) == 1)
                        {
                            targetModeIdx = (int)mIdx;
                            break;
                        }
                    }
                    if (targetModeIdx < 0) return false;

                    int targetOff = targetModeIdx * 64;
                    int dx = BitConverter.ToInt32(modeData, targetOff + 28); // DISPLAYCONFIG_SOURCE_MODE.position.x
                    int dy = BitConverter.ToInt32(modeData, targetOff + 32); // DISPLAYCONFIG_SOURCE_MODE.position.y
                    if (dx == 0 && dy == 0) return true;

                    // 平移全部活动 SOURCE_MODE 坐标，使目标显示器位于 (0,0) 从而动态成为 Windows 主屏。
                    for (int m = 0; m < modeCount; m++)
                    {
                        int mOff = m * 64;
                        if (BitConverter.ToInt32(modeData, mOff) != 1) continue; // DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE
                        int oldX = BitConverter.ToInt32(modeData, mOff + 28);
                        int oldY = BitConverter.ToInt32(modeData, mOff + 32);
                        Buffer.BlockCopy(BitConverter.GetBytes(oldX - dx), 0, modeData, mOff + 28, 4);
                        Buffer.BlockCopy(BitConverter.GetBytes(oldY - dy), 0, modeData, mOff + 32, 4);
                    }

                    uint flags = SdcApply | SdcUseSuppliedDisplayConfig | SdcAllowChanges;
                    if (SetDisplayConfig(pathCount, pathData, modeCount, modeData, flags) != 0)
                        return false;
                    return TryReadPrimary(out string nowPrimary, out _, out _) &&
                        string.Equals(nowPrimary, targetDeviceName, StringComparison.OrdinalIgnoreCase);
                }
            }
            catch (Exception) { }
            return false;
        }
    }

    /// <summary>每条认证连接各持有一个分辨率会话标识，由全进程协调器保证不会互相覆盖原始基准。</summary>
    internal sealed class DisplayResolutionSession
    {
        internal volatile bool Active;
    }

    /// <summary>
    /// 远程虚拟分辨率匹配协调器（策略 A：主屏精确优先 -> 原厂虚拟屏兜底并临时设为主屏 -> 主屏更优近邻回退，断开自动恢复）。
    /// </summary>
    internal sealed class DisplayResolutionControl : IDisposable
    {
        private readonly IDisplayResolutionBackend backend;
        private readonly SemaphoreSlim gate = new SemaphoreSlim(1, 1);

        private DisplayResolutionSession? owner;
        private string? primaryDevice;
        private DisplayModeInfo originalPrimary;
        private string? virtualTarget;
        private int originalVirtualW, originalVirtualH;
        private bool sessionVirtualCreated;
        private string? legacyVirtualTarget;
        private bool promotedVirtualPrimary;
        private string? currentSource;
        private bool currentExact;

        internal bool Supported => backend.Supported;

        internal DisplayResolutionControl(IDisplayResolutionBackend? backend = null)
        {
            this.backend = backend ?? new WindowsDisplayResolutionBackend();
        }

        /// <summary>
        /// 在受支持模式表中筛选最佳匹配：先精确宽高，再在允许近邻时选择同比例且严格更接近目标的模式（绝不反向降级）。
        /// </summary>
        internal static DisplayModeInfo? SelectBestMode(DisplayModeInfo[] modes, DisplayModeInfo current,
            int targetW, int targetH, bool allowNearest, out bool exact)
        {
            exact = false;
            if (modes == null || modes.Length == 0 || targetW <= 0 || targetH <= 0) return null;
            int preferredHz = current.RefreshRate > 0 ? current.RefreshRate : 60;

            DisplayModeInfo[] exacts = modes.Where(m => m.Width == targetW && m.Height == targetH).ToArray();
            if (exacts.Length > 0)
            {
                exact = true;
                return exacts.OrderBy(m => Math.Abs(m.RefreshRate - preferredHz))
                             .ThenByDescending(m => m.RefreshRate)
                             .First();
            }
            if (!allowNearest) return null;

            double targetAspect = (double)targetW / targetH;
            double Dist(int w, int h) =>
                Math.Abs(w - targetW) / (double)targetW + Math.Abs(h - targetH) / (double)targetH;

            double currentDist = current.Valid ? Dist(current.Width, current.Height) : double.MaxValue;
            int floorW = current.Valid ? Math.Min(current.Width, targetW) : 640;
            int floorH = current.Valid ? Math.Min(current.Height, targetH) : 480;

            // 只选择比当前分辨率严格更接近目标且不会在小屏拉大时反向缩小的受支持模式。
            DisplayModeInfo[] better = modes
                .Where(m => m.Width >= floorW && m.Height >= floorH && Dist(m.Width, m.Height) < currentDist - 0.01)
                .ToArray();
            if (better.Length == 0) return null;

            DisplayModeInfo[] sameAspect = better
                .Where(m => Math.Abs((double)m.Width / m.Height - targetAspect) <= 0.03)
                .ToArray();
            DisplayModeInfo[] pool = sameAspect.Length > 0 ? sameAspect : better;
            return pool.OrderBy(m => Dist(m.Width, m.Height))
                       .ThenBy(m => Math.Abs(m.RefreshRate - preferredHz))
                       .First();
        }

        private static (int MaxW, int MaxH) ReadMaxResolution(DisplayModeInfo[] modes, DisplayModeInfo current)
        {
            int maxW = current.Width, maxH = current.Height;
            long bestArea = (long)maxW * maxH;
            foreach (DisplayModeInfo m in modes)
            {
                long area = (long)m.Width * m.Height;
                if (area > bestArea) { bestArea = area; maxW = m.Width; maxH = m.Height; }
            }
            return (maxW, maxH);
        }

        internal async Task<DisplayResolutionState> ExecuteAsync(DisplayResolutionSession session, RemoteRequest request,
            VirtualMonitorControl? monitors, SessionDisplay? sessionDisplay, CancellationToken token)
        {
            await gate.WaitAsync(token).ConfigureAwait(false);
            try
            {
                if (!backend.Supported) return new DisplayResolutionState { Supported = false, Error = "unsupported" };
                switch (request.Type)
                {
                    case "display.resolution.status":
                        return BuildStatus(session);
                    case "display.resolution.match":
                        return await MatchCoreAsync(session, request, monitors, sessionDisplay, token).ConfigureAwait(false);
                    case "display.resolution.restore":
                        return await RestoreCoreAsync(session, monitors, sessionDisplay, token).ConfigureAwait(false);
                    default:
                        return new DisplayResolutionState { Supported = true, Error = "invalid_display_command" };
                }
            }
            catch (ArgumentException)
            {
                return new DisplayResolutionState { Supported = true, Error = "invalid_monitor_size" };
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
            catch (Exception)
            {
                return new DisplayResolutionState { Supported = backend.Supported, Error = "display_operation_failed" };
            }
            finally
            {
                gate.Release();
            }
        }

        internal async Task RestoreAsync(DisplayResolutionSession session, VirtualMonitorControl? monitors,
            SessionDisplay? sessionDisplay, CancellationToken token)
        {
            if (!session.Active) return;
            await gate.WaitAsync(token).ConfigureAwait(false);
            try
            {
                await RestoreCoreAsync(session, monitors, sessionDisplay, token).ConfigureAwait(false);
            }
            catch (Exception) { }
            finally
            {
                gate.Release();
            }
        }

        private DisplayResolutionState BuildStatus(DisplayResolutionSession session)
        {
            if (!backend.TryReadPrimary(out _, out DisplayModeInfo current, out DisplayModeInfo[] modes))
                return new DisplayResolutionState { Supported = true, Error = "display_read_failed" };
            var (maxW, maxH) = ReadMaxResolution(modes, current);
            bool mine = owner == session && session.Active;
            return new DisplayResolutionState
            {
                Supported = true,
                Active = mine,
                Exact = mine && currentExact,
                Source = mine ? currentSource : "primary",
                Width = current.Width,
                Height = current.Height,
                RefreshRate = current.RefreshRate,
                OriginalWidth = mine ? (originalPrimary.Valid ? originalPrimary.Width : originalVirtualW) : 0,
                OriginalHeight = mine ? (originalPrimary.Valid ? originalPrimary.Height : originalVirtualH) : 0,
                MaxWidth = maxW,
                MaxHeight = maxH
            };
        }

        /// <summary>判定是否为原厂服务首次拉起 VirtualDesktop.Server 时的瞬时管道预热错误。</summary>
        private static bool IsTransientVirtualMonitorError(string? error)
        {
            if (string.IsNullOrEmpty(error)) return false;
            switch (error)
            {
                case "unsupported":
                case "invalid_monitor_size":
                case "vendor_monitor_exists":
                case "monitor_mode_unsupported":
                case "monitor_busy":
                case "monitor_last_output":
                case "monitor_ownership_conflict":
                case "access_denied":
                    return false;
                default:
                    return true;
            }
        }

        private void RecordOriginalPrimaryIfUnset(string deviceName, DisplayModeInfo current)
        {
            if (!originalPrimary.Valid && !string.IsNullOrEmpty(deviceName) && current.Valid)
            {
                primaryDevice = deviceName;
                originalPrimary = current;
            }
        }

        /// <summary>将原厂虚拟屏临时动态设为主屏，确保办公新协议、GPU 视频及原协议采集按目标虚拟分辨率推流。</summary>
        private void PromoteVirtualToPrimary(string? virtualSource, string currentPrimaryDev, DisplayModeInfo currentPrimaryMode)
        {
            RecordOriginalPrimaryIfUnset(currentPrimaryDev, currentPrimaryMode);
            if (!string.IsNullOrEmpty(virtualSource) &&
                !string.Equals(virtualSource, currentPrimaryDev, StringComparison.OrdinalIgnoreCase) &&
                backend.SetPrimaryDisplay(virtualSource!))
            {
                promotedVirtualPrimary = true;
            }
        }

        /// <summary>
        /// 创建原厂虚拟屏：优先使用新版 IHostSessionDisplayServices (monitor.session.add)，
        /// 旧版宿主机 SDK 不支持时自动兼容回退至 monitor.add，并在冷启动管道超时时重试一次。
        /// </summary>
        private static async Task<(string Kind, VirtualMonitorState State, VirtualMonitorOutput? Output)> TryAddVirtualMonitorAsync(
            VirtualMonitorControl monitors, SessionDisplay? sessionDisplay, int targetW, int targetH, CancellationToken token)
        {
            bool allowLegacyFallback = sessionDisplay == null;
            if (sessionDisplay != null)
            {
                VirtualMonitorState added = await monitors.ExecuteSessionAsync(sessionDisplay,
                    new RemoteRequest { Type = "monitor.session.add", Width = targetW, Height = targetH }, token).ConfigureAwait(false);
                if (added.Error == null && sessionDisplay.Active)
                {
                    VirtualMonitorOutput? outVm = added.Outputs.FirstOrDefault(o => o.Target == sessionDisplay.Target);
                    return ("session", added, outVm);
                }
                if (string.Equals(added.Error, "unsupported", StringComparison.Ordinal))
                {
                    allowLegacyFallback = true;
                }
                else
                {
                    return ("none", added, null);
                }
            }

            if (!allowLegacyFallback)
                return ("none", new VirtualMonitorState { Error = "unsupported" }, null);

            VirtualMonitorState legacy = await monitors.ExecuteAsync("monitor.add", null, targetW, targetH, token).ConfigureAwait(false);
            if (legacy.Error != null && IsTransientVirtualMonitorError(legacy.Error))
            {
                await Task.Delay(800, token).ConfigureAwait(false);
                legacy = await monitors.ExecuteAsync("monitor.add", null, targetW, targetH, token).ConfigureAwait(false);
            }
            if (legacy.Error == null)
            {
                VirtualMonitorOutput? owned = legacy.Outputs.FirstOrDefault(o => o.VendorMonitor && o.Owned && o.Valid && o.Target.Length > 0);
                if (owned != null) return ("legacy", legacy, owned);
            }
            return ("none", legacy, null);
        }

        private async Task<DisplayResolutionState> MatchCoreAsync(DisplayResolutionSession session, RemoteRequest request,
            VirtualMonitorControl? monitors, SessionDisplay? sessionDisplay, CancellationToken token)
        {
            VirtualMonitorOptions.Normalize("manual", request.Width, request.Height);
            if (owner != null && owner != session)
                return new DisplayResolutionState { Supported = true, Error = "display_busy" };
            if (!backend.TryReadPrimary(out string primaryDev, out DisplayModeInfo current, out DisplayModeInfo[] primaryModes))
                return new DisplayResolutionState { Supported = true, Error = "display_read_failed" };

            int targetW = request.Width, targetH = request.Height;
            bool allowNearest = !string.Equals(request.Data, "exact", StringComparison.OrdinalIgnoreCase);
            var (maxW, maxH) = ReadMaxResolution(primaryModes, current);

            // 策略 A 第一步：当前主屏已经匹配，或主屏驱动模式表支持精确目标分辨率。
            if (current.Width == targetW && current.Height == targetH)
            {
                return new DisplayResolutionState
                {
                    Supported = true, Active = owner == session && session.Active, Exact = true,
                    Source = owner == session && currentSource != null ? currentSource : "primary",
                    Width = current.Width, Height = current.Height, RefreshRate = current.RefreshRate,
                    OriginalWidth = owner == session ? originalPrimary.Width : 0,
                    OriginalHeight = owner == session ? originalPrimary.Height : 0,
                    MaxWidth = maxW, MaxHeight = maxH
                };
            }

            DisplayModeInfo? primaryExact = SelectBestMode(primaryModes, current, targetW, targetH, allowNearest: false, out _);
            if (primaryExact.HasValue)
            {
                RecordOriginalPrimaryIfUnset(primaryDev, current);
                if (backend.ApplyDynamicMode(primaryDev, primaryExact.Value, out DisplayModeInfo applied))
                {
                    owner = session;
                    session.Active = true;
                    string effectiveSource = promotedVirtualPrimary && currentSource != null ? currentSource : "primary";
                    currentSource = effectiveSource;
                    currentExact = true;
                    return new DisplayResolutionState
                    {
                        Supported = true, Active = true, Exact = true, Source = effectiveSource,
                        Width = applied.Width, Height = applied.Height, RefreshRate = applied.RefreshRate,
                        OriginalWidth = originalPrimary.Width, OriginalHeight = originalPrimary.Height,
                        MaxWidth = maxW, MaxHeight = maxH
                    };
                }
            }

            // 策略 A 第二步：主屏硬件不支持该精确分辨率时，尝试通过原厂虚拟屏 (Root\vdvmd) 承载目标分辨率并临时设为主屏。
            if (monitors != null)
            {
                VirtualMonitorState vmState = await monitors.ExecuteAsync("monitor.status", null, 0, 0, token).ConfigureAwait(false);
                if (vmState.Error == null && vmState.Supported)
                {
                    VirtualMonitorOutput? vendor = vmState.Outputs.FirstOrDefault(o => o.VendorMonitor && o.Valid && o.Target.Length > 0);
                    if (vendor != null)
                    {
                        DisplayModeInfo[] vmModes = backend.EnumerateModes(vendor.Source);
                        DisplayModeInfo vmCur = new DisplayModeInfo(vendor.Width, vendor.Height, vendor.RefreshRate);
                        DisplayModeInfo? vmPick = vmModes.Length > 0
                            ? SelectBestMode(vmModes, vmCur, targetW, targetH, allowNearest, out _)
                            : new DisplayModeInfo(targetW, targetH, 60);
                        bool isExact = vmPick.HasValue && vmPick.Value.Width == targetW && vmPick.Value.Height == targetH;
                        if (vmPick.HasValue)
                        {
                            bool createdByUs = sessionVirtualCreated ||
                                string.Equals(legacyVirtualTarget, vendor.Target, StringComparison.Ordinal);
                            if (!createdByUs && virtualTarget == null)
                            {
                                virtualTarget = vendor.Target;
                                originalVirtualW = vendor.Width;
                                originalVirtualH = vendor.Height;
                            }
                            VirtualMonitorState appliedVm = await monitors.ExecuteAsync(
                                "monitor.mode", vendor.Target, vmPick.Value.Width, vmPick.Value.Height, token).ConfigureAwait(false);
                            if (appliedVm.Error == null)
                            {
                                VirtualMonitorOutput? afterVendor = appliedVm.Outputs.FirstOrDefault(o => o.Target == vendor.Target);
                                PromoteVirtualToPrimary(afterVendor?.Source ?? vendor.Source, primaryDev, current);
                                owner = session;
                                session.Active = true;
                                currentSource = createdByUs ? "virtual_session" : "virtual";
                                currentExact = isExact;
                                return new DisplayResolutionState
                                {
                                    Supported = true, Active = true, Exact = isExact, Source = currentSource,
                                    Width = afterVendor?.Width ?? vmPick.Value.Width,
                                    Height = afterVendor?.Height ?? vmPick.Value.Height,
                                    RefreshRate = afterVendor?.RefreshRate ?? vmPick.Value.RefreshRate,
                                    OriginalWidth = originalPrimary.Valid ? originalPrimary.Width : originalVirtualW,
                                    OriginalHeight = originalPrimary.Valid ? originalPrimary.Height : originalVirtualH,
                                    MaxWidth = maxW, MaxHeight = maxH
                                };
                            }
                        }
                    }
                    else if (vmState.Outputs.Any(o => o.Valid && !o.VendorMonitor))
                    {
                        var (addKind, _, addedOut) = await TryAddVirtualMonitorAsync(monitors, sessionDisplay, targetW, targetH, token).ConfigureAwait(false);
                        if (addKind != "none")
                        {
                            if (addKind == "session") sessionVirtualCreated = true;
                            else legacyVirtualTarget = addedOut!.Target;
                            PromoteVirtualToPrimary(addedOut?.Source, primaryDev, current);
                            owner = session;
                            session.Active = true;
                            currentSource = "virtual_session";
                            currentExact = true;
                            return new DisplayResolutionState
                            {
                                Supported = true, Active = true, Exact = true, Source = "virtual_session",
                                Width = addedOut?.Width ?? targetW,
                                Height = addedOut?.Height ?? targetH,
                                RefreshRate = addedOut?.RefreshRate ?? 60,
                                OriginalWidth = originalPrimary.Valid ? originalPrimary.Width : current.Width,
                                OriginalHeight = originalPrimary.Valid ? originalPrimary.Height : current.Height,
                                MaxWidth = maxW, MaxHeight = maxH
                            };
                        }
                    }
                }
            }

            // 策略 A 第二步半：若平台后端支持动态注册自定义模式（例如 X11 XRandR CVT 模式），优先精确匹配。
            if (backend is ICustomDisplayResolutionBackend customBackend)
            {
                RecordOriginalPrimaryIfUnset(primaryDev, current);
                if (customBackend.TryApplyCustomMode(primaryDev, targetW, targetH, out DisplayModeInfo applied))
                {
                    owner = session;
                    session.Active = true;
                    currentSource = "virtual_mode";
                    currentExact = applied.Width == targetW && applied.Height == targetH;
                    return new DisplayResolutionState
                    {
                        Supported = true, Active = true, Exact = currentExact, Source = currentSource,
                        Width = applied.Width, Height = applied.Height, RefreshRate = applied.RefreshRate,
                        OriginalWidth = originalPrimary.Width, OriginalHeight = originalPrimary.Height,
                        MaxWidth = Math.Max(maxW, applied.Width), MaxHeight = Math.Max(maxH, applied.Height)
                    };
                }
            }

            // 策略 A 第三步：虚拟屏不可用时，若主屏存在比当前分辨率更接近目标的受支持模式则动态应用。
            if (allowNearest)
            {
                DisplayModeInfo? primaryNear = SelectBestMode(primaryModes, current, targetW, targetH, allowNearest: true, out bool nearExact);
                if (primaryNear.HasValue)
                {
                    RecordOriginalPrimaryIfUnset(primaryDev, current);
                    if (backend.ApplyDynamicMode(primaryDev, primaryNear.Value, out DisplayModeInfo applied))
                    {
                        owner = session;
                        session.Active = true;
                        string effectiveSource = promotedVirtualPrimary && currentSource != null ? currentSource : "primary";
                        currentSource = effectiveSource;
                        currentExact = nearExact;
                        return new DisplayResolutionState
                        {
                            Supported = true, Active = true, Exact = nearExact, Source = effectiveSource,
                            Width = applied.Width, Height = applied.Height, RefreshRate = applied.RefreshRate,
                            OriginalWidth = originalPrimary.Width, OriginalHeight = originalPrimary.Height,
                            MaxWidth = maxW, MaxHeight = maxH
                        };
                    }
                }
            }

            return new DisplayResolutionState
            {
                Supported = true, Active = owner == session && session.Active, Exact = false, Source = "primary",
                Width = current.Width, Height = current.Height, RefreshRate = current.RefreshRate,
                MaxWidth = maxW, MaxHeight = maxH,
                Error = "resolution_unsupported"
            };
        }

        private async Task<DisplayResolutionState> RestoreCoreAsync(DisplayResolutionSession session,
            VirtualMonitorControl? monitors, SessionDisplay? sessionDisplay, CancellationToken token)
        {
            if (owner != null && owner != session)
                return new DisplayResolutionState { Supported = true, Error = "display_busy" };

            // 严格还原顺序：1. 先切回原物理主屏 -> 2. 再回收临时虚拟屏/恢复既有虚拟屏 -> 3. 校正原物理主屏分辨率。
            if (promotedVirtualPrimary && !string.IsNullOrEmpty(primaryDevice))
            {
                backend.SetPrimaryDisplay(primaryDevice!);
                promotedVirtualPrimary = false;
            }
            if (sessionVirtualCreated && sessionDisplay != null && monitors != null)
            {
                await monitors.ReleaseSessionAsync(sessionDisplay).ConfigureAwait(false);
                sessionVirtualCreated = false;
            }
            if (legacyVirtualTarget != null && monitors != null)
            {
                await monitors.ExecuteAsync("monitor.remove", legacyVirtualTarget, 0, 0, token).ConfigureAwait(false);
                legacyVirtualTarget = null;
            }
            if (virtualTarget != null && originalVirtualW > 0 && originalVirtualH > 0 && monitors != null)
            {
                await monitors.ExecuteAsync("monitor.mode", virtualTarget, originalVirtualW, originalVirtualH, token).ConfigureAwait(false);
                virtualTarget = null;
                originalVirtualW = originalVirtualH = 0;
            }
            if (originalPrimary.Valid && !string.IsNullOrEmpty(primaryDevice))
            {
                bool needsModeRestore = !backend.TryReadPrimary(out string curDev, out DisplayModeInfo curMode, out _) ||
                    !string.Equals(curDev, primaryDevice, StringComparison.OrdinalIgnoreCase) ||
                    curMode.Width != originalPrimary.Width || curMode.Height != originalPrimary.Height;
                if (needsModeRestore)
                    backend.ApplyDynamicMode(primaryDevice!, originalPrimary, out _);
                originalPrimary = default;
                primaryDevice = null;
            }
            if (backend is ICustomDisplayResolutionBackend customCleanup)
                customCleanup.CleanupUnusedModes();

            session.Active = false;
            if (owner == session) owner = null;
            currentSource = null;
            currentExact = false;
            return BuildStatus(session);
        }

        public void Dispose()
        {
            gate.Wait();
            try
            {
                if (promotedVirtualPrimary && !string.IsNullOrEmpty(primaryDevice))
                {
                    backend.SetPrimaryDisplay(primaryDevice!);
                    promotedVirtualPrimary = false;
                }
                if (originalPrimary.Valid && !string.IsNullOrEmpty(primaryDevice))
                    backend.ApplyDynamicMode(primaryDevice!, originalPrimary, out _);
                if (backend is ICustomDisplayResolutionBackend customDispose)
                    customDispose.CleanupUnusedModes();
                originalPrimary = default;
                primaryDevice = null;
                legacyVirtualTarget = null;
                owner = null;
            }
            catch (Exception) { }
            finally { gate.Release(); }
        }
    }
}
