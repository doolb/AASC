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
    public Action<JsonElement>? Message { get; set; }
    public Action<float,float>? Feedback { get; set; }
    public Action<string>? Status { get; set; }
    public Action<Exception>? Failed { get; set; }
    public abstract long BytesReceived { get; }
    public abstract JsonElement Capabilities { get; }
    public virtual bool Direct => false;
    public abstract Task ConnectAsync(string address,int port,string credential,bool startVideo=false);
    public abstract Task SendAsync(object message);
    public abstract Task StopMediaAsync();
    public abstract ValueTask DisposeAsync();
}

internal sealed class PluginRemoteSession : RemoteSession
{
    private readonly PluginSessionClient client=new();
    public override long BytesReceived => client.BytesReceived;
    public override JsonElement Capabilities => client.Capabilities;
    public override Task ConnectAsync(string address,int port,string credential,bool startVideo=false)
    {
        client.Video=b=>Video?.Invoke(b);client.Audio=b=>Audio?.Invoke(b);client.Snapshot=b=>Snapshot?.Invoke(b);
        client.Message=m=>Message?.Invoke(m);client.Feedback=(a,b)=>Feedback?.Invoke(a,b);
        client.Status=s=>Status?.Invoke(s);client.Failed=e=>Failed?.Invoke(e);
        return client.ConnectAsync(address,port,credential,startVideo);
    }
    public override Task SendAsync(object message)=>client.SendAsync(message);
    public override Task StopMediaAsync()=>client.StopMediaAsync();
    public override ValueTask DisposeAsync()=>client.DisposeAsync();
}
