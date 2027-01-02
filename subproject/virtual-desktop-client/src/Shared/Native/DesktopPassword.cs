using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
#if ANDROID
using Android.Runtime;
#endif

namespace VirtualDesktopClient.Native;

internal interface IDesktopPasswordStore
{
    byte[]? Read(string id);
    void Write(string id,byte[] password);
    void Remove(string id);
}

// 设备记录只存“已记住”的开关。端点、用户名、安保策略中任一项改变，原密码都不能跟到新的目标。
internal sealed class DesktopPasswordStore : IDesktopPasswordStore
{
    internal static readonly UTF8Encoding Utf8=new(false,true);
    internal static string Id(NativeProfile p)
    {
        if(p.Protocol is not ("vnc" or "rdp"))throw new ArgumentException("只可保存桌面连接密码");
        string[] fields=[p.Id,p.Protocol,p.Route.ToString(),p.Host.ToLowerInvariant(),p.Port.ToString(),
            p.Gateway.ToLowerInvariant(),p.GatewayPort.ToString(),p.GatewayPin,p.HostId,p.TargetId,p.User,p.Domain,
            p.Protocol=="rdp"?RdpClient.NormalizeHash(p.ServerPin):"",p.Protocol=="rdp"?p.Nla.ToString():p.Security.ToString()];
        return Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(fields)));
    }
    private static IOException Error()=>new("系统凭据存储不可用。请手动输入密码或关闭记住密码");
#if ANDROID
    private static byte[] Call(string id,int action,byte[] data)
    {
        var app=global::Android.App.Application.Context;
        IntPtr type=JNIEnv.FindClass("com/aasc/vd/local/DesktopSecrets");
        IntPtr name=JNIEnv.NewString(id);
        IntPtr bytes=JNIEnv.NewArray(data);
        try
        {
            var method=JNIEnv.GetStaticMethodID(type,"access","(Landroid/content/Context;Ljava/lang/String;I[B)[B");
            var result=JNIEnv.CallStaticObjectMethod(type,method,new JValue[]{new(app.Handle),new(name),new(action),new(bytes)});
            if(result==IntPtr.Zero)throw Error();
            try
            {
                byte[] secret=JNIEnv.GetArray<byte>(result)!;
                if(secret.Length>0)JNIEnv.CopyArray(new byte[secret.Length],result);
                return secret;
            }
            finally{JNIEnv.DeleteLocalRef(result);}
        }
        finally{JNIEnv.DeleteLocalRef(bytes);JNIEnv.DeleteLocalRef(name);JNIEnv.DeleteGlobalRef(type);GC.KeepAlive(app);}
    }
    public byte[] Read(string id)=>Call(id,0,[]);
    public void Write(string id,byte[] data)=>Call(id,1,data);
    public void Remove(string id)=>Call(id,2,[]);
#elif WINDOWS
    // CRED_TYPE_GENERIC + CRED_PERSIST_LOCAL_MACHINE，限定系统当前用户和这台电脑。
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    private struct Credential
    {
        public uint Flags,Type;
        public string? TargetName,Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint Size;
        public IntPtr Blob;
        public uint Persist,Count;
        public IntPtr Attributes,Alias;
        public string? Username;
    }
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    private static extern bool CredReadW(string name,uint type,uint flags,out IntPtr value);
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    private static extern bool CredWriteW(ref Credential value,uint flags);
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,ExactSpelling=true,SetLastError=true)]
    private static extern bool CredDeleteW(string name,uint type,uint flags);
    [DllImport("advapi32.dll",ExactSpelling=true)]
    private static extern void CredFree(IntPtr value);
    private static string Name(string id)=>"AASC.VirtualDesktop/desktop/"+id;
    public byte[]? Read(string id)
    {
        if(!CredReadW(Name(id),1,0,out var value))
        {
            if(Marshal.GetLastWin32Error()==1168)return null;
            throw Error();
        }
        try
        {
            var record=Marshal.PtrToStructure<Credential>(value);
            if(record.Size is 0 or >2048 || record.Blob==IntPtr.Zero)throw Error();
            byte[] bytes=new byte[record.Size];
            Marshal.Copy(record.Blob,bytes,0,bytes.Length);
            return bytes;
        }
        finally{CredFree(value);}
    }
    public unsafe void Write(string id,byte[] data)
    {
        fixed(byte* ptr=data)
        {
            var record=new Credential{Type=1,TargetName=Name(id),Username="VD",Persist=2,
                Size=(uint)data.Length,Blob=(IntPtr)ptr};
            if(!CredWriteW(ref record,0))throw Error();
        }
    }
    public void Remove(string id)
    {
        if(!CredDeleteW(Name(id),1,0) && Marshal.GetLastWin32Error()!=1168)throw Error();
    }
#else
    public byte[] Read(string id)=>throw Error();
    public void Write(string id,byte[] data)=>throw Error();
    public void Remove(string id)=>throw Error();
#endif
}
