using Android.App;
using Android.Content;
using Android.Net;
using Android.Views;
using Android.Widget;
using Handler=Android.OS.Handler;
using Looper=Android.OS.Looper;

namespace VirtualDesktopClient.Android;

// 默认网络可能和某条局域网会话的路径不同。只提示系统给出的计量属性，不猜测运营商、资费或实际路由。
internal sealed class MeteredNetworkNotice
{
    private readonly TextView notice;
    private readonly ConnectivityManager? manager;
    private Watch? current;
    private Handler? handler;

    internal MeteredNetworkNotice(Activity owner,NativeUi ui,LinearLayout root)
    {
        notice=ui.Text("默认网络按流量计费，视频可能消耗较多流量。可降低画质。",12,"#8A4A0C");
        notice.SetPadding(ui.Dp(14),ui.Dp(4),ui.Dp(14),ui.Dp(4));
        notice.Visibility=ViewStates.Gone;
        root.AddView(notice);
        manager=owner.GetSystemService(Context.ConnectivityService) as ConnectivityManager;
    }
    private void Show(bool metered)=>notice.Visibility=metered?ViewStates.Visible:ViewStates.Gone;

    internal void Start()
    {
        if(manager==null||current!=null)return;
        try{
            // 与窗口生命周期串行处理，无需跨线程查询系统服务，回调内也不做同步网络查询。
            current=new Watch(this);
            handler=new Handler(Looper.MainLooper!);
            manager.RegisterDefaultNetworkCallback(current,handler);
        }catch(Exception){Stop();}
    }
    internal void Stop()
    {
        var watch=current;
        current=null;
        Show(false);
        try{if(watch!=null)manager?.UnregisterNetworkCallback(watch);}
        catch(Exception){/* 系统可能已经注销，旧回调也会被身份检查挡住。 */}
        finally{handler?.Dispose();handler=null;}
    }

#if VD_TEST_PROFILE
    // 同一个 UI 事件内只替换本窗口的监听引用，验证通过后恢复真实监听和原可见性。
    internal bool Probe()
    {
        var saved=current;var original=notice.Visibility;
        if(saved==null)return false;
        try{
            using var sample=new Watch(this);
            current=sample;sample.Available(1);sample.Capabilities(1,false,false);
            if(notice.Visibility!=ViewStates.Visible)return false;
            sample.Available(2);sample.Capabilities(1,false,false);
            if(notice.Visibility!=ViewStates.Gone)return false;
            sample.Capabilities(2,false,true);
            if(notice.Visibility!=ViewStates.Gone)return false;
            sample.Capabilities(2,false,false);sample.Lost(1);
            if(notice.Visibility!=ViewStates.Visible)return false;
            sample.Capabilities(2,true,false);
            if(notice.Visibility!=ViewStates.Gone)return false;
            sample.Capabilities(2,false,false);sample.Lost(2);
            current=saved;sample.Available(3);sample.Capabilities(3,false,false);
            return notice.Visibility==ViewStates.Gone;
        }finally{current=saved;notice.Visibility=original;}
    }
#endif

    private sealed class Watch(MeteredNetworkNotice owner):ConnectivityManager.NetworkCallback
    {
        private long? active;
        public override void OnAvailable(Network network)=>Available(network.NetworkHandle);
        public override void OnCapabilitiesChanged(Network network,NetworkCapabilities caps)=>
            Capabilities(network.NetworkHandle,caps.HasCapability(NetCapability.NotMetered),
                OperatingSystem.IsAndroidVersionAtLeast(30)&&caps.HasCapability(NetCapability.TemporarilyNotMetered));
        public override void OnLost(Network network)=>Lost(network.NetworkHandle);
        internal void Available(long network)
        {
            if(owner.current!=this)return;
            active=network;owner.Show(false);
        }
        internal void Capabilities(long network,bool free,bool temporary)
        {
            if(owner.current==this&&active==network)owner.Show(!free&&!temporary);
        }
        internal void Lost(long network)
        {
            if(owner.current!=this||active!=network)return;
            active=null;owner.Show(false);
        }
    }
}
