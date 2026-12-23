using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net.WebSockets;
using System.Runtime.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    internal sealed class AssistedPeer
    {
        [DataMember(Name="id")] public string Id {get;set;}=Guid.NewGuid().ToString("N");
        [DataMember(Name="label")] public string Label {get;set;}="";
        [DataMember(Name="scopes")] public string[] Scopes {get;set;}=Array.Empty<string>();
        [DataMember(Name="assisted")] public bool Assisted {get;set;}
        [DataMember(Name="controller")] public bool Controller {get;set;}
        [DataMember(Name="closing")] public bool Closing {get;set;}
        internal readonly Action Interrupt;
        internal readonly bool Host;
        internal AssistedPeer(RemoteAccess grant,bool host,Action interrupt)
        {
            Host=host;Interrupt=interrupt;Controller=grant.Has("input");Assisted=grant.Assisted;
            Label=grant.Profile?.Id??(grant.Admin?"管理令牌":grant.LocalAccess?"回环连接":"宿主账号");
            Scopes=grant.Profile?.Allow??Array.Empty<string>();
        }
    }
    [DataContract]
    internal sealed class AssistanceSnapshot
    {
        [DataMember(Name="enabled")] public bool Enabled {get;set;}
        [DataMember(Name="revision")] public string Revision {get;set;}="";
        [DataMember(Name="busy")] public bool Busy {get;set;}
        [DataMember(Name="peers")] public AssistedPeer[] Peers {get;set;}=Array.Empty<AssistedPeer>();
        [DataMember(Name="pending")] public AssistedPeer[] Pending {get;set;}=Array.Empty<AssistedPeer>();
    }
    /// <summary>只管理本插件实例的连接。管理员使用显式管理凭证和真实回环来源，申请方不能自行批准或断开他人。</summary>
    internal sealed class Assistance
    {
        private const long Lease=6000,Wait=30000;
        private readonly object gate=new object();
        private readonly Func<long> now;
        private readonly HashSet<AssistedPeer> active=new HashSet<AssistedPeer>();
        private readonly Dictionary<AssistedPeer,Proposal> pending=new Dictionary<AssistedPeer,Proposal>();
        private AssistedPeer? owner;
        private long last;
        private sealed class Proposal
        {
            internal long Start;
            internal bool Accepted;
            internal HashSet<AssistedPeer>? Replacing;
            internal string? Rejected;
        }
        internal Assistance(Func<long>? clock=null)
        {
            var watch=Stopwatch.StartNew();
            now=clock??(()=>watch.ElapsedMilliseconds);
        }
        internal int Count {get{lock(gate)return active.Count(p=>p.Controller&&p!=owner&&!p.Closing);}}
        private void StopHost(List<AssistedPeer> close)
        {
            owner=null;
            foreach(var p in pending.Values)p.Rejected="assistance_offline";
            foreach(var p in active.Where(x=>x.Assisted))Mark(p,close);
        }
        private static void Mark(AssistedPeer peer,List<AssistedPeer> close)
        {
            if(peer.Closing)return;
            peer.Closing=true;close.Add(peer);
        }
        private static void Close(List<AssistedPeer> close)
        {
            foreach(var peer in close)try{peer.Interrupt();}catch(Exception){ /* 网络已经由另一条断开路径释放。 */ }
        }

        internal void Expire()
        {
            var close=new List<AssistedPeer>();
            lock(gate){
                long t=now();
                if(owner!=null&&t-last>=Lease)StopHost(close);
                foreach(var p in pending.Values)if(t-p.Start>=Wait&&p.Rejected==null)p.Rejected="assistance_timeout";
            }
            Close(close);
        }
        internal async Task WatchAsync(CancellationToken token)
        {
            try{while(!token.IsCancellationRequested){await Task.Delay(500,token).ConfigureAwait(false);Expire();}}
            catch(OperationCanceledException)when(token.IsCancellationRequested){}
        }
        internal string? Begin(AssistedPeer peer)
        {
            Expire();
            lock(gate){
                if(!peer.Assisted){
                    // 接管已批准时先保留输入席位。常规多人直连仍可用，只有受保护的协助期间不能插入。
                    if(peer.Controller&&(active.Any(p=>p.Assisted)||Reserved()))return "assistance_busy";
                    active.Add(peer);return null;
                }
                if(owner==null)return "assistance_offline";
                if(pending.Count>=4||pending.Keys.Any(p=>p.Label==peer.Label)||active.Any(p=>p.Assisted&&p.Label==peer.Label))return "assistance_busy";
                pending.Add(peer,new Proposal{Start=now()});return "waiting";
            }
        }
        // 本机接待窗口保持前台、申请人已被接纳且没有接管或并行控制时，方可改变本机状态。
        internal bool Authorizes(AssistedPeer current)
        {
            lock(gate)return current.Assisted&&owner!=null&&!owner.Closing&&now()-last<Lease&&
                active.Contains(current)&&!current.Closing&&!Reserved()&&!OtherController(current);
        }
        internal bool OtherController(AssistedPeer current)
        {
            lock(gate)return active.Any(p=>p!=owner&&p!=current&&p.Controller);
        }
        private bool Reserved()=>pending.Values.Any(p=>p.Accepted&&p.Rejected==null);
        private AssistedPeer[] Others(AssistedPeer actor)=>active.Where(p=>p!=actor&&(p.Controller||p.Assisted)).ToArray();
        private static string Revision(AssistedPeer[] peers)=>string.Join(",",peers.Select(p=>p.Id).OrderBy(id=>id,StringComparer.Ordinal));
        private bool Occupied()=>active.Any(p=>p!=owner&&(p.Controller||p.Assisted));
        internal string? Check(AssistedPeer peer)
        {
            Expire();
            lock(gate){
                if(!pending.TryGetValue(peer,out var proposal))return "assistance_cancelled";
                if(proposal.Rejected!=null)return proposal.Rejected;
                if(!proposal.Accepted)return "waiting";
                if(owner==null)return "assistance_offline";
                if(proposal.Replacing?.Count>0)return "waiting";
                if(Occupied())return "assistance_busy";
                pending.Remove(peer);active.Add(peer);return null;
            }
        }
        internal void Leave(AssistedPeer peer,bool released=true)
        {
            var close=new List<AssistedPeer>();
            lock(gate){
                if(owner==peer)StopHost(close);
                active.Remove(peer);pending.Remove(peer);
                foreach(var proposal in pending.Values){
                    if(proposal.Replacing?.Remove(peer)==true&&!released&&proposal.Rejected==null)
                        proposal.Rejected="assistance_release_failed";
                }
            }
            Close(close);
        }
        internal string? Act(AssistedPeer actor,string type,string? target,out AssistanceSnapshot? snapshot,string? revision=null)
        {
            Expire();
            snapshot=null;
            var close=new List<AssistedPeer>();
            lock(gate){
                if(!actor.Host||!active.Contains(actor)||actor.Closing)return "access_denied";
                if(owner!=null&&owner!=actor&&type!="assist.poll")return "assistance_busy";
                switch(type){
                    case "assist.open":owner=actor;last=now();break;
                    case "assist.close":if(owner==actor)StopHost(close);break;
                    case "assist.poll":if(owner==actor)last=now();break;
                    case "assist.accept":case "assist.reject":case "assist.takeover":
                        if(owner!=actor)return "assistance_offline";
                        var request=pending.FirstOrDefault(p=>p.Key.Id==target).Value;
                        if(request==null||request.Rejected!=null||request.Accepted)return "assistance_cancelled";
                        if(type=="assist.reject"){request.Rejected="assistance_denied";break;}
                        if(Reserved())return "assistance_busy";
                        if(type=="assist.takeover"){
                            var others=Others(actor);
                            // 只中断管理员看到且明确批准替换的集合。不能让旧确认影响新加入的参与者。
                            if(others.Length==0||others.Any(p=>p.Closing)||revision!=Revision(others))return "assistance_changed";
                            request.Replacing=new HashSet<AssistedPeer>(others);
                            foreach(var other in others)Mark(other,close);
                        }else if(Occupied())return "assistance_busy";
                        request.Accepted=true;break;
                    case "assist.end":
                        var selected=active.FirstOrDefault(p=>p.Id==target&&p!=actor&&(p.Controller||p.Assisted));
                        if(selected==null)return "assistance_cancelled";
                        Mark(selected,close);break;
                    case "assist.endAll":
                        foreach(var other in active.Where(p=>p!=actor&&(p.Controller||p.Assisted)))Mark(other,close);
                        break;
                    default:return "access_denied";
                }
                var peers=Others(actor);
                snapshot=new AssistanceSnapshot{
                    Enabled=owner==actor,Busy=owner!=null&&owner!=actor,
                    Peers=peers,Revision=Revision(peers),
                    Pending=owner==actor?pending.Where(pair=>pair.Value.Rejected==null&&!pair.Value.Accepted).Select(pair=>pair.Key).ToArray():Array.Empty<AssistedPeer>()
                };
            }
            Close(close);
            return null;
        }
    }

    public sealed partial class RemoteGamepadPlugin
    {
        private readonly Assistance assistance=new Assistance();

        // 待确认期间只接受携带同一申请编号的轮询，不创建宿主会话。旧客户端即使拿到委派也不能跳过同意。
        private async Task<string?> JoinAsync(AssistedPeer peer,RemoteAccess grant,WebSocket socket,SemaphoreSlim send,CancellationToken token)
        {
            string? state=assistance.Begin(peer);
            while(state=="waiting"){
                await ReplyAsync(socket,send,new RemoteReply{Type="session.pending",Id=peer.Id},token).ConfigureAwait(false);
                using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
                timeout.CancelAfter(5000);
                var request=await ReceiveAsync(socket,timeout.Token).ConfigureAwait(false);
                if(request.Type!="assist.wait"||request.Id!=peer.Id)return "assistance_cancelled";
                if(!grant.Current(dataDirectory!))return "unauthorized";
                state=assistance.Check(peer);
                if(state=="waiting")await Task.Delay(400,token).ConfigureAwait(false);
            }
            return state;
        }
        private RemoteReply AssistanceCommand(AssistedPeer peer,RemoteRequest request)
        {
            string? error=assistance.Act(peer,request.Type,request.Target,out var snapshot,request.Revision);
            return new RemoteReply{Type=error==null?"assist.current":"operation.error",Id=request.Id,Error=error,
                Data=snapshot==null?null:Json(snapshot),ControllerCount=assistance.Count};
        }
    }
}
