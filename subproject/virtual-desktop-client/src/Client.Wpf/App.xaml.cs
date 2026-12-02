using System.Windows;
using System.IO;
namespace VirtualDesktopClient;
public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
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
