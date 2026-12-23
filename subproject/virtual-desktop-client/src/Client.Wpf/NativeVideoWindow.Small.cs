using System.Windows;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private sealed record WindowSnapshot(Rect Position,WindowState State,WindowStyle Style,
        double MinW,double MinH,bool Pinned,bool Tools,Thickness Padding);
    private WindowSnapshot? previousWindow;
    private bool SmallWindow=>previousWindow!=null;

    private void SmallWindowClick(object sender,RoutedEventArgs e)
    {
        if(SmallWindow){RestoreWindow();return;}
        if(playback==null||Interlocked.Read(ref playback.Frames)<1||enhancementView!=null||mappingPanel?.IsEditing==true){
            TransportStatus.Text="请等待画面就绪，并先退出增强窗口和映射编辑";return;
        }
        annotations?.Leave();ReleaseInput();clipboardEpoch++;clipboardImages.Reset();pendingClipboardPullId=null;
        // 保留播放器及原来的子窗口，不重新创建解码器和键鼠钩子。
        var position=WindowState==WindowState.Normal?new Rect(Left,Top,ActualWidth,ActualHeight):RestoreBounds;
        previousWindow=new WindowSnapshot(position,WindowState,WindowStyle,MinWidth,MinHeight,Topmost,drawerOpen,WindowContent.Margin);
        SetDrawer(false);Metrics.Visibility=Visibility.Collapsed;
        WindowState=WindowState.Normal;WindowStyle=WindowStyle.SingleBorderWindow;
        WindowContent.Margin=new Thickness(4);MinWidth=280;MinHeight=220;
        Width=496;Height=360;Topmost=true;
        ToolEntry.Content="还原窗口 · 小窗仅观看";
        syncSessionHandle?.Invoke();
    }
    private void RestoreWindow()
    {
        var snapshot=previousWindow;
        if(snapshot==null)return;
        ReleaseInput();clipboardEpoch++;clipboardImages.Reset();pendingClipboardPullId=null;previousWindow=null;
        ToolEntry.Content="控制中心";
        Metrics.Visibility=Visibility.Visible;
        WindowContent.Margin=snapshot.Padding;
        WindowState=WindowState.Normal;WindowStyle=snapshot.Style;
        Topmost=snapshot.Pinned;MinWidth=snapshot.MinW;MinHeight=snapshot.MinH;
        if(!snapshot.Position.IsEmpty){
            Left=snapshot.Position.Left;Top=snapshot.Position.Top;
            Width=snapshot.Position.Width;Height=snapshot.Position.Height;
        }
        WindowState=snapshot.State;SetDrawer(snapshot.Tools);syncSessionHandle?.Invoke();
    }
}
