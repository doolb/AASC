using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using System.Collections.Concurrent;
using VirtualDesktopClient.Shared;

// 使用真实WebSocket边界，验证原生控件共用客户端的认证、二进制分流与释放行为。
static void Check(bool value,string label){if(!value)throw new Exception(label);}
using var allocation=new TcpListener(IPAddress.Loopback,0);allocation.Start();int port=((IPEndPoint)allocation.LocalEndpoint).Port;allocation.Stop();
using var listener=new HttpListener();listener.Prefixes.Add($"http://127.0.0.1:{port}/");listener.Start();
var received=new ConcurrentQueue<string>();var receivedTexts=new ConcurrentQueue<string>();var receivedClipboards=new ConcurrentQueue<string>();var snapshot=new TaskCompletionSource<byte[]>();var pong=new TaskCompletionSource();var clipText=new TaskCompletionSource<string>();var serverDone=new TaskCompletionSource();
var server=Task.Run(async()=>{
    try{
        var context=await listener.GetContextAsync();using var ws=(await context.AcceptWebSocketAsync(null)).WebSocket;
        var buffer=new byte[4096];
        async Task Json(object data)=>await ws.SendAsync(JsonSerializer.SerializeToUtf8Bytes(data),WebSocketMessageType.Text,true,CancellationToken.None);
        while(ws.State==WebSocketState.Open){
            using var stream=new MemoryStream();WebSocketReceiveResult part;
            do{part=await ws.ReceiveAsync(buffer,CancellationToken.None);if(part.MessageType==WebSocketMessageType.Close)return;stream.Write(buffer,0,part.Count);}while(!part.EndOfMessage);
            using var document=JsonDocument.Parse(stream.ToArray());var root=document.RootElement;string type=root.GetProperty("type").GetString()!;received.Enqueue(type);
            switch(type){
                case "session.authenticate":Check(root.GetProperty("token").GetString()=="x","令牌应允许任意非空长度");await Json(new{type="session.ready",video=true,audio=true,power=true,clipboard=true,textInput=true});await Json(new{type="config.current",data="{\"autoSleep\":true}"});await ws.SendAsync(new byte[]{3,1,2,3},WebSocketMessageType.Binary,true,CancellationToken.None);break;
                case "session.ping":await Json(new{type="session.pong",id=root.GetProperty("id").GetString()});break;
                case "probe.sync":await Json(new{type="operation.error",error="能力暂不可用"});await Json(new{type="config.current",scope="network.ice",data="{\"stunServer\":\"stun:192.168.1.2:3478\",\"autoSleep\":true}"});await Json(new{type="session.pong",id="probe"});break;
                case "input.send":if(root.TryGetProperty("kind",out var kind)&&kind.GetString()=="TextInput")receivedTexts.Enqueue(root.GetProperty("data").GetString()!);break;
                case "clipboard.set":receivedClipboards.Enqueue(root.GetProperty("data").GetString()!);await Json(new{type="clipboard.accepted",sequence=2});break;
                case "clipboard.get":await Json(new{type="clipboard.text",data="宿主剪贴板回读",sequence=3});break;
                case "audio.stop":serverDone.TrySetResult();break;
            }
        }
    }catch(WebSocketException){}catch(Exception error){serverDone.TrySetException(error);throw;}
});
var client=new PluginSessionClient();bool failed=false;JsonElement saved=default;
client.Failed=_=>failed=true;client.Snapshot=bytes=>snapshot.TrySetResult(bytes.ToArray());
client.Message=message=>{string? type=message.GetProperty("type").GetString();if(type=="config.current")saved=message;if(type=="session.pong")pong.TrySetResult();if(type=="clipboard.text")clipText.TrySetResult(message.GetProperty("data").GetString()!);};
await client.ConnectAsync("127.0.0.1",port,"x",false);await client.SendAsync(new{type="probe.sync"});await pong.Task.WaitAsync(TimeSpan.FromSeconds(5));
Check(!received.Contains("video.start"),"仅控制认证不得自动开启视频");Check(!failed,"操作错误不得关闭控制会话");
Check(client.StunServer=="stun:192.168.1.2:3478","WPF 客户端接收宿主权威 STUN 更新");
Check((await snapshot.Task.WaitAsync(TimeSpan.FromSeconds(5))).SequenceEqual(new byte[]{1,2,3}),"截图二进制分流");
Check(ClientUi.Capability(client.Capabilities,"video")&&ClientUi.Capability(client.Capabilities,"clipboard")&&ClientUi.Capability(client.Capabilities,"textInput"),"真实能力读取含文本输入与剪贴板");Check(saved.GetProperty("data").GetString()!.Contains("true"),"消息快照必须在JsonDocument释放后可读");
await client.SendAsync(new{type="input.send",kind="TextInput",data="你好世界🎉"});
await client.SendAsync(new{type="clipboard.set",data="上传剪贴板✅"});
await client.SendAsync(new{type="clipboard.get"});
Check((await clipText.Task.WaitAsync(TimeSpan.FromSeconds(5)))=="宿主剪贴板回读","客户端接收宿主剪贴板文本");
Check(receivedTexts.Contains("你好世界🎉")&&receivedClipboards.Contains("上传剪贴板✅"),"文本输入与剪贴板推送载荷完整");
using(var telemetry=JsonDocument.Parse("{\"data\":\"{\\\"cpuPercent\\\":null,\\\"gpuPercent\\\":12.3}\"}"))Check(ClientUi.Telemetry(telemetry.RootElement).Contains("不可用"),"监控空值处理");
Check(!JsonSerializer.Serialize(new DeviceEntry()).Contains("token",StringComparison.OrdinalIgnoreCase),"本地设备模型不得保存令牌");
await client.StopMediaAsync();
Check(received.ToArray().TakeLast(3).SequenceEqual(new[]{"video.stop","audio.stop","session.ping"}),"原生切换必须等待有序停止回执");
await client.DisposeAsync();await serverDone.Task.WaitAsync(TimeSpan.FromSeconds(5));await server.WaitAsync(TimeSpan.FromSeconds(5));
Check(received.Contains("input.release")&&received.Contains("video.stop")&&received.Contains("audio.stop"),"销毁必须释放所有会话资源");await client.DisposeAsync();
Console.WriteLine("原生UI插件会话：任意非空令牌、控制独立连接、能力/配置快照、截图分流、操作失败恢复、监控空值及媒体/输入释放通过");
