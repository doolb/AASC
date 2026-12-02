using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.GpuEncoder
{
    public sealed partial class GpuEncoderPlugin
    {
        private readonly List<DesktopSession> desktops=new List<DesktopSession>();
        private DesktopCreate? desktopCreate;
        private DesktopCreateScaled? desktopCreateScaled;
        private DesktopRead? desktopRead;
        private DesktopConfigure? desktopConfigure;
        private Destroy? desktopDestroy;
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int DesktopCreate(uint qp,uint fps,uint bitrate,[MarshalAs(UnmanagedType.LPWStr)] string shaders,out ulong id);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int DesktopCreateScaled(uint qp,uint fps,uint bitrate,uint maxWidth,uint maxHeight,uint orient,[MarshalAs(UnmanagedType.LPWStr)] string shaders,out ulong id);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int DesktopRead(ulong id,[Out] byte[] output,uint capacity,out uint length,[Out] long[] metadata,[Out] double[] stats);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int DesktopConfigure(ulong id,uint bitrate);
        private void ResolveDesktop()
        {
            desktopCreate=Resolve<DesktopCreate>("AascDesktopCreate"); desktopCreateScaled=Resolve<DesktopCreateScaled>("AascDesktopCreateScaled"); desktopRead=Resolve<DesktopRead>("AascDesktopRead");
            desktopConfigure=Resolve<DesktopConfigure>("AascDesktopConfigure"); desktopDestroy=Resolve<Destroy>("AascDesktopDestroy");
        }
        public IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration configuration)
        {
            if(configuration==null || configuration.Qp<0 || configuration.Qp>51 || configuration.FrameRate<1 || configuration.FrameRate>120)
                throw new ArgumentException("桌面编码配置无效");
            ValidateBitrate(configuration.TargetBitrate);
            int w=configuration.MaxWidth,h=configuration.MaxHeight;
            if((w!=0 || h!=0) && (w<16 || h<16 || w>4096 || h>4096 || (w&1)!=0 || (h&1)!=0 || (long)w*h>4194304))
                throw new ArgumentException("编码尺寸边界无效");
            lock(gate)
            {
                if(library==IntPtr.Zero) throw new ObjectDisposedException(nameof(GpuEncoderPlugin));
                ulong id;
                if(w==0 && h==0) Check(desktopCreate!((uint)configuration.Qp,(uint)configuration.FrameRate,(uint)configuration.TargetBitrate,shaders,out id));
                else Check(desktopCreateScaled!((uint)configuration.Qp,(uint)configuration.FrameRate,(uint)configuration.TargetBitrate,(uint)w,(uint)h,configuration.OrientBounds?1u:0u,shaders,out id));
                DesktopSession session=new DesktopSession(this,id); desktops.Add(session); return session;
            }
        }
        private static void ValidateBitrate(int value) { if(value!=0 && (value<100000 || value>100000000)) throw new ArgumentException("码率必须为0（固定QP）或100000至100000000"); }
        private sealed class DesktopSession : MarshalByRefObject, IDesktopVideoSession
        {
            private readonly GpuEncoderPlugin owner;
            private ulong id;
            private readonly byte[] buffer=new byte[32*1024*1024-64];
            private readonly long[] metadata=new long[6];
            private readonly double[] stats=new double[3];
            public DesktopSession(GpuEncoderPlugin owner,ulong id) { this.owner=owner;this.id=id; }
#if NETFRAMEWORK
            public override object InitializeLifetimeService() => null!;
#endif
            public DesktopVideoFrame? ReadFrame()
            {
                lock(owner.gate)
                {
                    if(id==0) throw new ObjectDisposedException(nameof(DesktopSession));
                    owner.Check(owner.desktopRead!(id,buffer,(uint)buffer.Length,out uint length,metadata,stats));
                    if(length==0) return null;
                    if(length>buffer.Length) throw new InvalidDataException("桌面帧过大");
                    byte[] data=new byte[length]; Buffer.BlockCopy(buffer,0,data,0,(int)length);
                    return new DesktopVideoFrame { AnnexB=data,Width=(int)metadata[0],Height=(int)metadata[1],Timestamp100ns=metadata[2],
                        Duration100ns=metadata[3],Generation=(int)metadata[4],Qp=(int)metadata[5],KeyFrame=true,
                        EncodeMilliseconds=stats[0],ActualBitrate=stats[1],BudgetExceeded=stats[2]!=0 };
                }
            }
            public void Configure(int bitrate,bool keyFrame)
            {
                ValidateBitrate(bitrate);
                lock(owner.gate) { if(id==0) throw new ObjectDisposedException(nameof(DesktopSession)); owner.Check(owner.desktopConfigure!(id,(uint)bitrate)); }
                // 当前所有帧都是IDR，关键帧请求天然在下一帧满足。
            }
            public void Dispose()
            {
                lock(owner.gate) { if(id==0)return; ulong closing=id;id=0;
                    try { owner.Check(owner.desktopDestroy!(closing)); } finally { owner.desktops.Remove(this); } }
            }
        }
    }
}
