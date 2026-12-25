using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class RelayGrantAndControlChecks
{
    private static string SignPluginGrant(RSA privateKey, string controller, string host, string challenge, string[] scopes, long iat, long exp, string typ = "aasc-plugin-grant-v1", string scope = "plugin.session")
    {
        var claims = new
        {
            typ,
            sub = controller,
            aud = host,
            challenge,
            scope,
            scopes,
            iat,
            exp
        };
        string payload = RelayPluginGrant.EncodeBase64Url(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(claims)));
        byte[] sig = privateKey.SignData(Encoding.ASCII.GetBytes(payload), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        return payload + "." + RelayPluginGrant.EncodeBase64Url(sig);
    }

    public static void Run(string root, Action<bool, string> check)
    {
        string dir = Path.Combine(root, "relay-plugin-grant");
        Directory.CreateDirectory(dir);
        string hostId = new string('1', 64);
        string controllerId = new string('2', 64);
        string otherId = new string('3', 64);

        using RSA key1 = RSA.Create(2048);
        using RSA key2 = RSA.Create(2048);
        using RSA rogueKey = RSA.Create(2048);
        string pem1 = key1.ExportSubjectPublicKeyInfoPem();
        string pem2 = key2.ExportSubjectPublicKeyInfoPem();
        string keyFile = Path.Combine(dir, "relay-pub.pem");
        File.WriteAllText(keyFile, pem1 + "\n" + pem2);

        void WritePolicy(string[] allow, bool requireConsent = false)
        {
            var policy = new
            {
                version = 1,
                hostId,
                publicKeyFile = keyFile,
                controllers = new[]
                {
                    new { id = controllerId, allow, requireConsent }
                }
            };
            File.WriteAllText(Path.Combine(dir, "relay-plugin-grant.json"), JsonSerializer.Serialize(policy));
        }

        WritePolicy(new[] { "media", "input", "clipboard" });
        long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        string challenge = RelayPluginGrant.NewChallenge();
        check(challenge.Length == 43, "插件短期授权生成 32 字节 Base64Url 随机挑战");

        // 1. 合法凭证取 token.scopes ∩ 本地 controller.allow 交集（power 超出本地上限被裁剪）
        string validToken = SignPluginGrant(key1, controllerId, hostId, challenge, new[] { "media", "input", "power" }, now, now + 25);
        RemoteAccess? granted = RemoteAccessPolicy.Authenticate(dir, new RemoteRequest
        {
            Type = "session.authenticate",
            Protocol = 2,
            Kind = "relay.grant",
            Token = validToken
        }, loopback: true, bearer: false, checkAccount: _ => true, relayChallenge: challenge);
        check(granted != null && granted.Has("media") && granted.Has("input") && !granted.Has("power") && !granted.Has("clipboard"),
            "Relay 插件凭证验签通过并严格取 token 与宿主本地白名单交集");
        check(granted!.Current(dir), "有效 Relay 插件凭证在本地白名单未变时保持有效");

        // 2. 公钥轮换窗口：第二枚公钥签发同样通过
        string rotatedToken = SignPluginGrant(key2, controllerId, hostId, challenge, new[] { "media" }, now, now + 25);
        RemoteAccess? rotated = RemoteAccessPolicy.Authenticate(dir, new RemoteRequest
        {
            Type = "session.authenticate",
            Protocol = 2,
            Kind = "relay.grant",
            Token = rotatedToken
        }, loopback: false, bearer: false, checkAccount: _ => false, relayChallenge: challenge);
        check(rotated != null && rotated.Has("media") && !rotated.Has("input"), "Relay 双公钥轮换窗口支持新旧两枚公钥验签");

        // 3. 安全隔离边界：即使 loopback=true、bearer=true、account=true，失败的 relay.grant 绝不回退免认证！
        string rogueToken = SignPluginGrant(rogueKey, controllerId, hostId, challenge, new[] { "media" }, now, now + 25);
        string wrongChallengeToken = SignPluginGrant(key1, controllerId, hostId, RelayPluginGrant.NewChallenge(), new[] { "media" }, now, now + 25);
        string wrongAudToken = SignPluginGrant(key1, controllerId, otherId, challenge, new[] { "media" }, now, now + 25);
        string expiredToken = SignPluginGrant(key1, controllerId, hostId, challenge, new[] { "media" }, now - 40, now - 10);
        string unlistedToken = SignPluginGrant(key1, otherId, hostId, challenge, new[] { "media" }, now, now + 25);
        string emptyIntersectionToken = SignPluginGrant(key1, controllerId, hostId, challenge, new[] { "power" }, now, now + 25);
        string wrongTypToken = SignPluginGrant(key1, controllerId, hostId, challenge, new[] { "media" }, now, now + 25, typ: "aasc-original-grant-v1", scope: "original.control");

        foreach (var (badToken, desc) in new[]
        {
            (rogueToken, "未知私钥签名"),
            (wrongChallengeToken, "挑战不匹配"),
            (wrongAudToken, "目标宿主不匹配"),
            (expiredToken, "过期凭证"),
            (unlistedToken, "未在宿主白名单登记的控制端"),
            (emptyIntersectionToken, "权限交集为空"),
            (wrongTypToken, "原协议用途凭证混用于插件会话")
        })
        {
            RemoteAccess? denied = RemoteAccessPolicy.Authenticate(dir, new RemoteRequest
            {
                Type = "session.authenticate",
                Protocol = 2,
                Kind = "relay.grant",
                Token = badToken
            }, loopback: true, bearer: true, checkAccount: _ => true, relayChallenge: challenge);
            check(denied == null, "安全隔离拒绝非法 relay.grant 且不回退回环/令牌/账号：" + desc);
        }

        // 4. 发起 session.challenge 后若试图改发普通回环/令牌认证，仍必须拒绝
        RemoteAccess? downgradeAttempt = RemoteAccessPolicy.Authenticate(dir, new RemoteRequest
        {
            Type = "session.authenticate",
            Protocol = 2,
            Token = ""
        }, loopback: true, bearer: true, checkAccount: _ => true, relayChallenge: challenge);
        check(downgradeAttempt == null, "发起 session.challenge 后禁止降级回退回环或管理令牌");

        // 5. 本地降级白名单立即使已颁发的 RemoteAccess.Current 失效
        WritePolicy(new[] { "media" });
        check(!granted.Current(dir), "宿主本地撤销 input 权限后活动 Relay 会话立即失效");

        // 6. WebRTC DataChannel 控制通道权限与单调指针序号校验
        check(RemoteGamepadPlugin.IsControlChannelAllowed(new RemoteRequest { Type = "input.send", Kind = "KeyDown", Code = 65 }, granted),
            "DataChannel 允许具备 input 权限的按键消息");
        check(RemoteGamepadPlugin.IsControlChannelAllowed(new RemoteRequest { Type = "input.release" }, rotated!),
            "DataChannel 允许无条件释放输入");
        check(!RemoteGamepadPlugin.IsControlChannelAllowed(new RemoteRequest { Type = "input.send", Kind = "KeyDown", Code = 65 }, rotated!),
            "DataChannel 拒绝仅查看（无 input 权限）会话的输入");
        foreach (string forbiddenType in new[] { "config.set", "file.read", "file.write", "power.sleep", "security.lock", "rtc.offer", "session.authenticate" })
        {
            check(!RemoteGamepadPlugin.IsControlChannelAllowed(new RemoteRequest { Type = forbiddenType }, RemoteAccess.Administrator),
                "DataChannel 即使对管理员也拒绝非输入管理命令：" + forbiddenType);
        }
        check(!RemoteGamepadPlugin.IsControlChannelAllowed(new RemoteRequest { Type = "input.send", Kind = "TextInput", Data = new string('x', 4097) }, granted),
            "DataChannel 拒绝超长文本输入");

        var gate = new RemoteGamepadPlugin.PointerSequenceGate();
        check(gate.Accept(new RemoteRequest { Type = "input.send", Kind = "MouseMove", Sequence = 10 }), "指针序号门控接受首个连续移动");
        check(!gate.Accept(new RemoteRequest { Type = "input.send", Kind = "MouseMove", Sequence = 9 }), "指针序号门控丢弃乱序旧移动");
        check(!gate.Accept(new RemoteRequest { Type = "input.send", Kind = "MouseAbs", Sequence = 10 }), "指针序号门控丢弃重复序号移动");
        check(gate.Accept(new RemoteRequest { Type = "input.send", Kind = "MouseAbs", Sequence = 11 }), "指针序号门控接受递增序号移动");
        check(gate.Accept(new RemoteRequest { Type = "input.send", Kind = "KeyUp", Code = 65, Sequence = 1 }), "指针序号门控绝不丢弃离散按键抬起事件");

        // 7. Phase 4A 动态同账号信任模式（无静态 relay-plugin-grant.json，复用 original-gateway.json 的 controllerFingerprints="relay"）
        string dynamicDir = Path.Combine(root, "relay-plugin-dynamic");
        Directory.CreateDirectory(dynamicDir);
        string watchFile = Path.Combine(dynamicDir, "watch.json");
        File.WriteAllText(watchFile, "{}");
        void WriteDynamicGateway(bool enabled, string pins = "relay")
        {
            var gw = new
            {
                enabled,
                listenAddress = "127.0.0.1",
                port = 38961,
                controllerFingerprints = pins,
                relayGrantPublicKeyFile = keyFile,
                relayWatchFile = watchFile,
                hostDeviceId = hostId
            };
            File.WriteAllText(Path.Combine(dynamicDir, "original-gateway.json"), JsonSerializer.Serialize(gw));
        }

        WriteDynamicGateway(enabled: true);
        string dynChallenge = RelayPluginGrant.NewChallenge();
        string dynToken = SignPluginGrant(key1, controllerId, hostId, dynChallenge,
            new[] { "media", "input", "clipboard", "telemetry", "files.read", "files.write" }, now, now + 25);
        RemoteAccess? dynGranted = RemoteAccessPolicy.Authenticate(dynamicDir, new RemoteRequest
        {
            Type = "session.authenticate",
            Protocol = 2,
            Kind = "relay.grant",
            Token = dynToken
        }, loopback: false, bearer: false, checkAccount: _ => false, relayChallenge: dynChallenge, requireRelayGrant: true);
        check(dynGranted != null && dynGranted.DynamicRelayGrant && dynGranted.Has("input") && dynGranted.Has("clipboard") &&
              dynGranted.Delegated("files.read") && dynGranted.Delegated("files.write"),
            "动态同账号信任模式接受 Relay 签发的插件凭证并授予输入/剪贴板/文件权限");
        check(dynGranted != null && dynGranted.Profile != null && dynGranted.Profile.ExpiresAt > now + 3600 &&
              !dynGranted.Profile.Id.Contains(':'),
            "动态模式会话有效期与外层隧道对齐且文件隔离目录 ID 不含非法字符");
        check(dynGranted != null && dynGranted.Allows(new RemoteRequest { Type = "config.set", Scope = "input.pointerMode" }),
            "具备 input 权限的公网辅助插件会话允许切换绝对指针模式");
        check(dynGranted != null && dynGranted.Current(dynamicDir), "动态网关启用期间插件会话保持有效");

        // 动态模式下的文件传输会话构造不因 Relay 授权的 TokenHash / Id 崩溃
        using (var dynFiles = new FileTransferSession(dynamicDir, dynGranted!))
        {
            var listReply = dynFiles.Execute(new RemoteRequest { Type = "file.list", Id = "file-phase4a-list" }, busy: false);
            check(listReply.Type == "file.result", "Relay 动态授权会话可正常初始化并执行 file.list");
        }

        // requireRelayGrant=true 强制拦截回环/管理令牌/账号免认证绕过
        RemoteAccess? bypassAttempt = RemoteAccessPolicy.Authenticate(dynamicDir, new RemoteRequest
        {
            Type = "session.authenticate",
            Protocol = 2,
            Token = ""
        }, loopback: true, bearer: true, checkAccount: _ => true, relayChallenge: null, requireRelayGrant: true);
        check(bypassAttempt == null, "专用隧道端口 requireRelayGrant=true 严禁回环/令牌/账号免认证绕过");

        // 网关关闭或切回非 relay 模式后，活动动态插件会话立即失效
        WriteDynamicGateway(enabled: false);
        check(!dynGranted!.Current(dynamicDir), "关闭 original-gateway.json 后动态插件会话立即失效");
        WriteDynamicGateway(enabled: true, pins: controllerId);
        check(!dynGranted.Current(dynamicDir), "网关退出动态 relay 模式后未登记的动态插件会话立即失效");
    }
}
