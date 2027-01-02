using System.Diagnostics;
using System.Security.Cryptography;
using VirtualDesktopClient.Native;

namespace Aasc.Streamer.BrowserMedia;

// 只使用网关构建时捆绑的适配器。没有远程文件名、命令行、字符输入或监听套接字。
internal sealed class DexKeyboard(ScrcpyDevice device,int display):IPhoneKeys
{
    private const string Resource="VD.DexKeyboard.dex";
    private readonly string path="/data/local/tmp/vd-dex-key-"+Guid.NewGuid().ToString("N")+".dex";
    private Process? process;
    private Task? errors;
    private bool pushed;
    public bool Active=>process is {HasExited:false};
    internal static bool Installed=>typeof(DexKeyboard).Assembly.GetManifestResourceInfo(Resource)!=null;

    public async Task Open(CancellationToken token)
    {
        if(Active)return;
        if(display<=0 || !device.Endpoint.DexKeyboard)throw new UnauthorizedAccessException();
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(10000);
        var ct=deadline.Token;
        using var source=typeof(DexKeyboard).Assembly.GetManifestResourceStream(Resource);
        if(source==null || source.Length is <1 or >262144)throw new NativeFailure("unsupported");
        byte[] bytes=new byte[source.Length];
        await source.ReadExactlyAsync(bytes,ct);
        var folder=Directory.CreateTempSubdirectory("vd-kbd-");
        string file=Path.Combine(folder.FullName,"input.dex");
        try
        {
            NativeAdmin.Create(file,bytes);
            pushed=true;
            await device.Run(ct,"push",file,path);
            string digest=Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            process=device.StartDexKeyboard(path,display,digest);
            errors=process.StandardError.BaseStream.CopyToAsync(Stream.Null);
            await Accept(ct);
        }
        catch
        {
            await Close();
            throw;
        }
        finally
        {
            File.Delete(file);
            folder.Delete();
        }
    }
    private async Task Accept(CancellationToken token)
    {
        byte[] answer=new byte[1];
        await process!.StandardOutput.BaseStream.ReadExactlyAsync(answer,token);
        if(answer[0]!=1)throw new NativeFailure("unsupported");
    }
    public async Task Key(int code,bool down,CancellationToken token)
    {
        if(!Active || !ScrcpyWire.ValidKey(code) || code is 3 or 4 or 187)
            throw new UnauthorizedAccessException();
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(3000);
        await process!.StandardInput.BaseStream.WriteAsync(new byte[]{down?(byte)0:(byte)1,(byte)code},deadline.Token);
        await Accept(deadline.Token);
    }
    public async Task Close()
    {
        if(process!=null)
        {
            try
            {
                // 关闭标准输入触发服务端 finally，释放当前按键。异常时只终止本轮的本地 adb 子进程。
                process.StandardInput.Close();
                await Task.WhenAll(process.WaitForExitAsync(),errors??Task.CompletedTask).WaitAsync(TimeSpan.FromSeconds(1));
            }
            catch(Exception)
            {
                try{if(!process.HasExited)process.Kill();}catch(Exception){}
            }
            process.Dispose();process=null;
        }
        if(!pushed)return;
        if(await device.RemoveFile(path))pushed=false;
    }
}
