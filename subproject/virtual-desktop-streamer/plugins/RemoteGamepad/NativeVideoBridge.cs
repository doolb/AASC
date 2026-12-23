using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.Serialization.Json;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>仅由插件启动的无端口原协议客户端；视频原码流只做封装，截图从同一宿主码流解码。</summary>
    internal sealed class NativeVideoBridge : IMediaSource
    {
        private readonly IHostNativePeerSession? nativePeer;
        private bool peerOwned;
        public NativeVideoBridge() { }
        public NativeVideoBridge(IHostNativePeerSession? nativePeer) { this.nativePeer=nativePeer; }
        public string Source => "native";
        private readonly object gate = new object();
        private WorkerProcess? worker;
        private Task? output;
        private bool owned, left, right, middle;
        private float x, y;
        private volatile bool inputPipeReady;
        private bool lowBandwidth;
        public bool Active => worker != null && inputPipeReady;
        public Task Completion => output ?? Task.CompletedTask;
        public async Task StartAsync(RemoteConfig config, string address, string directory, Func<byte, byte[], Task> packet, CancellationToken token, bool screenshot, string? browserBandwidth = null)
        {
            if (!MediaLease.Gate.Wait(0)) throw new InvalidOperationException("原协议视频已被其他会话占用");
            owned = true;
            try {
                HostNativePeer? seed=null;
                if(nativePeer!=null) { seed=nativePeer.StartNativePeer(!screenshot);peerOwned=true; }
                string mode=nativePeer==null?(screenshot?"--snapshot":"--web"):(screenshot?"--host-snapshot":"--host-web");
                string arguments = string.Join(" ", new[] { address, directory, config.Account, config.FfmpegPath, mode }.SelectQuote());
                var errors = new System.Text.StringBuilder("mode="+mode+Environment.NewLine);
                lowBandwidth=browserBandwidth==VirtualDesktopClient.Shared.BrowserBandwidth.Low;
                worker = LocalWorker.Start(config.CorePath, arguments, config.AssembliesDirectory,line=>{ lock(errors) { errors.AppendLine(line);if(errors.Length>8192)errors.Remove(0,errors.Length-8192); } },browserBandwidth);
                if(seed!=null) {
                    worker.StandardInput.WriteLine("{\"key\":\""+Convert.ToBase64String(seed.Key)+"\",\"iv\":\""+Convert.ToBase64String(seed.IV)+"\",\"encrypted\":"+(seed.Encrypted?"true":"false")+",\"ports\":["+string.Join(",",seed.Ports)+"]}");worker.StandardInput.Flush();
                    Array.Clear(seed.Key,0,seed.Key.Length);Array.Clear(seed.IV,0,seed.IV.Length);
                }
                inputPipeReady=true;
                var started = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                output = Task.Run(async () => {
                    try {
                        byte[] header = new byte[5];
                        using (var image = new MemoryStream()) {
                            int previous = -1;
                            while (!token.IsCancellationRequested) {
                                await ReadAsync(worker.StandardOutput.BaseStream, header, token).ConfigureAwait(false);
                                int size = BitConverter.ToInt32(header, 1);
                                if (size < 0 || size > 32*1024*1024) throw new InvalidDataException("原协议工作进程帧过大");
                                byte[] data = new byte[size]; await ReadAsync(worker.StandardOutput.BaseStream, data, token).ConfigureAwait(false);
                                if (header[0] == 1) {
                                    foreach (byte value in data) {
                                        if (image.Length == 0 && previous == 255 && value == 216) { image.WriteByte(255); image.WriteByte(value); }
                                        else if (image.Length > 0) image.WriteByte(value);
                                        if (image.Length > 16*1024*1024) throw new InvalidDataException("截图过大");
                                        if (image.Length > 0 && previous == 255 && value == 217) { await packet(3, image.ToArray()).ConfigureAwait(false); started.TrySetResult(true); return; }
                                        previous = value;
                                    }
                                    continue;
                                }
                                // v2 二进制：1 PCM，2 fMP4，3 JPEG；文本数据由插件外层封装。
                                if (header[0] == 2) await packet(1, data).ConfigureAwait(false);
                                if (header[0] == 4) { await packet(2, data).ConfigureAwait(false); started.TrySetResult(true); }
                                if (header[0] == 6) await packet(6, data).ConfigureAwait(false);
                                if (header[0] == 7) await packet(7, data).ConfigureAwait(false);
                                if (header[0] == 8) await packet(3, data).ConfigureAwait(false);
                            }
                        }
                    } catch (Exception ex) { lock(errors) { var failure=new IOException("原协议工作进程失败："+errors.ToString(),ex);started.TrySetException(failure); } throw; }
                });
                using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(token)) {
                    deadline.CancelAfter(30000);
                    var timeout = Task.Delay(Timeout.Infinite, deadline.Token);
                    if (await Task.WhenAny(started.Task, timeout).ConfigureAwait(false) != started.Task) throw new TimeoutException("原协议画面未就绪");
                    await started.Task.ConfigureAwait(false);
                }
            } catch { Dispose(); throw; }
        }
        public void Send(RemoteRequest request)
        {
            bool Finite(float n) => !float.IsNaN(n)&&!float.IsInfinity(n);
            if(!Finite(request.X)||!Finite(request.Y)||Math.Abs(request.X)>32767||Math.Abs(request.Y)>32767||request.Code<0||request.Code>254||request.Buttons<0||request.Buttons>65535||request.LeftTrigger<0||request.LeftTrigger>255||request.RightTrigger<0||request.RightTrigger>255||new[]{request.LeftX,request.LeftY,request.RightX,request.RightY}.Any(n=>n< -32768||n>32767))throw new ArgumentException("原协议输入超出范围");
            if(request.Kind=="MouseMove"&&(request.X<0||request.X>1||request.Y<0||request.Y>1))throw new ArgumentException("鼠标坐标超出范围");
            if (request.Type == "input.release") { left=right=middle=false; Write(new NativeInput { Kind="release" }); return; }
            switch (request.Kind) {
                case "KeyDown": case "KeyUp": Write(new NativeInput { Kind="virtualKey", Code=request.Code, Down=request.Kind=="KeyDown" }); break;
                case "MouseMove": x=request.X; y=request.Y; Pointer(); break;
                case "MouseDown": case "MouseUp":
                    bool down=request.Kind=="MouseDown";
                    switch(request.Code) { case 1:left=down;break;case 2:right=down;break;case 3:middle=down;break;default:throw new ArgumentException("原协议仅支持三个鼠标按钮"); } Pointer(); break;
                case "MouseRelative": Write(new NativeInput { Kind="mouse", Dx=request.X,Dy=request.Y,Left=left,Right=right,Middle=middle }); break;
                case "Scroll": Write(new NativeInput { Kind="mouse", Scroll=(int)request.Y,Left=left,Right=right,Middle=middle }); break;
                case "Gamepad": Write(new NativeInput { Kind="gamepad",Buttons=unchecked((short)request.Buttons),Lx=request.LeftX,Ly=request.LeftY,Rx=request.RightX,Ry=request.RightY,Lt=request.LeftTrigger,Rt=request.RightTrigger }); break;
                case "ReleaseAll": Send(new RemoteRequest { Type="input.release" }); break;
                default: throw new ArgumentException("未知输入类型");
            }
        }
        private void Pointer() => Write(new NativeInput { Kind="pointer",X=x,Y=y,Active=true,Left=left,Right=right,Middle=middle });
        public void Snapshot() => Write(new NativeInput { Kind="snapshot" });
        public void ConfigureMedia(int bitrate, bool keyFrame)
        {
            if(!Active)return;
            if(bitrate<=0)
            {
                if(!keyFrame)return;
                Write(new NativeInput {Kind="media.settings",Bitrate=0,ForceKeyFrame=true});
                return;
            }
            if(!lowBandwidth)return;
            if(bitrate<350000||bitrate>1500000)throw new InvalidDataException("网页编码码率超出预算");
            Write(new NativeInput {Kind="media.settings",Bitrate=bitrate,ForceKeyFrame=keyFrame});
        }
        private void Write(NativeInput value)
        {
            lock(gate) {
                if (worker == null || worker.HasExited) throw new IOException("原协议会话已结束");
                using (var bytes=new MemoryStream()) { new DataContractJsonSerializer(typeof(NativeInput)).WriteObject(bytes,value); worker.StandardInput.WriteLine(System.Text.Encoding.UTF8.GetString(bytes.ToArray())); worker.StandardInput.Flush(); }
            }
        }
        private static async Task ReadAsync(Stream stream, byte[] bytes, CancellationToken token)
        {
            int count=0;
            while(count<bytes.Length) { int n=await stream.ReadAsync(bytes,count,bytes.Length-count,token).ConfigureAwait(false); if(n==0)throw new EndOfStreamException();count+=n; }
        }
        public void Dispose() {
            inputPipeReady=false;var old=worker; worker=null; LocalWorker.Stop(old);
            try { output?.GetAwaiter().GetResult(); } catch(Exception) { }
            try { if(peerOwned) { peerOwned=false;nativePeer!.StopNativePeer(); } } finally { if(owned) { owned=false; MediaLease.Gate.Release(); } }
        }
    }
    internal static class NativeArguments { public static System.Collections.Generic.IEnumerable<string> SelectQuote(this string[] values) { foreach(var value in values) yield return LocalWorker.Quote(value); } }
    [System.Runtime.Serialization.DataContract]
    internal sealed class NativeInput
    {
        [System.Runtime.Serialization.DataMember(Name="bitrate")] public int Bitrate;
        [System.Runtime.Serialization.DataMember(Name="forceKeyFrame")] public bool ForceKeyFrame;
        [System.Runtime.Serialization.DataMember(Name="kind")] public string Kind="";
        [System.Runtime.Serialization.DataMember(Name="code")] public int Code;
        [System.Runtime.Serialization.DataMember(Name="down")] public bool Down;
        [System.Runtime.Serialization.DataMember(Name="active")] public bool Active;
        [System.Runtime.Serialization.DataMember(Name="x")] public float X;
        [System.Runtime.Serialization.DataMember(Name="y")] public float Y;
        [System.Runtime.Serialization.DataMember(Name="dx")] public float Dx;
        [System.Runtime.Serialization.DataMember(Name="dy")] public float Dy;
        [System.Runtime.Serialization.DataMember(Name="left")] public bool Left;
        [System.Runtime.Serialization.DataMember(Name="right")] public bool Right;
        [System.Runtime.Serialization.DataMember(Name="middle")] public bool Middle;
        [System.Runtime.Serialization.DataMember(Name="scroll")] public int Scroll;
        [System.Runtime.Serialization.DataMember(Name="buttons")] public int Buttons;
        [System.Runtime.Serialization.DataMember(Name="lx")] public int Lx;
        [System.Runtime.Serialization.DataMember(Name="ly")] public int Ly;
        [System.Runtime.Serialization.DataMember(Name="rx")] public int Rx;
        [System.Runtime.Serialization.DataMember(Name="ry")] public int Ry;
        [System.Runtime.Serialization.DataMember(Name="lt")] public int Lt;
        [System.Runtime.Serialization.DataMember(Name="rt")] public int Rt;
    }
}
