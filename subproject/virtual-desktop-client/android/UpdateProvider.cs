using Android.Content;
using Android.Database;
using Android.OS;
using DocumentUri=Android.Net.Uri;

namespace VirtualDesktopClient.Android;

// 只授权安装器读取指定摘要的 APK，缓存的其他文件没有可访问的 URI。
[ContentProvider(new[] { Authority }, Exported=false, GrantUriPermissions=true)]
public sealed class UpdateProvider : ContentProvider
{
#if VD_TEST_PROFILE
    public const string Authority="com.aasc.virtualdesktopclient.validation.update";
#else
    public const string Authority="com.aasc.virtualdesktopclient.update";
#endif
    internal const string Mime="application/vnd.android.package-archive";
    public override bool OnCreate()=>true;
    public override string? GetType(DocumentUri uri)=>Mime;
    public override ParcelFileDescriptor? OpenFile(DocumentUri uri,string mode)
    {
        string name=uri.LastPathSegment??"";
        if (mode!="r" || !System.Text.RegularExpressions.Regex.IsMatch(name,@"^[a-f0-9]{64}\.apk\z")
            || uri.ToString()!=$"content://{Authority}/{name}") throw new Java.IO.FileNotFoundException();
        string file=System.IO.Path.Combine(Context!.CacheDir!.AbsolutePath,"updates",name);
        if (new FileInfo(file).LinkTarget!=null) throw new Java.IO.FileNotFoundException();
        return ParcelFileDescriptor.Open(new Java.IO.File(file),ParcelFileMode.ReadOnly);
    }
    public override ICursor? Query(DocumentUri uri,string[]? projection,string? selection,string[]? selectionArgs,string? sortOrder)=>null;
    public override DocumentUri? Insert(DocumentUri uri,ContentValues? values)=>null;
    public override int Delete(DocumentUri uri,string? selection,string[]? selectionArgs)=>0;
    public override int Update(DocumentUri uri,ContentValues? values,string? selection,string[]? selectionArgs)=>0;
}
