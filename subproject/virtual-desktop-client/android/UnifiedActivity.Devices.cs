using Android.App;
using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private DeviceList? deviceList;
    private DeviceLinks? deviceLinks;
    private Button cancelLocalCheck=null!;
    private Button cancelConnect=null!;
    private EditText savedName=null!;
    private CheckBox partner=null!;
    private TextView deviceStatus=null!;
    private Action? renderDevices;
    private (string Scope, string Id)? returnOfficeCard;
    private Action<string>? showDeviceCard;
    private bool disconnecting;
    private void InitializeDevices(LinearLayout form,LinearLayout devices)
    {
        string path=System.IO.Path.Combine(FilesDir!.AbsolutePath,"devices.json");
#if VD_TEST_PROFILE
        path=CardProbePath(path);
#endif
        var list=deviceList=new DeviceList(path);
        var links=deviceLinks=new DeviceLinks(System.IO.Path.Combine(System.IO.Path.GetDirectoryName(path)!,System.IO.Path.GetFileNameWithoutExtension(path)=="devices"?"device-links.json":"vd-card-links.json"));
        cancelConnect=ui.Button("取消连接",()=>_ = DisconnectAsync("已取消连接，可重新填写凭证再试"));
        cancelConnect.Visibility=ViewStates.Gone;form.AddView(cancelConnect);
        LinearLayout card=ui.Card(devices);
        LinearLayout heading=ui.Row();
        heading.SetGravity(GravityFlags.CenterVertical);
        TextView counts=ui.Text("我的设备",19);
        heading.AddView(counts,new LinearLayout.LayoutParams(0,-2,1));
        relayRefreshBtn=ui.Button("刷新",()=>{
            renderDevices?.Invoke();
            if(RenderPublicRelayState()!=null)_=RefreshPublicHostsAsync();
        });
        heading.AddView(relayRefreshBtn,new LinearLayout.LayoutParams(-2,-2));
        card.AddView(heading);
        card.AddView(ui.Button("VNC · RDP · 手机",()=>StartActivity(typeof(NativeDesktopActivity))));
        Button manual=ui.Button("手动连接",()=>{
            address.RequestFocus();
            address.RequestRectangleOnScreen(new Rect(0,0,address.Width,address.Height),false);
        });
        LinearLayout content=ui.Section(form,"保存为设备或伙伴");
        savedName=ui.Field(content,"设备名称");
        CheckBox Check(LinearLayout parent,string title){
            CheckBox item=new(this){Text=title};
            item.SetTextColor(Color.ParseColor(ClientUi.Ink));
            parent.AddView(item);
            return item;
        }
        partner=Check(content,"标为伙伴（仅本机备注）");
        void Guard(Action run)
        {
            try{run();}catch(Exception e){deviceStatus.Text=e is ArgumentException or InvalidOperationException?e.Message:"无法保存设备记录，请检查本机存储空间";}
        }
        content.AddView(ui.Button("保存当前地址或更新名称",()=>Guard(()=>{
            if(!int.TryParse(port.Text,out int value))throw new ArgumentException("请填写有效插件端口");
            if(connecting||disconnecting||checkingLocal||session!=null)throw new InvalidOperationException("请先断开当前连接");
            list.Commit(list.Book.Store(new SavedDevice(address.Text??"",value,savedName.Text??"",mac.Text??"",partner.Checked)));
            deviceStatus.Text="已保存本机记录，不含账号和令牌";renderDevices?.Invoke();
        })));
        EditText search=relaySearch=ui.Search(card,"按名称、地址、设备 ID 或网关查找");
        LinearLayout filters=ui.Row();
        CheckBox favorites=Check(filters,"仅看收藏");
        relayReadyOnly=Check(filters,"仅看就绪");
        card.AddView(filters);
        Button accountToggle=null!;
        accountToggle=ui.Button("公网账号与更新",()=>{
            bool open=publicRelayPage.Visibility!=ViewStates.Visible;
            SetAccountPanel(open);
            accountToggle.Text=open?"收起账号":"公网账号与更新";
        });
        ui.Actions(card,manual,accountToggle);
        deviceStatus=ui.Text("在电脑的「更多」中关联本地地址，连接时优先直连。",12,"#66758C");
        card.AddView(deviceStatus);
        card.AddView(relayStatusView);
        cancelLocalCheck=ui.Button("取消本地检查",StopLocalCheck);
        cancelLocalCheck.Visibility=ViewStates.Gone;
        card.AddView(cancelLocalCheck);
        card.AddView(cancelOffice);
        devices.AddView(publicRelayPage);
        LinearLayout cards=ui.Column();
        devices.AddView(cards);
        // 「更多」展开后入口可能靠近列表底部。重绘收起后不能沿用旧滚动量，
        // 否则用户断开时只看见下方的手动表单。按本次会话的稳定 ID 重新定位。
        showDeviceCard=id=>{
            ScrollView page=pageViews[ClientPage.Devices];
            string? scope=linkScope;
            page.Post(()=>{
                if(IsFinishing||IsDestroyed||scope!=linkScope||pages.Current!=ClientPage.Devices||session!=null)return;
                for(int index=0;index<cards.ChildCount;index++)
                {
                    if(cards.GetChildAt(index) is not View cardView||cardView.Tag?.ToString()!=id)continue;
                    int[] position=new int[2],origin=new int[2];
                    cardView.GetLocationInWindow(position);
                    page.GetLocationInWindow(origin);
                    page.ScrollTo(0,Math.Max(0,page.ScrollY+position[1]-origin[1]-ui.Dp(6)));
                    break;
                }
            });
        };
#if VD_TEST_PROFILE
        if(cardProbe!=null)probeCards=cards;
#endif
        try{list.Load();}catch(Exception){deviceStatus.Text="设备库读取失败，已保护原文件，可手动连接";}
        try{links.Load();}catch(Exception){deviceStatus.Text="地址关联读取失败，已保护原文件，仍可手动连接";}
        async Task Refresh(SavedDevice device)
        {
            try{
                if(checkingLocal||connecting)return;
                deviceStatus.Text="正在检查 "+device.Endpoint;
                if(!await list.CheckAsync(device)||IsDestroyed||IsFinishing)return;
                deviceStatus.Text=device.Name+" · "+DeviceList.Labels[(int)list.State(device)];renderDevices?.Invoke();
            }catch(Exception){if(!IsDestroyed)deviceStatus.Text="状态刷新失败，请检查目标和网络";}
        }
        void Remove(SavedDevice device)
        {
            if(connecting||disconnecting||list.Active==device.Id)throw new InvalidOperationException("请先断开当前设备");
            using var dialog=new AlertDialog.Builder(this);
            dialog.SetTitle("移除本机记录？");dialog.SetMessage(device.Description+"\n宿主授权保持不变。");
            dialog.SetNegativeButton("取消",(_,_)=>{});
            dialog.SetPositiveButton("移除",(_,_)=>Guard(()=>{
                links.ForgetLocal(device.Id);
                list.Commit(list.Book.Delete(device.Id));
                if(address.Text==device.Address&&port.Text==device.Port.ToString())ClearMetadata();
                renderDevices?.Invoke();deviceStatus.Text="已移除";
            }));
            dialog.Show();
        }
        void Select(SavedDevice device)
        {
            if(list.Active==device.Id){ShowWorkspace();return;}
            if(checkingLocal||connecting||session!=null||disconnecting)throw new InvalidOperationException("请先断开当前连接");
            ClearMetadata();address.Text=device.Address;port.Text=device.Port.ToString();mac.Text=device.Mac;
            savedName.Text=device.Name;partner.Checked=device.Partner;
            status.Text="已选择 "+device.Endpoint+"，请核实目标并输入凭证";
            token.RequestFocus();token.RequestRectangleOnScreen(new Rect(0,0,token.Width,token.Height),false);
        }
        void Render()
        {
            if(IsFinishing||IsDestroyed)return;
            cards.RemoveAllViews();
            DeviceRow[] rows=DeviceRow.Join(list,links,linkScope,relayHosts);
            DeviceRow[] visible=DeviceRow.Filter(rows,search.Text,favorites.Checked,relayReadyOnly.Checked);
            counts.Text=DeviceRow.Count(rows,visible.Length);
            foreach(DeviceRow row in visible)
            {
                SavedDevice? local=row.Local;
                RelayDevice? host=row.Host;
                LinearLayout item=ui.DeviceCard(cards,row.Title,row.Summary,row.Badge,row.Ready);
                item.Tag=host?.Id??local!.Id;
                LinearLayout more=ui.Column();
                bool active=row.State==DeviceState.Connected;
                Button connectHost=ui.Button(active?"进入工作台":!row.PublicReady&&local==null?"打开配置":"连接",()=>{
                    if(active){ShowWorkspace();return;}
                    if(local==null&&host!=null&&!row.PublicReady){PublicAction(host,ConnectPublicHost);return;}
                    _=StartDeviceAsync(row,false,null);
                },true);
                Button details=ui.Button("更多",()=>more.Visibility=more.Visibility==ViewStates.Visible?ViewStates.Gone:ViewStates.Visible);
                if(!active&&(local!=null||row.PublicReady))
                {
                    Button office=null!;
                    office=ui.Button("办公连接",()=>{
                        if(pendingOfficeButton==office&&officeActive&&connecting){_=DisconnectAsync("已取消办公连接");return;}
                        _=StartDeviceAsync(row,true,office);
                    });
                    if(row.PublicReady)
                    {
                        ui.Actions(item,connectHost,office);
                        ui.Actions(item,ui.Button("仅转发",()=>PublicAction(host!,LaunchPublicPortForward)),details);
                    }
                    else ui.Actions(item,connectHost,office,details);
                }
                else ui.Actions(item,connectHost,details);
                more.Visibility=ViewStates.Gone;
                item.AddView(more);
                if(local!=null)
                {
                    more.AddView(ui.Text(local.Details,12,"#66758C"));
                    ui.Actions(more,ui.Button("编辑本地",()=>Guard(()=>Select(local))),
                        ui.Button("检查插件",()=>_=Refresh(local)),
                        ui.Button(local.Favorite?"取消收藏":"收藏",()=>Guard(()=>{list.Commit(list.Book.ToggleFavorite(local.Id));Render();})));
                    Button remove=ui.Button("移除本地",()=>Guard(()=>Remove(local)));
                    if(host==null)
                    {
                        ui.Actions(more,ui.Button(row.Direct?"改用插件":"改用原协议",()=>Guard(()=>{
                            if(checkingLocal||connecting||session!=null)throw new InvalidOperationException("请先断开当前连接");
                            links.Remember(list.Book,local,!row.Direct);Render();
                        })),remove);
                    }
                    else more.AddView(remove);
                }
                if(host==null)continue;
                more.AddView(ui.Text(host.Display+"\n设备 ID · "+host.Id,12,"#66758C"));
                if(row.PublicReady&&local!=null)
                {
                    Button forceOffice=null!;
                    forceOffice=ui.Button("公网办公",()=>PublicAction(host,(p,h)=>ConnectPublicOffice(p,h,forceOffice)));
                    ui.Actions(more,ui.Button("仅本次公网",()=>PublicAction(host,ConnectPublicHost)),forceOffice);
                }
                var ip=ui.Field(more,"本地 IPv4 地址",local?.Address??row.Hint?.Address??"");
                var pluginPort=ui.Field(more,"插件端口",(local?.Port??row.Hint?.Port??38960).ToString());
                pluginPort.InputType=global::Android.Text.InputTypes.ClassNumber;
                var direct=Check(more,"普通连接使用原协议（取消则用插件）");
                direct.Checked=local==null||row.Direct;
                more.AddView(ui.Text("请核对地址。办公使用插件，本地不可达时尝试公网。",12,"#66758C"));
                Button save=ui.Button(local==null?"关联本地":"保存关联",()=>PublicAction(host,(profile,target)=>Guard(()=>{
                    if(connecting||session!=null||disconnecting)throw new InvalidOperationException("请先断开当前连接");
                    if(!int.TryParse(pluginPort.Text,out int value))throw new ArgumentException("请填写插件端口");
                    var endpoint=LocalEndpoint.Parse(ip.Text,value);
                    links.Confirm(DeviceLinks.Scope(profile),target,endpoint,direct.Checked,list);
                    Render();deviceStatus.Text="已关联 "+endpoint.Display+"，优先本地直连";
                })),true);
                if(local!=null||row.Hint!=null)
                    ui.Actions(more,save,ui.Button(local==null?"忽略地址":"取消关联",()=>PublicAction(host,(profile,target)=>Guard(()=>{
                        links.Unlink(DeviceLinks.Scope(profile),target.Id);
                        Render();deviceStatus.Text="已取消关联，保留本地设备";
                    }))));
                else more.AddView(save);
                more.AddView(ui.Button("删除公网电脑",()=>PublicAction(host,ConfirmRemovePublicHost)));
            }
            if(visible.Length==0)cards.AddView(ui.Text(rows.Length==0?"还没有设备，可手动连接或绑定公网账号。":"没有匹配项，请调整关键词或筛选条件。",13,"#52637C"));
        }
        void ClearMetadata()
        {
            token.Text=account.Text=mac.Text=savedName.Text="";partner.Checked=false;
        }
        void Changed()
        {
            if(session==null&&!connecting&&!disconnecting)ClearMetadata();
        }
        address.TextChanged+=(_,_)=>Changed();port.TextChanged+=(_,_)=>Changed();
        search.TextChanged+=(_,_)=>Render();favorites.CheckedChange+=(_,_)=>Render();
        relayReadyOnly.CheckedChange+=(_,_)=>Render();
        renderDevices=Render;Render();
    }
    private void LockConnection(bool busy)
    {
        connect.Enabled=!busy&&!disconnecting&&!connecting;
        address.Enabled=port.Enabled=token.Enabled=account.Enabled=mac.Enabled=savedName.Enabled=partner.Enabled=!busy;
        cancelConnect.Visibility=busy&&connecting&&session?.Ready!=true?ViewStates.Visible:ViewStates.Gone;
    }
    private void RememberTarget(string host,int value)
    {
        if(deviceList==null)return;
        try{
            var device=new SavedDevice(host,value,savedName.Text??"",mac.Text??"",partner.Checked).Validated();
            deviceList.Connected(device);
            if(!localOfficeActive)deviceLinks?.Remember(deviceList.Book,device,false);
            renderDevices?.Invoke();
        }catch(Exception){deviceStatus.Text="当前连接可用，设备记录未能保存";}
    }
}
