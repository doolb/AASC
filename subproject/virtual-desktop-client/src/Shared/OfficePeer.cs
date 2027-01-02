using System.Buffers.Binary;
using System.Diagnostics;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

// 通道号在两端和 OfficeTransport/wire.go 中固定。插件消息边界与授权在传输层之上保持不变。
internal readonly record struct OfficeRecord(byte Kind, byte[] Data)
{
    public const byte Init = 1, Candidates = 2, Connected = 3, Failure = 4;
    public const byte Control = 10, Display = 11, BulkText = 12, BulkBinary = 13, PointerFence = 14;
    public const byte Opus = 20, Motion = 21;
    public const byte TunnelMessaging = 30, TunnelInput = 31, TunnelVideo = 32, TunnelAudio = 33,
        TunnelDiscovery = 34, TunnelPlugin = 35, TunnelForwardTcp = 36, TunnelForwardUdp = 37;
    public static int Limit(byte kind) => kind switch
    {
        Init or Candidates or Connected or Failure => 32768,
        Control => 256 * 1024,
        Display => 96 * 1024 + 1,
        BulkText or BulkBinary => 10 * 1024 * 1024,
        PointerFence => 2048,
        Opus => 1104,
        Motion => 1100,
        >= TunnelMessaging and <= TunnelForwardUdp => 32 * 1024,
        _ => 0
    };
    public static bool Bulk(string type) => type.StartsWith("file.", StringComparison.Ordinal) ||
        type.StartsWith("files.", StringComparison.Ordinal) || type.StartsWith("clipboard.", StringComparison.Ordinal);

    public static string MessageType(JsonElement message)
    {
        if (message.ValueKind != JsonValueKind.Object || !message.TryGetProperty("type", out JsonElement value) ||
            value.ValueKind != JsonValueKind.String || value.GetString() is not { Length: > 0 and <= 100 } type)
            throw new InvalidDataException("办公消息缺少类型");
        return type;
    }
}

internal sealed record OfficePath(string Local, string Remote, bool IPv6, bool Relayed, bool SameHost, int Mapped)
{
    internal bool TurnTcp { get; init; }
    internal string Label => (Relayed ? (TurnTcp ? "TURN TCP 中转" : "TURN UDP 中转") : SameHost ? "同机直达" :
        Local == "host" && Remote == "host" ? "UDP 直达" : "UDP 打洞直达") +
        (IPv6 ? " · IPv6" : " · IPv4") + " · QUIC";
}

// 只有可信本机进程报告的 ICE 路径错误可以触发下一轮。身份、撤权与加密错误永远停止连接。
internal sealed class OfficeIceException(string code) : IOException("办公 UDP 未能建立可用路径（" + code + "）")
{
    internal string Code { get; } = code;
}

internal sealed class OfficePeer : IAsyncDisposable
{
#if ANDROID
    // 原生库随签名 APK 安装，Android 直接装载，不把程序写入应用数据目录。
    internal static bool Installed => true;
    private readonly ulong nativeId;
    [System.Runtime.InteropServices.DllImport("libaasc_office.so", EntryPoint = "AascOfficeOpen")]
    private static extern int OpenNative(out ulong id);
    [System.Runtime.InteropServices.DllImport("libaasc_office.so", EntryPoint = "AascOfficeClose")]
    private static extern void CloseNative(ulong id);
#else
    private static string ProgramPath => Path.Combine(AppContext.BaseDirectory,
        OperatingSystem.IsWindows() ? "OfficeTransport.exe" : "OfficeTransport");
    internal static bool Installed => File.Exists(ProgramPath);
    private readonly Process process;
#endif
    private readonly Stream read, write;
    private readonly SemaphoreSlim writes = new(1, 1);
    private int stopped;
    internal OfficePath PathInfo { get; private set; } = null!;

    internal OfficePeer()
    {
#if ANDROID
        int fd = OpenNative(out nativeId);
        if (fd < 0) throw new IOException("无法建立手机办公传输管道");
        var handle = new System.Net.Sockets.SafeSocketHandle((IntPtr)fd, true);
        try
        {
            // 由 NetworkStream 持有应用侧描述符，支持异步读写。Go 持有另一端。
            var socket = new System.Net.Sockets.Socket(handle);
            try { read = write = new System.Net.Sockets.NetworkStream(socket, ownsSocket: true); }
            catch { socket.Dispose(); throw; }
        }
        catch
        {
            handle.Dispose();
            CloseNative(nativeId);
            throw;
        }
#else
        if (!Installed) throw new FileNotFoundException("缺少 OfficeTransport，请更新完整安装包");
        ProcessStartInfo start = new(ProgramPath)
        {
            WorkingDirectory = AppContext.BaseDirectory, UseShellExecute = false,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true
        };
        process = Process.Start(start) ?? throw new IOException("无法启动办公传输组件");
        // 不输出第三方库的错误正文，尤其不输出候选地址和命令行。阶段错误码通过管道传递。
        _ = process.StandardError.BaseStream.CopyToAsync(Stream.Null).ContinueWith(t => { _ = t.Exception; },
            TaskContinuationOptions.OnlyOnFaulted);
        read = process.StandardOutput.BaseStream;
        write = process.StandardInput.BaseStream;
#endif
    }

