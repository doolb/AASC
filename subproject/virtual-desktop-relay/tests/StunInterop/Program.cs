using SIPSorcery.Net;
using System.Net;
using System.Net.Sockets;

if (args.Length == 1 && args[0] is "--original-test" or "--input-cap-test")
{
    // 原厂测速长度使用网络字节序。拆分头部并把后续协议数据拼入末帧，验证不丢尾部。
    var filter = new Aasc.Streamer.BrowserMedia.OriginalTunnelPeer.InputBitrateCapFilter(1_048_576);
    byte[] stream = new byte[6_000_006];
    System.Buffers.Binary.BinaryPrimitives.WriteInt32BigEndian(stream,6_000_000);
    stream[4]=42;stream[^2]=31;stream[^1]=32;
    using var output = new MemoryStream();
    foreach(var chunk in new[]{stream[..1],stream[1..3],stream[3..99999],stream[99999..]})
        foreach(var frame in filter.FilterTcpChunk(chunk))output.Write(frame,1,frame.Length-1);
    byte[] capResult=output.ToArray();
    if(capResult.Length!=1_048_582 || !capResult.AsSpan(0,5).SequenceEqual(new byte[]{0,16,0,0,42}) ||
       capResult[^2]!=31 || capResult[^1]!=32)throw new Exception($"Input cap failed: {capResult.Length}");
    Console.WriteLine("6 MB -> 1 MiB Input cap OK");
    if(args[0]=="--input-cap-test")return 0;
}
if (args.Length == 1 && args[0] == "--bundle-test") { await BundleInterop.Run(); return 0; }
if (args.Length == 1 && args[0] == "--port-pool-test") { await BundleInterop.RunPortPoolTest(); return 0; }
if (args.Length == 1 && args[0] == "--original-test") { await OriginalBridgeInterop.Run(); return 0; }
if (args.Length == 1 && args[0] == "--original-worker-test") { await OriginalWorkerInterop.Run(); return 0; }
if (args.Length == 2 && args[0] == "--original-pipe-test") { await OriginalPipeInterop.Run(args[1]); return 0; }
if (args.Length == 1 && args[0] == "--port-test")
{
    using var reservation = BundleInterop.ReserveEvenPort(IPAddress.Loopback);
    var candidatePort = ((IPEndPoint)reservation.Client.LocalEndPoint!).Port;
    reservation.Close();
    var tcp = new TcpListener(IPAddress.Loopback, candidatePort);
    tcp.Start();
    try
    {
        using (var peer = new RTCPeerConnection(new RTCConfiguration(), candidatePort))
        {
            try
            {
                using var conflict = new UdpClient(new IPEndPoint(IPAddress.Any, candidatePort));
                throw new InvalidOperationException("PeerConnection 未独占指定的 UDP 端口");
            }
            catch (SocketException e) when (e.SocketErrorCode == SocketError.AddressAlreadyInUse) { }
            var peerConflict = false;
            try { using var anotherPeer = new RTCPeerConnection(new RTCConfiguration(), candidatePort); }
            catch (ApplicationException e) { peerConflict = true; Console.WriteLine($"Conflicting PeerConnection rejected: {e.GetType().Name}"); }
            if (!peerConflict) throw new InvalidOperationException("第二个 PeerConnection 未拒绝已占用端口");
        }
        using var released = new UdpClient(new IPEndPoint(IPAddress.Any, candidatePort));
        Console.WriteLine($"TCP and UDP both bound port {candidatePort}; UDP released after close");
    }
    finally { tcp.Stop(); }
    return 0;
}

if (args.Length == 1 && args[0] == "--inspect")
{
    foreach (var field in typeof(RTCConfiguration).GetFields()) Console.WriteLine($"RTCConfiguration.{field.Name}: {field.FieldType}");
    foreach (var field in typeof(RTCIceServer).GetFields()) Console.WriteLine($"RTCIceServer.{field.Name}: {field.FieldType}");
    foreach (var constructor in typeof(RTCPeerConnection).GetConstructors()) Console.WriteLine($"RTCPeerConnection: {string.Join(", ",constructor.GetParameters().Select(p=>$"{p.Name}={p.DefaultValue}"))}");
    foreach (var member in typeof(RTCDataChannel).GetMembers().Where(m=>m.Name is "onmessage" or "onopen" or "send")) Console.WriteLine($"RTCDataChannel member: {member}");
    foreach (var member in typeof(RTCPeerConnection).GetMembers().Where(m=>m.Name is "ondatachannel" or "createDataChannel")) Console.WriteLine($"RTCPeerConnection member: {member}");
    Console.WriteLine($"DataChannel message delegate: {typeof(OnDataChannelMessageDelegate).GetMethod("Invoke")}");
    foreach(var name in Enum.GetNames<DataChannelPayloadProtocols>())Console.WriteLine($"DataChannel PPID: {name}");
    foreach(var property in typeof(RTCDataChannel).GetProperties().Where(p=>p.Name is "ordered" or "maxRetransmits" or "maxPacketLifeTime" or "bufferedAmount"))Console.WriteLine($"DataChannel property: {property}");
    return 0;
}
if (args.Length != 1 || !int.TryParse(args[0], out int port)) return 2;
var result = STUNClient.GetPublicIPEndPoint("127.0.0.1", port);
if (result == null) throw new InvalidOperationException("SIPSorcery 未得到 STUN 地址");
Console.WriteLine(result.ToString());
return 0;
