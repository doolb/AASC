using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using System.Threading;
using SshSession.Server.Config;
using SshSession.Server.Handlers;
using SshSession.Server.Runtime;
using SshSession.Server.Security;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;
using SshSession.SshAdapter;

namespace SshSession.Server.Transport
{
    /// <summary>
    /// sshld 服务端 TLS 1.2 TCP 控制监听宿主。
    /// 强制执行 TLS 1.2 握手（禁止明文或旧版 TLS 降级）并限制最大并发连接数。
    /// </summary>
    public sealed class ControlServer : IDisposable
    {
        private readonly ServerConfig _config;
        private readonly X509Certificate2 _serverCertificate;
        private readonly ISshAdapter _sshAdapter;
        private readonly bool _ownsAdapter;
        private readonly AuditLogger _auditLogger;
        private readonly bool _ownsAuditLogger;
        private readonly SessionManager _sessionManager;
        private readonly MessageDispatcher _dispatcher;
        private readonly Action<ControlEnvelope> _beforeSendHook;
        private readonly ConcurrentDictionary<string, ControlConnection> _connections;
        private readonly CancellationTokenSource _cts;

        private TcpListener _listener;
        private Thread _acceptThread;
        private int _listeningPort;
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
            _sshAdapter = sshAdapter;
            _ownsAdapter = ownsAdapter;
            _auditLogger = auditLogger ?? new AuditLogger(config.AuditLogPath, true, null);
            _ownsAuditLogger = auditLogger == null || ownsAuditLogger;
            _beforeSendHook = beforeSendHook;

            _serverCertificate = LoadServerCertificate(config);
            if (!_serverCertificate.HasPrivateKey)
            {
                throw new InvalidOperationException("服务端 TLS 证书必须包含私钥");
            }

            AclAuthorizer acl = new AclAuthorizer(config.Principals);
            OutboundTargetPolicy targetPolicy = new OutboundTargetPolicy(config.Targets, config.BlockedCidrs, dnsResolver);
            CredentialStoreRegistry credStore = new CredentialStoreRegistry(config);

            _sessionManager = new SessionManager(_sshAdapter, credStore, targetPolicy, _auditLogger, _config);
            _dispatcher = new MessageDispatcher(_config, acl, targetPolicy, _sessionManager, _auditLogger);
            _connections = new ConcurrentDictionary<string, ControlConnection>(StringComparer.Ordinal);
            _cts = new CancellationTokenSource();
        }

        public int ListeningPort
        {
            get { return _listeningPort; }
        }

        public string CertificateSha256Hex
        {
            get { return CryptoHelper.ComputeCertificateSha256Hex(_serverCertificate); }
        }

        public SessionManager Sessions
        {
            get { return _sessionManager; }
        }

        public int ActiveConnectionCount
        {
            get { return _connections.Count; }
        }

        /// <summary>启动 TLS 1.2 控制端监听。</summary>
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

            IPAddress bindIp = IPAddress.Parse(string.IsNullOrWhiteSpace(_config.ListenAddress) ? "127.0.0.1" : _config.ListenAddress);
            _listener = new TcpListener(bindIp, _config.ListenPort);
            _listener.Start();
            _listeningPort = ((IPEndPoint)_listener.LocalEndpoint).Port;
            _started = true;

