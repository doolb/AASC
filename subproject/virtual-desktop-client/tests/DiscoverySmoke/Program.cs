using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.Loader;
if(args.Length!=3)return 2;
string folder=Path.GetFullPath(args[0]);
AssemblyLoadContext.Default.Resolving+=(context,name)=>{string p=Path.Combine(folder,name.Name+".dll");return File.Exists(p)?context.LoadFromAssemblyPath(p):null;};
var net=AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(folder,"VirtualDesktop.Net.dll"));
var interfaces=AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(folder,"VirtualDesktop.Interfaces.dll"));
var platform=Enum.Parse(interfaces.GetType("VirtualDesktop.Interfaces.Platform")!,"OculusQuest");
var token=Activator.CreateInstance(interfaces.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!,platform,args[2])!;
// 占用原客户端固定端口，仍能经临时端口获取真实宿主响应，避免同机回归。
using var occupied=new UdpClient(new IPEndPoint(IPAddress.Any,38850));
var computer=await LocalDiscovery.FindAsync(net,IPAddress.Parse(args[1]),token);
if(computer==null)throw new Exception("原协议临时源端口发现失败");
Console.WriteLine("原 UDP 38850 已占用时，临时源端口发现、原 RSA/AES 解码及 Computer 反序列化通过");
return 0;
