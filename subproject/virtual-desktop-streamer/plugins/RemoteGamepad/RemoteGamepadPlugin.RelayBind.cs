using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.Serialization.Json;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    public sealed partial class RemoteGamepadPlugin
    {
        private readonly object relayServiceGate = new object();
        private RelayTrayIcon? relayTray;
        private WorkerProcess? relayBindWorker;

        private void StartRelayTray()
        {
            relayTray = new RelayTrayIcon(StartRelayWebBind, DescribeRelayStatus, OpenDashboardBrowser);
            relayTray.Start();
        }

        private void StopRelayTray()
        {
            try { relayTray?.Dispose(); } catch { }
            relayTray = null;
            lock (relayServiceGate)
            {
                if (relayBindWorker != null)
                {
                    LocalWorker.Stop(relayBindWorker);
                    relayBindWorker = null;
                }
            }
        }

        private string DescribeRelayStatus()
        {
            lock (relayServiceGate)
            {
                if (originalRelay?.Connected == true) return "公网 Relay 已连接（公网就绪）";
                if (originalRelay?.Running == true) return "公网 Relay 已绑定，正在重连中…";
                if (!string.IsNullOrEmpty(dataDirectory) && File.Exists(Path.Combine(dataDirectory!, "original-relay.json")))
                {
                    string err = originalRelayError ?? originalGatewayError ?? "待重试";
                    return "已配置公网 Relay，但当前未在线（" + err + "）";
                }
                return "尚未绑定公网 Relay，右键点击「绑定公网 Relay（手机扫码）…」即可一键绑定";
            }
        }

        private static void OpenDashboardBrowser()
        {
            try { Process.Start(new ProcessStartInfo("http://127.0.0.1:38890/") { UseShellExecute = true }); }
            catch { }
        }

        /// <summary>托盘菜单触发：拉起一次性 BrowserMedia --bind-relay-web 本地回环网页并监听绑定完成事件以热重启公网通道。</summary>
        private void StartRelayWebBind()
        {
            if (string.IsNullOrEmpty(dataDirectory)) throw new InvalidOperationException("插件尚未初始化");
            if (string.IsNullOrEmpty(config.BrowserMediaPath) || !File.Exists(config.BrowserMediaPath))
                throw new FileNotFoundException("未找到 BrowserMedia.exe，无法启动公网扫码绑定向导");

            string dir = Path.GetFullPath(dataDirectory!);
            string tokenFile = ResolvePluginTokenFile(dir);
            if (!File.Exists(tokenFile))
                throw new FileNotFoundException("未找到宿主机 admin-token.txt，请确认插件宿主已初始化");

            var args = new List<string>
            {
                "--bind-relay-web",
                "--dir", dir,
                "--plugin-token", tokenFile
            };

            string existingGrantPub = Path.Combine(dir, "grant.pub.pem");
            if (File.Exists(existingGrantPub))
            {
                args.Add("--grant-pub");
                args.Add(existingGrantPub);
            }

            if (TryReadExistingRelayHint(dir, out string relayUrl, out string relayPin))
            {
                args.Add("--relay");
                args.Add(relayUrl);
                args.Add("--pin");
                args.Add(relayPin);
            }

            WorkerProcess worker;
            lock (relayServiceGate)
            {
                if (relayBindWorker != null)
                {
                    LocalWorker.Stop(relayBindWorker);
                    relayBindWorker = null;
                }
                worker = LocalWorker.Start(config.BrowserMediaPath, string.Join(" ", args.Select(LocalWorker.Quote)));
                relayBindWorker = worker;
            }

            relayTray?.ShowBalloon("正在打开扫码绑定网页", "请在浏览器中使用已绑定手机扫码并输入 4 位确认码。", false);

            _ = Task.Run(async () =>
            {
                try
                {
                    string? line;
                    while ((line = await worker.StandardOutput.ReadLineAsync().ConfigureAwait(false)) != null)
                    {
                        if (line.IndexOf("\"bind.completed\"", StringComparison.Ordinal) >= 0)
                        {
                            ReloadOriginalRelayServices();
                            relayTray?.ShowBalloon("公网 Relay 绑定成功", "宿主机已自动生成证书并重启公网通道，手机与 WPF 现可一键连接！", false);
                        }
                    }
                }
                catch { }
                finally
                {
                    lock (relayServiceGate)
                    {
                        if (ReferenceEquals(relayBindWorker, worker)) relayBindWorker = null;
                    }
                    LocalWorker.Stop(worker);
                }
            });
        }

        private void ReloadOriginalRelayServices()
        {
            if (string.IsNullOrEmpty(dataDirectory)) return;
            lock (relayServiceGate)
            {
                if (stop == null || stop.IsCancellationRequested) return;
                try { originalRelay?.Dispose(); } catch { }
                originalRelay = null;
                originalRelayError = null;
                try { originalGateway?.Dispose(); } catch { }
                originalGateway = null;
                originalGatewayError = null;

                try { originalGateway = OriginalGatewayService.Start(dataDirectory!, config.BrowserMediaPath, config.Port); }
                catch (Exception) { originalGatewayError = "gateway_start_failed"; }
                try { originalRelay = OriginalReverseService.Start(dataDirectory!, config.BrowserMediaPath, originalGateway); }
                catch (Exception) { originalRelayError = "reverse_start_failed"; }
            }
        }

        private static string ResolvePluginTokenFile(string pluginDataDir)
        {
            string gwPath = Path.Combine(pluginDataDir, "original-gateway.json");
            if (File.Exists(gwPath))
            {
                try
                {
                    using var stream = File.OpenRead(gwPath);
                    var gw = (OriginalGatewayConfig?)new DataContractJsonSerializer(typeof(OriginalGatewayConfig)).ReadObject(stream);
                    if (!string.IsNullOrWhiteSpace(gw?.PluginTokenFile) && File.Exists(gw!.PluginTokenFile))
                        return Path.GetFullPath(gw.PluginTokenFile);
                }
                catch { }
            }
            return Path.GetFullPath(Path.Combine(pluginDataDir, "..", "..", "admin-token.txt"));
        }

        private static bool TryReadExistingRelayHint(string pluginDataDir, out string relayUrl, out string relayPin)
        {
            relayUrl = "";
            relayPin = "";
            string relayPath = Path.Combine(pluginDataDir, "original-relay.json");
            if (!File.Exists(relayPath)) return false;
            try
            {
                using var stream = File.OpenRead(relayPath);
                var cfg = (OriginalReverseConfig?)new DataContractJsonSerializer(typeof(OriginalReverseConfig)).ReadObject(stream);
                if (cfg == null || string.IsNullOrWhiteSpace(cfg.RelayUrl) || string.IsNullOrWhiteSpace(cfg.RelayFingerprint))
                    return false;
                string raw = cfg.RelayUrl!.Trim();
                const string hostSuffix = "/rendezvous/host";
                if (raw.EndsWith(hostSuffix, StringComparison.Ordinal))
                    relayUrl = raw.Substring(0, raw.Length - hostSuffix.Length) + "/devices";
                else
                    return false;
                relayPin = cfg.RelayFingerprint!.Trim();
                return true;
            }
            catch { return false; }
        }
    }
}
