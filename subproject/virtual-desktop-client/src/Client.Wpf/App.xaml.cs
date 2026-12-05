using System.Windows;
using System.IO;
namespace VirtualDesktopClient;
public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        if(e.Args.Length==4&&e.Args[0]=="--lossless-bridge") {
            // 与原 WPF 前端一致，先建立隐藏窗口以完成 OLE/Dispatcher 窗口环境，再初始化原生库。
            var anchor=new Window{Width=1,Height=1,Left=-32000,Top=-32000,ShowActivated=false,ShowInTaskbar=false,WindowStyle=WindowStyle.None};anchor.Show();anchor.Hide();
            Shutdown(VirtualDesktopClient.Enhancement.BridgeHost.Run(e.Args[1],long.Parse(e.Args[2]),int.Parse(e.Args[3])));return;
        }
        if(e.Args.Length==5&&e.Args[0]=="--enhancement-probe") {
            new EnhancementProbeWindow(e.Args[1],e.Args[2],e.Args[3],int.Parse(e.Args[4])).Show();return;
        }
        if(e.Args.Length==5&&e.Args[0]=="--enhancement-client-probe") {
            var window=new NativeVideoWindow();window.Loaded+=async(_,_)=>await window.RunLocalEnhancementProbe(e.Args[1],e.Args[2],e.Args[3],int.Parse(e.Args[4]));window.Show();return;
        }
        if(e.Args.Length==5&&e.Args[0]=="--inwindow-fg-probe") {
            var window=new NativeVideoWindow();window.Loaded+=async(_,_)=>await window.RunInWindowFrameGenerationProbe(e.Args[1],e.Args[2],e.Args[3],int.Parse(e.Args[4]));window.Show();return;
        }
        if(e.Args.Length==6&&e.Args[0]=="--inwindow-enhancement-probe") {
            var window=new NativeVideoWindow();window.Loaded+=async(_,_)=>await window.RunInWindowFrameGenerationProbe(e.Args[1],e.Args[2],e.Args[3],int.Parse(e.Args[4]),e.Args[5]);window.Show();return;
        }
        // 实机回归使用私有令牌文件；命令行和报告均不接收或输出令牌原文。
        if(e.Args.Length==5&&e.Args[0]=="--native-test") {
            new NativeVideoWindow(e.Args[1],int.Parse(e.Args[2]),File.ReadAllText(e.Args[3]),true,e.Args[4]).Show();return;
        }
        if(e.Args.Length==4&&e.Args[0]=="--direct-test") {
            new NativeVideoWindow(e.Args[1],38960,"",true,e.Args[3],e.Args[2]).Show();return;
        }
        if(e.Args.Length==3&&e.Args[0]=="--direct") {
            new NativeVideoWindow(e.Args[1],38960,"",false,null,e.Args[2]).Show();return;
        }
        if(e.Args.Length>0&&e.Args[0]=="--native") { new NativeVideoWindow().Show();return; }
        new UnifiedWindow().Show();
    }
}
