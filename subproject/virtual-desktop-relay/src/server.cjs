'use strict';

const { privateMaterial } = require('./private-material.cjs');
const { requestBudget, connectionBudget } = require('./request-limits.cjs');

const { turnIssuer } = require('./turn-credentials.cjs');
const { createTurnServer } = require('./turn-server.cjs');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const crypto = require('node:crypto');
const net = require('node:net');
const { WebSocketServer, WebSocket } = require('ws');
const { Directory, fingerprint, validateGatewayMeta } = require('./directory.cjs');
const { AccountStore } = require('./auth-accounts.cjs');
const { createStunServer, isLocal } = require('./stun.cjs');
const { grantWatch } = require('./grant-watch.cjs');
const { signingProvider, issueGrant } = require('./connection-grants.cjs');
const { createRendezvous } = require('./reverse-rendezvous.cjs');

function normalizeBasePath(value) {
  if (value === undefined || value === null || value === '' || value === '/') return '';
  if (typeof value !== 'string' || !/^\/[a-z0-9][a-z0-9_-]{0,31}$/.test(value)) throw new Error('invalid_arguments');
  return value;
}

// 启动参数只接受文件路径和证书指纹；私钥、令牌和报文不进入日志。
function options(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--listen', '--port', '--cert', '--key', '--admin', '--data', '--stun-listen', '--stun-port', '--grant-key', '--rendezvous', '--turn-url', '--turn-secret-file', '--turn-tcp-fallback', '--auth-accounts', '--public-bind', '--allow-enroll', '--base-path', '--trusted-proxy-secret-file', '--builtin-turn', '--turn-public-ip', '--turn-min-port', '--turn-max-port', '--turn-realm'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error('invalid_arguments');
    values[argv[i].slice(2)] = argv[i + 1];
  }
  const port = Number(values.port ?? 38970);
  const trustedProxySecretFile = values['trusted-proxy-secret-file'];
  if (!Number.isInteger(port) || port < 0 || port > 65535 || !values.admin || !values.data) throw new Error('invalid_arguments');
  if (!trustedProxySecretFile && (!values.cert || !values.key)) throw new Error('invalid_arguments');
  const stunPort = values['stun-port'] === undefined ? null : Number(values['stun-port']);
  if (stunPort !== null && (!Number.isInteger(stunPort) || stunPort < 0 || stunPort > 65535)) throw new Error('invalid_arguments');
  if (values.rendezvous !== undefined && !['enabled', 'disabled'].includes(values.rendezvous)) throw new Error('invalid_arguments');
  if (values['public-bind'] !== undefined && !['enabled', 'disabled'].includes(values['public-bind'])) throw new Error('invalid_arguments');
  if (values['allow-enroll'] !== undefined && !['enabled', 'disabled'].includes(values['allow-enroll'])) throw new Error('invalid_arguments');
  if (values['builtin-turn'] !== undefined && !['enabled', 'disabled'].includes(values['builtin-turn'])) throw new Error('invalid_arguments');
  if (values['turn-tcp-fallback'] !== undefined && values['turn-tcp-fallback'] !== 'enabled') throw new Error('invalid_turn_config');
  const turnMinPort = values['turn-min-port'] === undefined ? 0 : Number(values['turn-min-port']);
  const turnMaxPort = values['turn-max-port'] === undefined ? 0 : Number(values['turn-max-port']);
  if (!Number.isInteger(turnMinPort) || !Number.isInteger(turnMaxPort)) throw new Error('invalid_turn_config');
  return {
    listen: values.listen ?? '127.0.0.1', port, cert: values.cert, key: values.key, admin: fingerprint(values.admin), data: values.data,
    stunListen: values['stun-listen'] ?? '127.0.0.1', stunPort, grantKey: values['grant-key'],
    rendezvous: values.rendezvous === 'enabled', turnUrl: values['turn-url'], turnTcpFallback: values['turn-tcp-fallback'] === 'enabled',
    turnSecretFile: values['turn-secret-file'], authAccounts: values['auth-accounts'],
    publicBind: values['public-bind'] === 'enabled', allowEnroll: values['allow-enroll'] === 'enabled',
    basePath: normalizeBasePath(values['base-path']), trustedProxySecretFile,
    builtinTurn: values['builtin-turn'] === 'enabled', turnPublicIp: values['turn-public-ip'],
    turnMinPort, turnMaxPort, turnRealm: values['turn-realm']
  };
}