    internal async Task WriteAsync(byte kind, ReadOnlyMemory<byte> body, CancellationToken cancel)
    {
        if (body.Length == 0 || body.Length > OfficeRecord.Limit(kind)) throw new InvalidDataException("办公记录超出限制");
        byte[] head = new byte[5];
        head[0] = kind;
        BinaryPrimitives.WriteInt32BigEndian(head.AsSpan(1), body.Length);
        await writes.WaitAsync(cancel).ConfigureAwait(false);
        try
        {
            await write.WriteAsync(head, cancel).ConfigureAwait(false);
            await write.WriteAsync(body, cancel).ConfigureAwait(false);
            await write.FlushAsync(cancel).ConfigureAwait(false);
        }
        catch { Abort(); throw; }
        finally { writes.Release(); }
    }

    internal async Task<OfficeRecord> ReadAsync(CancellationToken cancel)
    {
        byte[] head = new byte[5];
        try
        {
            await read.ReadExactlyAsync(head, cancel).ConfigureAwait(false);
        }
        catch (EndOfStreamException)
        {
            // 子进程关闭或对端网关提前中止会话时转换为明确的中文提示，避免暴露英文底层流异常。
            throw new IOException("公网办公连接已断开");
        }
        int length = BinaryPrimitives.ReadInt32BigEndian(head.AsSpan(1));
        if (length <= 0 || length > OfficeRecord.Limit(head[0])) throw new InvalidDataException("未知或过长的办公记录");
        byte[] bytes = new byte[length];
        try
        {
            await read.ReadExactlyAsync(bytes, cancel).ConfigureAwait(false);
        }
        catch (EndOfStreamException)
        {
            throw new IOException("公网办公连接已断开");
        }
        if (head[0] == OfficeRecord.Failure)
        {
            string code = Encoding.ASCII.GetString(bytes);
            throw code switch
            {
                "ice_gather" or "ice_unreachable" => new OfficeIceException(code),
                "quic_handshake" => new IOException("QUIC 握手或对端证书验证失败"),
                "ice_config" => new IOException("办公模式的 STUN 或 TURN 配置不可用"),
                _ => new IOException("办公直连协商失败，请检查两端传输组件版本")
            };
        }
        return new(head[0], bytes);
    }

    internal async Task NegotiateAsync(WebSocket signal, bool server, string stun, RTCIceServer? turn, CancellationToken cancel)
    {
        // 只把本机已核准的地址和短期 TURN 凭据交给本机进程。对端不能指定本地 STUN 或 TURN。
        await WriteAsync(OfficeRecord.Init, JsonSerializer.SerializeToUtf8Bytes(new
        {
            server, relay = turn != null, url = turn?.urls ?? stun,
            username = turn?.username ?? "", credential = turn?.credential ?? ""
        }), cancel).ConfigureAwait(false);
        OfficeRecord local = await ReadAsync(cancel).ConfigureAwait(false);
        if (local.Kind != OfficeRecord.Candidates) throw new InvalidDataException("无效的本机候选");
        using JsonDocument desc = JsonDocument.Parse(local.Data);
        await SignalAsync(signal, new { type = "office.peer", description = desc.RootElement }, cancel).ConfigureAwait(false);
        JsonElement other = await ExpectAsync(signal, "office.peer", cancel).ConfigureAwait(false);
        await WriteAsync(OfficeRecord.Candidates, JsonSerializer.SerializeToUtf8Bytes(other.GetProperty("description")), cancel).ConfigureAwait(false);
        OfficeRecord ready = await ReadAsync(cancel).ConfigureAwait(false);
        if (ready.Kind != OfficeRecord.Connected) throw new InvalidDataException("缺少办公路径报告");
        PathInfo = JsonSerializer.Deserialize<OfficePath>(ready.Data, JsonSerializerOptions.Web)
            ?? throw new InvalidDataException("无效办公路径");
        PathInfo = PathInfo with { TurnTcp = turn?.urls.EndsWith("?transport=tcp", StringComparison.Ordinal) == true };
        if (PathInfo.Relayed != (turn != null)) throw new InvalidDataException("连接方式与授权不符");
        await SignalAsync(signal, new { type = "office.connected", relayed = PathInfo.Relayed }, cancel).ConfigureAwait(false);
        JsonElement result = await ExpectAsync(signal, "office.connected", cancel).ConfigureAwait(false);
        if (result.GetProperty("relayed").GetBoolean() != PathInfo.Relayed)
            throw new InvalidDataException("办公端点的路径报告不一致");
    }

