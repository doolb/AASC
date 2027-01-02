using System.Buffers.Binary;
using Concentus;
using System.Net;
using VirtualDesktopClient.Shared;
using Aasc.Streamer.BrowserMedia;

if (args is ["--nat-host" or "--nat-client", _, _]) { await OfficeLab.RunAsync(args); return; }
if (args is ["--office-client", _]) { await OfficeLab.LiveAsync(args[1]); return; }

// 使用文档保留网卡地址验证网段匹配，不向真实网络发送测试广播。
var wakeMac = "02:11:22:33:44:55";
WakeAdapter? TestAdapter(string address, string gateway, int bits = 24) =>
    WakeAdapter.Create(IPAddress.Parse(address), bits, IPAddress.Parse(gateway), wakeMac);
var adapter = TestAdapter("192.168.6.41", "192.168.6.1")!;
if (adapter.Broadcast.ToString()!="192.168.6.255" || adapter.Lan!=TestAdapter("192.168.6.8","192.168.6.1")?.Lan ||
    adapter.Lan==TestAdapter("192.168.6.8","192.168.6.2")?.Lan || TestAdapter("192.168.6.1","192.168.7.1")!=null ||
    TestAdapter("192.168.6.1","192.168.6.2",8)!=null || TestAdapter("203.0.113.1","203.0.113.2")!=null)
    throw new Exception("唤醒网卡匹配或广播边界异常");
