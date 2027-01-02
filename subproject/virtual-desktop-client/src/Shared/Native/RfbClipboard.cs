using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;

namespace VirtualDesktopClient.Native;

// 敏感文本一次性确认请求，绝不携带或记录正文内容。
internal readonly record struct SensitiveClipboardRequest(bool Outgoing,int Revision,string Reason);

// 每个连接单独持有通知与快照。连接关闭或权限收回时丢弃，绝不回读下一会话的剪贴板。
internal sealed class RfbClipboard(Action<byte[]> send, Action<string> status)
{
    internal const int Limit = 262144;
    internal const int EncodingId = unchecked((int)0xc0a1e5ce);
    private const int Text = 1, Caps = 1 << 24, Request = 1 << 25, Peek = 1 << 26,
        Notify = 1 << 27, Provide = 1 << 28;
    private static readonly UTF8Encoding Utf8 = new(false, true);
    private readonly object gate = new();
    private int peer, generation;
    private uint peerPushLimit;
    private string? incoming, local, lastWritten;
    private (bool Outgoing, int Revision, string Text, string Hash)? pendingSensitive;
    private (bool Outgoing, string Hash)? dismissedSensitive;
    private bool notified, waiting, manual, retry, active, enabled, writable;
    private int requested;
    private bool sending;
    private long deadline;
    internal int Revision {get{lock(gate)return generation;}}
    internal bool IsCurrent(int revision){lock(gate)return active && revision==generation;}
    internal void Written(int revision,string text)
    {
        lock(gate)if(active && revision==generation)lastWritten=Normalize(text);
    }
    internal void Poll()
    {
        lock(gate)
        {
            if((!waiting && !manual) || deadline==0 || Environment.TickCount64<deadline)return;
            // 线上没有请求标识。超时后仍须等旧响应消耗完，避免把迟到文本当作下一次回复。
            generation++;manual=retry=false;deadline=0;pendingSensitive=null;
            status("远端剪贴板响应超时，保留本地内容。可在远端重新复制或重连");
        }
    }
    internal event Action<string>? Received;
    internal event Action<SensitiveClipboardRequest>? SensitiveRequested;
    internal bool Unicode { get { lock(gate) return (peer & (Text|Provide)) == (Text|Provide); } }
    private bool PullSupported=>(peer&(Text|Notify|Request))==(Text|Notify|Request);
    internal string Label
    {
        get
        {
            lock(gate)return !Unicode?"传统 Latin-1":PullSupported?"UTF-8 双向":
                peerPushLimit>0?"UTF-8 限量":"仅接收 UTF-8";
        }
    }
    internal bool CanRead { get { lock(gate) return incoming != null || notified; } }
    internal void Mode(bool focused, bool automatic, bool allowSend,bool? autoSend=null)
    {
        lock(gate)
        {
            bool sendAuto=autoSend??automatic;
            if(active==focused && enabled==automatic && writable==allowSend && sending==sendAuto)return;
            generation++;
            bool resumed = focused && !active;
            bool stoppedSending=sending && !sendAuto;
            active = focused; enabled = automatic; writable = allowSend;sending=sendAuto;
            manual=retry=false;pendingSensitive=null;
            if (!writable || !active || stoppedSending)
            {
                if (local != null && (peer & Notify) != 0) Extended(Notify);
                local = null;
            }
            if (!active)lastWritten=null;
            if (resumed && notified) status("远端有剪贴板更新，可手动取回");
        }
    }

    private void ValidateOutgoing(string normal, bool extended)
    {
        if (!extended && normal.Any(c => c > 255))
            throw new NotSupportedException("对端尚未支持 UTF-8 剪贴板，未发送中文，请使用支持扩展的 VNC 服务");
        if (extended)
        {
            int count;
            try { count = Utf8.GetByteCount(normal.Replace("\n", "\r\n")) + 1; }
            catch (EncoderFallbackException) { throw new InvalidDataException("文本中含有无效的 Unicode 字符"); }
            if (count > Limit) throw new InvalidDataException("文本超过 256 KiB，请分段复制");
            if (!PullSupported && count > peerPushLimit)
                throw new NotSupportedException("远端未开放此长度的主动文本发送，已保留本机内容");
        }
    }