            _acceptThread = new Thread(AcceptLoop);
            _acceptThread.IsBackground = true;
            _acceptThread.Name = "sshld-accept";
            _acceptThread.Start();

            Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
            audit["serverId"] = _config.ServerId;
            audit["listenAddress"] = bindIp.ToString();
            audit["listenPort"] = _listeningPort;
            audit["certSha256"] = CertificateSha256Hex;
            audit["devPlaintextCredsEnabled"] = _config.AllowDevPlaintextCredentials;
            _auditLogger.Log("server.started", audit);
        }

        /// <summary>停止监听并关闭所有连接与远程 SSH 会话。</summary>
        public void Stop()
        {
            if (!_started)
            {
                return;
            }

            try { _cts.Cancel(); } catch { }
            try { if (_listener != null) _listener.Stop(); } catch { }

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

        private void AcceptLoop()
        {
            while (!_cts.IsCancellationRequested)
            {
                TcpClient client = null;
                try
                {
                    client = _listener.AcceptTcpClient();
                }
                catch (SocketException)
                {
                    if (_cts.IsCancellationRequested)
                    {
                        break;
                    }
                    continue;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }

                if (client == null)
                {
                    continue;
                }

                if (_connections.Count >= _config.Limits.MaxConnections)
                {
                    Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                    audit["reason"] = "max_connections_reached";
                    audit["limit"] = _config.Limits.MaxConnections;
                    _auditLogger.Log("connection.rejected", audit);
                    try { client.Close(); } catch { }
                    continue;
                }

                TcpClient captured = client;
                Thread worker = new Thread(new ThreadStart(delegate
                {
                    HandleIncomingClient(captured);
                }));
                worker.IsBackground = true;
                worker.Name = "sshld-conn";
                worker.Start();
            }
        }

        private void HandleIncomingClient(TcpClient client)
        {
            string connectionId = "conn-" + Guid.NewGuid().ToString("N").Substring(0, 12);
            SslStream tlsStream = null;

            try
            {
                client.NoDelay = true;
                client.ReceiveTimeout = 0;
                client.SendTimeout = 15000;

                tlsStream = new SslStream(client.GetStream(), false);
                // 强制 TLS 1.2，拒绝明文连接以及 SSL3/TLS1.0/TLS1.1 降级
                tlsStream.AuthenticateAsServer(
                    _serverCertificate,
                    false,
                    ProtocolConstants.Tls12Protocol,
                    false);

                if (tlsStream.SslProtocol != ProtocolConstants.Tls12Protocol)
                {
                    throw new InvalidOperationException("协商协议不是 TLS 1.2，已拒绝连接");
                }

                ControlConnection connection = new ControlConnection(
                    connectionId,
                    client,
                    tlsStream,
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
                audit["reason"] = "tls_handshake_failed: " + ex.Message;
                _auditLogger.Log("connection.tls_rejected", audit);

                if (tlsStream != null)
                {
                    try { tlsStream.Dispose(); } catch { }
                }
                try { client.Close(); } catch { }
            }
        }

        private static X509Certificate2 LoadServerCertificate(ServerConfig config)
        {
            if (config.InMemoryCertificate != null)
            {
                return config.InMemoryCertificate;
            }

            if (!string.IsNullOrWhiteSpace(config.CertificateThumbprint))
            {
                string thumb = CryptoHelper.NormalizeHexFingerprint(config.CertificateThumbprint);
                StoreLocation[] locations = new StoreLocation[] { StoreLocation.CurrentUser, StoreLocation.LocalMachine };
                for (int i = 0; i < locations.Length; i++)
                {
                    X509Store store = new X509Store(StoreName.My, locations[i]);
                    store.Open(OpenFlags.ReadOnly);
                    try
                    {
                        X509Certificate2Collection found = store.Certificates.Find(X509FindType.FindByThumbprint, thumb, false);
                        if (found.Count > 0)
                        {
                            return found[0];
                        }
                    }
                    finally
                    {
                        store.Close();
                    }
                }
                throw new InvalidOperationException("在系统证书存储中未找到指定指纹的 TLS 证书");
            }

            if (string.IsNullOrWhiteSpace(config.CertificatePath) || !File.Exists(config.CertificatePath))
            {
                throw new FileNotFoundException("必须提供有效的服务端 TLS 证书文件或证书存储指纹（禁止明文运行）", config.CertificatePath);
            }

            return new X509Certificate2(
                config.CertificatePath,
                config.CertificatePassword ?? string.Empty,
                X509KeyStorageFlags.Exportable | X509KeyStorageFlags.PersistKeySet);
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
