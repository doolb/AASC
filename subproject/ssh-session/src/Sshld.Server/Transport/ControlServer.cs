using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using SshSession.Server.Config;
using SshSession.Server.Handlers;
using SshSession.Server.Runtime;
using SshSession.Server.Security;
using SshSession.Shared.Protocol;
using SshSession.SshAdapter;

namespace SshSession.Server.Transport
{
    /// <summary>
    /// sshld 服务端 Windows 本机命名管道监听宿主（零网络端口、零应用层认证）。
    /// 通过 PipeSecurity 限定仅当前 Windows 登录用户 SID 可访问，由内核完成身份隔离。
    /// </summary>
    public sealed class ControlServer : IDisposable
    {
        private readonly ServerConfig _config;
        private readonly string _fullPipeName;
        private readonly string _defaultPrincipalId;
        private readonly ISshAdapter _sshAdapter;
        private readonly bool _ownsAdapter;
        private readonly AuditLogger _auditLogger;
        private readonly bool _ownsAuditLogger;
        private readonly SessionManager _sessionManager;
        private readonly MessageDispatcher _dispatcher;
        private readonly Action<ControlEnvelope> _beforeSendHook;
        private readonly ConcurrentDictionary<string, ControlConnection> _connections;
        private readonly CancellationTokenSource _cts;

        private Thread _acceptThread;
        private bool _started;
        private bool _disposed;

        public ControlServer(
            ServerConfig config,
            ISshAdapter sshAdapter,
            bool ownsAdapter,
            AuditLogger auditLogger,
            bool ownsAuditLogger,
            Func<string, IPAddress[]> dnsResolver,
            Action<ControlEnvelope> beforeSendHook)
        {
            if (config == null)
            {
                throw new ArgumentNullException("config");
            }
            if (sshAdapter == null)
            {
                throw new ArgumentNullException("sshAdapter");
            }

            _config = config;
            _fullPipeName = ProtocolConstants.NormalizePipeName(
                string.IsNullOrWhiteSpace(config.PipeName) ? ProtocolConstants.DefaultPipeName : config.PipeName);
            _sshAdapter = sshAdapter;
            _ownsAdapter = ownsAdapter;
            _auditLogger = auditLogger ?? new AuditLogger(config.AuditLogPath, true, null);
            _ownsAuditLogger = auditLogger == null || ownsAuditLogger;
            _beforeSendHook = beforeSendHook;

            List<PrincipalConfig> effectivePrincipals = BuildEffectivePrincipals(config.Principals, out _defaultPrincipalId);
            AclAuthorizer acl = new AclAuthorizer(effectivePrincipals);
            OutboundTargetPolicy targetPolicy = new OutboundTargetPolicy(config.Targets, config.BlockedCidrs, dnsResolver);
            CredentialStoreRegistry credStore = new CredentialStoreRegistry(config);

            _sessionManager = new SessionManager(_sshAdapter, credStore, targetPolicy, _auditLogger, _config);
            _dispatcher = new MessageDispatcher(_config, acl, targetPolicy, _sessionManager, _auditLogger);
            _connections = new ConcurrentDictionary<string, ControlConnection>(StringComparer.Ordinal);
            _cts = new CancellationTokenSource();
        }

        public string FullPipeName
        {
            get { return _fullPipeName; }
        }