    private void PublishOutgoing(string normal, bool extended)
    {
        manual = retry = notified = false; lastWritten = incoming = null; local = normal;
        if (extended && PullSupported)
        {
            Extended(Notify | Text);
            status("已通知远端，可在目标应用中粘贴");
        }
        else SendText();
    }

    internal void Offer(string text, bool userAction)
    {
        SensitiveClipboardRequest? prompt = null;
        lock(gate)
        {
            if (!active || !writable || (!userAction && !sending)) return;
            if (text.Length > Limit || text.Contains('\0'))
            {
                RetireLocked();
                throw new InvalidDataException("剪贴板内容过长或包含空字符");
            }
            string normal = Normalize(text);
            if (!userAction && (normal == lastWritten || normal == local)) return;
            bool extended = Unicode;
            if (SensitiveReason(normal) is { } reason)
            {
                if (SensitiveRequested == null)
                {
                    RetireLocked();
                    if (userAction) status("此内容包含私密邀请或密钥，不跨设备发送");
                    return;
                }
                try { ValidateOutgoing(normal, extended); }
                catch { RetireLocked(); throw; }
                string hash = Digest(normal);
                if (!userAction && dismissedSensitive == (true, hash))
                {
                    RetireLocked();
                    return;
                }
                // 撤回先前未读快照并冻结本次版本，等待界面决定「仅本次复制」或「取消」。
                RetireLocked();
                pendingSensitive = (true, generation, normal, hash);
                prompt = new SensitiveClipboardRequest(true, generation, reason);
            }
            else
            {
                if (dismissedSensitive?.Outgoing == true) dismissedSensitive = null;
                pendingSensitive = null;
                try { ValidateOutgoing(normal, extended); }
                catch { RetireLocked(); throw; }
                generation++;
                PublishOutgoing(normal, extended);
            }
        }
        if (prompt is { } request) SensitiveRequested?.Invoke(request);
    }

    internal void ApproveSensitive(int revision, bool allow)
    {
        string? deliver = null;
        lock(gate)
        {
            if (pendingSensitive is not { } pending || pending.Revision != revision) return;
            pendingSensitive = null;
            if (!allow)
            {
                dismissedSensitive = (pending.Outgoing, pending.Hash);
                status(pending.Outgoing ? "已取消发送敏感文本" : "已取消写入远端敏感文本");
                return;
            }
            if (!active || revision != generation || (pending.Outgoing && !writable))
            {
                status("剪贴板或会话状态已变化，本次敏感文本确认已失效");
                return;
            }
            if (pending.Outgoing)
            {
                bool extended = Unicode;
                try { ValidateOutgoing(pending.Text, extended); }
                catch (Exception ex) { status(ex.Message); return; }
                PublishOutgoing(pending.Text, extended);
            }
            else
            {
                deliver = pending.Text;
            }
        }
        if (deliver != null) Received?.Invoke(deliver);
    }

    // 新的本地内容被明确排除时，撤回可延迟读取的旧快照。
    internal void Retire()
    {
        lock(gate) RetireLocked();
    }
    private void RetireLocked()
    {
        generation++; manual=retry=false; lastWritten=null; pendingSensitive=null;
        if(local!=null && active && (peer&Notify)!=0)Extended(Notify);
        local=null;
    }

    internal static string? SensitiveReason(string s)
    {
        if (VirtualDesktopClient.Shared.ClipboardImageTransfer.PrivateInvite(s)) return "私密邀请或短期令牌";
        if (s.TrimStart().StartsWith("aasc-bind://", StringComparison.OrdinalIgnoreCase)) return "一次性设备绑定码";
        if (s.Contains("PRIVATE KEY-----", StringComparison.Ordinal)) return "私钥文本";
        return null;
    }
    private static string Digest(string s) => Convert.ToHexString(SHA256.HashData(Utf8.GetBytes(s)));
    internal static string Normalize(string s) => s.Replace("\r\n", "\n").Replace('\r', '\n');

