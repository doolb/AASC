using System;
using System.IO;
using System.Net;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.Host
{
    internal static class PackageUpload
    {
        /// <summary>临时 ZIP 使用系统临时卷，固定缓冲区与总超时；不会占用数百 MB 托管内存。</summary>
        public static async Task<string> ReceiveAsync(HttpListenerRequest request)
        {
            string root=Path.GetTempPath();Storage.RejectLinks(root);
            string path=Path.Combine(root,"aasc-plugin-"+Guid.NewGuid().ToString("N")+".zip");
            try
            {
                using(FileStream output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536,true))
                {
                    byte[] buffer=new byte[65536];long remaining=request.ContentLength64;
                    Task timeout=Task.Delay(TimeSpan.FromMinutes(5));
                    while(remaining>0)
                    {
                        Task<int> read=request.InputStream.ReadAsync(buffer,0,(int)Math.Min(buffer.Length,remaining));
                        if(await Task.WhenAny(read,timeout).ConfigureAwait(false)!=read){request.InputStream.Close();throw new TimeoutException();}
                        int count=await read.ConfigureAwait(false);if(count==0)throw new ArgumentException("插件包请求被截断");
                        await output.WriteAsync(buffer,0,count).ConfigureAwait(false);remaining-=count;
                    }
                    output.Flush(true);
                }
                return path;
            }
            catch { if(File.Exists(path))File.Delete(path);throw; }
        }
    }
}
