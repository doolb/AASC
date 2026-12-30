using Android.App;
using Android.Content;
using Android.Views;
using Android.Widget;
using System.Net;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private bool checkingLocal;
    private DeviceRow? pendingVideo;
    private RelayDevice? pendingPublicVideo;
    private string? pendingVideoScope;

    private void StopLocalCheck()
    {
        if(!checkingLocal)return;
        deviceList?.StopCheck();
        cancelLocalCheck.Visibility=ViewStates.Gone;
        deviceStatus.Text="已取消本地检查";
    }

    private void RememberPublicHint(string scope,string id,LocalEndpoint? hint)
    {
        if(hint==null||scope!=linkScope||!relayHosts.Any(h=>h.Id==id))return;
        try
        {
            if(GetRelayStore().LoadProfile() is not {} profile || DeviceLinks.Scope(profile)!=scope ||
                deviceLinks?.Suggest(scope,id,hint)!=true)return;
            deviceStatus.Text="收到本地地址，可在电脑的「更多」中确认";
            RenderPublicHosts();
        }
        catch(Exception){deviceStatus.Text="暂时无法保存本地地址提示";}
    }

    private void ForgetPublicLink(string? id)
    {
        if(linkScope==null||deviceLinks==null)return;
        try
        {
            if(id==null)deviceLinks.ForgetScope(linkScope);
            else deviceLinks.Unlink(linkScope,id);
        }
        catch(Exception){deviceStatus.Text="本地关联未能清理，请检查本机存储";}
    }

    // 只接受本次子 Activity 返回的结果。外部 Intent、账号变化、用户结束或媒体错误均不得触发回退。
    private void HandleVideoResult(Result result,Intent? data)
    {
        var local=pendingVideo;
        var remote=pendingPublicVideo;
        string? scope=pendingVideoScope;
        pendingVideo=null;pendingPublicVideo=null;pendingVideoScope=null;
        if(result!=Result.Ok||data==null||IsFinishing||IsDestroyed)return;
        status.Text=data.GetStringExtra("videoNotice")??"视频已断开";
        try
        {
            if(local?.Local is {} target && data.GetStringExtra("localConnected")==target.Id && deviceList!=null)
            {
                deviceList.Commit(deviceList.Book.Store(target,true));
                deviceLinks?.Remember(deviceList.Book,target,true);
                renderDevices?.Invoke();
            }
            if(scope==null||linkScope!=scope)return;
            if(remote!=null && data.GetStringExtra("hintHost")==remote.Id)
            {
                RememberPublicHint(scope,remote.Id,LocalEndpoint.Parse(data.GetStringExtra("lanAddress"),data.GetIntExtra("lanPort",0)));
            }
            if(local?.PublicReady==true && data.GetBooleanExtra("discoveryUnavailable",false) &&
                pages.Current==ClientPage.Devices && session==null && !connecting && !disconnecting)
            {
                deviceStatus.Text="本地原协议无响应，正在尝试公网";
                PublicAction(local.Host!,ConnectPublicHost);
            }
        }
        catch(Exception){deviceStatus.Text="未能更新本地设备，请刷新后重试";}
    }

    private void StartManualOffice()
    {
        try
        {
            if(!int.TryParse(port.Text,out int value))throw new ArgumentException("请填写插件端口");
            var target=new SavedDevice(address.Text??"",value,savedName.Text??"",mac.Text??"",partner.Checked).Validated();
            _=StartDeviceAsync(new(null,target,null,false,DeviceState.Unknown),true,null);
        }
        catch(ArgumentException error){status.Text=error.Message;}
    }

    private void StartPublicDevice(DeviceRow row,bool office,Button? button)
    {
        if(row.Host==null||!row.PublicReady)return;
        if(office&&button!=null)PublicAction(row.Host,(profile,host)=>ConnectPublicOffice(profile,host,button));
        else PublicAction(row.Host,ConnectPublicHost);
    }

    private async Task StartDeviceAsync(DeviceRow row,bool office,Button? button)
    {
        if(deviceList==null||checkingLocal||openingVideo||connecting||disconnecting||session!=null)
        {
            deviceStatus.Text="请先断开当前连接";
            return;
        }
        try
        {
            DeviceRoute route;
            try
            {
                checkingLocal=true;
                if(row.Local!=null && row.PublicReady && (office||!row.Direct))
                {
                    cancelLocalCheck.Visibility=ViewStates.Visible;
                    deviceStatus.Text="正在检查本地插件 "+row.Local.Endpoint;
                }
                route=await row.RouteAsync(deviceList,office);
            }
            finally{checkingLocal=false;cancelLocalCheck.Visibility=ViewStates.Gone;}
            if(IsDestroyed||IsFinishing||!foreground||pages.Current!=ClientPage.Devices||route==DeviceRoute.Stopped)return;
            if(route==DeviceRoute.Public)
            {
                if(row.Local!=null)deviceStatus.Text="本地插件不可达，正在尝试公网";
                StartPublicDevice(row,office,button);
                return;
            }
            var target=row.Local!;
            bool original=route==DeviceRoute.Original;
            bool same=address.Text?.Trim()==target.Address&&int.TryParse(port.Text,out int n)&&target.Port==n;
            string credential=same?(original?account.Text?.Trim():token.Text)??"":"";
            // 本机原协议和同一目标的辅助插件可使用同一 Streamer 账号。反方向不能把令牌落盘成账号。
            if(!original&&same&&credential.Length==0)credential=account.Text?.Trim()??"";
            if(credential.Length==0&&(original||!IPAddress.IsLoopback(IPAddress.Parse(target.Address))))
            {
                using var prompt=new AlertDialog.Builder(this);
                prompt.SetTitle(original?"本地原协议":office?"本地办公":"本地插件");
                LinearLayout form=ui.Column();
                form.SetPadding(ui.Dp(22),ui.Dp(8),ui.Dp(22),0);
                form.AddView(ui.Text(row.Title+" · "+target.Endpoint,14));
                var entry=ui.Field(form,original?"Streamer 账号":"插件令牌或宿主允许的账号（本次使用）",secret:!original);
                entry.SaveEnabled=false;
                prompt.SetView(form);
                prompt.SetNegativeButton("取消",(_,_)=>entry.Text="");
                if(row.PublicReady)prompt.SetNeutralButton("仅本次走公网",(_,_)=>{entry.Text="";StartPublicDevice(row,office,button);});
                prompt.SetPositiveButton("本地连接",(_,_)=>{
                    string value=entry.Text??"";entry.Text="";
                    if(value.Length==0){deviceStatus.Text="请填写当前设备的本地连接凭据";return;}
                    _=StartLocalAsync(row,route,value);
                });
                prompt.Show();
                return;
            }
            await StartLocalAsync(row,route,credential);
        }
        catch(Exception error){if(!IsDestroyed)deviceStatus.Text="连接未启动，"+error.GetBaseException().Message;}
    }

    private async Task StartLocalAsync(DeviceRow row,DeviceRoute route,string credential)
    {
        if(!foreground||IsDestroyed||IsFinishing||pages.Current!=ClientPage.Devices||session!=null||connecting||disconnecting||openingVideo)return;
        var local=row.Local!;
        // Android 即使对 EditText 重复赋相同值也会回调 Changed，同端点不要清掉已验证的原协议账号。
        if(address.Text?.Trim()!=local.Address||!int.TryParse(port.Text,out int number)||number!=local.Port)
        {
            address.Text=local.Address;port.Text=local.Port.ToString();
        }
        savedName.Text=local.Name;partner.Checked=local.Partner;mac.Text=local.Mac;
        if(route==DeviceRoute.Original)
        {
            account.Text=credential;token.Text="";
            deviceStatus.Text="本地原协议 · "+local.Address;
            await OpenVideoAsync(false,row);
            return;
        }
        bool office=route==DeviceRoute.Office;
        deviceStatus.Text=(office?"本地办公":"本地插件")+" · "+local.Endpoint;
        await ConnectSessionAsync(local.Address,local.Port,credential,null,localOffice:office,fromCard:true);
    }
}
