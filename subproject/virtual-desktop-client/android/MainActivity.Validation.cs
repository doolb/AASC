#if VD_TEST_PROFILE
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Android.Views;
using OutputDevice=Android.Media.AudioDeviceType;

namespace VirtualDesktopClient.Android;

// 单独包的授权联验。只从本应用私有目录消费本轮标记，不通过外部 Intent 接收试验参数或账号。
public sealed partial class MainActivity
{
    private CancellationTokenSource? lanTest;
    private string? lanAccount;
    private bool lanFocused;

    private bool StartLanTest(Func<Task> connect)
    {
        if(tunnelMode||PackageName!="com.aasc.virtualdesktopclient.validation")return false;
        string file=System.IO.Path.Combine(FilesDir!.AbsolutePath,"vd-lan-probe");
        if(!File.Exists(file))return false;
        Window?.AddFlags(WindowManagerFlags.Secure);
        viewOnly=true;
        lanTest=new CancellationTokenSource(100000);
        _=VerifyLanAsync(file,connect,lanTest);
        return true;
    }

    public override void OnUserInteraction()
    {
        base.OnUserInteraction();
        if(lanTest!=null){lanTest.Cancel();StopSession();}
    }

    private async Task VerifyLanAsync(string file,Func<Task> connect,CancellationTokenSource lifetime)
    {
        var cancel=lifetime.Token;
        string step="标记";
        try{
            var args=File.ReadAllText(file).Trim().Split(' ');File.Delete(file);
            if(args.Length!=2||!int.TryParse(args[0],out int port)||port is <1024 or >65535||
                args[1].Length!=32||!args[1].All(char.IsAsciiHexDigitLower))throw new InvalidDataException();
            using var bridge=new TcpClient();
            await bridge.ConnectAsync(IPAddress.Loopback,port,cancel);
            using var stream=bridge.GetStream();
            using var reader=new StreamReader(stream,Encoding.ASCII,false,1024,true);
            async Task Reply(string value)=>await stream.WriteAsync(Encoding.ASCII.GetBytes(value+"\n"),cancel);
            void Check()
            {
                cancel.ThrowIfCancellationRequested();
                if(!allowFeedback||!HasWindowFocus||IsFinishing||IsDestroyed||IsInPictureInPictureMode||
                    bridge.Client.Poll(0,SelectMode.SelectRead)&&bridge.Client.Available==0)throw new IOException();
            }
            step="桌面与焦点";
            while(!allowFeedback||!HasWindowFocus||surface.Holder?.Surface?.IsValid!=true)await Task.Delay(80,cancel);
            lanFocused=true;
            await Reply(args[1]);
            var fields=(await reader.ReadLineAsync(cancel))?.Split(' ');
            if(fields?.Length!=3||fields[0]!="192.168.1.61"||fields[1].Length is <1 or >64||
                !fields[1].All(c=>char.IsAsciiLetterOrDigit(c)||c is '-' or '_' or '.' or '@')||
                fields[2] is not ("watch" or "motion"))throw new InvalidDataException();
            address.Text=fields[0];account.Text="";lanAccount=fields[1];
            // 第一轮可选的输入只有一对相反的相对移动，不按键、不点击。第二轮始终仅观看。
            for(int n=1;n<=2;n++){
                step="建立直连";Check();
                var watch=Stopwatch.StartNew();
                var running=connect();
                var current=session??throw new IOException();
                current.LanRound=n;
                step="视频首帧";
                while(current.Submitted==0){
                    Check();
                    if(session!=current||running.IsCompleted||watch.ElapsedMilliseconds>=35000)throw new IOException();
                    await Task.Delay(75,cancel);
                }
                await Reply($"first {n} {watch.ElapsedMilliseconds}");
                long start=watch.ElapsedMilliseconds;
                while(watch.ElapsedMilliseconds-start<8500){
                    Check();
                    if(session!=current||running.IsCompleted||inputError!=null)throw new IOException();
                    await Task.Delay(100,cancel);
                }
                step="统计与输入";
                await Reply("sample "+n);
                string instruction=await reader.ReadLineAsync(cancel)??"";
                Check();
                if(session!=current||auxPlugin!=null||!current.ViewOnly||inputError!=null)throw new IOException();
                bool motion=n==1&&fields[2]=="motion";
                if(instruction!=(motion?"motion":"watch"))throw new IOException();
                int sent=motion?current.VerifyRelativePair():0;
                if(motion&&sent!=2)throw new IOException();
                await Task.Delay(350,cancel);
                Check();
                if(session!=current||inputError!=null)throw new IOException();
                await Reply($"result {n} {current.LanStats()} {sent}");
                step="退出";
                StopSession();
                await running.WaitAsync(TimeSpan.FromSeconds(6),cancel);
                await current.Released.WaitAsync(TimeSpan.FromSeconds(6),cancel);
                await Reply("closed "+n);
                if(n==1){
                    string? action=await reader.ReadLineAsync(cancel);
                    if(action=="finish"&&fields[2]=="watch"){await Reply("finished");break;}
                    if(action!="reconnect")throw new IOException();
                    await Task.Delay(1500,cancel);
                }
            }
        }catch(Exception error){
            global::Android.Util.Log.Info("VDLanTest",step+" "+error.GetType().Name);
        }finally{
            lanAccount=null;lanFocused=false;
            if(!IsDestroyed){StopSession();FinishAndRemoveTask();}
            lanTest=null;lifetime.Dispose();
        }
    }
}

