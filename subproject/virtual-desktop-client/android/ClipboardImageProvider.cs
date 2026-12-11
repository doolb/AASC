using Android.Content;
using Android.Database;
using Android.OS;
using Java.IO;
using System.Security.Cryptography;

namespace VirtualDesktopClient.Android;

/// <summary>无第三方依赖的只读图片内容提供器，供 Android 系统剪贴板以 content:// URI 共享收到的 PNG 图片。</summary>
[ContentProvider(new[] { Authority }, Exported = false, GrantUriPermissions = true)]
public sealed class ClipboardImageProvider : ContentProvider
{
    public const string Authority = "com.aasc.virtualdesktopclient.clipboard";
    private const string LatestFileName = "clipboard-latest.png";
    public static readonly global::Android.Net.Uri LatestUri = global::Android.Net.Uri.Parse($"content://{Authority}/{LatestFileName}")!;

    public static string WriteLatestPng(Context context, byte[] pngBytes)
    {
        string path = System.IO.Path.Combine(context.CacheDir!.AbsolutePath, LatestFileName);
        System.IO.File.WriteAllBytes(path, pngBytes);
        return path;
    }

    public static string HashBytes(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));

    public static byte[]? ReadClipboardImagePng(Context context, out string? error)
    {
        error = null;
        try
        {
            var manager = context.GetSystemService(Context.ClipboardService) as ClipboardManager;
            var clip = manager?.PrimaryClip;
            if (clip == null || clip.ItemCount == 0) return null;
            var uri = clip.GetItemAt(0)?.Uri;
            if (uri == null) return null;
            string? mime = context.ContentResolver?.GetType(uri);
            if (mime != null && !mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase)) return null;
            using var stream = context.ContentResolver?.OpenInputStream(uri);
            if (stream == null) return null;
            using var bitmap = global::Android.Graphics.BitmapFactory.DecodeStream(stream);
            if (bitmap == null) { error = "无法解码剪贴板图片"; return null; }
            using var ms = new System.IO.MemoryStream();
            if (!bitmap.Compress(global::Android.Graphics.Bitmap.CompressFormat.Png!, 100, ms))
            {
                error = "PNG 编码失败";
                return null;
            }
            if (ms.Length > 8 * 1024 * 1024) { error = "图片超过 8 MiB 上限"; return null; }
            return ms.ToArray();
        }
        catch (Exception ex)
        {
            error = "读取剪贴板图片失败：" + ex.Message;
            return null;
        }
    }

    public override bool OnCreate() => true;
    public override string? GetType(global::Android.Net.Uri uri) => "image/png";
    public override ParcelFileDescriptor? OpenFile(global::Android.Net.Uri uri, string mode)
    {
        if (Context == null || !string.Equals(mode, "r", StringComparison.OrdinalIgnoreCase))
            throw new Java.IO.FileNotFoundException("仅支持只读访问");
        var file = new Java.IO.File(Context.CacheDir, LatestFileName);
        if (!file.Exists()) throw new Java.IO.FileNotFoundException("剪贴板图片不存在");
        return ParcelFileDescriptor.Open(file, ParcelFileMode.ReadOnly);
    }
    public override ICursor? Query(global::Android.Net.Uri uri, string[]? projection, string? selection, string[]? selectionArgs, string? sortOrder) => null;
    public override global::Android.Net.Uri? Insert(global::Android.Net.Uri uri, ContentValues? values) => null;
    public override int Delete(global::Android.Net.Uri uri, string? selection, string[]? selectionArgs) => 0;
    public override int Update(global::Android.Net.Uri uri, ContentValues? values, string? selection, string[]? selectionArgs) => 0;
}
