'use strict';

const https = require('node:https');
const fs = require('node:fs');
const crypto = require('node:crypto');
const net = require('node:net');
const { WebSocketServer, WebSocket } = require('ws');
const { Directory, fingerprint } = require('./directory.cjs');
const { createStunServer, isLocal } = require('./stun.cjs');
const { loadSigningKey, issueGrant } = require('./connection-grants.cjs');
const { createRendezvous } = require('./reverse-rendezvous.cjs');

// 启动参数只接受文件路径和证书指纹；私钥、令牌和报文不进入日志。
function options(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--listen', '--port', '--cert', '--key', '--admin', '--data', '--stun-listen', '--stun-port', '--grant-key', '--rendezvous'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error('invalid_arguments');
    values[argv[i].slice(2)] = argv[i + 1];
  }
  const port = Number(values.port ?? 38970);
  if (!Number.isInteger(port) || port < 0 || port > 65535 || !values.cert || !values.key || !values.admin || !values.data) throw new Error('invalid_arguments');
  const stunPort = values['stun-port'] === undefined ? null : Number(values['stun-port']);
  if (stunPort !== null && (!Number.isInteger(stunPort) || stunPort < 0 || stunPort > 65535)) throw new Error('invalid_arguments');
  if (values.rendezvous !== undefined && !['enabled', 'disabled'].includes(values.rendezvous)) throw new Error('invalid_arguments');
  return { listen: values.listen ?? '127.0.0.1', port, cert: values.cert, key: values.key, admin: fingerprint(values.admin), data: values.data, stunListen: values['stun-listen'] ?? '127.0.0.1', stunPort, grantKey: values['grant-key'], rendezvous: values.rendezvous === 'enabled' };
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

async function createServer(config) {
  // 首轮只允许显式绑定私有或回环地址，不允许通配或公网监听。
  try { if (!isLocal(config.listen)) throw new Error(); } catch { throw new Error('invalid_lan_bind'); }
  const directory = new Directory(config.data, config.admin);
  await directory.load();
  const grantKey = loadSigningKey(config.grantKey);
  const online = new Map();
  const endpoints = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
  // 自签证书不依赖公网 CA；TLS 仍验证私钥持有，应用再以预登记叶证书指纹授权。
  const server = https.createServer({ cert: fs.readFileSync(config.cert), key: fs.readFileSync(config.key), requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.2' }, (request, response) => {
    response.writeHead(404, { 'cache-control': 'no-store' }); response.end();
  });
  server.maxConnections = 128;
  server.headersTimeout = 10000;
  server.on('tlsClientError', (error) => { if (process.env.RELAY_DEBUG_TLS === '1') process.stderr.write(`TLS 握手失败：${error.code ?? 'unknown'}\n`); });

  server.on('upgrade', (request, socket, head) => {
    if (config.rendezvous && request.url?.startsWith('/rendezvous/')) return;
    const id = peerId(request.socket);
    // 暂不支持浏览器；拒绝 Origin 避免网页借用本机客户端证书跨站操作。
    if (request.url !== '/devices' || request.headers.origin || wss.clients.size >= 128 || !id || (id !== directory.admin && !directory.devices.has(id))) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    const expiresAt=Date.parse(request.socket.getPeerCertificate().valid_to);
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, id, expiresAt));
  });

  const rendezvous = config.rendezvous ? createRendezvous(server, directory, peerId) : null;
  wss.on('connection', (ws, id, expiresAt) => {
    ws.certificateExpiresAt=expiresAt;
    if (id !== directory.admin) {
      const old = online.get(id);
      online.set(id, ws);
      endpoints.delete(id);
      if (old && old !== ws) old.close(1008, 'replaced');
    }
    let chain = Promise.resolve();
    let pending = 0;
    ws.on('message', (buffer, binary) => {
      if (pending >= 32) { ws.close(1008, 'queue_limit'); return; }
      pending++;
      chain = chain.then(async () => {
        if (binary) throw new Error('invalid_message');
        if (Date.now()>expiresAt || (id !== directory.admin && (!directory.devices.has(id) || online.get(id) !== ws))) throw new Error('unauthorized');
        let message;
        try { message = JSON.parse(buffer.toString('utf8')); } catch { throw new Error('invalid_message'); }
        if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string' || typeof message.id !== 'string' || message.id.length > 128) throw new Error('invalid_message');
        const admin = id === directory.admin;
        let data;
        switch (message.type) {
          case 'device.list': data = directory.visible(id, online, endpoints); break;
          case 'device.ping': data = { online: true }; break;
          case 'device.connection.grant': data = issueGrant(grantKey, directory, id, message.host, message.challenge); break;
          case 'device.presence':
            if (directory.devices.get(id)?.role !== 'host') throw new Error('forbidden');
            if (net.isIP(message.address) !== 4 || !isLocal(message.address) || message.address.startsWith('127.') || !Number.isInteger(message.port) || message.port < 1 || message.port > 65535) throw new Error('invalid_endpoint');
            endpoints.set(id, { address: message.address, port: message.port });
            data = { accepted: true }; break;
          case 'device.register':
            if (!admin) throw new Error('forbidden');
            data = await directory.register(message); break;
          case 'device.rename':
            if (!admin) throw new Error('forbidden');
            data = await directory.rename(message.deviceId, message.name); break;
          case 'device.remove':
            if (!admin) throw new Error('forbidden');
            data = await directory.remove(message.deviceId);
            rendezvous?.revoke(data.id);
            online.get(data.id)?.close(1008, 'revoked');
            online.delete(data.id); endpoints.delete(data.id); break;
          case 'device.permission.set':
            if (!admin) throw new Error('forbidden');
            data = await directory.permission(message);
            if (!data.allowed) rendezvous?.revoke(data.controller, data.host);
            break;
          case 'device.permission.list':
            if (!admin) throw new Error('forbidden');
            data = directory.permissions(); break;
          default: throw new Error('unknown_type');
        }
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'device.result', id: message.id, data }));
      }).catch((error) => {
        const allowed = new Set(['invalid_message', 'invalid_fingerprint', 'invalid_name', 'invalid_role', 'role_change_requires_removal', 'device_not_found', 'invalid_permission', 'invalid_endpoint', 'unauthorized', 'forbidden', 'unknown_type', 'grant_unavailable', 'access_denied', 'invalid_challenge']);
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
    stun = config.stunPort === null || config.stunPort === undefined ? null : await createStunServer(config.stunListen, config.stunPort);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.listen, resolve); });
  } catch (error) { clearInterval(heartbeat); rendezvous?.close(); if (stun) await stun.close(); throw error; }
  return {
    address: server.address(), stunAddress: stun?.address, directory,
    async close() {
      clearInterval(heartbeat);
      rendezvous?.close();
      for (const ws of wss.clients) ws.terminate();
      await new Promise((resolve) => server.close(resolve));
      if (stun) await stun.close();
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
  })().catch((error) => { process.stderr.write(`启动失败：${error.message}\n`); process.exitCode = 1; });
}

module.exports = { createServer, options, peerId };
