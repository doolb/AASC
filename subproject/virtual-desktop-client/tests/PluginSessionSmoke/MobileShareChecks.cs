using System.Text.Json;
using VirtualDesktopClient.Shared;

/// <summary>使用隔离测试生成的 JPEG 与合成 PCM，不访问桌面与麦克风。</summary>
internal static class MobileShareChecks
{
    public static async Task Run()
    {
        if(MobileShareLink.AllowedHost("203.0.113.2")||MobileShareLink.AllowedHost("example.com")||
            !MobileShareLink.AllowedHost("fd00::5")||!MobileShareLink.AllowedHost("192.168.1.2"))throw new Exception("地址边界错误");
        using var input=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
        var test=input.RootElement;
        await using var client=new MobileShareLink();
        var done=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        client.Waiting=value=>{Console.WriteLine("VD_MOBILE_WAIT "+value);Console.Out.Flush();};
        client.Ended=_=>done.TrySetResult();
        bool refuse=test.GetProperty("refuse").GetBoolean();
        try{
            await client.ConnectAsync("127.0.0.1",test.GetProperty("port").GetInt32(),test.GetProperty("invite").GetString()!);
        }catch(Exception ex)when(refuse&&ex is IOException or System.Net.WebSockets.WebSocketException or InvalidDataException){
            return;
        }
        if(refuse)throw new Exception("拒绝后不应取得共享通道");
        byte[] jpeg=Convert.FromBase64String(test.GetProperty("jpeg").GetString()!);
        byte[] audio=new byte[3200];
        for(int i=0;i<1600;i++)BitConverter.TryWriteBytes(audio.AsSpan(i*2),(short)(100*Math.Sin(2*Math.PI*440*i/16000)));
        for(int i=0;i<24&&client.Active;i++){
            await client.WriteAsync(1,jpeg);await client.WriteAsync(2,audio);
            await Task.Delay(220);
        }
        await done.Task.WaitAsync(TimeSpan.FromSeconds(20));
    }
}
