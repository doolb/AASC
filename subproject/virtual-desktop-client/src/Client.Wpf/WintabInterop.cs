using System.Runtime.InteropServices;

namespace VirtualDesktopClient;

/// <summary>
/// 纯 Wintab 1.4 C API 动态绑定（只加载本地 wintab32.dll，不触及 Windows Ink / WPF Stylus）。
/// </summary>
internal static class WintabInterop
{
    internal const int WtDefBase = 0x7FF0;
    internal const int WtPacketMsg = WtDefBase + 0;
    internal const int WtProximityMsg = WtDefBase + 5;

    internal const uint CxoSystem = 0x0001;
    internal const uint CxoMessages = 0x0004;

    internal const uint WtiInterface = 1;
    internal const uint IfcWintabId = 1;
    internal const uint IfcNCursors = 5;

    internal const uint WtiDefSysCtx = 4;
    internal const uint WtiDevices = 100;
    internal const uint DvcZ = 14;
    internal const uint DvcNPressure = 15;
    internal const uint DvcOrientation = 17;

    internal const uint WtiCursors = 200;
    internal const uint CsrName = 1;
    internal const uint CsrCapabilities = 19;
    internal const uint CsrType = 20;
    internal const uint CrcInvert = 0x0004;

    internal const uint PkContext = 0x0001;
    internal const uint PkStatus = 0x0002;
    internal const uint PkTime = 0x0004;
    internal const uint PkCursor = 0x0020;
    internal const uint PkButtons = 0x0040;
    internal const uint PkX = 0x0080;
    internal const uint PkY = 0x0100;
    internal const uint PkZ = 0x0200;
    internal const uint PkNormalPressure = 0x0400;
    internal const uint PkOrientation = 0x1000;
    internal const uint PkRotation = 0x2000;

    internal const uint TpsInvert = 0x0010;

    internal const uint CapturePacketData =
        PkContext | PkStatus | PkTime | PkCursor | PkButtons |
        PkX | PkY | PkZ | PkNormalPressure | PkOrientation | PkRotation;

    [StructLayout(LayoutKind.Sequential)]
    internal struct Axis
    {
        public int AxMin;
        public int AxMax;
        public uint AxUnits;
        public uint AxResolution;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Orientation
    {
        public int Azimuth;
        public int Altitude;
        public int Twist;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Rotation
    {
        public int Pitch;
        public int Roll;
        public int Yaw;
    }

    /// <summary>与 CapturePacketData 严格按 Wintab 1.4 低位到高位对应的解包结构。</summary>
    [StructLayout(LayoutKind.Sequential)]
    internal struct PacketData
    {
        public nint Context;
        public uint Status;
        public uint Time;
        public uint Cursor;
        public uint Buttons;
        public int X;
        public int Y;
        public int Z;
        public uint NormalPressure;
        public Orientation Orientation;
        public Rotation Rotation;
    }

    /// <summary>标准 Wintab 1.4 LOGCONTEXTW（212 字节）。</summary>
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal unsafe struct LogContextW
    {
        public fixed char Name[40];
        public uint Options;
        public uint Status;
        public uint Locks;
        public uint MsgBase;
        public uint Device;
        public uint PktRate;
        public uint PktData;
        public uint PktMode;
        public uint MoveMask;
        public uint BtnDnMask;
        public uint BtnUpMask;
        public int InOrgX;
        public int InOrgY;
        public int InOrgZ;
        public int InExtX;
        public int InExtY;
        public int InExtZ;
        public int OutOrgX;
        public int OutOrgY;
        public int OutOrgZ;
        public int OutExtX;
        public int OutExtY;
        public int OutExtZ;
        public uint SensX;
        public uint SensY;
        public uint SensZ;
        public int SysMode;
        public int SysOrgX;
        public int SysOrgY;
        public int SysExtX;
        public int SysExtY;
        public uint SysSensX;
        public uint SysSensY;
    }

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate uint WtInfoWDelegate(uint category, uint index, nint output);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate nint WtOpenWDelegate(nint hwnd, ref LogContextW context, int enable);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate int WtCloseDelegate(nint hctx);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate int WtPacketDelegate(nint hctx, uint serial, out PacketData packet);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate int WtEnableDelegate(nint hctx, int enable);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate int WtOverlapDelegate(nint hctx, int toTop);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate int WtQueueSizeSetDelegate(nint hctx, int count);
    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate int WtGetWDelegate(nint hctx, out LogContextW context);

    [DllImport("user32.dll")]
    internal static extern int GetSystemMetrics(int index);

    internal sealed class Library : IDisposable
    {
        private nint handle;
        internal WtInfoWDelegate WTInfoW { get; }
        internal WtOpenWDelegate WTOpenW { get; }
        internal WtCloseDelegate WTClose { get; }
        internal WtPacketDelegate WTPacket { get; }
        internal WtEnableDelegate WTEnable { get; }
        internal WtOverlapDelegate WTOverlap { get; }
        internal WtQueueSizeSetDelegate? WTQueueSizeSet { get; }
        internal WtGetWDelegate? WTGetW { get; }

        private Library(nint handle)
        {
            this.handle = handle;
            WTInfoW = LoadRequired<WtInfoWDelegate>(handle, "WTInfoW");
            WTOpenW = LoadRequired<WtOpenWDelegate>(handle, "WTOpenW");
            WTClose = LoadRequired<WtCloseDelegate>(handle, "WTClose");
            WTPacket = LoadRequired<WtPacketDelegate>(handle, "WTPacket");
            WTEnable = LoadRequired<WtEnableDelegate>(handle, "WTEnable");
            WTOverlap = LoadRequired<WtOverlapDelegate>(handle, "WTOverlap");
            WTQueueSizeSet = LoadOptional<WtQueueSizeSetDelegate>(handle, "WTQueueSizeSet");
            WTGetW = LoadOptional<WtGetWDelegate>(handle, "WTGetW");
        }

        internal static bool TryLoad(out Library? library, out string error)
        {
            library = null;
            error = "";
            if (!NativeLibrary.TryLoad("wintab32.dll", out nint handle))
            {
                error = "未检测到本地 wintab32.dll（请先安装数位板 Wintab 驱动）";
                return false;
            }
            try
            {
                library = new Library(handle);
                return true;
            }
            catch (Exception ex)
            {
                NativeLibrary.Free(handle);
                error = "本地 wintab32.dll 缺少必要 Wintab 1.4 导出函数：" + ex.Message;
                return false;
            }
        }

        private static T LoadRequired<T>(nint lib, string name) where T : Delegate
        {
            if (!NativeLibrary.TryGetExport(lib, name, out nint addr))
                throw new EntryPointNotFoundException(name);
            return Marshal.GetDelegateForFunctionPointer<T>(addr);
        }

        private static T? LoadOptional<T>(nint lib, string name) where T : Delegate =>
            NativeLibrary.TryGetExport(lib, name, out nint addr)
                ? Marshal.GetDelegateForFunctionPointer<T>(addr)
                : null;

        public void Dispose()
        {
            if (handle == 0) return;
            NativeLibrary.Free(handle);
            handle = 0;
        }
    }
}
