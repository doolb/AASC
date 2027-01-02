using System.Buffers.Binary;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using VirtualDesktop.Server.Platform;

namespace Aasc.LinuxUnifiedHost;

/// <summary>
/// TigerVNC Xvnc 1.16+ 在无 VNC 客户端连接时会将 VNCServerST::frameTimer 降至 1000ms（1 FPS），
/// 导致走 DRI3/Present 垂直同步的应用（glxgears/浏览器/Qt 等）帧率被锁死在 1 FPS。
/// 本模块在当前 DISPLAY 属于本用户 Xvnc 且存在活动 VD 会话时，通过本机回环建立一条
/// 仅完成认证与 ClientInit(shared=1)、不请求帧缓冲也不发输入的极简 RFB 3.8 连接，
/// 稳态流量 0 字节，恢复 60 FPS 刷新；VD 断开或切至普通 Xorg 后立即释放连接恢复节能。
/// </summary>
[SupportedOSPlatform("linux")]
internal sealed class XvncRefreshKeepalive : IDisposable
{
    private readonly Action<string> report;
    private readonly object gate = new();
    private int activeLeases;
    private long generation;
    private CancellationTokenSource? loopCancel;
    private TcpClient? activeSocket;
    private bool disposed;

    [DllImport("libc")]
    private static extern uint geteuid();

    internal XvncRefreshKeepalive(Action<string> report) => this.report = report;

    /// <summary>活动 VD 会话（办公模式或原协议）获取保活租约；引用计数 0 -> 1 时启动回环保活。</summary>
    internal IDisposable Acquire()
    {
        lock (gate)
        {
            if (disposed) return EmptyLease.Instance;
            activeLeases++;
            if (activeLeases == 1) RestartLoopLocked();
        }
        return new Lease(this);
    }

    /// <summary>切换 X11 DISPLAY 后立刻释放旧连接，若仍有活动会话则按新 DISPLAY 重新判定。</summary>
    internal void OnDisplayChanged()
    {
        lock (gate)
        {
            if (disposed) return;
            StopLoopLocked();
            if (activeLeases > 0) RestartLoopLocked();
        }
    }

    private void ReleaseLease()
    {
        lock (gate)
        {
            if (activeLeases <= 0) return;
            activeLeases--;
            if (activeLeases == 0) StopLoopLocked();
        }
    }

    private void RestartLoopLocked()
    {
        StopLoopLocked();
        long currentGen = ++generation;
        CancellationTokenSource cts = new();
        loopCancel = cts;
        _ = Task.Run(() => RunLoopAsync(currentGen, cts.Token));
    }

    private void StopLoopLocked()
    {
        generation++;
        CancellationTokenSource? cts = loopCancel;
        loopCancel = null;
        try { cts?.Cancel(); } catch (Exception) { }
        try { cts?.Dispose(); } catch (Exception) { }
        TcpClient? sock = activeSocket;
        activeSocket = null;
        if (sock != null)
        {
            try { sock.Close(); } catch (Exception) { }
            try { sock.Dispose(); } catch (Exception) { }
        }
    }

