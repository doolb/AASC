using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using VirtualDesktopClient.Media;

// 原协议数据按 NAL 起始码识别关键帧，覆盖两种起始码与截断数据。
if(!AnnexB.HasIdr(new byte[]{0,0,1,0x65})||!AnnexB.HasIdr(new byte[]{0,0,0,1,0x65})||AnnexB.HasIdr(new byte[]{0x65,0,0,1})||AnnexB.HasIdr(new byte[]{0,0,1,0x41}))throw new Exception("Annex-B关键帧识别失败");
int checks = 0;
void Check(bool value, string name) { if (!value) throw new Exception(name); checks++; Console.WriteLine("通过："+name); }
var pace=new FrameGenerationPacer();
Check(pace.Next(60,60)==(1,0d),"60 Hz 显示目标 60 FPS 按每刷新呈现");
Check(pace.Next(120,60)==(2,0d),"120 Hz 显示目标 60 FPS 每两次刷新呈现");
var fractional=new FrameGenerationPacer();int sumIntervals=0;
for(int i=0;i<60;i++)sumIntervals+=fractional.Next(144,60).SyncInterval;
Check(sumIntervals==144,"144 Hz 显示目标 60 FPS 按余数分配刷新周期");
Check(new FrameGenerationPacer().Next(60,120)==(1,0d),"目标超过显示刷新率时按显示器上限呈现");
var slowTarget=new FrameGenerationPacer().Next(360,60);
Check(slowTarget.SyncInterval==4&&Math.Abs(slowTarget.ExtraDelayMilliseconds-1000d/180)<0.001,"刷新周期超过 DXGI 上限时补充等待");
var third=new SampleLease();var fourth=new SampleLease();
using(var frames=new LatestFrameQueue<SampleLease>()) {
    var first=new SampleLease();var second=new SampleLease();
    frames.Put(first);frames.Put(second);frames.Put(third);
    Check(!first.Disposed&&frames.Replaced==0&&frames.IsFull,"短时连续到达的三个解码采样均保留");
    frames.Put(fourth);
    Check(first.Disposed&&frames.Replaced==1,"呈现积压超过上限时替换并释放最早采样");
    using var taken=frames.Take(CancellationToken.None);
    Check(ReferenceEquals(taken,second)&&!frames.IsFull,"呈现线程按顺序获取保留的解码采样");
}
Check(third.Disposed&&fourth.Disposed,"停止时释放尚未呈现的采样");
foreach(int fps in new[]{1,2,5,10,15,20,24,30,45,60}) {
    var scheduler=new FrameInterpolationScheduler();int total=0;
    for(int i=0;i<=fps*10;i++)total+=scheduler.Next((long)Math.Round(i*10000000d/fps),60,false);
    Check(Math.Abs(total-601)<=1,$"{fps} FPS 源按间隔补到 60 FPS，保留非整数余量");
}
var fixedX2=new FrameInterpolationScheduler();
Check(fixedX2.Next(0,60,true)==1&&fixedX2.Next(100000,60,true)==2&&fixedX2.Next(200000,60,true)==2,"固定 ×2 与输入时间无关，不自动降档");
var longGap=new FrameInterpolationScheduler();longGap.Next(0,60,false);
Check(longGap.Next(100000000,60,false)==600,"十秒源帧间隔可安排 600 个目标槽位");
Check(longGap.Next(100000000,60,false)==1,"异常时间戳不生成无效插值");
var arrival=new VideoArrivalClock(10_000_000);
Check(arrival.Next(1000)==(0L,166667L),"可变采样首帧从零开始");
Check(arrival.Next(334333)==(333333L,333333L),"30FPS到达间隔不写成60FPS");
Check(arrival.Next(334333)==(333334L,1L),"同一到达时刻仍保持时间递增");
Check(arrival.Next(334332)==(333335L,1L),"异常倒退不会回退PTS");
Check(arrival.Next(20_001_000)==(20_000_000L,19_666_665L),"静态保活时间保持真实采样跨度");
Check(Math.Abs(arrival.ElapsedSeconds-2)<.000001,"诊断跨度来自单调时钟");
var androidClock=new VirtualDesktopClient.Shared.MonotonicVideoTimestamp(10_000_000);
Check(androidClock.Next(10_000_000)==1_000_000,"Android绝对微秒保留单调时钟基准");
Check(androidClock.Next(10_333_330)==1_033_333,"Android30FPS间隔不压成60FPS");
Check(androidClock.Next(10_333_330)==1_033_334&&androidClock.Next(10_333_320)==1_033_335,"Android同刻及倒退提交仍严格递增");
Check(androidClock.Next(30_333_330)==3_033_333,"Android两秒静态间隔保持真实跨度");
androidClock.Reset();Check(androidClock.Next(100)==10,"Android格式重建清除旧提交历史");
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
Check(VideoFrameLayout.ZoomMargin(1920,1)==0&&VideoFrameLayout.ZoomMargin(1920,float.NaN)==0&&
    VideoFrameLayout.ZoomMargin(1920,4)==720&&VideoFrameLayout.ZoomMargin(1920,6)==720,"双指画面缩放倍率边界");
