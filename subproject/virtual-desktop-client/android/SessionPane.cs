using Android.App;
using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;
using Configuration = Android.Content.Res.Configuration;
using ScreenOrientation = Android.Content.Res.Orientation;

namespace VirtualDesktopClient.Android;

/// <summary>插件和原生视频共享一个稳定的画面父节点。旋转时只重排兄弟视图，不拆卸 Surface。</summary>
internal sealed class SessionPane
{
    private readonly NativeUi ui;
    private readonly LinearLayout dock, heading;
    private readonly ScrollView scroll;
    private Configuration configuration;

    internal LinearLayout Root { get; }
    internal FrameLayout Picture { get; }
    internal LinearLayout Body { get; }
    internal TextView Summary { get; }
    internal Button Toggle { get; }
    internal bool Expanded { get; private set; } = true;
    internal bool Landscape => configuration.Orientation == ScreenOrientation.Landscape;

    internal SessionPane(Activity owner, NativeUi ui)
    {
        this.ui = ui;
        configuration = owner.Resources!.Configuration!;
        Root = ui.Column();
        Root.SetBackgroundColor(Color.Black);
        Picture = new FrameLayout(owner);
        Picture.SetBackgroundColor(Color.Black);
        Root.AddView(Picture);
        dock = ui.Column();
        Root.AddView(dock);

        heading = ui.Row();
        heading.SetGravity(GravityFlags.Center);
        Summary = ui.Text("", 12, "#52637C");
        Summary.SetMaxLines(2);
        Summary.SetPadding(ui.Dp(12), 0, ui.Dp(8), 0);
        heading.AddView(Summary, new LinearLayout.LayoutParams(0, -2, 1));
        Toggle = ui.Button("控制中心", () => { });
        Toggle.SetMinimumWidth(0);
        Toggle.SetMinWidth(0);
        Toggle.SetPadding(ui.Dp(4), 0, ui.Dp(4), 0);
        heading.AddView(Toggle);
        dock.AddView(heading);

        scroll = new ScrollView(owner) { FillViewport = true };
        Body = ui.Column();
        scroll.AddView(Body);
        dock.AddView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        Layout(configuration);
    }

    internal void Show(bool expanded, bool resetScroll = false)
    {
        Expanded = expanded;
        Layout(configuration);
        if (resetScroll) scroll.ScrollTo(0, 0);
    }

    internal void Layout(Configuration next)
    {
        configuration = next;
        bool horizontal = Landscape;
        bool compact = horizontal && !Expanded;
        Root.Orientation = horizontal ? Orientation.Horizontal : Orientation.Vertical;
        Picture.LayoutParameters = horizontal ? new LinearLayout.LayoutParams(0, -1, 1) : new LinearLayout.LayoutParams(-1, 0, 1);
        // 横屏收起后，只有右侧窄按钮可见。展开工具依然与视频等高，短屏上的工具可独立滚动。
        int panelWidth = Math.Min(344, (int)(next.ScreenWidthDp * 0.52));
        int panelHeight = Math.Min(350, (int)(next.ScreenHeightDp * 0.5));
        dock.LayoutParameters = horizontal
            ? new LinearLayout.LayoutParams(ui.Dp(compact ? 48 : panelWidth), -1)
            : new LinearLayout.LayoutParams(-1, Expanded ? ui.Dp(panelHeight) : -2);
        dock.SetBackgroundColor(Color.ParseColor(compact ? "#101620" : ClientUi.Background));
        heading.LayoutParameters = new LinearLayout.LayoutParams(-1, compact ? -1 : -2);
        Summary.Visibility = compact ? ViewStates.Gone : ViewStates.Visible;
        Toggle.Text = compact ? "☰" : Expanded ? "收起" : "控制中心";
        Toggle.ContentDescription = Expanded ? "收起控制中心" : "控制中心";
        Toggle.LayoutParameters = new LinearLayout.LayoutParams(ui.Dp(compact ? 44 : 88), ui.Dp(48));
        scroll.Visibility = Expanded ? ViewStates.Visible : ViewStates.Gone;
    }
}
