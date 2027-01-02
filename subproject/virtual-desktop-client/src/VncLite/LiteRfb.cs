using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Org.BouncyCastle.Crypto.Engines;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Tls;
using Org.BouncyCastle.Tls.Crypto.Impl.BC;

namespace VirtualDesktopClient.VncLite
{
    internal enum VncRouteScope { Remote, Lan, Loopback }

    internal readonly struct PixelRect
    {
        internal readonly int X, Y, Width, Height;
        internal PixelRect(int x, int y, int width, int height) { X = x; Y = y; Width = width; Height = height; }
        internal PixelRect Union(PixelRect next)
        {
            if (Width == 0) return next;
            int x = Math.Min(X, next.X), y = Math.Min(Y, next.Y);
            return new PixelRect(x, y, Math.Max(X + Width, next.X + next.Width) - x, Math.Max(Y + Height, next.Y + next.Height) - y);
        }
    }

    internal readonly struct SensitiveRequest
    {
        internal readonly bool Outgoing;
        internal readonly int Revision;
        internal readonly string Reason;
        internal SensitiveRequest(bool outgoing, int revision, string reason) { Outgoing = outgoing; Revision = revision; Reason = reason; }
    }

    internal static class LiteWire
    {
        internal static byte[] Word(int i) => new byte[] { (byte)(i >> 24), (byte)(i >> 16), (byte)(i >> 8), (byte)i };
        internal static byte[] Short(int i) => new byte[] { (byte)(i >> 8), (byte)i };
        internal static byte U8(Stream s)
        {
            int v = s.ReadByte();
            if (v < 0) throw new EndOfStreamException();
            return (byte)v;
        }
        internal static int U16(Stream s) { byte[] b = Bytes(s, 2); return (b[0] << 8) | b[1]; }
        internal static int I32(Stream s) { byte[] b = Bytes(s, 4); return (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]; }
        internal static void ReadFully(Stream s, byte[] buffer, int offset, int count)
        {
            while (count > 0)
            {
                int n = s.Read(buffer, offset, count);
                if (n <= 0) throw new EndOfStreamException();
                offset += n;
                count -= n;
            }
        }
        internal static byte[] Bytes(Stream s, int count)
        {
            if (count < 0 || count > 16777216) throw new InvalidDataException("报文长度无效");
            byte[] data = new byte[count];
            ReadFully(s, data, 0, count);
            return data;
        }
        internal static void Skip(Stream s, int count)
        {
            if (count < 0 || count > 67108864) throw new InvalidDataException("跳过长度无效");
            byte[] tmp = new byte[Math.Min(1024, count)];
            while (count > 0)
            {
                int n = s.Read(tmp, 0, Math.Min(tmp.Length, count));
                if (n <= 0) throw new EndOfStreamException();
                count -= n;
            }
        }
        internal static byte[] Concat(params byte[][] arrays)
        {
            int total = 0;
            foreach (var a in arrays) total += a.Length;
            byte[] res = new byte[total];
            int pos = 0;
            foreach (var a in arrays) { Buffer.BlockCopy(a, 0, res, pos, a.Length); pos += a.Length; }
            return res;
        }
    }

    internal static class LiteVncNegotiation
    {
        internal static bool PrivateIp(IPAddress ip)
        {
            var b = ip.GetAddressBytes();
            return b.Length == 4 && (b[0] == 10 || (b[0] == 192 && b[1] == 168) || (b[0] == 172 && b[1] >= 16 && b[1] <= 31));
        }
        internal static VncRouteScope Scope(IPAddress? ip)
        {
            if (ip == null) return VncRouteScope.Remote;
            if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
            if (IPAddress.IsLoopback(ip)) return VncRouteScope.Loopback;
            return PrivateIp(ip) ? VncRouteScope.Lan : VncRouteScope.Remote;
        }
        internal static LiteVncSecurity Select(LiteVncSecurity requested, VncRouteScope scope, bool password, bool encryption)
        {
            if (requested == LiteVncSecurity.LocalTunnel || (requested == LiteVncSecurity.Auto && !encryption && password))
            {
                if (scope != VncRouteScope.Loopback) throw new NotSupportedException("传统 VncAuth 仅允许本机回环地址");
                if (!password) throw new NotSupportedException("目标未提供 VNC 身份验证");
                return LiteVncSecurity.LocalTunnel;
            }
            if (!encryption) throw new NotSupportedException("目标未提供受支持的安全类型，已停止连接");
            return requested;
        }
        internal static LiteVncSecurity Subtype(LiteVncSecurity requested, VncRouteScope scope, bool certificate, bool anonymous)
        {
            if (certificate && (requested == LiteVncSecurity.Auto || requested == LiteVncSecurity.Certificate))
                return LiteVncSecurity.Certificate;
            if (anonymous && (requested == LiteVncSecurity.TlsVnc || (requested == LiteVncSecurity.Auto && scope != VncRouteScope.Remote)))
                return LiteVncSecurity.TlsVnc;
            if (requested == LiteVncSecurity.Auto && anonymous)
                throw new NotSupportedException("目标仅提供 TLSVnc，自动识别仅限局域网或回环使用");
            throw new NotSupportedException(requested == LiteVncSecurity.TlsVnc ? "对端未提供 TLSVnc" : "对端未提供可用的 X509Vnc");
        }
        internal static string SecurityLabel(LiteVncSecurity mode) => mode switch
        {
            LiteVncSecurity.Certificate => "X509Vnc · 证书验证",
            LiteVncSecurity.TlsVnc => "TLSVnc · 加密",
            LiteVncSecurity.LocalTunnel => "VncAuth · 回环密码",
            _ => "自动识别 · 优先证书"
        };
    }

    internal sealed class LitePixelSurface
    {
        private readonly object gate = new object();
        private int[] pixels = Array.Empty<int>();
        private int width, height;
        private PixelRect dirty;
        internal event Action? Changed;