Check(VideoFrameLayout.MapZoom(0,1920,4)==.375f&&VideoFrameLayout.MapZoom(1,1920,4)==.625f&&
    VideoFrameLayout.MapZoom(.5f,1082,2.34f)==.5f,"非整数与四倍画面指针反算");
Check(VideoFrameLayout.ZoomMargin(1280)==320&&VideoFrameLayout.ZoomMargin(540)==134,"临时放大源矩形偶数边距");
Check(VideoFrameLayout.MapZoom(0,1280)==.25f&&VideoFrameLayout.MapZoom(1,1280)==.75f&&VideoFrameLayout.MapZoom(.5f,540)==.5f,"临时放大后的指针坐标反算");
using(var limited=new VideoSampleQueue(2,20,keepPrefix:true)){
    var idr=new EncodedVideoSample([0,0,0,1,0x65],0,333333,true,640,360);
    limited.Add(idr);for(int i=0;i<9;i++)limited.Add(idr with {KeyFrame=false});
    Check(limited.TryTake(out var prefix)&&prefix.KeyFrame&&limited.Count==1,"移动端溢出期间仍能解码有效前缀");
    limited.Add(idr with {KeyFrame=false});limited.Add(idr with {Time=51});
    Check(limited.Count==1&&limited.TryTake(out var resumed)&&resumed.Time==51&&limited.Dropped==10,"移动端中断依赖链后只从新 IDR 继续");
}
using(var mobile=new VideoSampleQueue(3,20)){
    var idr=new EncodedVideoSample([0,0,0,1,0x65],0,333333,true,640,360);
    mobile.Add(idr);for(int i=0;i<4;i++)mobile.Add(idr with {KeyFrame=false});
    Check(mobile.Overflows==1&&mobile.Dropped==5&&!mobile.TryTake(out _),"移动端队列溢出后丢弃完整参考链");
    mobile.Add(idr with {Time=40});mobile.Add(idr with {Time=41,KeyFrame=false});
    Check(mobile.TryTake(out var recovered)&&recovered.KeyFrame&&recovered.Time==40,"等待关键帧后恢复");
    mobile.Add(idr with {Data=new byte[16]});
    Check(mobile.TryTake(out var fresh)&&fresh.KeyFrame&&fresh.Data.Length==16&&mobile.Count==0,"字节限额优先保留最新关键帧");
    mobile.Dispose();mobile.Add(idr);Check(!mobile.TryTake(out _),"播放器停止后拒绝新样本");
}
using(var queue=new VideoSampleQueue()) {
    var key=new EncodedVideoSample([0,0,0,1,0x65],0,333333,true,640,360);
    queue.Add(key);
    for(int i=0;i<23;i++)queue.Add(key with{KeyFrame=false});
    Check(queue.Count==24&&queue.Dropped==0&&queue.HighWater==24,"24 帧压缩数据突发不丢失参考链");
    using(var reader=queue.Read(CancellationToken.None).GetEnumerator())for(int i=0;i<24;i++)Check(reader.MoveNext()&&reader.Current.KeyFrame==(i==0),"压缩队列保序读取 "+i);
    for(int i=0;i<20;i++)queue.Add(key);
    Check(queue.Count<=2&&queue.Dropped>0,"IDR 积压只保留最新独立画面");
    for(int i=0;i<VideoSampleQueue.MaximumFrames+2;i++)queue.Add(key with{KeyFrame=false});
    Check(queue.Count==0&&queue.Overflows==1,"P 帧队列溢出后等待 IDR，不继续解码坏参考链");
    queue.Add(key);Check(queue.Count==1,"下一 IDR 恢复播放");
}
using(var byteLimited=new VideoSampleQueue()) {
    var large=new byte[16*1024*1024];
    var key=new EncodedVideoSample(large,0,333333,true,640,360);
    byteLimited.Add(key);
    for(int i=0;i<4;i++)byteLimited.Add(key with{KeyFrame=false});
    Check(byteLimited.Count==0&&byteLimited.Overflows==1,"压缩队列字节上限独立于帧数生效");
}
Check(VirtualDesktopClient.Shared.VideoTransport.Resolve("office",true,true,true)=="office","办公模式显式优先于其他可用传输");
Check(VirtualDesktopClient.Shared.VideoTransport.Resolve("auto",true,true,true)=="webrtc","办公模式不改变自动选路");
Check(VirtualDesktopClient.Shared.VideoTransport.Resolve("auto",false,false,true)=="office","仅有办公能力时自动使用增量画面");
Check(VirtualDesktopClient.Shared.VideoTransport.Normalize("office")=="office","记住办公传输偏好");
Check(VirtualDesktopClient.Shared.VideoTransport.NormalizeTier(null)=="balanced" &&
    VirtualDesktopClient.Shared.VideoTransport.NormalizeTier("other")=="balanced","旧设备和无效档位均使用均衡办公");
