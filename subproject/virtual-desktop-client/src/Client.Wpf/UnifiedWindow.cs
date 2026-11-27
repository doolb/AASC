using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

// 仅本地打包页面具有平台桥接权限；远端插件内容不能调用本机能力。
public sealed class UnifiedWindow : Window
{
    private readonly WebView2 web = new();
    private readonly DispatcherTimer poll = new() { Interval=TimeSpan.FromMilliseconds(25) };
    private long rumbleUntil;
    private string previous = "";
    private bool disposed;
    public UnifiedWindow()
    {
        Title="Virtual Desktop 统一客户端";Width=1100;Height=850;Content=web;
        Loaded+=async (_,_)=>await InitializeAsync();
        Deactivated+=(_,_)=>{GamepadInput.Vibrate(0,0);rumbleUntil=0;};
        Closed+=(_,_)=>{disposed=true;poll.Stop();GamepadInput.Vibrate(0,0);web.Dispose();};
    }
    private async Task InitializeAsync()
    {
        try {
            string folder=Path.Combine(AppContext.BaseDirectory,"web");
            string data=Directory.Exists(@"D:\AASC-Tools")?@"D:\AASC-Tools\ClientWebView":Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClientWebView");
            string? runtime=Environment.GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER");
            if(!string.IsNullOrEmpty(runtime)&&!File.Exists(Path.Combine(runtime,"msedgewebview2.exe")))throw new DirectoryNotFoundException("指定的 WebView2 运行时目录无效");
            var environment=await CoreWebView2Environment.CreateAsync(runtime,data);
            await web.EnsureCoreWebView2Async(environment);
            web.CoreWebView2.SetVirtualHostNameToFolderMapping("aasc.local",folder,CoreWebView2HostResourceAccessKind.DenyCors);
            web.CoreWebView2.NavigationStarting+=(_,e)=>{if(!e.Uri.StartsWith("http://aasc.local/",StringComparison.Ordinal))e.Cancel=true;};
            web.CoreWebView2.NewWindowRequested+=(_,e)=>e.Handled=true;
            web.CoreWebView2.WebMessageReceived+=HandleMessage;
            web.Source=new Uri("http://aasc.local/index.html");
            poll.Tick+=(_,_)=>Poll();poll.Start();
        } catch(Exception ex) {
            try { string log=Directory.Exists(@"D:\AASC-Tools")?@"D:\AASC-Tools\ClientWebView":Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClientWebView");Directory.CreateDirectory(log);File.WriteAllText(Path.Combine(log,"startup-error.log"),"runtime="+Environment.GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER")+Environment.NewLine+ex); }catch(Exception){}
            Content=new System.Windows.Controls.TextBlock{Text="统一入口启动失败："+ex.Message+"。请安装 WebView2 Runtime。",TextWrapping=TextWrapping.Wrap,Margin=new Thickness(24)}; }
    }
    private void Post(object value)
    {
        if(disposed||web.CoreWebView2==null)return;
        web.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(value));
    }
    private async void HandleMessage(object? sender,CoreWebView2WebMessageReceivedEventArgs e)
    {
        if(!e.Source.StartsWith("http://aasc.local/",StringComparison.Ordinal))return;
        try {
            if(e.WebMessageAsJson.Length>1024*1024)throw new ArgumentException("平台消息过大");
            using var document=JsonDocument.Parse(e.WebMessageAsJson);var message=document.RootElement;
            switch(message.GetProperty("type").GetString()) {
                case "wake": await WakeOnLan.SendAsync(message.GetProperty("mac").GetString()!);Post(new{type="status",text="唤醒包已发送"});break;
                case "native.video":
                    var address=message.GetProperty("address").GetString()??"";
                    int port=message.TryGetProperty("port",out var configuredPort)?configuredPort.GetInt32():38960;
                    string token=message.TryGetProperty("token",out var suppliedToken)?suppliedToken.GetString()??"":"";
                    var player=new NativeVideoWindow(address,port,token,automatic:token.Length>0||address=="127.0.0.1");
                    player.Closed+=(_,_)=>Post(new{type="native.video.state",active=false});
                    Post(new{type="native.video.state",active=true});player.Show();break;
                case "rumble":
                    float left=message.GetProperty("left").GetSingle(),right=message.GetProperty("right").GetSingle();
                    if(!float.IsFinite(left)||!float.IsFinite(right)||left<0||left>1||right<0||right>1)throw new ArgumentException("振动幅度无效");
                    if(IsActive){GamepadInput.Vibrate(left,right);rumbleUntil=Environment.TickCount64+150;}break;
                default:throw new ArgumentException("未知平台消息");
            }
        }catch(Exception ex){Post(new{type="status",text=ex.Message});}
    }
    private void Poll()
    {
        if(rumbleUntil>0&&Environment.TickCount64>=rumbleUntil){GamepadInput.Vibrate(0,0);rumbleUntil=0;}
        if(!IsActive){previous="";return;}
        object value;
        if(GamepadInput.TryRead(out var state)) {
            var p=state.Pad;value=new{type="gamepad",state=new{buttons=p.Buttons,leftTrigger=p.LeftTrigger,rightTrigger=p.RightTrigger,leftX=p.LeftX,leftY=p.LeftY,rightX=p.RightX,rightY=p.RightY}};
        }else value=new{type="gamepad",state=new{buttons=0,leftTrigger=0,rightTrigger=0,leftX=0,leftY=0,rightX=0,rightY=0}};
        string serialized=JsonSerializer.Serialize(value);if(serialized==previous)return;previous=serialized;Post(value);
    }
}