        internal static int Area(int w, int h)
        {
            if (w < 1 || w > 8192 || h < 1 || h > 8192 || (long)w * h > 16777216)
                throw new InvalidDataException("远程画面尺寸不受支持");
            return w * h;
        }

        internal void Read(Action<int[], int, int> render)
        {
            lock (gate) if (pixels.Length > 0) render(pixels, width, height);
        }

        internal void Copy(int w, int h, int[] from, int x, int y, int rw, int rh)
        {
            lock (gate)
            {
                if (w != width || h != height)
                {
                    pixels = new int[Area(w, h)];
                    width = w; height = h;
                    dirty = new PixelRect(0, 0, w, h);
                }
                else dirty = dirty.Union(new PixelRect(x, y, rw, rh));
                for (int row = y; row < y + rh; row++)
                    Array.Copy(from, row * w + x, pixels, row * w + x, rw);
            }
            Changed?.Invoke();
        }

        internal void ClearDirty() { lock (gate) dirty = default; }
    }

    internal sealed class LiteRfbPixels : IDisposable
    {
        private const int Black = unchecked((int)0xff000000);
        private readonly LitePixelSurface sink;
        private int[] pixels = Array.Empty<int>();
        private byte[] row = Array.Empty<byte>();
        private readonly LiteZlibInflater[] zip = Enumerable.Range(0, 6).Select(_ => new LiteZlibInflater()).ToArray();
        internal int Width { get; private set; }
        internal int Height { get; private set; }

        internal LiteRfbPixels(LitePixelSurface target) { sink = target; }

        internal void Resize(int w, int h)
        {
            pixels = new int[LitePixelSurface.Area(w, h)];
            Width = w; Height = h;
            if (row.Length < w * 4) row = new byte[w * 4];
        }

        private void Check(int x, int y, int w, int h)
        {
            if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > Width || y + h > Height)
                throw new InvalidDataException("VNC 更新超出桌面范围");
        }

        internal bool Update(Stream s, int count)
        {
            bool resized = false;
            int l = Width, t = Height, r = 0, b = 0;
            for (int n = 0; n < count; n++)
            {
                int x = LiteWire.U16(s), y = LiteWire.U16(s), w = LiteWire.U16(s), h = LiteWire.U16(s), enc = LiteWire.I32(s);
                if (enc == -224) break;
                if (enc == -223) { Resize(w, h); resized = true; l = w; t = h; r = b = 0; continue; }
                Check(x, y, w, h);
                l = Math.Min(l, x); t = Math.Min(t, y); r = Math.Max(r, x + w); b = Math.Max(b, y + h);
                switch (enc)
                {
                    case 0: Raw(s, x, y, w, h); break;
                    case 1:
                        int sx = LiteWire.U16(s), sy = LiteWire.U16(s);
                        Check(sx, sy, w, h);
                        for (int i = 0; i < h; i++)
                        {
                            int k = y > sy ? h - 1 - i : i;
                            Array.Copy(pixels, (sy + k) * Width + sx, pixels, (y + k) * Width + x, w);
                        }
                        break;
                    case 6:
                        using (var plain = zip[4].Feed(s, LiteWire.I32(s))) { Raw(plain, x, y, w, h); End(plain); }
                        break;
                    case 7: Tight(s, x, y, w, h); break;
                    case 16:
                        using (var tiles = zip[5].Feed(s, LiteWire.I32(s)))
                        {
                            for (int ty = y; ty < y + h; ty += 64)
                                for (int tx = x; tx < x + w; tx += 64)
                                    Tile(tiles, tx, ty, Math.Min(64, x + w - tx), Math.Min(64, y + h - ty));
                            End(tiles);
                        }
                        break;
                    default: throw new InvalidDataException("VNC 服务使用了未协商的编码");
                }
            }
            if (r > l && b > t) sink.Copy(Width, Height, pixels, l, t, r - l, b - t);
            return !resized;
        }

        private void Raw(Stream s, int x, int y, int w, int h)
        {
            int stride = w * 4;
            for (int j = 0; j < h; j++)
            {
                LiteWire.ReadFully(s, row, 0, stride);
                int dst = (j + y) * Width + x;
                for (int i = 0, k = 0; i < w; i++, k += 4)
                    pixels[dst + i] = Black | row[k] | (row[k + 1] << 8) | (row[k + 2] << 16);
            }
        }

        private static int Rgb(Stream s) => Black | (LiteWire.U8(s) << 16) | (LiteWire.U8(s) << 8) | LiteWire.U8(s);
        private static int Bgr(Stream s) => Black | LiteWire.U8(s) | (LiteWire.U8(s) << 8) | (LiteWire.U8(s) << 16);
        private void Fill(int x, int y, int w, int h, int color)
        {
            for (int j = y; j < y + h; j++)
            {
                int start = j * Width + x;
                for (int i = 0; i < w; i++) pixels[start + i] = color;
            }
        }