    private void SendText()
    {
        if (local == null || !active || !writable) return;
        if (Unicode)
        {
            byte[] body = Utf8.GetBytes(local.Replace("\n","\r\n") + "\0");
            using var output = new MemoryStream();
            using (var z = new ZLibStream(output, CompressionLevel.Fastest, true))
            {
                z.Write(Wire.Word(body.Length));
                z.Write(body);
            }
            Extended(Provide | Text, output.ToArray());
        }
        else
        {
            byte[] body = Encoding.Latin1.GetBytes(local);
            send([6,0,0,0,..Wire.Word(body.Length),..body]);
        }
        status(Unicode ? "已发送 UTF-8 文本" : "已发送 Latin-1 文本");
    }

    private void Extended(int flags, byte[]? data = null)
    {
        data ??= [];
        if (data.Length > Limit - 4) throw new InvalidDataException("剪贴板压缩消息过大");
        send([6,0,0,0,..Wire.Word(-4-data.Length),..Wire.Word(flags),..data]);
    }

    internal void Fetch()
    {
        string? deliver = null;
        SensitiveClipboardRequest? prompt = null;
        lock(gate)
        {
            if (!active) return;
            if (incoming != null)
            {
                (deliver, prompt) = PrepareDeliverLocked(incoming, true);
            }
            else
            {
                manual = true; deadline = Environment.TickCount64 + 6000;
                if (notified && (peer & Request) != 0) Ask();
                else if ((peer & Peek) != 0) { Extended(Peek); status("正在查询远端剪贴板"); }
                else { manual = false; status("请先在远端复制文本"); }
            }
        }
        if (deliver != null) Received?.Invoke(deliver);
        if (prompt is { } request) SensitiveRequested?.Invoke(request);
    }
    private void Ask()
    {
        if (waiting) { retry = requested != generation; return; }
        waiting = true; requested = generation;deadline=Environment.TickCount64+6000;
        Extended(Request | Text);
    }
    private (string? Deliver, SensitiveClipboardRequest? Prompt) PrepareDeliverLocked(string value, bool isManual)
    {
        manual = false;
        if (!active) return (null, null);
        if (SensitiveReason(value) is { } reason)
        {
            if (SensitiveRequested == null)
            {
                status("已忽略远端私密邀请或密钥");
                return (null, null);
            }
            string hash = Digest(value);
            if (!isManual && dismissedSensitive == (false, hash)) return (null, null);
            pendingSensitive = (false, generation, value, hash);
            return (null, new SensitiveClipboardRequest(false, generation, reason));
        }
        if (dismissedSensitive?.Outgoing == false) dismissedSensitive = null;
        pendingSensitive = null;
        return (value, null);
    }

