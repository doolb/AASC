using System.Windows;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient;

internal partial class NativeCertificateWindow : Window
{
    internal RdpDecision Decision {get;private set;}
    internal NativeCertificateWindow(Window owner,RdpCertificate problem)
    {
        InitializeComponent();
        Owner=owner;
        Details.Text=problem.Details;
        Loaded+=(_,_)=>Cancel.Focus();
    }
    private void OnceClick(object sender,RoutedEventArgs e){Decision=RdpDecision.Once;Close();}
    private void RememberClick(object sender,RoutedEventArgs e){Decision=RdpDecision.Remember;Close();}
    private void CancelClick(object sender,RoutedEventArgs e)=>Close();
}

public partial class NativeVideoWindow
{
    private Task<RdpDecision> ConfirmNativeCertificate(RdpCertificate problem,CancellationToken token)
    {
        return Dispatcher.InvokeAsync(()=>{
            if(closed || !IsVisible || token.IsCancellationRequested)return RdpDecision.Cancel;
            var prompt=new NativeCertificateWindow(this,problem);
            // 网络中止时不能留下可以点击的旧弹窗。回调仅投递关闭，不与 UI 互相等待。
            using var canceled=token.Register(()=>Dispatcher.InvokeAsync(()=>{if(prompt.IsVisible)prompt.Close();}));
            if(!token.IsCancellationRequested)prompt.ShowDialog();
            return closed || token.IsCancellationRequested?RdpDecision.Cancel:prompt.Decision;
        }).Task;
    }
}