        private void Tile(Stream s, int x, int y, int w, int h)
        {
            int tag = LiteWire.U8(s), size = tag & 127;
            if (tag == 1) { Fill(x, y, w, h, Bgr(s)); return; }
            if ((tag > 16 && tag < 128) || tag == 129) throw new InvalidDataException("ZRLE 色表无效");
            int[] palette = new int[128];
            for (int i = 0; i < size; i++) palette[i] = Bgr(s);
            if (tag < 128)
            {
                int bits = size <= 2 ? 1 : size <= 4 ? 2 : 4, mask = (1 << bits) - 1;
                int rowLen = size == 0 ? w * 3 : (w * bits + 7) / 8;
                for (int j = 0; j < h; j++)
                {
                    LiteWire.ReadFully(s, row, 0, rowLen);
                    int dst = (y + j) * Width + x;
                    if (size == 0)
                    {
                        for (int i = 0, k = 0; i < w; i++, k += 3)
                            pixels[dst + i] = Black | row[k] | (row[k + 1] << 8) | (row[k + 2] << 16);
                        continue;
                    }
                    for (int i = 0, bit = 0; i < w; i++, bit += bits)
                    {
                        int idx = (row[bit >> 3] >> (8 - bits - (bit & 7))) & mask;
                        if (idx >= size) throw new InvalidDataException("ZRLE 索引无效");
                        pixels[dst + i] = palette[idx];
                    }
                }
                return;
            }
            int remain = w * h, position = y * Width + x, left = w;
            while (remain > 0)
            {
                int index = size == 0 ? 0 : LiteWire.U8(s);
                if (size > 0 && (index & 127) >= size) throw new InvalidDataException("ZRLE 索引无效");
                int color = size == 0 ? Bgr(s) : palette[index & 127];
                int length = 1;
                if (size == 0 || index >= 128)
                {
                    int next;
                    do
                    {
                        length += next = LiteWire.U8(s);
                        if (length > remain) throw new InvalidDataException("ZRLE 游程超界");
                    } while (next == 255);
                }
                remain -= length;
                while (length > 0)
                {
                    int n = Math.Min(length, left);
                    for (int k = 0; k < n; k++) pixels[position + k] = color;
                    position += n; length -= n; left -= n;
                    if (left == 0) { position += Width - w; left = w; }
                }
            }
        }

        private static int Compact(Stream s)
        {
            int a = LiteWire.U8(s); if (a < 128) return a;
            int b = LiteWire.U8(s); return (a & 127) | ((b & 127) << 7) | (b >= 128 ? LiteWire.U8(s) << 14 : 0);
        }

        private void Tight(Stream s, int x, int y, int w, int h)
        {
            int flags = LiteWire.U8(s), kind = flags >> 4;
            for (int i = 0; i < 4; i++) if ((flags & (1 << i)) != 0) zip[i].Reset();
            if (kind == 8) { Fill(x, y, w, h, Rgb(s)); return; }
            if (kind == 9)
            {
                byte[] jpeg = LiteWire.Bytes(s, Compact(s));
                DecodeJpegIntoPixels(jpeg, x, y, w, h);
                return;
            }
            if (kind > 7) throw new InvalidDataException("不支持的 Tight 编码");
            int filter = (kind & 4) != 0 ? LiteWire.U8(s) : 0;
            if (filter > 2) throw new InvalidDataException("不支持的 Tight 过滤器");
            int colors = filter == 1 ? LiteWire.U8(s) + 1 : 0;
            int[] palette = new int[256];
            for (int i = 0; i < colors; i++) palette[i] = Rgb(s);
            int size = colors == 0 ? w * h * 3 : colors == 2 ? ((w + 7) / 8) * h : w * h;
            MemoryStream? inflated = size >= 12 ? zip[kind & 3].Feed(s, Compact(s)) : null;
            try
            {
                Stream data = inflated ?? s;
                int rowBytes = size / h;
                for (int j = 0; j < h; j++)
                {
                    LiteWire.ReadFully(data, row, 0, rowBytes);
                    for (int i = 0; i < w; i++)
                    {
                        int p = (y + j) * Width + x + i;
                        if (filter == 1)
                        {
                            int k = colors == 2 ? (row[i >> 3] >> (7 - (i & 7))) & 1 : row[i];
                            if (k >= colors) throw new InvalidDataException("Tight 色表越界");
                            pixels[p] = palette[k];
                        }
                        else if (filter == 0) pixels[p] = Black | (row[3 * i] << 16) | (row[3 * i + 1] << 8) | row[3 * i + 2];
                        else
                        {
                            int left = i > 0 ? pixels[p - 1] : 0, up = j > 0 ? pixels[p - Width] : 0, diag = i * j > 0 ? pixels[p - Width - 1] : 0;
                            int color = Black;
                            for (int bit = 16; bit >= 0; bit -= 8)
                            {
                                int guess = ((left >> bit) & 255) + ((up >> bit) & 255) - ((diag >> bit) & 255);
                                int clamped = guess < 0 ? 0 : guess > 255 ? 255 : guess;
                                color |= ((clamped + row[i * 3 + 2 - bit / 8]) & 255) << bit;
                            }
                            pixels[p] = color;
                        }
                    }
                }
                if (inflated != null) End(inflated);
            }
            finally { inflated?.Dispose(); }
        }

