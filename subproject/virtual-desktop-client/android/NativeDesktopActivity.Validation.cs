#if VD_TEST_PROFILE
using Android.Content;
using Android.Views;
using Android.Widget;
using System.Net;
using System.Net.Sockets;
using System.Text;
using VirtualDesktopClient.Native;
using Path=System.IO.Path;

namespace VirtualDesktopClient.Android;

// 只编入独立验收包。启动凭据为该包私有目录的一次性标记，不接收外部 Intent 参数。
public sealed partial class UnifiedActivity
{
    private bool OpenNativeProbe()
    {
        if(PackageName!="com.aasc.virtualdesktopclient.validation" ||
            !File.Exists(Path.Combine(FilesDir!.AbsolutePath,"vd-native-probe")))return false;
        StartActivity(new Intent(this,typeof(NativeDesktopActivity)));
        return true;
    }
}

public sealed partial class NativeDesktopActivity
{
    private string nativeError="";
    private TaskCompletionSource<string>? validationText;
    private string? fixturePin;
    // 在独立验收包内检查系统密钥库与调试签名。只生成本轮测试数据，不连接设备或发起系统授权。
    private static void CheckLocalSecrets(string dir)
    {
        var profiles=new NativeProfiles(dir);
        foreach(string protocol in new[]{"vnc","rdp"})
        {
            string secret=Guid.NewGuid().ToString("N")+"空格 密码";
            var record=new NativeProfile{Protocol=protocol,Host="127.0.0.1",User="fixture",RememberPassword=true};
            string id=DesktopPasswordStore.Id(record);
            try
            {
                profiles.Save(record);
                if(profiles.Load().Single().RememberPassword)throw new InvalidDataException("收藏不应保存");
                profiles.Save(record,connectedPassword:secret);
                if(profiles.Password(profiles.Load().Single(),"")!=secret)throw new InvalidDataException("凭据回读");
                profiles.Forget(record.Id);
                if(profiles.Vault.Read(id) is {Length:>0})throw new InvalidDataException("凭据未清除");
            }
            finally{profiles.Save(record,true);profiles.Vault.Remove(id);}
        }
        using var identity=new AdbIdentity();
        using var again=new AdbIdentity();
        if(!identity.Public.SequenceEqual(again.Public) || identity.Sign(new byte[20]).Length!=256)
            throw new InvalidDataException("控制端调试身份");
    }
    // 仅在真机独立验收包检查表单，不发起任何真实调试连接或授权。
    private void CheckRouteForm()
    {
        foreach(string protocolName in new[]{"vnc","rdp"})
        {
            Fill(new(){Protocol=protocolName});
            if(route.Text!="TCP 直连" || NativeChoices.Routes(Protocol).Length!=2 || gatewayPanel.Visibility==ViewStates.Visible)
                throw new InvalidDataException("桌面线路");
        }
        Fill(new(){Protocol="scrcpy",Route=NativeRoute.MobileGateway});
        var choices=NativeChoices.Routes(Protocol);
        if(choices.Length!=3 || route.Text!="手机自带网关" || tokenPanel.Visibility!=ViewStates.Visible)
            throw new InvalidDataException("手机网关线路");
        phoneToken.Text="fixture";
        Route=choices[0];Change();
        gateway.Text="192.168.1.8:5555";
        if(route.Text!="TCP 直连" || gatewayPort.Text!="5555" || phoneToken.Text!="" ||
            tokenPanel.Visibility==ViewStates.Visible || ReadProfile(true).Route!=NativeRoute.Adb)
            throw new InvalidDataException("手机 TCP 直连");
        Route=choices[1];Change();
        if(route.Text!="公网反向网关" || gatewayPort.Text!="38443" || hostIdPanel.Visibility!=ViewStates.Visible)
            throw new InvalidDataException("反向网关");
        Fill(new(){Protocol="scrcpy",Route=NativeRoute.Mobile});
        if(Route!=NativeRoute.Mobile || !route.Text!.Contains("旧记录"))throw new InvalidDataException("原收藏");
        Fill(new());
    }
    private async void BeginNativeProbe()
    {
        string path=Path.Combine(FilesDir!.AbsolutePath,"vd-native-probe");
        if(PackageName!="com.aasc.virtualdesktopclient.validation" || !File.Exists(path))return;
        string phase="start";
        try
        {
            string nonce=File.ReadAllText(path).Trim();
            File.Delete(path);
            if(nonce.Length!=32 || !nonce.All(char.IsAsciiHexDigitLower))return;
            using var timeout=CancellationTokenSource.CreateLinkedTokenSource(closed.Token);
            timeout.CancelAfter(300000);
            var token=timeout.Token;
            // 所有连接由测试机主动发起。监听器只有验证包的一次性标记存在时才创建。
            using var control=new TcpListener(IPAddress.Loopback,0);
            control.Start(1);
            File.WriteAllText(path+"-port",((IPEndPoint)control.LocalEndpoint).Port.ToString());
            using var pipe=await AcceptFixture(control,nonce,token);
            var stream=pipe.GetStream();
            async Task Report(string value)=>await stream.WriteAsync(Encoding.ASCII.GetBytes(value+"\n"),token);
            using var reader=new StreamReader(stream,Encoding.ASCII,false,1024,true);
            await Report("ready");
            try
            {
                Window?.AddFlags(WindowManagerFlags.KeepScreenOn);
                while(!resumed || !HasWindowFocus)await Task.Delay(40,token);
                for(int i=0;i<9;i++)
                {
                    var call=(await reader.ReadLineAsync(token))?.Split(' ')??[];
                    if(call.Length==1 && call[0]=="done")break;
                    if(call.Length==1 && call[0]=="gateway" && i==0)
                    {
                        phase="gateway";
                        await TestGateway(Report,reader,token);
                        await Report("gateway ok");continue;
                    }
                    if(call.Length==1 && call[0]=="encoder")
                    {
                        phase="encoder";nativeError="";
                        await TestEncoder(token);
                        await Report("encoder ok");continue;
                    }
                    if(call.Length==2 && call[0]=="shell" && call[1].Length==10 && call[1].All(char.IsAsciiHexDigitLower))
                    {
                        phase="local-shell";nativeError="";
                        await Task.Run(()=>TestLocalShell(call[1],()=>Report("shell ready"),token),token);
                        await Report("shell ok");continue;
                    }
                    if(call.Length==2 && call[0]=="cross" && call[1].Length==32 && call[1].All(char.IsAsciiHexDigitLower))
                    {
                        phase="cross";nativeError="";
                        await Task.Run(()=>TestPhoneToken(Report,call[1],token),token);
                        await Report("cross ok");continue;
                    }
                    if(call.Length==1 && call[0]=="mobile")
                    {
                        phase="mobile";nativeError="";
                        CheckRouteForm();
                        string dir=Path.Combine(CacheDir!.AbsolutePath,"vd-lan-"+Guid.NewGuid().ToString("N"));
                        Directory.CreateDirectory(dir);
                        try
                        {
                            // 只使用独立验收包自己的密钥库，不接触用户安装包或用户令牌。
                            await Task.Run(async ()=>{
                                CheckLocalSecrets(dir);
                                MobileTokenStore.Save(this,"  私有令牌🌏  ");
                                using var first=MobileTokenStore.Load(this)??throw new InvalidOperationException();
                                MobileTokenStore.Save(this,"b");
                                using var second=MobileTokenStore.Load(this)??throw new InvalidOperationException();
                                MobileTokenStore.Save(this,null);
                                if(MobileTokenStore.Load(this)!=null)throw new InvalidOperationException();
                                await MobileChecks.Test(dir,_=>nativeError+=".",token);
                            },token);
                            await Report("mobile tls ok");
                        }
                        catch(Exception error)
                        {
                            nativeError+=error.GetBaseException().GetType().Name;
                            throw;
                        }
                        finally{Directory.Delete(dir,true);}
                        continue;
                    }
                    if(call.Length==3 && call[0]=="video")
                    {
                        phase="decoder";
                        await ProbeVideo(call[1],call[2],token);
                        await Report("video dual ok");continue;
                    }
                    if(call.Length!=3 || call[0] is not ("vnc" or "rdp") ||
                       call[1].Length>128 || (call[0]=="rdp" && call[2].Length!=64))return;
                    using var fixture=await AcceptFixture(control,nonce,token);
                    using var local=new TcpListener(IPAddress.Loopback,0);
                    local.Start(1);
                    int target=((IPEndPoint)local.LocalEndpoint).Port;
                    phase=call[0];nativeError="";
                    bool vnc=call[0]=="vnc";
                    var profile=new NativeProfile{Name="VD 专用测试页",Host="127.0.0.1",Port=target,Protocol=call[0],
                        Security=VncSecurity.Auto,Width=800,Height=600,User="vd-test",ServerPin="",
                        Nla=call[1]=="vd-synthetic-sample"};
                    if(vnc && call[2]!="-")throw new InvalidDataException();
                    validationText=vnc?new(TaskCreationOptions.RunContinuationsAsynchronously):null;
                    fixturePin=vnc?null:call[2];
                    StartViewer(profile,call[1],null);
                    using var sessionSocket=await local.AcceptTcpClientAsync(token);
                    local.Stop();
                    using var io=CancellationTokenSource.CreateLinkedTokenSource(token);
                    var output=fixture.GetStream();
                    var input=sessionSocket.GetStream();
                    var transfer=new[]{input.CopyToAsync(output,io.Token),output.CopyToAsync(input,io.Token)};
                    var item=session??throw new IOException();
                    // 连接、首帧、窗口可见和焦点经不同的主线程回调到达。全部满足才继续，不降低验收条件。
                    long renderUntil=Environment.TickCount64+40000;
                    string Stage()=>item!=session?"closed":!item.Connected?"connect":draws==0?"draw":
                        desktopImage?.IsShown!=true || bitmap==null?"surface":!HasWindowFocus || !item.Active?"focus":
                        remoteWidth!=(vnc?640:800) || remoteHeight!=(vnc?480:600)?"size":"ready";
                    while(item==session && Stage()!="ready" && Environment.TickCount64<renderUntil)
                        await Task.Delay(70,token);
                    if(Stage()!="ready")
                    {
                        nativeError+=" "+Stage()+" "+remoteWidth+"x"+remoteHeight;
                        throw new InvalidOperationException();
                    }
                    if(vnc && (item.Clipboard?.Unicode!=true || (bitmap!.GetPixel(10,10)&0xffffff)!=0x355a86))
                        throw new InvalidDataException();
                    // 只在回环连接的合成测试服务收到已知画面后，使用 VD 会话的输入 API，绝不向 Android 系统注入。
                    item.Pointer(45,55,1);item.Pointer(45,55,0);item.Chord(65);
                    if(vnc)
                    {
                        const string localText="中文🌏𠮷\n发往电脑\t  ",remoteText="繁體🌏𠮷\n发往手机\t  ";
                        // 普通验收包只读写本进程的两个合成字符串，绝不访问真机系统剪贴板。
                        // 走输入法的组合和提交路径，让远端测试页检查拼音没有重复上屏。
                        using var info=new global::Android.Views.InputMethods.EditorInfo();
                        using var connection=ime!.OnCreateInputConnection(info)??throw new IOException();
                        using var draft=new Java.Lang.String("zhongwen");
                        using var committed=new Java.Lang.String("中文𠮷");
                        if(!connection.SetComposingText(draft,1) || !connection.CommitText(committed,1))
                            throw new InvalidOperationException();
                        item.Clipboard!.Offer(localText,false);
                        await Report("vnc clipboard");
                        if(await reader.ReadLineAsync(token)!="vnc updated")throw new InvalidDataException();
                        if(await validationText!.Task.WaitAsync(TimeSpan.FromSeconds(12),token)!=remoteText)
                            throw new InvalidDataException();
                    }
                    if(!vnc && !string.Equals(item.Profile.ServerPin,fixturePin,StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("记住测试页指纹失败");
                    fixturePin=null;
                    await Task.Delay(1000,token);
                    await Report(phase+" "+remoteWidth+"x"+remoteHeight+" ok");
                    StopViewer();
                    while(session!=null)await Task.Delay(80,token);
                    io.Cancel();
                    try{await Task.WhenAll(transfer);}catch(Exception)when(io.IsCancellationRequested){}
                }
                await Report("done");
            }
            catch(Exception e){await Report("failed "+phase+" "+e.GetType().Name+" "+nativeError);}
        }
        catch(Exception){}
        finally{validationText=null;StopViewer();Window?.ClearFlags(WindowManagerFlags.KeepScreenOn);}
    }
    private static async Task<TcpClient> AcceptFixture(TcpListener listener,string nonce,CancellationToken token)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(60000);
        var peer=await listener.AcceptTcpClientAsync(timeout.Token);
        try
        {
            var bytes=new byte[32];peer.NoDelay=true;
            await peer.GetStream().ReadExactlyAsync(bytes,timeout.Token);
            if(Encoding.ASCII.GetString(bytes)!=nonce)throw new InvalidDataException();
            return peer;
        }
        catch{peer.Dispose();throw;}
    }
    private async Task ProbeVideo(string a,string b,CancellationToken token,int widthB=444,int heightB=216)
    {
        if(a.Length>150000 || b.Length>150000)throw new InvalidDataException();
        var all=ui.Column();
        var first=new FrameLayout(this);var second=new FrameLayout(this);
        all.AddView(first,new LinearLayout.LayoutParams(-1,0,1));
        all.AddView(second,new LinearLayout.LayoutParams(-1,0,1));
        var shown1=new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        var shown2=new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var main=new NativeVideoPane(first,n=>shown1.TrySetResult(n),e=>shown1.TrySetException(e),_=>{});
        using var preview=new NativeVideoPane(second,n=>shown2.TrySetResult(n),e=>shown2.TrySetException(e),_=>{});
        SetContentView(all);
        try
        {
            await Task.WhenAll(main.Ready,preview.Ready).WaitAsync(TimeSpan.FromSeconds(6),token);
            main.Format(1,384,216);preview.Format(1,widthB,heightB);
            var avc1=Convert.FromBase64String(a);var avc2=Convert.FromBase64String(b);
            for(int i=0;i<12;i++)
            {
                main.Feed(new(avc1,i*50000,true,384,216,1,false));
                preview.Feed(new(avc2,i*50000,true,widthB,heightB,1,true));
                await Task.Delay(60,token);
            }
            int[] generations=await Task.WhenAll(shown1.Task,shown2.Task).WaitAsync(TimeSpan.FromSeconds(8),token);
            if(generations.Any(g=>g!=1) || main.Displayed==0 || preview.Displayed==0)throw new InvalidDataException();
        }
        finally{await main.StopAsync();await preview.StopAsync();SetContentView(form);}
    }
}
#endif
