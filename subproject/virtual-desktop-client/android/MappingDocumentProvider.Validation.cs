#if VD_TEST_PROFILE
using Android.Content;
using Android.Database;
using Android.OS;
using DocUri=Android.Net.Uri;

namespace VirtualDesktopClient.Android;

// 独立包私有文档，仅用于 content:// 回调联验。外部应用无访问权，不允许授权转发，不枚举缓存。
[ContentProvider(new[]{Authority},Exported=false,GrantUriPermissions=false)]
public sealed class MappingDocumentProvider:ContentProvider
{
    internal const string Authority="com.aasc.virtualdesktopclient.validation.mapping";
    internal const string DocumentName="roundtrip.json";
    public override bool OnCreate()=>true;
    public override string? GetType(DocUri uri)=>"application/json";
    public override ParcelFileDescriptor? OpenFile(DocUri uri,string mode)
    {
        // 只接受本轮自己创建的随机子目录和固定文件名，保留拒绝读取的独立路径用于错误分支。
        if(Context?.CacheDir==null||uri.Authority!=Authority||!Guid.TryParseExact(uri.LastPathSegment,"N",out var id)||
            uri.ToString()!=$"content://{Authority}/{id:N}"||mode is not ("r" or "wt"))
            throw new Java.IO.FileNotFoundException("未选择测试文档");
        // 系统可以通过应用私有目录的别名提供缓存根，先解析可信根，再逐字核对子路径。
        var file=new Java.IO.File(Context.CacheDir.CanonicalPath,$"vd-map-{id:N}/{DocumentName}");
        if(!file.IsFile||file.AbsolutePath!=file.CanonicalPath)throw new Java.IO.FileNotFoundException("测试文档不可读");
        var flags=mode=="r"?ParcelFileMode.ReadOnly:ParcelFileMode.WriteOnly|ParcelFileMode.Truncate;
        return ParcelFileDescriptor.Open(file,flags);
    }
    public override ICursor? Query(DocUri uri,string[]? projection,string? selection,string[]? selectionArgs,string? sortOrder)=>null;
    public override DocUri? Insert(DocUri uri,ContentValues? values)=>null;
    public override int Delete(DocUri uri,string? selection,string[]? selectionArgs)=>0;
    public override int Update(DocUri uri,ContentValues? values,string? selection,string[]? selectionArgs)=>0;
}
#endif
