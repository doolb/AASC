using System;
using System.Diagnostics;
using System.Threading;

namespace Aasc.Streamer.Plugin.Host
{
    // 正式宿主只接入当前交互会话。隔离自测通过这个边界接收帧，不调用 Windows 输入接口。
    internal interface ITabletOutput
    {
        bool Available { get; }
        void Send(int[] before,int[] after,bool cancel);
    }

    // 旧插件与独立桌面共用线缆格式和触点编号限制，两边都要先校验整帧再接触设备。
    internal static class TabletContacts
    {
        internal static void Validate(int[] values)
        {
            if(values==null||values.Length>30||values.Length%3!=0)throw new ArgumentException("invalid_contacts");
            int mask=0;
            for(int i=0;i<values.Length;i+=3){
                int id=values[i];
                if(id<1||id>10||(mask&(1<<id))!=0||(uint)values[i+1]>65535||(uint)values[i+2]>65535)
                    throw new ArgumentException("invalid_contacts");
                mask|=1<<id;
            }
        }
    }

#if !VD_SERVER
    public sealed partial class HostMediaHub
    {
        private readonly ITabletOutput? tablet;
        private readonly Stopwatch touchAge=new Stopwatch();
        private int[] contacts=Array.Empty<int>();
        private Timer? touchTimer;
        private object? touchEpoch;
        private bool touchOwnsLease;

        internal HostMediaHub(IHostMediaBackend backend,HostConfig config,ITabletOutput output)
            :this(backend,config,null,null){tablet=output;}

        internal bool TabletAvailable
        {
            get
            {
                try{
                    if(tablet==null||disposed)return false;
                    var state=backend.GetCapabilities();
                    return state.Input&&state.UnavailableReason!="native_session_active"&&tablet.Available;
                }catch(Exception){return false;}
            }
        }

        internal void Touch(HostMediaSession session,string phase,int[] values)
        {
            lock(inputGate){
                session.CheckOpen();
                if(inputOwner!=null&&inputOwner!=session)throw new InvalidOperationException("input_busy");
                try{
                    TabletContacts.Validate(values);
                    bool idle=contacts.Length==0;
                    if(phase=="cancel"&&values.Length==0){CancelTouches();return;}
                    bool allowed=phase switch{
                        "start"=>idle&&values.Length>0,
                        "frame"=>!idle&&values.Length>0,
                        "end"=>!idle&&values.Length==0,
                        _=>false
                    };
                    if(!allowed)throw new ArgumentException("invalid_touch_phase");
                    if(!idle&&touchAge.ElapsedMilliseconds>=1500)throw new InvalidOperationException("touch_expired");
                    if(!TabletAvailable)throw new InvalidOperationException("touch_unavailable");
                    int[] next=(int[])values.Clone();
                    tablet!.Send(contacts,next,false);
                    if(idle)touchOwnsLease=inputOwner==null;
                    inputOwner=session;
                    contacts=next;
                    if(next.Length==0){StopTouchTimer();return;}
                    touchAge.Restart();
                    touchTimer??=new Timer(RepeatTouches,touchEpoch=new object(),100,100);
                }catch{
                    CancelTouches();
                    throw;
                }
            }
        }

        // Windows 对静止长按也需要更新帧。只在当前手势存活且客户端仍在发心跳时重复。
        private void RepeatTouches(object? state)
        {
            lock(inputGate){
                if(contacts.Length==0||!ReferenceEquals(state,touchEpoch))return;
                try{
                    inputOwner!.CheckOpen();
                    if(touchAge.ElapsedMilliseconds>=1500||!TabletAvailable){CancelTouches();return;}
                    tablet!.Send(contacts,contacts,false);
                }catch(Exception){CancelTouches();}
            }
        }
        private void StopTouchTimer()
        {
            touchTimer?.Dispose();touchTimer=null;touchEpoch=null;touchAge.Reset();
            if(touchOwnsLease)inputOwner=null;
            touchOwnsLease=false;
        }
        private void CancelTouches()
        {
            StopTouchTimer();
            var previous=contacts;contacts=Array.Empty<int>();
            if(previous.Length==0)return;
            try{tablet?.Send(previous,contacts,true);}
            catch(Exception){ /* 桌面已切换时不能再向新桌面投递旧坐标，仍须清除本地占用。 */ }
        }
        private void DropOwner()
        {
            CancelPenInternal();
            CancelTouches();
            try{backend.ReleaseInput();}finally{inputOwner=null;}
        }
    }
#endif
}
