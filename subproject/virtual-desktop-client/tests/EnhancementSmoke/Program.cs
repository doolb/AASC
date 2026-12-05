using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;
using VirtualDesktopClient.Enhancement;

static void Check(bool value,string message){if(!value)throw new Exception(message);}
static void Reject(EnhancementOptions options){try{options.Validate();throw new Exception("应拒绝无效选项");}catch(ArgumentException){}catch(FileNotFoundException){}catch(InvalidDataException){}}
var defaults=new EnhancementOptions();Check(!defaults.FrameGeneration&&defaults.Upscale=="off","默认增强必须关闭");Reject(defaults);
Reject(defaults with{Upscale="unknown"});Reject(defaults with{FrameGeneration=true,Capture="gdi"});Reject(defaults with{FrameGeneration=true,Left=-1});
string fake=Path.GetTempFileName();
try{File.WriteAllText(fake,"unsupported DLL");Reject(defaults with{FrameGeneration=true,DllPath=fake});}finally{File.Delete(fake);}
var native=typeof(BridgeHost).Assembly.GetType("VirtualDesktopClient.Enhancement.LosslessNative")!;
var settings=native.GetNestedType("SettingsFunction",BindingFlags.NonPublic)!;
var callback=native.GetNestedType("StatusCallback",BindingFlags.NonPublic)!;
Check(settings.GetMethod("Invoke")!.GetParameters().Length==33,"ApplySettings ABI 必须是33参数");
foreach(var type in new[]{settings,callback}){
    Check(type.GetCustomAttribute<UnmanagedFunctionPointerAttribute>()?.CallingConvention==CallingConvention.Cdecl,"ABI 必须使用Cdecl");
    foreach(var parameter in type.GetMethod("Invoke")!.GetParameters().Where(p=>p.ParameterType==typeof(bool)))Check(parameter.GetCustomAttribute<MarshalAsAttribute>()?.Value==UnmanagedType.I1,"原生bool必须为1字节");
}
var state=new BridgeEvent("state",7,"active",InputWidth:640,InputHeight:400,OutputWidth:1280,OutputHeight:800);
Check(JsonSerializer.Deserialize<BridgeEvent>(JsonSerializer.Serialize(state))==state,"回调消息需完整保留代次和尺寸");
if(args.Length==1)new EnhancementOptions{DllPath=Path.GetFullPath(args[0]),FrameGeneration=true}.Validate();
Console.WriteLine("PASS: 默认关闭、无效选项/DLL拒绝、33参数Cdecl/bool ABI、回调代次与尺寸");
