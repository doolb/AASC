using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>一条认证连接持有一个不可由远端指定的实例。实际所有权以当前宿主控制器的回读为准。</summary>
    internal sealed class SessionDisplay
    {
        internal volatile string? Target;
        internal volatile bool Recover;
        internal bool Active=>Target!=null;
    }

    internal sealed partial class VirtualMonitorControl
    {
        private IHostSessionDisplayServices SessionControl=>service as IHostSessionDisplayServices??throw new NotSupportedException();
        private volatile SessionDisplay? temporary;
        internal bool Occupied=>temporary!=null;
        private static VirtualMonitorState Rejected(string reason)=>new VirtualMonitorState{Error=reason};
        private static bool External(VirtualMonitorState state)=>state.Outputs.Any(o=>o.Valid&&!o.VendorMonitor);
        private static VirtualMonitorOutput? Sole(VirtualMonitorState state)
        {
            var vendors=state.Outputs.Where(o=>o.VendorMonitor).Take(2).ToArray();
            return vendors.Length==1&&vendors[0].Owned&&vendors[0].Target.Length!=0?vendors[0]:null;
        }

        private VirtualMonitorState ReadSession()
        {
            var current=service!.GetVirtualMonitorState();
            if(!current.Supported&&current.Error==null)current.Error="unsupported";
            var active=temporary;
            if(active!=null&&current.Error==null&&!current.Outputs.Any(o=>o.Target==active.Target)){
                // 已经从系统拓扑消失，放弃归属。不可按同名设备重新认领。
                active.Target=null;active.Recover=false;temporary=null;
            }
            return current;
        }

        private VirtualMonitorState ReleaseSession(SessionDisplay owner)
        {
            var state=ReadSession();
            if(state.Error!=null||!owner.Active)return state;
            if(temporary!=owner||Sole(state)?.Target!=owner.Target)return Rejected("monitor_ownership_conflict");
            if(!External(state))return Rejected("monitor_last_output");
            var result=SessionControl.RemoveSessionDisplay(owner.Target!);
            var after=ReadSession();
            if(!owner.Active&&after.Error==null)return after;
            return Rejected(result.Error??after.Error??"monitor_remove_unconfirmed");
        }

        private VirtualMonitorState AddSession(SessionDisplay owner,VirtualMonitorState before,int w,int h)
        {
            if(temporary!=null)return Rejected("monitor_busy");
            if(!External(before))return Rejected("monitor_last_output");
            if(before.Outputs.Any(o=>o.VendorMonitor))return Rejected("vendor_monitor_exists");
            // 已通过实际拓扑排除已有原厂屏。添加失败也可能已经产生输出，需复读后再作判断。
            VirtualMonitorState result;
            try{result=SessionControl.AddSessionDisplay(w,h);}
            catch(Exception){result=Rejected("monitor_create_failed");}
            var after=ReadSession();
            var added=Sole(after.Error==null?after:result);
            if(added==null||before.Outputs.Any(o=>o.Target==added.Target))
                return Rejected(result.Error??after.Error??"monitor_create_unconfirmed");
            owner.Recover=false;owner.Target=added.Target;temporary=owner;
            if(result.Error==null&&after.Error==null&&added.Valid&&added.Width==w&&added.Height==h)return after;
            owner.Recover=true;
            if(ReleaseSession(owner).Error!=null)return Rejected("monitor_restore_pending");
            return Rejected(result.Error??"monitor_mode_unconfirmed");
        }

        private VirtualMonitorState ApplySession(SessionDisplay owner,RemoteRequest request)
        {
            var state=ReadSession();
            if(request.Type=="monitor.session.status"||state.Error!=null)return state;
            if(request.Type=="monitor.session.add"){
                VirtualMonitorOptions.Normalize("manual",request.Width,request.Height);
                return AddSession(owner,state,request.Width,request.Height);
            }
            var old=Sole(state);
            if(temporary!=owner||!owner.Active||old==null||old.Target!=owner.Target||request.Target!=owner.Target)
                return Rejected("monitor_ownership_conflict");
            if(request.Type=="monitor.session.end")return ReleaseSession(owner);
            if(request.Type!="monitor.session.mode"||owner.Recover)return Rejected("monitor_busy");
            VirtualMonitorOptions.Normalize("manual",request.Width,request.Height);
            var result=SessionControl.SetSessionDisplay(old.Target,request.Width,request.Height);
            var actual=ReadSession();
            var output=Sole(actual);
            if(result.Error==null&&actual.Error==null&&output?.Target==old.Target&&output.Valid&&
                output.Width==request.Width&&output.Height==request.Height)return actual;
            if(actual.Error==null&&output?.Target==old.Target&&output.Valid&&
                (output.Width!=old.Width||output.Height!=old.Height)){
                var restored=SessionControl.SetSessionDisplay(old.Target,old.Width,old.Height);
                if(restored.Error!=null)return Rejected("monitor_restore_pending");
            }
            return Rejected(result.Error??actual.Error??"monitor_mode_unconfirmed");
        }

        internal async Task<VirtualMonitorState> ExecuteSessionAsync(SessionDisplay owner,RemoteRequest request,CancellationToken cancel)
        {
            using var combined=CancellationTokenSource.CreateLinkedTokenSource(cancel,stop.Token);
            await gate.WaitAsync(combined.Token).ConfigureAwait(false);
            try{
                combined.Token.ThrowIfCancellationRequested();
                if(!(service is IHostSessionDisplayServices))return Rejected("unsupported");
                // 一旦进入同步驱动调用，完整执行回读和失败回收。取消只阻止排队中的工作。
                return await Task.Run(()=>ApplySession(owner,request)).ConfigureAwait(false);
            }
            catch(ArgumentException){return Rejected("invalid_monitor_size");}
            catch(Exception ex)when(!(ex is OperationCanceledException)){return Rejected("monitor_operation_failed");}
            finally{gate.Release();}
        }

        private void RestoreTemporary(SessionDisplay owner)
        {
            if(temporary!=owner)return;
            owner.Recover=true;
            try{
                if(ReleaseSession(owner).Error!=null)System.Diagnostics.Trace.TraceWarning("临时显示器恢复尚未确认");
            }catch(Exception){System.Diagnostics.Trace.TraceWarning("临时显示器状态未知，保留原拓扑");}
        }

        internal async Task ReleaseSessionAsync(SessionDisplay owner)
        {
            if(!owner.Active)return;
            await gate.WaitAsync().ConfigureAwait(false);
            try{await Task.Run(()=>RestoreTemporary(owner)).ConfigureAwait(false);}
            finally{gate.Release();}
        }
    }

#if !VD_SERVER
    public sealed partial class RemoteGamepadPlugin
    {
        private async Task<RemoteReply> SessionMonitorAsync(SessionDisplay? owner,RemoteRequest request,bool mediaBusy,
            AssistedPeer participant,CancellationToken cancel)
        {
            RemoteReply Error(string reason)=>new RemoteReply{Type="operation.error",Id=request.Id,Error=reason};
            var controller=monitors;
            if(owner==null||controller==null)return Error("access_denied");
            if(request.Type!="monitor.session.status"&&mediaBusy)return Error("media_busy");
            if(request.Type!="monitor.session.status"&&request.Type!="monitor.session.end"&&assistance.OtherController(participant))
                return Error("monitor_busy");
            var state=await controller.ExecuteSessionAsync(owner,request,cancel).ConfigureAwait(false);
            if(state.Error!=null){
                string reason=state.Error;
                return Error(reason.Length<=56&&reason.All(c=>c>='a'&&c<='z'||c=='_')?reason:"monitor_operation_failed");
            }
            return new RemoteReply{Type="monitor.session.current",Id=request.Id,Data=Json(state),
                DisplayTarget=owner.Target,DisplayBusy=controller.Occupied&&!owner.Active};
        }
    }
#endif
}
