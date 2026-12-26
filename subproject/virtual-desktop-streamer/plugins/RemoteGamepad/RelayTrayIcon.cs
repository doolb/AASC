using System;
using System.Diagnostics;
using VirtualDesktopClient.Shared;
using System.Threading;
#if NET471
using System.Drawing;
using System.Windows.Forms;
#endif

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>
    /// 宿主机独立系统托盘图标（仅 Windows net471 交互式桌面启用）：
    /// 提供右键「绑定公网 Relay（手机扫码）…」「查看当前公网状态」「打开插件管理网页」，
    /// 不修改原厂 Streamer 托盘菜单，停止或退出时自动销毁不留幽灵图标。
    /// </summary>
    internal sealed class RelayTrayIcon : IDisposable
    {
#if NET471
        private readonly Action onBindRelay;
        private readonly Func<string> getStatus;
        private readonly Action onOpenDashboard;
        private Thread? uiThread;
        private ApplicationContext? appContext;
        private NotifyIcon? notifyIcon;
        private Control? marshalControl;
        private readonly ManualResetEventSlim ready = new ManualResetEventSlim(false);
        private int disposed;

        internal RelayTrayIcon(Action onBindRelay, Func<string> getStatus, Action onOpenDashboard)
        {
            this.onBindRelay = onBindRelay;
            this.getStatus = getStatus;
            this.onOpenDashboard = onOpenDashboard;
        }

        internal void Start()
        {
            if (!Environment.UserInteractive) return;
            if (string.Equals(Environment.GetEnvironmentVariable("VD_DISABLE_TRAY"), "1", StringComparison.Ordinal)) return;
            uiThread = new Thread(RunMessageLoop) { IsBackground = true, Name = "AascRelayTray" };
            uiThread.SetApartmentState(ApartmentState.STA);
            uiThread.Start();
            ready.Wait(3000);
        }

        private void RunMessageLoop()
        {
            ContextMenuStrip? menu = null;
            try
            {
                marshalControl = new Control();
                marshalControl.CreateControl();

                menu = new ContextMenuStrip();
                var bindItem = new ToolStripMenuItem("绑定公网 Relay（手机扫码）…");
                bindItem.Click += (_, _) =>
                {
                    try { onBindRelay(); }
                    catch (Exception ex) { ShowBalloon("公网绑定启动失败", ex.Message, true); }
                };
                var statusItem = new ToolStripMenuItem("查看当前公网状态");
                statusItem.Click += (_, _) =>
                {
                    try { ShowBalloon("AASC 公网状态", getStatus(), false); }
                    catch { }
                };
                var dashItem = new ToolStripMenuItem("打开插件管理网页");
                dashItem.Click += (_, _) =>
                {
                    try { onOpenDashboard(); }
                    catch { }
                };
                var update = new ToolStripMenuItem("发现新版宿主 · 下载 ZIP") { Visible = false };
                update.Click += (_, _) =>
                {
                    try { Process.Start(new ProcessStartInfo(DesktopUpdates.Root + DesktopUpdates.StreamerFile) { UseShellExecute = true }); }
                    catch (Exception) { MessageBox.Show("无法打开默认浏览器"); }
                };
                menu.Items.Add(update);
                menu.Items.Add(bindItem);
                menu.Items.Add(statusItem);
                menu.Items.Add(new ToolStripSeparator());
                menu.Items.Add(dashItem);

                Icon? icon = null;
                try
                {
                    string? exe = Process.GetCurrentProcess().MainModule?.FileName;
                    if (!string.IsNullOrEmpty(exe)) icon = Icon.ExtractAssociatedIcon(exe);
                }
                catch { }

                notifyIcon = new NotifyIcon
                {
                    Text = "AASC 公网助手（右键绑定公网 Relay）",
                    Icon = icon ?? SystemIcons.Application,
                    ContextMenuStrip = menu,
                    Visible = true
                };
                notifyIcon.DoubleClick += (_, _) =>
                {
                    try { onBindRelay(); }
                    catch { }
                };

                // 在托盘消息循环就绪后检查一次，网络故障不阻塞宿主启动。
                using var timer = new System.Windows.Forms.Timer { Interval = 1000 };
                timer.Tick += async (_, _) =>
                {
                    timer.Stop();
                    if (!await DesktopUpdates.CheckAsync(streamer: true) || update.IsDisposed || notifyIcon == null) return;
                    update.Visible = true;
                    notifyIcon.ShowBalloonTip(5000, "发现新版宿主", "右键托盘图标下载升级包", ToolTipIcon.Info);
                };
                timer.Start();
                appContext = new ApplicationContext();
                ready.Set();
                Application.Run(appContext);
            }
            catch
            {
                ready.Set();
            }
            finally
            {
                try { if (notifyIcon != null) { notifyIcon.Visible = false; notifyIcon.Dispose(); } } catch { }
                try { menu?.Dispose(); } catch { }
                try { marshalControl?.Dispose(); } catch { }
                notifyIcon = null;
                marshalControl = null;
                appContext = null;
            }
        }

        internal void ShowBalloon(string title, string text, bool isError)
        {
            if (Volatile.Read(ref disposed) != 0) return;
            var ctrl = marshalControl;
            if (ctrl == null || !ctrl.IsHandleCreated) return;
            try
            {
                ctrl.BeginInvoke((Action)(() =>
                {
                    try
                    {
                        notifyIcon?.ShowBalloonTip(5000, title, text, isError ? ToolTipIcon.Warning : ToolTipIcon.Info);
                    }
                    catch { }
                }));
            }
            catch { }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            var ctrl = marshalControl;
            var ctx = appContext;
            if (ctrl != null && ctrl.IsHandleCreated)
            {
                try
                {
                    ctrl.BeginInvoke((Action)(() =>
                    {
                        try { if (notifyIcon != null) notifyIcon.Visible = false; } catch { }
                        try { ctx?.ExitThread(); } catch { }
                    }));
                }
                catch { }
            }
            try { uiThread?.Join(2000); } catch { }
            ready.Dispose();
        }
#else
        internal RelayTrayIcon(Action onBindRelay, Func<string> getStatus, Action onOpenDashboard) { }
        internal void Start() { }
        internal void ShowBalloon(string title, string text, bool isError) { }
        public void Dispose() { }
#endif
    }
}
