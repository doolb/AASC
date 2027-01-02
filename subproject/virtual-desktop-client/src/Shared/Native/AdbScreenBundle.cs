using System.IO;
using System.Security.Cryptography;

namespace VirtualDesktopClient.Native;

// ADB 仅用于本次显式的屏幕连接。启动语句只有随包的固定入口、随机目录和内置资源的大小、摘要。
internal static class AdbScreenBundle
{
    private static readonly Lazy<byte[]> Bundle=new(Load);
    private static byte[] Load()
    {
        using var source=typeof(AdbScreenBundle).Assembly.GetManifestResourceStream("VD.Adb.Screen.jar")
            ??throw new FileNotFoundException("客户端缺少 ADB 屏幕组件，请重新安装完整版本");
        if(source.Length is <10000 or >4194304)throw new InvalidDataException("ADB 屏幕组件大小错误");
        byte[] data=new byte[source.Length];
        source.ReadExactly(data);
        return data;
    }
    internal static ReadOnlyMemory<byte> Bytes=>Bundle.Value;
    internal static string Command()
    {
        // 目录创建成功后才登记清理。结束时只处理由本次入口创建的文件，拒绝跟随目录链接。
        string directory="/data/local/tmp/vd-adb-"+Guid.NewGuid().ToString("N");
        string hash=Convert.ToHexString(SHA256.HashData(Bytes.Span)).ToLowerInvariant();
        return $$"""
            set -e
            umask 077
            d={{directory}}
            mkdir "$d"
            cleanup() {
                [ -d "$d" ] && [ ! -L "$d" ] || return
                rm -f "$d/screen.jar"
                if [ -d "$d/oat" ] && [ ! -L "$d/oat" ]; then
                    for abi in arm arm64 x86 x86_64; do
                        a="$d/oat/$abi"
                        [ -d "$a" ] && [ ! -L "$a" ] || continue
                        rm -f "$a/screen.odex" "$a/screen.vdex" "$a/screen.art"
                        rmdir "$a"
                    done
                    rmdir "$d/oat"
                fi
                rmdir "$d"
            }
            trap cleanup EXIT
            head -c {{Bytes.Length}} >"$d/screen.jar"
            chmod 400 "$d/screen.jar"
            [ "$(sha256sum "$d/screen.jar" | cut -d' ' -f1)" = "{{hash}}" ]
            CLASSPATH="$d/screen.jar" /system/bin/app_process / com.aasc.vd.local.Screen 2>/dev/null
            """;
    }

    internal static async Task Start(Stream pipe,CancellationToken token)
    {
        await pipe.WriteAsync(Bytes,token).ConfigureAwait(false);
        byte[] check=new byte[4];
        await pipe.ReadExactlyAsync(check,token).ConfigureAwait(false);
        if(!check.AsSpan().SequenceEqual("VDA1"u8))throw new IOException("手机未能启动内置 scrcpy 组件");
    }
}
