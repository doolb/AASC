using System;
using System.IO;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Aasc.Streamer.Plugin.Host
{
    public static class Storage
    {
        public static string Hash(byte[] bytes)
        {
            using (SHA256 sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }

        public static void ValidateId(string id)
        {
            if (id == null || !Regex.IsMatch(id, @"\A[a-z][a-z0-9-]{0,63}\z"))
                throw new ArgumentException("插件 ID 必须以小写字母开头，只含小写字母、数字和短横线，最多 64 字符");
        }

        public static void RejectLinks(string path)
        {
            // 检查全部祖先，防止通过用户目录、插件目录或最终文件的链接写入其他位置。
            string? current = Path.GetFullPath(path);
            while (!string.IsNullOrEmpty(current))
            {
                try
                {
                    if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("拒绝符号链接或重解析点");
                }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
                current = Path.GetDirectoryName(current);
            }
        }

        public static T Read<T>(string path) where T : class
        {
            RejectLinks(path);
            using (FileStream stream = File.OpenRead(path))
                return (T)(new DataContractJsonSerializer(typeof(T)).ReadObject(stream)
                    ?? throw new InvalidDataException("空 JSON 文件"));
        }

        public static byte[] Json(object value)
        {
            using (MemoryStream stream = new MemoryStream())
            {
                new DataContractJsonSerializer(value.GetType()).WriteObject(stream, value);
                return stream.ToArray();
            }
        }

        public static void Save(string path, byte[] bytes)
        {
            RejectLinks(path);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (FileStream stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    stream.Write(bytes, 0, bytes.Length);
                    stream.Flush(true);
                }
                // 临时文件位于同一目录，替换操作不能暴露半写入的 DLL 或清单。
                if (File.Exists(path)) File.Replace(temporary, path, null);
                else File.Move(temporary, path);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }
    }
}
