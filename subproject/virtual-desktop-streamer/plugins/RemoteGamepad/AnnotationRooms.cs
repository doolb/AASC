using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net.WebSockets;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>只转发临时笔迹。成员凭据属于一条已认证的连接，服务端不保存历史图形或媒体。</summary>
    internal sealed class AnnotationRooms
    {
        internal sealed class Peer
        {
            internal readonly Func<bool> Live;
            internal readonly Func<RemoteReply,Task> Deliver;
            internal string? Room;
            internal int Pen;
            internal long BudgetAt,JoinAt;
            internal int Commands,Attempts;
            internal Peer(Func<bool> live,Func<RemoteReply,Task> deliver){Live=live;Deliver=deliver;}
        }
        private readonly object gate=new object();
        private readonly List<Peer> members=new List<Peer>();
        private readonly Func<long> now;
        private int serial;
        internal AnnotationRooms(Func<long>? clock=null)
        {
            var watch=Stopwatch.StartNew();
            now=clock??(()=>watch.ElapsedMilliseconds);
        }

        internal void Leave(Peer? peer)
        {
            if(peer==null)return;
            lock(gate){
                members.Remove(peer);
                peer.Room=null;peer.Pen=0;
            }
        }
        private static RemoteReply Error(RemoteRequest request,string error)=>
            new RemoteReply{Type="operation.error",Id=request.Id,Error=error};

        private RemoteReply Join(Peer peer,RemoteRequest request,long stamp)
        {
            if(stamp-peer.JoinAt>=10000){peer.JoinAt=stamp;peer.Attempts=0;}
            if(++peer.Attempts>6)return Error(request,"annotation_rate");
            if(peer.Room!=null)return Error(request,"annotation_joined");
            string? code=request.InkRoom;
            if(request.Type=="annotation.open"){
                do{code=Guid.NewGuid().ToString("N").Substring(0,12).ToUpperInvariant();}
                while(members.Any(m=>m.Room==code));
            }else if(code==null||code.Length!=12||!members.Any(m=>m.Room==code&&m.Live()))
                return Error(request,"annotation_unknown");
            var used=members.Where(m=>m.Room==code).Select(m=>m.Pen%4).ToArray();
            if(used.Length>=4)return Error(request,"annotation_full");
            // 笔号递增，取模后对应四种固定颜色。退出再加入时不复用上一轮的收件地址。
            do{serial=serial==int.MaxValue?1:serial+1;}while(used.Contains(serial%4));
            peer.Room=code;peer.Pen=serial;
            members.Add(peer);
            return new RemoteReply{Type="annotation.joined",Id=request.Id,InkRoom=code,InkPen=peer.Pen};
        }

        internal async Task<RemoteReply?> ExecuteAsync(Peer peer,RemoteRequest request)
        {
            KeyValuePair<Peer,int>[] targets;
            int author;
            lock(gate){
                if(!peer.Live())return Error(request,"access_denied");
                long stamp=now();
                if(request.Type=="annotation.open"||request.Type=="annotation.join")return Join(peer,request,stamp);
                if(peer.Room==null||peer.Pen!=request.InkPen)return Error(request,"annotation_stale");
                if(request.Type=="annotation.leave"){
                    Leave(peer);return new RemoteReply{Type="annotation.left",Id=request.Id,InkPen=request.InkPen};
                }
                if(stamp-peer.BudgetAt>=1000){peer.BudgetAt=stamp;peer.Commands=0;}
                if(++peer.Commands>30)return Error(request,"annotation_rate");
                if(request.Type=="annotation.stroke"){
                    int[]? values=request.Ink;
                    if(values==null||values.Length<2||values.Length>32||values.Length%2!=0||
                        values.Any(v=>v<0||v>10000))return Error(request,"annotation_points");
                }else if(request.Type!="annotation.clear")return Error(request,"annotation_unknown");
                author=peer.Pen;
                targets=members.Where(m=>m.Room==peer.Room&&m.Live()).Select(m=>new KeyValuePair<Peer,int>(m,m.Pen)).ToArray();
            }
            // 合法笔迹也回发给作者，统一以服务器实际接受的内容显示。慢接收者不会占有房间锁。
            await Task.WhenAll(targets.Select(Forward)).ConfigureAwait(false);
            return null;
            async Task Forward(KeyValuePair<Peer,int> target)
            {
                var remote=target.Key;
                lock(gate){
                    if(peer.Pen!=author||remote.Pen!=target.Value||!remote.Live()||!peer.Live())return;
                }
                var reply=new RemoteReply{Type=request.Type,InkPen=author,InkFor=target.Value,
                    Ink=request.Type=="annotation.stroke"?request.Ink:null};
                try{await remote.Deliver(reply).ConfigureAwait(false);}
                catch(Exception){lock(gate)if(remote.Pen==target.Value)Leave(remote);}
            }
        }
    }

#if !VD_SERVER
    public sealed partial class RemoteGamepadPlugin
    {
        private readonly AnnotationRooms annotations=new AnnotationRooms();

        private static AnnotationRooms.Peer AnnotationPeer(WebSocket socket,SemaphoreSlim send,RemoteAccess access,
            AssistedPeer participant,CancellationToken lifetime)
        {
            bool Current()=>!lifetime.IsCancellationRequested&&!participant.Closing&&!access.Expired&&socket.State==WebSocketState.Open;
            async Task Deliver(RemoteReply reply)
            {
                using var limit=CancellationTokenSource.CreateLinkedTokenSource(lifetime);
                limit.CancelAfter(1200);
                if(Current())await ReplyAsync(socket,send,reply,limit.Token).ConfigureAwait(false);
            }
            return new AnnotationRooms.Peer(Current,Deliver);
        }
    }
#endif
}
