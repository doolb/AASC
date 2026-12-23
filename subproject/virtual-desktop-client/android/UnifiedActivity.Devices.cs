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
    private void InitializeDevices(LinearLayout form,TextView preview)
    {
        string path=System.IO.Path.Combine(FilesDir!.AbsolutePath,"devices.json");
#if VD_TEST_PROFILE
        path=CardProbePath(path);
#endif
        var list=deviceList=new DeviceList(path);
        cancelConnect=ui.Button("取消连接",()=>_ = DisconnectAsync("已取消连接，可重新填写凭证再试"));
        cancelConnect.Visibility=ViewStates.Gone;form.AddView(cancelConnect);
        var card=ui.Card(home);
        var content=ui.Column();content.Visibility=ViewStates.Gone;
        card.AddView(ui.Button("管理本机设备与伙伴",()=>{content.Visibility=content.Visibility==ViewStates.Visible?ViewStates.Gone:ViewStates.Visible;}));
        card.AddView(content);savedName=ui.Field(content,"设备名称");
        CheckBox Check(string title){
            var item=new CheckBox(this){Text=title};item.SetTextColor(Color.ParseColor(ClientUi.Ink));content.AddView(item);
            return item;
        }
        partner=Check("标为伙伴（仅本机备注）");
        void Guard(Action run)
        {
            try{run();}catch(Exception e){deviceStatus.Text=e is ArgumentException or InvalidOperationException?e.Message:"无法保存设备记录，请检查本机存储空间";}
        }
        content.AddView(ui.Button("保存当前地址或更新名称",()=>Guard(()=>{
            if(!int.TryParse(port.Text,out int value))throw new ArgumentException("请填写有效插件端口");
            list.Commit(list.Book.Store(new SavedDevice(address.Text??"",value,savedName.Text??"",mac.Text??"",partner.Checked)));
            deviceStatus.Text="已保存本机记录，不含账号和令牌";renderDevices?.Invoke();
        })));
        var search=ui.Field(content,"按名称或地址查找");
        var favorites=Check("仅看收藏");
        deviceStatus=ui.Text("",13);content.AddView(deviceStatus);
        var cards=ui.Column();content.AddView(cards);
#if VD_TEST_PROFILE
        if(cardProbe!=null)probeCards=cards;
#endif
        content.AddView(ui.Text("仅向所选插件检查可达性。请在 Windows 宿主启用 RemoteGamepad，使用已授权令牌登录。macOS 宿主及厂商账号登录暂未接入。",12,"#66758C"));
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
            cards.RemoveAllViews();DeviceState? previous=null;
            foreach(var device in list.List(search.Text??"",favorites.Checked)){
                var state=list.State(device);
                if(previous!=state)cards.AddView(ui.Text(DeviceList.Labels[(int)state],15,ClientUi.Brand));
                previous=state;
                cards.AddView(ui.Text(device.Details,13));
                var actions=ui.Grid(cards,2);
                void Add(string label,Action action)=>ui.Cell(actions,ui.Button(label,()=>Guard(action)),128);
                Add(state==DeviceState.Connected?"进入工作台":"选择",()=>Select(device));
                Add(device.Favorite?"取消收藏":"收藏",()=>{list.Commit(list.Book.ToggleFavorite(device.Id));Render();});
                Add("刷新",()=>_=Refresh(device));Add("移除",()=>Remove(device));
            }
            if(previous==null)cards.AddView(ui.Text("没有匹配的设备",12,"#66758C"));
        }
        void ClearMetadata()
        {
            token.Text=account.Text=mac.Text=savedName.Text="";partner.Checked=false;
        }
        void Changed()
        {
            preview.Text=address.Text+" · "+port.Text;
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
