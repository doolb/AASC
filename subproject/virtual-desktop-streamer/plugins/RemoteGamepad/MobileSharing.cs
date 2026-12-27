using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
#if VD_SERVER
    internal sealed partial class MobileShareRoom
#else
    public sealed partial class RemoteGamepadPlugin
#endif
    {
        // 接收一台手机的主动分享。插件只持有一次性匹配摘要和密文，不拿接收浏览器生成的邀请原文。
        private readonly object mobileGate=new object();
        private MobileSlot? mobile;
        private sealed class MobileSlot
        {
            internal string Id="",Digest="";
            internal byte[] Header=Array.Empty<byte>();
            internal WebSocket Viewer=null!,Phone=null!;
            internal SemaphoreSlim Output=null!,PhoneOutput=null!;
            internal readonly Stopwatch Time=Stopwatch.StartNew();
            internal readonly TaskCompletionSource<string> Accepted=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            internal long Seen,Joined;
            internal bool Expired=>Time.ElapsedMilliseconds-Seen>=7000||Time.ElapsedMilliseconds>=1800000||
                (Phone==null?Time.ElapsedMilliseconds>=120000:!Accepted.Task.IsCompleted&&Time.ElapsedMilliseconds-Joined>=30000);
        }
        private static bool MobileHex(string? value,int length)=>value!=null&&value.Length==length&&
            value.All(c=>(c>='0'&&c<='9')||(c>='a'&&c<='f'));
        private static bool SameTicket(string first,string second)
        {
            if(first.Length!=second.Length)return false;
            int difference=0;
            for(int i=0;i<first.Length;i++)difference|=first[i]^second[i];
            return difference==0;
        }
        private void LeaveMobile(WebSocket? viewer,MobileSlot? expected=null)
        {
            MobileSlot? slot;
            lock(mobileGate){
                slot=mobile;
                if(slot==null||slot.Viewer!=viewer||expected!=null&&slot!=expected)return;
                mobile=null;
            }
            slot.Accepted.TrySetCanceled();
            try{slot.Phone?.Abort();}catch(Exception){}
        }
        private async Task WatchMobileAsync(MobileSlot slot,CancellationToken token)
        {
            try{
                while(true){
                    await Task.Delay(500,token).ConfigureAwait(false);
                    lock(mobileGate){
                        if(slot!=mobile)return;
                        if(!slot.Expired)continue;
                    }
                    LeaveMobile(slot.Viewer,slot);
                    await ReplyAsync(slot.Viewer,slot.Output,new RemoteReply{Type="mobile.end",Id=slot.Id,Error="mobile_timeout"},token).ConfigureAwait(false);
                    return;
                }
            }catch(Exception){LeaveMobile(slot.Viewer,slot);}
        }
        // 所有写入使用同一 WebSocket 的发送锁，退出时按 id 关联，旧连接不能覆盖新邀请。
#if VD_SERVER
        private async Task MobileCommandAsync(WebSocket socket,SemaphoreSlim send,RemoteRequest request,CancellationToken token)
#else
        private async Task MobileCommandAsync(AssistedPeer participant,WebSocket socket,SemaphoreSlim send,RemoteRequest request,CancellationToken token)
#endif
        {
            string? error=null;
            var reply=new RemoteReply{Type="mobile.current",Id=request.Id};
            MobileSlot? start=null,ending=null,pulse=null;
            lock(mobileGate){
                var slot=mobile;
#if VD_SERVER
                if(!MobileHex(request.Id,32)||token.IsCancellationRequested)error="access_denied";
#else
                if(!participant.Host||participant.Closing||!MobileHex(request.Id,32))error="access_denied";
#endif
                else if(request.Type=="mobile.invite"){
                    if(slot!=null)error="mobile_busy";
                    else if(!MobileHex(request.Data,64))error="mobile_invalid";
                    else{
                        start=mobile=new MobileSlot{Viewer=socket,Output=send,Id=request.Id!,Digest=request.Data!,
                            Header=Enumerable.Range(0,16).Select(i=>Convert.ToByte(request.Id!.Substring(i*2,2),16)).ToArray()};
                        reply.Type="mobile.open";
                    }
                }else if(slot==null||slot.Viewer!=socket||slot.Id!=request.Id||slot.Expired)error="mobile_expired";
                else switch(request.Type){
                    case "mobile.pulse":
                        slot.Seen=slot.Time.ElapsedMilliseconds;
                        if(slot.Accepted.Task.IsCompleted&&MobileHex(request.Data,72))pulse=slot;
                        break;
                    case "mobile.end":ending=slot;reply.Type="mobile.end";break;
                    case "mobile.accept":
                        if(slot.Phone==null||!MobileHex(request.Data,64)||!slot.Accepted.TrySetResult(request.Data!))error="mobile_invalid";
                        else reply.Type="mobile.accepted";
                        break;
                    default:error="access_denied";break;
                }
            }
            if(pulse!=null){
                try{
                    using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
                    timeout.CancelAfter(2000);
                    await ReplyAsync(pulse.Phone,pulse.PhoneOutput,new RemoteReply{Type="mobile.pulse",Id=pulse.Id,Data=request.Data},timeout.Token).ConfigureAwait(false);
                }catch(Exception){LeaveMobile(socket,pulse);error="mobile_expired";}
            }
            if(start!=null)_=WatchMobileAsync(start,token);
            if(ending!=null)LeaveMobile(socket,ending);
            if(error!=null){reply.Type="operation.error";reply.Error=error;}
            await ReplyAsync(socket,send,reply,token).ConfigureAwait(false);
        }
        private async Task MobileJoinAsync(RemoteRequest first,WebSocket socket,SemaphoreSlim send,CancellationToken token)
        {
            MobileSlot? slot;
            lock(mobileGate){
                slot=mobile;
                if(first.Protocol!=2||slot==null||slot.Expired||slot.Phone!=null||!MobileHex(first.Data,32)||
                    !MobileHex(first.Target,64)||!SameTicket(slot.Digest,first.Target!))slot=null;
                else{
                    slot.Phone=socket;slot.PhoneOutput=send;slot.Joined=slot.Time.ElapsedMilliseconds;slot.Digest="";
                }
            }
            if(slot==null){
                await ReplyAsync(socket,send,new RemoteReply{Type="mobile.end",Error="mobile_expired"},token).ConfigureAwait(false);
                return;
            }
            try{
                await ReplyAsync(socket,send,new RemoteReply{Type="mobile.wait",Id=slot.Id},token).ConfigureAwait(false);
                await ReplyAsync(slot.Viewer,slot.Output,new RemoteReply{Type="mobile.pending",Data=first.Data,Id=slot.Id},token).ConfigureAwait(false);
                // 同意前的小包必须是关闭帧，任何提前的媒体、输入与认证消息都不能进入普通操作。
                var buffer=new byte[16384];
                using(var pending=CancellationTokenSource.CreateLinkedTokenSource(token)){
                    pending.CancelAfter(33000);
                    var firstRead=socket.ReceiveAsync(new ArraySegment<byte>(buffer),pending.Token);
                    if(await Task.WhenAny(firstRead,slot.Accepted.Task).ConfigureAwait(false)==firstRead)return;
                    string proof=await slot.Accepted.Task.ConfigureAwait(false);
                    await ReplyAsync(socket,send,new RemoteReply{Type="mobile.accepted",Id=slot.Id,Data=proof},token).ConfigureAwait(false);
                    pending.CancelAfter(8000);
                    await ForwardMobileAsync(slot,buffer,firstRead,pending).ConfigureAwait(false);
                }
            }finally{
                bool notify;
                lock(mobileGate){notify=mobile==slot;}
                LeaveMobile(slot.Viewer,slot);
                if(notify)try{
                    using var deadline=new CancellationTokenSource(2000);
                    await ReplyAsync(slot.Viewer,slot.Output,new RemoteReply{Type="mobile.end",Id=slot.Id},deadline.Token).ConfigureAwait(false);
                }catch(Exception){}
            }
        }
        private async Task ForwardMobileAsync(MobileSlot slot,byte[] buffer,Task<WebSocketReceiveResult> receive,CancellationTokenSource deadline)
        {
            long since=slot.Time.ElapsedMilliseconds;
            int count=0,bytes=0;
            uint last=0;
            using var stream=new MemoryStream();
            while(true){
                WebSocketReceiveResult part=await receive.ConfigureAwait(false);
                if(part.MessageType!=WebSocketMessageType.Binary||stream.Length+part.Count>524326)return;
                stream.Write(buffer,0,part.Count);
                if(part.EndOfMessage){
                    var packet=stream.ToArray();stream.SetLength(0);
                    if(packet.Length<38||packet[0]!=5||packet[17]>2)return;
                    for(int i=0;i<16;i++)if(packet[1+i]!=slot.Header[i])return;
                    uint next=((uint)packet[18]<<24)|((uint)packet[19]<<16)|((uint)packet[20]<<8)|packet[21];
                    if(next!=last+1||next==0)return;
                    last=next;
                    long now=slot.Time.ElapsedMilliseconds;
                    if(now-since>=1000){since=now;count=bytes=0;}
                    bytes+=packet.Length;
                    if(++count>80||bytes>4*1024*1024)return;
                    lock(mobileGate){if(slot!=mobile||slot.Expired)return;}
                    deadline.CancelAfter(8000);
                    await BinaryAsync(slot.Viewer,slot.Output,packet,0,1,deadline.Token).ConfigureAwait(false);
                }
                receive=slot.Phone.ReceiveAsync(new ArraySegment<byte>(buffer),deadline.Token);
            }
        }
    }
}