    private async Task RunLoopAsync(long expectedGen, CancellationToken token)
    {
        int backoffMs = 1000;
        while (!token.IsCancellationRequested)
        {
            string? display = X11Connection.TryReadCurrentDisplay();
            XvncEndpoint? endpoint = DetectCurrentUserXvnc(display);
            if (endpoint == null)
            {
                // 普通 Xorg（如 :0）或未找到本用户 Xvnc，直接退出本轮循环，不建立任何连接。
                return;
            }

            TcpClient? client = null;
            try
            {
                client = new TcpClient { NoDelay = true };
                using (CancellationTokenSource connectCts = CancellationTokenSource.CreateLinkedTokenSource(token))
                {
                    connectCts.CancelAfter(2500);
                    await client.ConnectAsync(IPAddress.Loopback, endpoint.Port, connectCts.Token).ConfigureAwait(false);
                }

                lock (gate)
                {
                    if (disposed || token.IsCancellationRequested || generation != expectedGen)
                    {
                        client.Dispose();
                        return;
                    }
                    activeSocket = client;
                }

                NetworkStream stream = client.GetStream();
                await PerformMinimalHandshakeAsync(stream, endpoint.PasswdPath, token).ConfigureAwait(false);
                report($"xvnc keepalive ready display={endpoint.Display} port={endpoint.Port}");
                backoffMs = 1000;

                // 静默排空服务端偶发消息（如 Bell/ServerCutText），绝不发送 FramebufferUpdateRequest 或输入。
                byte[] sink = new byte[512];
                while (!token.IsCancellationRequested)
                {
                    int read = await stream.ReadAsync(sink, token).ConfigureAwait(false);
                    if (read <= 0) break;
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested)
            {
                break;
            }
            catch (Exception error)
            {
                report($"xvnc keepalive retry display={endpoint.Display} port={endpoint.Port} err={error.GetBaseException().GetType().Name}");
            }
            finally
            {
                lock (gate)
                {
                    if (ReferenceEquals(activeSocket, client)) activeSocket = null;
                }
                if (client != null)
                {
                    try { client.Close(); } catch (Exception) { }
                    try { client.Dispose(); } catch (Exception) { }
                }
            }

            if (token.IsCancellationRequested) break;
            try { await Task.Delay(backoffMs, token).ConfigureAwait(false); }
            catch (OperationCanceledException) { break; }
            backoffMs = Math.Min(backoffMs * 2, 10000);
        }
        report("xvnc keepalive stopped");
    }

    internal sealed record XvncEndpoint(string Display, int Port, string? PasswdPath);

    /// <summary>检查当前 DISPLAY 是否对应本用户运行的 Xvnc 进程，并提取 rfbport 与 rfbauth。</summary>
    internal static XvncEndpoint? DetectCurrentUserXvnc(string? display)
    {
        if (!TryParseDisplayNumber(display, out int displayNumber)) return null;
        string canonical = ":" + displayNumber.ToString(CultureInfo.InvariantCulture);
        uint uid = geteuid();
        if (!Directory.Exists("/proc")) return null;

        foreach (string dir in Directory.EnumerateDirectories("/proc"))
        {
            string name = Path.GetFileName(dir);
            if (name.Length == 0 || !char.IsAsciiDigit(name[0])) continue;
            if (!IsOwnedByUid(Path.Combine(dir, "status"), uid)) continue;
            string[]? argv = ReadProcCmdline(Path.Combine(dir, "cmdline"));
            if (argv == null) continue;
            XvncEndpoint? parsed = ParseXvncArgs(argv, canonical, displayNumber);
            if (parsed != null) return parsed;
        }
        return null;
    }

    internal static bool TryParseDisplayNumber(string? display, out int displayNumber)
    {
        displayNumber = -1;
        if (string.IsNullOrWhiteSpace(display)) return false;
        string trimmed = display.Trim();
        int colon = trimmed.LastIndexOf(':');
        if (colon < 0 || colon + 1 >= trimmed.Length) return false;
        // 仅允许本地回环/Unix DISPLAY（如 ":1" 或 ":1.0"），拒绝远程主机 DISPLAY。
        if (colon > 0 && !string.Equals(trimmed[..colon], "localhost", StringComparison.OrdinalIgnoreCase))
            return false;
        string tail = trimmed[(colon + 1)..];
        int dot = tail.IndexOf('.');
        if (dot >= 0) tail = tail[..dot];
        return int.TryParse(tail, NumberStyles.None, CultureInfo.InvariantCulture, out displayNumber)
            && displayNumber is >= 0 and <= 999;
    }

    internal static XvncEndpoint? ParseXvncArgs(string[] argv, string canonicalDisplay, int displayNumber)
    {
        if (argv.Length < 2) return null;
        string exe = Path.GetFileName(argv[0]);
        if (!string.Equals(exe, "Xvnc", StringComparison.Ordinal) &&
            !string.Equals(exe, "Xtigervnc", StringComparison.Ordinal))
            return null;

        bool matchedDisplay = false;
        int port = 5900 + displayNumber;
        string? rfbAuth = null;

        for (int i = 1; i < argv.Length; i++)
        {
            string arg = argv[i];
            if (string.Equals(arg, canonicalDisplay, StringComparison.Ordinal))
            {
                matchedDisplay = true;
                continue;
            }
            if ((string.Equals(arg, "-rfbport", StringComparison.Ordinal) ||
                 string.Equals(arg, "--rfbport", StringComparison.Ordinal)) && i + 1 < argv.Length)
            {
                if (int.TryParse(argv[++i], NumberStyles.None, CultureInfo.InvariantCulture, out int p) && p is >= 1024 and <= 65535)
                    port = p;
                continue;
            }
            if (arg.StartsWith("-rfbport=", StringComparison.Ordinal) &&
                int.TryParse(arg["-rfbport=".Length..], NumberStyles.None, CultureInfo.InvariantCulture, out int eqPort) &&
                eqPort is >= 1024 and <= 65535)
            {
                port = eqPort;
                continue;
            }
            if ((string.Equals(arg, "-rfbauth", StringComparison.Ordinal) ||
                 string.Equals(arg, "--rfbauth", StringComparison.Ordinal) ||
                 string.Equals(arg, "-PasswordFile", StringComparison.OrdinalIgnoreCase)) && i + 1 < argv.Length)
            {
                rfbAuth = argv[++i];
                continue;
            }
            if (arg.StartsWith("-rfbauth=", StringComparison.Ordinal))
            {
                rfbAuth = arg["-rfbauth=".Length..];
            }
        }

        if (!matchedDisplay) return null;
        if (string.IsNullOrWhiteSpace(rfbAuth))
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string[] defaults =
            [
                Path.Combine(home, ".config", "tigervnc", "passwd"),
                Path.Combine(home, ".vnc", "passwd")
            ];
            rfbAuth = defaults.FirstOrDefault(File.Exists);
        }
        return new XvncEndpoint(canonicalDisplay, port, rfbAuth);
    }

