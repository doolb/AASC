using System.IO;
using System.Windows;
using System.Windows.Automation;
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
    private DeviceLinks? deviceLinks;
    private string? linkScope;
    private Action? renderDevices;
    private bool disconnecting;

    // 两种目录共用标题、状态、地址及操作行。按钮直接绑定当前记录，不依赖行号。
    private Border DirectoryCard(string name,string endpoint,string state,bool ready,string details,
        Button primary,Button? secondary,Button? office,StackPanel extra,Button? nativeMenu=null)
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
        heading.Children.Add(new TextBlock{Text=name,TextWrapping=TextWrapping.Wrap,FontSize=18,FontWeight=FontWeights.SemiBold});
        body.Children.Add(heading);
        TextBlock summary=new(){Text=endpoint,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,6,0,8)};
        summary.SetResourceReference(TextBlock.ForegroundProperty,"Color66758C");
        body.Children.Add(summary);
        WrapPanel actions=new(){Margin=new Thickness(-4,0,0,0)};
        primary.Style=(Style)FindResource("Primary");
        actions.Children.Add(primary);
        if(office!=null)actions.Children.Add(office);
        if(secondary!=null)actions.Children.Add(secondary);
        if(nativeMenu!=null)actions.Children.Add(nativeMenu);
        StackPanel more=new(){Visibility=Visibility.Collapsed,Margin=new Thickness(0,8,0,0)};
        Button toggle=new(){Content="更多"};
        toggle.Click+=(_,_)=>{
            bool open=more.Visibility!=Visibility.Visible;
            more.Visibility=open?Visibility.Visible:Visibility.Collapsed;
            toggle.Content=open?"收起":"更多";
        };
        actions.Children.Add(toggle);
        body.Children.Add(actions);
        more.Children.Add(new TextBlock{Text=details,TextWrapping=TextWrapping.Wrap,FontSize=13,Margin=new Thickness(0,0,0,6)});
        more.Children.Add(extra);
        body.Children.Add(more);
        return card;
    }

    private void InitializeDeviceList()
    {
        if(probeReport!=null)return;
        var list=deviceList=new DeviceList(Path.Combine(Path.GetDirectoryName(preferences)!,"devices.json"));
        try{list.Load();}catch(Exception){libraryStatus.Text="本机设备库读取失败，原文件已保留，仍可手工连接。";}
        var links=deviceLinks=new DeviceLinks(Path.Combine(Path.GetDirectoryName(preferences)!,"device-links.json"));
        try{links.Load();}catch(Exception){libraryStatus.Text="地址关联读取失败，已保护原文件，手动连接仍可用。";}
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
            if(connecting||session!=null||nativeSession!=null||disconnecting||checkingLocal)throw new InvalidOperationException("请先结束当前连接或检查");
        }

        void Render()
        {
            string? previous=selectedPublicId;
            DeviceRow[] rows=DeviceRow.Join(list,links,linkScope,publicHosts);
            DeviceRow[] visible=DeviceRow.Filter(rows,DeviceSearch.Text,FavoritesOnly.IsChecked==true,PublicReadyOnly.IsChecked==true);
            VirtualDesktopClient.Native.NativeProfile[] nativeAll=[];
            if(nativeProfiles!=null)
            {
                try{nativeAll=nativeProfiles.Load();}
                catch(Exception){nativeAll=[];}
            }
            string query=DeviceSearch.Text.Trim();
            bool favOnly=FavoritesOnly.IsChecked==true,readyOnly=PublicReadyOnly.IsChecked==true;
            var nativeVisible=readyOnly?[]:nativeAll.Where(p=>
                (!favOnly || p.Favorite) &&
                (query.Length==0 || p.Label.Contains(query,StringComparison.OrdinalIgnoreCase) ||
                 p.Host.Contains(query,StringComparison.OrdinalIgnoreCase) ||
                 p.Gateway.Contains(query,StringComparison.OrdinalIgnoreCase) ||
                 p.TargetName.Contains(query,StringComparison.OrdinalIgnoreCase) ||
                 p.ProtocolLabel.Contains(query,StringComparison.OrdinalIgnoreCase))).ToArray();
            int totalAll=rows.Length+nativeAll.Length,totalShown=visible.Length+nativeVisible.Length;
            DeviceCount.Text=totalAll==0?"我的设备":totalShown==totalAll?$"我的设备 · {totalAll}":$"我的设备 · {totalShown}/{totalAll}";
            PublicEmpty.Visibility=totalShown==0?Visibility.Visible:Visibility.Collapsed;
            PublicEmpty.Text=totalAll==0?"还没有设备。可手动连接或绑定公网账号。":"没有匹配项，请调整关键词或筛选条件。";
            PublicHostsList.Items.Clear();
            foreach(DeviceRow row in visible)
            {
                RelayDevice? host=row.Host;
                SavedDevice? local=row.Local;
                ListBoxItem item=new(){Tag=(object?)host??local};
                bool Current()=>!closed&&!closing&&PublicHostsList.Items.Contains(item);

                Button ActionButton(string label,string id,Action<Button> action,bool requirePublic=false)
                {
                    Button button=new(){Content=label};
                    if(id.Length!=0)AutomationProperties.SetAutomationId(button,id);
                    button.Click+=(_,_)=>Guard(()=>{
                        if(!Current())return;
                        if(requirePublic && !PublicActionAllowed(host))return;
                        PublicHostsList.SelectedItem=item;
                        action(button);
                    });
                    return button;
                }
                Button LocalAction(string label,Action action)=>ActionButton(label,"",_=>action());
                Button Connect(bool office)
                {
                    bool active=row.State==DeviceState.Connected;
                    string id=(host==null,office) switch
                    {
                        (true,true)=>"localOfficeHost",
                        (true,false)=>"localConnectHost",
                        (false,true)=>"publicOfficeHost",
                        _=>"publicConnectHost"
                    };
                    Button button=ActionButton(active?"进入工作台":office?"办公连接":"连接",id,source=>{
                        if(active){ShowWorkspace();return;}
                        Busy();
                        _ = StartDeviceAsync(row,office);
                    },local==null);
                    button.IsEnabled=local!=null || row.PublicReady;
                    return button;
                }
                Button primary=Connect(false);
                Button? office=(local!=null||row.PublicReady)&&row.State!=DeviceState.Connected?Connect(true):null;
                Button? forward=row.PublicReady?ActionButton("仅转发","publicForwardOnly",button=>PublicForwardOnlyClick(button,new RoutedEventArgs()),true):null;
                StackPanel extra=new();
                WrapPanel actions=new(){Margin=new Thickness(-4,0,0,0)};
                extra.Children.Add(actions);
                List<string> details=[];
                if(local!=null)
                {
                    details.Add(local.Details);
                    details.Add(DeviceList.Labels[(int)row.State]);
                    actions.Children.Add(LocalAction("编辑本地",()=>{Busy();FillLocalTarget(local,row.Direct);ManualConnectClick(this,new RoutedEventArgs());}));
                    actions.Children.Add(LocalAction("检查插件",()=>{Busy();_=Refresh(local);}));
                    actions.Children.Add(LocalAction(local.Favorite?"取消收藏":"收藏",()=>{list.Commit(list.Book.ToggleFavorite(local.Id));Render();}));
                    if(host==null)
                        actions.Children.Add(LocalAction(row.Direct?"改用插件":"改用原协议",()=>{
                            Busy();links.Remember(list.Book,local,!row.Direct);Render();
                        }));
                    actions.Children.Add(LocalAction("移除本地",()=>{
                        Busy();
                        if(MessageBox.Show(this,"移除本机记录「"+local.Name+" · "+local.Endpoint+"」及关联？公网设备保持不变。","移除本地记录",MessageBoxButton.YesNo)!=MessageBoxResult.Yes)return;
                        links.ForgetLocal(local.Id);
                        list.Commit(list.Book.Delete(local.Id));
                        if(SameTarget(local)){ClearTarget();Mac.Clear();}
                        Render();libraryStatus.Text="本地记录已移除";
                    }));
                }
                if(host!=null)
                {
                    details.Add(host.Display+"\n设备 ID · "+host.Id);
                    if(row.PublicReady&&local!=null)
                    {
                        actions.Children.Add(ActionButton("仅本次公网","forcePublic",button=>PublicConnectHostClick(button,new RoutedEventArgs()),true));
                        actions.Children.Add(ActionButton("公网办公","forcePublicOffice",button=>PublicOfficeHostClick(button,new RoutedEventArgs()),true));
                    }
                    if(PublicHostList.CanWake(host))
                    {
                        Button wake=ActionButton("远程唤醒","publicWakeHost",button=>ShowWakeHelpers(button,host),true);
                        if(local==null)primary=wake;else actions.Children.Add(wake);
                    }
                    TextBox ip=new(){Text=local?.Address??row.Hint?.Address??"",MinWidth=152,MaxLength=15,ToolTip="本地 IPv4 地址"};
                    TextBox port=new(){Text=(local?.Port??row.Hint?.Port??38960).ToString(),Width=82,MaxLength=5,ToolTip="插件端口"};
                    AutomationProperties.SetAutomationId(ip,"linkAddress");
                    AutomationProperties.SetAutomationId(port,"linkPort");
                    ComboBox method=new(){ItemsSource=new[]{"原协议","插件"},SelectedIndex=local==null||row.Direct?0:1,MinWidth=104};
                    AutomationProperties.SetAutomationId(method,"linkMethod");
                    extra.Children.Add(new TextBlock{Text="本地地址、插件端口与普通连接方式",Margin=new Thickness(0,12,0,6)});
                    WrapPanel editor=new();
                    foreach(Control field in new Control[]{ip,port,method}){field.Margin=new Thickness(0,0,8,6);editor.Children.Add(field);}
                    extra.Children.Add(editor);
                    extra.Children.Add(new TextBlock{Text="请核对电脑地址。办公使用插件，连接失败时可回退公网。",FontSize=12,TextWrapping=TextWrapping.Wrap});
                    WrapPanel association=new(){Margin=new Thickness(-4,4,0,0)};
                    association.Children.Add(ActionButton(local==null?"关联本地":"保存关联","confirmLocal",button=>{
                        Busy();
                        if(!int.TryParse(port.Text,out int number))throw new ArgumentException("请填写插件端口");
                        var endpoint=LocalEndpoint.Parse(ip.Text,number);
                        links.Confirm(linkScope!,host,endpoint,method.SelectedIndex==0,list);
                        Render();libraryStatus.Text="已关联 "+endpoint.Display+"，优先本地直连";
                    },true));
                    if(local!=null||row.Hint!=null)
                        association.Children.Add(ActionButton(local==null?"忽略地址":"取消关联","unlinkLocal",button=>{
                            Busy();links.Unlink(linkScope!,host.Id);Render();libraryStatus.Text="已取消关联，保留独立的本地记录";
                        },true));
                    extra.Children.Add(association);
                    extra.Children.Add(ActionButton("删除公网电脑","publicRemoveHost",button=>PublicRemoveHostClick(button,new RoutedEventArgs()),true));
                }
                Button nativeDrop=new(){Content="VNC / RDP ▾"};
                AutomationProperties.SetAutomationId(nativeDrop,"cardNativeMenu");
                ContextMenu dropMenu=new();
                MenuItem vncItem=new(){Header="VNC 连接"};
                vncItem.Click+=(_,_)=>Guard(()=>{if(!Current())return;OpenNativeShortcutFromCard("vnc",row);});
                MenuItem rdpItem=new(){Header="RDP 连接"};
                rdpItem.Click+=(_,_)=>Guard(()=>{if(!Current())return;OpenNativeShortcutFromCard("rdp",row);});
                dropMenu.Items.Add(vncItem);
                dropMenu.Items.Add(rdpItem);
                nativeDrop.ContextMenu=dropMenu;
                nativeDrop.Click+=(_,_)=>{dropMenu.PlacementTarget=nativeDrop;dropMenu.IsOpen=true;};
                Border card=DirectoryCard(row.Title,row.Summary,row.Badge,row.Ready,string.Join("\n",details),primary,forward,office,extra,nativeDrop);
                card.Margin=new Thickness(0);
                item.Content=card;
                AutomationProperties.SetName(item,row.Title);
                PublicHostsList.Items.Add(item);
            }
            // 将收藏和最近的 VNC / RDP / Android 手机记录直接合入「我的设备」卡片列表。
            foreach(var profile in nativeVisible)
            {
                ListBoxItem item=new(){Tag=profile};
                bool Current()=>!closed&&!closing&&PublicHostsList.Items.Contains(item);
                bool active=nativeSession!=null && nativeActiveProfile?.Id==profile.Id;
                string title=profile.Name.Length>0?profile.Name:profile.Route==VirtualDesktopClient.Native.NativeRoute.Direct?profile.Host:profile.TargetName.Length>0?profile.TargetName:profile.Gateway;
                string endpoint=$"{profile.ProtocolLabel} · {VirtualDesktopClient.Native.NativeChoices.RouteName(profile.Route)} · " +
                    (profile.Route==VirtualDesktopClient.Native.NativeRoute.Direct?$"{profile.Host}:{profile.Port}":
                    VirtualDesktopClient.Native.NativeChoices.IsPhone(profile.Route)?$"{profile.Gateway}:{profile.GatewayPort}":$"{profile.Gateway} / {profile.TargetName}");
                string badge=active?"已连接":profile.Favorite?"★ 收藏":"最近";
                Button connectBtn=new(){Content=active?"进入工作台":"连接"};
                AutomationProperties.SetAutomationId(connectBtn,"nativeCardConnect");
                connectBtn.Click+=(_,_)=>Guard(()=>{if(!Current())return;ActivateSavedNativeCard(profile);});
                Button editBtn=new(){Content="编辑"};
                editBtn.Click+=(_,_)=>Guard(()=>{if(!Current())return;FillNativeProfile(profile,switchMode:true);ConnectionMode.BringIntoView();});
                StackPanel extra=new();
                WrapPanel moreActions=new(){Margin=new Thickness(-4,0,0,0)};
                Button favBtn=new(){Content=profile.Favorite?"取消收藏":"收藏"};
                favBtn.Click+=(_,_)=>Guard(()=>{
                    if(!Current()||nativeProfiles==null)return;
                    nativeProfiles.Save(profile with{Favorite=!profile.Favorite});
                    if(nativeCurrent.Id==profile.Id)nativeCurrent=nativeCurrent with{Favorite=!profile.Favorite};
                    Render();
                });
                Button removeBtn=new(){Content="移除记录"};
                removeBtn.Click+=(_,_)=>Guard(()=>{
                    if(!Current()||nativeProfiles==null)return;
                    nativeProfiles.Save(profile,remove:true);
                    if(nativeCurrent.Id==profile.Id)NativeNewClick(this,new RoutedEventArgs());
                    Render();libraryStatus.Text="原生设备记录已移除";
                });
                moreActions.Children.Add(favBtn);
                moreActions.Children.Add(removeBtn);
                extra.Children.Add(moreActions);
                string detail=profile.RememberPassword?"已在本机保存登录密码":"密码/令牌仅本次使用";
                Border card=DirectoryCard(title,endpoint,badge,active||profile.Favorite,detail,connectBtn,editBtn,null,extra);
                card.Margin=new Thickness(0);
                item.Content=card;
                AutomationProperties.SetName(item,profile.Label);
                PublicHostsList.Items.Add(item);
            }
            var choices=PublicHostsList.Items.Cast<ListBoxItem>().ToArray();
            PublicHostsList.SelectedItem=choices.FirstOrDefault(x=>x.Tag is RelayDevice h && h.Id==previous)??choices.FirstOrDefault();
            if(previous!=null&&publicHosts.Any(h=>h.Id==previous))selectedPublicId=previous;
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
            Busy();list.Commit(list.Book.Store(current));links.Remember(list.Book,current.Validated(),IsDirectMode);Render();libraryStatus.Text="已保存，不含账号和令牌";
        });
        renderDevices=Render;DeviceSearch.TextChanged+=(_,_)=>Render();FavoritesOnly.Click+=(_,_)=>Render();PublicReadyOnly.Click+=(_,_)=>Render();Render();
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
        try{
            var record=new SavedDevice(host,port,savedName.Text,Mac.Text,partner.IsChecked==true).Validated();
            deviceList.Connected(record);
            // 办公始终使用插件，但不覆盖用户为普通连接指定的协议。
            if(!localOfficeActive)deviceLinks?.Remember(deviceList.Book,record,IsDirectMode);
            renderDevices?.Invoke();
        }
        catch(Exception){libraryStatus.Text="已连接，本机设备记录未能保存";}
    }
}
