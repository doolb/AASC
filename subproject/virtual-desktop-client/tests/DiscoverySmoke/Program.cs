using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.Loader;
bool local=args.Length==2&&args[1]=="--local";
bool sameHost=args.Length==4 && args[3]=="--same-host";
if(!local&&!sameHost&&args.Length!=3)return 2;
// 真实验收可走标准输入，避免账号出现在命令行和构建日志中。
var account=local?"local":args[2]=="--stdin"?(Console.IsInputRedirected?await Console.In.ReadLineAsync():null):args[2];
if(string.IsNullOrWhiteSpace(account))return 2;
string folder=Path.GetFullPath(args[0]);
AssemblyLoadContext.Default.Resolving+=(context,name)=>{string p=Path.Combine(folder,name.Name+".dll");return File.Exists(p)?context.LoadFromAssemblyPath(p):null;};
var net=AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(folder,"VirtualDesktop.Net.dll"));
var interfaces=AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(folder,"VirtualDesktop.Interfaces.dll"));
var platform=Enum.Parse(interfaces.GetType("VirtualDesktop.Interfaces.Platform")!,"OculusQuest");
var token=Activator.CreateInstance(interfaces.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!,platform,account)!;
if(local){
    await LocalChecks.RunAsync(net,token);
    foreach(bool encrypted in new[]{false,true}){
        var verified=await AudioLoopback.RunAsync(net,encrypted,6);
        Console.WriteLine($"原协议音频回环逐包一致，加密 {encrypted}，PCM {verified.Payload} B，TCP {verified.Transport?.ToString()??"未知"} B，静音首包 {verified.Silence?.ToString()??"未知"} B");
    }
    return 0;
}
// 占用原客户端固定端口，仍能经临时端口获取真实宿主响应，避免同机回归。
// 同机联验时由真正的宿主独占 38850。保留原本异机先占端口再发现的断言。
if(sameHost && !System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces()
    .SelectMany(nic=>nic.GetIPProperties().UnicastAddresses).Any(a=>a.Address.Equals(IPAddress.Parse(args[1]))))
    throw new ArgumentException("--same-host 只能指向本机地址");
using var occupied=sameHost?null:new UdpClient(new IPEndPoint(IPAddress.Any,38850));
var computer=await LocalDiscovery.FindAsync(net,IPAddress.Parse(args[1]),token);
if(computer==null)throw new Exception("原协议临时源端口发现失败");
object Field(string name)=>computer.GetType().GetProperty(name)!.GetValue(computer)!;
if(Field("ConnectionID") is not byte[]{Length:16} || Field("Key") is not byte[]{Length:32} ||
    Field("IV") is not byte[]{Length:16})throw new InvalidDataException("原协议发现的会话字段长度错误");
Console.WriteLine((sameHost?"同机宿主监听":"已占用本地")+" UDP 38850，临时源端口发现、原 RSA/AES 解码及 Computer 反序列化通过");
return 0;