    private static bool IsOwnedByUid(string statusPath, uint uid)
    {
        try
        {
            foreach (string line in File.ReadLines(statusPath))
            {
                if (!line.StartsWith("Uid:", StringComparison.Ordinal)) continue;
                string[] parts = line[4..].Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
                return parts.Length > 0 && uint.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out uint procUid) && procUid == uid;
            }
        }
        catch (Exception) { }
        return false;
    }

    private static string[]? ReadProcCmdline(string cmdlinePath)
    {
        try
        {
            byte[] raw = File.ReadAllBytes(cmdlinePath);
            if (raw.Length == 0) return null;
            List<string> args = [];
            int start = 0;
            for (int i = 0; i < raw.Length; i++)
            {
                if (raw[i] != 0) continue;
                if (i > start) args.Add(Encoding.UTF8.GetString(raw, start, i - start));
                start = i + 1;
            }
            if (start < raw.Length) args.Add(Encoding.UTF8.GetString(raw, start, raw.Length - start));
            return args.Count > 0 ? args.ToArray() : null;
        }
        catch (Exception) { return null; }
    }

    /// <summary>执行最小 RFB 3.8 握手与认证，发送 ClientInit(shared=1) 并读完 ServerInit，不请求画面。</summary>
    private static async Task PerformMinimalHandshakeAsync(NetworkStream stream, string? passwdPath, CancellationToken token)
    {
        using CancellationTokenSource hsCts = CancellationTokenSource.CreateLinkedTokenSource(token);
        hsCts.CancelAfter(5000);
        CancellationToken hsToken = hsCts.Token;

        byte[] version = new byte[12];
        await ReadExactAsync(stream, version, hsToken).ConfigureAwait(false);
        if (version[0] != (byte)'R' || version[1] != (byte)'F' || version[2] != (byte)'B' || version[3] != (byte)' ')
            throw new InvalidDataException("rfb_invalid_banner");
        await stream.WriteAsync("RFB 003.008\n"u8.ToArray(), hsToken).ConfigureAwait(false);

        byte[] countBuf = new byte[1];
        await ReadExactAsync(stream, countBuf, hsToken).ConfigureAwait(false);
        int typeCount = countBuf[0];
        if (typeCount == 0) throw new InvalidOperationException("rfb_rejected");
        byte[] types = new byte[typeCount];
        await ReadExactAsync(stream, types, hsToken).ConfigureAwait(false);

        if (Array.IndexOf(types, (byte)1) >= 0)
        {
            // SecurityType None (1)
            await stream.WriteAsync(new byte[] { 1 }, hsToken).ConfigureAwait(false);
        }
        else if (Array.IndexOf(types, (byte)2) >= 0)
        {
            // SecurityType VncAuth (2)
            if (string.IsNullOrWhiteSpace(passwdPath) || !File.Exists(passwdPath))
                throw new FileNotFoundException("vnc_passwd_missing");
            byte[] stored = await File.ReadAllBytesAsync(passwdPath, hsToken).ConfigureAwait(false);
            if (stored.Length < 8) throw new InvalidDataException("vnc_passwd_invalid");
            byte[] plainPassword = DecryptVncPasswd(stored.AsSpan(0, 8));
            try
            {
                await stream.WriteAsync(new byte[] { 2 }, hsToken).ConfigureAwait(false);
                byte[] challenge = new byte[16];
                await ReadExactAsync(stream, challenge, hsToken).ConfigureAwait(false);
                byte[] response = EncryptVncChallenge(challenge, plainPassword);
                await stream.WriteAsync(response, hsToken).ConfigureAwait(false);
            }
            finally
            {
                Array.Clear(plainPassword, 0, plainPassword.Length);
                Array.Clear(stored, 0, stored.Length);
            }
        }
        else
        {
            throw new NotSupportedException("rfb_security_unsupported");
        }

        byte[] secResult = new byte[4];
        await ReadExactAsync(stream, secResult, hsToken).ConfigureAwait(false);
        if (BinaryPrimitives.ReadUInt32BigEndian(secResult) != 0)
            throw new UnauthorizedAccessException("rfb_auth_failed");

        // ClientInit: shared-flag = 1，避免踢掉真实的 VNC 客户端。
        await stream.WriteAsync(new byte[] { 1 }, hsToken).ConfigureAwait(false);

        // ServerInit: 24 字节头（宽、高、16 字节像素格式、4 字节名称长度）+ 桌面名。
        byte[] serverInit = new byte[24];
        await ReadExactAsync(stream, serverInit, hsToken).ConfigureAwait(false);
        uint nameLen = BinaryPrimitives.ReadUInt32BigEndian(serverInit.AsSpan(20, 4));
        if (nameLen > 65536) throw new InvalidDataException("rfb_name_too_long");
        if (nameLen > 0)
        {
            byte[] nameBuf = new byte[nameLen];
            await ReadExactAsync(stream, nameBuf, hsToken).ConfigureAwait(false);
        }
    }

    private static async Task ReadExactAsync(Stream stream, byte[] buffer, CancellationToken token)
    {
        int offset = 0;
        while (offset < buffer.Length)
        {
            int n = await stream.ReadAsync(buffer.AsMemory(offset, buffer.Length - offset), token).ConfigureAwait(false);
            if (n <= 0) throw new EndOfStreamException("rfb_eof");
            offset += n;
        }
    }

    // 标准 VNC passwd 混淆固定密钥（已按 RFB d3des 位序反转，等价于标准 FIPS-46 DES 密钥 E84AD660C4721AE0）。
    private static readonly byte[] VncFixedKeyReversed = [0xE8, 0x4A, 0xD6, 0x60, 0xC4, 0x72, 0x1A, 0xE0];

    /// <summary>解密 8 字节 VNC passwd 文件内容为 8 字节零填充明文密码。</summary>
    internal static byte[] DecryptVncPasswd(ReadOnlySpan<byte> stored8)
    {
        if (stored8.Length < 8) throw new ArgumentException("stored8");
        ulong block = BinaryPrimitives.ReadUInt64BigEndian(stored8);
        ulong plain = ManagedDes.TransformBlock(block, VncFixedKeyReversed, encrypt: false);
        byte[] result = new byte[8];
        BinaryPrimitives.WriteUInt64BigEndian(result, plain);
        return result;
    }

    /// <summary>使用 RFB VncAuth 规范对 16 字节挑战做 DES-ECB 加密（密钥每字节按位反转）。</summary>
    internal static byte[] EncryptVncChallenge(ReadOnlySpan<byte> challenge16, ReadOnlySpan<byte> password)
    {
        if (challenge16.Length != 16) throw new ArgumentException("challenge16");
        byte[] key = new byte[8];
        int copyLen = Math.Min(8, password.Length);
        for (int i = 0; i < copyLen; i++) key[i] = ReverseBits(password[i]);
        try
        {
            byte[] output = new byte[16];
            ulong b0 = ManagedDes.TransformBlock(BinaryPrimitives.ReadUInt64BigEndian(challenge16.Slice(0, 8)), key, encrypt: true);
            ulong b1 = ManagedDes.TransformBlock(BinaryPrimitives.ReadUInt64BigEndian(challenge16.Slice(8, 8)), key, encrypt: true);
            BinaryPrimitives.WriteUInt64BigEndian(output.AsSpan(0, 8), b0);
            BinaryPrimitives.WriteUInt64BigEndian(output.AsSpan(8, 8), b1);
            return output;
        }
        finally { Array.Clear(key, 0, key.Length); }
    }

    internal static byte ReverseBits(byte value)
    {
        byte r = 0;
        for (int i = 0; i < 8; i++)
            r = (byte)((r << 1) | ((value >> i) & 1));
        return r;
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
            activeLeases = 0;
            StopLoopLocked();
        }
    }

    private sealed class EmptyLease : IDisposable
    {
        internal static readonly EmptyLease Instance = new();
        public void Dispose() { }
    }

    private sealed class Lease(XvncRefreshKeepalive owner) : IDisposable
    {
        private int released;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref released, 1) == 0) owner.ReleaseLease();
        }
    }

    /// <summary>
    /// 纯托管标准 FIPS-46 DES 单块加解密，仅用于兼容本地 TigerVNC RFB VncAuth 协议，
    /// 避免 OpenSSL 3.x 默认禁用 legacy provider 时 .NET DES.Create() 抛 PlatformNotSupportedException。
    /// </summary>
    internal static class ManagedDes
    {
        private static readonly byte[] Ip =
        [
            58,50,42,34,26,18,10,2, 60,52,44,36,28,20,12,4,
            62,54,46,38,30,22,14,6, 64,56,48,40,32,24,16,8,
            57,49,41,33,25,17,9,1,  59,51,43,35,27,19,11,3,
            61,53,45,37,29,21,13,5, 63,55,47,39,31,23,15,7
        ];
        private static readonly byte[] Fp =
        [
            40,8,48,16,56,24,64,32, 39,7,47,15,55,23,63,31,
            38,6,46,14,54,22,62,30, 37,5,45,13,53,21,61,29,
            36,4,44,12,52,20,60,28, 35,3,43,11,51,19,59,27,
            34,2,42,10,50,18,58,26, 33,1,41,9,49,17,57,25
        ];
        private static readonly byte[] Pc1 =
        [
            57,49,41,33,25,17,9,  1,58,50,42,34,26,18,
            10,2,59,51,43,35,27,  19,11,3,60,52,44,36,
            63,55,47,39,31,23,15, 7,62,54,46,38,30,22,
            14,6,61,53,45,37,29,  21,13,5,28,20,12,4
        ];
        private static readonly byte[] Pc2 =
        [
            14,17,11,24,1,5,   3,28,15,6,21,10,
            23,19,12,4,26,8,   16,7,27,20,13,2,
            41,52,31,37,47,55, 30,40,51,45,33,48,
            44,49,39,56,34,53, 46,42,50,36,29,32
        ];
        private static readonly byte[] Shifts = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
        private static readonly byte[] E =
        [
            32,1,2,3,4,5,     4,5,6,7,8,9,
            8,9,10,11,12,13,  12,13,14,15,16,17,
            16,17,18,19,20,21, 20,21,22,23,24,25,
            24,25,26,27,28,29, 28,29,30,31,32,1
        ];
        private static readonly byte[] P =
        [
            16,7,20,21,29,12,28,17, 1,15,23,26,5,18,31,10,
            2,8,24,14,32,27,3,9,    19,13,30,6,22,11,4,25
        ];
        private static readonly byte[,] S =
        {
            {14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7, 0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8, 4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0, 15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13},
            {15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10, 3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5, 0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15, 13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9},
            {10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8, 13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1, 13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7, 1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12},
            {7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15, 13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9, 10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4, 3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14},
            {2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9, 14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6, 4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14, 11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3},
            {12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11, 10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8, 9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6, 4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13},
            {4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1, 13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6, 1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2, 6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12},
            {13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7, 1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2, 7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8, 2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11}
        };

        internal static ulong TransformBlock(ulong block, ReadOnlySpan<byte> key8, bool encrypt)
        {
            ulong keyBits = BinaryPrimitives.ReadUInt64BigEndian(key8);
            ulong cd = Permute(keyBits, 64, Pc1);
            uint c = (uint)(cd >> 28) & 0x0FFFFFFFu;
            uint d = (uint)cd & 0x0FFFFFFFu;
            Span<ulong> subKeys = stackalloc ulong[16];
            for (int r = 0; r < 16; r++)
            {
                int s = Shifts[r];
                c = ((c << s) | (c >> (28 - s))) & 0x0FFFFFFFu;
                d = ((d << s) | (d >> (28 - s))) & 0x0FFFFFFFu;
                subKeys[r] = Permute(((ulong)c << 28) | d, 56, Pc2);
            }

            ulong permuted = Permute(block, 64, Ip);
            uint left = (uint)(permuted >> 32);
            uint right = (uint)permuted;
            for (int r = 0; r < 16; r++)
            {
                ulong k = subKeys[encrypt ? r : 15 - r];
                uint nextRight = left ^ Feistel(right, k);
                left = right;
                right = nextRight;
            }
            ulong combined = ((ulong)right << 32) | left;
            return Permute(combined, 64, Fp);
        }

        private static uint Feistel(uint half, ulong subKey48)
        {
            ulong expanded = Permute(half, 32, E) ^ subKey48;
            uint substituted = 0;
            for (int box = 0; box < 8; box++)
            {
                int chunk = (int)((expanded >> (42 - box * 6)) & 0x3Fu);
                int row = ((chunk & 0x20) >> 4) | (chunk & 0x01);
                int col = (chunk >> 1) & 0x0F;
                substituted = (substituted << 4) | S[box, row * 16 + col];
            }
            return (uint)Permute(substituted, 32, P);
        }

        private static ulong Permute(ulong input, int inputWidth, ReadOnlySpan<byte> table)
        {
            ulong output = 0;
            for (int i = 0; i < table.Length; i++)
                output = (output << 1) | ((input >> (inputWidth - table[i])) & 1UL);
            return output;
        }
    }
}