if(args.SequenceEqual(new[]{"--wake-isolated"})){
    // 仅允许没有物理网卡的实验命名空间执行，避免调用时误发魔术包。
    var interfaces=System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces();
    if(interfaces.Length!=2 || interfaces.Any(n=>n.Name is not ("lo" or "vdwoltest")))throw new Exception("需要独立测试网络");
    using var receiver=new System.Net.Sockets.UdpClient(new IPEndPoint(IPAddress.Any,9));
    using var deadline=new CancellationTokenSource(5000);
    var actual=WakeAdapter.Current().Single(a=>a.Lan==adapter.Lan);
    await actual.SendAsync(wakeMac,deadline.Token);
    for(int i=0;i<3;i++){
        var packet=await receiver.ReceiveAsync(deadline.Token);
        if(!packet.Buffer.SequenceEqual(WakeOnLan.Packet(wakeMac))||!packet.RemoteEndPoint.Address.Equals(actual.Local))
            throw new Exception("唤醒包来源或内容无效");
    }
    if(receiver.Available!=0)throw new Exception("唤醒包超过三次");
    Console.WriteLine("隔离网卡三次 UDP 9 广播验证通过");
    return;
}
if(args.Length==3&&args[0]=="--relay"){await UdpBandwidthRelay.Run(args[1],args[2]);return;}
if(args.Length==2){await LanChecks.Run(args[0],args[1]);return;}
int checks = 0;
void Check(bool ok, string description) { if (!ok) throw new Exception(description); checks++; Console.WriteLine("通过：" + description); }
OfficeLab.Boundaries(Check);
using var encoder = new OpusAudio();
using var decoder = OpusCodecFactory.CreateDecoder(48000, 2);
byte[] pcm = new byte[3840 * 12];
for (int i = 0; i < pcm.Length / 4; i++)
{
    short sample = (short)(Math.Sin(i * 2 * Math.PI * 440 / 48000) * 5000);
    BinaryPrimitives.WriteInt16LittleEndian(pcm.AsSpan(i * 4), sample);
    BinaryPrimitives.WriteInt16LittleEndian(pcm.AsSpan(i * 4 + 2), (short)-sample);
}
var packets = new List<byte[]>();
for (int offset = 0; offset < pcm.Length;)
{
    int size = Math.Min(628, pcm.Length - offset); encoder.Feed(pcm.AsSpan(offset, size), packets.Add); offset += size;
}
Check(packets.Count == 12, "跨网络块 PCM 正确对齐为十二个 20ms Opus 帧");
long energy = 0;
foreach (var packet in packets)
{
    short[] output = new short[1920]; int frames = decoder.Decode(packet, output, 960, false);
    Check(frames == 960, "Opus 数据可实际解码为 48kHz 双声道 20ms");
    foreach (short sample in output) energy += (long)sample * sample;
}
Check(energy > 10000000, "真实正弦 PCM 经 Opus 编解码后仍有声音能量");
encoder.Feed(pcm.AsSpan(0, 100), packets.Add);encoder.Reset();
int before = packets.Count;encoder.Feed(pcm.AsSpan(0, 3840), packets.Add);
Check(packets.Count == before + 1, "断线清除残余 PCM 后新音频不串帧");
try { encoder.Feed(new byte[3], packets.Add);throw new Exception("应拒绝未对齐 PCM"); } catch (InvalidDataException) { Check(true,"拒绝未对齐双声道 PCM"); }
byte[] sps = [0,0,0,1,0x67,0x64,0,0x2a,0xac,0xd9];
string profile = BrowserPeer.H264Profile(sps);Check(profile == "64002a", "从 Annex-B SPS 提取实际 High profile/level");
string offer = "m=video 9 UDP/TLS/RTP/SAVPF 96 97\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1;profile-level-id=42e01f\r\na=rtpmap:97 H264/90000\r\na=fmtp:97 packetization-mode=1;profile-level-id=640c1f\r\n";
Check(BrowserPeer.OfferedH264(offer, profile).Single().FormatID == 97,"High 宿主选择浏览器提供的 High 编码族而不误用 Baseline");
try {BrowserPeer.OfferedH264(offer.Replace("640c1f", "42e01f"), profile);throw new Exception("应拒绝不兼容编码族");}catch(NotSupportedException){Check(true,"无兼容宿主 H264 编码族时明确拒绝");}
Console.WriteLine("共通过 " + checks + " 项 WebRTC 媒体检查");
using(var lowAudio=new OpusAudio(48000)) {
    var lowPackets=new List<byte[]>();lowAudio.Feed(pcm,lowPackets.Add);
    Check(lowPackets.Sum(p=>p.Length)*8==48000*12/50,"低带宽 Opus 使用真实48kbps固定码率");
    Check(lowPackets.All(p=>decoder.Decode(p,new short[1920],960,false)==960),"低带宽声音仍可实际解码");
}
var control=new BandwidthController();
control.Update(0,100,30,10000,0.001,0.01,0);
Check(!control.Update(50,200,60,20000,0.1,0.5,500).changed,"忽略过密接收反馈");
Check(control.Update(20,200,60,20000,0.01,0.01,2000).changed&&control.Bitrate==1125000,"丢包反馈降低真实编码目标25%");
for(int i=2;i<15;i++)control.Update(i*20,i*100,i*30,i*10000,0.1,0.3,i*2000);
Check(control.Bitrate==350000,"持续拥塞有明确编码下限");
for(int i=15;i<115;i++)control.Update(280,i*100,i*30,i*10000,0.001,0.01,i*2000);
Check(control.Bitrate==1500000,"稳定恢复不超过300KB/s档位的视频预算");
Check(control.Update(280,11500,3420,2000000,0.001,0.01,230000).keyFrame,"收到字节但解码停滞时请求宿主关键帧");
try{control.Update(0,0,0,0,double.NaN,0,240000);throw new Exception("必须拒绝非法反馈");}catch(InvalidDataException){Check(true,"拒绝非有限的接收统计");}
Check(VirtualDesktopClient.Shared.BrowserBandwidth.Parse("low300").TotalBytesPerSecond==300000,"档位使用十进制300000字节/秒总预算");
Check(VirtualDesktopClient.Shared.BrowserBandwidth.Parse("standard").FrameRate==60,"标准档位保留旧60fps目标");
Console.WriteLine("共通过 " + checks + " 项媒体与带宽检查");
var clock=new VideoClock();long total=0;
for(int i=0;i<=2160;i++)total+=clock.NextSample(i*10_000_000L/36,10_000_000/36);
Check(Math.Abs(total-5402500)<2,"实际36fps的60秒RTP时钟含首帧且不累计整数截断漂移");
var variableClock=new VideoClock();
Check(variableClock.NextSample(0,333333)==2999&&variableClock.NextSample(333333,166667)==3000,"30FPS实际时间覆盖错误的60FPS标称时长");
Check(variableClock.NextSample(20_333_333,166667)==180000,"两秒静态保活在RTP时间轴完整保留");
Check(variableClock.NextSample(20_333_333,166667)>=1,"同刻采样使用最小正RTP步长");
try{variableClock.NextSample(1,166667);throw new Exception("必须拒绝倒退时间");}catch(InvalidDataException){Check(true,"倒退采样明确报错，不能产生RTP无符号溢出");}
Check(new VideoClock().NextSample(0,166667)==1500,"新会话使用独立的60FPS首帧时长");
using (var pliStop = new CancellationTokenSource())
using (var pliPeer = new BrowserPeer(System.Net.IPAddress.Loopback, (_, _, _) => { }, pliStop))
{
    Check(pliPeer.ShouldForwardPli(0), "首个 RTCP PLI 请求允许立即转发宿主 IDR");
    Check(!pliPeer.ShouldForwardPli(200), "500ms 窗口内重复 PLI 请求被节流");
    Check(pliPeer.ShouldForwardPli(500), "超过 500ms 节流窗后再次允许转发 PLI");
}
var mockDns = static (string _, CancellationToken _) => Task.FromResult(new[]
{
    System.Net.IPAddress.Parse("2001:db8::1"),
    System.Net.IPAddress.Parse("120.79.245.103")
});
var resolvedDefault = await VirtualDesktopClient.Shared.RelayAccountStore.TryResolveDefaultPublicRelayIpEndpointAsync(
    new Uri(VirtualDesktopClient.Shared.RelayAccountStore.DefaultPublicRelayUrl), "ca", CancellationToken.None, mockDns);
