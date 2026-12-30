using System.Net;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private bool checkingLocal, localOfficeActive;
    private (string Scope,string Id)? sessionPublicTarget;

    private void RememberPublicHint(JsonElement hello)
    {
        if(sessionPublicTarget is not {} target || target.Scope!=linkScope ||
            LocalEndpoint.Hint(hello) is not {} hint)return;
        try
        {
            if(GetPublicRelayStore().LoadProfile() is not {} profile || DeviceLinks.Scope(profile)!=target.Scope ||
                !publicHosts.Any(h=>h.Id==target.Id) || deviceLinks?.Suggest(target.Scope,target.Id,hint)!=true)return;
            libraryStatus.Text="收到本地地址，可在电脑的「更多」中确认";
            RenderPublicHosts();
        }
        catch(Exception){libraryStatus.Text="已连接，暂时无法记录本地地址提示";}
    }

    private void ForgetPublicLink(string? id)
    {
        if(linkScope==null||deviceLinks==null)return;
        try
        {
            if(id==null)deviceLinks.ForgetScope(linkScope);
            else deviceLinks.Unlink(linkScope,id);
        }
        catch(Exception){libraryStatus.Text="本地关联记录未能清理，请检查存储权限";}
    }

    private bool SameTarget(SavedDevice device) => Address.Text.Trim()==device.Address &&
        int.TryParse(Port.Text,out int port) && port==device.Port;

    private void FillLocalTarget(SavedDevice device,bool direct)
    {
        // 先清空再换端点。同一 IP 不同端口也不能沿用上一台电脑的账号、令牌和 MAC。
        if(!SameTarget(device))
        {
            ClearTarget();
            Address.Text=device.Address;
            Port.Text=device.Port.ToString();
        }
        Mac.Text=device.Mac;
        savedName.Text=device.Name;
        partner.IsChecked=device.Partner;
        ConnectionMode.SelectedIndex=direct?1:0;
    }

    private void StopLocalCheck()
    {
        if(!checkingLocal)return;
        deviceList?.StopCheck();
        CancelLocalCheck.Visibility=Visibility.Collapsed;
        libraryStatus.Text="已取消本地检查";
    }
    private void CancelLocalClick(object sender,RoutedEventArgs e)=>StopLocalCheck();

    private async void LocalOfficeClick(object sender,RoutedEventArgs e)
    {
        if(!int.TryParse(Port.Text,out int port)){Status.Text="请填写有效插件端口";return;}
        try
        {
            var target=new SavedDevice(Address.Text,port,savedName.Text,Mac.Text,partner.IsChecked==true).Validated();
            await StartDeviceAsync(new(null,target,null,IsDirectMode,DeviceState.Unknown),true);
        }
        catch(ArgumentException ex){Status.Text=ex.Message;}
    }

    private async Task StartDeviceAsync(DeviceRow row,bool office)
    {
        if(deviceList==null||checkingLocal||connecting||disconnecting||session!=null)return;
        try
        {
            if(row.Local==null){await ConnectPublicAsync(office,row.Host);return;}
            var local=row.Local;
            DeviceRoute route;
            try
            {
                checkingLocal=true;
                if(row.PublicReady&&(office||!row.Direct))
                {
                    CancelLocalCheck.Visibility=Visibility.Visible;
                    libraryStatus.Text="正在检查本地插件 "+local.Endpoint;
                }
                route=await row.RouteAsync(deviceList,office);
            }
            finally{checkingLocal=false;CancelLocalCheck.Visibility=Visibility.Collapsed;}
            if(closing||closed||connecting||session!=null||pages.Current!=ClientPage.Devices||route==DeviceRoute.Stopped)return;
            if(route==DeviceRoute.Public)
            {
                libraryStatus.Text="本地插件不可达，正在尝试公网";
                await ConnectPublicAsync(office,row.Host);
                return;
            }
            bool original=route==DeviceRoute.Original;
            string supplied=SameTarget(local)?(original?Account.Text.Trim():Token.Password):"";
            // 原协议辅助插件本就使用同一目标的账号。绝不把插件令牌写回原协议账号框。
            if(!original&&supplied.Length==0&&SameTarget(local))supplied=Account.Text.Trim();
            if(supplied.Length==0&&(original||!IPAddress.IsLoopback(IPAddress.Parse(local.Address))))
            {
                var choice=RequestLocalCredential(row,route);
                if(choice.UsePublic){await ConnectPublicAsync(office,row.Host);return;}
                if(choice.Value==null)return;
                supplied=choice.Value;
            }
            FillLocalTarget(local,original);
            if(original)Account.Text=supplied;
            else Token.Password=supplied;
            libraryStatus.Text=(original?"本地原协议":office?"本地办公":"本地插件")+" · "+local.Endpoint;
            await ConnectAsync(card:row,localOffice:office);
        }
        catch(Exception ex){libraryStatus.Text="连接未启动，"+ex.GetBaseException().Message;}
    }

    // 首次用本地地址时显示实际端点。公网操作完全不使用此对话框中的凭据。
    private (string? Value,bool UsePublic) RequestLocalCredential(DeviceRow row,DeviceRoute route)
    {
        bool direct=route==DeviceRoute.Original;
        StackPanel body=new(){Margin=new Thickness(20)};
        Window prompt=new()
        {
            Owner=this,Title=direct?"原协议直连":route==DeviceRoute.Office?"本地办公":"本地插件",
            Content=body,SizeToContent=SizeToContent.Height,Width=460,ResizeMode=ResizeMode.NoResize,
            WindowStartupLocation=WindowStartupLocation.CenterOwner,ShowInTaskbar=false
        };
        body.Children.Add(new TextBlock{Text=row.Title,FontSize=18,FontWeight=FontWeights.SemiBold});
        body.Children.Add(new TextBlock{Text=row.Local!.Endpoint,Margin=new Thickness(0,4,0,14)});
        body.Children.Add(new TextBlock{Text=direct?"Streamer 账号":"插件令牌或宿主允许的账号（本次使用）"});
        TextBox account=new();
        PasswordBox token=new();
        Control entry=direct?account:token;
        entry.Margin=new Thickness(0,6,0,12);
        body.Children.Add(entry);
        WrapPanel buttons=new();
        Button confirm=new(){Content="本地连接",IsDefault=true,Style=(Style)FindResource("Primary")};
        string? result=null;
        bool remote=false;
        confirm.Click+=(_,_)=>{
            string value=direct?account.Text.Trim():token.Password;
            if(value.Length==0){entry.Focus();return;}
            result=value;
            prompt.DialogResult=true;
        };
        buttons.Children.Add(confirm);
        if(row.PublicReady)
        {
            Button fallback=new(){Content="仅本次走公网"};
            fallback.Click+=(_,_)=>{remote=true;prompt.DialogResult=true;};
            buttons.Children.Add(fallback);
        }
        buttons.Children.Add(new Button{Content="取消",IsCancel=true});
        body.Children.Add(buttons);
        prompt.Loaded+=(_,_)=>entry.Focus();
        prompt.ShowDialog();
        token.Clear();
        return(result,remote);
    }
}
