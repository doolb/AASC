using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using System.Collections.Concurrent;
using VirtualDesktopClient.Shared;
using VirtualDesktopClient.Media;

// 连接私网插件时不能让系统代理转发账号。显式公网地址与目录的代理设置不能受影响。
foreach (string address in new[] { "127.0.0.1", "::1", "10.1.1.4", "192.168.1.1", "172.16.0.2", "172.31.8.1", "fd00::1", "::ffff:192.168.2.5" })
    if (!PluginSessionClient.LocalPluginTarget(address)) throw new Exception("不应代理插件私网地址");
foreach (string address in new[] { "192.0.2.1", "172.15.0.1", "172.32.0.1", "2001:db8::1", "host.invalid" })
    if (PluginSessionClient.LocalPluginTarget(address)) throw new Exception("意外改变了非局域网的代理选项");

// 浮动和固定入口必须互斥，映射隐藏和小窗分别验证。
var floating = new SessionTools();
if (!floating.Show(false,false) || SessionTools.ShowFixed(true,false,false,true) ||
    !SessionTools.ShowFixed(true,false,false,false) || SessionTools.ShowFixed(true,true,false,false) ||
    SessionTools.ShowFixed(true,false,true,false) || (floating with { Visibility=1 }).Show(true,false))
    throw new Exception("控制中心入口显示错误");
var sleeping = new RelayDevice("test","休眠电脑","host",false,null,"original.control");
if (!PublicHostList.CanWake(sleeping) || PublicHostList.CanWake(sleeping with { Online=true }) ||
    PublicHostList.CanWake(sleeping with { ReverseOnline=true }) || PublicHostList.CanWake(sleeping with { Access="directory" }))
    throw new Exception("唤醒入口权限错误");

// 校验目录角色组合，宿主、无归属和普通控制端均不能恢复旧中转偏好。
var turnAdmin = new RelayAccountProfileInfo("alice", "admin", true, "controller");
if (!turnAdmin.CanUseTurn || (turnAdmin with { IsAdmin=false, Role="user" }).CanUseTurn ||
    (turnAdmin with { Account=null }).CanUseTurn || (turnAdmin with { DeviceRole="host" }).CanUseTurn)
    throw new InvalidOperationException("Relay 中转权限判断异常");

if(args.Length==0 || args.SequenceEqual(new[]{"--navigation"})){
    NavigationChecks.Run();
    await UnifiedDevicesChecks.RunAsync();
    SmallWindowChecks.Run();
    if(args.Length!=0)return;
}

