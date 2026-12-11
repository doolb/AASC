using System.Text.Json;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Sessions;

// 两种连接共用窗口与播放器；能力来自所选会话，禁止把插件操作发送到原协议。
internal abstract class RemoteSession : IAsyncDisposable
{
    public Action<ReadOnlyMemory<byte>>? Video { get; set; }
    public Action<EncodedVideoSample>? Sample { get; set; }
    public Action<ReadOnlyMemory<byte>>? Audio { get; set; }
    public Action<ReadOnlyMemory<byte>>? Snapshot { get; set; }
    public Action<ReadOnlyMemory<byte>>? ClipboardImage { get; set; }
    public Action<JsonElement>? Message { get; set; }
    public Action<float,float>? Feedback { get; set; }
    public Action<string>? Status { get; set; }
    public Action<Exception>? Failed { get; set; }
    public abstract long BytesReceived { get; }
    public abstract JsonElement Capabilities { get; }
    public virtual bool Direct => false;
    public string ActualTransport { get; protected set; }="";
    public virtual Task StartMediaAsync(string transport,string? source=null){ActualTransport=Direct?"direct":transport;return SendAsync(new{type="video.start",mediaSource=source});}
    public abstract Task ConnectAsync(string address,int port,string credential,bool startVideo=false);
    public abstract Task SendAsync(object message);
    public virtual Task SendBinaryAsync(byte kind,ReadOnlyMemory<byte> payload)=>Task.FromException(new NotSupportedException("当前连接不支持二进制发送"));
    public abstract Task StopMediaAsync();
    public abstract ValueTask DisposeAsync();
}

internal sealed class PluginRemoteSession : RemoteSession
{
    private readonly PluginSessionClient client=new();
    private RtcVideoReceiver? rtc;
    private string host="";
    public override long BytesReceived => client.BytesReceived+(rtc==null?0:Interlocked.Read(ref rtc.Bytes));
    public override JsonElement Capabilities => client.Capabilities;
    public override Task ConnectAsync(string address,int port,string credential,bool startVideo=false)
    {
        host=address;client.Video=b=>{if(rtc==null)Video?.Invoke(b);};client.Audio=b=>Audio?.Invoke(b);client.Snapshot=b=>Snapshot?.Invoke(b);client.ClipboardImage=b=>ClipboardImage?.Invoke(b);
        client.Message=m=>{var receiver=rtc;if(receiver!=null)_=SignalAsync(receiver,m);Message?.Invoke(m);};client.Feedback=(a,b)=>Feedback?.Invoke(a,b);
        client.Status=s=>Status?.Invoke(s);client.Failed=e=>Failed?.Invoke(e);
        return client.ConnectAsync(address,port,credential,startVideo);
    }
    public override Task SendAsync(object message)=>client.SendAsync(message);
    public override Task SendBinaryAsync(byte kind,ReadOnlyMemory<byte> payload)=>client.SendBinaryAsync(kind,payload);
    private async Task SignalAsync(RtcVideoReceiver receiver,JsonElement message)
    {try{await receiver.SignalAsync(message);}catch(OperationCanceledException){}catch(Exception error){if(ReferenceEquals(rtc,receiver))Failed?.Invoke(error);}}
    public override async Task StartMediaAsync(string transport,string? source=null)
    {
        ActualTransport=transport;
        if(transport!="webrtc"){await base.StartMediaAsync(transport,source);return;}
        RtcVideoReceiver? receiver=null;
        receiver=new RtcVideoReceiver(host,client.SendAsync,sample=>{if(ReferenceEquals(rtc,receiver))Sample?.Invoke(sample);},bytes=>{if(ReferenceEquals(rtc,receiver))Audio?.Invoke(bytes);},error=>{if(ReferenceEquals(rtc,receiver))Failed?.Invoke(error);},client.StunServer);rtc=receiver;
        try{await receiver.StartAsync(source);}catch{if(ReferenceEquals(rtc,receiver))await StopMediaAsync();throw;}
    }
    public override async Task StopMediaAsync()
    {
        var receiver=rtc;rtc=null;ActualTransport="";
        try{if(receiver!=null)await client.SendAsync(new{type="rtc.stop",id=receiver.Id});await client.StopMediaAsync();}
        finally{if(receiver!=null)await receiver.DisposeAsync();}
    }
    public override async ValueTask DisposeAsync()
    {try{await StopMediaAsync();}catch(Exception){}finally{await client.DisposeAsync();}}

}
