using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace VirtualDesktopClient.VncLite
{
    // 独立轻量版 VNC 主窗体：收藏/直连配置、GDI 画布、跨窗口 UTF-8 剪贴板同步、敏感文本确认与自更新。
    internal sealed class MainForm : Form
    {
        [DllImport("user32.dll")]
        private static extern uint GetClipboardSequenceNumber();

        private readonly LiteProfileStore store = new LiteProfileStore();
        private readonly LiteUpdater updater = new LiteUpdater();
        private readonly string updateConfigPath;
        private LiteUpdateConfig updateConfig;
        private LiteUpdatePlan? pendingUpdate;
        private LiteProfile current = new LiteProfile();
        private LiteProfile? activeProfile;
        private string? pendingSavePassword;
        private LiteRfbClient? client;
        private bool filling, savedAfterConnect, fullscreen, sensitiveDialogOpen;
        private FormWindowState prevWindowState;
        private FormBorderStyle prevBorderStyle;
        private int clipDir = 3; // 3=双向, 1=仅发送, 2=仅接收, 0=手动
        private uint clipboardSeq;
        private long lastFrames, lastBytes, lastStatTick;

        private readonly Panel topBar = new Panel { Dock = DockStyle.Top, Height = 82, BackColor = Color.FromArgb(240, 244, 247), Padding = new Padding(8, 6, 8, 6) };
        private readonly ComboBox profileBox = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 175 };
        private readonly TextBox hostBox = new TextBox { Width = 135, Text = "127.0.0.1" };
        private readonly TextBox portBox = new TextBox { Width = 54, Text = "5900" };
        private readonly ComboBox securityBox = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 135 };
        private readonly TextBox passwordBox = new TextBox { Width = 110, UseSystemPasswordChar = true };
        private readonly CheckBox rememberBox = new CheckBox { Text = "记住密码", AutoSize = true };
        private readonly Button connectBtn = new Button { Text = "连接", Width = 68, BackColor = Color.FromArgb(25, 93, 216), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
        private readonly Button saveBtn = new Button { Text = "收藏", Width = 54 };
        private readonly Button removeBtn = new Button { Text = "删除", Width = 54 };
        private readonly Button pauseBtn = new Button { Text = "暂停输入", Width = 76, Enabled = false };
        private readonly Button zoomBtn = new Button { Text = "原始大小", Width = 76, Enabled = false };
        private readonly Button fullBtn = new Button { Text = "全屏", Width = 54 };
        private readonly Button cadBtn = new Button { Text = "Ctrl+Alt+Del", Width = 96, Enabled = false };
        private readonly Button clipBtn = new Button { Text = "剪贴板 · 双向 ▾", Width = 118, Enabled = false };
        private readonly Button updateBtn = new Button { Text = "检查更新", Width = 86 };
        private readonly ContextMenuStrip clipMenu = new ContextMenuStrip();
        private readonly Panel canvasHost = new Panel { Dock = DockStyle.Fill, AutoScroll = true, BackColor = Color.FromArgb(16, 24, 39) };
        private readonly VncCanvas canvas = new VncCanvas { Dock = DockStyle.Fill };
        private readonly StatusStrip statusStrip = new StatusStrip();
        private readonly ToolStripStatusLabel statusLabel = new ToolStripStatusLabel("就绪 · .NET Framework 4.7 轻量版") { Spring = true, TextAlign = ContentAlignment.MiddleLeft };
        private readonly ToolStripStatusLabel metricsLabel = new ToolStripStatusLabel($"v{LiteBuildInfo.Version} ({LiteBuildInfo.Serial})");
        private readonly System.Windows.Forms.Timer tickTimer = new System.Windows.Forms.Timer { Interval = 120 };

        internal MainForm()
        {
            Text = "Virtual Desktop · VNC 轻量版";
            Width = 1180;
            Height = 760;
            MinimumSize = new Size(860, 520);
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Microsoft YaHei UI", 9f);

            updateConfigPath = Path.Combine(store.RootDirectory, "update-config.json");
            updateConfig = LiteUpdateConfig.Load(updateConfigPath);

            securityBox.Items.AddRange(new object[]
            {
                "X509Vnc · 证书", "TLSVnc · 加密", "VncAuth · 仅回环", "自动识别 · 优先证书"
            });
            securityBox.SelectedIndex = (int)LiteVncSecurity.Auto;

            BuildTopBar();
            BuildClipboardMenu();
            canvasHost.Controls.Add(canvas);
            statusStrip.Items.Add(statusLabel);
            statusStrip.Items.Add(metricsLabel);
            Controls.Add(canvasHost);
            Controls.Add(topBar);
            Controls.Add(statusStrip);

            canvas.ToggleFullscreenRequested += ToggleFullscreen;
            tickTimer.Tick += (_, _) => OnTick();
            tickTimer.Start();

            Activated += (_, _) =>
            {
                if (client != null)
                {
                    client.Focus(true, clipDir);
                    // 切回窗口不重置基线，立刻轮询失焦期间新复制的内容。
                    PollClipboard();
                }
            };
            Deactivate += (_, _) => client?.Focus(false, clipDir);
            FormClosing += (_, _) => Disconnect();
            Shown += (_, _) =>
            {
                ReloadProfiles();
                if (updateConfig.AutoCheck) _ = CheckUpdateAsync(silent: true);
            };
        }

        private void BuildTopBar()
        {
            var row1 = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 34, WrapContents = false };
            row1.Controls.Add(new Label { Text = "设备:", AutoSize = true, Padding = new Padding(0, 6, 0, 0) });
            row1.Controls.Add(profileBox);
            row1.Controls.Add(new Label { Text = "主机:", AutoSize = true, Padding = new Padding(6, 6, 0, 0) });
            row1.Controls.Add(hostBox);
            row1.Controls.Add(new Label { Text = "端口/号:", AutoSize = true, Padding = new Padding(4, 6, 0, 0) });
            row1.Controls.Add(portBox);
            row1.Controls.Add(securityBox);
            row1.Controls.Add(new Label { Text = "密码:", AutoSize = true, Padding = new Padding(4, 6, 0, 0) });
            row1.Controls.Add(passwordBox);
            row1.Controls.Add(rememberBox);
            row1.Controls.Add(connectBtn);

            var row2 = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 34, WrapContents = false };
            row2.Controls.Add(saveBtn);
            row2.Controls.Add(removeBtn);
            row2.Controls.Add(pauseBtn);
            row2.Controls.Add(zoomBtn);
            row2.Controls.Add(fullBtn);
            row2.Controls.Add(cadBtn);
            row2.Controls.Add(clipBtn);
            row2.Controls.Add(updateBtn);

            topBar.Controls.Add(row2);
            topBar.Controls.Add(row1);

            profileBox.SelectedIndexChanged += (_, _) =>
            {
                if (filling || profileBox.SelectedItem is not LiteProfile p) return;
                FillProfile(p);
            };
            rememberBox.CheckedChanged += (_, _) =>
            {
                if (filling || rememberBox.Checked) return;
                try
                {
                    store.Forget(current.Id);
                    current.RememberPassword = false;
                    statusLabel.Text = "已关闭记住密码并清除本机凭据";
                }
                catch (Exception ex) { statusLabel.Text = ex.Message; }
            };
            connectBtn.Click += (_, _) => { if (client == null) _ = ConnectAsync(); else Disconnect(); };
            saveBtn.Click += (_, _) => SaveCurrentProfile();
            removeBtn.Click += (_, _) => RemoveCurrentProfile();
            pauseBtn.Click += (_, _) =>
            {
                if (client == null) return;
                client.Pause(!client.Paused, clipDir);
                pauseBtn.Text = client.Paused ? "恢复输入" : "暂停输入";
                canvas.Focus();
            };
            zoomBtn.Click += (_, _) =>
            {
                canvas.OriginalSize = !canvas.OriginalSize;
                zoomBtn.Text = canvas.OriginalSize ? "适应窗口" : "原始大小";
                canvas.Focus();
            };
            fullBtn.Click += (_, _) => ToggleFullscreen();
            cadBtn.Click += (_, _) => { client?.Chord(17, 18, 46); canvas.Focus(); };
            clipBtn.Click += (_, _) => clipMenu.Show(clipBtn, new Point(0, clipBtn.Height));
            updateBtn.Click += (_, _) =>
            {
                if (pendingUpdate != null) _ = DownloadAndApplyUpdateAsync(pendingUpdate);
                else _ = CheckUpdateAsync(silent: false);
            };
        }

        private void BuildClipboardMenu()
        {
            void AddDir(string text, int dir)
            {
                var item = new ToolStripMenuItem(text) { Tag = dir, Checked = dir == clipDir };
                item.Click += (_, _) =>
                {
                    clipDir = dir;
                    foreach (var m in clipMenu.Items.OfType<ToolStripMenuItem>())
                        if (m.Tag is int d) m.Checked = d == clipDir;
                    clipBtn.Text = "剪贴板 · " + new[] { "手动", "仅发送", "仅接收", "双向" }[clipDir] + " ▾";
                    client?.UpdateClipboardDirection(clipDir);
                    canvas.Focus();
                };
                clipMenu.Items.Add(item);
            }
            AddDir("双向同步", 3);
            AddDir("仅自动发送", 1);
            AddDir("仅自动接收", 2);
            AddDir("仅手动", 0);
            clipMenu.Items.Add(new ToolStripSeparator());
            clipMenu.Items.Add("发送本地文本", null, (_, _) => { OfferClipboard(true); canvas.Focus(); });
            clipMenu.Items.Add("取回远端文本", null, (_, _) => { try { client?.Clipboard.Fetch(); } catch (Exception ex) { statusLabel.Text = ex.Message; } canvas.Focus(); });
        }

        private void ReloadProfiles()
        {
            filling = true;
            try
            {
                profileBox.Items.Clear();
                var list = store.Load();
                foreach (var p in list) profileBox.Items.Add(p);
                var found = list.FirstOrDefault(x => x.Id == current.Id);
                if (found != null) profileBox.SelectedItem = found;
            }
            catch (Exception ex) { statusLabel.Text = ex.Message; }
            finally { filling = false; }
        }

        private void FillProfile(LiteProfile p)
        {
            filling = true;
            try
            {
                current = p.Clone();
                hostBox.Text = p.Host;
                portBox.Text = p.Port.ToString();
                securityBox.SelectedIndex = (int)p.SecurityMode;
                rememberBox.Checked = p.RememberPassword;
                passwordBox.Clear();
            }
            finally { filling = false; }
        }

        private LiteProfile ReadFormProfile()
        {
            string portText = portBox.Text.Trim();
            if (!int.TryParse(portText, out int port)) throw new ArgumentException("端口或显示号须为数字");
            // 0–99 自动按 VNC 显示号换算为 5900+N
            if (port >= 0 && port < 100) port += 5900;
            var p = current.Clone();
            p.Host = hostBox.Text.Trim();
            p.Port = port;
            p.Security = Math.Max(0, securityBox.SelectedIndex);
            p.RememberPassword = rememberBox.Checked;
            if (string.IsNullOrWhiteSpace(p.Name)) p.Name = p.Host;
            p.Validate();
            return p;
        }

        private void SaveCurrentProfile()
        {
            try
            {
                var p = ReadFormProfile();
                p.Favorite = true;
                store.Save(p);
                current = p;
                ReloadProfiles();
                statusLabel.Text = "已收藏设备（未在连接前写入密码）";
            }
            catch (Exception ex) { statusLabel.Text = ex.Message; }
        }

        private void RemoveCurrentProfile()
        {
            try
            {
                store.Save(current, remove: true);
                current = new LiteProfile();
                ReloadProfiles();
                statusLabel.Text = "已移除记录并清理关联凭据";
            }
            catch (Exception ex) { statusLabel.Text = ex.Message; }
        }

        private async Task ConnectAsync()
        {
            LiteProfile profile;
            string password;
            try
            {
                profile = ReadFormProfile();
                password = store.ResolvePassword(profile, passwordBox.Text);
                if (string.IsNullOrEmpty(password)) throw new InvalidOperationException("请输入 VNC 密码");
            }
            catch (Exception ex) { statusLabel.Text = ex.Message; return; }

            passwordBox.Clear();
            activeProfile = profile;
            pendingSavePassword = profile.RememberPassword ? password : null;
            savedAfterConnect = false;
            lastFrames = lastBytes = 0;
            lastStatTick = Environment.TickCount;
            clipboardSeq = GetClipboardSequenceNumber();

            var active = new LiteRfbClient(s => PostUi(() => statusLabel.Text = s));
            client = active;
            canvas.Attach(active);
            SetSessionUi(true);
            active.Surface.Changed += () => canvas.NotifyFrame();
            active.Clipboard.Received += text => ReceiveClipboard(active, text);
            active.Clipboard.SensitiveRequested += req => PromptSensitive(active, profile, req);
            active.Focus(ContainsFocus, clipDir);

            try
            {
                await active.RunAsync(profile, password);
            }
            catch (Exception ex)
            {
                PostUi(() => statusLabel.Text = "连接中断：" + ex.Message);
            }
            finally
            {
                if (ReferenceEquals(client, active))
                {
                    client = null;
                    pendingSavePassword = null;
                    activeProfile = null;
                    PostUi(() =>
                    {
                        canvas.Attach(null);
                        SetSessionUi(false);
                        if (savedAfterConnect) ReloadProfiles();
                    });
                }
            }
        }

        private void Disconnect()
        {
            var active = client;
            client = null;
            active?.Dispose();
            canvas.Attach(null);
            SetSessionUi(false);
        }

        private void SetSessionUi(bool active)
        {
            connectBtn.Text = active ? "断开" : "连接";
            connectBtn.BackColor = active ? Color.FromArgb(185, 36, 32) : Color.FromArgb(25, 93, 216);
            profileBox.Enabled = hostBox.Enabled = portBox.Enabled = securityBox.Enabled = passwordBox.Enabled = !active;
            pauseBtn.Enabled = zoomBtn.Enabled = cadBtn.Enabled = clipBtn.Enabled = active;
            pauseBtn.Text = "暂停输入";
            if (active) canvas.Focus();
        }

        private void ToggleFullscreen()
        {
            fullscreen = !fullscreen;
            if (fullscreen)
            {
                prevWindowState = WindowState;
                prevBorderStyle = FormBorderStyle;
                topBar.Visible = statusStrip.Visible = false;
                FormBorderStyle = FormBorderStyle.None;
                WindowState = FormWindowState.Maximized;
            }
            else
            {
                FormBorderStyle = prevBorderStyle;
                WindowState = prevWindowState;
                topBar.Visible = statusStrip.Visible = true;
            }
            canvas.Focus();
        }

        private void OnTick()
        {
            if (client is not { } active) return;
            active.Clipboard.Poll();
            if (!savedAfterConnect && active.Frames > 0 && activeProfile != null)
            {
                savedAfterConnect = true;
                string? secret = Interlocked.Exchange(ref pendingSavePassword, null);
                try { store.Save(activeProfile, connectedPassword: secret); }
                catch { }
            }
            PollClipboard();
            long now = Environment.TickCount, ms = now - lastStatTick;
            if (ms < 1000) return;
            long frames = active.Frames, bytes = active.ReceivedBytes;
            metricsLabel.Text = $"{LiteVncNegotiation.SecurityLabel(active.Negotiated)} · {active.Clipboard.Label} · " +
                $"{active.Width}×{active.Height} · {(frames - lastFrames) * 1000.0 / ms:F1} Hz · {(bytes - lastBytes) * 0.008 / ms:F2} Mbps";
            lastFrames = frames; lastBytes = bytes; lastStatTick = now;
        }

        private void PollClipboard()
        {
            if (client is not { Active: true } active || !ContainsFocus || (clipDir & 1) == 0 || sensitiveDialogOpen) return;
            uint seq = GetClipboardSequenceNumber();
            if (seq == clipboardSeq) return;
            if (OfferClipboard(false)) clipboardSeq = seq;
        }

        private bool OfferClipboard(bool manual)
        {
            if (client is not { Active: true } active) return true;
            try
            {
                if (Clipboard.ContainsText(TextDataFormat.UnicodeText))
                    active.Clipboard.Offer(Clipboard.GetText(TextDataFormat.UnicodeText), manual);
                else
                {
                    active.Clipboard.Retire();
                    if (manual) statusLabel.Text = "本地剪贴板没有纯文本";
                }
                return true;
            }
            catch (ExternalException) { if (manual) statusLabel.Text = "本地剪贴板正忙"; return false; }
            catch (Exception ex) { statusLabel.Text = ex.Message; return true; }
        }

        private void ReceiveClipboard(LiteRfbClient active, string text)
        {
            uint before = GetClipboardSequenceNumber();
            int rev = active.Clipboard.Revision;
            PostUi(() =>
            {
                if (!ReferenceEquals(client, active) || !ContainsFocus || !active.Clipboard.IsCurrent(rev)) return;
                if (before != GetClipboardSequenceNumber()) { statusLabel.Text = "本地已复制新内容，远端文本可手动取回"; return; }
                try
                {
                    Clipboard.SetText(text.Replace("\n", "\r\n"), TextDataFormat.UnicodeText);
                    clipboardSeq = GetClipboardSequenceNumber();
                    active.Clipboard.Written(rev, text);
                    statusLabel.Text = "已取回远端文本";
                }
                catch { statusLabel.Text = "本地剪贴板忙，请手动取回"; }
            });
        }

        private void PromptSensitive(LiteRfbClient active, LiteProfile profile, SensitiveRequest req)
        {
            PostUi(() =>
            {
                if (!ReferenceEquals(client, active) || sensitiveDialogOpen) return;
                sensitiveDialogOpen = true;
                try
                {
                    string dirText = req.Outgoing ? "发送本机文本到远端" : "将远端文本写入本机剪贴板";
                    var res = MessageBox.Show(this,
                        $"目标设备：{profile.Label}\n同步方向：{dirText}\n命中规则：{req.Reason}\n\n为保护隐私已隐藏正文。\n点击「是」仅对本次复制生效，默认「否」取消。",
                        "敏感文本一次性确认",
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Warning,
                        MessageBoxDefaultButton.Button2);
                    if (ReferenceEquals(client, active))
                        active.Clipboard.ApproveSensitive(req.Revision, res == DialogResult.Yes);
                }
                finally { sensitiveDialogOpen = false; canvas.Focus(); }
            });
        }

        private async Task CheckUpdateAsync(bool silent)
        {
            if (!silent) statusLabel.Text = "正在检查 VNC 轻量版更新…";
            try
            {
                var plan = await updater.CheckAsync(updateConfig.LanUrl, LiteBuildInfo.Serial, CancellationToken.None);
                if (plan == null)
                {
                    pendingUpdate = null;
                    updateBtn.Text = "检查更新";
                    if (!silent) statusLabel.Text = $"当前已是最新版本 v{LiteBuildInfo.Version}";
                    return;
                }
                pendingUpdate = plan;
                updateBtn.Text = $"更新 {plan.Release.Version}";
                statusLabel.Text = $"发现新版本 {plan.Release.Version}（{plan.Release.Bytes / 1024} KB），点击「更新」下载并重启";
            }
            catch (Exception ex)
            {
                if (!silent) statusLabel.Text = "检查更新失败：" + ex.Message;
            }
        }

        private async Task DownloadAndApplyUpdateAsync(LiteUpdatePlan plan)
        {
            updateBtn.Enabled = false;
            try
            {
                string cache = Path.Combine(store.RootDirectory, "updates");
                var progress = new Progress<string>(msg => statusLabel.Text = msg);
                string file = await updater.DownloadAsync(plan, cache, progress, CancellationToken.None);
                Disconnect();
                LiteUpdater.ApplySingleExeAndRestart(Application.ExecutablePath, file, plan.Release.Bytes, plan.Release.Sha256!);
                Application.Exit();
            }
            catch (Exception ex)
            {
                statusLabel.Text = "更新失败：" + ex.Message;
                updateBtn.Enabled = true;
            }
        }

        private void PostUi(Action action)
        {
            if (IsDisposed) return;
            if (InvokeRequired) BeginInvoke(action);
            else action();
        }
    }
}
