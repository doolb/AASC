using Android.Content;
using Android.Runtime;
using System.Security.Cryptography;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

// 使用同一 APK 中的 Android Keystore 封装。JNI 参数只包含摘要，界面和服务均不读取保存的原文。
internal static class MobileTokenStore
{
    private const string Entry="com/aasc/vd/local/PhoneTokenStore";
    internal static MobileLogin? Load(Context app)
    {
        byte[]? digest = LoadDigest(app);
        if (digest == null) return null;
        try { return MobileLogin.Host(digest); }
        finally { CryptographicOperations.ZeroMemory(digest); }
    }
    internal static byte[]? LoadDigest(Context app)
    {
        IntPtr type=JNIEnv.FindClass(Entry);
        try
        {
            var method=JNIEnv.GetStaticMethodID(type,"load","(Landroid/content/Context;)[B");
            var result=JNIEnv.CallStaticObjectMethod(type,method,new JValue[]{new(app.Handle)});
            if(result==IntPtr.Zero)throw new IOException("无法读取连接令牌，请清除后重新设置");
            try
            {
                byte[] digest=JNIEnv.GetArray<byte>(result)!;
                if(digest.Length==0)return null;
                byte[] copy=digest.ToArray();
                CryptographicOperations.ZeroMemory(digest);
                JNIEnv.CopyArray(digest,result);
                return copy;
            }
            finally{JNIEnv.DeleteLocalRef(result);}
        }
        finally{JNIEnv.DeleteGlobalRef(type);GC.KeepAlive(app);}
    }
    internal static void Save(Context app,string? token)
    {
        byte[] digest=token==null?[]:MobileLogin.Setting(token);
        try
        {
            IntPtr type=JNIEnv.FindClass(Entry);
            try
            {
                var method=JNIEnv.GetStaticMethodID(type,"save","(Landroid/content/Context;[B)Z");
                IntPtr bytes=JNIEnv.NewArray(digest);
                try
                {
                    if(!JNIEnv.CallStaticBooleanMethod(type,method,new JValue[]{new(app.Handle),new(bytes)}))
                        throw new IOException("无法更新手机连接令牌，请检查系统密钥库与存储");
                }
                finally{JNIEnv.DeleteLocalRef(bytes);}
            }
            finally{JNIEnv.DeleteGlobalRef(type);GC.KeepAlive(app);}
        }
        finally{CryptographicOperations.ZeroMemory(digest);}
    }
}
