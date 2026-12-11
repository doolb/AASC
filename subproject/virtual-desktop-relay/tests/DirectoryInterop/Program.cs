using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Shared;

if(args.Length!=3)return 2;
using var cert=X509CertificateLoader.LoadPkcs12FromFile(args[2],"relay-test-only",X509KeyStorageFlags.EphemeralKeySet);
var devices=await RelayDirectoryClient.ListAsync(new Uri(args[0]),args[1],cert,CancellationToken.None);
if(devices.Length!=2 || !devices.Any(d=>d.Role=="host"&&d.Online&&d.Endpoint?.Port==38960))throw new Exception("WPF 目录未返回授权宿主");
try {
    await RelayDirectoryClient.ListAsync(new Uri(args[0]),new string('0',64),cert,CancellationToken.None);
    throw new Exception("错误服务端指纹未被拒绝");
} catch(System.Net.WebSockets.WebSocketException) { }
Console.WriteLine("WPF 设备证书认证、目录授权及服务端指纹校验通过");
return 0;
