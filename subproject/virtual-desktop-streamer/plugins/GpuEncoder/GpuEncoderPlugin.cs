using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.GpuEncoder
{
    /// <summary>单独启停的计算编码插件；启用即注册候选能力，宿主仍验证适配器及会话约束。</summary>
    public sealed partial class GpuEncoderPlugin : MarshalByRefObject, IStreamerPlugin, IPluginVideoEncoder, IPluginDesktopVideoEncoder
    {
        private readonly object gate = new object();
        private readonly List<Session> sessions = new List<Session>();
        private IntPtr library;
        private string shaders = "";
        private Create? create;
        private Encode? encode;
        private Destroy? destroy;
        private Error? error;
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int Create(uint width,uint height,uint qp,ulong luid,[MarshalAs(UnmanagedType.LPWStr)] string shaders,out ulong session);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int Encode(ulong session,ulong texture,[Out] byte[] output,uint capacity,out uint length,out double milliseconds);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int Destroy(ulong session);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr Error();
        [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] private static extern IntPtr LoadLibraryEx(string path,IntPtr file,uint flags);
        [DllImport("kernel32",CharSet=CharSet.Ansi,ExactSpelling=true,SetLastError=true)] private static extern IntPtr GetProcAddress(IntPtr library,string name);
        [DllImport("kernel32")] private static extern bool FreeLibrary(IntPtr library);
#if NETFRAMEWORK
        public override object InitializeLifetimeService() => null!;
#endif
        public void Start(PluginContext context)
        {
            lock(gate)
            {
                if(library!=IntPtr.Zero) throw new InvalidOperationException("编码插件已启动");
                if(IntPtr.Size!=8) throw new PlatformNotSupportedException("编码插件要求x64");
                string directory=Path.Combine(context.PackageDirectory,"native");
                shaders=Path.Combine(directory,"shaders");
                if(!Directory.Exists(shaders)) throw new DirectoryNotFoundException(shaders);
                library=LoadLibraryEx(Path.Combine(directory,"AascGpuEncoder.dll"),IntPtr.Zero,0x8);
                if(library==IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                try
                {
                    create=Resolve<Create>("AascEncoderCreate"); encode=Resolve<Encode>("AascEncoderEncode");
                    destroy=Resolve<Destroy>("AascEncoderDestroy"); error=Resolve<Error>("AascEncoderError");
                    ResolveDesktop();
                }
                catch { FreeLibrary(library); library=IntPtr.Zero; throw; }
            }
        }
        private T Resolve<T>(string name) where T : class
        {
            IntPtr address=GetProcAddress(library,name);
            if(address==IntPtr.Zero) throw new EntryPointNotFoundException(name);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(address,typeof(T));
        }
        private void Check(int result)
        {
            if(result!=0) throw new InvalidOperationException(Marshal.PtrToStringAnsi(error!()) ?? "GPU编码失败");
        }
        public VideoEncoderCapabilities GetEncoderCapabilities() => new VideoEncoderCapabilities {
            Name="AASC DX12 Compute H264",Backend="d3d12-compute",H264=true,AllIntra=true,RateControl=false,MaxPixels=4194304
        };
        public IPluginVideoEncoderSession CreateEncoder(VideoEncoderConfiguration configuration)
        {
            lock(gate)
            {
                if(library==IntPtr.Zero) throw new ObjectDisposedException(nameof(GpuEncoderPlugin));
                if(configuration==null || configuration.Width<2 || configuration.Height<2 ||
                    configuration.Width>4096 || configuration.Height>4096 || (configuration.Width&1)!=0 || (configuration.Height&1)!=0 ||
                    (long)configuration.Width*configuration.Height>4194304 || configuration.Qp<0 || configuration.Qp>51)
                    throw new ArgumentException("不支持的编码配置");
                Check(create!((uint)configuration.Width,(uint)configuration.Height,(uint)configuration.Qp,
                    unchecked((ulong)configuration.AdapterLuid),shaders,out ulong id));
                var session=new Session(this,id,checked(((configuration.Width+15)/16)*((configuration.Height+15)/16)*4096+1024));
                sessions.Add(session); return session;
            }
        }
        public void Stop()
        {
            lock(gate)
            {
                foreach(DesktopSession session in desktops.ToArray()) session.Dispose();
                foreach(var session in sessions.ToArray()) session.Dispose();
                sessions.Clear();
                if(library!=IntPtr.Zero) { FreeLibrary(library); library=IntPtr.Zero; }
            }
        }
        private sealed class Session : MarshalByRefObject, IPluginVideoEncoderSession
        {
            private readonly GpuEncoderPlugin owner;
            private ulong id;
            private readonly byte[] buffer;
            public Session(GpuEncoderPlugin owner,ulong id,int capacity) { this.owner=owner; this.id=id; buffer=new byte[capacity]; }
#if NETFRAMEWORK
            public override object InitializeLifetimeService() => null!;
#endif
            public VideoEncoderPacket Encode(VideoEncoderInput input)
            {
                lock(owner.gate)
                {
                    if(id==0) throw new ObjectDisposedException(nameof(Session));
                    if(input==null || input.SharedTextureHandle==0) throw new ArgumentException("共享纹理无效");
                    owner.Check(owner.encode!(id,unchecked((ulong)input.SharedTextureHandle),buffer,(uint)buffer.Length,out uint length,out double ms));
                    if(length==0 || length>buffer.Length) throw new InvalidDataException("编码器返回无效长度");
                    var packet=new byte[length]; Array.Copy(buffer,packet,length);
                    return new VideoEncoderPacket { AnnexB=packet,Timestamp=input.Timestamp,KeyFrame=true,EncodeMilliseconds=ms };
                }
            }
            public void Dispose()
            {
                lock(owner.gate)
                {
                    if(id==0) return;
                    ulong closing=id; id=0;
                    try { owner.Check(owner.destroy!(closing)); }
                    finally { owner.sessions.Remove(this); }
                }
            }
        }
    }
}
