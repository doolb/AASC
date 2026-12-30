#if VD_TEST_PROFILE
using Android.App;
using Android.Content.PM;
using ScreenDirection=Android.Content.Res.Orientation;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

// 只有本次私有标记可以启用临时设备库。两台测试设备都经 ADB 回环，无真实应用或唤醒请求。
public sealed partial class UnifiedActivity
{
    private string? cardProbe;
    private LinearLayout probeCards=null!;
    private AlertDialog? probeQuickDialog;
    private string CardProbePath(string original)
    {
        if(PackageName!="com.aasc.virtualdesktopclient.validation")return original;
        var marker=System.IO.Path.Combine(FilesDir!.AbsolutePath,"vd-idle-port");
        if(!File.Exists(marker)||!File.ReadAllText(marker).StartsWith("cards ",StringComparison.Ordinal))return original;
        var path=System.IO.Path.Combine(FilesDir.AbsolutePath,"vd-card-test.json");
        if(File.Exists(path))throw new InvalidOperationException();
        return cardProbe=path;
    }
    // 只在当前测试 Activity 的布局树里查找指定控件，不能跨窗口向系统发送按键或触摸。
    internal static IEnumerable<T> CardViews<T>(ViewGroup group) where T:View
    {
        for(int index=0;index<group.ChildCount;index++){
            var view=group.GetChildAt(index);
            if(view is T target)yield return target;
            if(view is ViewGroup container)foreach(var child in CardViews<T>(container))yield return child;
        }
    }
    private static Button CardAction(ViewGroup parent,string label,int index=0)=>
        CardViews<Button>(parent).Where(b=>(b.Text==label||b.ContentDescription==label||b.Text?.StartsWith(label+"  ",StringComparison.Ordinal)==true)&&b.IsShown).ElementAt(index);
    private void CardPress(ViewGroup parent,string label,int index=0)
    {
        CheckIdle();
        var button=CardAction(parent,label,index);
        RequireTest(button.Enabled&&button.PerformClick());
    }
    private async Task ProbeCardsAsync(string value)
    {
        var parts=value.Split(' ');
        if(parts.Length!=4||parts[0]!="cards"||!int.TryParse(parts[1],out int first)||first is <1024 or >65535||
           !int.TryParse(parts[2],out int second)||second is <1024 or >65535||first==second||
           parts[3].Length!=32||!parts[3].All(char.IsAsciiHexDigitLower))throw new InvalidOperationException();
        idleTest=waitingFocus=true;
        await WaitForTest(()=>foreground&&HasWindowFocus&&home.IsShown);
        waitingFocus=false;
        RequireTest(navigation.ChildCount==2&&pageButtons[ClientPage.Devices].Selected&&!resumeSession.IsShown);
        CardPress(home,"公网账号与更新");
        RequireTest(publicRelayPage.IsShown&&home.IsShown&&pageButtons[ClientPage.Devices].Selected);
        CardPress(home,"收起账号");
        RequireTest(!publicRelayPage.IsShown&&home.IsShown);
        // 验证实际内容，避免只验证外层页签而漏掉空白页。切走再返回时保留未提交的端口。
        CardPress(navigation,"转发");
        RequireTest(forwardPage.View.IsShown&&pageButtons[ClientPage.Forward].Selected&&!publicRelayPage.IsShown);
        RequireTest(CardAction(forwardPage.View,"仅转发").Enabled);
        EditText gatewayPort=CardViews<EditText>(forwardPage.View).Single(input=>input.Hint=="网关端口");
        gatewayPort.Text="38962";
        CardPress(navigation,"设备");
        RequireTest(home.IsShown&&!forwardPage.View.IsShown);
        CardPress(navigation,"转发");
        RequireTest(gatewayPort.IsShown&&gatewayPort.Text=="38962");
        Record("cards tabs");
        SelectPage(ClientPage.Devices);
        var list=deviceList!;
        RequireTest(!File.Exists(cardProbe)&&list.Book.Items.Length==0);
        CardPress(home,"保存为设备或伙伴");
        void Store(int number,string name){
            address.Text="127.0.0.1";port.Text=number.ToString();savedName.Text=name;
            CardPress(home,"保存当前地址或更新名称");
        }
        Store(first,"目标甲");Store(second,"旧版测试");Store(first,"已授权测试");
        var saved=DeviceLibrary.Load(cardProbe!);
        RequireTest(saved.Items.Length==2&&saved.Items.Single(x=>x.Port==first).Name=="已授权测试");
        Record("cards stored");
        // 每次操作前重新找到与地址对应的行，防止上一次刷新重建控件后操作到旧的视图。
        LinearLayout Row(int number){
            SavedDevice item=list.Book.Items.Single(x=>x.Port==number);
            return CardViews<LinearLayout>(probeCards).Single(view=>view.Tag?.ToString()==item.Id);
        }
        int CardCount()=>CardViews<LinearLayout>(probeCards).Count(view=>view.Tag!=null);
        void Groups(params DeviceState[] expected){
            string?[] labels=CardViews<TextView>(probeCards).Select(v=>v.Text).Where(t=>DeviceList.Labels.Contains(t)).Distinct().ToArray();
            RequireTest(labels.SequenceEqual(expected.Select(s=>DeviceList.Labels[(int)s])));
            RequireTest(CardCount()==2);
        }
        async Task Refresh(int number,DeviceState expected){
            CardPress(Row(number),"更多");CardPress(Row(number),"检查插件");
            await WaitForTest(()=>deviceStatus.Text?.EndsWith(DeviceList.Labels[(int)expected],StringComparison.Ordinal)==true);
            RequireTest(list.State(list.Book.Items.Single(x=>x.Port==number))==expected);
        }
        await Refresh(first,DeviceState.Reachable);
        for(int attempt=0;attempt<2;attempt++){
            await Refresh(second,DeviceState.Unavailable);
            Groups(DeviceState.Reachable,DeviceState.Unavailable);
        }
        await Refresh(second,DeviceState.Reachable);
        Groups(DeviceState.Reachable);
        var search=CardViews<EditText>(home).Single(v=>v.Hint=="按名称、地址、设备 ID 或网关查找");
        search.Text="旧版";RequireTest(CardCount()==1);
        CardPress(Row(second),"更多");CardPress(Row(second),"收藏");search.Text="";
        var favorites=CardViews<CheckBox>(home).Single(v=>v.Text=="仅看收藏");
        favorites.Checked=true;RequireTest(CardCount()==1);
        CardPress(Row(second),"更多");CardPress(Row(second),"编辑本地");
        RequireTest(port.Text==second.ToString()&&savedName.Text=="旧版测试");
        favorites.Checked=false;
        Record("cards groups");
        void BackHome(){
            if(!tools.IsShown)CardPress(workspace,"控制中心");
            CardPress(tools,"返回设备");RequireTest(home.IsShown);
        }
        async Task OpenTarget(int number){
            token.Text="temporary";account.Text="temporary";
            CardPress(Row(number),"更多");CardPress(Row(number),"编辑本地");
            RequireTest(port.Text==number.ToString()&&address.Text=="127.0.0.1"&&token.Text==""&&account.Text=="");
            // 通过设备卡连接同一地址，确认表单不会因刷新端点误清空原协议账号。
            account.Text="card-account";token.Text=parts[3];CardPress(Row(number),"连接");
            await WaitForTest(()=>!connecting&&disconnect.Enabled&&workspace.IsShown,14000);
            RequireTest(list.Active==list.Book.Items.Single(x=>x.Port==number).Id&&token.Text==""&&account.Text=="card-account");
            RequireTest(!clipboardSupported&&!hostInput);
            BackHome();Groups(DeviceState.Connected,DeviceState.Reachable);
            RequireTest(fileHome.Visibility==ViewStates.Gone&&!uploadFiles.Enabled&&!refreshFiles.Enabled);
            CardPress(Row(number==first?second:first),"更多");CardPress(Row(number==first?second:first),"编辑本地");
            RequireTest(deviceStatus.Text=="请先断开当前连接"&&port.Text==number.ToString());
            CardPress(Row(number),"进入工作台");RequireTest(workspace.IsShown);
            BackHome();
        }
        async Task CloseTarget(){
            CardPress(workspace,"断开插件连接");
            await WaitForTest(()=>!disconnecting&&session==null);
            RequireTest(list.Active==null&&!quick.Enabled&&quick.Selected.Length==0);
            RequireTest(home.IsShown&&!workspace.IsShown&&!resumeSession.IsShown);
        }
        await OpenTarget(first);
        CardPress(Row(first),"进入工作台");
        await ProbeSessionPaneAsync();
        BackHome();
        Record("cards connected");
        await ProbeShortcutEditAsync();
        await CloseTarget();
        await OpenTarget(first);
        CardPress(home,"当前设备的快捷操作");
        await WaitForTest(()=>quick.CanEdit);
        RequireTest(quick.Selected.Select(i=>i.Title).SequenceEqual(new[]{"示例应用","画板"}));
        Record("cards reconnected");
        CardPress(panels["device"],"刷新快捷目标");
        await WaitForTest(()=>!quick.Waiting);
        RequireTest(quick.Hint==ShortcutEditor.Reason("shortcut_busy")&&
            CardViews<TextView>(panels["device"]).Any(t=>t.IsShown&&t.Text==quick.Hint));
        RequireTest(!CardAction(panels["device"],"编辑快捷列表").Enabled);
        Record("cards busy");
        await CloseTarget();
        await OpenTarget(second);
        RequireTest(!quick.Enabled&&!CardViews<Button>(home).Any(b=>b.Text=="当前设备的快捷操作"&&b.IsShown));
        CardPress(Row(second),"进入工作台");
        await CloseTarget();
        RequireTest(DeviceLibrary.Load(cardProbe!).Items.All(d=>d.LastConnected>0));
        RequireTest(!File.ReadAllText(cardProbe!).Contains(parts[3]));
        Record("cards legacy");
    }
    // 仅切换本 Activity 的方向。视频区域在横屏必须和工作台等高，开关侧栏只能改变宽度。
    private async Task ProbeSessionPaneAsync()
    {
        ScreenOrientation original=RequestedOrientation;
        ScreenDirection before=Resources!.Configuration!.Orientation;
        PluginSessionClient? connected=session;
        try
        {
            RequestedOrientation=ScreenOrientation.Landscape;
            await WaitForTest(()=>pluginPane.Landscape&&workspace.Width>workspace.Height&&workspace.Height>0&&
                pluginVideoArea.Height==workspace.Height&&tools.IsShown);
            int expanded=pluginVideoArea.Width;
            RequireTest(pluginPane.Toggle.PerformClick());
            await WaitForTest(()=>!tools.IsShown&&pluginVideoArea.Width>expanded&&pluginVideoArea.Height==workspace.Height);
            RequireTest(pluginPane.Toggle.PerformClick());
            await WaitForTest(()=>tools.IsShown&&pluginVideoArea.Width==expanded);
            RequestedOrientation=ScreenOrientation.Portrait;
            await WaitForTest(()=>!pluginPane.Landscape&&workspace.Width<workspace.Height&&pluginVideoArea.Width==workspace.Width&&
                pluginVideoArea.Height>0&&pluginVideoArea.Height<workspace.Height);
            RequireTest(session==connected&&session?.Ready==true);
            Record("workspace orientation passed");
        }
        finally { if(!IsDestroyed)RequestedOrientation=original; }
        await WaitForTest(()=>Resources.Configuration!.Orientation==before&&workspace.IsShown);
    }

