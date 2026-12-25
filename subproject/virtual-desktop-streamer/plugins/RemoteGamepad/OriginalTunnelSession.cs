using System;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>持有唯一媒体租约和原协议工作进程；停止与异常退出可以并发，租约只能归还一次。</summary>
    internal sealed class OriginalTunnelSession : IDisposable
    {
        private readonly WebRtcBridge bridge;
        private int disposed;
        internal Task Completion=>bridge.Completion;
        internal bool IsStopped=>Volatile.Read(ref disposed)!=0;
        private OriginalTunnelSession(WebRtcBridge bridge){this.bridge=bridge;}

        internal static OriginalTunnelSession Start(string executable,string address,Func<RemoteReply,Task> reply,CancellationToken token,string stun,int udpPort,string? turnConfig=null,string? controller=null,bool allowRelayStun=false,int pluginPort=0)
        {
            // 移动网直达回退 TURN 或切网重连时，前序工作进程退出释放租约可能耗时数百毫秒，给予最多 2 秒有界等待避免误拒。
            if(!MediaLease.Gate.Wait(2000,token))throw new InvalidOperationException("media_busy");
            try {return new OriginalTunnelSession(WebRtcBridge.CreateOriginal(executable,address,reply,token,stun,udpPort,turnConfig,controller,allowRelayStun,pluginPort));}
            catch {MediaLease.Gate.Release();throw;}
        }
        internal Task SignalAsync(string type,string? id,string? data)=>bridge.SignalAsync(new RemoteRequest{Type=type,Id=id,Data=data});
        public void Dispose()
        {
            if(Interlocked.Exchange(ref disposed,1)!=0)return;
            try {bridge.Dispose();}finally {MediaLease.Gate.Release();}
        }
    }
}
