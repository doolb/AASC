using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Shared;

if(args.Length!=3)return 2;
using var cert=X509CertificateLoader.LoadPkcs12FromFile(args[2],"relay-test-only",X509KeyStorageFlags.EphemeralKeySet);
var devices=await RelayDirectoryClient.ListAsync(new Uri(args[0]),args[1],cert,CancellationToken.None);
if(new Uri(args[0]).HostNameType==UriHostNameType.IPv6&&!devices.Any(d=>d.Display.Contains("[fd42:0:254::1]:38960")))
    throw new Exception("IPv6 端口显示格式不正确");
if(devices.Length!=2 || !devices.Any(d=>d.Role=="host"&&d.Online&&d.Endpoint?.Port==38960&&d.Access=="original.control"&&d.Display.Contains("原协议控制")))throw new Exception("WPF 目录未返回授权宿主");
var entry=devices.Single(d=>d.Role=="host");
if(entry.ExpiresAt is not long limit || !entry.Display.Contains("有效至") || !entry.Current(limit-1) || entry.Current(limit)
   || (entry with {ExpiresAt=long.MaxValue}).Current(limit) || !(entry with {ExpiresAt=null}).Current(limit))throw new Exception("目录有效期或旧版兼容性错误");
Console.WriteLine("限时配对、原生截止显示及旧目录兼容通过");
try {
    await RelayDirectoryClient.ListAsync(new Uri(args[0]),new string('0',64),cert,CancellationToken.None);
    throw new Exception("错误服务端指纹未被拒绝");
} catch(System.Net.WebSockets.WebSocketException) { }
Console.WriteLine("WPF 设备证书认证、目录授权及服务端指纹校验通过");
// 只使用进程自己的回环端口。TCP 已经可达，但故意不提供 TLS 响应，分别检查外部取消和内部预算。
using var stalled=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);
stalled.Start(2);
var address=new Uri($"wss://127.0.0.1:{((System.Net.IPEndPoint)stalled.LocalEndpoint).Port}/devices");
using(var stop=new CancellationTokenSource()){
    var canceled=RelayDirectoryClient.ListAsync(address,args[1],cert,stop.Token);
    using var connection=await stalled.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(3));
    stop.Cancel();
    try{await canceled;throw new Exception("目录取消仍返回成功");}
    catch(OperationCanceledException)when(stop.IsCancellationRequested){}
}
var timer=System.Diagnostics.Stopwatch.StartNew();
var waiting=RelayDirectoryClient.ListAsync(address,args[1],cert,CancellationToken.None);
using(var connection=await stalled.AcceptTcpClientAsync().WaitAsync(TimeSpan.FromSeconds(3))){
    try{await waiting.WaitAsync(TimeSpan.FromSeconds(18));throw new Exception("目录未响应仍返回成功");}
    catch(TimeoutException error)when(error.Message=="设备目录建立连接超时"&&timer.ElapsedMilliseconds>=9500){}
}
Console.WriteLine($"主动取消与无响应时目录握手阶段超时区分通过，{timer.ElapsedMilliseconds} ms");
return 0;
