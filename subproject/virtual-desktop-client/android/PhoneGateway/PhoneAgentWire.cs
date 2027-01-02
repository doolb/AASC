using System.IO;
using System.Text;
using Aasc.Streamer.BrowserMedia;
using static System.Buffers.Binary.BinaryPrimitives;

namespace VirtualDesktopClient.Native;

// 仅供本机双向认证过的助手使用。请求只有有限个操作码，不存在字符串命令或通用 Shell 通道。
// 每轮仅一个在途请求。发送以后即使切屏，也先读完应答，避免把前一个响应错配给下一次请求。
internal sealed class PhoneAgentWire : IPhoneSource,IAsyncDisposable
{
    private readonly PhoneGrant grant;
    private readonly Stream stream;
    private readonly CancellationTokenSource lost=new();
    private readonly SemaphoreSlim serial=new(1,1),writing=new(1,1);
    private readonly Task receiver;
    private TaskCompletionSource<byte[]>? answer;
    private volatile Lane? main,second;
    private int disposed;
    internal CancellationToken Lost=>lost.Token;
    public string TargetId=>PhoneGrant.Id;
    internal PhoneAgentWire(PhoneGrant grant,Stream stream)
    {
        grant.Check();
        this.grant=grant;
        this.stream=stream;
        receiver=Receive();
    }
    private async Task Receive()
    {
        byte[] header=new byte[3];
        try
        {
            while(true)
            {
                await stream.ReadExactlyAsync(header,lost.Token);
                byte channel=header[0];
                int length=ReadUInt16BigEndian(header.AsSpan(1));
                if(channel==0)
                {
                    if(length<2)throw new InvalidDataException();
                    byte[] data=new byte[length];
                    await stream.ReadExactlyAsync(data,lost.Token);
                    if(Interlocked.Exchange(ref answer,null)?.TrySetResult(data)!=true)
                        throw new InvalidDataException();
                    continue;
                }
                int number=channel&127;
                var lane=number==5?second:main;
                if(lane==null || number is <2 or >5 || (number==3 && lane.Audio==null) ||
                   (number==4 && lane.Control==null))throw new InvalidDataException();
                if(channel>=128)
                {
                    if(length!=0)throw new InvalidDataException();
                    lane.Pipes.Dispose();
                    continue;
                }
                if(length is <1 or >16384)throw new InvalidDataException();
                byte[] frame=new byte[length];
                await stream.ReadExactlyAsync(frame,lost.Token);
                if(!lane.Pipes.Token.IsCancellationRequested)lane.Pipes.ReceiveMobile(number,frame);
            }
        }
        catch(Exception){}
        finally
        {
            lost.Cancel();
            main?.Pipes.Dispose();
            second?.Pipes.Dispose();
            Interlocked.Exchange(ref answer,null)?.TrySetCanceled();
        }
    }
    private async ValueTask Send(int channel,ReadOnlyMemory<byte> data,CancellationToken token)
    {
        if(channel is not (0 or 4) || data.Length is <1 or >2048)throw new InvalidDataException();
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(lost.Token,token);
        deadline.CancelAfter(4000);
        await writing.WaitAsync(deadline.Token);
        try
        {
            byte[] frame=new byte[data.Length+3];
            frame[0]=(byte)channel;
            WriteUInt16BigEndian(frame.AsSpan(1),(ushort)data.Length);
            data.CopyTo(frame.AsMemory(3));
            await stream.WriteAsync(frame,deadline.Token);
        }
        catch{lost.Cancel();throw;}
        finally{writing.Release();}
    }
    private async Task<byte[]> Call(byte[] command,CancellationToken token)
    {
        using var queue=CancellationTokenSource.CreateLinkedTokenSource(lost.Token,token);
        await serial.WaitAsync(queue.Token);
        try
        {
            var result=new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
            byte[] reply;
            try
            {
                queue.Token.ThrowIfCancellationRequested();
                Interlocked.Exchange(ref answer,result);
                using var deadline=CancellationTokenSource.CreateLinkedTokenSource(lost.Token);
                deadline.CancelAfter(command[0]==2?16000:6000);
                await Send(0,command,deadline.Token);
                reply=await result.Task.WaitAsync(deadline.Token);
                if(reply[0]!=command[0])throw new InvalidDataException();
            }
            catch
            {
                if(Volatile.Read(ref answer)==result)lost.Cancel();
                throw;
            }
            if(reply[1]!=0)throw new NativeFailure(reply[1] switch{
                1=>"permission",2=>"screen",3=>"unsupported",4=>"version",5=>"cleanup",_=>"upstream"});
            return reply;
        }
        finally{serial.Release();}
    }
    public async Task<ScrcpyDisplays> Inspect(CancellationToken token)
    {
        byte[] data=await Call([1],token);
        string[] parts=Encoding.UTF8.GetString(data,2,data.Length-2).Replace("\r","")
            .Split(["--VD-DISPLAY--","--VD-DEX--","--VD-INPUT--"],StringSplitOptions.None);
        string[] info=parts[0].Trim().Split('\n',StringSplitOptions.TrimEntries);
        if(parts.Length!=4 || info.Length!=3 || !int.TryParse(info[0],out int api) || api<28)
            throw new NativeFailure("unsupported");
        return ScrcpyDisplays.Parse(parts[1],parts[2],parts[3],api,info[1]=="yes",grant.Policy(info[2]=="yes"));
    }
    private static byte[] Command(byte op,params int[] fields)
    {
        byte[] bytes=new byte[1+fields.Length*4];
        bytes[0]=op;
        for(int i=0;i<fields.Length;i++)WriteInt32BigEndian(bytes.AsSpan(1+4*i),fields[i]);
        return bytes;
    }
    public async Task Dex(int display,bool tap,int x,int y,CancellationToken token)
    {
        if(!grant.Dex || !grant.Control || display<=0 || x is <0 or >16383 || y is <0 or >16383)
            throw new UnauthorizedAccessException();
        await Call(Command(4,display,tap?1:0,x,y),token);
    }
    public IPhoneKeys CreateKeys(int display)
    {
        if(!grant.Dex || !grant.Control || display<=0)throw new UnauthorizedAccessException();
        return new Keys(this,display);
    }
    private sealed class Keys(PhoneAgentWire source,int display):IPhoneKeys
    {
        public bool Active {get;private set;}
        public async Task Open(CancellationToken token)
        {
            if(Active)return;
            await source.Call(Command(5,display),token);
            Active=true;
        }
        public async Task Key(int code,bool down,CancellationToken token)
        {
            if(!Active || code is <1 or >255 or 3 or 4 or 187)throw new UnauthorizedAccessException();
            await source.Call(Command(6,display,code,down?0:1),token);
        }
        public async Task Close()
        {
            if(!Active)return;
            Active=false;
            try{await source.Call([7],CancellationToken.None);}
            catch{source.lost.Cancel();throw;}
        }
    }
    public async Task<IPhoneMedia> StartServer(CaptureDisplay display,bool preview,bool audio,string mode,
        int maxSize,int fps,int bitrate,CancellationToken token)
    {
        if(!grant.Roles.Contains(display.Screen.Role) || !display.Screen.Modes.Contains(mode) ||
           (audio && !grant.Audio) || (mode!="view" && !grant.Control) ||
           (preview && (!grant.Preview || audio || mode!="view")))throw new UnauthorizedAccessException();
        bool control=mode=="sdk" || PhoneModes.Relative(mode);
        if((preview?second:main)!=null)throw new NativeFailure("busy");
        var lane=new Lane(this,preview,audio,control);
        if(preview)second=lane;else main=lane;
        // 角色枚举与数值 ID 分开发送，避免把 HDMI 物理输出当作 DeX 的输入目标。
        int role=display.Screen.Role switch{"phone"=>1,"dex"=>2,"external"=>4,_=>0};
        try
        {
            await Call(Command(2,preview?1:0,role,display.DisplayId,audio?1:0,control?1:0,
                maxSize,fps,bitrate),token);
            token.ThrowIfCancellationRequested();
            return lane;
        }
        catch{await lane.DisposeAsync();throw;}
    }
    private sealed class Lane : IPhoneMedia
    {
        private readonly PhoneAgentWire owner;
        private readonly bool preview;
        private int closed;
        internal NativeLink Pipes {get;}=new();
        public Stream Video=>preview?Pipes.Preview:Pipes.Video;
        public Stream? Audio {get;}
        public Stream? Control {get;}
        internal Lane(PhoneAgentWire owner,bool preview,bool audio,bool control)
        {
            this.owner=owner;this.preview=preview;
            if(audio)Audio=Pipes.Audio;
            if(control)Control=Pipes.Input;
            Pipes.BindMobile(owner.Send);
        }
        public async ValueTask DisposeAsync()
        {
            if(Interlocked.Exchange(ref closed,1)!=0)return;
            Pipes.Dispose();
            try
            {
                // 助手先关闭本轮所有输出任务，再确认关闭。确认前不允许复用通道号。
                if(!owner.Lost.IsCancellationRequested)
                    await owner.Call(Command(3,preview?1:0),CancellationToken.None);
            }
            catch{owner.lost.Cancel();throw;}
            finally{if(preview)owner.second=null;else owner.main=null;}
        }
    }
    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        try{if(!lost.IsCancellationRequested)await Call([8],CancellationToken.None);}catch(Exception){}
        if(stream is AdbScreenStream adb)await adb.WaitForExit().ConfigureAwait(false);
        lost.Cancel();
        stream.Dispose();
        await receiver;
    }
}