// 目录只发布局域网可用的单播地址。区分 IPv4 映射、作用域地址和 ULA，显示时再加端口分隔符。
function presenceAddress(value) {
  if (typeof value !== 'string' || value.length > 45) throw new Error('invalid_endpoint');
  if (net.isIPv4(value) && isLocal(value) && !value.startsWith('127.')) return value;
  if (net.isIPv6(value) && !value.includes('%') && /^f[cd][\da-f]{2}:/i.test(value)) return new URL('http://[' + value + ']/').hostname.slice(1, -1);
  throw new Error('invalid_endpoint');
}

function peerId(socket) {
  const cert = socket.getPeerCertificate();
  if (!cert?.raw || !cert.valid_from || !cert.valid_to) return null;
  const now = Date.now();
  const start = Date.parse(cert.valid_from);
  const end = Date.parse(cert.valid_to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || now < start || now > end) return null;
  return crypto.createHash('sha256').update(cert.raw).digest('hex');
}

function parseProxyPem(rawHeader) {
  if (typeof rawHeader !== 'string' || rawHeader.length < 64 || rawHeader.length > 16384) return null;
  let text = rawHeader.trim();
  if (text.includes('%')) {
    try { text = decodeURIComponent(text); } catch { return null; }
  }
  // Apache %{SSL_CLIENT_CERT}s 往往把换行转换成空格，这里还原标准 PEM 行结构。
  const match = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(text);
  if (!match) return null;
  const body = match[1].replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]{64,12000}$/.test(body)) return null;
  const lines = body.match(/.{1,64}/g)?.join('\n') ?? '';
  return `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`;
}

function peerFromProxy(request, readProxySecret) {
  const remote = request.socket.remoteAddress || '';
  if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') return null;
  const supplied = request.headers['x-aasc-proxy-secret'];
  if (typeof supplied !== 'string') return null;
  let expected;
  try { expected = readProxySecret(); } catch { return null; }
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const pem = parseProxyPem(request.headers['x-aasc-client-cert']);
  if (!pem) return null;
  try {
    const x509 = new crypto.X509Certificate(pem);
    const now = Date.now();
    const start = Date.parse(x509.validFrom);
    const end = Date.parse(x509.validTo);
    if (!Number.isFinite(start) || !Number.isFinite(end) || now < start || now > end) return null;
    const id = crypto.createHash('sha256').update(x509.raw).digest('hex');
    return { id, expiresAt: end };
  } catch { return null; }
}

function peerInfoFromTls(request) {
  const cert = request.socket.getPeerCertificate?.();
  if (!cert?.raw || !cert.valid_from || !cert.valid_to) return null;
  const now = Date.now();
  const start = Date.parse(cert.valid_from);
  const end = Date.parse(cert.valid_to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || now < start || now > end) return null;
  return { id: crypto.createHash('sha256').update(cert.raw).digest('hex'), expiresAt: end };
}