        public string PipePath
        {
            get { return @"\\.\pipe\" + _fullPipeName; }
        }

        public SessionManager Sessions
        {
            get { return _sessionManager; }
        }

        public int ActiveConnectionCount
        {
            get { return _connections.Count; }
        }

        /// <summary>启动 Windows 本机命名管道监听（仅当前用户 SID 可访问）。</summary>
        public void Start()
        {
            if (_disposed)
            {
                throw new ObjectDisposedException("ControlServer");
            }
            if (_started)
            {
                return;
            }

            // 预创建首个命名管道实例，确保 Start() 返回时客户端已可立即连接
            NamedPipeServerStream firstPipe = CreateSecuredPipeServer();
            _started = true;

            _acceptThread = new Thread(new ParameterizedThreadStart(AcceptLoop));
            _acceptThread.IsBackground = true;
            _acceptThread.Name = "sshld-pipe-accept";
            _acceptThread.Start(firstPipe);

            Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
            audit["serverId"] = _config.ServerId;
            audit["pipePath"] = PipePath;
            audit["devPlaintextCredsEnabled"] = _config.AllowDevPlaintextCredentials;
            _auditLogger.Log("server.started", audit);
        }

        /// <summary>停止命名管道监听并关闭所有连接与远程 SSH 会话。</summary>
        public void Stop()
        {
            if (!_started)
            {
                return;
            }

            try { _cts.Cancel(); } catch { }

            foreach (ControlConnection conn in _connections.Values)
            {
                conn.CloseTransport("server_stopped");
            }

            if (_acceptThread != null && _acceptThread.IsAlive)
            {
                _acceptThread.Join(2000);
            }

            _sessionManager.Dispose();
            _started = false;
        }

        private void AcceptLoop(object initialPipeObj)
        {
            NamedPipeServerStream nextPipe = initialPipeObj as NamedPipeServerStream;
            WaitHandle cancelWait = _cts.Token.WaitHandle;

            while (!_cts.IsCancellationRequested)
            {
                NamedPipeServerStream serverPipe = nextPipe;
                nextPipe = null;

                if (serverPipe == null)
                {
                    try
                    {
                        serverPipe = CreateSecuredPipeServer();
                    }
                    catch
                    {
                        if (_cts.IsCancellationRequested)
                        {
                            break;
                        }
                        Thread.Sleep(100);
                        continue;
                    }
                }

                try
                {
                    IAsyncResult ar = serverPipe.BeginWaitForConnection(null, null);
                    int signaled = WaitHandle.WaitAny(new WaitHandle[] { ar.AsyncWaitHandle, cancelWait });
                    if (signaled != 0 || _cts.IsCancellationRequested)
                    {
                        try { serverPipe.Dispose(); } catch { }
                        break;
                    }
                    serverPipe.EndWaitForConnection(ar);
                }
                catch (IOException)
                {
                    try { serverPipe.Dispose(); } catch { }
                    continue;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }

                if (_connections.Count >= _config.Limits.MaxConnections)
                {
                    Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                    audit["reason"] = "max_connections_reached";
                    audit["limit"] = _config.Limits.MaxConnections;
                    _auditLogger.Log("connection.rejected", audit);
                    try { serverPipe.Dispose(); } catch { }
                    continue;
                }

                NamedPipeServerStream captured = serverPipe;
                Thread worker = new Thread(new ThreadStart(delegate
                {
                    HandleIncomingClient(captured);
                }));
                worker.IsBackground = true;
                worker.Name = "sshld-pipe-conn";
                worker.Start();
            }

            if (nextPipe != null)
            {
                try { nextPipe.Dispose(); } catch { }
            }
        }

        private void HandleIncomingClient(NamedPipeServerStream pipeStream)
        {
            string connectionId = "conn-" + Guid.NewGuid().ToString("N").Substring(0, 12);

            try
            {
                ControlConnection connection = new ControlConnection(
                    connectionId,
                    pipeStream,
                    _defaultPrincipalId,
                    _config,
                    _dispatcher,
                    _sessionManager,
                    _auditLogger,
                    _beforeSendHook);

                _connections[connectionId] = connection;
                try
                {
                    connection.RunLoop(_cts.Token);
                }
                finally
                {
                    ControlConnection removed;
                    _connections.TryRemove(connectionId, out removed);
                }
            }
            catch (Exception ex)
            {
                Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                audit["connectionId"] = connectionId;
                audit["reason"] = "pipe_connection_error: " + ex.Message;
                _auditLogger.Log("connection.error", audit);

                try { pipeStream.Dispose(); } catch { }
            }
        }

        /// <summary>
        /// 构造本机命名管道 DACL SDDL：
        /// 始终显式拒绝 NETWORK (S-1-5-2) 防止远程 SMB 访问，并赋予当前用户完全控制；
        /// 当 allowSandboxClients 为 true 时，额外放行本机受限令牌(WD)及 AppContainer/LPAC(S-1-15-2-1, S-1-15-2-2) 读写。
        /// </summary>
        public static string BuildPipeDaclSddl(string currentUserSid, bool allowSandboxClients)
        {
            string userClause = string.IsNullOrWhiteSpace(currentUserSid)
                ? string.Empty
                : ("(A;;GA;;;" + currentUserSid + ")");

            if (allowSandboxClients)
            {
                return "D:(D;;GA;;;NU)" + userClause + "(A;;GRGW;;;WD)(A;;GRGW;;;S-1-15-2-1)(A;;GRGW;;;S-1-15-2-2)";
            }

            return "D:(D;;GA;;;NU)" + userClause;
        }

        /// <summary>创建仅限本机的异步全双工命名管道服务端（支持按需放行本机低完整性/AppContainer 沙盒进程）。</summary>
        private NamedPipeServerStream CreateSecuredPipeServer()
        {
            WindowsIdentity current = WindowsIdentity.GetCurrent();
            string userSid = (current != null && current.User != null) ? current.User.Value : string.Empty;

            PipeSecurity security = new PipeSecurity();
            security.SetSecurityDescriptorSddlForm(BuildPipeDaclSddl(userSid, _config.AllowSandboxClients));

            NamedPipeServerStream pipe = new NamedPipeServerStream(
                _fullPipeName,
                PipeDirection.InOut,
                NamedPipeServerStream.MaxAllowedServerInstances,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous,
                65536,
                65536,
                security);

            if (_config.AllowSandboxClients)
            {
                // 设置 Low Mandatory Label (S:(ML;;NW;;;LW))，允许 Low Integrity / AppContainer 沙盒进程读写
                TryApplyLowIntegrityLabel(pipe);
            }

            return pipe;
        }

        private static bool TryApplyLowIntegrityLabel(NamedPipeServerStream pipe)
        {
            if (pipe == null || pipe.SafePipeHandle == null || pipe.SafePipeHandle.IsInvalid)
            {
                return false;
            }

            IntPtr sd = IntPtr.Zero;
            uint sdSize;
            if (!ConvertStringSecurityDescriptorToSecurityDescriptorW("S:(ML;;NW;;;LW)", 1, out sd, out sdSize))
            {
                return false;
            }

            try
            {
                bool saclPresent;
                bool saclDefaulted;
                IntPtr sacl;
                if (!GetSecurityDescriptorSacl(sd, out saclPresent, out sacl, out saclDefaulted) || !saclPresent)
                {
                    return false;
                }

                // SE_KERNEL_OBJECT = 6, LABEL_SECURITY_INFORMATION = 0x00000010
                uint rc = SetSecurityInfo(
                    pipe.SafePipeHandle.DangerousGetHandle(),
                    6,
                    0x00000010,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    sacl);
                return rc == 0;
            }
            finally
            {
                if (sd != IntPtr.Zero)
                {
                    LocalFree(sd);
                }
            }
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(
            string stringSecurityDescriptor,
            uint stringSdRevision,
            out IntPtr securityDescriptor,
            out uint securityDescriptorSize);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetSecurityDescriptorSacl(
            IntPtr pSecurityDescriptor,
            out bool lpbSaclPresent,
            out IntPtr pSacl,
            out bool lpbSaclDefaulted);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern uint SetSecurityInfo(
            IntPtr handle,
            uint objectType,
            uint securityInfo,
            IntPtr psidOwner,
            IntPtr psidGroup,
            IntPtr pDacl,
            IntPtr pSacl);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr LocalFree(IntPtr hMem);

        private static List<PrincipalConfig> BuildEffectivePrincipals(List<PrincipalConfig> configured, out string defaultPrincipalId)
        {
            List<PrincipalConfig> list = new List<PrincipalConfig>();
            if (configured != null && configured.Count > 0)
            {
                for (int i = 0; i < configured.Count; i++)
                {
                    PrincipalConfig p = configured[i];
                    if (p == null) continue;
                    if (string.IsNullOrWhiteSpace(p.ClientId))
                    {
                        p.ClientId = string.IsNullOrWhiteSpace(p.PrincipalId) ? ProtocolConstants.DefaultLocalPrincipalId : p.PrincipalId;
                    }
                    if (string.IsNullOrWhiteSpace(p.PrincipalId))
                    {
                        p.PrincipalId = p.ClientId;
                    }
                    list.Add(p);
                }
            }

            if (list.Count == 0)
            {
                PrincipalConfig local = new PrincipalConfig();
                local.ClientId = ProtocolConstants.DefaultLocalPrincipalId;
                local.PrincipalId = ProtocolConstants.DefaultLocalPrincipalId;
                local.AllowedTargets.Add("*");
                list.Add(local);
            }

            defaultPrincipalId = list[0].PrincipalId;
            return list;
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            Stop();
            if (_ownsAdapter)
            {
                try { _sshAdapter.Dispose(); } catch { }
            }
            if (_ownsAuditLogger)
            {
                try { _auditLogger.Dispose(); } catch { }
            }
            try { _cts.Dispose(); } catch { }
        }
    }
}
