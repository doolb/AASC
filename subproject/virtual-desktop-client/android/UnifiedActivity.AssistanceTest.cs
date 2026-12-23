#if VD_TEST_PROFILE
using Android.Views;

namespace VirtualDesktopClient.Android;

// 手机是求助连接的申请方。只连本机回环，不打开共享、视频、麦克风或发送任何键鼠操作。
public sealed partial class UnifiedActivity
{
    private async Task ProbeAssistanceAsync(string endpoint,string challenge)
    {
        if(!int.TryParse(endpoint,out int number)||number is <1024 or >65535||
           challenge.Length!=32||!challenge.All(char.IsAsciiHexDigitLower))throw new InvalidDataException();
        idleTest=waitingFocus=true;
        await WaitForTest(()=>foreground&&HasWindowFocus&&home.IsShown);
        waitingFocus=false;
        address.Text="127.0.0.1";port.Text=number.ToString();
        bool Notice(string expected)=>(status.Text??"").Contains(expected,StringComparison.Ordinal);
        void Restricted(){
            CheckIdle();
            RequireTest(!hostInput&&!disconnect.Enabled&&!pluginStart.Enabled&&!refreshFiles.Enabled&&!uploadFiles.Enabled&&
                !clipboardSupported&&!audio.Enabled&&string.IsNullOrEmpty(token.Text)&&fileHome.Visibility==ViewStates.Gone);
        }
        async Task<long> Request(string progress){
            CheckIdle();RequireTest(home.IsShown&&connect.Enabled&&address.Enabled&&port.Enabled);
            token.Text=challenge;long since=Environment.TickCount64;
            CardPress(home,"连接音频与控制");
            await WaitForTest(()=>connecting&&cancelConnect.IsShown&&Notice(progress));
            Restricted();RequireTest(!connect.Enabled&&!address.Enabled&&!port.Enabled&&session?.Ready==false);
            return since;
        }
        async Task Closed(string reason,int timeout=8000){
            await WaitForTest(()=>!connecting&&!disconnecting&&session==null&&connect.Enabled,timeout);
            Restricted();
            RequireTest(!cancelConnect.IsShown&&badge.Text=="未连接"&&Notice(reason)&&
                string.IsNullOrEmpty(assistanceStatus.Text)&&string.IsNullOrEmpty(controllerStatus.Text));
        }
        async Task ExpectTimeout(string name,string progress,string expected,int minimum){
            Record("assist "+name);
            long since=await Request(progress);
            await Closed(expected,minimum+8000);
            long elapsed=Environment.TickCount64-since;
            RequireTest(elapsed>=minimum-450);
            Record("assist "+name+"ms "+elapsed);
        }
        await ExpectTimeout("port","正在建立插件连接","连接插件端口超时",10000);
        await ExpectTimeout("auth","正在等待认证","等待插件认证结果超时",8000);

        const string pending="等待宿主同意";
        await Request(pending);Record("assist cancel");CardPress(home,"取消连接");
        await Closed("已取消连接");
        // 等待上一申请被宿主清除，由脚本在下一次认证前核对，避免仅在本地取消。
        await Request(pending);Record("assist deny");await Closed("宿主拒绝");
        await ExpectTimeout("wait",pending,"协助确认超时",30000);
        await Request(pending);Record("assist allow");
        await WaitForTest(()=>!connecting&&session?.Ready==true&&workspace.IsShown&&disconnect.Enabled);
        RequireTest(hostInput&&!uploadFiles.Enabled&&refreshFiles.Enabled&&!clipboardSupported&&!audio.Enabled&&
            !pluginStart.Enabled&&controllerStatus.Text=="当前插件控制者 1 人"&&
            (assistanceStatus.Text??"").Contains("宿主已同意本次协助")&&string.IsNullOrEmpty(token.Text));
        Record("assist approved");
        await Closed("连接结束",14000);
        if(!tools.IsShown)CardPress(workspace,"控制中心");
        CardPress(tools,"返回设备");
        Record("assist offline");
        token.Text=challenge;CardPress(home,"连接音频与控制");
        await Closed("宿主未开启协助");
    }
}
#endif
