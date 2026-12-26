using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Aasc.Streamer.Installer
{
    /// <summary>两个路径均直接展示最终目录。界面只处理选择和提示，耗时步骤离开 UI 线程。</summary>
    internal sealed class SetupWindow : Form
    {
        private static readonly Color Ink = Color.FromArgb(27, 41, 60);
        private static readonly Color Secondary = Color.FromArgb(72, 91, 113);
        private static readonly Color Accent = Color.FromArgb(0, 101, 100);
        private static readonly Color Background = Color.FromArgb(244, 247, 249);
        private const string Typeface = "Microsoft YaHei UI";
        private readonly TextBox install = new TextBox();
        private readonly TextBox home = new TextBox();
        private readonly CheckBox lan = new CheckBox();
        private readonly ProgressBar bar = new ProgressBar();
        private readonly Label status;
        private readonly Label dataHint;
        private readonly Button chooseInstall;
        private readonly Button chooseHome;
        private readonly Button primary;
        private readonly Button cancel;
        private readonly LinkLabel reports;
        private readonly string originalHome;
        private string? reportPath;
        private bool pending;
        private bool complete;

        internal SetupWindow()
        {
            Text = "Virtual Desktop Streamer 安装向导";
            Font = new Font(Typeface, 10F);
            ForeColor = Ink;
            BackColor = Color.White;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(680, 532);
            DoubleBuffered = true;
            SuspendLayout();

            Panel banner = new Panel { Bounds = new Rectangle(0, 0, 680, 105), BackColor = Color.FromArgb(19, 44, 64) };
            Panel icon = new Panel { Bounds = new Rectangle(30, 24, 58, 58), BackColor = Color.FromArgb(28, 82, 97) };
            icon.Paint += PaintDesktop;
            banner.Controls.Add(icon);
            banner.Controls.Add(Caption("Virtual Desktop Streamer", 105, 17, 540, 40, 19F, Color.White, true));
            banner.Controls.Add(Caption("原版 1.34.19.0  +  AASC 插件     /     Windows  x64", 107, 58, 530, 25, 10F, Color.FromArgb(189, 221, 231)));
            Controls.Add(banner);

            chooseInstall = AddDirectory("宿主程序目录", install, 126);
            chooseHome = AddDirectory("插件 Data 目录", home, 203);
            dataHint = Caption("", 31, 273, 620, 26, 9F, Secondary);
            Controls.Add(dataHint);
            lan.Bounds = new Rectangle(32, 306, 615, 25);
            lan.Text = "允许同一局域网的设备连接";
            lan.Checked = true;
            lan.FlatStyle = FlatStyle.System;
            Controls.Add(lan);
            Controls.Add(Caption("安装时跳过原版更新检查。插件会更新宿主 EXE 并备份原文件。", 31, 336, 622, 26, 9.5F, Secondary));

            Panel footer = new Panel { Bounds = new Rectangle(0, 378, 680, 154), BackColor = Background };
            status = Caption("安装时需要管理员权限，运行中的 Streamer 将会重启。", 31, 10, 620, 47, 9.75F, Secondary);
            footer.Controls.Add(status);
            bar.Bounds = new Rectangle(33, 61, 614, 8);
            bar.Style = ProgressBarStyle.Continuous;
            footer.Controls.Add(bar);
            reports = new LinkLabel { Bounds = new Rectangle(31, 98, 245, 29), Text = "查看安装报告和备份", LinkColor = Accent, Visible = false };
            reports.LinkClicked += (_, __) => OpenReports();
            footer.Controls.Add(reports);
            cancel = MakeButton("取消", 410, 90, 96, 39);
            cancel.Click += (_, __) => Close();
            footer.Controls.Add(cancel);
            primary = MakeButton("开始安装", 519, 90, 129, 39);
            primary.BackColor = Accent;
            primary.ForeColor = Color.White;
            primary.FlatAppearance.BorderColor = Accent;
            primary.Click += async (_, __) => await InstallAsync();
            footer.Controls.Add(primary);
            Controls.Add(footer);
            CancelButton = cancel;
            FormClosing += (_, e) => { if (pending) e.Cancel = true; };

            originalHome = Program.ExistingHome();
            install.Text = Program.ExistingInstall();
            home.Text = originalHome;
            home.TextChanged += (_, __) => ShowDataPolicy();
            ShowDataPolicy();
            ResumeLayout(false);
        }

        private static Label Caption(string text, int x, int y, int w, int h, float size, Color color, bool bold = false) =>
            new Label { Bounds = new Rectangle(x, y, w, h), Font = new Font(Typeface, size, bold ? FontStyle.Bold : FontStyle.Regular),
                TextAlign = ContentAlignment.MiddleLeft, Text = text, ForeColor = color, UseMnemonic = false, AutoEllipsis = true };

        private static Button MakeButton(string text, int x, int y, int w, int h)
        {
            Button button = new Button { Text = text, Bounds = new Rectangle(x, y, w, h),
                BackColor = Color.White, ForeColor = Ink, FlatStyle = FlatStyle.Flat, Cursor = Cursors.Hand };
            button.FlatAppearance.BorderColor = Color.FromArgb(183, 197, 208);
            return button;
        }

        private Button AddDirectory(string title, TextBox field, int top)
        {
            Controls.Add(Caption(title, 31, top, 570, 26, 10F, Ink, true));
            field.Bounds = new Rectangle(33, top + 34, 514, 29);
            field.Font = new Font(Typeface, 11F);
            field.AccessibleName = title;
            // 保留粘贴的完整路径供预检拒绝，避免输入框在没有提示的情况下截断到另一个目录。
            field.MaxLength = 1024;
            Controls.Add(field);
            Button browse = MakeButton("浏览…", 557, top + 31, 91, 33);
            browse.AccessibleName = "浏览" + title;
            browse.Click += (_, __) =>
            {
                using (FolderBrowserDialog picker = new FolderBrowserDialog
                {
                    Description = "选择" + title,
                    ShowNewFolderButton = true,
                    SelectedPath = Directory.Exists(field.Text) ? field.Text : ""
                })
                {
                    if (picker.ShowDialog(this) == DialogResult.OK) field.Text = picker.SelectedPath;
                }
            };
            Controls.Add(browse);
            return browse;
        }

        private void ShowDataPolicy()
        {
            bool existing = home.Text.Length > 2 && home.Text[1] == ':' && InstallerPaths.HasSettings(home.Text);
            lan.Enabled = !existing && !pending && !complete;
            lan.Visible = !existing;
            dataHint.Text = existing ? "将沿用此目录中的配置、令牌、设备绑定和网络设置。" :
                home.Text.Length == 0 && originalHome.Length == 0 ? "检测到多个历史目录，请选择要沿用的插件主目录。" :
                home.Text.Length == 0 ? "请选择插件 Data 目录。" :
                "配置和插件将直接写入所选目录，已有数据不会自动搬迁。";
        }

        private void SetBusy(bool value)
        {
            pending = value;
            install.ReadOnly = home.ReadOnly = value || complete;
            chooseInstall.Enabled = chooseHome.Enabled = !value && !complete;
            cancel.Enabled = primary.Enabled = !value;
            cancel.Visible = !complete;
            primary.Text = value ? "安装中…" : complete ? "关闭" : "开始安装";
            reports.Visible = !value && !string.IsNullOrEmpty(reportPath);
            ShowDataPolicy();
        }

        private async Task InstallAsync()
        {
            if (pending) return;
            if (complete) { Close(); return; }
            InstallerSession? session = null;
            try
            {
                InstallerPaths selected = new InstallerPaths(install.Text, home.Text, lan.Visible && lan.Checked);
                if (originalHome.Length > 0 && InstallerPaths.HasSettings(originalHome) &&
                    !string.Equals(selected.Home, originalHome, StringComparison.OrdinalIgnoreCase) &&
                    MessageBox.Show(this, "已选择新的插件目录。原目录会保留，账号、令牌和设备绑定不会复制。继续安装吗？",
                        "更换插件 Data 目录", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
                bar.Value = 0;
                reportPath = null;
                SetBusy(true);
                status.ForeColor = Secondary;
                session = new InstallerSession(selected, (percent, message) => BeginInvoke((Action)(() =>
                {
                    bar.Value = Math.Max(0, Math.Min(100, percent));
                    status.Text = message;
                })));
                await Task.Run(session.Run);
                complete = true;
                status.ForeColor = Accent;
                status.Text = session.RequiresRestart ? "原版要求重启。请重启 Windows 后再次打开本程序，继续安装插件。" :
                    session.ManagementDisabled ? "安装完成，保留了原有的管理服务停用设置。" : "安装完成。Streamer 已启动，插件状态校验通过。";
            }
            catch (Win32Exception ex) when (ex.NativeErrorCode == 1223)
            {
                status.Text = "已取消管理员权限请求，尚未开始安装。";
            }
            catch (Exception ex)
            {
                status.ForeColor = Color.FromArgb(169, 46, 36);
                status.Text = ex.Message;
                MessageBox.Show(this, ex.Message, "安装未完成", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            finally
            {
                reportPath = session?.ReportDirectory;
                SetBusy(false);
            }
        }

        private void OpenReports()
        {
            try
            {
                if (!string.IsNullOrEmpty(reportPath) && Directory.Exists(reportPath))
                    Process.Start(new ProcessStartInfo(reportPath) { UseShellExecute = true })?.Dispose();
            }
            catch (Exception ex) { MessageBox.Show(this, ex.Message, "无法打开安装报告"); }
        }

        private static void PaintDesktop(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            float scale = ((Control)sender).Width / 58f;
            g.ScaleTransform(scale, scale);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (Pen white = new Pen(Color.White, 2.5f))
            using (Pen mint = new Pen(Color.FromArgb(107, 237, 207), 3.5f))
            {
                g.DrawRectangle(white, 10, 13, 38, 25);
                g.DrawLine(white, 29, 38, 29, 44);
                g.DrawLine(white, 20, 44, 38, 44);
                g.DrawLines(mint, new[] { new Point(20, 24), new Point(26, 30), new Point(38, 20) });
            }
        }
    }
}
