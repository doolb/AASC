using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private readonly DesktopDisplays desktopDisplays = new();
    private readonly WrapPanel desktopPanel = new() { Visibility = Visibility.Collapsed };
    private readonly ComboBox desktopPicker = new() { MinWidth = 180, Margin = new Thickness(4) };
    private readonly Button applyDesktop = new() { Content = "切换屏幕" };

    private void InitializeDesktopDisplays()
    {
        desktopPanel.Children.Add(desktopPicker);
        desktopPanel.Children.Add(applyDesktop);
        MediaTools.Children.Insert(1, desktopPanel);
        applyDesktop.Click += async (_, _) =>
        {
            if (session is not PluginRemoteSession { Standalone: true } current) return;
            applyDesktop.IsEnabled = false;
            ReleaseInput();
            try
            {
                await desktopDisplays.ChangeAsync(desktopPicker.SelectedIndex, current.SendAsync);
                if (session != current) return;
                if (playback != null)
                {
                    await current.StopMediaAsync();
                    if (session != current) return;
                    await StopPlaybackAsync();
                    if (session == current) await StartVideoAsync();
                }
                if (session == current) SetStatus("屏幕选择已保存");
            }
            catch (Exception error) { if (session == current) SetStatus("切换屏幕失败，" + error.Message); }
            finally { if (session == current) RenderDesktopDisplays(); }
        };
    }

    private void BindDesktopDisplays(JsonElement ready)
    {
        desktopDisplays.Bind(ready);
        desktopPicker.ItemsSource = desktopDisplays.Labels;
        desktopPanel.Visibility = desktopDisplays.CanSelect ? Visibility.Visible : Visibility.Collapsed;
        bool standalone = session is PluginRemoteSession { Standalone: true } && ready.ValueKind == JsonValueKind.Object;
        JsonElement caps = standalone && session!.Capabilities.ValueKind == JsonValueKind.Object ? session.Capabilities : ready;
        PointerTouchMode.IsEnabled = PointerMouseMode.IsEnabled = !standalone || ClientUi.Capability(caps, "pointerTouch");
        EncodingSource.IsEnabled = !standalone;
        TransportChoice.IsEnabled = !standalone || ClientUi.Capability(caps, "webrtc");
        NativeEncoderFields.Visibility = NativeEncoderStatus.Visibility = standalone ? Visibility.Collapsed : Visibility.Visible;
        EncodingSource.Visibility = EncodingSourceHint.Visibility = standalone ? Visibility.Collapsed : Visibility.Visible;
        EncodingResolutionHint.Text = standalone ? "编码分辨率（保持比例）" : "编码分辨率（仅 Compute，保持比例）";
        if (standalone)
        {
            RouteNote.Text = "独立桌面通过 WebRTC 隧道传输，编码器由宿主选择";
            ApplyRoute.IsEnabled = false;
            if (session is PluginRemoteSession { DesktopSwitch: { } next, DesktopTunnel: { } tunnel })
            {
                TunnelRoute.Visibility = Visibility.Visible;
                TunnelRouteNote.Text = "画面和控制共用 · " + tunnel.PathLabel;
                SwitchTunnel.Content = next.Button;
            }
        }
        RenderDesktopDisplays();
    }

    private void RenderDesktopDisplays()
    {
        desktopPicker.SelectedIndex = desktopDisplays.Selected;
        applyDesktop.IsEnabled = desktopPicker.IsEnabled = desktopDisplays.CanSelect && !desktopDisplays.Busy;
    }
}
