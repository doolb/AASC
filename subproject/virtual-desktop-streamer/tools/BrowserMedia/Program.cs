using System.Buffers.Binary;
using System.Net;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;

if(args.Length>0 && args[0]=="--native")return await NativeAdmin.Run(args);
if(args.Length>0 && args[0]=="--original-tunnel")return await OriginalTunnelProgram.Run(args);
if(args.Length>0 && args[0] is "--original-gateway" or "--native-gateway")return await OriginalTlsGateway.Run(args);
if(args.Length>0 && args[0]=="--original-relay")return await OriginalReverseAgent.Run(args);
if(args.Length>0 && args[0]=="--setup-relay")return await RelayHostSetup.Run(args);
if(args.Length>0 && args[0]=="--bind-relay-web")return await RelayBindWebServer.Run(args);
// 组件只接收所属插件的标准输入；不创建 HTTP 或额外控制端口。
if (args.Length < 1 || args.Length>4 || !IPAddress.TryParse(args[0], out var bind)) return 2;
int mediaUdpPort=0;
if(args.Length==4 && (!int.TryParse(args[3],out mediaUdpPort) || (mediaUdpPort!=0 && (mediaUdpPort<1024 || mediaUdpPort>65534 || (mediaUdpPort&1)!=0))))return 2;
var bandwidth=VirtualDesktopClient.Shared.BrowserBandwidth.Parse(args.Length>=2?args[1]:"standard");
using var stop = new CancellationTokenSource();
object outputGate = new();
void Reply(string type, object? data = null, string? error = null)
{
    string? value = data == null ? null : data is string text ? text : JsonSerializer.Serialize(data);
    lock (outputGate) Console.WriteLine(JsonSerializer.Serialize(new {type, data = value, error}));
}
using var peer = new BrowserPeer(bind, Reply, stop,bandwidth,args.Length>=3?args[2]:"",mediaUdpPort);
var input = Console.OpenStandardInput();
try
{
    byte[] header = new byte[5];
    while (!stop.IsCancellationRequested)
    {
        int first = await input.ReadAsync(header.AsMemory(0, 1), stop.Token);
        if (first == 0) break;
        await input.ReadExactlyAsync(header.AsMemory(1), stop.Token);
        int length = BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(1));
        if (length < 0 || length > 32 * 1024 * 1024 || (header[0] == 5 && length > 131072)) throw new InvalidDataException("工作组件输入包过大");
        byte[] body = new byte[length]; await input.ReadExactlyAsync(body, stop.Token);
        switch (header[0])
        {
            case 1: peer.Audio(body); break;
            case 2: peer.Video(body); break;
            case 4: peer.DirectVideo(body); break;
            case 5: peer.Signal(body); break;
            default: throw new InvalidDataException("未知媒体类型");
        }
    }
    return 0;
}
catch (OperationCanceledException) when (stop.IsCancellationRequested) { return peer.Failed ? 1 : 0; }
catch (Exception error) { Reply("rtc.error", null, error.GetType().Name); return 1; }
