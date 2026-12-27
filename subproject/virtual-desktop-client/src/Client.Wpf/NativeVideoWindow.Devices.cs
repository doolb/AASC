using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private DeviceList? deviceList;
    private TextBlock libraryStatus=>DeviceListStatus;
    private readonly TextBox savedName=new(){MaxLength=64};
    private readonly CheckBox partner=new(){Content="标为伙伴（仅本机备注）"};
    private readonly Button cancelConnect=new(){Content="取消连接",Visibility=Visibility.Collapsed};
    private Action? renderDevices;
    private bool disconnecting;

    // 两种目录共用标题、状态、地址及操作行。按钮直接绑定当前记录，不依赖行号。
    private Border DirectoryCard(string name,string endpoint,string state,bool ready,string details,
        Button primary,Button? secondary,Button remove,Button? favorite=null,Button? desktop=null)
    {
        StackPanel body=new();
        Border card=new(){Style=(Style)FindResource("PageCard"),Child=body};
        DockPanel heading=new();
        TextBlock stateLabel=new(){Text=state,FontSize=12,VerticalAlignment=VerticalAlignment.Center};
        stateLabel.SetResourceReference(TextBlock.ForegroundProperty,"Color66758C");
        Border tag=new(){Child=stateLabel,CornerRadius=new CornerRadius(12),Padding=new Thickness(9,4,9,4),Margin=new Thickness(8,0,0,0),VerticalAlignment=VerticalAlignment.Top};
        tag.SetResourceReference(Border.BackgroundProperty,ready?"ColorE8F2FF":"ColorF0F4F7");
        DockPanel.SetDock(tag,Dock.Right);
        heading.Children.Add(tag);
        heading.Children.Add(new TextBlock{Text=name,FontSize=18,FontWeight=FontWeights.SemiBold});
        body.Children.Add(heading);
        TextBlock summary=new(){Text=endpoint,Margin=new Thickness(0,6,0,8)};
        summary.SetResourceReference(TextBlock.ForegroundProperty,"Color66758C");
        body.Children.Add(summary);
        WrapPanel actions=new(){Margin=new Thickness(-4,0,0,0)};
        primary.Style=(Style)FindResource("Primary");
        actions.Children.Add(primary);
        if(desktop!=null)actions.Children.Add(desktop);
        if(secondary!=null)actions.Children.Add(secondary);
        StackPanel more=new(){Visibility=Visibility.Collapsed,Margin=new Thickness(0,8,0,0)};
        Button toggle=new(){Content="更多"};
        toggle.Click+=(_,_)=>{
            bool open=more.Visibility!=Visibility.Visible;
            more.Visibility=open?Visibility.Visible:Visibility.Collapsed;
            toggle.Content=open?"收起":"更多";
        };
        actions.Children.Add(toggle);
        body.Children.Add(actions);
        more.Children.Add(new TextBlock{Text=details,FontSize=13,Margin=new Thickness(0,0,0,6)});
        WrapPanel secondaryActions=new(){Margin=new Thickness(-4,0,0,0)};
        if(favorite!=null)secondaryActions.Children.Add(favorite);
        secondaryActions.Children.Add(remove);
        more.Children.Add(secondaryActions);
        body.Children.Add(more);
        return card;
    }

    private void InitializeDeviceList()
    {
        if(probeReport!=null)return;
        var list=deviceList=new DeviceList(Path.Combine(Path.GetDirectoryName(preferences)!,"devices.json"));
        try{list.Load();}catch(Exception){libraryStatus.Text="本机设备库读取失败，原文件已保留，仍可手工连接。";}
        StackPanel form=(StackPanel)ConnectButton.Parent;
        StackPanel body=new();
        Expander section=new(){Header="保存为设备或伙伴",Content=body,Margin=new Thickness(0,16,0,0)};
        int index=form.Children.IndexOf(ConnectButton);
        form.Children.Insert(index+1,cancelConnect);
        form.Children.Insert(index+2,section);
        cancelConnect.Click+=async(_,_)=>{cancelConnect.IsEnabled=false;await DisconnectAsync("已取消连接，可重新填写凭证再试");};
        Closed+=(_,_)=>list.Dispose();
        body.Children.Add(new TextBlock{Text="设备名称",Margin=new Thickness(0,6,0,0)});
        body.Children.Add(savedName);
        body.Children.Add(partner);
        Button save=new(){Content="保存当前地址或更新名称"};
        body.Children.Add(save);
        void Guard(Action run)
        {
            try{run();}catch(Exception error){libraryStatus.Text=error is ArgumentException or InvalidOperationException?error.Message:"无法保存设备库，请检查本机文件和权限";}
        }
        void Busy()
        {
            if(connecting||session!=null||disconnecting)throw new InvalidOperationException("请先断开当前连接");
        }
        Button ActionButton(string label,Action action)
        {
            Button button=new(){Content=label};
            button.Click+=(_,_)=>Guard(action);
            return button;
        }
        void Render()
        {
            DeviceCards.Children.Clear();
            SavedDevice[] visible=list.List(DeviceSearch.Text,FavoritesOnly.IsChecked==true).ToArray();
            DeviceCount.Text=$"我的设备 · {visible.Length}";
            foreach(SavedDevice device in visible)
            {
                DeviceState state=list.State(device);
                Button select=ActionButton(state==DeviceState.Connected?"进入工作台":"选择",()=>{
                    if(list.Active==device.Id){ShowWorkspace();return;}
                    Busy();ClearTarget();Address.Text=device.Address;Port.Text=device.Port.ToString();Mac.Text=device.Mac;
                    savedName.Text=device.Name;partner.IsChecked=device.Partner;ConnectionMode.SelectedIndex=0;
                    libraryStatus.Text="已选择 "+device.Endpoint+"，请核实目标并输入凭证";
                    Token.Focus();Token.BringIntoView();
                });
                Button favorite=ActionButton(device.Favorite?"取消收藏":"收藏",()=>{list.Commit(list.Book.ToggleFavorite(device.Id));Render();});
                Button refresh=ActionButton("刷新",()=>_=Refresh(device));
                Button remove=ActionButton("移除",()=>{
                    if(connecting||disconnecting||list.Active==device.Id)throw new InvalidOperationException("请先断开当前设备");
                    if(MessageBox.Show(this,"移除本机记录「"+device.Name+" · "+device.Endpoint+"」？宿主授权保持不变。","确认移除",MessageBoxButton.YesNo)!=MessageBoxResult.Yes)return;
                    list.Commit(list.Book.Delete(device.Id));
                    if(Address.Text.Trim()==device.Address&&Port.Text==device.Port.ToString()){ClearTarget();Mac.Clear();}
                    Render();libraryStatus.Text="本机记录已移除";
                });
                DeviceCards.Children.Add(DirectoryCard((device.Favorite?"★ ":"")+device.Name,device.Endpoint+(device.Partner?" · 伙伴":""),
                    DeviceList.Labels[(int)state],state is DeviceState.Connected or DeviceState.Reachable,
                    device.Details[device.Description.Length..].Trim(),select,refresh,remove,favorite));
            }
            if(visible.Length==0)DeviceCards.Children.Add(new TextBlock{
                Text=list.Book.Items.Length==0?"还没有设备，可手动连接或保存地址。":"没有匹配项，请调整关键词或收藏筛选。",
                Margin=new Thickness(8,4,8,20)});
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
        renderDevices=Render;DeviceSearch.TextChanged+=(_,_)=>Render();FavoritesOnly.Click+=(_,_)=>Render();Render();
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
