using System;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>持有原协议工作进程（媒体会话持有唯一媒体租约，纯端口转发轻量模式不占用媒体租约）；停止与异常退出可并发，租约最多归还一次。</summary>
    internal sealed class OriginalTunnelSession : IDisposable
    {
        private readonly WebRtcBridge bridge;
        private readonly bool holdsMediaLease;
        private int disposed;
        internal Task Completion=>bridge.Completion;
        internal bool IsStopped=>Volatile.Read(ref disposed)!=0;
        private OriginalTunnelSession(WebRtcBridge bridge,bool holdsMediaLease){this.bridge=bridge;this.holdsMediaLease=holdsMediaLease;}

        internal static OriginalTunnelSession Start(string executable,string address,Func<RemoteReply,Task> reply,CancellationToken token,string stun,int udpPort,string? turnConfig=null,string? controller=null,bool allowRelayStun=false,int pluginPort=0,bool enableForward=false,bool useQuic=false,bool turnTcp=false)
        {
            // 移动网直达回退 TURN 或切网重连时，前序工作进程退出释放租约可能耗时数百毫秒，给予最多 2 秒有界等待避免误拒。
            if(!MediaLease.Gate.Wait(2000,token))throw new InvalidOperationException("media_busy");
            try {return new OriginalTunnelSession(WebRtcBridge.CreateOriginal(executable,address,reply,token,stun,udpPort,turnConfig,controller,allowRelayStun,pluginPort,enableForward,forwardOnly:false,useQuic,turnTcp),holdsMediaLease:true);}
            catch {MediaLease.Gate.Release();throw;}
        }

        /// <summary>仅端口转发轻量模式：不打开原厂音视频端口，不占用宿主唯一媒体租约，可与原厂头显或常规桌面会话共存。</summary>
        internal static OriginalTunnelSession StartForwardOnly(string executable,string address,Func<RemoteReply,Task> reply,CancellationToken token,string stun,int udpPort,string? turnConfig=null,string? controller=null,bool allowRelayStun=false,bool useQuic=false,bool turnTcp=false)
        {
            return new OriginalTunnelSession(WebRtcBridge.CreateOriginal(executable,address,reply,token,stun,udpPort,turnConfig,controller,allowRelayStun,pluginPort:0,enableForward:true,forwardOnly:true,useQuic,turnTcp),holdsMediaLease:false);
        }

        internal Task SignalAsync(string type,string? id,string? data)=>bridge.SignalAsync(new RemoteRequest{Type=type,Id=id,Data=data});
        public void Dispose()
        {
            if(Interlocked.Exchange(ref disposed,1)!=0)return;
            try {bridge.Dispose();}finally {if(holdsMediaLease)MediaLease.Gate.Release();}
        }
    }
}
