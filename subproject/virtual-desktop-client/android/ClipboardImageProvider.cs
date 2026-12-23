using Android.Content;
using Android.Database;
using Android.OS;
using Android.Graphics;
using Path=System.IO.Path;
using System.Security.Cryptography;
using VirtualDesktopClient.Shared;
using DocumentUri=Android.Net.Uri;

namespace VirtualDesktopClient.Android;

/// <summary>只读的本地剪贴板图片。每次发布使用新地址，上一张图片的授权不能用来读取下一张。</summary>
[ContentProvider(new[] { Authority }, Exported = false, GrantUriPermissions = true)]
public sealed class ClipboardImageProvider : ContentProvider
{
#if VD_TEST_PROFILE
    public const string Authority = "com.aasc.virtualdesktopclient.validation.clipboard";
#else
    public const string Authority = "com.aasc.virtualdesktopclient.clipboard";
#endif
    private const string Folder="vd-clipboard",Legacy="clipboard-latest.png",Origin=Authority+".remote";
    private const string WriteDenied="无法写入本机剪贴板，请在前台检查系统权限后重试";
    public static string HashBytes(byte[] bytes)=>Convert.ToHexString(SHA256.HashData(bytes));

    // 单次读取只使用同一份 ClipData，不能先取 URI 再从新的系统剪贴板取文本。
    // 不调用 CoerceToText，它可能打开文档或把 Intent、本地地址当成用户复制的文字。
    internal static (string? Text,byte[]? Image,string? Error) ReadLocal(Context context,bool automatic,bool images)
    {
        try{
            var clip=ReadPrimary(context);
            if(clip==null||clip.ItemCount==0)return default;
            if(automatic&&clip.Description?.Extras?.GetBoolean(Origin,false)==true)return default;
            var item=clip.GetItemAt(0);
            if(item==null||item.Intent!=null)return (null,null,"此项目不是可发送的文字或图片");
            if(item.Uri is not {} uri){
                var text=item.Text;
                return text?.Length>262144?(null,null,"文字超过长度限制"):(text,null,null);
            }
            // 旧版本没有来源标记。旧图、跨设备的图片和重新编码后的同一张图均不能自动发回。
            if(automatic&&uri.Authority==Authority)return default;
            if(!images||uri.Scheme!="content")return (null,null,"此项目不是纯文本，请选择图片发送");
            var resolver=context.ContentResolver!;
            string? mime=resolver.GetType(uri);
            if(mime!=null&&!mime.StartsWith("image/",StringComparison.OrdinalIgnoreCase))return (null,null,"此项目不是图片");
            using var stream=resolver.OpenInputStream(uri);
            if(stream==null)return (null,null,"无法读取本机图片");
            // 不信任提供器声明的长度。在解码前验证真实大小和宽高，避免超限后才分配像素内存。
            using var data=new MemoryStream();
            byte[] block=new byte[65536];
            for(int count;(count=stream.Read(block,0,block.Length))>0;){
                if(data.Length+count>ClipboardImageTransfer.Limit)return (null,null,"图片超过 8 MiB 上限");
                data.Write(block,0,count);
            }
            using var dimensions=new BitmapFactory.Options{InJustDecodeBounds=true};
            byte[] source=data.GetBuffer();
            BitmapFactory.DecodeByteArray(source,0,(int)data.Length,dimensions);
            if(dimensions.OutWidth is <1 or >8192||dimensions.OutHeight is <1 or >8192)return (null,null,"图片无效或尺寸超过上限");
            using var bitmap=BitmapFactory.DecodeByteArray(source,0,(int)data.Length);
            if(bitmap==null)return (null,null,"无法解码剪贴板图片");
            using var png=new MemoryStream();
            if(!bitmap.Compress(Bitmap.CompressFormat.Png!,100,png))return (null,null,"PNG 编码失败");
            if(png.Length>ClipboardImageTransfer.Limit)return (null,null,"图片超过 8 MiB 上限");
            return (null,png.ToArray(),null);
        }catch(Exception){return (null,null,"无法读取本机剪贴板，请在前台检查系统权限后重试");}
    }

    private static ClipData? ReadPrimary(Context context)
    {
#if VD_TEST_PROFILE
        // 即便私有数据为空或读取被拒，也绝不能回退到用户剪贴板。
        if(context is UnifiedActivity {PrivateClips:{} local})return local.PrimaryClip;
#endif
        var manager=context.GetSystemService(Context.ClipboardService) as ClipboardManager??throw new InvalidOperationException();
        return manager.PrimaryClip;
    }

