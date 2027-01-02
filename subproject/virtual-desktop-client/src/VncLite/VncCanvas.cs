using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace VirtualDesktopClient.VncLite
{
    // 原生 GDI 32-bit DIB 绘制画布，支持零闪烁渲染、自适应/1:1 原始大小缩放、鼠标滚轮与中文 IME 上屏。
    internal sealed class VncCanvas : Control
    {
        private const int WM_IME_STARTCOMPOSITION = 0x010D;
        private const int WM_IME_ENDCOMPOSITION = 0x010E;
        private const int WM_IME_COMPOSITION = 0x010F;
        private const int WM_CHAR = 0x0102;
        private const int GCS_RESULTSTR = 0x0800;

        [StructLayout(LayoutKind.Sequential)]
        private struct BITMAPINFOHEADER
        {
            public uint biSize;
            public int biWidth, biHeight;
            public ushort biPlanes, biBitCount;
            public uint biCompression, biSizeImage;
            public int biXPelsPerMeter, biYPelsPerMeter;
            public uint biClrUsed, biClrImportant;
        }

        [DllImport("gdi32.dll")]
        private static extern int SetStretchBltMode(IntPtr hdc, int mode);
        [DllImport("gdi32.dll")]
        private static extern bool SetBrushOrgEx(IntPtr hdc, int x, int y, IntPtr prev);
        [DllImport("gdi32.dll")]
        private static extern int StretchDIBits(IntPtr hdc, int xDest, int yDest, int destW, int destH,
            int xSrc, int ySrc, int srcW, int srcH, IntPtr lpBits, ref BITMAPINFOHEADER lpbmi, uint iUsage, uint rop);
        [DllImport("gdi32.dll")]
        private static extern int SetDIBitsToDevice(IntPtr hdc, int xDest, int yDest, uint w, uint h,
            int xSrc, int ySrc, uint startScan, uint scanLines, IntPtr lpBits, ref BITMAPINFOHEADER lpbmi, uint iUsage);
        [DllImport("imm32.dll")]
        private static extern IntPtr ImmGetContext(IntPtr hwnd);
        [DllImport("imm32.dll")]
        private static extern bool ImmReleaseContext(IntPtr hwnd, IntPtr himc);
        [DllImport("imm32.dll", CharSet = CharSet.Unicode)]
        private static extern int ImmGetCompositionStringW(IntPtr himc, int index, byte[]? buf, int len);

        private LiteRfbClient? client;
        private bool originalSize, imeComposing;
        private int mask, remoteW, remoteH, paintPending;
        internal event Action? ToggleFullscreenRequested;

        internal VncCanvas()
        {
            // 开启 WinForms 双缓冲并禁止擦除背景，避免高频刷新时先清屏再贴图引起闪烁。
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.Opaque |
                     ControlStyles.OptimizedDoubleBuffer | ControlStyles.Selectable, true);
            UpdateStyles();
            BackColor = Color.FromArgb(16, 24, 39);
            TabStop = true;
        }

        protected override void OnPaintBackground(PaintEventArgs pevent) { }

        internal bool OriginalSize
        {
            get => originalSize;
            set { originalSize = value; UpdateScrollSize(); Invalidate(); }
        }

        internal void Attach(LiteRfbClient? c)
        {
            client = c;
            mask = 0;
            remoteW = remoteH = 0;
            Invalidate();
        }

        internal void NotifyFrame()
        {
            if (IsDisposed) return;
            if (System.Threading.Interlocked.Exchange(ref paintPending, 1) != 0) return;
            if (InvokeRequired)
            {
                try { BeginInvoke((Action)FlushFrame); }
                catch { System.Threading.Interlocked.Exchange(ref paintPending, 0); }
                return;
            }
            FlushFrame();
        }

        private void FlushFrame()
        {
            System.Threading.Interlocked.Exchange(ref paintPending, 0);
            if (IsDisposed) return;
            if (client != null && (client.Width != remoteW || client.Height != remoteH))
            {
                remoteW = client.Width;
                remoteH = client.Height;
                UpdateScrollSize();
            }
            Invalidate();
        }

        private void UpdateScrollSize()
        {
            if (originalSize && remoteW > 0 && remoteH > 0)
            {
                Dock = DockStyle.None;
                Size = new Size(remoteW, remoteH);
            }
            else
            {
                Dock = DockStyle.Fill;
            }
        }

        private Rectangle TargetRect(int w, int h)
        {
            if (w <= 0 || h <= 0 || ClientSize.Width <= 0 || ClientSize.Height <= 0) return Rectangle.Empty;
            if (originalSize) return new Rectangle(0, 0, w, h);
            double scale = Math.Min((double)ClientSize.Width / w, (double)ClientSize.Height / h);
            int dw = Math.Max(1, (int)Math.Round(w * scale));
            int dh = Math.Max(1, (int)Math.Round(h * scale));
            return new Rectangle((ClientSize.Width - dw) / 2, (ClientSize.Height - dh) / 2, dw, dh);
        }

        private bool MapPoint(Point pt, bool clamp, out int px, out int py)
        {
            px = py = 0;
            if (client == null || remoteW < 1 || remoteH < 1) return false;
            Rectangle rect = TargetRect(remoteW, remoteH);
            if (rect.Width <= 0 || rect.Height <= 0) return false;
            double u = (pt.X - rect.X) * (double)remoteW / rect.Width;
            double v = (pt.Y - rect.Y) * (double)remoteH / rect.Height;
            if (!clamp && (u < 0 || v < 0 || u >= remoteW || v >= remoteH)) return false;
            px = Math.Max(0, Math.Min(remoteW - 1, (int)u));
            py = Math.Max(0, Math.Min(remoteH - 1, (int)v));
            return true;
        }

        protected override unsafe void OnPaint(PaintEventArgs e)
        {
            bool drew = false;
            if (client != null)
            {
                client.Surface.Read((pixels, w, h) =>
                {
                    remoteW = w; remoteH = h;
                    Rectangle dst = TargetRect(w, h);
                    if (dst.Width <= 0 || dst.Height <= 0) return;
                    drew = true;
                    // 仅填充画面外的黑边区域，绝不先清屏覆盖目标画面。
                    using (var bg = new SolidBrush(BackColor))
                    {
                        if (dst.Top > 0) e.Graphics.FillRectangle(bg, 0, 0, ClientSize.Width, dst.Top);
                        if (dst.Bottom < ClientSize.Height) e.Graphics.FillRectangle(bg, 0, dst.Bottom, ClientSize.Width, ClientSize.Height - dst.Bottom);
                        if (dst.Left > 0) e.Graphics.FillRectangle(bg, 0, dst.Top, dst.Left, dst.Height);
                        if (dst.Right < ClientSize.Width) e.Graphics.FillRectangle(bg, dst.Right, dst.Top, ClientSize.Width - dst.Right, dst.Height);
                    }
                    IntPtr hdc = e.Graphics.GetHdc();
                    try
                    {
                        var bmi = new BITMAPINFOHEADER
                        {
                            biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER)),
                            biWidth = w,
                            biHeight = -h, // 顶向下 DIB
                            biPlanes = 1,
                            biBitCount = 32,
                            biCompression = 0
                        };
                        fixed (int* ptr = pixels)
                        {
                            if (dst.Width == w && dst.Height == h)
                            {
                                SetDIBitsToDevice(hdc, dst.X, dst.Y, (uint)w, (uint)h, 0, 0, 0, (uint)h,
                                    (IntPtr)ptr, ref bmi, 0);
                            }
                            else
                            {
                                SetStretchBltMode(hdc, 4); // HALFTONE
                                SetBrushOrgEx(hdc, 0, 0, IntPtr.Zero);
                                StretchDIBits(hdc, dst.X, dst.Y, dst.Width, dst.Height, 0, 0, w, h,
                                    (IntPtr)ptr, ref bmi, 0, 0x00CC0020);
                            }
                        }
                    }
                    finally { e.Graphics.ReleaseHdc(hdc); }
                });
                client.Surface.ClearDirty();
            }
            if (!drew)
            {
                using (var bg = new SolidBrush(BackColor)) e.Graphics.FillRectangle(bg, ClientRectangle);
                string hint = client == null ? "填写 VNC 主机与端口后点击「连接」" : "正在等待 VNC 首帧画面…";
                TextRenderer.DrawText(e.Graphics, hint, Font, ClientRectangle,
                    Color.FromArgb(164, 178, 201), TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
        }

        private static int ButtonBit(MouseButtons b) => b == MouseButtons.Left ? 1 : b == MouseButtons.Middle ? 2 : b == MouseButtons.Right ? 4 : 0;

        protected override void OnMouseDown(MouseEventArgs e)
        {
            Focus();
            if (MapPoint(e.Location, false, out int x, out int y))
            {
                mask |= ButtonBit(e.Button);
                Capture = true;
                client?.Pointer(x, y, mask);
            }
            base.OnMouseDown(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            if (mask != 0 && MapPoint(e.Location, true, out int x, out int y))
            {
                mask &= ~ButtonBit(e.Button);
                client?.Pointer(x, y, mask);
                if (mask == 0) Capture = false;
            }
            base.OnMouseUp(e);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            if (MapPoint(e.Location, mask != 0, out int x, out int y))
                client?.Pointer(x, y, mask);
            base.OnMouseMove(e);
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            if (MapPoint(e.Location, false, out int x, out int y))
                client?.Pointer(x, y, mask, Math.Sign(e.Delta));
            base.OnMouseWheel(e);
        }

        protected override bool IsInputKey(Keys keyData) => true;

        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.F11) { ToggleFullscreenRequested?.Invoke(); e.Handled = true; return; }
            if (imeComposing) return;
            client?.Key((int)e.KeyCode, true);
            e.Handled = true;
        }

        protected override void OnKeyUp(KeyEventArgs e)
        {
            if (e.KeyCode == Keys.F11) { e.Handled = true; return; }
            client?.Key((int)e.KeyCode, false);
            e.Handled = true;
        }

        protected override void OnLostFocus(EventArgs e)
        {
            mask = 0; imeComposing = false; Capture = false;
            client?.ReleaseInput();
            base.OnLostFocus(e);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_IME_STARTCOMPOSITION) imeComposing = true;
            else if (m.Msg == WM_IME_ENDCOMPOSITION) imeComposing = false;
            else if (m.Msg == WM_IME_COMPOSITION && ((int)m.LParam & GCS_RESULTSTR) != 0)
            {
                IntPtr himc = ImmGetContext(Handle);
                if (himc != IntPtr.Zero)
                {
                    try
                    {
                        int bytes = ImmGetCompositionStringW(himc, GCS_RESULTSTR, null, 0);
                        if (bytes > 0)
                        {
                            byte[] buf = new byte[bytes];
                            ImmGetCompositionStringW(himc, GCS_RESULTSTR, buf, bytes);
                            string text = Encoding.Unicode.GetString(buf);
                            if (!string.IsNullOrEmpty(text)) client?.Text(text);
                        }
                    }
                    finally { ImmReleaseContext(Handle, himc); }
                }
                return;
            }
            else if (m.Msg == WM_CHAR && client is { Active: true })
            {
                char ch = (char)m.WParam;
                if (ch > 127) { client.Text(ch.ToString()); return; }
            }
            base.WndProc(ref m);
        }
    }
}