        private unsafe void DecodeJpegIntoPixels(byte[] jpegBytes, int x, int y, int w, int h)
        {
            using var ms = new MemoryStream(jpegBytes, false);
            using var bmp = new Bitmap(ms);
            if (bmp.Width != w || bmp.Height != h) throw new InvalidDataException("VNC JPEG 尺寸不符");
            var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                for (int j = 0; j < h; j++)
                {
                    int* src = (int*)((byte*)data.Scan0 + j * data.Stride);
                    int dst = (y + j) * Width + x;
                    for (int i = 0; i < w; i++) pixels[dst + i] = src[i] | Black;
                }
            }
            finally { bmp.UnlockBits(data); }
        }

        private static void End(Stream s) { if (s.ReadByte() != -1) throw new InvalidDataException("压缩块有多余像素"); }
        public void Dispose() { foreach (var z in zip) z.Dispose(); }
    }

    internal sealed class LiteRfbClipboard
    {
        internal const int Limit = 262144;
        internal const int EncodingId = unchecked((int)0xc0a1e5ce);
        private const int TextFlag = 1, Caps = 1 << 24, Request = 1 << 25, Peek = 1 << 26, Notify = 1 << 27, Provide = 1 << 28;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private static readonly Encoding Latin1 = Encoding.GetEncoding(28591);
        private readonly Action<byte[]> send;
        private readonly Action<string> status;
        private readonly object gate = new object();
        private int peer, generation, requested;
        private uint peerPushLimit;
        private string? incoming, local, lastWritten;
        private (bool Outgoing, int Revision, string Text, string Hash)? pendingSensitive;
        private (bool Outgoing, string Hash)? dismissedSensitive;
        private bool notified, waiting, manual, retry, active, enabled, writable, sending;
        private long deadline;

        internal LiteRfbClipboard(Action<byte[]> send, Action<string> status) { this.send = send; this.status = status; }
        internal event Action<string>? Received;
        internal event Action<SensitiveRequest>? SensitiveRequested;
        internal int Revision { get { lock (gate) return generation; } }
        internal bool IsCurrent(int rev) { lock (gate) return active && rev == generation; }
        internal bool Unicode { get { lock (gate) return (peer & (TextFlag | Provide)) == (TextFlag | Provide); } }
        private bool PullSupported => (peer & (TextFlag | Notify | Request)) == (TextFlag | Notify | Request);
        internal string Label { get { lock (gate) return !Unicode ? "传统 Latin-1" : PullSupported ? "UTF-8 双向" : peerPushLimit > 0 ? "UTF-8 限量" : "仅接收 UTF-8"; } }

        internal void Written(int rev, string text) { lock (gate) if (active && rev == generation) lastWritten = Normalize(text); }

        internal void Poll()
        {
            lock (gate)
            {
                if ((!waiting && !manual) || deadline == 0 || Environment.TickCount < deadline) return;
                generation++; manual = retry = false; deadline = 0; pendingSensitive = null;
                status("远端剪贴板响应超时，保留本地内容");
            }
        }

        internal void Mode(bool focused, bool autoReceive, bool allowSend, bool autoSend)
        {
            lock (gate)
            {
                if (active == focused && enabled == autoReceive && writable == allowSend && sending == autoSend) return;
                generation++;
                bool resumed = focused && !active;
                bool stoppedSending = sending && !autoSend;
                active = focused; enabled = autoReceive; writable = allowSend; sending = autoSend;
                manual = retry = false; pendingSensitive = null;
                if (!writable || !active || stoppedSending)
                {
                    if (local != null && (peer & Notify) != 0) Extended(Notify);
                    local = null;
                }
                if (!active) lastWritten = null;
                if (resumed && notified) status("远端有剪贴板更新，可手动取回");
            }
        }

        internal static string? SensitiveReason(string s)
        {
            if (s.IndexOf("vdm1.", StringComparison.OrdinalIgnoreCase) >= 0) return "私密邀请或短期令牌";
            if (s.TrimStart().StartsWith("aasc-bind://", StringComparison.OrdinalIgnoreCase)) return "一次性设备绑定码";
            if (s.Contains("PRIVATE KEY-----")) return "私钥文本";
            return null;
        }
        private static string Digest(string s)
        {
            using var sha = SHA256.Create();
            return BitConverter.ToString(sha.ComputeHash(Utf8.GetBytes(s))).Replace("-", "");
        }
        internal static string Normalize(string s) => s.Replace("\r\n", "\n").Replace('\r', '\n');

        private void ValidateOutgoing(string normal, bool extended)
        {
            if (!extended && normal.Any(c => c > 255))
                throw new NotSupportedException("对端仅支持 Latin-1，未发送中文");
            if (extended)
            {
                int count = Utf8.GetByteCount(normal.Replace("\n", "\r\n")) + 1;
                if (count > Limit) throw new InvalidDataException("文本超过 256 KiB，请分段复制");
                if (!PullSupported && count > peerPushLimit)
                    throw new NotSupportedException("远端未开放此长度的主动文本发送");
            }
        }

        private void PublishOutgoing(string normal, bool extended)
        {
            manual = retry = notified = false; lastWritten = incoming = null; local = normal;
            if (extended && PullSupported) { Extended(Notify | TextFlag); status("已通知远端，可在目标应用中粘贴"); }
            else SendText();
        }

        internal void Offer(string text, bool userAction)
        {
            SensitiveRequest? prompt = null;
            lock (gate)
            {
                if (!active || !writable || (!userAction && !sending)) return;
                if (text.Length > Limit || text.IndexOf('\0') >= 0) { RetireLocked(); throw new InvalidDataException("剪贴板内容过长或含空字符"); }
                string normal = Normalize(text);
                if (!userAction && (normal == lastWritten || normal == local)) return;
                bool extended = Unicode;
                string? reason = SensitiveReason(normal);
                if (reason != null)
                {
                    if (SensitiveRequested == null) { RetireLocked(); if (userAction) status("此内容包含私密邀请或密钥，不跨设备发送"); return; }
                    try { ValidateOutgoing(normal, extended); } catch { RetireLocked(); throw; }
                    string hash = Digest(normal);
                    if (!userAction && dismissedSensitive.HasValue && dismissedSensitive.Value.Outgoing && dismissedSensitive.Value.Hash == hash)
                    { RetireLocked(); return; }
                    RetireLocked();
                    pendingSensitive = (true, generation, normal, hash);
                    prompt = new SensitiveRequest(true, generation, reason);
                }
                else
                {
                    if (dismissedSensitive.HasValue && dismissedSensitive.Value.Outgoing) dismissedSensitive = null;
                    pendingSensitive = null;
                    try { ValidateOutgoing(normal, extended); } catch { RetireLocked(); throw; }
                    generation++;
                    PublishOutgoing(normal, extended);
                }
            }
            if (prompt.HasValue) SensitiveRequested?.Invoke(prompt.Value);
        }

        internal void ApproveSensitive(int rev, bool allow)
        {
            string? deliver = null;
            lock (gate)
            {
                if (!pendingSensitive.HasValue || pendingSensitive.Value.Revision != rev) return;
                var pending = pendingSensitive.Value;
                pendingSensitive = null;
                if (!allow)
                {
                    dismissedSensitive = (pending.Outgoing, pending.Hash);
                    status(pending.Outgoing ? "已取消发送敏感文本" : "已取消写入远端敏感文本");
                    return;
                }
                if (!active || rev != generation || (pending.Outgoing && !writable))
                {
                    status("剪贴板或会话状态已变化，本次确认已失效");
                    return;
                }
                if (pending.Outgoing)
                {
                    try { ValidateOutgoing(pending.Text, Unicode); PublishOutgoing(pending.Text, Unicode); }
                    catch (Exception ex) { status(ex.Message); }
                }
                else deliver = pending.Text;
            }
            if (deliver != null) Received?.Invoke(deliver);
        }

        internal void Retire() { lock (gate) RetireLocked(); }
        private void RetireLocked()
        {
            generation++; manual = retry = false; lastWritten = null; pendingSensitive = null;
            if (local != null && active && (peer & Notify) != 0) Extended(Notify);
            local = null;
        }

        private void SendText()
        {
            if (local == null || !active || !writable) return;
            if (Unicode)
            {
                byte[] body = Utf8.GetBytes(local.Replace("\n", "\r\n") + "\0");
                byte[] compressed = LiteZlibInflater.Compress(LiteWire.Concat(LiteWire.Word(body.Length), body));
                Extended(Provide | TextFlag, compressed);
            }
            else
            {
                byte[] body = Latin1.GetBytes(local);
                send(LiteWire.Concat(new byte[] { 6, 0, 0, 0 }, LiteWire.Word(body.Length), body));
            }
            status(Unicode ? "已发送 UTF-8 文本" : "已发送 Latin-1 文本");
        }

        private void Extended(int flags, byte[]? data = null)
        {
            data ??= Array.Empty<byte>();
            if (data.Length > Limit - 4) throw new InvalidDataException("剪贴板压缩消息过大");
            send(LiteWire.Concat(new byte[] { 6, 0, 0, 0 }, LiteWire.Word(-4 - data.Length), LiteWire.Word(flags), data));
        }

        internal void Fetch()
        {
            string? deliver = null;
            SensitiveRequest? prompt = null;
            lock (gate)
            {
                if (!active) return;
                if (incoming != null) (deliver, prompt) = PrepareDeliverLocked(incoming, true);
                else
                {
                    manual = true; deadline = Environment.TickCount + 6000;
                    if (notified && (peer & Request) != 0) Ask();
                    else if ((peer & Peek) != 0) { Extended(Peek); status("正在查询远端剪贴板"); }
                    else { manual = false; status("请先在远端复制文本"); }
                }
            }
            if (deliver != null) Received?.Invoke(deliver);
            if (prompt.HasValue) SensitiveRequested?.Invoke(prompt.Value);
        }

        private void Ask()
        {
            if (waiting) { retry = requested != generation; return; }
            waiting = true; requested = generation; deadline = Environment.TickCount + 6000;
            Extended(Request | TextFlag);
        }

        private (string?, SensitiveRequest?) PrepareDeliverLocked(string value, bool isManual)
        {
            manual = false;
            if (!active) return (null, null);
            string? reason = SensitiveReason(value);
            if (reason != null)
            {
                if (SensitiveRequested == null) { status("已忽略远端私密邀请或密钥"); return (null, null); }
                string hash = Digest(value);
                if (!isManual && dismissedSensitive.HasValue && !dismissedSensitive.Value.Outgoing && dismissedSensitive.Value.Hash == hash)
                    return (null, null);
                pendingSensitive = (false, generation, value, hash);
                return (null, new SensitiveRequest(false, generation, reason));
            }
            if (dismissedSensitive.HasValue && !dismissedSensitive.Value.Outgoing) dismissedSensitive = null;
            pendingSensitive = null;
            return (value, null);
        }

        internal void Read(Stream stream)
        {
            LiteWire.Skip(stream, 3);
            int length = LiteWire.I32(stream);
            if (length < -Limit || length > Limit) throw new InvalidDataException("VNC 剪贴板报文超过限制");
            byte[] body = LiteWire.Bytes(stream, Math.Abs(length));
            string? deliver = null;
            SensitiveRequest? prompt = null;
            lock (gate)
            {
                if (length >= 0)
                {
                    generation++; notified = retry = false; pendingSensitive = null;
                    if (Array.IndexOf(body, (byte)0) >= 0) { incoming = null; manual = false; status("远端传统文本含空字符"); return; }
                    incoming = Normalize(Latin1.GetString(body));
                    local = null;
                    if (active && (enabled || manual)) (deliver, prompt) = PrepareDeliverLocked(incoming, manual);
                    else status("收到远端传统文本，可手动取回");
                }
                else
                {
                    using var message = new MemoryStream(body, false);
                    int flags = LiteWire.I32(message);
                    if ((flags & Caps) != 0)
                    {
                        peerPushLimit = 0;
                        for (int i = 0; i < 16; i++)
                        {
                            if ((flags & (1 << i)) == 0) continue;
                            uint lim = unchecked((uint)LiteWire.I32(message));
                            if (i == 0) peerPushLimit = lim;
                        }
                        if (message.Position != message.Length) throw new InvalidDataException("VNC 剪贴板能力格式错误");
                        peer = flags;
                        Extended(Caps | TextFlag | Request | Peek | Notify | Provide, LiteWire.Word(0));
                        status(Unicode ? "剪贴板支持 UTF-8" : "剪贴板仅支持 Latin-1");
                        return;
                    }
                    if (!Unicode) return;
                    switch (flags & ~0xffff)
                    {
                        case Request when (flags & TextFlag) != 0: SendText(); break;
                        case Peek when (peer & Notify) != 0: Extended(Notify | (active && writable && local != null ? TextFlag : 0)); break;
                        case Notify:
                            generation++; incoming = null; pendingSensitive = null;
                            notified = (flags & TextFlag) != 0;
                            if (!notified) { manual = retry = false; break; }
                            local = null;
                            if (active && (enabled || manual) && (peer & Request) != 0) Ask();
                            else status("远端已复制，可取回文本");
                            break;
                        case Provide:
                            bool isManual = manual;
                            bool accept = waiting && requested == generation && active && (manual || enabled);
                            waiting = false; deadline = 0;
                            if (retry && notified && active && (manual || enabled)) { retry = false; Ask(); break; }
                            if (!accept || (flags & 0xffff) != TextFlag) break;
                            try
                            {
                                byte[] plain = LiteZlibInflater.DecompressClipboard(body, 4, body.Length - 4, Limit);
                                if (plain.Length < 5) throw new InvalidDataException();
                                int size = (plain[0] << 24) | (plain[1] << 16) | (plain[2] << 8) | plain[3];
                                if (size < 1 || size > Limit || plain.Length != 4 + size) throw new InvalidDataException();
                                if (plain[4 + size - 1] != 0 || Array.IndexOf(plain, (byte)0, 4, size - 1) >= 0) throw new InvalidDataException();
                                incoming = Normalize(Utf8.GetString(plain, 4, size - 1));
                                (deliver, prompt) = PrepareDeliverLocked(incoming, isManual);
                            }
                            catch { manual = false; status("远端剪贴板格式错误，保留本地内容"); }
                            break;
                    }
                }
            }
            if (deliver != null) Received?.Invoke(deliver);
            if (prompt.HasValue) SensitiveRequested?.Invoke(prompt.Value);
        }
    }

    internal sealed class LiteRfbClient : IDisposable
    {
        private readonly TcpClient tcp = new TcpClient { NoDelay = true };
        private Stream stream = Stream.Null;
        private readonly Action<string> status;
        private readonly LiteRfbPixels pixels;
        private readonly BlockingCollection<byte[]> outbound = new BlockingCollection<byte[]>(128);
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private readonly HashSet<int> heldKeys = new HashSet<int>();
        private readonly object inputGate = new object();
        private int closed, ready, lastX, lastY, lastButtons;
        private bool first = true, announced, fallback, continuous, focused, paused;
        private long receivedBytes, frameCount;
        internal LitePixelSurface Surface { get; } = new LitePixelSurface();
        internal LiteRfbClipboard Clipboard { get; }
        internal LiteVncSecurity Negotiated { get; private set; } = LiteVncSecurity.Auto;
        internal long ReceivedBytes => Interlocked.Read(ref receivedBytes);
        internal long Frames => Interlocked.Read(ref frameCount);
        internal int Width => pixels.Width;
        internal int Height => pixels.Height;
        internal bool Paused => paused;
        internal bool Connected => Volatile.Read(ref ready) != 0 && !stop.IsCancellationRequested;
        internal bool Active => focused && !paused && Connected;

        internal LiteRfbClient(Action<string> status)
        {
            this.status = status;
            pixels = new LiteRfbPixels(Surface);
            Surface.Changed += () => Interlocked.Increment(ref frameCount);
            Clipboard = new LiteRfbClipboard(Send, status);
        }

        internal async Task RunAsync(LiteProfile profile, string password)
        {
            profile.Validate();
            var token = stop.Token;
            Task? writer = null;
            try
            {
                status("正在连接 " + profile.Host + ":" + profile.Port);
                var connectTask = tcp.ConnectAsync(profile.Host, profile.Port);
                if (await Task.WhenAny(connectTask, Task.Delay(14000, token)).ConfigureAwait(false) != connectTask)
                    throw new TimeoutException("连接 VNC 超时");
                await connectTask.ConfigureAwait(false);
                stream = tcp.GetStream();
                var scope = LiteVncNegotiation.Scope((tcp.Client.RemoteEndPoint as IPEndPoint)?.Address);
                await Task.Run(() => Login(profile.Host, password, profile.SecurityMode, scope), token).ConfigureAwait(false);
                Volatile.Write(ref ready, 1);
                status("VNC 已登录 · " + LiteVncNegotiation.SecurityLabel(Negotiated));
                writer = Task.Run(() =>
                {
                    try
                    {
                        foreach (byte[] data in outbound.GetConsumingEnumerable(token))
                        {
                            stream.Write(data, 0, data.Length);
                            stream.Flush();
                        }
                    }
                    catch { Dispose(); }
                }, token);
                Request(false);
                await Task.Run(() => ReadLoop(token), token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (Volatile.Read(ref closed) != 0) { }
            finally
            {
                Dispose();
                if (writer != null) try { await writer.ConfigureAwait(false); } catch { }
                try { stream.Dispose(); } catch { }
                pixels.Dispose();
            }
        }

        private void Login(string name, string password, LiteVncSecurity mode, VncRouteScope scope)
        {
            if (Encoding.ASCII.GetString(LiteWire.Bytes(stream, 12)) != "RFB 003.008\n")
                throw new NotSupportedException("需要支持 RFB 3.8 的 VNC 服务");
            WriteRaw(Encoding.ASCII.GetBytes("RFB 003.008\n"));
            int count = LiteWire.U8(stream);
            if (count == 0) throw new IOException("VNC 服务拒绝连接");
            byte[] types = LiteWire.Bytes(stream, count);
            mode = LiteVncNegotiation.Select(mode, scope, types.Contains((byte)2), types.Contains((byte)19));
            if (mode == LiteVncSecurity.LocalTunnel)
            {
                WriteRaw(new byte[] { 2 });
            }
            else
            {
                WriteRaw(new byte[] { 19 });
                if (LiteWire.U16(stream) != 2) throw new NotSupportedException("需要 VeNCrypt 0.2");
                WriteRaw(new byte[] { 0, 2 });
                if (LiteWire.U8(stream) != 0) throw new IOException("VeNCrypt 协商失败");
                int n = LiteWire.U8(stream);
                bool certificate = false, anonymous = false;
                for (int i = 0; i < n; i++)
                {
                    int offered = LiteWire.I32(stream);
                    certificate |= offered == 261;
                    anonymous |= offered == 258;
                }
                mode = LiteVncNegotiation.Subtype(mode, scope, certificate, anonymous);
                if (mode == LiteVncSecurity.Certificate && string.IsNullOrWhiteSpace(name))
                    throw new ArgumentException("请填写用于 X509Vnc 证书验证的目标名称");
                WriteRaw(LiteWire.Word(mode == LiteVncSecurity.Certificate ? 261 : 258));
                if (LiteWire.U8(stream) != 1) throw new IOException("VNC 服务拒绝指定安全类型");
                if (mode == LiteVncSecurity.Certificate)
                {
                    var tls = new SslStream(stream, false);
                    stream = tls;
                    tls.AuthenticateAsClient(name, null, SslProtocols.Tls12 | (SslProtocols)12288, false);
                }
                else
                {
                    var protocol = new TlsClientProtocol(stream);
                    protocol.Connect(new TigerTls());
                    stream = protocol.Stream;
                }
            }
            Negotiated = mode;
            if (password.Length < 1 || password.Length > 8 || password.Any(c => c == 0 || c > 255))
                throw new ArgumentException("VNC 密码应为 1–8 个 Latin-1 字符");
            byte[] challenge = LiteWire.Bytes(stream, 16);
            byte[] key = new byte[8];
            for (int i = 0; i < password.Length; i++)
                for (int b = 0; b < 8; b++) key[i] |= (byte)(((password[i] >> b) & 1) << (7 - b));
            try
            {
                var des = new DesEngine();
                des.Init(true, new KeyParameter(key));
                des.ProcessBlock(challenge, 0, challenge, 0);
                des.ProcessBlock(challenge, 8, challenge, 8);
                WriteRaw(challenge);
            }
            finally { Array.Clear(key, 0, key.Length); Array.Clear(challenge, 0, challenge.Length); }
            if (LiteWire.I32(stream) != 0) throw new UnauthorizedAccessException("VNC 认证失败，请检查密码");
            WriteRaw(new byte[] { 1 });
            pixels.Resize(LiteWire.U16(stream), LiteWire.U16(stream));
            LiteWire.Skip(stream, 16);
            int len = LiteWire.I32(stream);
            if (len < 0 || len > 65536) throw new InvalidDataException("桌面名称长度无效");
            LiteWire.Skip(stream, len);
            WriteRaw(new byte[] { 0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0 });
            int[] encodings = { 7, 16, 6, 1, 0, -223, -224, -26, -247, -312, -313, LiteRfbClipboard.EncodingId };
            var msg = new List<byte> { 2, 0 };
            msg.AddRange(LiteWire.Short(encodings.Length));
            foreach (int e in encodings) msg.AddRange(LiteWire.Word(e));
            WriteRaw(msg.ToArray());
        }

        private sealed class TigerTls : DefaultTlsClient
        {
            public TigerTls() : base(new BcTlsCrypto()) { }
            protected override ProtocolVersion[] GetSupportedVersions() => new[] { ProtocolVersion.TLSv12 };
            protected override int[] GetSupportedCipherSuites() => new[]
            {
                CipherSuite.TLS_DH_anon_WITH_AES_256_GCM_SHA384, CipherSuite.TLS_DH_anon_WITH_AES_128_GCM_SHA256,
                CipherSuite.TLS_ECDH_anon_WITH_AES_256_CBC_SHA, CipherSuite.TLS_ECDH_anon_WITH_AES_128_CBC_SHA
            };
            public override TlsAuthentication GetAuthentication() => throw new NotSupportedException("此模式仅支持 TLSVnc");
        }

        private sealed class CountedStream : Stream
        {
            private readonly Stream inner;
            private readonly Action<int> onRead;
            internal CountedStream(Stream inner, Action<int> onRead) { this.inner = inner; this.onRead = onRead; }
            public override int Read(byte[] buffer, int offset, int count) { int n = inner.Read(buffer, offset, count); if (n > 0) onRead(n); return n; }
            public override bool CanRead => true;
            public override bool CanSeek => false;
            public override bool CanWrite => false;
            public override long Length => throw new NotSupportedException();
            public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
            public override void Flush() { }
            public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
            public override void SetLength(long value) => throw new NotSupportedException();
            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        }

        private void ReadLoop(CancellationToken token)
        {
            using var input = new BufferedStream(new CountedStream(stream, n => Interlocked.Add(ref receivedBytes, n)), 32768);
            while (!token.IsCancellationRequested)
            {
                switch (LiteWire.U8(input))
                {
                    case 0:
                        LiteWire.U8(input);
                        bool incremental = pixels.Update(input, LiteWire.U16(input));
                        first = false;
                        if (announced && !fallback && (!continuous || !incremental)) StartContinuous();
                        if (!continuous || !incremental) Request(incremental);
                        break;
                    case 1: LiteWire.Skip(input, 3); LiteWire.Skip(input, LiteWire.U16(input) * 6); break;
                    case 2: break;
                    case 3: Clipboard.Read(input); break;
                    case 150:
                        if (continuous) { continuous = false; fallback = true; Request(true); }
                        else if (!fallback) { announced = true; if (!first) StartContinuous(); }
                        break;
                    case 248:
                        LiteWire.Skip(input, 3);
                        int flags = LiteWire.I32(input);
                        byte size = LiteWire.U8(input);
                        if (size > 64) throw new InvalidDataException("VNC 屏障标记过长");
                        byte[] payload = LiteWire.Bytes(input, size);
                        if (flags < 0) Send(LiteWire.Concat(new byte[] { 248, 0, 0, 0 }, LiteWire.Word(flags & 3), new byte[] { size }, payload));
                        break;
                    default: throw new InvalidDataException("VNC 消息类型不受支持");
                }
            }
        }

        private void WriteRaw(byte[] b) { stream.Write(b, 0, b.Length); stream.Flush(); }
        private void StartContinuous()
        {
            continuous = true;
            Send(LiteWire.Concat(new byte[] { 150, 1, 0, 0, 0, 0 }, LiteWire.Short(pixels.Width), LiteWire.Short(pixels.Height)));
        }
        private void Request(bool inc) =>
            Send(LiteWire.Concat(new byte[] { 3, (byte)(inc ? 1 : 0), 0, 0, 0, 0 }, LiteWire.Short(pixels.Width), LiteWire.Short(pixels.Height)));
        private void Send(byte[] data)
        {
            if (Volatile.Read(ref ready) == 0 || stop.IsCancellationRequested) return;
            try
            {
                if (!outbound.TryAdd(data)) { Dispose(); status("VNC 发送队列已满，已断开"); }
            }
            catch (InvalidOperationException) { }
        }

        internal void Focus(bool value, int clipDir)
        {
            lock (inputGate)
            {
                if (focused == value) return;
                if (!value) ReleaseLocked();
                focused = value;
                Clipboard.Mode(Active, (clipDir & 2) != 0, !paused, (clipDir & 1) != 0);
            }
        }

        internal void Pause(bool value, int clipDir)
        {
            lock (inputGate)
            {
                if (paused == value) return;
                if (value) ReleaseLocked();
                paused = value;
                Clipboard.Mode(Active, (clipDir & 2) != 0, !paused, (clipDir & 1) != 0);
            }
        }

        internal void UpdateClipboardDirection(int clipDir)
        {
            lock (inputGate) Clipboard.Mode(Active, (clipDir & 2) != 0, !paused, (clipDir & 1) != 0);
        }

        internal void Pointer(int x, int y, int buttons, int wheel = 0)
        {
            lock (inputGate)
            {
                if (!Active || x < 0 || y < 0 || x >= pixels.Width || y >= pixels.Height) return;
                lastX = x; lastY = y; lastButtons = buttons;
                if (wheel != 0) Send(LiteWire.Concat(new byte[] { 5, (byte)(buttons | (wheel > 0 ? 8 : 16)) }, LiteWire.Short(x), LiteWire.Short(y)));
                Send(LiteWire.Concat(new byte[] { 5, (byte)(buttons & 7) }, LiteWire.Short(x), LiteWire.Short(y)));
            }
        }

        internal void Key(int vk, bool down)
        {
            lock (inputGate)
            {
                if (!Active) return;
                int keysym = MapVirtualKeyToKeysym(vk);
                if (keysym == 0) return;
                if (down) heldKeys.Add(vk);
                else if (!heldKeys.Remove(vk)) return;
                Send(LiteWire.Concat(new byte[] { 4, (byte)(down ? 1 : 0), 0, 0 }, LiteWire.Word(keysym)));
            }
        }

        internal void Chord(params int[] vks)
        {
            foreach (int vk in vks) Key(vk, true);
            for (int i = vks.Length - 1; i >= 0; i--) Key(vks[i], false);
        }

        internal void Text(string value)
        {
            lock (inputGate)
            {
                if (!Active || string.IsNullOrEmpty(value)) return;
                value = value.Replace("\r\n", "\n").Replace('\r', '\n');
                if (value.Length > 4096) return;
                using var ms = new MemoryStream(value.Length * 16);
                for (int i = 0; i < value.Length; i++)
                {
                    int cp = char.IsHighSurrogate(value[i]) && i + 1 < value.Length && char.IsLowSurrogate(value[i + 1])
                        ? char.ConvertToUtf32(value[i], value[++i]) : value[i];
                    int sym = cp == 8 ? 0xff08 : cp == 9 ? 0xff09 : cp == 10 ? 0xff0d : cp <= 255 ? cp : (0x01000000 | cp);
                    byte[] down = LiteWire.Concat(new byte[] { 4, 1, 0, 0 }, LiteWire.Word(sym));
                    byte[] up = LiteWire.Concat(new byte[] { 4, 0, 0, 0 }, LiteWire.Word(sym));
                    ms.Write(down, 0, down.Length);
                    ms.Write(up, 0, up.Length);
                }
                Send(ms.ToArray());
            }
        }

        internal void ReleaseInput() { lock (inputGate) ReleaseLocked(); }
        private void ReleaseLocked()
        {
            foreach (int vk in heldKeys)
            {
                int sym = MapVirtualKeyToKeysym(vk);
                if (sym != 0) Send(LiteWire.Concat(new byte[] { 4, 0, 0, 0 }, LiteWire.Word(sym)));
            }
            heldKeys.Clear();
            if (lastButtons != 0)
            {
                Send(LiteWire.Concat(new byte[] { 5, 0 }, LiteWire.Short(lastX), LiteWire.Short(lastY)));
                lastButtons = 0;
            }
        }

        internal static int MapVirtualKeyToKeysym(int vk) => vk switch
        {
            >= 65 and <= 90 => vk + 32,
            >= 48 and <= 57 => vk,
            >= 112 and <= 123 => 0xffbe + vk - 112,
            8 => 0xff08, 9 => 0xff09, 13 => 0xff0d,
            16 or 160 => 0xffe1, 161 => 0xffe2, 17 or 162 => 0xffe3,
            163 => 0xffe4, 18 or 164 => 0xffe9, 165 => 0xffea,
            20 => 0xffe5, 27 => 0xff1b, 32 => 32,
            33 => 0xff55, 34 => 0xff56, 35 => 0xff57, 36 => 0xff50,
            37 => 0xff51, 38 => 0xff52, 39 => 0xff53, 40 => 0xff54,
            45 => 0xff63, 46 => 0xffff, 91 => 0xffeb, 92 => 0xffec,
            186 => ';', 187 => '=', 188 => ',', 189 => '-', 190 => '.', 191 => '/',
            192 => 96, 219 => '[', 220 => '\\', 221 => ']', 222 => '\'',
            _ => 0
        };

        public void Dispose()
        {
            if (Interlocked.Exchange(ref closed, 1) != 0) return;
            stop.Cancel();
            outbound.CompleteAdding();
            try { tcp.Close(); } catch { }
        }
    }
}
