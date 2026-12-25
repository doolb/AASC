using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.Versioning;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using SshSession.Client.ConsoleUi;
using SshSession.Client.Transport;
using SshSession.Server.Config;
using SshSession.Server.Security;
using SshSession.Server.Transport;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;
using SshSession.SshAdapter;
using SshSession.Tests.TestHelpers;

namespace SshSession.Tests
{
    /// <summary>
    /// ssh-session 自动化测试运行器（.NET Framework 4.0，全离线假 SSH 适配器 + TLS 1.2 环回测试）。
    /// 覆盖全部 11 类需求必测项，不连接任何外部未知网络地址。
    /// </summary>
    public static class Program
    {
        private const string TestClientId = "cli-tester";
        private const string TestToken = "super-secret-control-token-2026";
        private const string ValidFingerprint = "SHA256:1234567890abcdef1234567890abcdef1234567890A";
        private static EphemeralTestCertificate _sharedTestCert;

        public static int Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            string testTempRoot = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "_test_tmp");
            if (!Directory.Exists(testTempRoot))
            {
                Directory.CreateDirectory(testTempRoot);
            }
            Environment.SetEnvironmentVariable("SSHLD_TEMP_DIR", testTempRoot);

            KeyValuePair<string, Action>[] suites = new KeyValuePair<string, Action>[]
            {
                new KeyValuePair<string, Action>("01. 协议帧编解码测试（大端长度/分片/粘包/超长拦截）", Test01_FrameCodec),
                new KeyValuePair<string, Action>("02. JSON 消息与防重放时间窗校验测试", Test02_EnvelopeValidation),
                new KeyValuePair<string, Action>("03. requestId 重复请求幂等去重测试", Test03_RequestIdDeduplication),
                new KeyValuePair<string, Action>("04. 未授权 targetId、防 SSRF、防任意主机与禁止明文降级测试", Test04_UnauthorizedTargetAndSecurity),
                new KeyValuePair<string, Action>("05. 未知主机指纹拒绝与系统 ssh 命令行参数安全测试", Test05_HostKeyVerificationAndCliSafety),
                new KeyValuePair<string, Action>("06. 输出分块、streamId、sequence、isFinal 与 UTF-8 边界测试", Test06_OutputChunkingAndSequence),
                new KeyValuePair<string, Action>("07. 背压保护与最大帧大小限制测试", Test07_BackpressureAndMaxFrameSize),
                new KeyValuePair<string, Action>("08. 命令超时、显式取消、非零退出码与结构化参数防注入测试", Test08_ExecTimeoutCancelAndEscaping),
                new KeyValuePair<string, Action>("09. 控制端断开与心跳超时后的 SSH 会话清理测试", Test09_DisconnectAndHeartbeatCleanup),
                new KeyValuePair<string, Action>("10. 日志脱敏与 DPAPI / 显式开发模式凭据测试", Test10_LogRedactionAndCredentialStore),
                new KeyValuePair<string, Action>("11. .NET Framework 4.0 目标校验与 Sshl.App 依赖隔离测试", Test11_Net40AndAssemblyIsolation),
                new KeyValuePair<string, Action>("12. 本机极简模式前置登录门禁、DPAPI 免登连接与类 ssh 参数测试", Test12_QuickStartPreLoginAndSshLikeCli),
                new KeyValuePair<string, Action>("13. 原始终端 VT 透传与 OpenSSH 风格转义序列测试", Test13_RawTerminalEscapeFilter)
            };

            int passed = 0;
            int failed = 0;

            try
            {
                _sharedTestCert = SelfSignedCertFactory.CreateTemporaryTlsServerCert("127.0.0.1");

                for (int i = 0; i < suites.Length; i++)
                {
                    KeyValuePair<string, Action> suite = suites[i];
                    Stopwatch sw = Stopwatch.StartNew();
                    try
                    {
                        suite.Value();
                        sw.Stop();
                        passed++;
                        Console.WriteLine("[PASS] " + suite.Key + " (" + sw.ElapsedMilliseconds + "ms)");
                    }
                    catch (Exception ex)
                    {
                        sw.Stop();
                        failed++;
                        Console.Error.WriteLine("[FAIL] " + suite.Key + " (" + sw.ElapsedMilliseconds + "ms)");
                        Console.Error.WriteLine("       " + ex.ToString());
                    }
                }
            }
            catch (Exception fatalEx)
            {
                Console.Error.WriteLine("[FATAL] 测试初始化失败: " + fatalEx.GetType().FullName + ": " + fatalEx.Message);
                return 2;
            }
            finally
            {
                if (_sharedTestCert != null)
                {
                    _sharedTestCert.Dispose();
                    _sharedTestCert = null;
                }
                try { if (Directory.Exists(testTempRoot)) Directory.Delete(testTempRoot, true); } catch { }
            }

