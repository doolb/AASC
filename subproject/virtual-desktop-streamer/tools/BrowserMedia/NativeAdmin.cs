using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Aasc.Streamer.BrowserMedia;

// 仅提供给机主的本地命令。远端协议没有这些消息，也不能写策略。
internal static class NativeAdmin
{
    private const UnixFileMode Private=UnixFileMode.UserRead|UnixFileMode.UserWrite;
    private static readonly JsonSerializerOptions Json=new(JsonSerializerDefaults.Web){
        WriteIndented=true,DefaultIgnoreCondition=JsonIgnoreCondition.WhenWritingDefault};
    internal static void PrivateFolder(string folder)
    {
        if(OperatingSystem.IsWindows())Directory.CreateDirectory(folder);
        else Directory.CreateDirectory(folder,Private|UnixFileMode.UserExecute);
        if(new DirectoryInfo(folder).LinkTarget!=null ||
           (!OperatingSystem.IsWindows() && (File.GetUnixFileMode(folder)&(UnixFileMode.GroupWrite|UnixFileMode.OtherWrite))!=0))
            throw new UnauthorizedAccessException();
    }
    internal static void Create(string path,ReadOnlySpan<byte> bytes)
    {
        var options=new FileStreamOptions{Mode=FileMode.CreateNew,Access=FileAccess.Write,Share=FileShare.None};
        if(!OperatingSystem.IsWindows())options.UnixCreateMode=Private;
        using var stream=new FileStream(path,options);
        stream.Write(bytes);stream.Flush(true);
    }
    private static void Init(string folder)
    {
        if(Directory.Exists(folder) || File.Exists(folder))throw new ArgumentException("请选择尚不存在的私有目录");
        PrivateFolder(folder);
        using var key=RSA.Create(3072);
        var request=new CertificateRequest("CN=Virtual Desktop Gateway",key,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false,false,0,true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection{new("1.3.6.1.5.5.7.3.1")},false));
        using var cert=request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1),DateTimeOffset.UtcNow.AddYears(2));
        string password=Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        Create(Path.Combine(folder,"host.pass"),Encoding.UTF8.GetBytes(password));
        Create(Path.Combine(folder,"host.pfx"),cert.Export(X509ContentType.Pkcs12,password));
        Create(Path.Combine(folder,"targets.json"),JsonSerializer.SerializeToUtf8Bytes(new NativeConfig([]),Json));
        Console.WriteLine("网关证书 SHA-256  "+cert.GetCertHashString(HashAlgorithmName.SHA256));
        Console.WriteLine("已初始化。未登记设备或授予访问权。");
    }
    private static void Save(NativeConfig config)
    {
        // 同一目录原子改名，替换前验证完整新策略并检查加载后是否有人改过文件。
        string file=config.Source;
        if(new FileInfo(file).LinkTarget!=null)throw new UnauthorizedAccessException();
        string temp=file+"."+Guid.NewGuid().ToString("N")+".new";
        try
        {
            Create(temp,JsonSerializer.SerializeToUtf8Bytes(config,Json));
            NativeConfig.Load(temp);
            config.Check();
            File.Move(temp,file,true);
        }
        finally{File.Delete(temp);}
        Console.WriteLine("策略已更新。旧授权会话将断开。新增控制端后请核对网关启动时的证书名单。");
    }
    private static async Task<NativeConfig> AddDevice(NativeConfig config,string[] args)
    {
        if(args.Length==8 && args[5] is "vnc" or "rdp" && int.TryParse(args[7],out int port))
        {
            var endpoint=new NativeEndpoint(args[3],args[4],args[5],[],args[6],port);
            return config with{Targets=[..config.Targets,endpoint]};
        }
        if(args.Length is not (10 or 11) || args[5]!="scrcpy")throw new ArgumentException("请核对 add 命令参数");
        string serial=args[6],adb=Path.GetFullPath(args[7]),server=Path.GetFullPath(args[8]);
        string[] screens=args[9].Split(',');
        var flags=args.Length>10?args[10].Split(','):[];
        if(flags.Any(f=>f is not ("sdk" or "keyboard" or "mouse" or "uhidKeyboard" or "dexMouse" or "dexKeyboard" or "preview" or "audio")))
            throw new ArgumentException("手机权限名称无效");
        var phone=new NativeEndpoint(args[3],args[4],"scrcpy",[],Serial:serial,
            DeviceSha256:new string('0',64),Screens:screens,Sdk:flags.Contains("sdk"),
            Mouse:flags.Contains("mouse"),UhidKeyboard:flags.Contains("uhidKeyboard"),DexMouse:flags.Contains("dexMouse"),Keyboard:flags.Contains("keyboard"),
            DexKeyboard:flags.Contains("dexKeyboard"),Preview:flags.Contains("preview"),Audio:flags.Contains("audio"));
        phone.Validate();
        if(phone.DexKeyboard && !DexKeyboard.Installed)throw new ArgumentException("此网关未捆绑三星键盘组件");
        if(!File.Exists(adb) || new FileInfo(server) is not {Exists:true,Length:>0 and <=16777216})
            throw new ArgumentException("请提供本机 adb 与 scrcpy-server 4.1 文件");
        using var upstream=File.OpenRead(server);
        string digest=Convert.ToHexString(await SHA256.HashDataAsync(upstream));
        if(config.Targets.Any(t=>t.Protocol=="scrcpy") && (config.Adb!=adb || config.Server!=server ||
            !digest.Equals(config.ServerSha256,StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException("现有手机使用其他 adb、server 或版本，请先在本机复核策略");
        var next=config with{Adb=adb,Server=server,ServerSha256=digest};
        string identity=await new ScrcpyDevice(next,phone).Run(CancellationToken.None,"shell","getprop","ro.serialno");
        if(identity.Length is <1 or >256 || identity=="unknown" || identity.Any(char.IsControl))
            throw new ArgumentException("无法核对设备身份，请确认已配对");
        var bound=phone with{DeviceSha256=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(identity)))};
        Console.WriteLine("上游文件 SHA-256  "+digest);
        return next with{Targets=[..next.Targets,bound]};
    }
    private static void Pin(string folder)
    {
        string password=File.ReadAllText(Path.Combine(folder,"host.pass")).TrimEnd('\r','\n');
        using var cert=X509CertificateLoader.LoadPkcs12FromFile(Path.Combine(folder,"host.pfx"),
            password,X509KeyStorageFlags.EphemeralKeySet);
        Console.WriteLine("网关证书 SHA-256  "+cert.GetCertHashString(HashAlgorithmName.SHA256));
        Console.WriteLine($"有效期至 {cert.NotAfter:yyyy-MM-dd HH:mm:ss zzz}");
    }
    private static async Task Inspect(NativeConfig config,string id)
    {
        var phone=config.Targets.SingleOrDefault(t=>t.Id==id && t.Protocol=="scrcpy")
            ??throw new ArgumentException("未登记此手机");
        // 只调用显示元数据探测，不推送服务文件，不连接媒体或控制通道。
        var screens=await new ScrcpyDevice(config,phone).Stable(CancellationToken.None);
        foreach(var item in screens.Displays)
        {
            var s=item.Screen;
            string modes=s.Available?string.Join(',',s.Modes):"不可用";
            Console.WriteLine($"{s.Role}  {s.Name}  {s.Width}×{s.Height}  {modes}  {s.Detail}");
        }
    }
    private static void Remove(NativeConfig config,string id)
    {
        var next=config with{Targets=config.Targets.Where(t=>t.Id!=id).ToArray()};
        if(next.Targets.Length==config.Targets.Length)throw new ArgumentException("目标不存在");
        if(!next.HasPhones)next=next with{Adb=null,Server=null,ServerSha256=null};
        Save(next);
    }
    internal static async Task<int> Run(string[] args)
    {
        if(args.Length<3)
        {
            Console.WriteLine("""
                --native init 新目录
                --native add 目录 目标ID 别名 vnc|rdp 固定私网IP 端口
                --native add 目录 目标ID 别名 scrcpy 已配对序列号 adb路径 server路径 phone,dex [sdk,keyboard,mouse,uhidKeyboard,dexMouse,dexKeyboard,preview,audio]
                --native allow|revoke 目录 目标ID 控制端证书SHA256
                --native list 目录
                --native pin 目录
                --native inspect 目录 手机ID
                --native remove 目录 目标ID
                --native stop 目录 会话ID
                --native run 目录 本机IP 端口
                """);
            return args.Length==2 && args[1]=="--help"?0:2;
        }
        try
        {
            string folder=Path.GetFullPath(args[2]);
            string file=Path.Combine(folder,"targets.json");
            if(args[1]=="init" && args.Length==3){Init(folder);return 0;}
            if(args[1]=="stop" && args.Length==4)
            {
                NativeShare.End(file,args[3]);
                Console.WriteLine("已请求停止本轮共享。授权仍有效。");return 0;
            }
            var config=NativeConfig.Load(file);
            switch(args[1])
            {
                case "list" when args.Length==3:
                    foreach(var t in config.Targets)
                        Console.WriteLine($"目标 {t.Id}  {t.Protocol}  {t.Name}  已授权 {t.Controllers.Length}");
                    NativeShare.List(file);
                    break;
                case "pin" when args.Length==3:Pin(folder);break;
                case "inspect" when args.Length==4:await Inspect(config,args[3]);break;
                case "remove" when args.Length==4:Remove(config,args[3]);break;
                case "add":
                    Save(await AddDevice(config,args));break;
                case "allow" or "revoke" when args.Length==5:
                    int index=Array.FindIndex(config.Targets,t=>t.Id==args[3]);
                    string pin=args[4].Replace(":","").Replace(" ","").ToLowerInvariant();
                    if(index<0 || !NativeConfig.Hash(pin))throw new ArgumentException("目标或控制端 SHA-256 指纹无效");
                    var target=config.Targets[index];
                    bool grant=args[1]=="allow";
                    if(grant==target.Allowed(pin)){Console.WriteLine("授权未变更");return 0;}
                    string[] controllers=grant?[..target.Controllers,pin]:
                        target.Controllers.Where(c=>!c.Equals(pin,StringComparison.OrdinalIgnoreCase)).ToArray();
                    config.Targets[index]=target with{Controllers=controllers};
                    Save(config);break;
                case "run" when args.Length==5:
                    var pins=config.Targets.SelectMany(t=>t.Controllers).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                    if(pins.Length is <1 or >64)throw new ArgumentException("请先授权 1 至 64 个控制端");
                    return await OriginalTlsGateway.Run(["--native-gateway",args[3],args[4],
                        Path.Combine(folder,"host.pfx"),Path.Combine(folder,"host.pass"),string.Join(',',pins),file]);
                default:throw new ArgumentException("请运行 --native --help 核对参数");
            }
            return 0;
        }
        catch(ArgumentException e){Console.Error.WriteLine(e.Message);return 2;}
        catch(Exception e){Console.Error.WriteLine("管理命令失败，请检查配置、权限和设备状态。"+e.GetType().Name);return 1;}
    }
}
