using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal enum OriginalChannel { Messaging, Input, Video, Audio }

    /// <summary>仅提供会话内本机端点桥接；上层必须先完成独立认证和授权，当前不对外暴露。</summary>
    internal sealed class OriginalProtocolBridge : IDisposable
    {
        private const int MaxChunk = 16384;
        private readonly object gate = new object();
        private readonly Dictionary<OriginalChannel, int> ports;
        private readonly Dictionary<OriginalChannel, StreamState> streams = new Dictionary<OriginalChannel, StreamState>();
        private readonly HashSet<OriginalChannel> opened = new HashSet<OriginalChannel>();
        private readonly List<Task> readerTasks = new List<Task>();
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private readonly Func<OriginalChannel, byte[], Task> received;
        private readonly Func<OriginalChannel, Task> readEnded;
        private readonly Func<byte[], Task> discoveryReceived;
        private readonly UdpClient discovery;
        private readonly int discoveryPort;
        private readonly Task discoveryTask;
        private bool disposed;

        internal OriginalProtocolBridge(Func<OriginalChannel, byte[], Task> received, Func<byte[], Task> discoveryReceived, Func<OriginalChannel, Task> readEnded)
            : this(new Dictionary<OriginalChannel, int> { {OriginalChannel.Messaging,38810}, {OriginalChannel.Input,38820}, {OriginalChannel.Video,38830}, {OriginalChannel.Audio,38840} },38850,received,discoveryReceived,readEnded) { }

        // 测试可注入本机端口，无法选择其他地址；生产只使用上面的固定端口表。
        internal OriginalProtocolBridge(Dictionary<OriginalChannel, int> ports, int discoveryPort, Func<OriginalChannel, byte[], Task> received, Func<byte[], Task> discoveryReceived, Func<OriginalChannel, Task> readEnded)
        {
            if(ports.Count!=4 || discoveryPort<1 || discoveryPort>65535)throw new ArgumentException("invalid_endpoint_map");
            foreach(OriginalChannel channel in Enum.GetValues(typeof(OriginalChannel)))
                if(!ports.TryGetValue(channel,out int port) || port<1 || port>65535)throw new ArgumentException("invalid_endpoint_map");
            this.ports=new Dictionary<OriginalChannel,int>(ports);this.discoveryPort=discoveryPort;
            this.received=received??throw new ArgumentNullException(nameof(received));this.discoveryReceived=discoveryReceived??throw new ArgumentNullException(nameof(discoveryReceived));
            this.readEnded=readEnded??throw new ArgumentNullException(nameof(readEnded));
            discovery=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
            discoveryTask=ReadDiscoveryAsync();
        }

        internal async Task OpenAsync(OriginalChannel channel)
        {
            if(!ports.TryGetValue(channel,out int port))throw new ArgumentException("invalid_channel");
            var state=new StreamState();
            lock(gate) {
                if(disposed)throw new ObjectDisposedException(nameof(OriginalProtocolBridge));
                if(!opened.Add(channel))throw new InvalidOperationException("channel_already_open");
                streams.Add(channel,state);
            }
            try {
                // 仅允许回环端点，不使用任何远端提交的主机或端口。
                Task timeout=Task.Delay(12000,stop.Token);
                while(true) {
                    Task connect=state.Client.ConnectAsync(IPAddress.Loopback,port);
                    if(await Task.WhenAny(connect,timeout).ConfigureAwait(false)!=connect) {stop.Token.ThrowIfCancellationRequested();throw new TimeoutException("original_channel_timeout");}
                    try {await connect.ConfigureAwait(false);break;}
                    catch(SocketException error) when(error.SocketErrorCode==SocketError.ConnectionRefused && !timeout.IsCompleted) {
                        // 原厂可能在 UDP hello 后才监听 TCP；只重试尚未建立的连接。
                        lock(gate) {
                            if(disposed)throw new ObjectDisposedException(nameof(OriginalProtocolBridge));
                            state.Client.Close();state.Client=new TcpClient(AddressFamily.InterNetwork){NoDelay=true};
                        }
                        await Task.Delay(25,stop.Token).ConfigureAwait(false);
                    }
                }
                lock(gate) {if(disposed)throw new ObjectDisposedException(nameof(OriginalProtocolBridge));state.Stream=state.Client.GetStream();readerTasks.Add(ReadStreamAsync(channel,state));}
            } catch {Remove(channel,state);throw;}
        }

        internal async Task WriteAsync(OriginalChannel channel, byte[] data)
        {
            Validate(data);
            StreamState state;
            lock(gate) {if(disposed)throw new ObjectDisposedException(nameof(OriginalProtocolBridge));if(!streams.TryGetValue(channel,out state!) || state.InputEnded)throw new InvalidOperationException("channel_not_open");}
            // 禁止在桥接层排入无界写队列；调用方必须等待前一次写入完成。
            if(!await state.Writing.WaitAsync(0,stop.Token).ConfigureAwait(false))throw new InvalidOperationException("channel_write_busy");
            try {
                lock(gate) {if(disposed || state.InputEnded || !streams.TryGetValue(channel,out var current) || !ReferenceEquals(current,state))throw new InvalidOperationException("channel_not_open");}
                try {await (state.Stream??throw new InvalidOperationException("channel_not_ready")).WriteAsync(data,0,data.Length,stop.Token).ConfigureAwait(false);}
                catch {Remove(channel,state);throw;}
            }
            finally {state.Writing.Release();}
        }

        internal void FinishWriting(OriginalChannel channel)
        {
            StreamState state;
            lock(gate) {if(disposed)throw new ObjectDisposedException(nameof(OriginalProtocolBridge));if(!streams.TryGetValue(channel,out state!) || state.InputEnded)throw new InvalidOperationException("channel_not_open");}
            if(!state.Writing.Wait(0))throw new InvalidOperationException("channel_write_busy");
            try {
                bool complete;
                lock(gate) {if(disposed || state.InputEnded || !streams.TryGetValue(channel,out var current) || !ReferenceEquals(current,state))throw new InvalidOperationException("channel_not_open");state.InputEnded=true;complete=state.OutputEnded;}
                try {state.Client.Client.Shutdown(SocketShutdown.Send);}
                catch {Remove(channel,state);throw;}
                if(complete)Remove(channel,state);
            }
            finally {state.Writing.Release();}
        }

        internal async Task SendDiscoveryAsync(byte[] data)
        {
            Validate(data);
            lock(gate) {if(disposed)throw new ObjectDisposedException(nameof(OriginalProtocolBridge));}
            await discovery.SendAsync(data,data.Length,new IPEndPoint(IPAddress.Loopback,discoveryPort)).ConfigureAwait(false);
        }

        private async Task ReadStreamAsync(OriginalChannel channel, StreamState state)
        {
            bool eof=false;
            try {
                var stream=state.Stream??throw new InvalidOperationException("channel_not_ready");var buffer=new byte[MaxChunk];
                while(!stop.IsCancellationRequested) {
                    int count=await stream.ReadAsync(buffer,0,buffer.Length,stop.Token).ConfigureAwait(false);
                    if(count==0){eof=true;break;}
                    var data=new byte[count];Buffer.BlockCopy(buffer,0,data,0,count);
                    await received(channel,data).ConfigureAwait(false);
                }
            } catch(Exception ex) when(ex is IOException || ex is SocketException || ex is ObjectDisposedException || ex is OperationCanceledException || ex is TimeoutException || ex is InvalidOperationException) { }
            finally {
                bool complete;
                await state.Writing.WaitAsync().ConfigureAwait(false);
                try {lock(gate) {state.OutputEnded=true;complete=state.InputEnded || !eof;}}
                finally {state.Writing.Release();}
                if(complete)Remove(channel,state);
                // 仅在真正读到本机 TCP EOF 且会话未取消时发送 FIN，避免背压/发送失败时发出伪 FIN。
                if(eof && !stop.IsCancellationRequested)
                {
                    try {await readEnded(channel).ConfigureAwait(false);}
                    catch(Exception ex) when(ex is IOException || ex is ObjectDisposedException || ex is OperationCanceledException || ex is TimeoutException || ex is InvalidOperationException) { }
                }
            }
        }

        private async Task ReadDiscoveryAsync()
        {
            try {
                while(!stop.IsCancellationRequested) {
                    UdpReceiveResult packet=await discovery.ReceiveAsync().ConfigureAwait(false);
                    if(IPAddress.IsLoopback(packet.RemoteEndPoint.Address) && packet.Buffer.Length>0 && packet.Buffer.Length<=MaxChunk)
                        await discoveryReceived(packet.Buffer).ConfigureAwait(false);
                }
            } catch(Exception ex) when(ex is SocketException || ex is ObjectDisposedException || ex is OperationCanceledException || ex is TimeoutException || ex is InvalidOperationException) { }
        }

        private static void Validate(byte[] data)
        {if(data==null || data.Length==0 || data.Length>MaxChunk)throw new ArgumentException("invalid_original_packet");}
        private void Remove(OriginalChannel channel,StreamState state)
        {lock(gate) {if(streams.TryGetValue(channel,out var found) && ReferenceEquals(found,state))streams.Remove(channel);}state.Client.Close();}
        internal async Task StopAsync()
        {
            Task[] readers;
            lock(gate) {
                var pending=new List<Task> {discoveryTask};
                pending.AddRange(readerTasks);
                readers=pending.ToArray();
                Dispose();
            }
            try {await Task.WhenAll(readers).ConfigureAwait(false);} catch(Exception) { }
        }
        public void Dispose()
        {
            lock(gate) {if(disposed)return;disposed=true;stop.Cancel();discovery.Close();foreach(var state in streams.Values)state.Client.Close();streams.Clear();}
        }
        private sealed class StreamState
        {
            // 关闭 Nagle 算法，避免本机原协议四通道键鼠/消息与视频尾包被延迟 40–200 ms。
            internal TcpClient Client=new TcpClient(AddressFamily.InterNetwork){NoDelay=true};
            internal readonly SemaphoreSlim Writing=new SemaphoreSlim(1,1);
            internal NetworkStream? Stream;
            internal bool InputEnded,OutputEnded;
        }
    }
}