Check(resolvedDefault != null &&
      resolvedDefault.Value.RelayUrl.AbsoluteUri == "wss://120.79.245.103/vd-relay/devices" &&
      resolvedDefault.Value.Pin == VirtualDesktopClient.Shared.RelayAccountStore.DefaultPublicRelayIpPin,
    "默认公网域名 c.aasc.us(ca) 自动解析 IPv4 并携带固定 IP 指纹");
var resolvedCustomPort = await VirtualDesktopClient.Shared.RelayAccountStore.TryResolveDefaultPublicRelayIpEndpointAsync(
    new Uri("wss://c.aasc.us:8443/vd-relay/devices"), "ca", CancellationToken.None, mockDns);
Check(resolvedCustomPort != null &&
      resolvedCustomPort.Value.RelayUrl.AbsoluteUri == "wss://120.79.245.103:8443/vd-relay/devices",
    "默认公网域名解析回退保留非默认端口与路径前缀");
var ignoredOtherHost = await VirtualDesktopClient.Shared.RelayAccountStore.TryResolveDefaultPublicRelayIpEndpointAsync(
    new Uri("wss://example.com/vd-relay/devices"), "ca", CancellationToken.None, mockDns);
Check(ignoredOtherHost == null, "非默认域名不触发 IP 自动回退");
var ignoredExplicitPin = await VirtualDesktopClient.Shared.RelayAccountStore.TryResolveDefaultPublicRelayIpEndpointAsync(
    new Uri(VirtualDesktopClient.Shared.RelayAccountStore.DefaultPublicRelayUrl),
    VirtualDesktopClient.Shared.RelayAccountStore.DefaultPublicRelayIpPin, CancellationToken.None, mockDns);
Check(ignoredExplicitPin == null, "手动指定指纹不触发 IP 自动回退");
await ReverseForwardChecks.RunAsync(Check);
Console.WriteLine("最终通过 " + checks + " 项媒体、双栈隧道与双向端口转发检查");