            Console.WriteLine();
            Console.WriteLine("测试汇总: 通过 " + passed + " / " + suites.Length + "，失败 " + failed);
            return failed == 0 ? 0 : 1;
        }

        private static void Test01_FrameCodec()
        {
            Dictionary<string, object> p1 = new Dictionary<string, object>(StringComparer.Ordinal);
            p1["msg"] = "你好，SSH 会话管理！";
            ControlEnvelope e1 = ControlEnvelope.CreateRequest(MessageTypes.Hello, p1, "req-frame-1");

            Dictionary<string, object> p2 = new Dictionary<string, object>(StringComparer.Ordinal);
            p2["seq"] = 42L;
            ControlEnvelope e2 = ControlEnvelope.CreateRequest(MessageTypes.Heartbeat, p2, "req-frame-2");

            byte[] f1 = FrameCodec.EncodeFrame(e1, 4096);
            byte[] f2 = FrameCodec.EncodeFrame(e2, 4096);

            // 验证网络字节序（大端）4 字节长度头
            int expectedLen1 = f1.Length - 4;
            int bigEndianLen = (f1[0] << 24) | (f1[1] << 16) | (f1[2] << 8) | f1[3];
            AssertEqual(expectedLen1, bigEndianLen, "4 字节长度前缀必须为大端网络字节序");

            // 粘包 + 单字节半包分段读取验证
            byte[] combined = new byte[f1.Length + f2.Length];
            Buffer.BlockCopy(f1, 0, combined, 0, f1.Length);
            Buffer.BlockCopy(f2, 0, combined, f1.Length, f2.Length);

            using (ChunkedReadMemoryStream partialStream = new ChunkedReadMemoryStream(combined, 1))
            {
                ControlEnvelope r1 = FrameCodec.ReadFrame(partialStream, 4096, true, 300, CancellationToken.None);
                ControlEnvelope r2 = FrameCodec.ReadFrame(partialStream, 4096, true, 300, CancellationToken.None);
                ControlEnvelope eof = FrameCodec.ReadFrame(partialStream, 4096, true, 300, CancellationToken.None);

                AssertNotNull(r1, "第一帧应成功解码");
                AssertEqual("你好，SSH 会话管理！", (string)r1.Payload["msg"], "UTF-8 中文应无损还原");
                AssertNotNull(r2, "粘包第二帧应成功解码");
                AssertEqual("req-frame-2", r2.RequestId, "第二帧 requestId 应匹配");
                AssertTrue(eof == null, "干净 EOF 应返回 null");
            }

            // 超大帧长度头必须在分配前即拦截
            byte[] hugeHeader = new byte[] { 0x00, 0x10, 0x00, 0x00 }; // 1 MiB > 1024
            using (MemoryStream ms = new MemoryStream(hugeHeader))
            {
                ProtocolException ex = AssertThrows<ProtocolException>(delegate
                {
                    FrameCodec.ReadFrame(ms, 1024, false, 300, CancellationToken.None);
                }, "超大帧必须抛出 ProtocolException");
                AssertEqual(ErrorCodes.FrameTooLarge, ex.ErrorCode, "超大帧错误码应为 FRAME_TOO_LARGE");
            }

            // 零长度帧拦截
            using (MemoryStream ms = new MemoryStream(new byte[] { 0, 0, 0, 0 }))
            {
                AssertThrows<ProtocolException>(delegate
                {
                    FrameCodec.ReadFrame(ms, 1024, false, 300, CancellationToken.None);
                }, "零长度帧必须被拒绝");
            }

            // 截断正文拦截
            byte[] truncated = new byte[f1.Length - 5];
            Buffer.BlockCopy(f1, 0, truncated, 0, truncated.Length);
            using (MemoryStream ms = new MemoryStream(truncated))
            {
                ProtocolException ex = AssertThrows<ProtocolException>(delegate
                {
                    FrameCodec.ReadFrame(ms, 4096, false, 300, CancellationToken.None);
                }, "截断帧必须报错");
                AssertEqual(ErrorCodes.InvalidFrame, ex.ErrorCode, "截断帧错误码应为 INVALID_FRAME");
            }
        }

        private static void Test02_EnvelopeValidation()
        {
            DateTime now = new DateTime(2026, 12, 25, 3, 0, 0, DateTimeKind.Utc);

            // 非法 JSON
            ProtocolException badJson = AssertThrows<ProtocolException>(delegate
            {
                StrictJsonCodec.DeserializeAndValidateEnvelope("{not-json", 4096, 16, true, now, 300);
            }, "非法 JSON 应拒绝");
            AssertEqual(ErrorCodes.InvalidJson, badJson.ErrorCode, "错误码应为 INVALID_JSON");

            // 缺少必填字段 requestId
            string missingReqId = "{\"type\":\"heartbeat\",\"version\":\"1.0\",\"kind\":\"request\",\"timestamp\":\"2026-12-25T03:00:00.000Z\",\"payload\":{}}";
            ProtocolException missingEx = AssertThrows<ProtocolException>(delegate
            {
                StrictJsonCodec.DeserializeAndValidateEnvelope(missingReqId, 4096, 16, true, now, 300);
            }, "缺少 requestId 应拒绝");
            AssertEqual(ErrorCodes.InvalidMessage, missingEx.ErrorCode, "缺少字段错误码应为 INVALID_MESSAGE");

            // 未知消息类型
            string unknownType = "{\"type\":\"sftp.upload\",\"version\":\"1.0\",\"kind\":\"request\",\"requestId\":\"r1\",\"timestamp\":\"2026-12-25T03:00:00.000Z\",\"payload\":{}}";
            ProtocolException typeEx = AssertThrows<ProtocolException>(delegate
            {
                StrictJsonCodec.DeserializeAndValidateEnvelope(unknownType, 4096, 16, true, now, 300);
            }, "未知消息类型（含首版禁用 SFTP）应拒绝");
            AssertEqual(ErrorCodes.UnsupportedMessageType, typeEx.ErrorCode, "错误码应为 UNSUPPORTED_MESSAGE_TYPE");

            // 不支持的协议版本
            string badVer = "{\"type\":\"session.list\",\"version\":\"9.9\",\"kind\":\"request\",\"requestId\":\"r2\",\"timestamp\":\"2026-12-25T03:00:00.000Z\",\"payload\":{}}";
            ProtocolException verEx = AssertThrows<ProtocolException>(delegate
            {
                StrictJsonCodec.DeserializeAndValidateEnvelope(badVer, 4096, 16, true, now, 300);
            }, "非 1.0 版本应拒绝");
            AssertEqual(ErrorCodes.UnsupportedVersion, verEx.ErrorCode, "错误码应为 UNSUPPORTED_VERSION");

            // 超出防重放时间窗口（早于 10 分钟）
            string staleTs = "{\"type\":\"heartbeat\",\"version\":\"1.0\",\"kind\":\"request\",\"requestId\":\"r3\",\"timestamp\":\"2026-12-25T02:40:00.000Z\",\"payload\":{}}";
            AssertThrows<ProtocolException>(delegate
            {
                StrictJsonCodec.DeserializeAndValidateEnvelope(staleTs, 4096, 16, true, now, 300);
            }, "超时间窗重放报文应拒绝");

            // 超深度嵌套 JSON
            StringBuilder deep = new StringBuilder();
            for (int i = 0; i < 30; i++) deep.Append("{\"a\":");
            deep.Append("1");
            for (int i = 0; i < 30; i++) deep.Append("}");
            AssertThrows<ProtocolException>(delegate
            {
                StrictJsonCodec.DeserializeDictionary(deep.ToString(), 4096, 16);
            }, "超深度 JSON 应拒绝");
        }

        private static void Test03_RequestIdDeduplication()
        {
            using (TestHarness harness = new TestHarness(null, null, null))
            using (ControlClient client = harness.ConnectAndAuthenticate())
            {
                string openReqId = "idem-open-001";
                ControlEnvelope r1 = client.OpenSession("app-srv", SessionModes.Exec, 80, 24, openReqId, 5000);
                ControlEnvelope r2 = client.OpenSession("app-srv", SessionModes.Exec, 80, 24, openReqId, 5000);

                AssertEqual(MessageTypes.SessionOpen, r1.Type, "首次打开应成功");
                AssertEqual(MessageTypes.SessionOpen, r2.Type, "重复打开应返回缓存响应");
                string sid1 = PayloadHelper.GetRequiredString(r1.Payload, "sessionId", 64);
                string sid2 = PayloadHelper.GetRequiredString(r2.Payload, "sessionId", 64);
                AssertEqual(sid1, sid2, "重复 requestId 必须返回同一个 sessionId");
                AssertEqual(1, harness.Adapter.ConnectCount, "重复 requestId 严禁重复建立 SSH 会话");

                string execReqId = "idem-exec-001";
                ControlEnvelope er1 = client.ExecuteStructured(sid1, "uname", new string[] { "-a" }, null, 5000, execReqId, 8000);
                ControlEnvelope er2 = client.ExecuteStructured(sid1, "uname", new string[] { "-a" }, null, 5000, execReqId, 8000);

                AssertEqual(MessageTypes.ExecResult, er1.Type, "首次 exec 应成功");
                AssertEqual(MessageTypes.ExecResult, er2.Type, "重复 exec 应返回缓存结果");
                AssertEqual(1, harness.Adapter.ExecCount, "重复 requestId 严禁重复执行远程命令");
            }
        }

        private static void Test04_UnauthorizedTargetAndSecurity()
        {
            using (TestHarness harness = new TestHarness(delegate(ServerConfig cfg)
            {
                TargetConfig ssrfTarget = new TargetConfig();
                ssrfTarget.TargetId = "ssrf-meta";
                ssrfTarget.DisplayName = "Metadata";
                ssrfTarget.Host = "169.254.169.254";
                ssrfTarget.Port = 22;
                ssrfTarget.Username = "ops";
                ssrfTarget.CredentialRef = "dev:test-key";
                ssrfTarget.ExpectedHostKeySha256 = ValidFingerprint;
                cfg.Targets.Add(ssrfTarget);

                cfg.Principals[0].AllowedTargets.Add("ssrf-meta");
            }, null, null))
            {
                // 1. 禁止明文降级：直接发未加密明文帧必须被 TLS 1.2 服务端断开拒收
                using (TcpClient plainTcp = new TcpClient("127.0.0.1", harness.Server.ListeningPort))
                {
                    plainTcp.ReceiveTimeout = 2000;
                    NetworkStream ns = plainTcp.GetStream();
                    byte[] plainFrame = FrameCodec.EncodeFrame(
                        ControlEnvelope.CreateRequest(MessageTypes.Hello, new Dictionary<string, object>(), "plain-1"),
                        4096);
                    ns.Write(plainFrame, 0, plainFrame.Length);
                    ns.Flush();

                    byte[] respBuf = new byte[128];
                    bool rejected = false;
                    try
                    {
                        int n = ns.Read(respBuf, 0, respBuf.Length);
                        // TLS 服务端可能返回 TLS Alert (0x15 ...) 或直接 EOF (n==0)，绝不能返回明文 JSON 协议帧
                        rejected = (n == 0) || (respBuf[0] == 0x15);
                    }
                    catch (IOException)
                    {
                        rejected = true;
                    }
                    AssertTrue(rejected, "明文 TCP 连接必须被 TLS 1.2 服务端拒绝，不得明文降级");
                }

                // 2. 未鉴权直接调用 session.list 必须返回 UNAUTHORIZED
                using (ControlClient unauthClient = harness.ConnectOnly())
                {
                    unauthClient.Hello("sshl-unauth", 5000);
                    ControlEnvelope listBeforeAuth = unauthClient.ListSessions(5000);
                    AssertEqual(MessageTypes.Error, listBeforeAuth.Type, "未鉴权调用必须报错");
                    AssertEqual(ErrorCodes.Unauthorized, (string)listBeforeAuth.Payload["code"], "错误码应为 UNAUTHORIZED");
                }

                // 3. 鉴权后测试未登记 targetId、ACL 越权 targetId、注入 host 字段、防 SSRF 拦截
                using (ControlClient client = harness.ConnectAndAuthenticate())
                {
                    ControlEnvelope unknownResp = client.OpenSession("no-such-host", SessionModes.Shell, 80, 24, null, 5000);
                    AssertEqual(ErrorCodes.TargetNotFound, (string)unknownResp.Payload["code"], "未登记目标应返回 TARGET_NOT_FOUND");

                    ControlEnvelope forbiddenResp = client.OpenSession("restricted-prod", SessionModes.Shell, 80, 24, null, 5000);
                    AssertEqual(ErrorCodes.Forbidden, (string)forbiddenResp.Payload["code"], "未授权目标应返回 FORBIDDEN");

                    // 试图传入任意远程主机地址字段必须拒绝
                    Dictionary<string, object> badOpenPayload = new Dictionary<string, object>(StringComparer.Ordinal);
                    badOpenPayload["targetId"] = "app-srv";
                    badOpenPayload["host"] = "evil.example.com";
                    badOpenPayload["mode"] = SessionModes.Shell;
                    ControlEnvelope hostInjectResp = client.SendRequest(MessageTypes.SessionOpen, badOpenPayload, null, 5000);
                    AssertEqual(ErrorCodes.InvalidArgument, (string)hostInjectResp.Payload["code"], "禁止客户端传入 host 字段");

                    // 云元数据 169.254.169.254 必须被防 SSRF 策略拦截
                    ControlEnvelope ssrfResp = client.OpenSession("ssrf-meta", SessionModes.Shell, 80, 24, null, 5000);
                    AssertEqual(ErrorCodes.Forbidden, (string)ssrfResp.Payload["code"], "云元数据网段必须被防 SSRF 策略拦截");
                    AssertEqual(0, harness.Adapter.ConnectCount, "以上所有拒绝路径都不应触发 SSH 连接");
                }
            }
        }

        private static void Test05_HostKeyVerificationAndCliSafety()
        {
            string tempKnownHosts = Path.Combine(HostKeyVerifier.ResolveTempDirectory(null), "sshld-test-kh-" + Guid.NewGuid().ToString("N"));
            byte[] fakeKeyBlob = Encoding.UTF8.GetBytes("ssh-ed25519-test-public-key-blob-2026");
            string fakeKeyB64 = Convert.ToBase64String(fakeKeyBlob);
            string expectedFp = CryptoHelper.ComputeOpenSshSha256Fingerprint(fakeKeyBlob);

            try
            {
                // 1. 缺失 known_hosts 文件必须拒绝
                AssertThrows<HostKeyMismatchException>(delegate
                {
                    HostKeyVerifier.VerifyAndCreatePinnedKnownHosts("10.0.0.10", 22, tempKnownHosts + ".missing", expectedFp);
                }, "缺失 known_hosts 必须拒绝");

                File.WriteAllLines(tempKnownHosts, new string[]
                {
                    "# 审批通过的主机公钥",
                    "[10.0.0.10]:2222 ssh-ed25519 " + fakeKeyB64 + " test-host"
                });

                // 2. 未知主机必须拒绝
                AssertThrows<HostKeyMismatchException>(delegate
                {
                    HostKeyVerifier.VerifyAndCreatePinnedKnownHosts("10.0.0.99", 22, tempKnownHosts, expectedFp);
                }, "未在 known_hosts 登记的主机必须拒绝");

                // 3. 指纹不匹配必须拒绝
                AssertThrows<HostKeyMismatchException>(delegate
                {
                    HostKeyVerifier.VerifyAndCreatePinnedKnownHosts("10.0.0.10", 2222, tempKnownHosts, "SHA256:WRONGWRONGWRONGWRONGWRONGWRONGWRONGWRONGW");
                }, "指纹不匹配必须拒绝");

                // 4. 正确匹配生成隔离临时文件并在 Dispose 后自动删除
                string tempPinnedPath;
                using (PinnedKnownHostsFile pinned = HostKeyVerifier.VerifyAndCreatePinnedKnownHosts("10.0.0.10", 2222, tempKnownHosts, expectedFp))
                {
                    tempPinnedPath = pinned.FilePath;
                    AssertTrue(File.Exists(tempPinnedPath), "隔离 known_hosts 临时文件应存在");
                    AssertEqual(expectedFp, pinned.VerifiedFingerprint, "返回指纹应精确匹配");

                    // 校验系统 ssh CLI 参数构造：必须包含 StrictHostKeyChecking=yes / GlobalKnownHostsFile=none / --，且绝不含密码
                    SshConnectRequest req = new SshConnectRequest();
                    req.Host = "10.0.0.10";
                    req.Port = 2222;
                    req.Username = "opsuser";
                    List<string> cliArgs = Win32ArgvFormatter.BuildSshArguments(req, tempPinnedPath, @"C:\keys\id_ed25519", false, false, false, "'uname' '-a'");
                    string joined = Win32ArgvFormatter.Join(cliArgs);
                    AssertTrue(joined.IndexOf("StrictHostKeyChecking=yes", StringComparison.Ordinal) >= 0, "必须启用 StrictHostKeyChecking=yes");
                    AssertTrue(joined.IndexOf("GlobalKnownHostsFile=none", StringComparison.Ordinal) >= 0, "必须禁用全局 known_hosts");
                    AssertTrue(joined.IndexOf("BatchMode=yes", StringComparison.Ordinal) >= 0, "公钥模式必须启用 BatchMode=yes");
                    AssertTrue(joined.IndexOf(" -- opsuser@10.0.0.10 ", StringComparison.Ordinal) >= 0, "目标前必须包含 '--' 选项终止符");
                }
                AssertTrue(!File.Exists(tempPinnedPath), "隔离 known_hosts 临时文件释放后必须删除");

                // 5. 拒绝前导 '-' 选项注入
                AssertThrows<ArgumentException>(delegate
                {
                    HostKeyVerifier.ValidateHostAndPort("-oProxyCommand=calc", 22);
                }, "前导 '-' 主机名必须拒绝");
                AssertThrows<ArgumentException>(delegate
                {
                    Win32ArgvFormatter.ValidateUsername("-oPermitLocalCommand=yes");
                }, "前导 '-' 用户名必须拒绝");

                // 6. 端到端 TLS 控制协议下主机指纹不匹配返回 HOST_KEY_MISMATCH
                using (TestHarness harness = new TestHarness(null, null, null))
                {
                    harness.Adapter.SimulatedRemoteHostKeySha256 = "SHA256:MISMATCHEDHOSTKEYFINGERPRINT123456789012345";
                    using (ControlClient client = harness.ConnectAndAuthenticate())
                    {
                        ControlEnvelope resp = client.OpenSession("app-srv", SessionModes.Shell, 80, 24, null, 5000);
                        AssertEqual(MessageTypes.Error, resp.Type, "指纹不匹配应返回错误");
                        AssertEqual(ErrorCodes.HostKeyMismatch, (string)resp.Payload["code"], "错误码应为 HOST_KEY_MISMATCH");
                    }
                }

                // 7. 确认本机系统 ssh.exe 可被 CliSshAdapter 解析（仅离线检测路径，不连接外部主机）
                string systemSsh = CliSshAdapter.ResolveSshExecutablePath(null);
                AssertTrue(File.Exists(systemSsh), "本机系统 ssh.exe 路径应存在");
            }
            finally
            {
                NativeProcessSupport.SecureDeleteFile(tempKnownHosts);
            }
        }

        private static void Test06_OutputChunkingAndSequence()
        {
            FakeSshSessionHandle capturedHandle = null;
            using (TestHarness harness = new TestHarness(delegate(ServerConfig cfg)
            {
                cfg.Limits.MaxChunkBytes = 32;
            }, null, null))
            {
                harness.Adapter.EchoShellInput = false;
                harness.Adapter.OnHandleCreated = delegate(FakeSshSessionHandle h) { capturedHandle = h; };

                using (ControlClient client = harness.ConnectAndAuthenticate())
                using (ManualResetEventSlim finalReceived = new ManualResetEventSlim(false))
                {
                    List<ControlEnvelope> chunks = new List<ControlEnvelope>();
                    int seqGaps = 0;

                    client.SequenceGapDetected += delegate { Interlocked.Increment(ref seqGaps); };
                    client.ShellDataReceived += delegate(ControlEnvelope env)
                    {
                        lock (chunks)
                        {
                            chunks.Add(env);
                        }
                        if (PayloadHelper.GetOptionalBool(env.Payload, "isFinal", false))
                        {
                            finalReceived.Set();
                        }
                    };

                    ControlEnvelope openResp = client.OpenSession("app-srv", SessionModes.Shell, 100, 30, null, 5000);
                    string sid = PayloadHelper.GetRequiredString(openResp.Payload, "sessionId", 64);
                    string expectedStreamId = PayloadHelper.GetRequiredString(openResp.Payload, "streamId", 64);
                    AssertNotNull(capturedHandle, "FakeSshSessionHandle 应已创建");

                    // 验证 shell.write 与 shell.resize
                    ControlEnvelope writeResp = client.WriteShell(sid, "ls -la\n", null, 5000);
                    AssertEqual(MessageTypes.ShellWrite, writeResp.Type, "shell.write 应成功");
                    ControlEnvelope resizeResp = client.ResizeShell(sid, 132, 42, 5000);
                    AssertEqual(MessageTypes.ShellResize, resizeResp.Type, "shell.resize 应成功");
                    AssertEqual(132, capturedHandle.LastResizeCols, "终端列数应同步到适配器");
                    AssertEqual(42, capturedHandle.LastResizeRows, "终端行数应同步到适配器");

                    // 推送包含大量多字节中文与 ASCII 的混合输出并触发 EOF
                    StringBuilder bigText = new StringBuilder();
                    for (int i = 0; i < 15; i++)
                    {
                        bigText.Append("中文测试行-").Append(i).Append("-ABCDEFG\n");
                    }
                    string expectedFull = bigText.ToString();
                    capturedHandle.PushShellOutput(expectedFull);
                    capturedHandle.SignalShellEof();

                    AssertTrue(finalReceived.Wait(5000), "应在超时内收到 isFinal=true 结束块");
                    AssertEqual(0, seqGaps, "不应出现任何 sequence 缺口");
                    AssertTrue(chunks.Count >= 4, "应按 MaxChunkBytes=32 拆分为多个分块");

                    StringBuilder reassembled = new StringBuilder();
                    for (int i = 0; i < chunks.Count; i++)
                    {
                        ControlEnvelope c = chunks[i];
                        AssertEqual(expectedStreamId, (string)c.Payload["streamId"], "所有分块 streamId 必须一致");
                        AssertEqual((long)(i + 1), PayloadHelper.GetOptionalLong(c.Payload, "sequence", -1), "sequence 必须从 1 严格连续递增");
                        string data = (string)c.Payload["data"];
                        AssertTrue(Encoding.UTF8.GetByteCount(data) <= 32, "单块字节数不得超过 MaxChunkBytes");
                        AssertTrue(data.IndexOf('\uFFFD') < 0, "分块切分不得截断 UTF-8 中文导致乱码");
                        reassembled.Append(data);

                        bool isLast = (i == chunks.Count - 1);
                        AssertEqual(isLast, PayloadHelper.GetOptionalBool(c.Payload, "isFinal", false), "仅最后一块 isFinal 为 true");
                    }

                    AssertEqual(expectedFull, reassembled.ToString(), "重组后的完整 UTF-8 输出必须与原始数据完全一致");
                }
            }
        }

        private static void Test07_BackpressureAndMaxFrameSize()
        {
            // 1. 背压保护测试：通过发送钩子阻塞 shell.data 发送模拟慢消费者，同时远端持续洪泛输出
            FakeSshSessionHandle floodHandle = null;
            using (ManualResetEventSlim holdSend = new ManualResetEventSlim(false))
            using (TestHarness harness = new TestHarness(
                delegate(ServerConfig cfg)
                {
                    cfg.Limits.MaxChunkBytes = 64;
                    cfg.Limits.MaxSessionQueueChunks = 3;
                    cfg.Limits.MaxSessionBufferBytes = 192;
                    cfg.Limits.BackpressureTimeoutMs = 200;
                },
                null,
                delegate(ControlEnvelope env)
                {
                    if (string.Equals(env.Type, MessageTypes.ShellData, StringComparison.Ordinal))
                    {
                        holdSend.Wait(2000);
                    }
                }))
            {
                harness.Adapter.OnHandleCreated = delegate(FakeSshSessionHandle h) { floodHandle = h; };

                using (ControlClient client = harness.ConnectAndAuthenticate())
                {
                    client.OpenSession("app-srv", SessionModes.Shell, 80, 24, null, 5000);
                    AssertNotNull(floodHandle, "应创建假会话句柄");

                    for (int i = 0; i < 40; i++)
                    {
                        floodHandle.PushShellOutput(new string('X', 60));
                    }

                    bool closedByBackpressure = WaitUntil(delegate
                    {
                        return harness.Server.Sessions.ActiveSessionCount == 0 && floodHandle.IsDisposed;
                    }, 4000);

                    holdSend.Set();
                    AssertTrue(closedByBackpressure, "队列持续满载超背压阈值后必须自动关闭并释放远程会话");
                    AssertTrue(harness.HasAuditContaining("session.backpressure_closed"), "审计日志应记录 session.backpressure_closed");
                }
            }

            // 2. 最大帧大小测试：超过 MaxFrameBytes 的请求帧必须被服务端拒收并断开
            using (TestHarness harness = new TestHarness(delegate(ServerConfig cfg)
            {
                cfg.Limits.MaxFrameBytes = 1024;
            }, null, null))
            using (ControlClient client = harness.ConnectAndAuthenticate())
            using (ManualResetEventSlim disconnected = new ManualResetEventSlim(false))
            {
                client.Disconnected += delegate { disconnected.Set(); };
                ControlEnvelope openResp = client.OpenSession("app-srv", SessionModes.Shell, 80, 24, null, 5000);
                string sid = PayloadHelper.GetRequiredString(openResp.Payload, "sessionId", 64);

                // 客户端本地编码保护应拦截超大帧
                AssertThrows<ProtocolException>(delegate
                {
                    client.WriteShell(sid, new string('A', 2048), null, 3000);
                }, "客户端编码层应拒绝超出协商 MaxFrameBytes 的帧");

                // 直接绕过客户端帧限制向服务端发送超长长度头，验证服务端强制断开
                using (TcpClient rawTcp = new TcpClient("127.0.0.1", harness.Server.ListeningPort))
                using (System.Net.Security.SslStream ssl = new System.Net.Security.SslStream(rawTcp.GetStream(), false, delegate { return true; }))
                {
                    ssl.AuthenticateAsClient("127.0.0.1", null, ProtocolConstants.Tls12Protocol, false);
                    byte[] oversizedHeader = new byte[4];
                    FrameCodec.WriteBigEndianInt32(oversizedHeader, 0, 2048);
                    ssl.Write(oversizedHeader, 0, 4);
                    ssl.Flush();

                    ControlEnvelope errResp = FrameCodec.ReadFrame(ssl, 4096, false, 300, CancellationToken.None);
                    AssertNotNull(errResp, "服务端应回发 FRAME_TOO_LARGE 错误帧");
                    AssertEqual(ErrorCodes.FrameTooLarge, (string)errResp.Payload["code"], "错误码应为 FRAME_TOO_LARGE");
                }
            }
        }

        private static void Test08_ExecTimeoutCancelAndEscaping()
        {
            // 1. 结构化参数安全转义与非法 program 拦截
            string safeCmd = PosixCommandFormatter.FormatStructured(
                "/usr/bin/grep",
                new string[] { "; rm -rf /", "$(whoami)", "`id`", "it's ok" },
                "/var/log/app",
                64,
                8192);
            AssertEqual("cd -- '/var/log/app' && '/usr/bin/grep' '; rm -rf /' '$(whoami)' '`id`' 'it'\\''s ok'", safeCmd, "POSIX 单引号安全转义结果必须精确防注入");

            AssertThrows<ProtocolException>(delegate
            {
                PosixCommandFormatter.FormatStructured("sh;cat", new string[0], null, 64, 8192);
            }, "含分号的 program 必须被拦截");

            AssertThrows<ProtocolException>(delegate
            {
                PosixCommandFormatter.FormatStructured("../bin/sh", new string[0], null, 64, 8192);
            }, "含路径穿越的 program 必须被拦截");

            // 2. 非零退出码 + 流式分块 stdout/stderr + 超时 + 显式取消测试
            using (TestHarness harness = new TestHarness(null, null, null))
            {
                harness.Adapter.ExecBehavior = delegate(string cmd, int maxOut, int maxChunk, SshOutputChunkCallback onChunk, CancellationToken ct)
                {
                    Stopwatch sw = Stopwatch.StartNew();
                    if (cmd.IndexOf("failcmd", StringComparison.Ordinal) >= 0)
                    {
                        onChunk(StreamChannels.Stdout, "line-1\n", 1);
                        onChunk(StreamChannels.Stderr, "err-detail\n", 2);
                        sw.Stop();
                        SshExecResult failRes = new SshExecResult();
                        failRes.ExitCode = 42;
                        failRes.LastSequence = 2;
                        failRes.DurationMs = sw.ElapsedMilliseconds;
                        return failRes;
                    }

                    // 慢命令：等待取消信号
                    ct.WaitHandle.WaitOne(10000);
                    sw.Stop();
                    SshExecResult cancelRes = new SshExecResult();
                    cancelRes.ExitCode = -1;
                    cancelRes.Cancelled = ct.IsCancellationRequested;
                    cancelRes.LastSequence = 0;
                    cancelRes.DurationMs = sw.ElapsedMilliseconds;
                    return cancelRes;
                };

                using (ControlClient client = harness.ConnectAndAuthenticate())
                {
                    List<ControlEnvelope> execChunks = new List<ControlEnvelope>();
                    client.ExecChunkReceived += delegate(ControlEnvelope env)
                    {
                        lock (execChunks) { execChunks.Add(env); }
                    };

                    ControlEnvelope openResp = client.OpenSession("app-srv", SessionModes.Exec, 80, 24, null, 5000);
                    string sid = PayloadHelper.GetRequiredString(openResp.Payload, "sessionId", 64);

                    // 非零退出码测试
                    ControlEnvelope failResp = client.ExecuteStructured(sid, "failcmd", new string[] { "--flag" }, null, 5000, null, 8000);
                    AssertEqual(MessageTypes.ExecResult, failResp.Type, "非零退出码仍应正常返回 exec.result");
                    AssertEqual(42, PayloadHelper.GetOptionalInt(failResp.Payload, "exitCode", 0, -100, 255), "应准确返回退出码 42");
                    AssertTrue(PayloadHelper.GetOptionalBool(failResp.Payload, "isFinal", false), "最终响应 isFinal 必须为 true");
                    AssertEqual(2, execChunks.Count, "应收到 stdout 与 stderr 两个分块事件");

                    // 超时中止测试
                    ControlEnvelope timeoutResp = client.ExecuteStructured(sid, "sleepcmd", new string[] { "60" }, null, 250, null, 5000);
                    AssertEqual(MessageTypes.ExecResult, timeoutResp.Type, "超时应返回 exec.result");
                    AssertTrue(PayloadHelper.GetOptionalBool(timeoutResp.Payload, "timedOut", false), "timedOut 必须为 true");

                    // 显式取消测试：执行长命令中途发送 session.close 立即中止
                    ControlEnvelope cancelResp = null;
                    Exception execEx = null;
                    Thread execThread = new Thread(new ThreadStart(delegate
                    {
                        try
                        {
                            cancelResp = client.ExecuteStructured(sid, "sleepcmd", new string[] { "60" }, null, 15000, null, 10000);
                        }
                        catch (Exception ex)
                        {
                            execEx = ex;
                        }
                    }));
                    execThread.IsBackground = true;
                    execThread.Start();

                    Thread.Sleep(150);
                    ControlEnvelope closeResp = client.CloseSession(sid, null, 5000);
                    AssertEqual(MessageTypes.SessionClose, closeResp.Type, "执行中关闭会话应立即被处理");

                    AssertTrue(execThread.Join(4000), "关闭会话后在途 exec 应迅速中止返回");
                    AssertTrue(execEx == null && cancelResp != null, "取消后的 exec 应返回取消终态");
                    AssertTrue(PayloadHelper.GetOptionalBool(cancelResp.Payload, "cancelled", false), "cancelled 必须为 true");
                }
            }
        }

        private static void Test09_DisconnectAndHeartbeatCleanup()
        {
            // 1. 控制端异常断开后全部远程 SSH 会话自动清理
            using (TestHarness harness = new TestHarness(null, null, null))
            {
                using (ControlClient client = harness.ConnectAndAuthenticate())
                {
                    client.OpenSession("app-srv", SessionModes.Shell, 80, 24, null, 5000);
                    client.OpenSession("app-srv", SessionModes.Exec, 80, 24, null, 5000);
                    AssertEqual(2, harness.Server.Sessions.ActiveSessionCount, "应有 2 个活动会话");
                }

                bool allCleaned = WaitUntil(delegate
                {
                    if (harness.Server.Sessions.ActiveSessionCount != 0) return false;
                    List<FakeSshSessionHandle> handles = harness.Adapter.CreatedHandles;
                    for (int i = 0; i < handles.Count; i++)
                    {
                        if (!handles[i].IsDisposed) return false;
                    }
                    return handles.Count == 2;
                }, 4000);
                AssertTrue(allCleaned, "控制端断开后必须释放全部远程 SSH 会话");
            }

            // 2. 心跳连续超时后服务端断开连接并清理远程 SSH 会话
            using (TestHarness harness = new TestHarness(delegate(ServerConfig cfg)
            {
                cfg.Limits.HeartbeatIntervalSeconds = 1;
                cfg.Limits.HeartbeatMissThreshold = 1;
                cfg.Limits.IdleTimeoutSeconds = 60;
            }, null, null))
            using (ControlClient client = harness.ConnectAndAuthenticate())
            {
                client.AutoReplyHeartbeat = false;
                client.OpenSession("app-srv", SessionModes.Shell, 80, 24, null, 5000);
                AssertEqual(1, harness.Server.Sessions.ActiveSessionCount, "心跳超时前应有 1 个活动会话");

                bool hbCleaned = WaitUntil(delegate
                {
                    return harness.Server.Sessions.ActiveSessionCount == 0 && !client.IsConnected;
                }, 6000);

                AssertTrue(hbCleaned, "心跳超时后服务端必须断开连接并清理全部 SSH 会话");
            }
        }

        private static void Test10_LogRedactionAndCredentialStore()
        {
            string secretPwd = "MySuperSecretPwd!9988";
            string secretToken = TestToken;
            string fakePem = "-----BEGIN OPENSSH PRIVATE KEY-----\nTOPSECRETKEYBODYLINE123456\n-----END OPENSSH PRIVATE KEY-----";
            string longSensitiveOut = "BEGIN_OUT_" + new string('Z', 600) + "_END_SECRET_TAIL";

            using (TestHarness harness = new TestHarness(null, null, null))
            {
                using (ControlClient client = harness.ConnectAndAuthenticate())
                {
                    client.OpenSession("app-srv", SessionModes.Shell, 80, 24, null, 5000);
                }

                // 主动喂入敏感字段和混合敏感文本，验证 LogRedactor 与 AuditLogger 严格脱敏
                Dictionary<string, object> dirtyFields = new Dictionary<string, object>(StringComparer.Ordinal);
                dirtyFields["password"] = secretPwd;
                dirtyFields["passphrase"] = "PassPhrase#77";
                dirtyFields["privateKey"] = fakePem;
                dirtyFields["token"] = secretToken;
                dirtyFields["message"] = "failed with password=" + secretPwd + " Authorization: Bearer abc.def.ghi " + fakePem;
                dirtyFields["summary"] = longSensitiveOut;
                harness.AuditLogger.Log("security.redaction_probe", dirtyFields);

                List<string> logs = harness.GetAuditLines();
                AssertTrue(logs.Count >= 3, "应生成多条审计日志");
                for (int i = 0; i < logs.Count; i++)
                {
                    string line = logs[i];
                    AssertTrue(line.IndexOf(secretPwd, StringComparison.Ordinal) < 0, "日志绝对不得包含明文密码");
                    AssertTrue(line.IndexOf("PassPhrase#77", StringComparison.Ordinal) < 0, "日志绝对不得包含私钥口令");
                    AssertTrue(line.IndexOf("TOPSECRETKEYBODYLINE123456", StringComparison.Ordinal) < 0, "日志绝对不得包含私钥内容");
                    AssertTrue(line.IndexOf(secretToken, StringComparison.Ordinal) < 0, "日志绝对不得包含认证令牌");
                    AssertTrue(line.IndexOf("abc.def.ghi", StringComparison.Ordinal) < 0, "日志绝对不得包含 Bearer 令牌");
                    AssertTrue(line.IndexOf("_END_SECRET_TAIL", StringComparison.Ordinal) < 0, "超长敏感输出必须被截断");
                }
            }

            // DPAPI 加密存储与解密闭环测试 + 禁止默认开启 dev: 模式
            string tempDir = Path.Combine(HostKeyVerifier.ResolveTempDirectory(null), "sshld-dpapi-test-" + Guid.NewGuid().ToString("N"));
            try
            {
                string dpapiFile = DpapiCredentialProvider.SaveEncryptedCredential(
                    tempDir,
                    "prod-key",
                    SshAuthTypes.Password,
                    null,
                    null,
                    null,
                    secretPwd);

                string rawDiskText = Encoding.UTF8.GetString(File.ReadAllBytes(dpapiFile));
                AssertTrue(rawDiskText.IndexOf(secretPwd, StringComparison.Ordinal) < 0, "DPAPI 磁盘密文绝不能包含明文口令");

                ServerConfig prodCfg = new ServerConfig();
                prodCfg.DpapiStoreDirectory = tempDir;
                prodCfg.AllowDevPlaintextCredentials = false;
                CredentialStoreRegistry prodStore = new CredentialStoreRegistry(prodCfg);

                using (SshCredentialMaterial resolved = prodStore.Resolve("dpapi:prod-key"))
                {
                    AssertEqual(SshAuthTypes.Password, resolved.AuthType, "DPAPI 凭据类型应还原");
                    AssertEqual(secretPwd, new string(resolved.PasswordChars), "DPAPI 凭据内容应正确解密");
                }

                // 默认禁止 dev: 明文凭据
                ProtocolException devBlocked = AssertThrows<ProtocolException>(delegate
                {
                    prodStore.Resolve("dev:any-key");
                }, "默认配置下必须拒绝 dev: 明文凭据");
                AssertEqual(ErrorCodes.Forbidden, devBlocked.ErrorCode, "未开启开发模式时 dev: 应返回 FORBIDDEN");
            }
            finally
            {
                try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch { }
            }
        }

        private static void Test11_Net40AndAssemblyIsolation()
        {
            Assembly sharedAsm = typeof(ControlEnvelope).Assembly;
            Assembly adapterAsm = typeof(ISshAdapter).Assembly;
            Assembly serverAsm = typeof(ControlServer).Assembly;
            Assembly clientAsm = typeof(ControlClient).Assembly;

            Assembly[] all = new Assembly[] { sharedAsm, adapterAsm, serverAsm, clientAsm };
            for (int i = 0; i < all.Length; i++)
            {
                object[] attrs = all[i].GetCustomAttributes(typeof(TargetFrameworkAttribute), false);
                AssertTrue(attrs.Length > 0, all[i].GetName().Name + " 必须包含 TargetFrameworkAttribute");
                TargetFrameworkAttribute tf = (TargetFrameworkAttribute)attrs[0];
                AssertEqual(".NETFramework,Version=v4.0", tf.FrameworkName, all[i].GetName().Name + " 目标框架必须严格为 net40");
            }

            // 静态程序集引用隔离检查：Shared.Contracts 与 Sshl.App 严禁引用 SshAdapter 或 Renci.SshNet
            AssertDoesNotReference(sharedAsm, "SshAdapter");
            AssertDoesNotReference(sharedAsm, "Renci.SshNet");
            AssertDoesNotReference(clientAsm, "SshAdapter");
            AssertDoesNotReference(clientAsm, "Renci.SshNet");
            // 全部组件均不使用 SSH.NET
            AssertDoesNotReference(adapterAsm, "Renci.SshNet");
            AssertDoesNotReference(serverAsm, "Renci.SshNet");
        }

        private static void Test12_QuickStartPreLoginAndSshLikeCli()
        {
            // 1. 验证 sshld 极简参数解析、默认允许环回（localhost）及非法参数拦截
            QuickStartOptions qs1 = QuickStartOptions.Parse(new string[] { "22443", "-P", "2222", "root@10.10.0.5", "--password" });
            AssertEqual(22443, qs1.LocalPort, "本机端口应解析为 22443");
            AssertEqual(2222, qs1.RemotePort, "-P 远程端口应解析为 2222");
            AssertEqual("root", qs1.RemoteUser, "远程用户名应解析为 root");
            AssertEqual("10.10.0.5", qs1.RemoteHost, "远程地址应解析为 10.10.0.5");
            AssertTrue(qs1.PromptPassword, "应识别 --password 开关");
            AssertTrue(qs1.AllowLoopback, "快速模式应默认允许环回地址");

            QuickStartOptions qsLoop = QuickStartOptions.Parse(new string[] { "22443", "-p", "212", "as@localhost" });
            AssertEqual(212, qsLoop.RemotePort, "-p 应解析为 212");
            AssertEqual("localhost", qsLoop.RemoteHost, "应支持 localhost 目标");
            AssertTrue(qsLoop.AllowLoopback, "as@localhost 无需额外参数即可允许环回");

            QuickStartOptions qsDeny = QuickStartOptions.Parse(new string[] { "22443", "-p", "212", "as@localhost", "--deny-loopback" });
            AssertTrue(!qsDeny.AllowLoopback, "--deny-loopback 应显式关闭环回放行");

            AssertThrows<ArgumentException>(delegate
            {
                QuickStartOptions.Parse(new string[] { "22443", "-oProxyCommand=calc@10.0.0.1" });
            }, "前导 '-' 用户名选项注入必须拦截");

            // 2. 验证 sshl 类 ssh 命令行参数解析（遇到命令词后停止解析 sshl 选项）
            SshSession.Client.SshlCliOptions c1 = SshSession.Client.SshlCliOptions.Parse(new string[] { "22443" });
            AssertEqual(22443, c1.Port, "位置参数应识别为本机端口");
            AssertTrue(!c1.IsOneShotExec, "无远端命令时应为交互模式");

            SshSession.Client.SshlCliOptions c2 = SshSession.Client.SshlCliOptions.Parse(new string[] { "-p", "22443", "-T", "ls", "-la", "-h", "/tmp" });
            AssertEqual(22443, c2.Port, "-p 应识别为本机端口");
            AssertTrue(c2.DisablePty, "应识别 -T");
            AssertTrue(c2.IsOneShotExec, "应进入单次 exec 模式");
            AssertEqual("ls", c2.RemoteProgram, "远端程序应为 ls");
            AssertEqual(3, c2.RemoteArguments.Length, "ls 后的参数（含 -h）必须原样保留为 arguments");
            AssertEqual("-h", c2.RemoteArguments[1], "命令后的 -h 不得被 sshl --help 截获");

            SshSession.Client.SshlCliOptions c3 = SshSession.Client.SshlCliOptions.Parse(new string[] { "22443", "--cwd", "/var/log", "--timeout", "5000", "--", "grep", "-n", "err" });
            AssertEqual("/var/log", c3.WorkingDirectory, "应识别 --cwd");
            AssertEqual(5000, c3.ExecTimeoutMs, "应识别 --timeout");
            AssertEqual("grep", c3.RemoteProgram, "'--' 后首个词应为 program");
            AssertEqual(2, c3.RemoteArguments.Length, "应保留 grep 的 2 个参数");

            SshSession.Client.SshlCliOptions c4 = SshSession.Client.SshlCliOptions.Parse(new string[] { "22443", "--cmd" });
            AssertTrue(c4.ManagementCommandMode, "应识别 --cmd 管理命令模式");

            // 3. 验证前置登录门禁：远程 SSH 登录失败时拒绝开启服务，绝不监听端口
            using (FakeSshAdapter failAdapter = new FakeSshAdapter())
            {
                failAdapter.SimulatedRemoteHostKeySha256 = ValidFingerprint;
                failAdapter.ExecBehavior = delegate(string cmd, int maxOut, int maxChunk, SshOutputChunkCallback onChunk, CancellationToken ct)
                {
                    if (onChunk != null) onChunk(StreamChannels.Stderr, "Permission denied (publickey,password).", 1);
                    SshExecResult failRes = new SshExecResult();
                    failRes.ExitCode = 255;
                    failRes.LastSequence = 1;
                    return failRes;
                };

                QuickStartOptions failOpts = QuickStartOptions.Parse(new string[] { "22499", "-P", "22", "root@10.10.0.5", "--password", "--host-key", ValidFingerprint });
                AssertThrows<InvalidOperationException>(delegate
                {
                    QuickStartBootstrapper.AuthenticateAndBuildServerConfig(
                        failOpts,
                        failAdapter,
                        delegate { return "wrong-pwd".ToCharArray(); },
                        null,
                        delegate { return _sharedTestCert.Certificate; });
                }, "远程 SSH 登录失败时必须抛出异常且拒绝开启服务");
            }

            // 4. 验证登录成功后开启本机 TLS 1.2 服务 + DPAPI 本机连接文件 + sshl 免手工登录单次 exec 透传退出码
            string stateDir = Path.Combine(HostKeyVerifier.ResolveTempDirectory(null), "sshld-state-" + Guid.NewGuid().ToString("N"));
            int boundPort = 0;
            try
            {
                using (FakeSshAdapter okAdapter = new FakeSshAdapter())
                {
                    okAdapter.SimulatedRemoteHostKeySha256 = ValidFingerprint;
                    okAdapter.ExecBehavior = delegate(string cmd, int maxOut, int maxChunk, SshOutputChunkCallback onChunk, CancellationToken ct)
                    {
                        SshExecResult res = new SshExecResult();
                        if (cmd.IndexOf("'true'", StringComparison.Ordinal) >= 0)
                        {
                            res.ExitCode = 0;
                            res.LastSequence = 0;
                            return res;
                        }
                        if (onChunk != null)
                        {
                            onChunk(StreamChannels.Stdout, "ok-out:" + cmd + "\n", 1);
                            onChunk(StreamChannels.Stderr, "warn-err\n", 2);
                        }
                        res.ExitCode = 7;
                        res.LastSequence = 2;
                        return res;
                    };

                    QuickStartOptions okOpts = QuickStartOptions.Parse(new string[] { "22443", "-P", "22", "deploy@10.10.0.5", "--password", "--host-key", ValidFingerprint });
                    using (QuickStartBootstrapResult boot = QuickStartBootstrapper.AuthenticateAndBuildServerConfig(
                        okOpts,
                        okAdapter,
                        delegate { return "correct-pwd".ToCharArray(); },
                        null,
                        delegate { return _sharedTestCert.Certificate; }))
                    {
                        // 测试环境改用端口 0 避免端口冲突
                        boot.Config.ListenPort = 0;
                        using (AuditLogger audit = new AuditLogger(null, false, null))
                        using (ControlServer server = new ControlServer(boot.Config, okAdapter, false, audit, false, null, null))
                        {
                            server.Start();
                            boundPort = server.ListeningPort;

                            LocalSessionDescriptor desc = new LocalSessionDescriptor();
                            desc.Host = "127.0.0.1";
                            desc.Port = boundPort;
                            desc.CertSha256 = server.CertificateSha256Hex;
                            desc.ClientId = "default";
                            desc.Token = boot.ControlToken;
                            desc.DefaultTargetId = "default";
                            desc.ServerPid = Process.GetCurrentProcess().Id;

                            string savedPath = LocalSessionFile.Save(desc, stateDir);
                            string rawBytesStr = Encoding.UTF8.GetString(File.ReadAllBytes(savedPath));
                            AssertTrue(rawBytesStr.IndexOf(boot.ControlToken, StringComparison.Ordinal) < 0, "本机 session 文件必须经 DPAPI 加密，不得出现明文令牌");

                            // 模拟 sshl -p <boundPort> ls -la /tmp 免手工登录自动读取本机 DPAPI 文件并执行单次命令
                            SshSession.Client.SshlCliOptions runOpts = SshSession.Client.SshlCliOptions.Parse(
                                new string[] { "-p", boundPort.ToString(), "ls", "-la", "/tmp" });
                            LocalSessionDescriptor loaded = LocalSessionFile.TryLoad(runOpts.Port, stateDir);
                            AssertNotNull(loaded, "同用户应可 DPAPI 解密读取本机 session 文件");
                            runOpts.CertSha256 = loaded.CertSha256;
                            runOpts.ClientId = loaded.ClientId;
                            runOpts.Token = loaded.Token;
                            runOpts.TargetId = loaded.DefaultTargetId;

                            using (ControlClient client = SshSession.Client.Program.ConnectAndHandshake(runOpts, 5000))
                            {
                                StringWriter swOut = new StringWriter();
                                StringWriter swErr = new StringWriter();
                                int exitCode = SshSession.Client.Program.ExecuteOneShotCommand(client, runOpts, swOut, swErr);
                                AssertEqual(7, exitCode, "单次命令必须透传远端真实 exitCode");
                                AssertTrue(swOut.ToString().IndexOf("'ls' '-la' '/tmp'", StringComparison.Ordinal) >= 0, "stdout 应收到结构化安全转义后的命令执行输出");
                                AssertTrue(swErr.ToString().IndexOf("warn-err", StringComparison.Ordinal) >= 0, "stderr 应正确分离输出");
                            }

                            bool cleaned = WaitUntil(delegate { return server.Sessions.ActiveSessionCount == 0; }, 3000);
                            AssertTrue(cleaned, "单次 exec 完成后应自动清理会话");
                        }
                    }

                    LocalSessionFile.DeleteSecurely(boundPort, stateDir);
                    AssertTrue(!File.Exists(LocalSessionFile.GetSessionFilePath(boundPort, stateDir)), "退出后本机 session 文件必须安全删除");
                }
            }
            finally
            {
                try { if (Directory.Exists(stateDir)) Directory.Delete(stateDir, true); } catch { }
            }
        }

        private static void Test13_RawTerminalEscapeFilter()
        {
            EscapeSequenceFilter filter = new EscapeSequenceFilter();

            // 1. 行中普通命令（含 cd ~、方向键 VT 序列、Ctrl+C、Tab）必须原样透传，不误触转义
            EscapeFilterResult r1 = filter.Process("cd ~/\x1b[A\x03\t");
            AssertEqual("cd ~/\x1b[A\x03\t", r1.DataToSend, "行中波浪号、VT 方向键、Ctrl+C 和 Tab 必须原样透传");
            AssertEqual(ShellEscapeAction.None, r1.Action, "行中不应触发任何转义动作");

            // 2. 回车后的 ~. 应跨分片识别为 Disconnect
            EscapeFilterResult r2 = filter.Process("\r");
            AssertEqual("\r", r2.DataToSend, "回车应透传");
            AssertEqual(ShellEscapeAction.None, r2.Action, "单独回车不触发转义");

            EscapeFilterResult r3 = filter.Process("~");
            AssertEqual(string.Empty, r3.DataToSend, "行首 '~' 应暂存等待下一字符");
            AssertEqual(ShellEscapeAction.None, r3.Action, "单独 '~' 尚不触发动作");

            EscapeFilterResult r4 = filter.Process(".");
            AssertEqual(string.Empty, r4.DataToSend, "'~.' 不应向远端发送字符");
            AssertEqual(ShellEscapeAction.Disconnect, r4.Action, "'~.' 应触发 Disconnect");

            // 3. 回车后的 ~m 切回命令模式，~c 关闭会话
            filter.Reset();
            EscapeFilterResult r5 = filter.Process("~m");
            AssertEqual(ShellEscapeAction.DetachToCommandMode, r5.Action, "行首 '~m' 应切回命令模式");

            filter.Reset();
            EscapeFilterResult r6 = filter.Process("~c");
            AssertEqual(ShellEscapeAction.CloseSession, r6.Action, "行首 '~c' 应触发关闭会话");

            // 4. ~~ 发送单个字面 '~'，~x（未定义）还原发送 "~x"
            filter.Reset();
            EscapeFilterResult r7 = filter.Process("~~abc\n~x");
            AssertEqual("~abc\n~x", r7.DataToSend, "'~~' 应发送单个 '~'，未定义 '~x' 应原样发送");
            AssertEqual(ShellEscapeAction.None, r7.Action, "字面 '~' 与未定义序列不触发控制动作");

            // 5. 验证 ConPTY 创建标志禁止包含 CREATE_NO_WINDOW (0x08000000)，避免子进程输出为 0 字节
            uint flagsNoEnv = NativeProcessSupport.BuildConPtyCreationFlags(false);
            uint flagsWithEnv = NativeProcessSupport.BuildConPtyCreationFlags(true);
            AssertTrue((flagsNoEnv & 0x00080000u) != 0, "ConPTY 创建标志必须包含 EXTENDED_STARTUPINFO_PRESENT");
            AssertTrue((flagsNoEnv & 0x08000000u) == 0, "ConPTY 创建标志严禁包含 CREATE_NO_WINDOW");
            AssertTrue((flagsWithEnv & 0x00000400u) != 0, "带扩展环境变量时必须包含 CREATE_UNICODE_ENVIRONMENT");
            AssertTrue((flagsWithEnv & 0x08000000u) == 0, "带扩展环境变量时同样严禁包含 CREATE_NO_WINDOW");
        }

        private static void AssertDoesNotReference(Assembly asm, string forbiddenName)
        {
            AssemblyName[] refs = asm.GetReferencedAssemblies();
            for (int i = 0; i < refs.Length; i++)
            {
                if (string.Equals(refs[i].Name, forbiddenName, StringComparison.OrdinalIgnoreCase))
                {
                    throw new Exception("架构隔离破坏：" + asm.GetName().Name + " 禁止引用 " + forbiddenName);
                }
            }
        }

        private static bool WaitUntil(Func<bool> condition, int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (condition()) return true;
                Thread.Sleep(25);
            }
            return condition();
        }

        private static void AssertTrue(bool cond, string message)
        {
            if (!cond) throw new Exception("断言失败: " + message);
        }

        private static void AssertNotNull(object obj, string message)
        {
            if (obj == null) throw new Exception("断言失败(null): " + message);
        }

        private static void AssertEqual<T>(T expected, T actual, string message)
        {
            if (!EqualityComparer<T>.Default.Equals(expected, actual))
            {
                throw new Exception("断言失败: " + message + " (expected=" + expected + ", actual=" + actual + ")");
            }
        }

        private static TEx AssertThrows<TEx>(Action action, string message) where TEx : Exception
        {
            try
            {
                action();
            }
            catch (TEx ex)
            {
                return ex;
            }
            throw new Exception("断言失败: 未抛出期望异常 " + typeof(TEx).Name + " - " + message);
        }

        /// <summary>模拟每次只返回固定极小字节数的分段流（测试半包读取）。</summary>
        private sealed class ChunkedReadMemoryStream : Stream
        {
            private readonly byte[] _data;
            private readonly int _maxStep;
            private int _pos;

            public ChunkedReadMemoryStream(byte[] data, int maxStep)
            {
                _data = data;
                _maxStep = Math.Max(1, maxStep);
            }

            public override bool CanRead { get { return true; } }
            public override bool CanSeek { get { return false; } }
            public override bool CanWrite { get { return false; } }
            public override long Length { get { return _data.Length; } }
            public override long Position { get { return _pos; } set { throw new NotSupportedException(); } }
            public override void Flush() { }
            public override long Seek(long offset, SeekOrigin origin) { throw new NotSupportedException(); }
            public override void SetLength(long value) { throw new NotSupportedException(); }
            public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }

            public override int Read(byte[] buffer, int offset, int count)
            {
                if (_pos >= _data.Length) return 0;
                int n = Math.Min(Math.Min(count, _maxStep), _data.Length - _pos);
                Buffer.BlockCopy(_data, _pos, buffer, offset, n);
                _pos += n;
                return n;
            }
        }

        /// <summary>端到端 TLS 1.2 环回测试夹具，内部使用临时自签证书和 FakeSshAdapter。</summary>
        private sealed class TestHarness : IDisposable
        {
            private readonly object _auditLock = new object();
            private readonly List<string> _auditLines = new List<string>();

            public FakeSshAdapter Adapter { get; private set; }
            public AuditLogger AuditLogger { get; private set; }
            public ControlServer Server { get; private set; }

            public TestHarness(
                Action<ServerConfig> configureServer,
                Func<string, IPAddress[]> dnsResolver,
                Action<ControlEnvelope> beforeSendHook)
            {
                ServerConfig config = new ServerConfig();
                config.ListenAddress = "127.0.0.1";
                config.ListenPort = 0; // 随机可用环回端口
                config.InMemoryCertificate = _sharedTestCert.Certificate;
                config.AllowDevPlaintextCredentials = true; // 仅测试夹具启用

                DevCredentialConfig devCred = new DevCredentialConfig();
                devCred.AuthType = SshAuthTypes.PublicKeyFile;
                devCred.PrivateKeyPath = @"C:\nonexistent-test-key";
                config.DevCredentials["test-key"] = devCred;

                TargetConfig appTarget = new TargetConfig();
                appTarget.TargetId = "app-srv";
                appTarget.DisplayName = "App Server";
                appTarget.Host = "10.10.0.5";
                appTarget.Port = 22;
                appTarget.Username = "deploy";
                appTarget.CredentialRef = "dev:test-key";
                appTarget.ExpectedHostKeySha256 = ValidFingerprint;
                config.Targets.Add(appTarget);

                TargetConfig prodTarget = new TargetConfig();
                prodTarget.TargetId = "restricted-prod";
                prodTarget.DisplayName = "Restricted Prod";
                prodTarget.Host = "10.10.0.99";
                prodTarget.Port = 22;
                prodTarget.Username = "root";
                prodTarget.CredentialRef = "dev:test-key";
                prodTarget.ExpectedHostKeySha256 = ValidFingerprint;
                config.Targets.Add(prodTarget);

                PrincipalConfig principal = new PrincipalConfig();
                principal.ClientId = TestClientId;
                principal.PrincipalId = "user-tester";
                principal.TokenSha256Hex = CryptoHelper.ComputeSha256Hex(TestToken);
                principal.AllowedTargets.Add("app-srv");
                config.Principals.Add(principal);

                if (configureServer != null)
                {
                    configureServer(config);
                }

                Adapter = new FakeSshAdapter();
                Adapter.SimulatedRemoteHostKeySha256 = ValidFingerprint;

                AuditLogger = new AuditLogger(null, false, delegate(string line)
                {
                    lock (_auditLock)
                    {
                        _auditLines.Add(line);
                    }
                });

                Server = new ControlServer(config, Adapter, false, AuditLogger, false, dnsResolver, beforeSendHook);
                Server.Start();
            }

            public ControlClient ConnectOnly()
            {
                ControlClient client = new ControlClient("127.0.0.1", Server.ListeningPort, Server.CertificateSha256Hex, "127.0.0.1");
                try
                {
                    client.Connect(5000);
                }
                catch (Exception ex)
                {
                    Thread.Sleep(50);
                    List<string> logs = GetAuditLines();
                    string tail = logs.Count > 0 ? logs[logs.Count - 1] : "<no audit>";
                    throw new Exception(ex.Message + " | ServerAudit=" + tail, ex);
                }
                return client;
            }

            public ControlClient ConnectAndAuthenticate()
            {
                ControlClient client = ConnectOnly();
                ControlEnvelope hello = client.Hello("sshl-test", 5000);
                AssertEqual(MessageTypes.Hello, hello.Type, "hello 应成功");
                ControlEnvelope auth = client.Authenticate(TestClientId, TestToken, 5000);
                AssertEqual(MessageTypes.Auth, auth.Type, "auth 应成功");
                return client;
            }

            public List<string> GetAuditLines()
            {
                lock (_auditLock)
                {
                    return new List<string>(_auditLines);
                }
            }

            public bool HasAuditContaining(string needle)
            {
                List<string> lines = GetAuditLines();
                for (int i = 0; i < lines.Count; i++)
                {
                    if (lines[i].IndexOf(needle, StringComparison.Ordinal) >= 0)
                    {
                        return true;
                    }
                }
                return false;
            }

            public void Dispose()
            {
                if (Server != null) Server.Dispose();
                if (Adapter != null) Adapter.Dispose();
                if (AuditLogger != null) AuditLogger.Dispose();
            }
        }
    }
}
