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
const { JoinRequestStore, renderJoinPageHtml } = require('./join-requests.cjs');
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
    if (!['--listen', '--port', '--cert', '--key', '--admin', '--data', '--stun-listen', '--stun-port', '--grant-key', '--rendezvous', '--turn-url', '--turn-secret-file', '--turn-tcp-fallback', '--auth-accounts', '--public-bind', '--allow-enroll', '--base-path', '--trusted-proxy-secret-file', '--public-ip-pin-file', '--builtin-turn', '--turn-public-ip', '--turn-min-port', '--turn-max-port', '--turn-realm'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error('invalid_arguments');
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
    publicIpPinFile: values['public-ip-pin-file'],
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
    if (proxyMode) {
      // 优先信任反代显式覆写的真实客户端 IP 头（不受外部伪造 X-Forwarded-For 影响）。
      for (const name of ['x-aasc-client-ip', 'x-real-ip']) {
        const raw = typeof req.headers[name] === 'string' ? req.headers[name].trim() : '';
        if (raw && net.isIP(raw)) return raw;
      }
      // 单跳 Apache/Nginx 默认向 X-Forwarded-For 末尾追加直连对端 IP；取末项防止客户端伪造首项绕过限流。
      if (typeof req.headers['x-forwarded-for'] === 'string') {
        const parts = req.headers['x-forwarded-for'].split(',').map(s => s.trim()).filter(Boolean);
        for (let i = parts.length - 1; i >= 0; i--) {
          if (net.isIP(parts[i])) return parts[i];
        }
      }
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
  // 只在认证通过后记录声明版本。心跳只更新内存，避免每次 pong 都重写目录。
  const activity = new Map();
  function touch(id, version) {
    if (!directory.devices.has(id)) return;
    const value = typeof version === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,47}$/.test(version)
      ? version : activity.get(id)?.version;
    activity.set(id, { lastSeen: Date.now(), ...(value ? { version: value } : {}) });
  }
  function deviceOnline(id) {
    return online.get(id)?.readyState === WebSocket.OPEN || Boolean(rendezvous?.isOnline(id));
  }
  function disconnectDevice(id) {
    rendezvous?.revoke(id);
    watch?.revoke(id);
    builtinTurn?.revoke({ identity: id });
    online.get(id)?.terminate();
    online.delete(id);
    endpoints.delete(id);
    gateways.delete(id);
    if (!directory.devices.has(id)) activity.delete(id);
  }
  const endpoints = new Map();
  const gateways = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
  const enrollWss = config.allowEnroll ? new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false }) : null;
  const joinRequests = config.allowEnroll && accounts ? new JoinRequestStore() : null;
  const serverCertPin = cert ? crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('hex') : null;
  function exportGrantPubPem() {
    if (!grantKey) return null;
    try {
      const keyObj = typeof grantKey === 'function' ? grantKey() : grantKey;
      if (!keyObj) return null;
      return crypto.createPublicKey(keyObj).export({ type: 'spki', format: 'pem' }).toString();
    } catch { return null; }
  }
  // 反代模式若同时开放纯 IP 443 虚拟主机，可通过 --public-ip-pin-file 指定 IP 自签叶证书的 64 位 SHA-256 指纹。
  const publicIpPin = config.publicIpPinFile
    ? fingerprint(fs.readFileSync(config.publicIpPinFile, 'utf8').trim())
    : null;
  const joinHtml = joinRequests ? renderJoinPageHtml(basePath) : null;

  function derivePublicJoinMeta(request) {
    const rawHost = String((proxyMode && request.headers['x-forwarded-host']) || request.headers.host || '').split(',')[0].trim();
    if (!rawHost || rawHost.length > 160 || /[\s/\\?#@]/.test(rawHost)) throw new Error('invalid_message');
    let parsed;
    try { parsed = new URL(`https://${rawHost}/`); } catch { throw new Error('invalid_message'); }
    const relayUrl = `wss://${parsed.host}${basePath}/devices`;
    const isDns = net.isIP(parsed.hostname) === 0 && parsed.hostname.includes('.');
    const pin = isDns ? 'ca' : (publicIpPin || serverCertPin || 'ca');
    let stun = '';
    if (config.stunPort && config.stunPort > 0) stun = `stun:${parsed.hostname}:${config.stunPort}`;
    else if (parsed.port === '') stun = `stun:${parsed.hostname}:443`;
    return { relayUrl, pin, stun };
  }

  function readJsonBody(request, maxBytes = 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let done = false;
      request.on('data', chunk => {
        if (done) return;
        total += chunk.length;
        if (total > maxBytes) { done = true; reject(new Error('invalid_message')); request.destroy(); return; }
        chunks.push(chunk);
      });
      request.on('end', () => {
        if (done) return;
        done = true;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) reject(new Error('invalid_message'));
          else resolve(parsed);
        } catch { reject(new Error('invalid_message')); }
      });
      request.on('error', () => { if (!done) { done = true; reject(new Error('invalid_message')); } });
    });
  }

  const securityHeaders = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY'
  };

  function handleHttp(request, response) {
    const rawUrl = (request.url || '').split('?')[0];
    if (request.method === 'GET' && rawUrl === basePath + '/healthz') {
      response.writeHead(200, { ...securityHeaders, 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end('{"ok":true}'); return;
    }
    if (!joinRequests || (basePath && !rawUrl.startsWith(basePath + '/'))) {
      response.writeHead(404, securityHeaders); response.end(); return;
    }
    const subUrl = basePath ? rawUrl.slice(basePath.length) : rawUrl;
    if (request.method === 'GET' && (subUrl === '/join' || subUrl === '/join/')) {
      response.writeHead(200, {
        ...securityHeaders,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'"
      });
      response.end(joinHtml);
      return;
    }
    if (request.method === 'POST' && (subUrl === '/join/create' || subUrl === '/join/status')) {
      const clientIp = extractClientIp(request);
      readJsonBody(request, 1024).then(body => {
        let payload;
        if (subUrl === '/join/create') {
          const meta = derivePublicJoinMeta(request);
          payload = joinRequests.create({ role: body.role, name: body.name, clientIp, ...meta });
        } else {
          payload = joinRequests.status({ requestId: body.requestId, pollSecret: body.pollSecret, clientIp });
          if (payload.status === 'approved') {
            const grantPubPem = exportGrantPubPem();
            if (grantPubPem) payload = { ...payload, grantPubPem };
          }
        }
        response.writeHead(200, { ...securityHeaders, 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify(payload));
      }).catch(error => {
        const status = error.message === 'rate_limited' ? 429 : error.message === 'unauthorized' ? 403 : 400;
        const allowed = new Set(['invalid_message', 'invalid_role', 'rate_limited', 'unauthorized']);
        response.writeHead(status, { ...securityHeaders, 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ error: allowed.has(error.message) ? error.message : 'invalid_message' }));
      });
      return;
    }
    response.writeHead(404, securityHeaders); response.end();
  }

  let server;
  if (proxyMode) {
    server = http.createServer(handleHttp);
  } else {
    // 自签或 CA 证书均可；TLS 仍验证客户端私钥持有，应用再以预登记叶证书指纹或 2FA 首次入网授权。
    const key = privateMaterial(config.key, 65536, 'invalid_tls_key');
    try {
      server = https.createServer({ cert, key, requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.2', handshakeTimeout: 10000 }, handleHttp);
    } finally { key.fill(0); }
    server.on('tlsClientError', (error) => { if (process.env.RELAY_DEBUG_TLS === '1') process.stderr.write(`TLS 握手失败：${error.code ?? 'unknown'}\n`); });
  }
  server.maxConnections = 128;
  server.headersTimeout = 10000;

  let builtinTurn = null;
  const issueTurn = rawIssueTurn ? (tcp, deadline, meta) => {
    // 控制端与宿主先后领票，两次都按目录里的控制端归属实时核验，未配置账号库时拒绝。
    if (!accounts?.isAdmin(meta.owner)) return null;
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
      if (request.headers.origin || !id || directory.revoked.has(id) || id === directory.admin || enrollWss.clients.size >= 32 || !enrollAdmit(clientIp, socket)) {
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
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, id, peer.expiresAt, clientIp, request.headers['x-vd-version']));
  });

  const rendezvous = config.rendezvous ? createRendezvous(server, directory, extractPeer, issueTurn, basePath, gateways, touch, extractClientIp, deviceOnline) : null;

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
        if (!item.enabled || item.role !== 'admin') builtinTurn?.revoke({ owner: item.account });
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
        if (!message || typeof message !== 'object' || Array.isArray(message) ||
            (message.type !== 'device.enroll' && message.type !== 'account.register') ||
            typeof message.id !== 'string' || message.id.length > 128) {
          throw new Error('invalid_message');
        }
        if (message.type === 'account.register') {
          if (directory.devices.has(id)) throw new Error('identity_in_use');
          const cleanDeviceName = typeof message.name === 'string' ? message.name.trim() : '';
          // 前置与 directory.register 一致的设备名校验，防止账号创建并消耗邀请码后设备登记才失败留下孤儿账号。
          if (!cleanDeviceName || cleanDeviceName.length > 64 || /[\x00-\x1f\x7f]/.test(cleanDeviceName)) {
            throw new Error('invalid_name');
          }
          const registered = await accounts.registerWithInvite({
            token: message.inviteToken,
            account: message.account,
            password: message.password,
            totpSecret: message.totpSecret,
            totp: message.totp,
            clientIp
          });
          const device = await directory.register(
            { deviceId: id, name: cleanDeviceName, role: 'controller' },
            { owner: registered.account, autoGrantSameOwner: true }
          );
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'device.result',
              id: message.id,
              data: {
                registered: true,
                enrolled: true,
                owner: registered.account,
                account: registered.account,
                role: registered.role,
                recoveryCodes: registered.recoveryCodes,
                device
              }
            }), () => ws.close(1000));
          }
          return;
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
        const allowed = new Set([
          'invalid_message', 'invalid_name', 'invalid_role', 'role_change_requires_removal',
          'identity_in_use', 'auth_failed', 'auth_unavailable', 'rate_limited', 'invalid_account',
          'invite_invalid', 'account_exists', 'account_mismatch', 'weak_password',
          'invalid_totp_secret', 'totp_verification_failed'
        ]);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'device.error', error: allowed.has(error.message) ? error.message : 'internal_error' }), () => ws.close(1008));
        }
      }
    });
  });

  wss.on('connection', (ws, id, expiresAt, clientIp, version) => {
    touch(id, version);
    ws.on('pong', () => touch(id));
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
        const requireAdminAccount = () => {
          if (!accounts) throw new Error('auth_unavailable');
          const owner = directory.ownerOf(id);
          if (admin || !owner || directory.devices.get(id)?.role !== 'controller' || !accounts.isAdmin(owner)) {
            throw new Error('forbidden');
          }
          return owner;
        };
        let data;
        switch (message.type) {
          case 'account.profile': {
            const owner = directory.ownerOf(id);
            const role = owner && accounts ? accounts.roleOf(owner) : null;
            data = {
              account: owner ?? null,
              role: role ?? 'user',
              isAdmin: Boolean(owner && accounts && accounts.isAdmin(owner)),
              deviceRole: directory.devices.get(id)?.role ?? (admin ? 'admin' : null)
            };
            break;
          }
          case 'admin.account.list': {
            requireAdminAccount();
            const counts = new Map();
            for (const [devId, dev] of directory.devices) {
              if (!dev.owner) continue;
              const stat = counts.get(dev.owner) ?? { deviceCount: 0, onlineCount: 0 };
              stat.deviceCount += 1;
              if (deviceOnline(devId)) stat.onlineCount += 1;
              counts.set(dev.owner, stat);
            }
            data = {
              accounts: accounts.listSummary().map(item => {
                const stat = counts.get(item.account) ?? { deviceCount: 0, onlineCount: 0 };
                return { ...item, deviceCount: stat.deviceCount, onlineCount: stat.onlineCount };
              }),
              devices: [...directory.devices.values()].filter(d => d.owner).map(d => ({
                ...d, ...activity.get(d.id), online: deviceOnline(d.id),
                manageable: d.id !== id && (d.owner === directory.ownerOf(id) || !accounts.isAdmin(d.owner))
              })),
              invites: accounts.listRegisterInvites()
            };
            break;
          }
          case 'admin.device.kick':
          case 'admin.device.revoke': {
            const actor = requireAdminAccount();
            const target = fingerprint(message.deviceId);
            const owner = directory.ownerOf(target);
            // 保护当前操作端和其他管理员的设备，普通用户的权限仍由服务端裁定。
            if (!owner || target === id || (owner !== actor && accounts.isAdmin(owner))) throw new Error('forbidden');
            const revoke = message.type === 'admin.device.revoke';
            if (revoke) await directory.remove(target, { actorOwner: owner, revoke: true });
            disconnectDevice(target);
            data = { id: target, revoked: revoke };
            break;
          }
          case 'admin.account.setEnabled': {
            requireAdminAccount();
            if (typeof message.enabled !== 'boolean') throw new Error('invalid_arguments');
            const targetRole = accounts.roleOf(message.account);
            if (!targetRole) throw new Error('account_not_found');
            // 管理员账号的启停与升降级仅限 SSH 控制台，禁止通过 APK 管理接口修改。
            if (targetRole === 'admin') throw new Error('forbidden');
            data = await accounts.setEnabled(message.account, message.enabled);
            break;
          }
          case 'admin.invite.create': {
            const adminAccount = requireAdminAccount();
            const ttlSeconds = message.ttlSeconds === undefined ? 600 : Number(message.ttlSeconds);
            const presetAccount = typeof message.presetAccount === 'string' && message.presetAccount.trim().length > 0
              ? message.presetAccount.trim()
              : null;
            data = await accounts.issueRegisterInvite({ issuedBy: adminAccount, presetAccount, ttlSeconds });
            break;
          }
          case 'admin.invite.revoke': {
            requireAdminAccount();
            data = await accounts.revokeRegisterInvite(message.inviteId);
            break;
          }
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
          case 'device.join.approve': {
            if (!joinRequests || !accounts) throw new Error('join_unavailable');
            const owner = directory.ownerOf(id);
            if (admin || !owner || directory.devices.get(id)?.role !== 'controller' || !accounts.isEnabled(owner)) {
              throw new Error('forbidden');
            }
            data = await joinRequests.approve({
              requestId: message.requestId,
              code: message.code,
              account: owner,
              issueEnrollToken: params => accounts.issueEnrollToken(params)
            });
            break;
          }
          case 'device.wake.options':
          case 'device.wake': {
            if (!rendezvous || !accounts?.isEnabled(directory.ownerOf(id)) || directory.devices.get(id)?.role !== 'controller') throw new Error('forbidden');
            const target = fingerprint(message.target);
            data = message.type === 'device.wake.options'
              ? rendezvous.wake.options(id, target)
              : await rendezvous.wake.send(id, target, message.helper);
            break;
          }
          case 'device.list': data = directory.visible(id, online, endpoints, { includeOwned: Boolean(actorOwner), reverseHosts: rendezvous?.hosts, gateways }).map(d => ({ ...d, ...activity.get(d.id), online: deviceOnline(d.id) })); break;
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
            activity.delete(data.previous);
            online.delete(data.previous);
            endpoints.delete(data.previous);
            gateways.delete(data.previous);
            break;
          case 'device.remove': {
            let removeOwner = actorOwner;
            if (!admin && !removeOwner) {
              const caller = directory.devices.get(id);
              // 允许同账号启用中的控制端直接清理本账号下其他设备（如离线/废弃宿主机），不含自身且严禁跨账号。
              if (caller?.role === 'controller' && caller.owner && (!accounts || accounts.isEnabled(caller.owner))) {
                const targetId = fingerprint(message.deviceId);
                if (targetId === id) throw new Error('forbidden');
                removeOwner = caller.owner;
              }
            }
            if (!admin && !removeOwner) throw new Error('forbidden');
            data = await directory.remove(message.deviceId, { actorOwner: removeOwner });
            rendezvous?.revoke(data.id); watch?.revoke(data.id); builtinTurn?.revoke({ identity: data.id });
            online.get(data.id)?.close(1008, 'revoked');
            activity.delete(data.id);
            online.delete(data.id); endpoints.delete(data.id); gateways.delete(data.id); break;
          }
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
        const allowed = new Set(['invalid_message', 'invalid_fingerprint', 'invalid_name', 'invalid_role', 'role_change_requires_removal', 'device_not_found', 'invalid_permission', 'invalid_endpoint', 'unauthorized', 'forbidden', 'unknown_type', 'grant_unavailable', 'access_denied', 'invalid_challenge', 'rate_limited', 'identity_in_use', 'auth_failed', 'auth_unavailable', 'invalid_account', 'join_not_found', 'join_code_mismatch', 'join_unavailable', 'account_not_found', 'account_exists', 'invalid_arguments', 'invite_not_found']);
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'device.error', error: allowed.has(error.message) ? error.message : 'internal_error' }));
      }).finally(() => { pending--; });
    });
    ws.on('close', () => {
      if (online.get(id) === ws) {
        online.delete(id); endpoints.delete(id);
        touch(id);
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