    /// <summary>通用隧道模式（mode="tunnel"）第一阶段：启动双栈 IPv4+IPv6 ICE 候选收集并返回本端候选 JSON。</summary>
    internal async Task<string> StartTunnelGatherAsync(bool server, string stun, RTCIceServer? turn, CancellationToken cancel)
    {
        await WriteAsync(OfficeRecord.Init, JsonSerializer.SerializeToUtf8Bytes(new
        {
            server,
            relay = turn != null,
            url = turn?.urls ?? stun,
            username = turn?.username ?? "",
            credential = turn?.credential ?? "",
            mode = "tunnel"
        }), cancel).ConfigureAwait(false);
        OfficeRecord local = await ReadAsync(cancel).ConfigureAwait(false);
        if (local.Kind != OfficeRecord.Candidates) throw new InvalidDataException("无效的本机隧道候选");
        return Encoding.UTF8.GetString(local.Data);
    }

    /// <summary>通用隧道模式第二阶段：喂入对端候选 JSON，完成双栈 ICE + QUIC TLS 1.3 握手并返回真实路径。</summary>
    internal async Task<OfficePath> CompleteTunnelAsync(string remoteCandidatesJson, RTCIceServer? turn, CancellationToken cancel)
    {
        await WriteAsync(OfficeRecord.Candidates, Encoding.UTF8.GetBytes(remoteCandidatesJson), cancel).ConfigureAwait(false);
        OfficeRecord ready = await ReadAsync(cancel).ConfigureAwait(false);
        if (ready.Kind != OfficeRecord.Connected) throw new InvalidDataException("缺少隧道路径报告");
        PathInfo = JsonSerializer.Deserialize<OfficePath>(ready.Data, JsonSerializerOptions.Web)
            ?? throw new InvalidDataException("无效隧道路径");
        PathInfo = PathInfo with { TurnTcp = turn?.urls.EndsWith("?transport=tcp", StringComparison.Ordinal) == true };
        if (PathInfo.Relayed != (turn != null)) throw new InvalidDataException("连接方式与授权不符");
        return PathInfo;
    }

    internal static Task SignalAsync(WebSocket socket, object message, CancellationToken cancel) =>
        socket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(message)), WebSocketMessageType.Text, true, cancel);

    internal static async Task<JsonElement> ExpectAsync(WebSocket socket, string expected, CancellationToken cancel)
    {
        byte[] data = new byte[65536];
        int offset = 0;
        while (true)
        {
            ValueWebSocketReceiveResult part = await socket.ReceiveAsync(data.AsMemory(offset), cancel).ConfigureAwait(false);
            if (part.MessageType != WebSocketMessageType.Text) throw new IOException("办公信令已断开");
            offset += part.Count;
            if (part.EndOfMessage) break;
            if (offset >= data.Length) throw new InvalidDataException("办公信令过长");
        }
        using JsonDocument doc = JsonDocument.Parse(data.AsMemory(0,offset));
        JsonElement root = doc.RootElement;
        string type = OfficeRecord.MessageType(root);
        if (type == "office.failed")
        {
            string? code = root.GetProperty("error").GetString();
            throw code switch
            {
                "ice_gather" or "ice_unreachable" => new OfficeIceException(code),
                "permission" => new UnauthorizedAccessException("没有办公媒体权限或本次授权被拒绝"),
                "unsupported" => new NotSupportedException("请更新 Windows 宿主的办公插件和公网网关"),
                "turn_disabled" => new IOException("宿主尚未允许 TURN 中转"),
                "busy" => new IOException("宿主媒体正被占用，请结束当前远控再试"),
                _ => new IOException("公网办公连接失败，宿主已结束本次协商")
            };
        }
        if (type != expected) throw new InvalidDataException("办公信令顺序错误，预期 " + expected);
        return root.Clone();
    }

    // 协商结束后信令仅用于存活和撤权，绝不在这里传画面、音频或输入。
    internal static async Task WatchAsync(WebSocket socket, CancellationToken cancel)
    {
        byte[] one = new byte[1];
        await socket.ReceiveAsync(one.AsMemory(), cancel).ConfigureAwait(false);
        throw new IOException("公网办公授权连接已结束");
    }

    internal void Abort()
    {
        if (Interlocked.Exchange(ref stopped, 1) != 0) return;
#if ANDROID
        try { CloseNative(nativeId); }
        finally { read.Dispose(); }
#else
        try { if (!process.HasExited) process.Kill(); } catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
#endif
    }

    public async ValueTask DisposeAsync()
    {
        Abort();
#if ANDROID
        await ValueTask.CompletedTask;
#else
        try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3)).ConfigureAwait(false); }
        catch (TimeoutException) { }
        finally { read.Dispose(); write.Dispose(); process.Dispose(); }
#endif
    }
}
