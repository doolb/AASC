#if VD_TEST_PROFILE
using Android.Content;
using Android.Database;
using Android.OS;
using DocUri=Android.Net.Uri;

namespace VirtualDesktopClient.Android;

// 只为独立包的收发联验提供本轮预建的私有文档。不注册外部选择器，不授权其他应用。
[ContentProvider(new[]{Authority},Exported=false,GrantUriPermissions=false)]
public sealed class TransferDocumentProvider:ContentProvider
{
    internal const string Authority="com.aasc.virtualdesktopclient.validation.transfers";
    internal static readonly string[] Names=["loopback.bin","cancel.bin","photo.png","clip.mp4","empty.txt","revoked.bin","long.bin","recovery.bin"];

    public override bool OnCreate()=>true;
    public override string? GetType(DocUri uri)=>uri.LastPathSegment switch{
        "photo.png"=>"image/png","clip.mp4"=>"video/mp4","empty.txt"=>"text/plain",_=>"application/octet-stream"
    };

    private Java.IO.File Document(DocUri uri)
    {
        var parts=uri.PathSegments;
        if(Context?.CacheDir==null||parts?.Count!=2||!Guid.TryParseExact(parts[0],"N",out var id)||
            !Names.Contains(parts[1])||uri.ToString()!=$"content://{Authority}/{id:N}/{parts[1]}")
            throw new Java.IO.FileNotFoundException("未选中的文档");
        // 系统允许私有目录别名。缓存根以下任何路径变化都应拒绝，禁止跟随临时子目录内的软链接。
        var file=new Java.IO.File(Context.CacheDir.CanonicalPath,$"vd-transfer-{id:N}/{parts[1]}");
        if(!file.IsFile||file.CanonicalPath!=file.AbsolutePath)throw new Java.IO.FileNotFoundException("文档不可用");
        return file;
    }
    public override ICursor? Query(DocUri uri,string[]? projection,string? selection,string[]? selectionArgs,string? sortOrder)
    {
        if(projection is not ["_display_name","_size"]||selection!=null||selectionArgs!=null||sortOrder!=null)return null;
        var file=Document(uri);
        var result=new MatrixCursor(projection);
        string displayName=file.Name=="long.bin"?new string('测',129)+".bin":file.Name;
        result.AddRow(new Java.Lang.Object[]{new Java.Lang.String(displayName),Java.Lang.Long.ValueOf(file.Length())!});
        return result;
    }
    public override ParcelFileDescriptor? OpenFile(DocUri uri,string mode)
    {
        var file=Document(uri);
        // revoked.bin 表示选择完成后读取权失效。写入要求明确截断，防止原有尾部被计作成功。
        if(mode is not ("r" or "wt")||file.Name=="revoked.bin")
            throw new Java.IO.FileNotFoundException("授予的访问已失效");
        var flags=mode=="r"?ParcelFileMode.ReadOnly:ParcelFileMode.WriteOnly|ParcelFileMode.Truncate;
        return ParcelFileDescriptor.Open(file,flags);
    }

    public override DocUri? Insert(DocUri uri,ContentValues? values)=>null;
    public override int Delete(DocUri uri,string? selection,string[]? selectionArgs)=>0;
    public override int Update(DocUri uri,ContentValues? values,string? selection,string[]? selectionArgs)=>0;
}
#endif