async function createServer(config) {
  const basePath = normalizeBasePath(config.basePath);
  const proxyMode = Boolean(config.trustedProxySecretFile);
  // 受信任反代模式（同域名 Apache/Nginx 443 终结 TLS）仅允许回环监听，防止外部绕过前端直连。
  if (proxyMode) {
    if (config.listen !== '127.0.0.1' && config.listen !== '::1') throw new Error('proxy_requires_loopback');
  } else if (config.publicBind) {
    if (!config.authAccounts) throw new Error('public_bind_requires_2fa');
    if (net.isIP(config.listen) === 0) throw new Error('invalid_lan_bind');
  } else {
    try { if (!isLocal(config.listen)) throw new Error(); } catch { throw new Error('invalid_lan_bind'); }
  }
  if (config.allowEnroll && !config.authAccounts) throw new Error('enroll_requires_2fa');
  const readProxySecret = proxyMode ? () => {
    const bytes = privateMaterial(config.trustedProxySecretFile, 512, 'invalid_proxy_secret');
    try {
      const value = bytes.toString('utf8').trim();
      if (!/^[A-Za-z0-9_-]{32,256}$/.test(value)) throw new Error('invalid_proxy_secret');
      return value;
    } finally { bytes.fill(0); }
  } : null;
  if (readProxySecret) readProxySecret();
  const extractPeer = proxyMode ? (req => peerFromProxy(req, readProxySecret)) : peerInfoFromTls;
  const extractClientIp = req => {
    if (proxyMode && typeof req.headers['x-forwarded-for'] === 'string') {
      const first = req.headers['x-forwarded-for'].split(',')[0].trim();
      if (net.isIP(first)) return first;
    }
    return req.socket.remoteAddress || 'unknown';
  };

  const accounts = config.authAccounts ? new AccountStore(config.authAccounts) : null;
  if (accounts) accounts.loadSync();
  const directory = new Directory(config.data, config.admin, accounts ? (name => accounts.isEnabled(name)) : null);
  await directory.load();
  const rawIssueTurn = turnIssuer(config.turnUrl, config.turnSecretFile, Date.now, config.turnTcpFallback);
  if ((rawIssueTurn || config.builtinTurn) && !config.rendezvous) throw new Error('turn_requires_rendezvous');
  if (config.builtinTurn && (!rawIssueTurn || config.stunPort === null || config.stunPort === undefined)) throw new Error('invalid_turn_config');
  const cert = config.cert ? fs.readFileSync(config.cert) : null;
  const grantKey = signingProvider(config.grantKey, cert);
  const admit = connectionBudget(8, 16, 128);
  const enrollAdmit = connectionBudget(4, 8, 32);
  const requests = requestBudget(48, 768);
  const watch = grantKey ? grantWatch(directory) : null;
  const allowGrant = requestBudget(12, 96);
  const online = new Map();
  const endpoints = new Map();
  const gateways = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
  const enrollWss = config.allowEnroll ? new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false }) : null;
  let server;
  if (proxyMode) {
    server = http.createServer((request, response) => {
      response.writeHead(404, { 'cache-control': 'no-store' }); response.end();
    });
  } else {
    // 自签或 CA 证书均可；TLS 仍验证客户端私钥持有，应用再以预登记叶证书指纹或 2FA 首次入网授权。
    const key = privateMaterial(config.key, 65536, 'invalid_tls_key');
    try {
      server = https.createServer({ cert, key, requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.2', handshakeTimeout: 10000 }, (request, response) => {
        response.writeHead(404, { 'cache-control': 'no-store' }); response.end();
      });
    } finally { key.fill(0); }
    server.on('tlsClientError', (error) => { if (process.env.RELAY_DEBUG_TLS === '1') process.stderr.write(`TLS 握手失败：${error.code ?? 'unknown'}\n`); });
  }
  server.maxConnections = 128;
  server.headersTimeout = 10000;

  let builtinTurn = null;
  const issueTurn = rawIssueTurn ? (tcp, deadline, meta) => {
    const ticket = rawIssueTurn(tcp, deadline);
    if (builtinTurn && meta) builtinTurn.registerCredential(ticket.username, { ...meta, expiresAt: ticket.expiresAt });
    return ticket;
  } : null;

  server.on('upgrade', (request, socket, head) => {
    const rawUrl = request.url || '';
    if (basePath && !rawUrl.startsWith(basePath + '/')) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    const subUrl = basePath ? rawUrl.slice(basePath.length) : rawUrl;
    if (config.rendezvous && subUrl.startsWith('/rendezvous/')) return;
    const peer = extractPeer(request);
    const id = peer?.id ?? null;
    const clientIp = extractClientIp(request);
    if (enrollWss && subUrl === '/enroll') {
      // 首次 2FA 绑定设备：拒绝网页 Origin，且必须出示有效客户端证书以证明私钥持有。
      if (request.headers.origin || !id || id === directory.admin || enrollWss.clients.size >= 32 || !enrollAdmit(clientIp, socket)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
      }
      enrollWss.handleUpgrade(request, socket, head, (ws) => enrollWss.emit('connection', ws, id, clientIp));
      return;
    }
    if (watch && subUrl === '/grants/watch') return watch.upgrade(request, socket, head, id, peer?.expiresAt);
    // 暂不支持浏览器；拒绝 Origin 避免网页借用本机客户端证书跨站操作。
    if (subUrl !== '/devices' || request.headers.origin || wss.clients.size >= 128 || !id || (id !== directory.admin && (!directory.devices.has(id) || !directory.isDeviceAccountActive(id))) || !admit(id, socket)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, id, peer.expiresAt, clientIp));
  });

  const rendezvous = config.rendezvous ? createRendezvous(server, directory, extractPeer, issueTurn, basePath, gateways) : null;

  // 账号在 CLI 中被停用时，热感知并立即断开该账号所有在线设备、反向路由、宿主监听与内置 TURN 分配。
  function sweepDisabledAccounts() {
    for (const [deviceId, ws] of [...online]) {
      if (!directory.isDeviceAccountActive(deviceId)) {
        const owner = directory.ownerOf(deviceId);
        rendezvous?.revoke(deviceId);
        watch?.revoke(deviceId);
        builtinTurn?.revoke({ identity: deviceId, owner });
        ws.close(1008, 'account_disabled');
        online.delete(deviceId);
        endpoints.delete(deviceId);
        gateways.delete(deviceId);
      }
    }
    if (accounts) {
      for (const item of accounts.listSummary()) {
        if (!item.enabled) builtinTurn?.revoke({ owner: item.account });
      }
    }
    directory.notifyObservers();
  }
  accounts?.onChange(sweepDisabledAccounts);
  const accountRefresh = accounts ? setInterval(() => accounts.refresh(), 2000) : null;
  accountRefresh?.unref();

  enrollWss?.on('connection', (ws, id, clientIp) => {
    let handled = false;
    const deadline = setTimeout(() => ws.terminate(), 10000);
    ws.once('close', () => clearTimeout(deadline));
    ws.on('error', () => {});
    ws.on('message', async (buffer, binary) => {
      if (handled) { ws.terminate(); return; }
      handled = true;
      clearTimeout(deadline);
      try {
        if (binary) throw new Error('invalid_message');
        let message;
        try { message = JSON.parse(buffer.toString('utf8')); } catch { throw new Error('invalid_message'); }
        if (!message || typeof message !== 'object' || Array.isArray(message) || message.type !== 'device.enroll' || typeof message.id !== 'string' || message.id.length > 128) {
          throw new Error('invalid_message');
        }
        const verified = typeof message.enrollToken === 'string' && message.enrollToken.length > 0
          ? await accounts.consumeEnrollToken({ token: message.enrollToken, role: message.role, clientIp })
          : await accounts.verify({
              account: message.account, password: message.password, totp: message.totp,
              recoveryCode: message.recoveryCode, clientIp
            });
        const device = await directory.register(
          { deviceId: id, name: message.name, role: message.role },
          { owner: verified.account, autoGrantSameOwner: true }
        );
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'device.result', id: message.id, data: { enrolled: true, owner: verified.account, method: verified.method, device } }), () => ws.close(1000));
        }
      } catch (error) {
        const allowed = new Set(['invalid_message', 'invalid_name', 'invalid_role', 'role_change_requires_removal', 'identity_in_use', 'auth_failed', 'auth_unavailable', 'rate_limited', 'invalid_account']);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'device.error', error: allowed.has(error.message) ? error.message : 'internal_error' }), () => ws.close(1008));
        }
      }
    });
  });

  wss.on('connection', (ws, id, expiresAt, clientIp) => {
    ws.certificateExpiresAt=expiresAt;
    if (id !== directory.admin) {
      const old = online.get(id);
      online.set(id, ws);
      endpoints.delete(id);
      if (old && old !== ws) old.close(1008, 'replaced');
    }
    let elevatedOwner = null;
    let elevatedUntil = 0;
    const selfManageOwner = () => (elevatedOwner && Date.now() < elevatedUntil && accounts?.isEnabled(elevatedOwner)) ? elevatedOwner : null;
    let chain = Promise.resolve();
    let pending = 0;
    ws.on('message', (buffer, binary) => {
      if (!requests(id) || ws.bufferedAmount > 262144) { ws.close(1008, 'rate_limited'); return; }
      if (pending >= 32) { ws.close(1008, 'queue_limit'); return; }
      pending++;
      chain = chain.then(async () => {
        if (binary) throw new Error('invalid_message');
        if (Date.now()>expiresAt || (id !== directory.admin && (!directory.devices.has(id) || !directory.isDeviceAccountActive(id) || online.get(id) !== ws))) throw new Error('unauthorized');
        let message;
        try { message = JSON.parse(buffer.toString('utf8')); } catch { throw new Error('invalid_message'); }
        if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string' || typeof message.id !== 'string' || message.id.length > 128) throw new Error('invalid_message');
        const admin = id === directory.admin;
        const actorOwner = admin ? undefined : selfManageOwner();
        let data;
        switch (message.type) {
          case 'auth.2fa.verify': {
            if (!accounts) throw new Error('auth_unavailable');
            const owner = directory.ownerOf(id);
            if (admin || !owner || directory.devices.get(id)?.role !== 'controller') throw new Error('forbidden');
            const verified = await accounts.verify({
              account: owner, password: message.password, totp: message.totp,
              recoveryCode: message.recoveryCode, clientIp
            });
            elevatedOwner = verified.account;
            elevatedUntil = Date.now() + 10 * 60 * 1000;
            data = { elevated: true, owner: verified.account, method: verified.method, expiresAt: Math.floor(elevatedUntil / 1000) };
            break;
          }
          case 'device.list': data = directory.visible(id, online, endpoints, { includeOwned: Boolean(actorOwner), reverseHosts: rendezvous?.hosts, gateways }); break;
          case 'device.ping': data = { online: true }; break;
          case 'device.connection.grant':
            if (!allowGrant(id)) throw new Error('rate_limited');
            data = issueGrant(grantKey, directory, id, message.host, message.challenge, message.purpose); break;
          case 'device.presence':
            if (directory.devices.get(id)?.role !== 'host') throw new Error('forbidden');
            if (!Number.isInteger(message.port) || message.port < 1 || message.port > 65535) throw new Error('invalid_endpoint');
            endpoints.set(id, { address: presenceAddress(message.address), port: message.port });
            data = { accepted: true }; break;
          case 'device.gateway.set':
            if (directory.devices.get(id)?.role !== 'host') throw new Error('forbidden');
            gateways.set(id, validateGatewayMeta(message.gateway));
            data = { accepted: true }; break;
          case 'device.register':
            if (!admin) throw new Error('forbidden');
            data = await directory.register(message); break;
          case 'device.rename':
            if (!admin && !actorOwner) throw new Error('forbidden');
            data = await directory.rename(message.deviceId, message.name, { actorOwner }); break;
          case 'device.rotate':
            if (!admin && !actorOwner) throw new Error('forbidden');
            data = await directory.rotate(message.deviceId, message.newDeviceId, { actorOwner });
            rendezvous?.revoke(data.previous); watch?.revoke(data.previous); builtinTurn?.revoke({ identity: data.previous });
            online.get(data.previous)?.terminate();
            online.delete(data.previous);
            endpoints.delete(data.previous);
            gateways.delete(data.previous);
            break;
          case 'device.remove':
            if (!admin && !actorOwner) throw new Error('forbidden');
            data = await directory.remove(message.deviceId, { actorOwner });
            rendezvous?.revoke(data.id); watch?.revoke(data.id); builtinTurn?.revoke({ identity: data.id });
            online.get(data.id)?.close(1008, 'revoked');
            online.delete(data.id); endpoints.delete(data.id); gateways.delete(data.id); break;
          case 'device.permission.set':
            if (!admin && !actorOwner) throw new Error('forbidden');
            data = await directory.permission(message, { actorOwner });
            if (!data.allowed || data.access !== 'original.control') {
              rendezvous?.revoke(data.controller, data.host);
              watch?.revoke(data.controller, data.host);
              builtinTurn?.revoke({ identity: data.controller, host: data.host });
            }
            break;
          case 'device.permission.list':
            if (!admin && !actorOwner) throw new Error('forbidden');
            data = directory.permissions({ actorOwner }); break;
          default: throw new Error('unknown_type');
        }
        if (ws.readyState !== WebSocket.OPEN) return;
        const response = JSON.stringify({ type: 'device.result', id: message.id, data });
        if (ws.bufferedAmount + Buffer.byteLength(response) > 524288) { ws.close(1008, 'queue_limit'); return; }
        ws.send(response);
      }).catch((error) => {
        const allowed = new Set(['invalid_message', 'invalid_fingerprint', 'invalid_name', 'invalid_role', 'role_change_requires_removal', 'device_not_found', 'invalid_permission', 'invalid_endpoint', 'unauthorized', 'forbidden', 'unknown_type', 'grant_unavailable', 'access_denied', 'invalid_challenge', 'rate_limited', 'identity_in_use', 'auth_failed', 'auth_unavailable', 'invalid_account']);
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'device.error', error: allowed.has(error.message) ? error.message : 'internal_error' }));
      }).finally(() => { pending--; });
    });
    ws.on('close', () => {
      if (online.get(id) === ws) {
        online.delete(id); endpoints.delete(id);
        directory.lastSeen(id).catch(() => {});
      }
    });
    ws.on('error', () => {});
  });

  // 对未完成心跳的连接及时释放，避免永久显示在线。
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.alive === false || Date.now()>ws.certificateExpiresAt) { ws.terminate(); continue; }
      ws.alive = false; ws.ping();
    }
  }, 30000);
  heartbeat.unref();
  wss.on('connection', (ws) => { ws.alive = true; ws.on('pong', () => { ws.alive = true; }); });

  let stun = null;
  try {
    if (config.builtinTurn) {
      const readTurnSecret = () => {
        const bytes = privateMaterial(config.turnSecretFile, 512, 'invalid_turn_secret');
        try { return bytes.toString('utf8').trim(); } finally { bytes.fill(0); }
      };
      builtinTurn = await createTurnServer({
        listen: config.stunListen,
        port: config.stunPort,
        publicIp: config.turnPublicIp,
        minPort: config.turnMinPort,
        maxPort: config.turnMaxPort,
        realm: config.turnRealm || 'c.aasc.us',
        allowLocalPeers: Boolean(config.allowLocalTurnPeers),
        readSecret: readTurnSecret
      });
    } else if (config.stunPort !== null && config.stunPort !== undefined) {
      stun = await createStunServer(config.stunListen, config.stunPort, config.publicBind || proxyMode);
    }
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.listen, resolve); });
  } catch (error) { clearInterval(heartbeat); if (accountRefresh) clearInterval(accountRefresh); rendezvous?.close(); watch?.close(); enrollWss?.close(); if (stun) await stun.close(); if (builtinTurn) await builtinTurn.close(); throw error; }
  return {
    address: server.address(), stunAddress: builtinTurn?.address ?? stun?.address, directory, accounts, builtinTurn,
    async close() {
      clearInterval(heartbeat);
      if (accountRefresh) clearInterval(accountRefresh);
      rendezvous?.close(); watch?.close();
      if (enrollWss) { for (const ws of enrollWss.clients) ws.terminate(); enrollWss.close(); }
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => server.close(resolve));
      if (stun) await stun.close();
      if (builtinTurn) await builtinTurn.close();
      await directory.queue;
    }
  };
}

if (require.main === module) {
  (async () => {
    const service = await createServer(options(process.argv.slice(2)));
    process.stdout.write(`设备目录已启动：${service.address.address}:${service.address.port}\n`);
    let closing = false;
    const shutdown = async () => { if (closing) return; closing = true; await service.close(); };
    process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
  })().catch((error) => { process.stderr.write('启动失败。' + startupCode(error) + '\n'); process.exitCode = 1; });
}

function startupCode(error) {
  const known = new Set(['invalid_arguments', 'invalid_lan_bind', 'invalid_stun_bind', 'invalid_fingerprint',
    'invalid_grant_key', 'invalid_tls_key', 'invalid_turn_config', 'invalid_turn_secret', 'turn_requires_rendezvous',
    'invalid_directory', 'invalid_data', 'invalid_directory_version', 'invalid_auth_accounts',
    'public_bind_requires_2fa', 'enroll_requires_2fa', 'proxy_requires_loopback', 'invalid_proxy_secret']);
  if (known.has(error?.message)) return error.message;
  return ['EACCES','ENOENT','EADDRINUSE','EADDRNOTAVAIL'].includes(error?.code) ? error.code : 'configuration_error';
}

module.exports = { createServer, options, peerId, startupCode };
