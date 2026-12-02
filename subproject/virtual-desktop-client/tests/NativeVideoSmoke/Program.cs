using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using VirtualDesktopClient.Media;

// 原协议数据按 NAL 起始码识别关键帧，覆盖两种起始码与截断数据。
if(!AnnexB.HasIdr(new byte[]{0,0,1,0x65})||!AnnexB.HasIdr(new byte[]{0,0,0,1,0x65})||AnnexB.HasIdr(new byte[]{0x65,0,0,1})||AnnexB.HasIdr(new byte[]{0,0,1,0x41}))throw new Exception("Annex-B关键帧识别失败");
int checks = 0;
void Check(bool value, string name) { if (!value) throw new Exception(name); checks++; Console.WriteLine("通过："+name); }
byte[] Box(string kind, params byte[][] values)
{
    byte[] bytes = new byte[8 + values.Sum(value => value.Length)];
    BinaryPrimitives.WriteUInt32BigEndian(bytes, (uint)bytes.Length); Encoding.ASCII.GetBytes(kind).CopyTo(bytes, 4);
    int cursor = 8; foreach (var value in values) { value.CopyTo(bytes, cursor); cursor += value.Length; } return bytes;
}
void Set(byte[] bytes, int offset, uint value) => BinaryPrimitives.WriteUInt32BigEndian(bytes.AsSpan(offset), value);
byte[] header = new byte[20]; Set(header, 12, 1);
byte[] clock = new byte[20]; Set(clock, 12, 60000);
byte[] handler = new byte[12]; Encoding.ASCII.GetBytes("vide").CopyTo(handler, 8);
byte[] visual = new byte[78]; BinaryPrimitives.WriteUInt16BigEndian(visual.AsSpan(24), 640); BinaryPrimitives.WriteUInt16BigEndian(visual.AsSpan(26), 360);
byte[] avc = [1,100,0,41,255,225,0,4,0x67,100,0,41,1,0,2,0x68,0xef];
byte[] entries = new byte[8]; Set(entries, 4, 1);
byte[] defaults = new byte[24]; Set(defaults, 4, 1); Set(defaults, 8, 1); Set(defaults, 12, 1000);
byte[] movie = Box("moov", Box("trak", Box("tkhd", header), Box("mdia", Box("mdhd", clock), Box("hdlr", handler), Box("minf", Box("stbl", Box("stsd", entries, Box("avc1", visual, Box("avcC", avc))))))), Box("mvex", Box("trex", defaults)));
byte[] tfhd = new byte[8]; Set(tfhd, 0, 0x20000); Set(tfhd, 4, 1);
byte[] tfdt = new byte[8]; byte[] nal = [0,0,0,3,0x65,0x88,0x84];
byte[] run = new byte[24]; Set(run, 0, 0x701); Set(run, 4, 1); Set(run, 12, 1000); Set(run, 16, (uint)nal.Length); Set(run, 20, 0x2000000);
byte[] fragment = Box("moof", Box("traf", Box("tfhd", tfhd), Box("tfdt", tfdt), Box("trun", run)));
Set(run, 8, (uint)fragment.Length+8); fragment = Box("moof", Box("traf", Box("tfhd", tfhd), Box("tfdt", tfdt), Box("trun", run)));
byte[] stream = movie.Concat(fragment).Concat(Box("mdat", nal)).ToArray();
foreach (int block in new[] { 1, 7, 31, 4096 })
{
    var parser = new FragmentedMp4Reader(); List<EncodedVideoSample> received = []; parser.SampleReady += received.Add;
    for (int offset = 0; offset < stream.Length; offset += block) parser.Feed(stream.AsSpan(offset, Math.Min(block, stream.Length-offset)));
    parser.Complete();
    Check(received.Count == 1 && received[0].Width == 640 && received[0].Height == 360, "跨网络块还原尺寸和完整视频采样："+block);
    Check(received[0].Data.AsSpan(0,4).SequenceEqual(new byte[]{0,0,0,1}) && received[0].Data.Contains((byte)0x67) && received[0].KeyFrame && received[0].Duration == 166666, "SPS/PPS、关键帧及时间基完整："+block);
}
var truncated = new FragmentedMp4Reader(); truncated.Feed(stream.AsSpan(0, stream.Length-1));
bool eof = false; try { truncated.Complete(); } catch (EndOfStreamException) { eof = true; } Check(eof,"截断片段不伪装为完整视频");
bool invalid = false; try { new FragmentedMp4Reader().Feed(new byte[]{0,0,0,4,109,100,97,116}); } catch (InvalidDataException) { invalid = true; } Check(invalid,"拒绝小于头部的 box");
if (args.Length > 0)
{
    byte[] real = File.ReadAllBytes(args[0]); List<string> digests = [];
    foreach (int block in new[] { 17, 4093, 32768 })
    {
        var parser = new FragmentedMp4Reader(); using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        parser.SampleReady += frame => hash.AppendData(frame.Data);
        for (int offset=0;offset<real.Length;offset+=block) parser.Feed(real.AsSpan(offset,Math.Min(block,real.Length-offset)));
        Check(parser.SampleCount>0 && parser.Width>0,"真实宿主 fMP4 产生可解码样本："+block);
        digests.Add(Convert.ToHexString(hash.GetHashAndReset()));
        Console.WriteLine($"视频样本 {parser.SampleCount}，{parser.Width}×{parser.Height}");
    }
    Check(digests.Distinct().Count()==1,"真实码流不同分块得到完全相同 Annex-B");
}
Console.WriteLine($"共通过 {checks} 项原生视频拆封检查");