if(args.SequenceEqual(new[]{"--public-target"})){
    var a=new RelayDevice(new string('a',64),"Deck","host",true,null);
    var b=a with {Id="71cbcae8"+new string('b',56),Name="DESKTOP-1I50TLH"};
    RelayDevice[] rows=[a,b];
    if(RelayDevice.SelectionIndex(rows,b.Id)!=1 || RelayDevice.SelectionIndex([b,a],b.Id)!=0 ||
       RelayDevice.SelectionIndex([a],b.Id)!=0 || RelayDevice.SelectionIndex([],b.Id)!=-1 ||
       RelayDevice.SelectionIndex(rows,null)!=0)throw new Exception("公网选择未跟随设备 ID");
    string tag=RelayDevice.TargetTag(b.Name+"\r\n",b.Id);
    if(!tag.Contains("hostId=71cbcae8")||tag.Contains(b.Name)||tag.Contains('\n')||tag.Contains(b.Id))
        throw new Exception("公网目标日志未脱敏");
    using var encNative=JsonDocument.Parse("""{"lastEncoder":"native","fallbackReason":""}""");
    using var encUnknown=JsonDocument.Parse("""{"lastEncoder":"other","fallbackReason":"arbitrary raw text"}""");
    if(VideoDiagnostic.EncoderSummary(encNative.RootElement)!="lastEncoder=native fallback=False" ||
       VideoDiagnostic.EncoderSummary(encUnknown.RootElement)!="lastEncoder=unknown fallback=True")
        throw new Exception("宿主编码器诊断未限制输出字段");
    var header=new byte[33];
    Convert.FromHexString("89504E470D0A1A0A0000000D4948445200000001000000010806000000").CopyTo(header,0);
    if(!ClipboardImageTransfer.HostCompatible(header))throw new Exception("8-bit PNG");
    header[24]=16;
    if(ClipboardImageTransfer.HostCompatible(header))throw new Exception("16-bit PNG");
    header[24]=8;header[28]=1;
    if(ClipboardImageTransfer.HostCompatible(header))throw new Exception("interlaced PNG");
    if(!VideoStartup.CanOfferStill(true,true,0,false) || VideoStartup.CanOfferStill(true,true,1,false)
        || VideoStartup.CanOfferStill(false,true,0,false) || VideoStartup.CanOfferStill(true,false,0,false)
        || VideoStartup.CanOfferStill(true,true,0,true) || VideoStartup.CanOfferStill(true,true,null,false))
        throw new Exception("静态截图入口未隔离");
    var reported=JsonSerializer.Deserialize<RelayDevice>("""{"Id":"12345678","Name":"PC","Role":"host","Online":true,"Version":"0.4","LastSeen":1000}""")!;
    if(!reported.Display.Contains("0.4")||!reported.Display.Contains("1970"))throw new Exception("设备状态缺失");
    const string json="""{"entries":{"virtual-desktop-client-android-arm64.apk":{"versionCode":5,"bytes":100,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","url":"https://invalid.example"}}}""";
    if(!DesktopUpdates.Newer(json,4) || DesktopUpdates.Newer(json,5) || DesktopUpdates.Newer("{}",4))
        throw new Exception("版本比较失败");
    const string windows="""{"generatedAt":"2099-01-01T00:00:00Z","entries":{"virtual-desktop-client-wpf-win-x64.zip":{"bytes":10,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"client/wpf-win-x64/Client.Wpf.dll":{"bytes":11,"sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}}""";
    if(!DesktopUpdates.Newer(windows)||DesktopUpdates.Newer(windows.Replace("2099","2000"))||DesktopUpdates.Newer(windows,0,true))
        throw new Exception("Windows 清单未正确区分构建和平台");
    Console.WriteLine("public target OK");return;
}
if(args.SequenceEqual(new[]{"--security-client"})){
    await SessionSecurityChecks.Interop();return;
}
if(args.SequenceEqual(new[]{"--display-client"})){
    await SessionDisplayChecks.Interop();return;
}
if(args.SequenceEqual(new[]{"--annotation-client"})){
    await AnnotationChecks.Interop();return;
}
if(args.SequenceEqual(new[]{"--mobile-publisher"})){
    await MobileShareChecks.Run();return;
}
if(args.SequenceEqual(new[]{"--assistance-client"})){
    await AssistanceClientChecks.Run();return;
}
if(args.SequenceEqual(new[]{"--file-client"})){
    await FileClientChecks.Run();return;
}
await SessionSecurityChecks.Run();
await SessionDisplayChecks.Run();
AnnotationChecks.Run();
TabletChecks.Run();
{
    long now=0;
    var noPacket=new VideoStartup(()=>now);
    now=41000;Check(noPacket.Expired()==null,"尚未开始播放");
    noPacket.Start();now+=39999;Check(noPacket.Expired()==null,"首包计时不提前");
    now++;Check(noPacket.Expired()!.Contains("未收到视频数据")&&noPacket.Expired()==null,"首包只超时一次");
    var noFrame=new VideoStartup(()=>now);noFrame.Start();now+=39000;noFrame.Data();
    now+=14999;noFrame.Data();Check(noFrame.Expired()==null,"首包后独立等待首帧");
    now++;Check(noFrame.Expired()!.Contains("未输出首帧"),"后续数据不得延长首帧期限");
    var early=new VideoStartup(()=>now);early.Data();early.Frame();early.Start();now+=90000;
    Check(early.Expired()==null,"提前出画时不触发过期");
}
ShortcutEditorChecks.Run();
TunnelSettingsChecks.Run();
await DeviceLibraryChecks.Run();
Check(!ClientUi.CanInput(JsonSerializer.SerializeToElement(new{input=true,access=new[]{"media"}})),"只观看错误允许输入");
Check(!ClientUi.CanInput(JsonSerializer.SerializeToElement(new{input=false})),"宿主已关闭输入");
Check(ClientUi.CanInput(JsonSerializer.SerializeToElement(new{video=true})),"旧版本能力缺省应兼容");
Check(ClientUi.IsInput(new{type="input.send",kind="Gamepad"})&&!ClientUi.IsInput(new{type="input.release"}),"仅观看不能遗漏手柄或吞掉释放");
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
// 应用主动离开和对方先关闭分别检查。认证成功的任务不会自动回到未完成状态。
{
    using var limit=new CancellationTokenSource(TimeSpan.FromSeconds(10));
    await using var remoteClosed=new PluginSessionClient();
    var lost=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
    remoteClosed.Failed=_=>lost.TrySetResult(remoteClosed.Ready);
    var opening=remoteClosed.ConnectAsync("127.0.0.1",port,"close-test",false);
    var context=await listener.GetContextAsync().WaitAsync(limit.Token);
    using var ws=(await context.AcceptWebSocketAsync(null)).WebSocket;
    var data=new byte[1024];
    var auth=await ws.ReceiveAsync(data,limit.Token);
    Check(auth.MessageType==WebSocketMessageType.Text&&auth.EndOfMessage,"退出联验缺少认证请求");
    using var json=JsonDocument.Parse(data.AsMemory(0,auth.Count));
    Check(json.RootElement.GetProperty("type").GetString()=="session.authenticate","退出联验请求类型错误");
    await ws.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="session.ready",input=true}),WebSocketMessageType.Text,true,limit.Token);
    await opening.WaitAsync(limit.Token);Check(remoteClosed.Ready,"认证后应可操作");
    await ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure,"test",limit.Token);
    Check(!await lost.Task.WaitAsync(limit.Token)&&!remoteClosed.Ready,"对端关闭后仍报告就绪");
    async Task Rejected(Func<Task> send)
    {
        try{await send().WaitAsync(limit.Token);}
        catch(IOException){return;}
        throw new InvalidOperationException("关闭后仍接受发送");
    }
    await Rejected(()=>remoteClosed.SendAsync(new{type="input.release"}));
    await Rejected(()=>remoteClosed.SendBinaryAsync(4,new byte[]{1}));
    Console.WriteLine("插件远端关闭即撤销就绪，文本与二进制均不再发送");
}
Console.WriteLine("原生UI插件会话：任意非空令牌、控制独立连接、能力/配置快照、截图分流、操作失败恢复、监控空值及媒体/输入释放通过");
// 图片通道用真实 IHDR 头和合成边界长度校验帧配对，不访问系统剪贴板。
var transfers=new ClipboardImageTransfer();
var pngHeader=Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+M/wHwAEAQH/cetH5QAAAABJRU5ErkJggg==");
int Header(string? id,int size,bool subscribed=true)=>transfers.Announce(JsonSerializer.SerializeToElement(new{id,size}),subscribed);
Check(!transfers.Take(pngHeader,true,out _),"拒绝无元数据帧");
string imageRequest=transfers.Begin();
Check(Header(null,pngHeader.Length)==pngHeader.Length&&transfers.Take(pngHeader,true,out bool watcher)&&!watcher,"订阅消息不得抢占手动请求");
Check(Header("old",pngHeader.Length)<0&&!transfers.Take(pngHeader,true,out _),"拒绝未知 ID");
Check(Header(imageRequest,pngHeader.Length,false)>0&&transfers.Take(pngHeader,false,out bool manual)&&manual,"未订阅时可主动复制");
Check(!transfers.Take(pngHeader,true,out _)&&Header(imageRequest,pngHeader.Length)<0,"响应只接受一次");
Check(Header(null,pngHeader.Length)>0&&!transfers.Take(pngHeader,false,out _),"读到一半关闭同步");
Check(Header(null,pngHeader.Length+1)>0&&!transfers.Take(pngHeader,true,out _),"元数据大小不匹配");
imageRequest=transfers.Begin();transfers.Reset();
Check(Header(imageRequest,pngHeader.Length)<0&&Header(null,pngHeader.Length,false)<0,"换端和关闭后拒绝迟到回复");
var atLimit=new byte[ClipboardImageTransfer.Limit];pngHeader.CopyTo(atLimit,0);
Check(Header(null,atLimit.Length)>0&&transfers.Take(atLimit,true,out _)&&Header(null,atLimit.Length+1)<0,"8 MiB 及上界");
atLimit[18]=32;atLimit[19]=1;
Check(!ClipboardImageTransfer.ValidHeader(atLimit),"拒绝边长 8193");
Console.WriteLine("图片剪贴板请求关联、开关、换端、8 MiB 和分辨率边界通过");
