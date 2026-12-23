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

        internal static OriginalTunnelSession Start(string executable,string address,Func<RemoteReply,Task> reply,CancellationToken token,string stun,int udpPort,string? turnConfig=null,string? controller=null,bool allowRelayStun=false)
        {
            if(!MediaLease.Gate.Wait(0))throw new InvalidOperationException("media_busy");
            try {return new OriginalTunnelSession(WebRtcBridge.CreateOriginal(executable,address,reply,token,stun,udpPort,turnConfig,controller,allowRelayStun));}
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
