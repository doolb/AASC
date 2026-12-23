using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Security.Cryptography.X509Certificates;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

internal static class OriginalTunnelProgram
{
    public static async Task<int> Run(string[] args)
    {
        if(args.Length is not (4 or 6) || !IPAddress.TryParse(args[1],out var bind) || !IsLocal(bind) || !int.TryParse(args[2],out int port) || (port!=0 && (port<1024 || port>65534 || (port&1)!=0)))return 2;
        using var stop=new CancellationTokenSource();object outputGate=new();
        void Reply(string type,object? data,string? error)
        {
            string? value=data==null?null:data is string text?text:JsonSerializer.Serialize(data);
            lock(outputGate)Console.WriteLine(JsonSerializer.Serialize(new{type,data=value,error}));
        }
        OriginalTunnelPeer? peer=null;
        try {
            var turn=args.Length==6?await RequestTurn(args[4],args[5],stop.Token):null;
            // 若调用方传入回环地址但实际启用了非回环 TURN 或 STUN，按内核路由表改选真实出站网卡 IP，防止回环 Socket 无法发出公网包。
            if(IPAddress.IsLoopback(bind)){
                IPAddress? resolved=await ResolveOutboundBindAsync(args[3],turn,stop.Token);
                if(resolved!=null && IsLocal(resolved))bind=resolved;
            }
            peer=new OriginalTunnelPeer(bind,port,args[3],Reply,stop,turn);
            var input=Console.OpenStandardInput();var header=new byte[5];
            while(!stop.IsCancellationRequested) {
                int first=await input.ReadAsync(header.AsMemory(0,1),stop.Token);if(first==0)break;
                await input.ReadExactlyAsync(header.AsMemory(1),stop.Token);
                int length=BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(1));
                if(header[0]!=5 || length<1 || length>131072)throw new InvalidDataException("invalid_original_pipe_packet");
                var bytes=new byte[length];await input.ReadExactlyAsync(bytes,stop.Token);await peer.SignalAsync(bytes);
            }
            return peer.Failed?1:0;
        } catch(OperationCanceledException) when(stop.IsCancellationRequested) {return peer?.Failed==true?1:0;}
        catch(Exception error) {Reply("rtc.error",null,error.GetType().Name);return 1;}
        finally {if(peer!=null)try{await peer.StopAsync();}catch(Exception){}}
    }

    private static async Task<RTCIceServer> RequestTurn(string file,string controller,CancellationToken cancel)
    {
        // 仅在宿主显式允许中转时读取同一套反向信令身份，不写出临时令牌。
        if(!Path.IsPathFullyQualified(file)||new FileInfo(file).Length>32768)throw new InvalidDataException("invalid_turn_config");
        using var json=JsonDocument.Parse(await File.ReadAllBytesAsync(file,cancel));
        var config=json.RootElement;
        if(!config.GetProperty("enabled").GetBoolean()||!config.GetProperty("allowTurn").GetBoolean())throw new InvalidDataException("turn_disabled");
        string Field(string key)=>config.GetProperty(key).GetString()??throw new InvalidDataException("invalid_turn_config");
        var certificate=Field("certificatePath");
        var secret=Field("certificatePasswordFile");
        if(!Path.IsPathFullyQualified(certificate)||!Path.IsPathFullyQualified(secret)||new FileInfo(certificate).Length>1048576||new FileInfo(secret).Length>4096)
            throw new InvalidDataException("invalid_turn_identity");
        string password=(await File.ReadAllTextAsync(secret,cancel)).TrimEnd('\r','\n');
        using var identity=X509CertificateLoader.LoadPkcs12FromFile(certificate,password,RelayDirectoryClient.TlsKeyStorageFlags);
        return await RelayTurnClient.RequestAsync(new Uri(Field("relayUrl")),Field("relayFingerprint"),identity,controller,cancel);
    }

    private static async Task<IPAddress?> ResolveOutboundBindAsync(string stun,RTCIceServer? turn,CancellationToken cancel)
    {
        try {
            if(turn!=null && !string.IsNullOrWhiteSpace(turn.urls))
                return await MediaSourceAddress.ChooseAsync("127.0.0.1",443,cancel,turn.urls);
            string trimmed=(stun??"").Trim();
            if(trimmed.StartsWith("stun:",StringComparison.OrdinalIgnoreCase) &&
               Uri.TryCreate("udp://"+trimmed.Substring(5),UriKind.Absolute,out var uri) && uri.Port>0)
                return await MediaSourceAddress.ChooseAsync(uri.DnsSafeHost,uri.Port,cancel);
        } catch { /* 解析失败时保留原始绑定地址 */ }
        return null;
    }

    private static bool IsLocal(IPAddress address)=>Aasc.Streamer.Plugin.RemoteGamepad.OriginalNetwork.Local(address);
}
