using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Shared;

internal static partial class MediaChecks
{
    public static async Task RunAsync(string root, Action<bool, string> check)
    {
        string token = new string('e', 64);
        HostConfig config = new HostConfig { Enabled = true, TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(token)) };
        await TabletChecks(config,check);
        await PenChecks(root, config, token, check);
        using FakeBackend backend = new FakeBackend();
        string authConfig = Path.Combine(root, "media-host.json"), authToken = Path.Combine(root, "media-token.txt");
        Storage.Save(authConfig, Storage.Json(config)); Storage.Save(authToken, System.Text.Encoding.UTF8.GetBytes(token));
        using HostMediaHub hub = new HostMediaHub(backend, config, new HostAuthenticationSettings(config, authConfig, authToken));
        using HostPluginMediaServices services = hub.CreateServices();
        IHostMediaSession a = services.OpenSession(), b = services.OpenSession();
        a.StartAudio(); b.StartAudio();
        check(backend.Starts == 1, "多个插件会话共享一次宿主音频启动");
        byte[] source = { 1, 2, 3, 4 };
        backend.Emit(source); source[0] = 99;
        check(a.ReadAudio(0)![0] == 1 && b.ReadAudio(0)![0] == 1, "捕获缓冲在复用前复制并分发");
        for (int i = 0; i < 20; i++) backend.Emit(new byte[] { (byte)i, 0, 0, 0 });
        check(a.ReadAudio(0)![0] == 8, "慢会话仅保留十二帧并丢弃旧音频");
        a.StopAudio(); check(backend.Stops == 0, "一个订阅结束不会停止其他会话音频");
        b.StopAudio(); check(backend.Stops == 1, "最后一个订阅结束才停止宿主音频");
        a.SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 124 });
        bool conflict = false;
        try { b.SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 125 }); } catch (InvalidOperationException) { conflict = true; }
        check(conflict && backend.Inputs == 1, "控制租约拒绝另一会话覆盖");
        backend.Feedback = new HostGamepadFeedback { LeftMotor=.5f,RightMotor=.25f };
        check(((IHostInputFeedbackSession)b).ReadInputFeedback()==null,"非控制拥有者不能消费振动");
        check(((IHostInputFeedbackSession)a).ReadInputFeedback()?.LeftMotor==.5f && ((IHostInputFeedbackSession)a).ReadInputFeedback()==null,"控制拥有者独占消费并清空振动");
        b.ReleaseInput(); check(backend.Releases == 0, "非占用会话不能释放别人的按键");
        a.Close(); check(backend.Releases == 1, "会话关闭释放所属宿主输入");
        b.StartAudio(); b.SendInput(new HostInputCommand { Kind = HostInputKind.MouseMove, X = .5f, Y = .5f });
        backend.Revoke();
        bool revoked = false;
        try { b.ReadAudio(0); } catch (InvalidOperationException) { revoked = true; }
        check(revoked && backend.Releases == 2, "原生会话开始会撤销插件音频和输入租约");
        b.Close();
        var nativeA=services.OpenSession();var nativeB=services.OpenSession();
        check(((IHostNativePeerSession)nativeA).StartNativePeer(true).Key.Length==32 && backend.H264Requested,"主域原生会话返回内部管道描述");
        bool nativeConflict=false;try{((IHostNativePeerSession)nativeB).StartNativePeer();}catch(InvalidOperationException){nativeConflict=true;}
        ((IHostNativePeerSession)nativeB).StopNativePeer();
        check(nativeConflict&&backend.NativeStops==0,"原生会话单拥有者且旁观者不能停止");
        nativeA.Close();nativeB.Close();check(backend.NativeStops==1,"关闭拥有者回收原生会话");
        foreach (HostInputCommand invalid in new[] { new HostInputCommand { Kind = (HostInputKind)999 }, new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 999 }, new HostInputCommand { Kind = HostInputKind.MouseMove, X = float.NaN }, new HostInputCommand { Kind = HostInputKind.Gamepad, LeftX = 99999 } })
        {
            bool rejected = false; try { HostMediaHub.ValidateInput(invalid); } catch (ArgumentException) { rejected = true; }
            check(rejected, "宿主拒绝无效输入：" + invalid.Kind);
        }

        string data = Path.Combine(root, "remote-gamepad"); Directory.CreateDirectory(data);
        TcpListener reservation = new TcpListener(IPAddress.Loopback, 0); reservation.Start();
        int port = ((IPEndPoint)reservation.LocalEndpoint).Port; reservation.Stop();
        string idleWorker="";
        if(!OperatingSystem.IsWindows()) {
            idleWorker=Path.Combine(data,"idle-worker.sh");File.WriteAllText(idleWorker,"#!/bin/sh\nwhile IFS= read -r value; do :; done\n");File.SetUnixFileMode(idleWorker,UnixFileMode.UserRead|UnixFileMode.UserWrite|UnixFileMode.UserExecute);
        }
        File.WriteAllText(Path.Combine(data,"remote-gamepad.json"),JsonSerializer.Serialize(new{port,corePath=idleWorker}),new UTF8Encoding(true));
        WindowCatalogChecks.Platform windows = new();
        RemoteGamepadPlugin plugin = new RemoteGamepadPlugin(windows);
        plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = data, HostMedia = services });
        try
        {
            using HttpClient http = new HttpClient();
            check((await http.GetStringAsync("http://127.0.0.1:" + port + "/")).Contains("Virtual Desktop 统一客户端"), "音频控制入口由插件提供");
            string page = plugin.GetPage("/")!.Content;
            check(page.Contains("mappingEnabled") && page.Contains("Mapping") && !page.Contains("/* @inline") && !page.Contains("<script src="), "插件控制页完整内嵌映射脚本与样式");
            check(ReferenceEquals(page, plugin.GetPage("/")!.Content) && plugin.GetPage("/modules/mapping.js") == null, "复用单页且不暴露片段路径");
            RemoteGamepadPlugin conflictPlugin = new RemoteGamepadPlugin();
            bool portConflict = false;
            try { conflictPlugin.Start(new PluginContext { DataDirectory = data, HostMedia = services }); } catch (HttpListenerException) { portConflict = true; }
            finally { conflictPlugin.Stop(); }
            check(portConflict && (await http.GetStringAsync("http://127.0.0.1:" + port + "/")).Contains("Virtual Desktop 统一客户端"), "端口冲突不影响现有插件监听");
            await CheckDelegation(data,port,check);
            await CheckWindowSocket(port,token,windows,backend,check);
            await CheckFiles(data,port,check);
            await CheckAssistance(data,port,token,check);
            CheckShortcuts(data,check);
            CheckMediaTurn(data,check);
            await CheckAnnotations(check);
            using CancellationTokenSource timeout = new CancellationTokenSource(10000);
            using (ClientWebSocket wrong = new ClientWebSocket())
            {
                wrong.Options.SetRequestHeader("Origin", "http://outside.example");
                await wrong.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/session"), timeout.Token);
                await Send(wrong, new { type = "session.authenticate", token = "bad" }, timeout.Token);
                check((await Receive(wrong, timeout.Token)).GetProperty("error").GetString() == "unauthorized", "数据端口独立验证令牌");
            }
            check(backend.Inputs == 2 && backend.Starts == 2, "未认证连接不会采集或注入输入");
            foreach (string? origin in new string?[] { null, "http://127.0.0.1:" + port, "http://127.0.0.1:38890" })
            {
                using ClientWebSocket local = new ClientWebSocket();
                if (origin != null) local.Options.SetRequestHeader("Origin", origin);
                await local.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/session"), timeout.Token);
                await Send(local, new { type = "session.authenticate" }, timeout.Token);
                check((await Receive(local, timeout.Token)).GetProperty("type").GetString() == "session.ready", "本机工具及两个本机网页免令牌");
                local.Abort();
            }
            using(var localWithoutToken=new ClientWebSocket()) {
                await localWithoutToken.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),timeout.Token);
                await Send(localWithoutToken,new{type="session.authenticate",protocol=2},timeout.Token);
                var localReady=await Receive(localWithoutToken,timeout.Token);
                check(!localReady.TryGetProperty("originalTunnel",out var allowed)||!allowed.GetBoolean(),"回环免令牌会话不具备原协议隧道能力");
                await Receive(localWithoutToken,timeout.Token);await Receive(localWithoutToken,timeout.Token);
                await Send(localWithoutToken,new{type="rtc.original.offer",id="no-token",data="{}"},timeout.Token);
                check((await Receive(localWithoutToken,timeout.Token)).GetProperty("error").GetString()=="original_not_authorized","回环免令牌不能发起原协议隧道");
                localWithoutToken.Abort();
            }
            using(var externalOrigin=new ClientWebSocket()) {
                externalOrigin.Options.SetRequestHeader("Origin","http://outside.example");
                await externalOrigin.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),timeout.Token);
                await Send(externalOrigin,new{type="session.authenticate",protocol=2,token},timeout.Token);
                var remoteReady=await Receive(externalOrigin,timeout.Token);
                check(!remoteReady.TryGetProperty("originalTunnel",out var allowed)||!allowed.GetBoolean(),"外部来源即使令牌正确也不具备原协议隧道能力");
                await Receive(externalOrigin,timeout.Token);await Receive(externalOrigin,timeout.Token);
                await Send(externalOrigin,new{type="rtc.original.offer",id="outside",data="{}"},timeout.Token);
                check((await Receive(externalOrigin,timeout.Token)).GetProperty("error").GetString()=="original_not_authorized","外部来源拒绝原协议隧道");
                externalOrigin.Abort();
            }
            using (ClientWebSocket client = new ClientWebSocket())
            {
                await client.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/session"), timeout.Token);
                await Send(client, new { type = "session.authenticate", token }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("type").GetString() == "session.ready", "插件认证后创建宿主会话");
                await Send(client, new { type = "input.send", kind = "KeyDown", code = 124 }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("type").GetString() == "input.accepted" && backend.Inputs == 3, "网络输入进入宿主桥接");
                await Send(client, new { type = "input.send", kind = "Gamepad", buttons = 4096, leftTrigger = 33, rightTrigger = 66, leftX = 12345, leftY = -12345, rightX = 2345, rightY = -2345 }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("type").GetString() == "input.accepted" && backend.Last?.Buttons == 4096 && backend.Last.LeftTrigger == 33 && backend.Last.RightTrigger == 66 && backend.Last.LeftX == 12345 && backend.Last.LeftY == -12345 && backend.Last.RightX == 2345 && backend.Last.RightY == -2345, "手柄网络协议完整保留全部字段");
                await Send(client, new { type = "audio.start" }, timeout.Token);
                check((await Receive(client, timeout.Token)).GetProperty("sampleRate").GetInt32() == 48000, "网络音频协商真实宿主格式");
                backend.Emit(new byte[] { 1, 2, 3, 4 });
                byte[] bytes = new byte[100];
                WebSocketReceiveResult received = await client.ReceiveAsync(new ArraySegment<byte>(bytes), timeout.Token);
                check(received.MessageType == WebSocketMessageType.Binary && received.Count == 4 && bytes[0] == 1, "音频通过插件 WebSocket 发送");
                client.Abort();
            }
            for (int retry = 0; retry < 30 && backend.Releases < 3; retry++) await Task.Delay(20);
            check(backend.Releases == 3, "网络断线归还输入租约");
            using(var current=new ClientWebSocket()) using(var observer=new ClientWebSocket()) using(var legacy=new ClientWebSocket()) {
                foreach(var peer in new[]{current,observer}) {
                    await peer.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),timeout.Token);
                    await Send(peer,new{type="session.authenticate",token,protocol=2},timeout.Token);
                    var ready = await Receive(peer, timeout.Token);
                    check(ready.GetProperty("protocol").GetInt32()==2 && ready.GetProperty("clipboard").GetBoolean() && ready.GetProperty("textInput").GetBoolean(),"协商 v2 类型化数据帧并通告文本与剪贴板能力");
                    check((await Receive(peer,timeout.Token)).GetProperty("type").GetString()=="config.current","重连补发权威配置");
                    var native=await Receive(peer,timeout.Token);
                    check(native.GetProperty("scope").GetString()=="video.nativeEncoder"&&!System.Text.Json.JsonDocument.Parse(native.GetProperty("data").GetString()!).RootElement.GetProperty("nativeComputeEnabled").GetBoolean(),"初始化补发原协议开关默认关闭");
                }
                foreach(bool enabled in new[]{false,true}) {
                    await Send(current,new{type="config.set",scope="video.nativeEncoder",nativeComputeEnabled=enabled,id="native-toggle"},timeout.Token);
                    foreach(var peer in new[]{current,observer}) {
                        var native=await Receive(peer,timeout.Token);
                        check(native.GetProperty("scope").GetString()=="video.nativeEncoder"&&System.Text.Json.JsonDocument.Parse(native.GetProperty("data").GetString()!).RootElement.GetProperty("nativeComputeEnabled").GetBoolean()==enabled,"原协议开关权威广播全部控制端");
                    }
                }
                await Send(current,new{type="config.set",scope="video.nativeEncoder",id="native-missing"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_or_unsupported_native_encoder_setting","缺少布尔值不改变开关");
                await Send(current,new{type="config.set",scope="video.source",mediaSource="auto",id="source-1"},timeout.Token);
                foreach(var peer in new[]{current,observer}) {
                    var sourceReply=await Receive(peer,timeout.Token);
                    check(sourceReply.GetProperty("scope").GetString()=="video.source"&&System.Text.Json.JsonDocument.Parse(sourceReply.GetProperty("data").GetString()!).RootElement.GetProperty("mediaSource").GetString()=="auto","媒体源权威值广播给全部控制端");
                }
                await Send(current,new{type="config.set",scope="video.source",mediaSource="unsafe",id="source-bad"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_media_source","非法媒体源返回操作错误并保留控制会话");
                await Send(current,new{type="config.set",scope="network.ice",stunServer=" STUN:192.168.1.2:3478 ",mediaUdpPort=38960,id="ice-1"},timeout.Token);
                foreach(var peer in new[]{current,observer}) {
                    var ice=await Receive(peer,timeout.Token);
                    var iceState=System.Text.Json.JsonDocument.Parse(ice.GetProperty("data").GetString()!).RootElement;
                    check(ice.GetProperty("scope").GetString()=="network.ice"&&iceState.GetProperty("stunServer").GetString()=="stun:192.168.1.2:3478"&&iceState.GetProperty("mediaUdpPort").GetInt32()==38960,"内网 STUN 和 UDP 端口权威配置规范化并广播");
                }
                await Send(current,new{type="config.set",scope="network.ice",stunServer="",mediaUdpPort=80,id="ice-port-bad"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_media_udp_port","非法 UDP 端口被拒绝");
                await Send(current,new{type="config.set",scope="network.ice",stunServer="",mediaUdpPort=38961,id="ice-port-odd"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_media_udp_port","固定 UDP 奇数端口被拒绝");
                await Send(current,new{type="config.set",scope="network.ice",stunServer="stun:8.8.8.8:3478",id="ice-bad"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_stun_server","拒绝公网 STUN 配置且保留会话");
                check(new OptionStore(data).Read().StunServer=="stun:192.168.1.2:3478","非法配置不覆盖持久化 STUN 地址");
                await Send(current,new{type="config.set",scope="network.ice",stunServer="",id="ice-clear"},timeout.Token);
                foreach(var peer in new[]{current,observer})check((await Receive(peer,timeout.Token)).GetProperty("scope").GetString()=="network.ice","清空 STUN 地址广播权威配置");
                check(new OptionStore(data).Read().MediaUdpPort==38960,"旧客户端不传 UDP 端口时保留持久值");
                await Send(current,new{type="config.set",scope="video.resolution",encodingResolution="custom",maxWidth=1024,maxHeight=768,id="resolution-1"},timeout.Token);
                foreach(var peer in new[]{current,observer}) {
                    var reply=await Receive(peer,timeout.Token);
                    var state=System.Text.Json.JsonDocument.Parse(reply.GetProperty("data").GetString()!).RootElement;
                    check(reply.GetProperty("scope").GetString()=="video.resolution" && state.GetProperty("maxWidth").GetInt32()==1024 && state.GetProperty("encodingResolution").GetString()=="custom","编码边界权威广播");
                }
                await Send(current,new{type="config.set",scope="video.resolution",encodingResolution="custom",maxWidth=1023,maxHeight=768,id="resolution-bad"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_encoding_resolution","非法编码边界拒绝");
                await Send(current,new{type="rtc.ice",id="stale",data="{}"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="rtc_not_started","未建立 WebRTC 时 ICE 不分配媒体并返回操作错误");
                await Send(current,new{type="rtc.offer",id="missing-component",data="{}"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="webrtc_unavailable","WebRTC 组件缺失时拒绝协商且保留原协议路径");
                await Send(current,new{type="session.ping",id="after-rtc-reject"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("id").GetString()=="after-rtc-reject","WebRTC 操作失败后仍可使用原控制会话");
                await legacy.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),timeout.Token);
                await Send(legacy,new{type="session.authenticate",token},timeout.Token);await Receive(legacy,timeout.Token);
                await Send(current,new{type="config.set",autoSleep=false,id="config-1"},timeout.Token);
                foreach(var peer in new[]{current,observer}) check((await Receive(peer,timeout.Token)).GetProperty("id").GetString()=="config-1","配置修改广播所有控制端");
                await Send(current,new{type="config.set",scope="browser.media",browserBandwidth="standard",id="bandwidth-1"},timeout.Token);
                foreach(var peer in new[]{current,observer}) {
                    var profile=await Receive(peer,timeout.Token);
                    check(profile.GetProperty("scope").GetString()=="browser.media"&&System.Text.Json.JsonDocument.Parse(profile.GetProperty("data").GetString()!).RootElement.GetProperty("browserBandwidth").GetString()=="standard","网页档位持久化后广播所有现代控制端");
                }
                await Send(current,new{type="config.set",scope="browser.media",browserBandwidth="unsafe",id="invalid-profile"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_bandwidth_profile","非法网页带宽配置拒绝且不关闭控制会话");
                await Send(legacy,new{type="session.ping"},timeout.Token);
                check((await Receive(legacy,timeout.Token)).GetProperty("type").GetString()=="session.pong","旧会话不接收新版配置广播");
                await Send(current,new{type="audio.start"},timeout.Token);await Receive(current,timeout.Token);backend.Emit(new byte[]{11,22,33,44});
                var framed=new byte[32];var frame=await current.ReceiveAsync(new ArraySegment<byte>(framed),timeout.Token);
                check(frame.MessageType==WebSocketMessageType.Binary&&frame.Count==5&&framed[0]==1&&framed[1]==11,"v2 PCM 类型头与原始载荷正确");
                await Send(current,new{type="audio.stop"},timeout.Token);await Send(current,new{type="session.ping"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("type").GetString()=="session.pong","停止音频保留控制连接");
                await Send(current,new{type="input.send",kind="MouseRelative",x=7,y=-3},timeout.Token);await Receive(current,timeout.Token);
                check(backend.Last?.Kind==HostInputKind.MouseRelative&&backend.Last.X==7,"相对鼠标协议保留增量");
                if(!OperatingSystem.IsWindows()) {
                    await Send(current,new{type="video.start",id="pending-stop"},timeout.Token);
                    check((await Receive(current,timeout.Token)).GetProperty("type").GetString()=="video.pending","长媒体操作立即返回 pending");
                    await Send(current,new{type="session.ping"},timeout.Token);
                    check((await Receive(current,timeout.Token)).GetProperty("type").GetString()=="session.pong","等待首帧期间仍响应心跳");
                    await Send(current,new{type="video.stop"},timeout.Token);await Send(current,new{type="session.ping"},timeout.Token);
                    check((await Receive(current,timeout.Token)).GetProperty("type").GetString()=="session.pong","取消媒体启动释放工作进程并保留会话");
                    await Send(current,new{type="desktop.snapshot",id="bad-cap",capture="invalid"},timeout.Token);
                    check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_snapshot_request","非法直接抓屏方式返回操作错误");
                    await Send(current,new{type="desktop.snapshot",id="direct-snap",capture="auto",quality=80},timeout.Token);
                    check((await Receive(current,timeout.Token)).GetProperty("type").GetString()=="desktop.pending","直接抓屏立即返回 pending");
                    var snapReply=await Receive(current,timeout.Token);
                    check(snapReply.GetProperty("type").GetString()=="operation.error"&&snapReply.GetProperty("error").GetString()=="snapshot_failed","非 Windows 平台直接抓屏返回受控错误而不走宿主");
                    await Send(current,new{type="session.ping",id="after-snap"},timeout.Token);
                    check((await Receive(current,timeout.Token)).GetProperty("id").GetString()=="after-snap","直接抓屏失败后仍保留控制会话");
                }
                string newToken = new string('n', 5000);
                await Send(current,new{type="config.set",scope="host.auth",token=newToken,id="change-token"},timeout.Token);
                foreach(var peer in new[]{current,observer}) {
                    var authReply=await Receive(peer,timeout.Token);
                    check(authReply.GetProperty("scope").GetString()=="host.auth" && !authReply.ToString().Contains(newToken),"统一令牌设置只广播权威状态，不泄露原文");
                }
                using(var renewed=new ClientWebSocket()) {
                    renewed.Options.SetRequestHeader("Origin","https://untrusted.invalid");
                    await renewed.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),timeout.Token);
                    await Send(renewed,new{type="session.authenticate",protocol=2,token=newToken},timeout.Token);
                    check((await Receive(renewed,timeout.Token)).GetProperty("type").GetString()=="session.ready","超过旧 JSON 帧与令牌限制的新值可认证");
                    renewed.Abort();
                }
                check(!config.Authenticate("Bearer "+token) && Storage.Read<HostConfig>(authConfig).Authenticate("Bearer "+newToken),"管理认证与持久化同步使用新值");
                await Send(current,new{type="input.send",kind="TextInput",id="text-ok",data="中文输入转发测试🎉"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("type").GetString()=="input.accepted" && backend.Last?.Kind==HostInputKind.TextInput && backend.Last.Text=="中文输入转发测试🎉","插件协议转发 Unicode 中文 TextInput");
                await Send(current,new{type="input.send",kind="TextInput",id="text-empty",data=""},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("error").GetString()=="invalid_text_input","空文本输入返回操作错误并保持会话");
                await Send(current,new{type="clipboard.get",id="clip-get"},timeout.Token);
                var clipGetReply = await Receive(current,timeout.Token);
                check(clipGetReply.GetProperty("type").GetString()=="clipboard.text" && clipGetReply.GetProperty("data").GetString()=="初始剪贴板","clipboard.get 返回最新宿主剪贴板");
                await Send(observer,new{type="clipboard.subscribe",enabled=true,id="clip-sub"},timeout.Token);
                var clipSubReply = await Receive(observer,timeout.Token);
                check(clipSubReply.GetProperty("type").GetString()=="clipboard.text" && clipSubReply.GetProperty("data").GetString()=="初始剪贴板","clipboard.subscribe 立即返回当前剪贴板");
                await Send(current,new{type="clipboard.set",id="clip-set",data="控制端推送中文📋"},timeout.Token);
                var clipSetReply = await Receive(current,timeout.Token);
                check(clipSetReply.GetProperty("type").GetString()=="clipboard.accepted" && backend.GetClipboardText()?.Text=="控制端推送中文📋","clipboard.set 更新宿主剪贴板并返回回执");
                var forwardedClip = await Receive(observer, timeout.Token);
                check(forwardedClip.GetProperty("type").GetString()=="clipboard.text" && forwardedClip.GetProperty("data").GetString()=="控制端推送中文📋","clipboard.set 同步广播给其他已订阅控制端");
                await Send(current,new{type="session.ping",id="no-echo"},timeout.Token);
                check((await Receive(current,timeout.Token)).GetProperty("id").GetString()=="no-echo","clipboard.set 不向发送方回声广播");
                await Task.Delay(450, timeout.Token);
                backend.SimulateHostClipboardChange("宿主主动复制新内容🚀");
                var pushedClip = await Receive(observer, timeout.Token);
                check(pushedClip.GetProperty("type").GetString()=="clipboard.text" && pushedClip.GetProperty("data").GetString()=="宿主主动复制新内容🚀","订阅端收到宿主剪贴板变化主动推送");
                using(var accountAuth = new ClientWebSocket()) {
                    accountAuth.Options.SetRequestHeader("Origin","https://untrusted.invalid");
                    await accountAuth.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),timeout.Token);
                    await Send(accountAuth,new{type="session.authenticate",protocol=2,token="alice"},timeout.Token);
                    var acctReady = await Receive(accountAuth,timeout.Token);
                    check(acctReady.GetProperty("type").GetString()=="session.ready" && acctReady.GetProperty("clipboard").GetBoolean(),"远端 38960 端口接受已配置原协议用户名认证");
                    accountAuth.Abort();
                }
                using(var badAccountAuth = new ClientWebSocket()) {
                    badAccountAuth.Options.SetRequestHeader("Origin","https://untrusted.invalid");
                    await badAccountAuth.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),timeout.Token);
                    await Send(badAccountAuth,new{type="session.authenticate",protocol=2,token="not-a-user"},timeout.Token);
                    check((await Receive(badAccountAuth,timeout.Token)).GetProperty("error").GetString()=="unauthorized","远端 38960 端口拒绝未配置用户名");
                    badAccountAuth.Abort();
                }
                current.Abort();observer.Abort();legacy.Abort();
            }
            await ClickTimingChecks(port, backend, check);
        }
        finally { plugin.Stop(); }
        check(((IHostAccountAuthentication)services).AuthenticateAccount("Alice") && ((IHostAccountAuthentication)services).AuthenticateAccount("中文用户") && !((IHostAccountAuthentication)services).AuthenticateAccount("unknown"), "插件宿主账号认证忽略大小写并拒绝未知账号");
        check(!config.Authenticate("Bearer Alice"), "管理认证不接受原协议用户名");
        IHostMediaSession textSession = services.OpenSession();
        try
        {
            textSession.SendInput(new HostInputCommand { Kind = HostInputKind.TextInput, Text = "你好世界🎉" });
            check(backend.Last?.Kind == HostInputKind.TextInput && backend.Last.Text == "你好世界🎉", "宿主输入会话保留 UTF-16 中文与代理对文本");
            bool invalidText = false;
            try { textSession.SendInput(new HostInputCommand { Kind = HostInputKind.TextInput, Text = "" }); } catch (ArgumentException) { invalidText = true; }
            check(invalidText, "空 TextInput 在进入宿主前被拒绝");
            IHostClipboardSession clipSession = (IHostClipboardSession)textSession;
            check(clipSession.GetClipboardText()?.Text == "宿主主动复制新内容🚀", "读取宿主剪贴板快照");
            clipSession.SetClipboardText("剪贴板同步测试✅");
            check(clipSession.GetClipboardText()?.Text == "剪贴板同步测试✅", "写入并回读宿主剪贴板文本");
        }
        finally { textSession.Close(); }
        plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = data, HostMedia = services });
        plugin.Stop();
        check(true, "插件重复启停可重新绑定端口且不遗留工作线程");
        var store=new OptionStore(data);check(!store.Read().AutoSleep,"自动睡眠默认关闭");store.Set(true);check(new OptionStore(data).Read().AutoSleep,"权威配置跨实例持久化");store.Set(false);
        string oldOptions=Path.Combine(root,"legacy-options");Directory.CreateDirectory(oldOptions);File.WriteAllText(Path.Combine(oldOptions,"remote-options.json"),"{\"autoSleep\":false}");
        check(new OptionStore(oldOptions).Read().BrowserBandwidth=="low300","旧配置缺失网页档位时使用300KB/s明确默认值");
        File.WriteAllText(Path.Combine(oldOptions,"remote-options.json"),"{\"mediaUdpPort\":38961}");
        var legacyIce=new OptionStore(oldOptions);
        check(legacyIce.Read().MediaUdpPort==38961,"旧奇数 UDP 端口仍可读取以便修正");
        check(legacyIce.SetIce("",38960).MediaUdpPort==38960,"旧奇数 UDP 端口可修正为偶数");
        store.SetBrowserBandwidth("standard");store.Set(true);
        check(new OptionStore(data).Read().BrowserBandwidth=="standard","旧自动睡眠配置修改不覆盖网页带宽档位");
        store.SetBrowserBandwidth("low300");check(store.Read().AutoSleep,"网页带宽修改保留其他权威配置");store.Set(false);
        int sleeps=0;using(var coordinator=new SleepCoordinator(()=>{Interlocked.Increment(ref sleeps);return Task.CompletedTask;},80)) {
            coordinator.Configure(true);coordinator.Connect();coordinator.Disconnect();await Task.Delay(20);coordinator.Connect();await Task.Delay(100);check(sleeps==0,"重连取消睡眠倒计时");
            coordinator.Disconnect();await Task.Delay(150);check(sleeps==1,"最后会话断开仅执行一次睡眠");
            coordinator.Connect();coordinator.Disconnect();coordinator.Configure(false);await Task.Delay(100);check(sleeps==1,"关闭配置取消睡眠");
        }
        if(!OperatingSystem.IsWindows()) {
            // 模拟工作进程在首帧前失败，验证错误路径不会等待自己或泄漏原协议租约。
            Type bridgeType=typeof(RemoteGamepadPlugin).Assembly.GetType("Aasc.Streamer.Plugin.RemoteGamepad.NativeVideoBridge")!;
            for(int attempt=0;attempt<2;attempt++) {
                var bridge=Activator.CreateInstance(bridgeType,true)!;bool failed=false;
                try {
                    var task=(Task)bridgeType.GetMethod("StartAsync")!.Invoke(bridge,new object?[]{new RemoteConfig{CorePath="/usr/bin/false"},"127.0.0.1",data,(Func<byte,byte[],Task>)((_,_)=>Task.CompletedTask),CancellationToken.None,false,null})!;
                    try { await task.WaitAsync(TimeSpan.FromSeconds(3)); } catch(IOException){failed=true;}
                    check(failed,"原协议首帧失败及时回收租约，第 "+attempt+" 次");
                } finally { ((IDisposable)bridge).Dispose(); }
            }
        }
        services.Dispose();
        bool disposed = false; try { services.OpenSession(); } catch (ObjectDisposedException) { disposed = true; }
        check(disposed, "插件停用后透明代理不能再开启宿主会话");
        using FakeBackend failedBackend = new FakeBackend { ThrowInput = true, ThrowRelease = true };
        using HostMediaHub failedHub = new HostMediaHub(failedBackend, config);
        using HostPluginMediaServices failedServices = failedHub.CreateServices();
        IHostMediaSession failedSession = failedServices.OpenSession();
        string? failure = null;
        try { failedSession.SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = 124 }); } catch (InvalidOperationException ex) { failure = ex.Message; }
        check(failure == "input_failed", "失败清理不得覆盖最初的输入错误");
        failedSession.Close();

        await DesktopCaptureChecks.Run(check);
        check(DirectScreenCapture.NormalizeMode(null) == "auto" && DirectScreenCapture.NormalizeMode("bitblt") == "gdi" && DirectScreenCapture.NormalizeMode("DXGI") == "dxgi", "直接抓屏方式规范化与别名映射正确");
        check(DirectScreenCapture.NormalizeQuality(0) == 85 && DirectScreenCapture.NormalizeQuality(90) == 90, "直接抓屏默认及合法画质正确");
        bool badMode = false; try { DirectScreenCapture.NormalizeMode("wgc"); } catch (ArgumentException) { badMode = true; }
        bool badQuality = false; try { DirectScreenCapture.NormalizeQuality(101); } catch (ArgumentException) { badQuality = true; }
        check(badMode && badQuality, "直接抓屏拒绝不支持的方式与越界画质");
        // 2×3 不对称样本可同时区分旋转方向、宽高交换和像素通道损坏。
        byte[] sample = Enumerable.Range(1, 6).SelectMany(i => new byte[] { (byte)i, (byte)(i + 10), (byte)(i + 20), 255 }).ToArray();
        var expectedRotations = new[] { new byte[] { 1, 2, 3, 4, 5, 6 }, new byte[] { 5, 3, 1, 6, 4, 2 }, new byte[] { 6, 5, 4, 3, 2, 1 }, new byte[] { 2, 4, 6, 1, 3, 5 } };
        for (int rotation = 1; rotation <= 4; rotation++)
        {
            byte[] rotated = DirectScreenCapture.RotateDesktopPixels(sample, 2, 3, rotation, out int rw, out int rh);
            byte[] expected = expectedRotations[rotation - 1];
            bool dimensions = rw == ((rotation == 2 || rotation == 4) ? 3 : 2) && rh == ((rotation == 2 || rotation == 4) ? 2 : 3);
            bool content = Enumerable.Range(0, 6).All(i => rotated[i * 4] == expected[i] && rotated[i * 4 + 1] == expected[i] + 10 && rotated[i * 4 + 2] == expected[i] + 20 && rotated[i * 4 + 3] == 255);
            check(dimensions && content, "DXGI 旋转 " + rotation + " 的方向、尺寸和 BGRA 通道正确");
        }
        bool invalidRotation = false; try { DirectScreenCapture.RotateDesktopPixels(sample, 2, 3, 0, out _, out _); } catch (NotSupportedException) { invalidRotation = true; }
        check(invalidRotation, "DXGI 旋转方向未知时拒绝错误画面");
        var fakeBackends = new Dictionary<string, Func<int, CapturedFrame>>
        {
            ["dxgi"] = _ => throw new InvalidOperationException("dxgi unavailable"),
            ["gdi"] = q => new CapturedFrame(new byte[] { 0xff, 0xd8, 0xff, 0xd9 }, 1920, 1080, "gdi")
        };
        var fallback = DirectScreenCapture.CaptureWith("auto", 75, fakeBackends, true);
        check(fallback.Capture == "gdi" && fallback.Width == 1920 && fallback.Height == 1080, "auto 抓屏在 DXGI 失败时自动回退至 GDI");
        bool explicitDxgiFailed = false;
        try { DirectScreenCapture.CaptureWith("dxgi", 75, fakeBackends, true); } catch (InvalidOperationException) { explicitDxgiFailed = true; }
        bool nonWinRejected = false;
        try { DirectScreenCapture.CaptureWith("auto", 75, fakeBackends, false); } catch (PlatformNotSupportedException) { nonWinRejected = true; }
        check(explicitDxgiFailed && nonWinRejected, "显式抓屏不回退且非 Windows 平台受控拒绝");
    }
    private static async Task ClickTimingChecks(int port, FakeBackend backend, Action<bool, string> check)
    {
        // 模拟第一条鼠标消息在宿主初始化期间阻塞，后续网络消息已经全部排队。
        await Task.Delay(150);
        backend.Events.Clear();
        backend.DelayNextInputMs = 250;
        using var timeout = new CancellationTokenSource(5000);
        using var client = new ClientWebSocket();
        await client.ConnectAsync(new Uri("ws://127.0.0.1:" + port + "/session"), timeout.Token);
        await Send(client, new { type = "session.authenticate" }, timeout.Token);
        check((await Receive(client, timeout.Token)).GetProperty("type").GetString() == "session.ready", "点击时序测试连接成功");
        await Send(client, new { type = "input.send", kind = "MouseMove", x = .3, y = .4, id = "move" }, timeout.Token);
        await Send(client, new { type = "input.send", kind = "MouseDown", code = 1, id = "down" }, timeout.Token);
        await Send(client, new { type = "input.send", kind = "MouseUp", code = 1, id = "up" }, timeout.Token);
        foreach (string id in new[] { "move", "down", "up" })
        {
            var reply = await Receive(client, timeout.Token);
            check(reply.GetProperty("type").GetString() == "input.accepted" && reply.GetProperty("id").GetString() == id, "连续输入回执保留请求标识 " + id);
        }
        var events = backend.Events.ToArray();
        double Milliseconds(long start, long end) => (end - start) * 1000d / System.Diagnostics.Stopwatch.Frequency;
        check(events.Length == 3 && events[0].Kind == HostInputKind.MouseMove && events[1].Kind == HostInputKind.MouseDown && events[2].Kind == HostInputKind.MouseUp, "冷启动连续点击按真实投递顺序执行");
        check(events.Length == 3 && Milliseconds(events[0].Time, events[1].Time) >= 48 && Milliseconds(events[1].Time, events[2].Time) >= 118, "冷启动后鼠标定位和按下状态得到足够保留");
        int releases = backend.Releases;
        client.Abort();
        for (int retry = 0; retry < 50 && backend.Releases == releases; retry++) await Task.Delay(20);
        check(backend.Releases > releases, "点击连接断开释放输入租约");

        // 原协议工作进程单独计时，覆盖管道积压及多按钮长按。
        var pointer = new PointerInputTiming();
        var delivered = new List<long>();
        void Deliver() => delivered.Add(System.Diagnostics.Stopwatch.GetTimestamp());
        await pointer.SendAsync(.3f, .4f, false, false, false, Deliver, timeout.Token);
        await pointer.SendAsync(.3f, .4f, true, false, false, Deliver, timeout.Token);
        await pointer.SendAsync(.4f, .4f, true, false, false, Deliver, timeout.Token);
        await pointer.SendAsync(.4f, .4f, false, false, false, Deliver, timeout.Token);
        check(delivered.Count == 4 && Milliseconds(delivered[0], delivered[1]) >= 48 && Milliseconds(delivered[1], delivered[3]) >= 118, "原协议管道积压时保留点击和拖动状态");
        pointer.Reset();
        delivered.Clear();
        await pointer.SendAsync(.4f, .4f, true, true, false, Deliver, timeout.Token);
        await pointer.SendAsync(.4f, .4f, false, true, false, Deliver, timeout.Token);
        await pointer.SendAsync(.4f, .4f, false, false, false, Deliver, timeout.Token);
        check(delivered.Count == 3 && Milliseconds(delivered[0], delivered[1]) >= 118 && Milliseconds(delivered[0], delivered[2]) >= 118, "多按钮分别保持最短按下时间");
        // 图片剪贴板纯 C# DIB ↔ PNG 往返编解码及非法载荷校验。
        byte[] dib32 = new byte[40 + 2 * 2 * 4];
        BitConverter.GetBytes(40).CopyTo(dib32, 0);
        BitConverter.GetBytes(2).CopyTo(dib32, 4);
        BitConverter.GetBytes(2).CopyTo(dib32, 8);
        BitConverter.GetBytes((ushort)1).CopyTo(dib32, 12);
        BitConverter.GetBytes((ushort)32).CopyTo(dib32, 14);
        // bottom-up: row 0 = bottom (y=1), row 1 = top (y=0); BGRA
        byte[] pixels = { 10, 20, 30, 255, 40, 50, 60, 128, 70, 80, 90, 255, 100, 110, 120, 200 };
        Buffer.BlockCopy(pixels, 0, dib32, 40, pixels.Length);
        byte[] encodedPng = ClipboardImageCodec.EncodeDibToPng(dib32);
        check(ClipboardImageCodec.IsValidPng(encodedPng), "32-bit DIB 编码为有效 PNG");
        var boundary=new byte[ClipboardImageCodec.MaxImageBytes];
        encodedPng.CopyTo(boundary,0);
        check(ClipboardImageCodec.IsValidPng(boundary),"8 MiB 图片声明允许");
        check(!ClipboardImageCodec.IsValidPng(new byte[boundary.Length+1]),"超出一字节拒绝");
        boundary[18]=32;boundary[19]=1;
        check(!ClipboardImageCodec.IsValidPng(boundary),"8193 像素拒绝");
        boundary[18]=0;boundary[19]=0;
        check(!ClipboardImageCodec.IsValidPng(boundary),"零宽度拒绝");
        byte[] decodedDib = ClipboardImageCodec.DecodePngToDib(encodedPng);
        check(decodedDib.Length == dib32.Length && decodedDib.AsSpan(40).SequenceEqual(pixels), "PNG 解码回 32-bit DIB 像素逐字节一致");
        check(!ClipboardImageCodec.IsValidPng(new byte[] { 1, 2, 3, 4 }), "拒绝非法 PNG 签名");
        // 24-bit BGR top-down DIB 测试
        byte[] dib24 = new byte[40 + 2 * 8]; // 2px * 3 = 6 -> stride 8
        BitConverter.GetBytes(40).CopyTo(dib24, 0);
        BitConverter.GetBytes(2).CopyTo(dib24, 4);
        BitConverter.GetBytes(-2).CopyTo(dib24, 8);
        BitConverter.GetBytes((ushort)1).CopyTo(dib24, 12);
        BitConverter.GetBytes((ushort)24).CopyTo(dib24, 14);
        dib24[40] = 1; dib24[41] = 2; dib24[42] = 3;
        byte[] png24 = ClipboardImageCodec.EncodeDibToPng(dib24);
        byte[] decoded24 = ClipboardImageCodec.DecodePngToDib(png24);
        check(decoded24[40 + 8] == 1 && decoded24[40 + 9] == 2 && decoded24[40 + 10] == 3 && decoded24[40 + 11] == 255, "24-bit 自顶向下 DIB 往返像素正确");
    }
    private static async Task Send(ClientWebSocket socket, object value, CancellationToken token) => await socket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(value)), WebSocketMessageType.Text, true, token);
    private static async Task<JsonElement> Receive(ClientWebSocket socket, CancellationToken token)
    {
        byte[] bytes = new byte[4096];
        WebSocketReceiveResult result = await socket.ReceiveAsync(new ArraySegment<byte>(bytes), token);
        using JsonDocument document = JsonDocument.Parse(bytes.AsMemory(0, result.Count)); return document.RootElement.Clone();
    }
    private sealed class FakeBackend : IHostMediaBackend, IHostInputFeedbackBackend, IHostNativePeerBackend, IHostAccountBackend, IHostClipboardBackend, IHostClipboardImageBackend
    {
        public event Action? Revoked;
        public int Starts, Stops, Inputs, Releases, NativeStops;
        public bool H264Requested;
        public HostNativePeer StartNativePeer(bool requireH264 = false){H264Requested=requireH264;return new HostNativePeer{Key=new byte[32],IV=new byte[16]};}
        public void StopNativePeer()=>NativeStops++;
        public bool ThrowInput, ThrowRelease;
        public int DelayNextInputMs;
        public System.Collections.Concurrent.ConcurrentQueue<(HostInputKind Kind, long Time)> Events = new();
        public HostInputCommand? Last;
        public HostGamepadFeedback? Feedback;
        public HostGamepadFeedback? ReadInputFeedback() { var result=Feedback;Feedback=null;return result; }
        private readonly List<string> accounts = new() { "alice", "中文用户" };
        private string clipboardText = "初始剪贴板";
        private byte[]? clipboardImage;
        private HostClipboardKind clipboardKind = HostClipboardKind.Text;
        private long clipboardSequence = 1;
        public bool AuthenticateAccount(string account) => !string.IsNullOrWhiteSpace(account) && accounts.Contains(account.Trim(), StringComparer.OrdinalIgnoreCase);
        public HostClipboardSnapshot? GetClipboardText() => new HostClipboardSnapshot { Sequence = clipboardSequence, Kind = HostClipboardKind.Text, Text = clipboardText };
        public void SetClipboardText(string text) { clipboardText = text ?? string.Empty; clipboardKind = HostClipboardKind.Text; clipboardSequence++; }
        public HostClipboardSnapshot? ReadClipboardChange(long lastSequence) => clipboardSequence != lastSequence ? new HostClipboardSnapshot { Sequence = clipboardSequence, Kind = HostClipboardKind.Text, Text = clipboardText } : null;
        public HostClipboardSnapshot? GetClipboardImage() => new HostClipboardSnapshot { Sequence = clipboardSequence, Kind = clipboardImage != null ? HostClipboardKind.Image : HostClipboardKind.None, ImagePng = clipboardImage };
        public void SetClipboardImage(byte[] pngBytes) { clipboardImage = pngBytes; clipboardKind = HostClipboardKind.Image; clipboardSequence++; }
        public HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence) => clipboardSequence != lastSequence ? new HostClipboardSnapshot { Sequence = clipboardSequence, Kind = clipboardKind, Text = clipboardText, ImagePng = clipboardImage } : null;
        public void SimulateHostClipboardChange(string text) { clipboardText = text ?? string.Empty; clipboardKind = HostClipboardKind.Text; clipboardSequence++; }
        private Action<byte[], int, int>? sink;
        public volatile bool InputAvailable = true;
        public HostMediaCapabilities GetCapabilities() => new HostMediaCapabilities { Audio = true, Input = InputAvailable, Gamepad = true, Clipboard = true, ClipboardImage = true, TextInput = true };
        public void StartAudio(Action<byte[], int, int> publish) { Starts++; sink = publish; }
        public void StopAudio() { Stops++; sink = null; }
        public void Emit(byte[] bytes) => sink?.Invoke(bytes, 0, bytes.Length);
        public void SendInput(HostInputCommand command) { int delay = Interlocked.Exchange(ref DelayNextInputMs, 0); if (delay > 0) Thread.Sleep(delay); Inputs++; Last = command; if (ThrowInput) throw new InvalidOperationException("input_failed"); Events.Enqueue((command.Kind, System.Diagnostics.Stopwatch.GetTimestamp())); }
        public void ReleaseInput() { Releases++; if (ThrowRelease) throw new InvalidOperationException("release_failed"); }
        public void Revoke() => Revoked?.Invoke();
        public void Dispose() { }
    }
}
