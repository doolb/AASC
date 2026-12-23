using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private DeviceList? deviceList;
    private readonly TextBlock libraryStatus=new(){TextWrapping=TextWrapping.Wrap};
    private readonly TextBox savedName=new(){MaxLength=64};
    private readonly CheckBox partner=new(){Content="标为伙伴（仅本机备注）"};
    private readonly Button cancelConnect=new(){Content="取消连接",Visibility=Visibility.Collapsed};
    private Action? renderDevices;
    private bool disconnecting;

    private void InitializeDeviceList()
    {
        if(probeReport!=null)return;
        var list=deviceList=new DeviceList(Path.Combine(Path.GetDirectoryName(preferences)!,"devices.json"));
        try{list.Load();}catch(Exception){libraryStatus.Text="本机设备库读取失败，原文件已保留，仍可手工连接。";}
        var form=(StackPanel)ConnectButton.Parent;
        var body=new StackPanel();
        var section=new Expander{Header="已保存的设备与伙伴",Content=body,Margin=new Thickness(0,8,0,12),IsExpanded=list.Book.Items.Length!=0};
        form.Children.Insert(1,section);
        form.Children.Insert(form.Children.IndexOf(ConnectButton)+1,cancelConnect);
        cancelConnect.Click+=async(_,_)=>{cancelConnect.IsEnabled=false;await DisconnectAsync("已取消连接，可重新填写凭证再试");};
        Closed+=(_,_)=>list.Dispose();
        body.Children.Add(new TextBlock{Text="设备名称",Margin=new Thickness(0,6,0,0)});
        body.Children.Add(savedName);body.Children.Add(partner);
        var save=new Button{Content="保存当前地址或更新名称"};body.Children.Add(save);
        body.Children.Add(new TextBlock{Text="按名称或地址查找"});
        var search=new TextBox{MaxLength=64};body.Children.Add(search);
        var onlyFavorite=new CheckBox{Content="仅看收藏"};body.Children.Add(onlyFavorite);
        body.Children.Add(libraryStatus);
        var cards=new StackPanel();body.Children.Add(cards);
        body.Children.Add(new TextBlock{Text="仅保存本机信息。刷新只检查插件可达性，授权由宿主管理。请在 Windows 宿主启用 RemoteGamepad，使用已授权令牌登录。macOS 宿主及厂商账号登录暂未接入。",TextWrapping=TextWrapping.Wrap});
        void Guard(Action run)
        {
            try{run();}catch(Exception error){libraryStatus.Text=error is ArgumentException or InvalidOperationException?error.Message:"无法保存设备库，请检查本机文件和权限";}
        }
        void Busy()
        {
            if(connecting||session!=null||disconnecting)throw new InvalidOperationException("请先断开当前连接");
        }
        void ButtonFor(WrapPanel row,string title,Action action)
        {
            var button=new Button{Content=title,Padding=new Thickness(6),MinHeight=34,Margin=new Thickness(1)};
            button.Click+=(_,_)=>Guard(action);row.Children.Add(button);
        }
        void Render()
        {
            cards.Children.Clear();
            DeviceState? previous=null;
            foreach(var device in list.List(search.Text,onlyFavorite.IsChecked==true)){
                var state=list.State(device);
                if(state!=previous)cards.Children.Add(new TextBlock{Text=DeviceList.Labels[(int)state],FontWeight=FontWeights.SemiBold,Margin=new Thickness(0,10,0,2)});
                previous=state;
                cards.Children.Add(new TextBlock{Text=device.Details,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,6,0,4)});
                var actions=new WrapPanel();cards.Children.Add(actions);
                ButtonFor(actions,state==DeviceState.Connected?"进入工作台":"选择",()=>{
                    if(list.Active==device.Id){ShowWorkspace();return;}
                    Busy();ClearTarget();Address.Text=device.Address;Port.Text=device.Port.ToString();Mac.Text=device.Mac;
                    savedName.Text=device.Name;partner.IsChecked=device.Partner;ConnectionMode.SelectedIndex=0;
                    libraryStatus.Text="已选择 "+device.Endpoint+"，请核实目标并输入凭证";Token.Focus();
                });
                ButtonFor(actions,device.Favorite?"取消收藏":"收藏",()=>{list.Commit(list.Book.ToggleFavorite(device.Id));Render();});
                ButtonFor(actions,"刷新",()=>_=Refresh(device));
                ButtonFor(actions,"移除",()=>{
                    if(connecting||disconnecting||list.Active==device.Id)throw new InvalidOperationException("请先断开当前设备");
                    if(MessageBox.Show(this,"移除本机记录「"+device.Name+"」？宿主授权保持不变。","确认移除",MessageBoxButton.YesNo)!=MessageBoxResult.Yes)return;
                    list.Commit(list.Book.Delete(device.Id));
                    if(Address.Text.Trim()==device.Address&&Port.Text==device.Port.ToString()){ClearTarget();Mac.Clear();}
                    Render();libraryStatus.Text="本机记录已移除";
                });
            }
            if(cards.Children.Count==0)cards.Children.Add(new TextBlock{Text="没有匹配的设备",Margin=new Thickness(0,8,0,8)});
        }
        async Task Refresh(SavedDevice device)
        {
            try{
                libraryStatus.Text="正在检查 "+device.Endpoint;
                if(!await list.CheckAsync(device)||closed)return;
                Render();libraryStatus.Text=device.Name+" · "+DeviceList.Labels[(int)list.State(device)];
            }catch(Exception){libraryStatus.Text="状态刷新失败，请确认目标和网络";}
        }
        save.Click+=(_,_)=>Guard(()=>{
            if(!int.TryParse(Port.Text,out int port))throw new ArgumentException("请填写插件端口");
            var current=new SavedDevice(Address.Text,port,savedName.Text,Mac.Text,partner.IsChecked==true);
            list.Commit(list.Book.Store(current));Render();libraryStatus.Text="已保存，不含账号和令牌";
        });
        renderDevices=Render;search.TextChanged+=(_,_)=>Render();onlyFavorite.Click+=(_,_)=>Render();Render();
        // 编辑地址后不能沿用前一台设备的令牌和唤醒地址。
        void Changed(){if(!connecting&&session==null){ClearTarget();Mac.Clear();}}
        Address.TextChanged+=(_,_)=>Changed();Port.TextChanged+=(_,_)=>Changed();
    }
    private void ClearTarget()
    {
        Token.Clear();credential="";Account.Clear();TunnelPfxPassword.Clear();SnapshotImage.Source=null;
        savedName.Clear();partner.IsChecked=false;
    }
    private void RememberTarget(string host,int port)
    {
        if(deviceList==null||automatic||IsReverseRelayMode)return;
        try{deviceList.Connected(new SavedDevice(host,port,savedName.Text,Mac.Text,partner.IsChecked==true));renderDevices?.Invoke();}
        catch(Exception){libraryStatus.Text="已连接，本机设备记录未能保存";}
    }
}
