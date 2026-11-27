using System.Buffers.Binary;
using Concentus;
using Aasc.Streamer.BrowserMedia;

if(args.Length==2){await LanChecks.Run(args[0],args[1]);return;}
int checks = 0;
void Check(bool ok, string description) { if (!ok) throw new Exception(description); checks++; Console.WriteLine("通过：" + description); }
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
