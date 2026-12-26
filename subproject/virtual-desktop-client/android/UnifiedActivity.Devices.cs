using Android.App;
using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private DeviceList? deviceList;
    private Button cancelConnect=null!;
    private EditText savedName=null!;
    private CheckBox partner=null!;
    private TextView deviceStatus=null!;
    private Action? renderDevices;
    private bool disconnecting;
    private void InitializeDevices(LinearLayout form,LinearLayout devices)
    {
        string path=System.IO.Path.Combine(FilesDir!.AbsolutePath,"devices.json");
#if VD_TEST_PROFILE
        path=CardProbePath(path);
#endif
        var list=deviceList=new DeviceList(path);
        cancelConnect=ui.Button("取消连接",()=>_ = DisconnectAsync("已取消连接，可重新填写凭证再试"));
        cancelConnect.Visibility=ViewStates.Gone;form.AddView(cancelConnect);
        LinearLayout card=ui.Card(devices);
        LinearLayout heading=ui.Row();
        heading.SetGravity(GravityFlags.CenterVertical);
        TextView counts=ui.Text("我的设备",19);
        heading.AddView(counts,new LinearLayout.LayoutParams(0,-2,1));
        heading.AddView(ui.Button("手动连接",()=>{
            address.RequestFocus();
            address.RequestRectangleOnScreen(new Rect(0,0,address.Width,address.Height),false);
        }),new LinearLayout.LayoutParams(-2,-2));
        card.AddView(heading);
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
            list.Commit(list.Book.Store(new SavedDevice(address.Text??"",value,savedName.Text??"",mac.Text??"",partner.Checked)));
            deviceStatus.Text="已保存本机记录，不含账号和令牌";renderDevices?.Invoke();
        })));
        EditText search=ui.Search(card,"按名称或地址查找");
        CheckBox favorites=Check(card,"仅看收藏");
        deviceStatus=ui.Text("只检查手动刷新的设备，不扫描局域网。",12,"#66758C");
        card.AddView(deviceStatus);
        LinearLayout cards=ui.Column();
        devices.AddView(cards);
#if VD_TEST_PROFILE
        if(cardProbe!=null)probeCards=cards;
#endif
        try{list.Load();}catch(Exception){deviceStatus.Text="设备库读取失败，已保护原文件，可手动连接";}
        async Task Refresh(SavedDevice device)
        {
            try{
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
                list.Commit(list.Book.Delete(device.Id));
                if(address.Text==device.Address&&port.Text==device.Port.ToString())ClearMetadata();
                renderDevices?.Invoke();deviceStatus.Text="已移除";
            }));
            dialog.Show();
        }
        void Select(SavedDevice device)
        {
            if(list.Active==device.Id){ShowWorkspace();return;}
            if(connecting||session!=null||disconnecting)throw new InvalidOperationException("请先断开当前连接");
            ClearMetadata();address.Text=device.Address;port.Text=device.Port.ToString();mac.Text=device.Mac;
            savedName.Text=device.Name;partner.Checked=device.Partner;
            status.Text="已选择 "+device.Endpoint+"，请核实目标并输入凭证";
            token.RequestFocus();token.RequestRectangleOnScreen(new Rect(0,0,token.Width,token.Height),false);
        }
        void Render()
        {
            cards.RemoveAllViews();
            SavedDevice[] visible=list.List(search.Text??"",favorites.Checked).ToArray();
            counts.Text=$"我的设备 · {visible.Length}";
            foreach(SavedDevice device in visible)
            {
                DeviceState state=list.State(device);
                string title=(device.Favorite?"★ ":"")+device.Name;
                string detail=device.Endpoint+(device.Partner?" · 伙伴":"");
                LinearLayout item=ui.DeviceCard(cards,title,detail,DeviceList.Labels[(int)state],
                    state is DeviceState.Connected or DeviceState.Reachable);
                item.Tag=device.Id;
                LinearLayout more=ui.Column();
                ui.Actions(item,
                    ui.Button(state==DeviceState.Connected?"进入工作台":"选择",()=>Guard(()=>Select(device)),true),
                    ui.Button("刷新",()=>_=Refresh(device)),
                    ui.Button("更多",()=>more.Visibility=more.Visibility==ViewStates.Visible?ViewStates.Gone:ViewStates.Visible));
                more.Visibility=ViewStates.Gone;
                item.AddView(more);
                more.AddView(ui.Text(device.Details[device.Description.Length..].Trim(),12,"#66758C"));
                ui.Actions(more,
                    ui.Button(device.Favorite?"取消收藏":"收藏",()=>Guard(()=>{list.Commit(list.Book.ToggleFavorite(device.Id));Render();})),
                    ui.Button("移除",()=>Guard(()=>Remove(device))));
            }
            if(visible.Length==0)
                cards.AddView(ui.Text(list.Book.Items.Length==0?"还没有设备，可在下方连接或保存地址。":"没有匹配项，请调整关键词或收藏筛选。",13,"#52637C"));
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
            deviceList.Connected(new SavedDevice(host,value,savedName.Text??"",mac.Text??"",partner.Checked));renderDevices?.Invoke();
        }catch(Exception){deviceStatus.Text="当前连接可用，设备记录未能保存";}
    }
}
