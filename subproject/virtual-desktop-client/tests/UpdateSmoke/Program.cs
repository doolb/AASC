using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using VirtualDesktopClient;
using VirtualDesktopClient.Shared;

static void Check(bool ok) { if(!ok) throw new Exception("更新断言失败"); }
static string Hash(byte[] bytes)=>Convert.ToHexStringLower(SHA256.HashData(bytes));
static UpdateFile Entry(string name,byte[] data)=>new(name,data.Length,Hash(data));
string work=Directory.CreateTempSubdirectory("vd-test-").FullName;
try
{
    string root=Directory.CreateDirectory(Path.Combine(work,"client")).FullName;
    string cache=Directory.CreateDirectory(Path.Combine(work,"cache")).FullName;
    Progress<string> progress=new(Console.WriteLine);
    if (args.Length==2)
    {
        // 真实备份只读，更新过程在临时副本完成。
        foreach (string path in Directory.GetFiles(args[0],"*",SearchOption.AllDirectories))
        {
            string target=Path.Combine(root,Path.GetRelativePath(args[0],path));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(path,target);
        }
        SignedUpdates actual=new(cache,progress);
        UpdatePlan plan=await actual.Check("windows",args[1],NativeIndex.Read(root).Serial,default)??throw new Exception();
        string prepared=await WindowsPackage.Prepare(actual,plan,root,cache,progress,default);
        NativeIndex.Apply(prepared,root,()=>true);
        WindowsPackage.Verify(plan.Release,root,default);
        Check(await actual.Check("windows",args[1],plan.Release.Serial,default)==null);
        Console.WriteLine($"升级通过 {plan.Release.Version} · 下载 {Directory.GetFiles(cache).Sum(p=>new FileInfo(p).Length)} 字节");
        return;
    }
    if (args.Length==1)
    {
        SignedUpdates actual=new(cache,progress);
        UpdatePlan apk=await actual.Check("android",args[0],4,default)??throw new Exception();
        await actual.Fetch(apk,".apk",apk.Release.Bytes,apk.Release.Sha256,default);
        Console.WriteLine("Android 下载校验通过 "+apk.Release.Serial);
        return;
    }
    byte[] changed="change"u8.ToArray(), same="same"u8.ToArray();
    File.WriteAllBytes(Path.Combine(root,"Client.Wpf.exe"),same);
    File.WriteAllBytes(Path.Combine(root,"obsolete"),same);
    File.WriteAllBytes(Path.Combine(root,"edited"),changed);
    File.WriteAllBytes(Path.Combine(root,"user"),same);
    File.WriteAllText(Path.Combine(root,NativeIndex.Name),JsonSerializer.Serialize(new {
        version="old",serial=1,files=new[]{Entry("obsolete",same),Entry("edited",same)}}));
    using MemoryStream bytes=new();
    using (ZipArchive zip=new(bytes,ZipArchiveMode.Create,true))
    using (Stream stream=zip.CreateEntry("VDUpdater.exe").Open()) stream.Write(changed);
    byte[] archive=bytes.ToArray();
    ReleaseInfo info=new("windows",2,"new",archive.Length,Hash(archive),
        [Entry("Client.Wpf.exe",same),Entry("VDUpdater.exe",changed)]);
    using RSA key=RSA.Create(2048);
    string pub=Convert.ToBase64String(key.ExportSubjectPublicKeyInfo());
    byte[] Envelope(ReleaseInfo value)
    {
        byte[] payload=JsonSerializer.SerializeToUtf8Bytes(value);
        return JsonSerializer.SerializeToUtf8Bytes(new {payload,signature=key.SignData(payload,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1)});
    }
    Check(SignedUpdates.Verify(Envelope(info),"windows",pub).Serial==2);
    foreach(Action bad in new Action[]{
        ()=>SignedUpdates.Verify(Envelope(info),"windows"),
        ()=>SignedUpdates.Verify(Envelope(info),"android",pub),
        ()=>SignedUpdates.Verify(Envelope(info with {Files=[..info.Files,Entry("../bad",same)]}),"windows",pub),
        ()=>SignedUpdates.Verify(Envelope(info with {Files=[..info.Files,Entry("VDUpdater.EXE",same)]}),"windows",pub)})
    {
        try { bad(); throw new Exception("未拒绝错误清单"); } catch(InvalidDataException) { }
    }
    int requests=0;
    using HttpClient client=new(new Handler(request=>{
        requests++;
        if(request.RequestUri!.AbsolutePath.EndsWith(".zip")) return new(HttpStatusCode.OK){Content=new ByteArrayContent(archive)};
        Check(request.RequestUri.AbsolutePath.EndsWith(Hash(changed)));
        if(request.RequestUri.Host=="lan" || requests>2) return new(HttpStatusCode.NotFound);
        Check(request.Headers.Range!.Ranges.Single().From==2);
        ByteArrayContent content=new(changed[2..]);
        content.Headers.ContentRange=new(2,5,6);
        return new(HttpStatusCode.PartialContent){Content=content};
    }));
    UpdatePlan test=new(info,[new("http://lan"),new("http://wan")]);
    SignedUpdates updates=new(cache,progress,client);
    File.WriteAllBytes(Path.Combine(cache,Hash(changed)+".part"),changed[..2]);
    string stage=await WindowsPackage.Prepare(updates,test,root,cache,progress,default);
    Check(requests==2);
    try { NativeIndex.Apply(stage,root,()=>false); throw new Exception(); } catch(IOException) {}
    Check(NativeIndex.Read(root).Serial==1 && File.Exists(Path.Combine(root,"obsolete")) && !File.Exists(Path.Combine(root,"VDUpdater.exe")));
    File.Delete(Path.Combine(cache,Hash(changed)));
    stage=await WindowsPackage.Prepare(updates,test,root,cache,progress,default);
    Check(requests==5);
    NativeIndex.Apply(stage,root,()=>true);
    Check(NativeIndex.Read(root).Serial==2 && !File.Exists(Path.Combine(root,"obsolete")) &&
        File.Exists(Path.Combine(root,"edited")) && File.Exists(Path.Combine(root,"user")));
    using CancellationTokenSource cancelled=new();
    cancelled.Cancel();
    try { await WindowsPackage.Prepare(updates,test,root,cache,progress,cancelled.Token); throw new Exception(); }
    catch(OperationCanceledException) { }
    using HttpClient corrupt=new(new Handler(_=>new(HttpStatusCode.OK){Content=new ByteArrayContent("broken"u8.ToArray())}));
    try
    {
        await new SignedUpdates(cache,progress,corrupt).Fetch(test,".apk",changed.Length,Hash(changed),default);
        throw new Exception("未拒绝损坏文件");
    }
    catch(IOException) { }
    Check(!File.Exists(Path.Combine(cache,Hash(changed)+".apk")));
    Console.WriteLine("取消、损坏文件、验签、路径、增量复用、跨源续传、ZIP 兜底、回滚和文件保留通过");
}
finally { Directory.Delete(work,true); }

sealed class Handler(Func<HttpRequestMessage,HttpResponseMessage> send):HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token)=>Task.FromResult(send(request));
}
