using System.Buffers.Binary;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>一条剪贴板图片声明只适用于随后的一个图片帧。自动订阅消息不能借用未完成的主动复制请求。</summary>
internal sealed class ClipboardImageTransfer
{
    // 手机共享邀请仅当面传递，不允许前台切换或剪贴板观察器把邀请送到另一会话。
    internal static bool PrivateInvite(string value)
    {
        string text=value.Trim();
        return text.Length==48&&text.StartsWith("vdm1.",StringComparison.Ordinal);
    }
    internal const int Limit=8*1024*1024;
    private string? request;
    private int expected;
    private bool manual;
    private long expires,frameUntil;

    internal string Begin()
    {
        expires=Environment.TickCount64+60000;
        return request=Guid.NewGuid().ToString("N");
    }
    internal void Reset(){request=null;expected=0;manual=false;expires=frameUntil=0;}
    internal int Announce(JsonElement data,bool subscribed)
    {
        expected=0;manual=false;
        string? id=data.TryGetProperty("id",out var value)&&value.ValueKind==JsonValueKind.String?value.GetString():null;
        if(!string.IsNullOrEmpty(id)){
            if(id!=request||Environment.TickCount64>expires)return -1;
            request=null;manual=true;
        }else if(!subscribed)return -1;
        if(!data.TryGetProperty("size",out var size)||size.ValueKind!=JsonValueKind.Number||
            !size.TryGetInt32(out int length)||length<0||length>Limit||length is >0 and <33)return -1;
        frameUntil=Environment.TickCount64+90000;
        return expected=length;
    }
    internal bool Take(ReadOnlySpan<byte> data,bool subscribed,out bool requested)
    {
        requested=manual;manual=false;
        int bytes=expected;expected=0;
        return (requested||subscribed)&&Environment.TickCount64<=frameUntil&&bytes==data.Length&&ValidHeader(data);
    }
    // 与宿主 DecodePngToDib 的 IHDR 限制保持一致。其他合法 PNG 需由 WPF 转码。
    internal static bool HostCompatible(ReadOnlySpan<byte> png)=>ValidHeader(png)&&
        png[24]==8 && png[25] is 0 or 2 or 3 or 4 or 6 && png[26]==0 && png[27]==0 && png[28]==0;
    internal static bool ValidHeader(ReadOnlySpan<byte> png)
    {
        if(png.Length is <33 or >Limit||!png[..8].SequenceEqual(new byte[]{137,80,78,71,13,10,26,10})||
            BinaryPrimitives.ReadUInt32BigEndian(png[8..])!=13||!png[12..16].SequenceEqual("IHDR"u8))return false;
        uint w=BinaryPrimitives.ReadUInt32BigEndian(png[16..]),h=BinaryPrimitives.ReadUInt32BigEndian(png[20..]);
        return w is >=1 and <=8192&&h is >=1 and <=8192;
    }
}
