using System.IO;
using System.Security.Cryptography;
using System.Text;
#if ANDROID
using Android.Runtime;
#else
using Org.BouncyCastle.Math;
using static System.Buffers.Binary.BinaryPrimitives;
#endif

namespace VirtualDesktopClient.Native;

// 只用于传统调试协议的专用身份。既不打开用户的 adbkey，也不使用 VD 登录或更新签名的密钥。
internal sealed class AdbIdentity : IDisposable
{
    internal readonly byte[] Public;
    internal readonly string Fingerprint;
    internal AdbIdentity()
    {
#if ANDROID
        Public=AndroidKey([]);
#else
        using var key=Open();
        Public=Encode(key.ExportParameters(false));
#endif
        int space=Array.IndexOf(Public,(byte)' ');
        if(space<1 || Public.Length>1024 || Public[^1]!=0)throw new InvalidDataException("本机调试身份无效");
        byte[] raw=Convert.FromBase64String(Encoding.ASCII.GetString(Public,0,space));
        if(raw.Length!=524)throw new InvalidDataException("本机调试身份无效");
        // 仅对照 Android 系统调试对话框的显示格式。
        Fingerprint=BitConverter.ToString(MD5.HashData(raw)).Replace('-',':');
    }
    internal byte[] Sign(byte[] challenge)
    {
        if(challenge.Length!=20)throw new InvalidDataException("ADB 授权消息无效");
#if ANDROID
        return AndroidKey(challenge);
#else
        using var key=Open();
        return key.SignHash(challenge,HashAlgorithmName.SHA1,RSASignaturePadding.Pkcs1);
#endif
    }
#if ANDROID
    private static byte[] AndroidKey(byte[] token)
    {
        var app=global::Android.App.Application.Context;
        IntPtr type=JNIEnv.FindClass("com/aasc/vd/local/GatewayLaunch");
        IntPtr bytes=JNIEnv.NewArray(token);
        try
        {
            var method=JNIEnv.GetStaticMethodID(type,"controller","(Landroid/content/Context;[B)[B");
            var result=JNIEnv.CallStaticObjectMethod(type,method,new JValue[]{new(app.Handle),new(bytes)});
            if(result==IntPtr.Zero)throw new IOException("无法使用本机专用的 ADB 密钥");
            try{return JNIEnv.GetArray<byte>(result)!;}
            finally{JNIEnv.DeleteLocalRef(result);}
        }
        finally{JNIEnv.DeleteLocalRef(bytes);JNIEnv.DeleteGlobalRef(type);GC.KeepAlive(app);}
    }
    public void Dispose(){}
#else
#if WINDOWS
    // 持久身份由当前 Windows 用户的密钥存储提供。密钥不随配置文件导出。
    private static RSA Open()
    {
        const string name="AASC.VirtualDesktop.AdbController.v1";
        var provider=CngProvider.MicrosoftSoftwareKeyStorageProvider;
        using var key=CngKey.Exists(name,provider)?CngKey.Open(name,provider):CngKey.Create(CngAlgorithm.Rsa,name,
            new CngKeyCreationParameters{Provider=provider,KeyUsage=CngKeyUsages.Signing,
                Parameters={new CngProperty("Length",BitConverter.GetBytes(2048),CngPropertyOptions.None)}});
        return new RSACng(key);
    }
    public void Dispose(){}
#else
    // 非产品的跨平台协议测试不读取或写入工作站的调试身份。
    private readonly RSA testKey=RSA.Create(2048);
    private RSA Open()
    {
        var copy=RSA.Create();
        copy.ImportParameters(testKey.ExportParameters(true));
        return copy;
    }
    public void Dispose()=>testKey.Dispose();
#endif
    // 将系统生成的公钥序列化为 Android 的 android_pubkey。标准字段按小端写入，签名仍由平台 RSA 完成。
    private static byte[] Encode(RSAParameters key)
    {
        if(key.Modulus is not {Length:256} || key.Exponent is not [1,0,1])throw new CryptographicException("调试密钥规格不符");
        byte[] blob=new byte[524];
        var n=new BigInteger(1,key.Modulus);
        var base32=BigInteger.One.ShiftLeft(32);
        WriteInt32LittleEndian(blob,64);
        WriteInt32LittleEndian(blob.AsSpan(4),base32.Subtract(n.ModInverse(base32)).IntValue);
        key.Modulus.Reverse().ToArray().CopyTo(blob,8);
        var rr=BigInteger.One.ShiftLeft(4096).Mod(n).ToByteArrayUnsigned();
        Array.Reverse(rr);
        rr.CopyTo(blob,264);
        WriteInt32LittleEndian(blob.AsSpan(520),65537);
        return Encoding.ASCII.GetBytes(Convert.ToBase64String(blob)+" vd@controller\0");
    }
#endif
}
