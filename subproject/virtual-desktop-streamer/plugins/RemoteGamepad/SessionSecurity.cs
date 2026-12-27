using System;
using System.Runtime.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>硬件接口只处理本机交互会话和播放输出，测试服务不调用系统。</summary>
    internal interface ISessionSecurityPlatform
    {
        bool Available {get;}
        bool? Locked();
        bool RequestLock();
        OutputMute? ReadOutput(string? id);
        bool SetMuted(string id,bool muted);
    }
    internal sealed class OutputMute
    {
        internal readonly string Id;
        internal readonly bool Muted;
        internal OutputMute(string id,bool muted){Id=id;Muted=muted;}
    }

    [DataContract]
    internal sealed class SecuritySnapshot
    {
        [DataMember(Name="locked")] public bool? Locked {get;set;}
        [DataMember(Name="muted")] public bool? Muted {get;set;}
        [DataMember(Name="armed")] public bool Armed {get;set;}
        [DataMember(Name="owned")] public bool Owned {get;set;}
        [DataMember(Name="busy")] public bool Busy {get;set;}
        [DataMember(Name="outcome")] public string Outcome {get;set;}="current";
    }

    internal sealed class SecurityPeer
    {
        internal readonly bool MayLock,MayMute;
        internal readonly Func<bool> Current;
        internal bool Armed,Ended,Finish;
        internal SecurityPeer(bool mayLock,bool mayMute,Func<bool> current){MayLock=mayLock;MayMute=mayMute;Current=current;}
        internal bool Valid(){try{return !Ended&&Current();}catch(Exception){return false;}}
    }

    /// <summary>授权仅限本次。只恢复确由本插件静音的原设备，任何异常都不能改动其他设备。</summary>
    internal sealed class SessionSecurity
    {
        private readonly object gate=new object();
        private readonly ISessionSecurityPlatform platform;
        private readonly Action<int> delay;
        private SecurityPeer? owner;
        private string? output;
        internal SessionSecurity(ISessionSecurityPlatform platform,Action<int>? delay=null)
        {this.platform=platform;this.delay=delay??Thread.Sleep;}

        internal SecurityPeer? Open(RemoteAccess grant,Func<bool> current)
        {
            if(!grant.HasSecurity||!platform.Available)return null;
            return new SecurityPeer(grant.Delegated("workstation.lock"),grant.Delegated("audio.mute"),current);
        }
        private bool? Locked(){try{return platform.Locked();}catch(Exception){return null;}}
        private OutputMute? Read(string? id){try{return platform.ReadOutput(id);}catch(Exception){return null;}}
        private void Forget(){owner=null;output=null;}
        private bool Restore()
        {
            if(output==null)return true;
            var old=Read(output);
            if(old==null||old.Id!=output)return false;
            try{
                if(old.Muted){
                    platform.SetMuted(output,false);
                    var actual=Read(output);
                    if(actual==null||actual.Id!=output||actual.Muted)return false;
                }
                Forget();return true;
            }catch(Exception){return false;}
        }
        private string Mute(SecurityPeer peer)
        {
            if(owner!=null)return owner==peer?"current":"busy";
            var state=Read(null);
            if(state==null||string.IsNullOrEmpty(state.Id))return "no_output";
            if(state.Muted)return "already_muted";
            if(!peer.Valid())return "denied";
            try{
                if(!platform.SetMuted(state.Id,true))return "already_muted";
                owner=peer;output=state.Id;
                var actual=Read(state.Id);
                if(actual!=null&&actual.Id==state.Id&&actual.Muted)return "muted";
                return Restore()?"mute_failed":"restore_pending";
            }catch(Exception){return "mute_failed";}
        }
        private string Lock(SecurityPeer peer)
        {
            peer.Armed=false;
            bool? locked=Locked();
            if(!locked.HasValue)return "unknown";
            if(locked.Value){peer.Finish=true;return "locked";}
            if(!peer.Valid())return "denied";
            try{
                if(!platform.RequestLock())return "lock_failed";
                // Windows 非零返回只代表发起。拒绝再发控制指令，有限等待本进程会话的实际状态。
                peer.Finish=true;
                for(int i=0;i<12;i++){if(Locked()==true)return "locked";delay(100);}
                return "requested";
            }catch(Exception){return peer.Finish?"requested":"lock_failed";}
        }
        private string Apply(SecurityPeer peer,string type)
        {
            switch(type){
                case "security.status":return "current";
                case "security.arm" when peer.MayLock:
                    if(Locked()!=false)return "unknown";
                    peer.Armed=true;return "armed";
                case "security.disarm" when peer.MayLock:peer.Armed=false;return "disarmed";
                case "security.lock" when peer.MayLock:return Lock(peer);
                case "security.mute" when peer.MayMute:return Mute(peer);
                case "security.restore" when peer.MayMute&&owner==peer:return Restore()?"restored":"restore_pending";
                default:return "denied";
            }
        }
        internal SecuritySnapshot Execute(SecurityPeer peer,string type,bool busy=false)
        {
            lock(gate){
                if(!platform.Available||!peer.Valid()||peer.Finish)return new SecuritySnapshot{Outcome="denied"};
                // 终端已经手工恢复时放弃归属。临时失联不等于该输出已解除静音。
                bool alreadyRestored=false;
                if(owner!=null&&output!=null){
                    var seen=Read(output);
                    if(seen?.Id==output&&!seen.Muted){
                        alreadyRestored=owner==peer&&peer.MayMute&&type=="security.restore";
                        Forget();
                    }
                    else if(owner.Ended)Restore();
                }
                string outcome=alreadyRestored?"restored":busy&&type=="security.lock"?"busy":Apply(peer,type);
                return new SecuritySnapshot{
                    Outcome=outcome,Armed=peer.Armed,Locked=peer.MayLock?Locked():null,
                    Muted=peer.MayMute?Read(null)?.Muted:null,Owned=peer.MayMute&&owner==peer,
                    Busy=peer.MayMute&&owner!=null&&owner!=peer
                };
            }
        }
        internal bool Close(SecurityPeer peer,bool released)
        {
            lock(gate){
                if(peer.Ended)return true;
                bool ok=owner!=peer||Restore();
                try{
                    if(released&&peer.Armed&&peer.Valid()&&!peer.Finish)ok=Lock(peer)=="locked"&&ok;
                    return ok;
                }finally{peer.Armed=false;peer.Ended=true;}
            }
        }
        internal void Stop()
        {
            lock(gate)if(owner!=null&&!Restore())System.Diagnostics.Trace.TraceWarning("原音频输出尚未确认恢复");
        }
    }

#if !VD_SERVER
    public sealed partial class RemoteGamepadPlugin
    {
        private SessionSecurity workstation=new SessionSecurity(new WindowsSessionSecurity());
        internal ISessionSecurityPlatform TestSecurity {set=>workstation=new SessionSecurity(value,_=>{});}
        private async Task<RemoteReply> GuardAsync(SecurityPeer? peer,RemoteRequest request,bool busy,CancellationToken cancel)
        {
            RemoteReply Error()=>new RemoteReply{Type="operation.error",Error="access_denied",Id=request.Id};
            if(peer==null||string.IsNullOrEmpty(request.Id)||request.Id!.Length>96)return Error();
            var state=await Task.Run(()=>workstation.Execute(peer,request.Type,busy),cancel).ConfigureAwait(false);
            return state.Outcome=="denied"?Error():new RemoteReply{Type="security.current",Id=request.Id,Data=Json(state)};
        }
    }
#endif
}