Check(new[]{"economy","balanced","lossless"}.Select(VirtualDesktopClient.Shared.VideoTransport.TierLabel)
    .SequenceEqual(new[]{"极致省流","均衡办公","无损高清"}),"三档办公画质名称与配置顺序");
bool oldOffice=false;
try{VirtualDesktopClient.Shared.VideoTransport.Resolve("office",true,true);}catch(NotSupportedException e){oldOffice=e.Message.Contains("宿主");}
Check(oldOffice,"旧宿主明确拒绝办公模式，不静默切换");
Check(VirtualDesktopClient.Shared.VideoTransport.Resolve("auto",true,true)=="webrtc","自动优先真实 WebRTC 能力");
Check(VirtualDesktopClient.Shared.VideoTransport.Resolve("auto",false,true)=="fmp4","旧宿主自动选择 fMP4");
bool unsupported=false;try{VirtualDesktopClient.Shared.VideoTransport.Resolve("webrtc",false,true);}catch(NotSupportedException){unsupported=true;}
Check(unsupported,"显式选择不可用时不静默回退");
bool badSps=false;try{H264Dimensions.Read(new byte[]{0,0,0,1,0x67,100,0,42});}catch(InvalidDataException){badSps=true;}
Check(badSps,"截断 SPS 拒绝读取越界");
Check(H264Dimensions.Read(Convert.FromHexString("000000016764001facd940f0117ef011000003000100000300320f183196"))==(960,540),"真实High profile SPS 544行裁剪为540");
Check(H264Dimensions.Read(Convert.FromHexString("0000000167640028acd940780227e5c044000003000400000300c83c60c658"))==(1920,1080),"真实High profile SPS 1088行裁剪为1080");
var layout=VideoFrameLayout.Create(1920,1088,1920,1080,2048);
Check(layout.Height==1080&&layout.CodedHeight==1088,"1080有效行与1088存储行分离");
Check(layout.RequiredBytes(2048)==2048L*1088+2048L*543+1920,"NV12额外行填充与UV平面边界");
byte[] aperture=new byte[16];BinaryPrimitives.WriteInt16LittleEndian(aperture.AsSpan(2),8);BinaryPrimitives.WriteInt16LittleEndian(aperture.AsSpan(6),4);SetLittle(aperture,8,640);SetLittle(aperture,12,360);
var cropped=VideoFrameLayout.Create(672,384,640,360,704,aperture);Check(cropped.Left==8&&cropped.Top==4&&cropped.Width==640,"有效区域偏移保留");
void SetLittle(byte[] data,int offset,int value)=>BinaryPrimitives.WriteInt32LittleEndian(data.AsSpan(offset),value);
bool badLayout=false;try{layout.ValidateSurface(1920,720);}catch(InvalidDataException){badLayout=true;}Check(badLayout,"拒绝读取纹理外区域，不拉伸补齐");
bool badStride=false;try{layout.RequiredBytes(1919);}catch(InvalidDataException){badStride=true;}Check(badStride,"拒绝小于像素宽的NV12跨度");
// 黑屏时即使已经收到整帧，启动重试也必须延续到实际呈现。
Check(!VideoDiagnostic.Retry(false,0,2)&&!VideoDiagnostic.Retry(true,0,1)&&VideoDiagnostic.Retry(true,0,2),"启动后每两秒补请求");
Check(!VideoDiagnostic.Retry(true,1,4),"首次呈现后停止补请求");
var diagnostic=new VideoDiagnostic(4096,true,642,1920,1080,8,5,1,2,0);
Check(diagnostic.Summary.Contains("TURN 视频 4096 B")&&diagnostic.Summary.Contains("整帧 8 · 切片 5 · IDR 1 · 解码输出 2 · 呈现 0"),"区分视频入口、解码和呈现");
Check(!default(VideoDiagnostic).Summary.Contains("UDP"),"局域网不误标公网");
var logDir=Directory.CreateTempSubdirectory("wpf-video-");
try{
    string file=Path.Combine(logDir.FullName,"video.log");
    File.WriteAllBytes(file,new byte[1048576]);
    Check(await VideoDiagnosticLog.WriteAsync(VideoEvent.NoOutput,diagnostic,file)&&File.Exists(file+".1")&&File.ReadAllText(file).Contains("NoOutput"),"日志轮换与首帧阶段");
    Check(!await VideoDiagnosticLog.WriteAsync(VideoEvent.Failed,diagnostic,Path.Combine(file,"bad")),"不可写路径不阻断播放");
}finally{logDir.Delete(true);}
Console.WriteLine($"共通过 {checks} 项原生视频拆封检查");

sealed class SampleLease : IDisposable { public bool Disposed; public void Dispose() => Disposed=true; }
