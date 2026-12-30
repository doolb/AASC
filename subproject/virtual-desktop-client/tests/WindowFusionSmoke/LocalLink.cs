using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Reflection;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using VirtualDesktopClient;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

internal static partial class FusionSmoke
{
    // 必须显式传入本机网卡的私网地址。只对该地址的标准插件端口使用测试进程给出的本地凭据。
    // 不从目录、地址建议或历史记录取得凭据，也不将凭据写进参数、结果和设备库。
    private static async Task TestLocalLinkAsync(NativeVideoWindow window,ListBox list,string host,string root)
    {
        LocalEndpoint lan=LocalEndpoint.Parse(Environment.GetEnvironmentVariable("VD_TEST_UNIFIED_ADDRESS"),38960);
        string credential=Environment.GetEnvironmentVariable("VD_TEST_UNIFIED_CREDENTIAL")??"";
        Environment.SetEnvironmentVariable("VD_TEST_UNIFIED_CREDENTIAL",null);
        Check(credential.Length>0 && NetworkInterface.GetAllNetworkInterfaces().Any(n=>
            n.GetIPProperties().UnicastAddresses.Any(a=>a.Address.Equals(IPAddress.Parse(lan.Address)))),
            "本地验证只使用运行测试的这台电脑");
        T Read<T>(string key)=>(T)(typeof(NativeVideoWindow).GetField(key,BindingFlags.Instance|
            BindingFlags.Public|BindingFlags.NonPublic)??throw new MissingFieldException(key)).GetValue(window)!;
        static IEnumerable<FrameworkElement> Controls(DependencyObject node)
        {
            if(node is FrameworkElement control)yield return control;
            foreach(object child in LogicalTreeHelper.GetChildren(node))
                if(child is DependencyObject nested)
                    foreach(FrameworkElement item in Controls(nested))yield return item;
        }
        IEnumerable<FrameworkElement> Card()=>Controls(list.Items.OfType<ListBoxItem>()
            .Single(i=>i.Tag is RelayDevice device && device.Id==host));
        T Widget<T>(string id) where T:FrameworkElement=>Card().OfType<T>().Single(c=>AutomationProperties.GetAutomationId(c)==id);
        static void Click(Button button)
        {
            if(!button.IsEnabled)throw new InvalidOperationException("按钮不可用");
            button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        }
        void Associate(int port)
        {
            Click(Card().OfType<Button>().Single(b=>Equals(b.Content,"更多")));
            Widget<TextBox>("linkAddress").Text=lan.Address;
            Widget<TextBox>("linkPort").Text=port.ToString();
            Widget<ComboBox>("linkMethod").SelectedIndex=0;
            Click(Widget<Button>("confirmLocal"));
            var links=new DeviceLinks(Path.Combine(root,"device-links.json"));
            links.Load();
            Check(links.Find(Read<string>("linkScope"),host) is {Confirmed:true} saved &&
                saved.Endpoint==new LocalEndpoint(lan.Address,port),"卡片已关联，重新读取后地址一致");
        }
        async Task Disconnect()
        {
            Click(Read<Button>("DisconnectButton"));
            await Until(()=>!Read<bool>("disconnecting") && Read<ClientNavigation>("pages").Current==ClientPage.Devices,
                "释放会话并返回统一设备页",15000);
        }
        Associate(lan.Port);
        Check(list.Items.Count==1 && Widget<Button>("forcePublicOffice").IsEnabled,"同一台电脑只显示一张卡，保留公网办公");
        Read<TextBox>("Address").Text=lan.Address;
        Read<TextBox>("Port").Text=lan.Port.ToString();
        Read<PasswordBox>("Token").Password=credential;
        Click(Widget<Button>("publicOfficeHost"));
        await Until(()=>Read<PluginRemoteSession?>("session") is { IsPublicOffice:false,ControlPath:"WebSocket" } &&
            Read<bool>("localOfficeActive") && Read<NativePlayback?>("playback") is { IsOffice:true,Frames:>0 },
            "办公从同一卡片优先使用本地插件并收到画面",30000);
        Check(Read<PasswordBox>("Token").Password.Length==0 && new[]{"device.json","devices.json","device-links.json"}
            .All(name=>!File.ReadAllText(Path.Combine(root,name)).Contains(credential,StringComparison.Ordinal)),
            "凭据未落盘，令牌框已清空");
        await Disconnect();

        // 只有明确提供本机 Streamer 账号时检查原协议。不要将凭据框中的插件令牌当成账号。
        if(Environment.GetEnvironmentVariable("VD_TEST_UNIFIED_ORIGINAL") is {Length:>0} account)
        {
            Environment.SetEnvironmentVariable("VD_TEST_UNIFIED_ORIGINAL",null);
            Read<TextBox>("Account").Text=account;
            Click(Widget<Button>("publicConnectHost"));
            await Until(()=>Read<RemoteSession?>("session") is DirectRemoteSession {PreferLocal:true} &&
                Read<NativePlayback?>("playback") is {Frames:>0},"办公结束后普通连接仍优先使用本地原协议，已收到画面",40000);
            var ports=IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpConnections()
                .Where(x=>x.State==TcpState.Established && x.RemoteEndPoint.Address.MapToIPv4().ToString()==lan.Address)
                .Select(x=>x.RemoteEndPoint.Port).ToHashSet();
            Check(new[]{38810,38820,38830,38840}.All(ports.Contains),"原协议四通道已建立");
            await Disconnect();
        }
        // 为隔离测试选择本机未监听的端口，不向该端口提供任何凭据。
        int unused=Enumerable.Range(39876,16).Except(IPGlobalProperties.GetIPGlobalProperties()
            .GetActiveTcpListeners().Select(x=>x.Port)).First();
        Associate(unused);
        Click(Widget<Button>("publicOfficeHost"));
        await Until(()=>Read<PluginRemoteSession?>("session") is {IsPublicOffice:true,ControlPath:"QUIC"} &&
            Read<NativePlayback?>("playback") is {IsOffice:true,Frames:>0},"本地端口不可达，回退到已授权公网办公并收到画面",70000);
        await Disconnect();
        Click(Card().OfType<Button>().Single(b=>Equals(b.Content,"更多")));
        Click(Widget<Button>("unlinkLocal"));
        Check(list.Items.OfType<ListBoxItem>().Count(i=>i.Tag is RelayDevice)==1 &&
            list.Items.OfType<ListBoxItem>().Count(i=>i.Tag is SavedDevice)==2,"取消关联保留独立记录，不删除公网身份");
    }
}