    private static void Publish(Context context,ClipData clip)
    {
        // 来源标记只决定是否自动发送，不赋予读取权限。不会保存宿主地址或标识。
        using var origin=new PersistableBundle();
        origin.PutBoolean(Origin,true);
        clip.Description!.Extras=origin;
#if VD_TEST_PROFILE
        if(context is UnifiedActivity {PrivateClips:{} local}){local.PrimaryClip=clip;return;}
#endif
        var manager=context.GetSystemService(Context.ClipboardService) as ClipboardManager??throw new InvalidOperationException();
        manager.PrimaryClip=clip;
    }
    internal static string? CopyText(Context context,string value)
    {
        try{Publish(context,ClipData.NewPlainText("VirtualDesktop",value)!);return null;}
        catch(Exception){return WriteDenied;}
    }

    internal static Bitmap? CopyImage(Context context,byte[] bytes,out string error)
    {
        Bitmap? bitmap=null;
        string? pending=null;
        error="图片无效或无法解码，未修改剪贴板";
        try{
            if(!ClipboardImageTransfer.ValidHeader(bytes))return null;
            bitmap=BitmapFactory.DecodeByteArray(bytes,0,bytes.Length);
            if(bitmap==null)return null;
            error=WriteDenied;
            string directory=Path.Combine(context.CacheDir!.AbsolutePath,Folder);
            Directory.CreateDirectory(directory);
            string leaf=Guid.NewGuid().ToString("N")+".png";
            var file=Path.Combine(directory,leaf);
            using(var stream=new FileStream(file,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                pending=file;stream.Write(bytes);
            }
            var uri=DocumentUri.Parse($"content://{Authority}/{leaf}")!;
            Publish(context,ClipData.NewUri(context.ContentResolver,"VirtualDesktop Image",uri)!);
            pending=null;
            // 两处界面都在主线程发布。只回收当前目录原先的随机 PNG，既不访问相册，也不删除外部源文件。
            try{
                foreach(string old in Directory.EnumerateFiles(directory,"*.png")){
                    if(old!=file&&IsImageName(Path.GetFileName(old))&&new FileInfo(old).LinkTarget==null)File.Delete(old);
                }
            }catch(Exception){/* 缓存清理由后续写入重试，不影响已发布图片 */ }
            error="";
            return bitmap;
        }catch(Exception){
            bitmap?.Dispose();
            if(pending!=null)try{File.Delete(pending);}catch(Exception){/* 已失效的本轮文件稍后清理 */ }
            return null;
        }
    }
    private static bool IsImageName(string name)=>name.Length==36&&name.EndsWith(".png",StringComparison.Ordinal)&&
        Guid.TryParseExact(name[..32],"N",out _);

    private static string? FileName(DocumentUri uri)
    {
        string? file=uri.LastPathSegment;
        if(file==null||uri.ToString()!=$"content://{Authority}/{file}")return null;
        return file==Legacy||IsImageName(file)?file:null;
    }
    public override bool OnCreate()=>true;
    public override string? GetType(DocumentUri uri)=>FileName(uri)!=null?"image/png":null;
    public override ParcelFileDescriptor? OpenFile(DocumentUri uri,string mode)
    {
        if(Context==null||mode!="r"||FileName(uri) is not {} name)
            throw new Java.IO.FileNotFoundException("仅支持只读访问当次图片");
        // 旧版剪贴板地址只保留对旧文件本身的读取，不能重定向到当前随机文件。
        var root=Context.CacheDir!.AbsolutePath;
        var path=name==Legacy?Path.Combine(root,Legacy):Path.Combine(root,Folder,name);
        if(!File.Exists(path)||new FileInfo(path).LinkTarget!=null)throw new Java.IO.FileNotFoundException("剪贴板图片不存在");
        return ParcelFileDescriptor.Open(new Java.IO.File(path),ParcelFileMode.ReadOnly);
    }
    public override ICursor? Query(DocumentUri uri,string[]? projection,string? selection,string[]? selectionArgs,string? sortOrder)=>null;
    public override DocumentUri? Insert(DocumentUri uri,ContentValues? values)=>null;
    public override int Delete(DocumentUri uri,string? selection,string[]? selectionArgs)=>0;
    public override int Update(DocumentUri uri,ContentValues? values,string? selection,string[]? selectionArgs)=>0;
}
