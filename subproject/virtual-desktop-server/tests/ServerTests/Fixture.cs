using System.Diagnostics;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktop.Server.Config;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static Process Child(string file, string directory, params string[] args)
    {
        ProcessStartInfo start = new(file)
        {
            UseShellExecute = false, WorkingDirectory = directory, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        foreach (string arg in args) start.ArgumentList.Add(arg);
        return Process.Start(start) ?? throw new InvalidOperationException("不能启动自测进程");
    }

    private static async Task StopAsync(Process process)
    {
        try
        {
            process.StandardInput.Close();
            await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5));
        }
        catch (TimeoutException)
        {
            if (!process.HasExited) process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();
        }
        finally { process.Dispose(); }
    }

    private sealed class Fixture(string folder, Process node, X509Certificate2 admin) : IAsyncDisposable
    {
        internal Uri Devices { get; private set; } = null!;
        internal string Pin { get; private set; } = "";
        internal string HostBind { get; private set; } = "";
        internal string PublicKey => Path.Combine(folder, "grant.pub");
        internal RelayAccountStore Profile { get; } = new(Path.Combine(folder, "directory-client"));
        internal X509Certificate2 Controller { get; private set; } = null!;
        internal string ControllerId => Identities.Fingerprint(Controller);
        internal int NodeId => node.Id;

        internal static async Task<Fixture> StartAsync(string root, CancellationToken cancel)
        {
            string folder = Directory.CreateDirectory(Path.Combine(root, "relay")).FullName;
            string fixture = Path.GetFullPath("../../../relay-fixture.cjs", AppContext.BaseDirectory);
            X509Certificate2 admin = new RelayAccountStore(Path.Combine(root, "test-admin")).EnsureCertificate().Certificate;
            Process node = Child("node", folder, fixture, FreeTcpPort().ToString(), FreeUdpPort().ToString(), Identities.Fingerprint(admin));
            Fixture relay = new(folder, node, admin);
            try
            {
                JsonElement ready = await relay.ReadAsync(cancel);
                relay.Devices = new(ready.GetProperty("relay").GetString()!);
                relay.Pin = ready.GetProperty("pin").GetString()!;
                relay.HostBind = ready.GetProperty("host").GetString()!;
                RelayBindUri binding = RelayBindUri.Parse(ready.GetProperty("controller").GetString()!);
                RelayAccountProfile enrollment = await relay.Profile.BindWithUriAsync(binding, "Test controller", cancel);
                relay.Controller = relay.Profile.EnsureCertificate().Certificate;
                Check(enrollment.DeviceId == relay.ControllerId && enrollment.Account == "linux-test", "控制端入网");
                return relay;
            }
            catch { await relay.DisposeAsync(); throw; }
        }

        private async Task<JsonElement> ReadAsync(CancellationToken cancel)
        {
            string? line = await node.StandardOutput.ReadLineAsync(cancel);
            if (line == null) throw new IOException("隔离 Relay 已退出  " + await node.StandardError.ReadToEndAsync(cancel));
            return JsonSerializer.Deserialize<JsonElement>(line);
        }

        internal async Task<JsonElement> CommandAsync(string command, CancellationToken cancel)
        {
            await node.StandardInput.WriteLineAsync(command);
            return await ReadAsync(cancel);
        }

        internal async Task<RelayDevice> OnlineAsync(string hostId, CancellationToken cancel)
        {
            long end = Environment.TickCount64 + 30000;
            do
            {
                RelayDevice[] devices = await RelayDirectoryClient.ListAsync(Devices, Pin, Controller, cancel);
                RelayDevice? host = devices.SingleOrDefault(device => device.Id == hostId);
                if (host is { ReverseOnline: true, Gateway: not null }) return host;
                await Task.Delay(350, cancel);
            } while (Environment.TickCount64 < end);
            throw new TimeoutException("未收到宿主网关信息");
        }

        internal async Task PermissionAsync(string host, string[] scopes, CancellationToken cancel, long? expiry = null, bool allowed = true)
        {
            using ClientWebSocket ws = RelayDirectoryClient.CreateSocket(Devices, "/devices", Pin, admin);
            await ws.ConnectAsync(Devices, cancel);
            Dictionary<string, object> message = new()
            {
                ["type"] = "device.permission.set", ["id"] = Guid.NewGuid().ToString("N"),
                ["controller"] = ControllerId, ["host"] = host, ["allowed"] = allowed, ["access"] = "original.control"
            };
            if (allowed) message["scopes"] = scopes;
            if (expiry != null) message["expiresAt"] = expiry.Value;
            await OriginalWebSocket.Send(ws, message, null, cancel);
            using JsonDocument response = JsonDocument.Parse(await OriginalWebSocket.Receive(ws, cancel));
            Check(response.RootElement.GetProperty("type").GetString() == "device.result", "更新同账号授权");
        }

        public async ValueTask DisposeAsync()
        {
            admin.Dispose();
            Controller?.Dispose();
            await StopAsync(node);
        }
    }

    // CLI 与实际部署相同，口令和一次性票据只写标准输入，失败断言不转储进程输出。
    private static async Task<string> CliAsync(string directory, string[] args, CancellationToken cancel,
        string input = "", bool fail = false, Fixture? approve = null, string? binary = null)
    {
        string[] command = [..args, "--dir", directory];
        Process process = binary == null
            ? Child("dotnet", Path.GetDirectoryName(directory)!, [typeof(Setup).Assembly.Location, ..command])
            : Child(binary, Path.GetDirectoryName(directory)!, command);
        try
        {
            if (input.Length != 0) await process.StandardInput.WriteLineAsync(input);
            process.StandardInput.Close();
            Task<string> errors = process.StandardError.ReadToEndAsync(cancel);
            string id = "", output = "";
            while (await process.StandardOutput.ReadLineAsync(cancel) is string line)
            {
                output += line + "\n";
                if (line.StartsWith("申请编号  ")) id = line[4..].Trim();
                if (approve != null && line.StartsWith("确认码  "))
                {
                    RelayJoinApproved approved = await RelayDirectoryClient.ApproveJoinAsync(approve.Devices, approve.Pin,
                        approve.Controller, id, line[3..].Trim(), cancel);
                    Check(approved is { Approved: true, Role: "host" }, "审批宿主");
                }
            }
            await process.WaitForExitAsync(cancel);
            string stderr = await errors;
            foreach (string secret in input.Split('\n', StringSplitOptions.RemoveEmptyEntries))
                Check(!output.Contains(secret) && !stderr.Contains(secret), "敏感输入出现在日志");
            Check(!output.Contains("aasc-bind://") && !output.Contains("pollSecret"), "入网秘密泄漏");
            if ((process.ExitCode != 0) != fail) throw new InvalidOperationException("CLI 状态异常  " + args[0] + " " + stderr);
            return output;
        }
        finally { await StopAsync(process); }
    }
}
