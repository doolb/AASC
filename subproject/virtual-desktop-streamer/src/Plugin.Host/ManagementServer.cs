using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;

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

    [DataContract]
    internal sealed class LocalTokenReply
    {
        [DataMember(Name = "type")] public string Type { get; set; } = "host.local-token";
        [DataMember(Name = "token")] public string Token { get; set; } = "";
    }

    public sealed class ManagementServer : IDisposable
    {
        private readonly HttpListener listener = new HttpListener();
        private readonly PluginManager manager;
        private readonly HostConfig config;
        private readonly string? tokenPath;
        private Task? loop;
        private volatile bool stopping;

        public ManagementServer(HostConfig config, PluginManager manager, string? tokenPath = null)
        {
            config.Validate();
            if (!config.Enabled) throw new ArgumentException("管理服务尚未启用");
            this.config = config;
            this.manager = manager;
            this.tokenPath = tokenPath == null ? null : Path.GetFullPath(tokenPath);
            foreach (string prefix in config.GetPrefixes()) listener.Prefixes.Add(prefix);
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
            string path = request.Url!.AbsolutePath;
            bool local = LoopbackAccessPolicy.IsAllowed(request);
            if (config.UseReservedLoopbackPrefix && !local)
            {
                context.Response.StatusCode = 403;
                return;
            }
            // 令牌只在用户主动请求时读取；持有 LAN 令牌也不能远程读取原始文件。
            if (path == "/local-token")
            {
                if (!local) { await ReplyAsync(context, 403, new ApiReply { Error = "local_only" }).ConfigureAwait(false); return; }
                if (request.HttpMethod != "POST") { await ReplyAsync(context, 405, new ApiReply { Error = "method_not_allowed" }).ConfigureAwait(false); return; }
                if (!string.IsNullOrEmpty(request.Url.Query) || request.ContentLength64 != 0)
                { await ReplyAsync(context, 400, new ApiReply { Error = "invalid_request" }).ConfigureAwait(false); return; }
                await ReplyLocalTokenAsync(context).ConfigureAwait(false);
                return;
            }
            // 静态网页是公开登录入口，数据与所有管理动作仍在下方统一认证。
            if (request.HttpMethod == "GET" && string.IsNullOrEmpty(request.Url.Query))
            {
                if (path == "/" && manager.GetPage("plugin-dashboard", "/") != null)
                {
                    context.Response.StatusCode = 302;
                    context.Response.RedirectLocation = "/web/plugin-dashboard/";
                    context.Response.Headers["Cache-Control"] = "no-store";
                    return;
                }
                Match web = Regex.Match(path, @"\A/web/([a-z][a-z0-9-]{0,63})(/.*)\z");
                if (path == "/" || web.Success)
                {
                    PluginWebPage? page = web.Success ? manager.GetPage(web.Groups[1].Value, web.Groups[2].Value) : null;
                    if (page == null)
                        await ReplyAsync(context, 404, new ApiReply { Error = "page_not_found" }).ConfigureAwait(false);
                    else
                        await ReplyPageAsync(context, page).ConfigureAwait(false);
                    return;
                }
            }
            if (!local && !config.Authenticate(request.Headers["Authorization"]))
            {
                // Framework 禁止通过 Headers 集合写入此受限头，须使用响应专用入口。
                context.Response.AddHeader("WWW-Authenticate", "Bearer");
                await ReplyAsync(context, 401, new ApiReply { Error = "unauthorized" }).ConfigureAwait(false);
                return;
            }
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
            Match route = Regex.Match(path, @"\A/plugins/([a-z][a-z0-9-]{0,63})(?:/(enable|disable|package|rollback))?\z");
            if (!route.Success)
            {
                await ReplyAsync(context, 404, new ApiReply { Error = "not_found" }).ConfigureAwait(false);
                return;
            }
            string id = route.Groups[1].Value;
            string action = route.Groups[2].Value;
            bool upload = request.HttpMethod == "PUT" && action == "";
            bool package = request.HttpMethod == "PUT" && action == "package";
            bool change = request.HttpMethod == "POST" && (action=="enable"||action=="disable"||action=="rollback");
            if (!upload && !change && !package)
            {
                await ReplyAsync(context, 405, new ApiReply { Error = "method_not_allowed" }).ConfigureAwait(false);
                return;
            }
            long maximum = package ? PluginPackageStore.MaxArchiveBytes : upload ? config.MaxUploadBytes : 1024;
            if (request.ContentLength64 < 0 || request.ContentLength64 > maximum || request.ContentLength64 == 0)
            {
                await ReplyAsync(context, request.ContentLength64 < 0 ? 411 : 413, new ApiReply { Error = "invalid_length" }).ConfigureAwait(false);
                return;
            }
            string hash = request.Headers["X-Content-SHA256"] ?? "";
            if ((upload||package) && (request.ContentType != (package?"application/zip":"application/octet-stream") || !Regex.IsMatch(hash, @"\A[0-9a-f]{64}\z")))
            {
                await ReplyAsync(context, 400, new ApiReply { Error = "invalid_upload_headers" }).ConfigureAwait(false);
                return;
            }
            try
            {
                if(package)
                {
                    string temporary=await PackageUpload.ReceiveAsync(request).ConfigureAwait(false);
                    try { manager.InstallPackage(id,temporary,hash); }
                    finally { if(File.Exists(temporary))File.Delete(temporary); }
                    await ReplyAsync(context,200,new ApiReply { Plugins=manager.List() }).ConfigureAwait(false);
                    return;
                }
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
                    if (action == "rollback") manager.RollbackPackage(id);
                }
                // 返回权威状态，便于多个管理客户端同步，而不是回显请求状态。
                await ReplyAsync(context, 200, new ApiReply { Plugins = manager.List() }).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is ArgumentException || ex is BadImageFormatException || ex is SerializationException || ex is InvalidDataException)
            { await ReplyAsync(context, 400, new ApiReply { Error = "invalid_plugin_request" }).ConfigureAwait(false); }
            catch (InvalidOperationException)
            { await ReplyAsync(context, 409, new ApiReply { Error = "plugin_conflict" }).ConfigureAwait(false); }
            catch (FileNotFoundException)
            { await ReplyAsync(context, 404, new ApiReply { Error = "plugin_not_found" }).ConfigureAwait(false); }
            catch (TimeoutException)
            { await ReplyAsync(context, 408, new ApiReply { Error = "request_timeout" }).ConfigureAwait(false); }
        }

        private async Task ReplyLocalTokenAsync(HttpListenerContext context)
        {
            string value = "";
            try
            {
                if (tokenPath != null)
                {
                    Storage.RejectLinks(tokenPath);
                    using (FileStream stream = File.OpenRead(tokenPath))
                    {
                        using (StreamReader reader = new StreamReader(stream, Encoding.UTF8, true)) value = reader.ReadToEnd();
                    }
                }
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException) { }
            if (!config.Authenticate("Bearer " + value))
            { await ReplyAsync(context, 404, new ApiReply { Error = "token_unavailable" }).ConfigureAwait(false); return; }
            byte[] bytes = Storage.Json(new LocalTokenReply { Token = value });
            context.Response.ContentType = "application/json; charset=utf-8";
            context.Response.Headers["Cache-Control"] = "no-store";
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            context.Response.Headers["Referrer-Policy"] = "no-referrer";
            context.Response.ContentLength64 = bytes.Length;
            await context.Response.OutputStream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
        }

        private static async Task ReplyPageAsync(HttpListenerContext context, PluginWebPage page)
        {
            // 插件不能控制响应头或响应状态，避免静态能力绕过 Host 的认证接口。
            if (page.Content == null || page.Content.Length > 1024 * 1024 ||
                (page.ContentType != "text/html" && page.ContentType != "text/css" && page.ContentType != "text/javascript"))
                throw new InvalidDataException("网页资源类型或体积无效");
            byte[] bytes = Encoding.UTF8.GetBytes(page.Content);
            if (bytes.Length > 1024 * 1024) throw new InvalidDataException("网页资源体积超限");
            context.Response.StatusCode = 200;
            context.Response.ContentType = page.ContentType + "; charset=utf-8";
            context.Response.Headers["Cache-Control"] = "no-store";
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            context.Response.Headers["X-Frame-Options"] = "DENY";
            context.Response.Headers["Referrer-Policy"] = "no-referrer";
            // 插件媒体端口与管理端口分离，只允许当前绑定地址的 WebSocket，仍逐会话校验令牌。
            context.Response.Headers["Content-Security-Policy"] = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ws://" + context.Request.Url!.Host + ":*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
            context.Response.ContentLength64 = bytes.Length;
            await context.Response.OutputStream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);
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
