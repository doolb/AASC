using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.Host
{
    [DataContract]
    public sealed class ActionRequest
    {
        [DataMember(Name = "type")] public string Type { get; set; } = "";
    }

    [DataContract]
    public sealed class ApiReply
    {
        [DataMember(Name = "type")] public string Type { get; set; } = "plugin.result";
        [DataMember(Name = "error", EmitDefaultValue = false)] public string? Error { get; set; }
        [DataMember(Name = "plugins", EmitDefaultValue = false)] public PluginStatus[]? Plugins { get; set; }
    }

    public sealed class ManagementServer : IDisposable
    {
        private readonly HttpListener listener = new HttpListener();
        private readonly PluginManager manager;
        private readonly HostConfig config;
        private Task? loop;
        private volatile bool stopping;

        public ManagementServer(HostConfig config, PluginManager manager)
        {
            config.Validate();
            if (!config.Enabled) throw new ArgumentException("管理服务尚未启用");
            this.config = config;
            this.manager = manager;
            listener.Prefixes.Add(config.Prefix);
        }

        public void Start()
        {
            listener.Start();
            loop = Task.Run(RunAsync);
        }

        private async Task RunAsync()
        {
            while (!stopping)
            {
                HttpListenerContext context;
                try { context = await listener.GetContextAsync().ConfigureAwait(false); }
                catch (Exception ex) when (stopping && (ex is HttpListenerException || ex is ObjectDisposedException)) { break; }
                try { await HandleAsync(context).ConfigureAwait(false); }
                catch (Exception ex)
                {
                    // 不输出请求头、令牌或插件异常消息，避免插件故意把敏感数据带入日志。
                    Trace.TraceError("管理请求失败：{0}", ex.GetType().Name);
                    try { await ReplyAsync(context, 500, new ApiReply { Error = "internal_error" }).ConfigureAwait(false); }
                    catch (Exception) { }
                }
                finally { context.Response.Close(); }
            }
        }

        private async Task HandleAsync(HttpListenerContext context)
        {
            HttpListenerRequest request = context.Request;
            if (!config.Authenticate(request.Headers["Authorization"]))
            {
                context.Response.Headers["WWW-Authenticate"] = "Bearer";
                await ReplyAsync(context, 401, new ApiReply { Error = "unauthorized" }).ConfigureAwait(false);
                return;
            }
            string path = request.Url!.AbsolutePath;
            if (!string.IsNullOrEmpty(request.Url.Query))
            {
                await ReplyAsync(context, 400, new ApiReply { Error = "query_not_supported" }).ConfigureAwait(false);
                return;
            }
            if (request.HttpMethod == "GET" && path == "/plugins")
            {
                await ReplyAsync(context, 200, new ApiReply { Type = "plugin.list", Plugins = manager.List() }).ConfigureAwait(false);
                return;
            }
            Match route = Regex.Match(path, @"\A/plugins/([a-z][a-z0-9-]{0,63})(?:/(enable|disable))?\z");
            if (!route.Success)
            {
                await ReplyAsync(context, 404, new ApiReply { Error = "not_found" }).ConfigureAwait(false);
                return;
            }
            string id = route.Groups[1].Value;
            string action = route.Groups[2].Value;
            bool upload = request.HttpMethod == "PUT" && action == "";
            bool change = request.HttpMethod == "POST" && action.Length > 0;
            if (!upload && !change)
            {
                await ReplyAsync(context, 405, new ApiReply { Error = "method_not_allowed" }).ConfigureAwait(false);
                return;
            }
            int maximum = upload ? config.MaxUploadBytes : 1024;
            if (request.ContentLength64 < 0 || request.ContentLength64 > maximum || request.ContentLength64 == 0)
            {
                await ReplyAsync(context, request.ContentLength64 < 0 ? 411 : 413, new ApiReply { Error = "invalid_length" }).ConfigureAwait(false);
                return;
            }
            string hash = request.Headers["X-Content-SHA256"] ?? "";
            if (upload && (request.ContentType != "application/octet-stream" || !Regex.IsMatch(hash, @"\A[0-9a-f]{64}\z")))
            {
                await ReplyAsync(context, 400, new ApiReply { Error = "invalid_upload_headers" }).ConfigureAwait(false);
                return;
            }
            try
            {
                byte[] bytes = await ReadBodyAsync(request).ConfigureAwait(false);
                if (upload) manager.Upload(id, bytes, hash, config.MaxUploadBytes);
                if (change)
                {
                    ActionRequest command;
                    using (MemoryStream stream = new MemoryStream(bytes))
                        command = (ActionRequest)new DataContractJsonSerializer(typeof(ActionRequest)).ReadObject(stream)!;
                    if (command == null || command.Type != "plugin." + action) throw new ArgumentException("消息 type 不匹配");
                    if (action == "enable") manager.Enable(id);
                    if (action == "disable") manager.Disable(id);
                }
                // 返回权威状态，便于多个管理客户端同步，而不是回显请求状态。
                await ReplyAsync(context, 200, new ApiReply { Plugins = manager.List() }).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is ArgumentException || ex is BadImageFormatException || ex is SerializationException)
            { await ReplyAsync(context, 400, new ApiReply { Error = "invalid_plugin_request" }).ConfigureAwait(false); }
            catch (InvalidOperationException)
            { await ReplyAsync(context, 409, new ApiReply { Error = "plugin_conflict" }).ConfigureAwait(false); }
            catch (FileNotFoundException)
            { await ReplyAsync(context, 404, new ApiReply { Error = "plugin_not_found" }).ConfigureAwait(false); }
            catch (TimeoutException)
            { await ReplyAsync(context, 408, new ApiReply { Error = "request_timeout" }).ConfigureAwait(false); }
        }

        private static async Task<byte[]> ReadBodyAsync(HttpListenerRequest request)
        {
            byte[] bytes = new byte[checked((int)request.ContentLength64)];
            Task timeout = Task.Delay(TimeSpan.FromSeconds(15));
            int offset = 0;
            while (offset < bytes.Length)
            {
                Task<int> read = request.InputStream.ReadAsync(bytes, offset, bytes.Length - offset);
                if (await Task.WhenAny(read, timeout).ConfigureAwait(false) != read) throw new TimeoutException();
                int count = await read.ConfigureAwait(false);
                if (count == 0) throw new ArgumentException("请求体提前结束");
                offset += count;
            }
            return bytes;
        }

        private static async Task ReplyAsync(HttpListenerContext context, int status, ApiReply reply)
        {
            byte[] bytes = Storage.Json(reply);
            context.Response.StatusCode = status;
            context.Response.ContentType = "application/json; charset=utf-8";
            context.Response.Headers["Cache-Control"] = "no-store";
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            context.Response.ContentLength64 = bytes.Length;
            await context.Response.OutputStream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
        }

        public void Dispose()
        {
            stopping = true;
            listener.Close();
            // 请求体有总超时；不在 Streamer UI 线程等待慢客户端。
        }
    }
}
