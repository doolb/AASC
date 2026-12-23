using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>宿主当前 Windows 会话的系统锁屏和多媒体播放端点。没有解锁接口，不读取登录凭据。</summary>
    internal sealed class WindowsSessionSecurity : ISessionSecurityPlatform
    {
        public bool Available=>Environment.OSVersion.Platform==PlatformID.Win32NT&&Environment.UserInteractive&&
            Environment.OSVersion.Version>=new Version(6,2);

        // 只读取 WTSINFOEXW 开头的会话号、连接状态和锁定标志。联合体含有 LARGE_INTEGER，
        // 用显式对齐字段保留其自然对齐规则，不封送后面的用户、域名等字符串。
        [StructLayout(LayoutKind.Sequential)]
        private struct SessionLevel {public uint Session;public int State,Flags;private long alignment;}
        [StructLayout(LayoutKind.Sequential)]
        private struct SessionInfo {public uint Level;public SessionLevel Data;}
        [DllImport("wtsapi32.dll",EntryPoint="WTSQuerySessionInformationW",SetLastError=true)]
        private static extern bool SessionQuery(IntPtr server,int session,int kind,out IntPtr data,out int length);
        [DllImport("wtsapi32.dll")] private static extern void WTSFreeMemory(IntPtr data);
        [DllImport("user32.dll",SetLastError=true)] private static extern bool LockWorkStation();
        public bool? Locked()
        {
            if(!Available)return null;
            using var process=Process.GetCurrentProcess();
            int session=process.SessionId;
            if(session<=0||!SessionQuery(IntPtr.Zero,session,25,out var buffer,out int length)||buffer==IntPtr.Zero)return null;
            try{
                if(length<Marshal.SizeOf<SessionInfo>())return null;
                var info=Marshal.PtrToStructure<SessionInfo>(buffer);
                if(info.Level!=1||info.Data.Session!=session||info.Data.State!=0)return null;
                return info.Data.Flags switch{0=>true,1=>false,_=>(bool?)null};
            }finally{WTSFreeMemory(buffer);}
        }
        public bool RequestLock()=>Locked()==false&&LockWorkStation();

        // Core Audio 按声明顺序调用。只操作播放设备的静音位，不设置级别、不切换设备、不打开采集。
        [ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevices
        {
            void EnumAudioEndpoints(int flow,uint mask,out IntPtr devices);
            void GetDefaultAudioEndpoint(int flow,int role,out IDevice device);
            void GetDevice([MarshalAs(UnmanagedType.LPWStr)]string id,out IDevice device);
        }
        [ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevice
        {
            void Activate(ref Guid iid,uint context,IntPtr parameters,[MarshalAs(UnmanagedType.Interface)]out IVolume volume);
            void OpenPropertyStore(uint access,out IntPtr store);
            void GetId([MarshalAs(UnmanagedType.LPWStr)]out string id);
        }
        [ComImport,Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IVolume
        {
            void RegisterControlChangeNotify(IntPtr callback);
            void UnregisterControlChangeNotify(IntPtr callback);
            void GetChannelCount(out uint count);
            void SetMasterVolumeLevel(float level,IntPtr source);
            void SetMasterVolumeLevelScalar(float level,IntPtr source);
            void GetMasterVolumeLevel(out float level);
            void GetMasterVolumeLevelScalar(out float level);
            void SetChannelVolumeLevel(uint channel,float level,IntPtr source);
            void SetChannelVolumeLevelScalar(uint channel,float level,IntPtr source);
            void GetChannelVolumeLevel(uint channel,out float level);
            void GetChannelVolumeLevelScalar(uint channel,out float level);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)]bool mute,ref Guid source);
            void GetMute([MarshalAs(UnmanagedType.Bool)]out bool mute);
        }
        private static T WithOutput<T>(string? id,Func<string,IVolume,T> action)
        {
#if NETFRAMEWORK
            if(Environment.OSVersion.Platform!=PlatformID.Win32NT)throw new NotSupportedException();
#else
            if(!OperatingSystem.IsWindows())throw new NotSupportedException();
#endif
            IDevices? devices=null;IDevice? device=null;IVolume? volume=null;
            try{
                var type=Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"),true)!;
                devices=(IDevices)Activator.CreateInstance(type)!;
                if(id==null)devices.GetDefaultAudioEndpoint(0,1,out device);
                else devices.GetDevice(id,out device);
                device.GetId(out string actual);
                if(string.IsNullOrEmpty(actual)||id!=null&&actual!=id)throw new InvalidOperationException();
                var iid=typeof(IVolume).GUID;
                device.Activate(ref iid,23,IntPtr.Zero,out volume);
                return action(actual,volume);
            }finally{
                if(volume!=null)Marshal.ReleaseComObject(volume);
                if(device!=null)Marshal.ReleaseComObject(device);
                if(devices!=null)Marshal.ReleaseComObject(devices);
            }
        }
        public OutputMute? ReadOutput(string? id)=>WithOutput(id,(actual,volume)=>{
            volume.GetMute(out bool muted);return new OutputMute(actual,muted);
        });
        public bool SetMuted(string id,bool muted)=>WithOutput(id,(_,volume)=>{
            var context=Guid.NewGuid();
            int result=volume.SetMute(muted,ref context);
            if(result<0)Marshal.ThrowExceptionForHR(result);
            // S_FALSE 表示已经是该状态，没有实际修改，调用方不得将它认领为本次静音。
            return result==0;
        });
    }
}