internal sealed partial class DirectSession
{
    internal string LanPhase {get;set;}="依赖";
    // 白名单阶段、异常类型及标准套接字错误枚举，禁止写入异常原文、端点、身份或媒体。
    internal void TraceLan(string step,Exception failure)
    {
        var error=failure.GetBaseException();
        string detail=error is SocketException socket?" "+socket.SocketErrorCode:"";
        global::Android.Util.Log.Info("VDLanTest",step+" "+error.GetType().Name+detail);
    }
    internal bool LanTest {get;set;}
    private bool pcmNotSilent;
    private object? lanAudioChannel;
    private long pcmReceived,pcmCallbacks,pcmRejected;
    private string lanFormat="unknown 0 0";

    // 仅验收取样点在 gate 内调用。只读本轨当前路由类型，不能根据已连接的外设猜测；
    // 不访问地址、设备名或音量，不改变音频策略，也不阻碍异常会话回收。
    private string PlaybackOutput()
    {
        try{
            if(audio?.PlayState!=global::Android.Media.PlayState.Playing)return "na";
            using var device=audio.RoutedDevice;
            if(device==null||!device.IsSink)return "na";
            return device.Type switch{
                OutputDevice.Unknown=>"na",
                OutputDevice.BuiltinSpeaker=>"speaker",
                var kind when OperatingSystem.IsAndroidVersionAtLeast(30)&&kind==OutputDevice.BuiltinSpeakerSafe=>"speaker",
                OutputDevice.BuiltinEarpiece=>"earpiece",
                OutputDevice.WiredHeadset or OutputDevice.WiredHeadphones or OutputDevice.LineAnalog or OutputDevice.LineDigital=>"wired",
                OutputDevice.BluetoothA2dp or OutputDevice.BluetoothSco=>"bluetooth",
                var kind when OperatingSystem.IsAndroidVersionAtLeast(31)&&kind is OutputDevice.BleHeadset or OutputDevice.BleSpeaker=>"bluetooth",
                var kind when OperatingSystem.IsAndroidVersionAtLeast(33)&&kind==OutputDevice.BleBroadcast=>"bluetooth",
                OutputDevice.Hdmi or OutputDevice.HdmiArc=>"hdmi",
                var kind when OperatingSystem.IsAndroidVersionAtLeast(31)&&kind==OutputDevice.HdmiEarc=>"hdmi",
                OutputDevice.UsbDevice or OutputDevice.UsbHeadset or OutputDevice.UsbAccessory=>"usb",
                _=>"other"
            };
        }catch(Exception){return "na";}
    }

    internal int LanRound {get;set;}
    internal (long Received,long Written,long Count,long Rejected,string Output)? ClosedPcm {get;private set;}
    private bool lanReported;

    // 正常回执要等首帧。若视频提前断开，在持锁释放播放器之前另存一次快照。
    // 已关闭的 TCP 连接可能不再有计数，这时仅报告仍能确定的字段。
    private void CaptureLanStop()
    {
        if(!LanTest||lanReported)return;
        try{
            long rejected=Interlocked.Read(ref pcmRejected),count=Interlocked.Read(ref pcmCallbacks);
            string output=PlaybackOutput();
            ClosedPcm=(pcmReceived,pcmWritten,count,rejected,output);
            if(silentLoopback||LanRound is not (1 or 2))return;
            string tcp=AudioLoopback.ReceivedBytes(lanAudioChannel)?.ToString()??"na";
            string position="na";
            try{position=(audio?.PlaybackHeadPosition??0).ToString();}
            catch(Exception){/* 播放器已失效时不影响其他统计 */ }
            global::Android.Util.Log.Info("VDLanTest",$"stopped {LanRound} {tcp} {count} {rejected} {pcmReceived} {pcmWritten} {position} route {output}");
        }catch(Exception){/* 诊断不能中断原有释放流程 */ }
    }

    internal string LanStats()
    {
        lock(gate)
        lock(audioGate){
            if(disposed||!LanTest||channels.Count!=4||input==null)throw new IOException();
            // 只在会话末端查询当前音频连接，不轮询其他连接。统计不支持时保留未知。
            string tcp=AudioLoopback.ReceivedBytes(lanAudioChannel)?.ToString()??"na";
            var rejected=Interlocked.Read(ref pcmRejected);
            var callbacks=Interlocked.Read(ref pcmCallbacks);
            string report=$"{lanFormat} {Submitted} {pcmReceived} {pcmWritten} {audio?.PlaybackHeadPosition??0} {(pcmNotSilent?1:0)} tcp {tcp} {callbacks} {rejected} route {PlaybackOutput()}";
            lanReported=true;
            return report;
        }
    }
    internal int VerifyRelativePair()
    {
        lock(gate){
            if(!LanTest||!ViewOnly||disposed||input==null||Submitted==0)throw new IOException();
            // 普通控件仍保持禁用。不临时开放用户输入，验证成功序列化且实际调用发送的位移数量。
            long before=input.ProbeMoves;
            try{input.Mouse(1,0,false,false,false);input.Mouse(-1,0,false,false,false);}
            finally{input.ReleaseAll();}
            return (int)(input.ProbeMoves-before);
        }
    }
}
#endif