    // 长度符号区分传统 CutText 和扩展动作，不根据内容猜测编码。
    internal void Read(Stream stream)
    {
        stream.SkipBytes(3);
        int length = stream.I32();
        if (length < -Limit || length > Limit) throw new InvalidDataException("VNC 剪贴板报文超过限制");
        byte[] body = stream.Bytes(Math.Abs(length));
        string? deliver = null;
        SensitiveClipboardRequest? prompt = null;
        lock(gate)
        {
            if (length >= 0)
            {
                generation++;notified=retry=false;pendingSensitive=null;
                if(body.AsSpan().Contains((byte)0))
                {
                    incoming=null;manual=false;
                    status("远端传统文本含空字符，保留本地内容");return;
                }
                incoming = Normalize(Encoding.Latin1.GetString(body));
                local = null;
                if (active && (enabled || manual)) (deliver, prompt) = PrepareDeliverLocked(incoming, manual);
                else status("收到远端传统文本，可手动取回");
            }
            else
            {
                using var message = new MemoryStream(body, false);
                int flags = message.I32();
                if ((flags & Caps) != 0)
                {
                    peerPushLimit=0;
                    for(int i=0;i<16;i++)
                    {
                        if((flags&(1<<i))==0)continue;
                        uint limit=unchecked((uint)message.I32());
                        if(i==0)peerPushLimit=limit;
                    }
                    if (message.Position != message.Length) throw new InvalidDataException("VNC 剪贴板能力格式错误");
                    peer = flags;
                    Extended(Caps | Text | Request | Peek | Notify | Provide, Wire.Word(0));
                    status(Unicode ? "剪贴板支持 UTF-8" : "剪贴板仅支持 Latin-1");
                    return;
                }
                if (!Unicode) return;
                switch (flags & ~0xffff)
                {
                    case Request when (flags & Text) != 0:
                        SendText();
                        break;
                    case Peek when (peer & Notify) != 0:
                        Extended(Notify | (active && writable && local != null ? Text : 0));
                        break;
                    case Notify:
                        generation++;
                        incoming = null;
                        pendingSensitive = null;
                        notified = (flags & Text) != 0;
                        if (!notified) { manual = retry = false; break; }
                        local = null;
                        if (active && (enabled || manual) && (peer & Request) != 0) Ask();
                        else status("远端已复制，可取回文本");
                        break;
                    case Provide:
                        bool isManual = manual;
                        bool accept = waiting && requested == generation && active && (manual || enabled);
                        waiting = false;deadline=0;
                        if (retry && notified && active && (manual || enabled)) { retry = false; Ask(); break; }
                        if (!accept || (flags & 0xffff) != Text) break;
                        try
                        {
                            // 缺失流尾的 zlib 不得被当作恰好读完的合法文本。
                            using var source=new CompressedText(body);
                            using var z = new ZLibStream(source, CompressionMode.Decompress);
                            int size = z.I32();
                            if (size is < 1 or > Limit) throw new InvalidDataException();
                            var bytes = z.Bytes(size);
                            if (bytes[^1] != 0 || bytes.AsSpan(0,size-1).Contains((byte)0) || z.ReadByte() != -1)
                                throw new InvalidDataException();
                            incoming = Normalize(Utf8.GetString(bytes,0,size-1));
                            (deliver, prompt) = PrepareDeliverLocked(incoming, isManual);
                        }
                        catch (Exception ex) when (ex is InvalidDataException or EndOfStreamException or DecoderFallbackException)
                        {
                            manual = false;
                            status("远端剪贴板格式错误，保留本地内容");
                        }
                        break;
                }
            }
        }
        if (deliver != null) Received?.Invoke(deliver);
        if (prompt is { } request) SensitiveRequested?.Invoke(request);
    }
    private sealed class CompressedText(byte[] body):MemoryStream(body,4,body.Length-4,false)
    {
        // TigerVNC 的 Extended Clipboard 使用 Z_SYNC_FLUSH，以空的未压缩块收尾。
        // 也接受带完整 Z_FINISH 尾部的对端。其余截断流不按成功处理。
        private readonly bool flushed=body.AsSpan().EndsWith(new byte[]{0,0,255,255});
        public override int Read(byte[] buffer,int offset,int count)
        {
            int n=base.Read(buffer,offset,count);
            return n>0 || flushed || count==0?n:throw new EndOfStreamException();
        }
        public override int Read(Span<byte> buffer)
        {
            int n=base.Read(buffer);
            return n>0 || flushed || buffer.Length==0?n:throw new EndOfStreamException();
        }
    }
}

internal static class Wire
{
    internal static byte[] Word(int i) { var b = new byte[4]; BinaryPrimitives.WriteInt32BigEndian(b,i); return b; }
    internal static byte[] Short(int i) { var b = new byte[2]; BinaryPrimitives.WriteUInt16BigEndian(b,checked((ushort)i)); return b; }
    internal static byte U8(this Stream s) => s.ReadByte() is int v && v>=0 ? (byte)v : throw new EndOfStreamException();
    internal static int U16(this Stream s) { Span<byte> b=stackalloc byte[2]; s.ReadExactly(b); return BinaryPrimitives.ReadUInt16BigEndian(b); }
    internal static int I32(this Stream s) { Span<byte> b=stackalloc byte[4]; s.ReadExactly(b); return BinaryPrimitives.ReadInt32BigEndian(b); }
    internal static byte[] Bytes(this Stream s, int count)
    {
        if (count is < 0 or > 16777216) throw new InvalidDataException("报文长度无效");
        byte[] data = new byte[count]; s.ReadExactly(data); return data;
    }
    internal static void SkipBytes(this Stream s, int count)
    {
        if(count < 0 || count > 67108864)throw new InvalidDataException("报文长度无效");
        Span<byte> b=stackalloc byte[1024];
        while(count>0){int n=Math.Min(count,b.Length);s.ReadExactly(b[..n]);count-=n;}
    }
}
