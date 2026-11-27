using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private sealed record WindowsPreferences(bool Dark=false,double Zoom=1,bool RelativeMouse=false,int Slot=0);
    private readonly string windowsPreferences=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","windows.json");
    private bool darkTheme,windowsToolsReady;
    private double uiZoom=1;
    private int virtualLt,virtualRt;
    private readonly Dictionary<string,(TextBlock Value,ProgressBar Bar,TextBlock Detail)> metricCards=[];
    private void InitializeWindowsTools()
    {
        foreach((string key,string label) in new[]{("cpu","CPU 占用"),("memory","物理内存"),("gpu","GPU 占用"),("vram","显存占用")}){
            TextBlock value=new(){Text="--",FontSize=22};ProgressBar bar=new(){Minimum=0,Maximum=100,Height=5,Margin=new Thickness(0,8,0,8)};TextBlock detail=new(){Text="等待数据",FontSize=12};
            StackPanel panel=new();panel.Children.Add(new TextBlock{Text=label});panel.Children.Add(value);panel.Children.Add(bar);panel.Children.Add(detail);
            Border card=new(){Child=panel,Padding=new Thickness(12),Margin=new Thickness(0,4,0,4),CornerRadius=new CornerRadius(9)};card.SetResourceReference(Border.BackgroundProperty,"ColorE8F2FF");MetricCards.Children.Add(card);metricCards[key]=(value,bar,detail);
        }
        try{if(File.Exists(windowsPreferences)){WindowsPreferences? settings=JsonSerializer.Deserialize<WindowsPreferences>(File.ReadAllText(windowsPreferences));if(settings!=null){darkTheme=settings.Dark;uiZoom=double.IsFinite(settings.Zoom)?Math.Clamp(settings.Zoom,0.75,1.5):1;relativeMouse=settings.RelativeMouse;GamepadInput.Slot=(uint)Math.Clamp(settings.Slot,0,3);}}}
        catch(Exception){SetStatus("Windows 偏好读取失败，使用默认设置");}
        GamepadSlot.SelectedIndex=(int)GamepadInput.Slot;RelativeMode.IsChecked=relativeMouse;AbsoluteMode.IsChecked=!relativeMouse;ApplyTheme();ApplyZoom();windowsToolsReady=true;
        TouchPad.LostKeyboardFocus+=(_,_)=>ReleaseInput();
        AddLog("客户端就绪；F1 查看操作帮助");
    }
    private void SaveWindowsPreferences()
    {
        try{Directory.CreateDirectory(Path.GetDirectoryName(windowsPreferences)!);File.WriteAllText(windowsPreferences,JsonSerializer.Serialize(new WindowsPreferences(darkTheme,uiZoom,relativeMouse,(int)GamepadInput.Slot)));}
        catch(Exception){SetStatus("无法保存 Windows 偏好");}
    }
    private void SaveMacClick(object sender,RoutedEventArgs e)
    {
        string normalized=new(Mac.Text.Where(Uri.IsHexDigit).ToArray());
        if(Mac.Text.Length>0&&(normalized.Length!=12||Mac.Text.Any(c=>!Uri.IsHexDigit(c)&&c!=':'&&c!='-'&&c!=' '))){SetStatus("请填写 12 位十六进制 MAC 地址");return;}
        if(normalized.Length==12)Mac.Text=string.Join(":",Enumerable.Range(0,6).Select(index=>normalized.Substring(index*2,2))).ToUpperInvariant();
        if(!int.TryParse(Port.Text,out int port)||port<1||port>65535){SetStatus("端口无效，未保存设备");return;}
        if(SaveDevice())SetStatus("设备地址和 MAC 已保存");
    }
    private void ThemeClick(object sender,RoutedEventArgs e){darkTheme=!darkTheme;ApplyTheme();SaveWindowsPreferences();}
    private void ApplyTheme()
    {
        Dictionary<string,string> dark=new(){["F0F4F7"]="#111827",["White"]="#1F2937",["18243B"]="#E5E7EB",["66758C"]="#B6C2D2",["6D7A90"]="#B6C2D2",["DCE3EC"]="#41516A",["E2E8F0"]="#41516A",["E8F2FF"]="#253B58"};
        foreach(string key in new[]{"F0F4F7","White","18243B","66758C","6D7A90","DCE3EC","E2E8F0","E8F2FF"})Resources["Color"+key]=new SolidColorBrush((Color)ColorConverter.ConvertFromString(darkTheme?dark[key]:key=="White"?"White":"#"+key));
        ThemeButton.Content=darkTheme?"亮色主题":"深色主题";
    }
    private void SetZoom(double value){uiZoom=Math.Clamp(value,0.75,1.5);ApplyZoom();SaveWindowsPreferences();}
    private void ApplyZoom()
    {
        // 只缩放原生工具与首页，视频仍按客户区物理像素呈现和映射。
        HomePanel.LayoutTransform=new ScaleTransform(uiZoom,uiZoom);Drawer.LayoutTransform=new ScaleTransform(uiZoom,uiZoom);
        DrawerColumn.Width=new GridLength(drawerOpen?Math.Min(320*uiZoom,Math.Max(240,ActualWidth*0.5)):0);ZoomLabel.Content=$"{uiZoom:P0}";
    }
    private void ZoomOutClick(object sender,RoutedEventArgs e)=>SetZoom(uiZoom-0.1);
    private void ZoomInClick(object sender,RoutedEventArgs e)=>SetZoom(uiZoom+0.1);
    private void ZoomResetClick(object sender,RoutedEventArgs e)=>SetZoom(1);
    private void SetStatus(string text){Status.Text=text;AddLog(text);}
    private void AddLog(string text)
    {
        // 只记录本地操作状态，禁止把认证消息、密码框内容或原始协议包写入日志。
        if(ConnectionLog==null)return;
        ConnectionLog.Items.Add($"{DateTime.Now:HH:mm:ss} {text}");while(ConnectionLog.Items.Count>150)ConnectionLog.Items.RemoveAt(0);
        ConnectionLog.ScrollIntoView(ConnectionLog.Items[^1]);
    }
    private void UpdateTelemetry(JsonElement message)
    {
        using JsonDocument document=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}");JsonElement data=document.RootElement;
        double? Number(string key)=>data.TryGetProperty(key,out JsonElement item)&&item.ValueKind==JsonValueKind.Number&&item.TryGetDouble(out double value)&&double.IsFinite(value)?value:null;
        string Text(string key)=>data.TryGetProperty(key,out JsonElement item)&&item.ValueKind==JsonValueKind.String?item.GetString()??"--":"--";
        string Format(double? value,string suffix)=>value.HasValue?$"{value:F1}{suffix}":"--";
        double? Ratio(string used,string total)=>Number(total)>0?Number(used)*100/Number(total):null;
        void Card(string key,double? percent,string detail){(TextBlock value,ProgressBar bar,TextBlock description)=metricCards[key];value.Text=Format(percent," %");bar.Value=Math.Clamp(percent??0,0,100);description.Text=detail;}
        string Memory(string prefix)=>$"{Format(Number(prefix+"UsedBytes")/1073741824," GiB")} / {Format(Number(prefix+"TotalBytes")/1073741824," GiB")}";
        Card("cpu",Number("cpuPercent"),"功耗 "+Format(Number("cpuPowerWatts")," W"));
        Card("memory",Ratio("memoryUsedBytes","memoryTotalBytes"),Memory("memory"));
        Card("gpu",Number("gpuPercent"),Text("gpuName")+" · "+Format(Number("gpuPowerWatts")," W"));
        Card("vram",Ratio("gpuMemoryUsedBytes","gpuMemoryTotalBytes"),Memory("gpuMemory"));
        HostMetrics.Text=$"CPU {Format(Number("cpuPercent")," %")} · 前台 {Text("foregroundApp")}\n{Format(Number("foregroundFps")," FPS")} · {Text("fpsStatus")}";
    }
    private void GamepadSlotChanged(object sender,SelectionChangedEventArgs e)
    {
        if(GamepadSlot.SelectedIndex<0)return;
        ReleaseInput();GamepadInput.Slot=(uint)GamepadSlot.SelectedIndex;if(windowsToolsReady)SaveWindowsPreferences();
    }
    private void TriggerChanged(object sender,RoutedPropertyChangedEventArgs<double> e)
    {
        if(LeftTrigger==null||RightTrigger==null)return;
        virtualLt=(int)LeftTrigger.Value;virtualRt=(int)RightTrigger.Value;SendVirtualPad();
    }
}