    private async Task ProbeShortcutEditAsync()
    {
        var panel=panels["device"];
        CardPress(home,"当前设备的快捷操作");
        await WaitForTest(()=>quick.CanEdit&&panel.IsShown);
        CardPress(panel,"编辑快捷列表");
        var search=CardViews<EditText>(panel).Single(v=>v.Hint=="搜索可添加目标");
        search.Text="电脑";
        RequireTest(CardViews<Button>(panel).Count(b=>b.IsShown&&b.Text!.StartsWith("添加 "))==1);
        CardPress(panel,"添加 测试电脑 · 辅助唤醒");search.Text="";
        CardPress(panel,"添加 示例应用 · 应用");CardPress(panel,"下移");CardPress(panel,"添加 画板 · 应用");
        RequireTest(quick.Selected.Select(i=>i.Title).SequenceEqual(new[]{"示例应用","测试电脑","画板"}));
        CardPress(panel,"移除",1);CardPress(panel,"保存顺序");
        await WaitForTest(()=>!quick.Waiting&&quick.Hint.Contains("已保存"));
        Record("cards sorted");
        CardPress(panel,"编辑快捷列表");CardPress(panel,"移除");
        foreach(int choice in new[]{-2,-1}){
            waitingFocus=true;
            try{
                CardPress(panel,"放弃编辑");
                var dialog=probeQuickDialog!;
                long deadline=Environment.TickCount64+3000;
                while(dialog.Window?.DecorView?.HasWindowFocus!=true){
                    if(interrupted||!dialog.IsShowing||!foreground||Environment.TickCount64>deadline)throw new OperationCanceledException();
                    await Task.Delay(30);
                }
                RequireTest(!interrupted&&foreground&&dialog.IsShowing&&dialog.GetButton(choice)?.PerformClick()==true);
                await WaitForTest(()=>!dialog.IsShowing&&HasWindowFocus);
            }finally{waitingFocus=false;probeQuickDialog=null;}
            if(choice==-2)RequireTest(quick.Dirty&&quick.Selected.Length==1);
        }
        await WaitForTest(()=>!quick.Waiting&&!quick.Editing);
        RequireTest(quick.Selected.Select(i=>i.Title).SequenceEqual(new[]{"示例应用","画板"}));
        Record("cards discard");
    }
}
#endif
