using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>每个已认证会话拥有一个 WebRTC 工作组件；媒体通过有界系统管道传入，不开放控制服务端口。</summary>
    internal sealed class WebRtcBridge : IDisposable
    {
        private readonly WorkerProcess process;
        private readonly SemaphoreSlim writing = new SemaphoreSlim(1, 1);
        private readonly CancellationTokenSource stop;
        private int disposed;
        public Task Completion { get; }

        public WebRtcBridge(string executable, string address, Func<RemoteReply, Task> reply, CancellationToken token, string bandwidth = "standard", string stunServer = "", int mediaUdpPort = 0)
            : this(executable,address,reply,token,bandwidth,stunServer,mediaUdpPort,false) { }

        internal static WebRtcBridge CreateOriginal(string executable,string address,Func<RemoteReply,Task> reply,CancellationToken token,string stunServer,int udpPort,string? turnConfig=null,string? controller=null,bool allowRelayStun=false,int pluginPort=0,bool enableForward=false,bool forwardOnly=false,bool useQuic=false,bool turnTcp=false)
        { return new WebRtcBridge(executable,address,reply,token,"standard",stunServer,udpPort,true,turnConfig,controller,allowRelayStun,pluginPort,enableForward,forwardOnly,useQuic,turnTcp); }

        private WebRtcBridge(string executable,string address,Func<RemoteReply,Task> reply,CancellationToken token,string bandwidth,string stunServer,int mediaUdpPort,bool original,string? turnConfig=null,string? controller=null,bool allowRelayStun=false,int pluginPort=0,bool enableForward=false,bool forwardOnly=false,bool useQuic=false,bool turnTcp=false)
        {
            string normalizedStun=original && allowRelayStun
                ? OriginalReverseService.NormalizeRelayStun(stunServer)
                : OptionStore.NormalizeStun(stunServer);
            // 纯端口转发轻量模式允许与主媒体会话共存，不抢占固定 mediaUdpPort，使用操作系统随机 UDP 端口。
            string port=(forwardOnly?0:OptionStore.NormalizeMediaUdpPort(mediaUdpPort)).ToString(System.Globalization.CultureInfo.InvariantCulture);
            string arguments=original
                ? "--original-tunnel "+LocalWorker.Quote(address)+" "+port+" "+LocalWorker.Quote(normalizedStun)
                : LocalWorker.Quote(address)+" "+LocalWorker.Quote(VirtualDesktopClient.Shared.BrowserBandwidth.Parse(bandwidth).Name)+" "+LocalWorker.Quote(normalizedStun)+" "+port;
            if(original && turnConfig!=null) {
                if(controller==null || controller.Length!=64 || !System.Linq.Enumerable.All(controller,Uri.IsHexDigit))
                    throw new ArgumentException("invalid_turn_controller");
                arguments+=" "+LocalWorker.Quote(turnConfig)+" "+controller;
            }
            // 仅将本机专用隧道插件端口（强制 Relay 签发鉴权）传给原协议工作进程，绝不传入 38960 免认证回环端口。
            if(original && !forwardOnly && pluginPort>=1024 && pluginPort<=65535)
                arguments+=" --plugin-port "+pluginPort.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if(original && (enableForward || forwardOnly))
                arguments+=" --enable-forward";
            if(original && forwardOnly)
                arguments+=" --forward-only";
            if(original && useQuic)
                arguments+=" --quic";
            if(original && turnTcp)
                arguments+=" --turn-tcp";
            stop = CancellationTokenSource.CreateLinkedTokenSource(token);
            try {process = LocalWorker.Start(executable, arguments);}
            catch {stop.Dispose();throw;}
            Completion = Task.Run(async () => {
                while (!stop.IsCancellationRequested)
                {
                    string? line = await process.StandardOutput.ReadLineAsync().ConfigureAwait(false);
                    if (line == null) { if (stop.IsCancellationRequested) return; throw new IOException("WebRTC 工作组件已退出"); }
                    if (line.Length > 131072) throw new InvalidDataException("WebRTC 信令过大");
                    RemoteReply message;
                    using (var stream = new MemoryStream(Encoding.UTF8.GetBytes(line)))
                        message = (RemoteReply)new DataContractJsonSerializer(typeof(RemoteReply)).ReadObject(stream)!;
                    if (message.Type != "rtc.answer" && message.Type != "rtc.ice" && message.Type != "rtc.state" && message.Type != "rtc.stats" && message.Type != "rtc.error" && message.Type!="rtc.encoding" && message.Type!="rtc.control" && message.Type!="rtc.control.open" && message.Type!="rtc.control.closed")
                        throw new InvalidDataException("WebRTC 工作组件响应无效");
                    await reply(message).ConfigureAwait(false);
                    if (message.Type == "rtc.error") throw new IOException("WebRTC 协商或媒体失败");
                }
            });
        }

        public Task SignalAsync(RemoteRequest request)
        {
            if (request.Data == null || request.Data.Length > 65536) throw new InvalidDataException("WebRTC 信令无效");
            using (var stream = new MemoryStream())
            {
                new DataContractJsonSerializer(typeof(RemoteRequest)).WriteObject(stream, request);
                return PacketAsync(5, stream.ToArray());
            }
        }

        public async Task PacketAsync(byte kind, byte[] bytes)
        {
            if (bytes.Length > 32 * 1024 * 1024) throw new InvalidDataException("WebRTC 媒体包过大");
            using(CancellationTokenSource deadline=CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
            {
            deadline.CancelAfter(2000);
            // Framework管道取消不能保证中断底层阻塞写；到期关闭所属工作组件，解除媒体与信令排队。
            using(CancellationTokenRegistration interrupt=deadline.Token.Register(()=> { try { if(!process.HasExited)process.Kill(); } catch(Exception) { } }))
            {
            await writing.WaitAsync(deadline.Token).ConfigureAwait(false);
            try
            {
                byte[] header = new byte[5]; header[0] = kind;
                Buffer.BlockCopy(BitConverter.GetBytes(bytes.Length), 0, header, 1, 4);
                await process.StandardInput.BaseStream.WriteAsync(header, 0, header.Length, deadline.Token).ConfigureAwait(false);
                await process.StandardInput.BaseStream.WriteAsync(bytes, 0, bytes.Length, deadline.Token).ConfigureAwait(false);
                await process.StandardInput.BaseStream.FlushAsync(deadline.Token).ConfigureAwait(false);
            }
            finally { writing.Release(); }
            }
            }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            stop.Cancel();
            // 先终止组件，解除可能阻塞的管道写入，再由上层等待媒体任务并归还宿主租约。
            try { if (!process.HasExited) process.Kill(); } catch (InvalidOperationException) { }
            LocalWorker.Stop(process);
        }
    }
}
