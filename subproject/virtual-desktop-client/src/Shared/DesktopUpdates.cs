using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

namespace VirtualDesktopClient.Shared
{
    // 兼容旧版提示和 Streamer。新版双端下载使用 SignedUpdates 独立验签。
    internal static class DesktopUpdates
    {
        internal const string Root = "http://120.79.245.103/mnt/virtual-desktop/";
        internal const string Backup = "http://192.168.1.39/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/AASC/Tools/";
        internal const string AndroidFile = "virtual-desktop-client-android-arm64.apk";
        internal const string WindowsFile = "virtual-desktop-client-wpf-win-x64.zip";
        internal const string StreamerFile = "virtual-desktop-streamer-win-x64.zip";
        [DataContract]
        private sealed class Entry
        {
            [DataMember] public long bytes { get; set; }
            [DataMember] public string? sha256 { get; set; }
            [DataMember] public long versionCode { get; set; }
            public bool Valid => bytes > 0 && sha256?.Length == 64 && System.Linq.Enumerable.All(sha256, Uri.IsHexDigit);
        }
        [DataContract]
        private sealed class Manifest
        {
            [DataMember] public string? generatedAt { get; set; }
            [DataMember] public Dictionary<string, Entry>? entries { get; set; }
        }
        internal static bool Newer(string json, long androidVersion = 0, bool streamer = false)
        {
            using var stream = new MemoryStream(Encoding.UTF8.GetBytes(json));
            var reader = new DataContractJsonSerializer(typeof(Manifest),
                new DataContractJsonSerializerSettings { UseSimpleDictionaryFormat = true, MaxItemsInObjectGraph = 4096 });
            var manifest = reader.ReadObject(stream) as Manifest;
            var entries = manifest?.entries;
            string file = androidVersion > 0 ? AndroidFile : streamer ? StreamerFile : WindowsFile;
            if (entries == null || !entries.TryGetValue(file, out var release) || release?.Valid != true) return false;
            if (androidVersion > 0) return release.versionCode > androidVersion;
#if ANDROID
            return false;
#else
            // Windows 的 packageVersion 是提交散列。生成时间较新且程序不同才提示，避免只更新 APK 时误报。
            string path = typeof(DesktopUpdates).Assembly.Location;
            string key = streamer ? "streamer/plugins/RemoteGamepad/net471/Aasc.Streamer.Plugin.RemoteGamepad.dll" : "client/wpf-win-x64/Client.Wpf.dll";
            if (!entries.TryGetValue(key, out var remote) || remote?.Valid != true || !File.Exists(path) ||
                !DateTimeOffset.TryParse(manifest!.generatedAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var generated) ||
                generated.UtcDateTime <= File.GetLastWriteTimeUtc(path)) return false;
            using var sha = SHA256.Create();
            using var local = File.OpenRead(path);
            string hash = BitConverter.ToString(sha.ComputeHash(local)).Replace("-", "");
            return !string.Equals(hash, remote.sha256, StringComparison.OrdinalIgnoreCase);
#endif
        }
        internal static async Task<bool> CheckAsync(long androidVersion = 0, bool streamer = false)
        {
            try
            {
                using var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false };
                using var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(5), MaxResponseContentBufferSize = 262144 };
                string json = await http.GetStringAsync(Root + "manifest.json").ConfigureAwait(false);
                return Newer(json, androidVersion, streamer);
            }
            catch (Exception) { return false; }
        }
    }
}
