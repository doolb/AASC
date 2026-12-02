using System;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal interface IMediaSource : IDisposable
    {
        bool Active { get; }
        Task Completion { get; }
        string Source { get; }
        Task StartAsync(RemoteConfig config,string address,string directory,Func<byte,byte[],Task> packet,CancellationToken token,bool screenshot,string? browserBandwidth=null);
        void Send(RemoteRequest request);
        void ConfigureMedia(int bitrate,bool keyFrame);
    }
    internal static class MediaLease
    {
        // 两种媒体源共享一个租约，避免同一插件同时持有多套采集和输入会话。
        internal static readonly SemaphoreSlim Gate=new SemaphoreSlim(1,1);
    }
}
