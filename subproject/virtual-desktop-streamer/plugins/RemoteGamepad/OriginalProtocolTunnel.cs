using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>将已授权会话中的独立有序消息流适配到本机原协议端点，不负责身份或网络监听。</summary>
    internal sealed class OriginalProtocolTunnel : IDisposable
    {
        private const int MaxPayload=16384;
        private const byte Data=0, Fin=1;
        private readonly OriginalProtocolBridge bridge;
        private readonly Func<OriginalChannel?,byte[],Task> send;

        internal OriginalProtocolTunnel(Func<OriginalChannel?,byte[],Task> send)
        {
            this.send=send??throw new ArgumentNullException(nameof(send));
            bridge=new OriginalProtocolBridge((channel,data)=>SendData(channel,data),data=>SendData(null,data),channel=>SendFin(channel));
        }

        // 仅测试允许提供本机临时端口；正式路径使用固定端口。
        internal OriginalProtocolTunnel(Dictionary<OriginalChannel,int> ports,int discoveryPort,Func<OriginalChannel?,byte[],Task> send)
        {
            this.send=send??throw new ArgumentNullException(nameof(send));
            bridge=new OriginalProtocolBridge(ports,discoveryPort,(channel,data)=>SendData(channel,data),data=>SendData(null,data),channel=>SendFin(channel));
        }

        internal Task OpenAsync(OriginalChannel channel)=>bridge.OpenAsync(channel);

        // 同一路 DataChannel 的调用方必须等待前一条消息处理完成；发送回调同样负责提供背压。
        internal async Task ReceiveAsync(OriginalChannel? channel,byte[] frame)
        {
            if(frame==null || frame.Length<1 || frame.Length>MaxPayload+1)throw new ArgumentException("invalid_tunnel_frame");
            switch(frame[0]) {
                case Data:
                    if(frame.Length==1)throw new ArgumentException("invalid_tunnel_frame");
                    byte[] payload=new byte[frame.Length-1];Buffer.BlockCopy(frame,1,payload,0,payload.Length);
                    if(channel.HasValue)await bridge.WriteAsync(channel.Value,payload).ConfigureAwait(false);
                    else await bridge.SendDiscoveryAsync(payload).ConfigureAwait(false);
                    break;
                case Fin:
                    if(!channel.HasValue || frame.Length!=1)throw new ArgumentException("invalid_tunnel_frame");
                    bridge.FinishWriting(channel.Value);break;
                default:throw new ArgumentException("invalid_tunnel_frame");
            }
        }

        private Task SendData(OriginalChannel? channel,byte[] data)
        {
            var frame=new byte[data.Length+1];frame[0]=Data;Buffer.BlockCopy(data,0,frame,1,data.Length);
            return send(channel,frame);
        }
        private Task SendFin(OriginalChannel channel)=>send(channel,new[]{Fin});
        internal Task StopAsync()=>bridge.StopAsync();
        public void Dispose()=>bridge.Dispose();
    }
}
