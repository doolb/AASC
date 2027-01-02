using Android.Content;
using Android.Database;
using Android.OS;
using System.Text;
using Uri=Android.Net.Uri;

namespace VirtualDesktopClient.Android;

// 仅供机主的 adb shell content read 使用。无可枚举数据、常驻口令或写入操作。
// 每个会话只交出一次回环地址、固定的手机证书指纹和高熵握手口令。
[ContentProvider(new[]{Authority},Exported=true,GrantUriPermissions=false,Permission="android.permission.DUMP")]
public sealed class MobileSourceProvider:ContentProvider
{
#if VD_TEST_PROFILE
    public const string Authority="com.aasc.virtualdesktopclient.validation.source";
#else
    public const string Authority="com.aasc.virtualdesktopclient.source";
#endif
    public override bool OnCreate()=>true;
    public override string? GetType(Uri uri)=>null;
    public override ParcelFileDescriptor? OpenFile(Uri uri,string mode)
    {
        string code=uri.LastPathSegment??"";
        bool reusable=uri.ToString()==$"content://{Authority}/agent/{code}";
        if(Binder.CallingUid!=2000 || mode!="r" || code.Length!=10 || !code.All(char.IsAsciiHexDigitLower) ||
            (!reusable && uri.ToString()!=$"content://{Authority}/link/{code}") || MobileLanShell.Take(code,reusable) is not {} value)
            throw new Java.IO.FileNotFoundException();
        var pipe=ParcelFileDescriptor.CreatePipe()??throw new Java.IO.IOException();
        try
        {
            using var output=new ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]);
            output.Write(Encoding.ASCII.GetBytes(value+"\n"));
            output.Close();
            return pipe[0];
        }
        catch
        {
            pipe[0].Close();
            pipe[1].Close();
            throw;
        }
    }
    public override ICursor? Query(Uri uri,string[]? projection,string? selection,string[]? selectionArgs,string? sortOrder)=>null;
    public override Uri? Insert(Uri uri,ContentValues? values)=>null;
    public override int Delete(Uri uri,string? selection,string[]? selectionArgs)=>0;
    public override int Update(Uri uri,ContentValues? values,string? selection,string[]? selectionArgs)=>0;
}
