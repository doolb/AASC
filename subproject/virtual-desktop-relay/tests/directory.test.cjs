'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const WebSocket = require('ws');
const { createServer, options } = require('../src/server.cjs');
const { startAgent } = require('../src/host-agent.cjs');

function certificate(dir, name) {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  const id = crypto.createHash('sha256').update(new crypto.X509Certificate(fs.readFileSync(cert)).raw).digest('hex');
  return { id, key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

async function connect(service, server, identity) {
  const ws = new WebSocket(`wss://127.0.0.1:${service.address.port}/devices`, { ca: server.cert, key: identity.key, cert: identity.cert });
  await once(ws, 'open');
  return ws;
}

async function request(ws, type, data = {}) {
  const id = crypto.randomUUID();
  ws.send(JSON.stringify({ type, id, ...data }));
  const [buffer] = await once(ws, 'message');
  return JSON.parse(buffer.toString());
}

test('TLS 设备登记、隔离、撤销、在线状态及重启持久化', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aasc-relay-test-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const server = certificate(dir, 'server');
  const admin = certificate(dir, 'admin');
  const host = certificate(dir, 'host');
  const client = certificate(dir, 'client');
  const unknown = certificate(dir, 'unknown');
  const signing = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signingPath = path.join(dir, 'grant.key');
  fs.writeFileSync(signingPath, signing.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const config = { listen: '127.0.0.1', port: 0, cert: path.join(dir, 'server.crt'), key: path.join(dir, 'server.key'), admin: admin.id, data: path.join(dir, 'state', 'directory.json'), grantKey: signingPath };
  let service = await createServer(config);
  t.after(async () => { if (service) await service.close(); });
  const sockets = [];
  t.after(() => { for (const socket of sockets) socket.terminate(); });

  const rejected = new WebSocket(`wss://127.0.0.1:${service.address.port}/devices`, { ca: server.cert, key: unknown.key, cert: unknown.cert });
  const [error] = await once(rejected, 'error');
  assert.match(error.message, /403/);

  const crossOrigin = new WebSocket(`wss://127.0.0.1:${service.address.port}/devices`, { ca: server.cert, key: admin.key, cert: admin.cert, origin: 'https://untrusted.example' });
  const [originError] = await once(crossOrigin, 'error');
  assert.match(originError.message, /403/);

  const manager = await connect(service, server, admin); sockets.push(manager);
  assert.equal((await request(manager, 'device.register', { deviceId: host.id, name: '测试主机', role: 'host' })).type, 'device.result');
  assert.equal((await request(manager, 'device.register', { deviceId: client.id, name: '测试客户端', role: 'controller' })).type, 'device.result');
  const hostSocket = await connect(service, server, host); sockets.push(hostSocket);
  const controller = await connect(service, server, client); sockets.push(controller);
  assert.equal((await request(hostSocket, 'device.presence', { address: '8.8.8.8', port: 38960 })).error, 'invalid_endpoint');
  assert.equal((await request(hostSocket, 'device.presence', { address: '127.0.0.1', port: 38960 })).error, 'invalid_endpoint');
  assert.equal((await request(hostSocket, 'device.presence', { address: '192.168.1.10', port: 38960 })).type, 'device.result');
  let listing = (await request(controller, 'device.list')).data;
  assert.deepEqual(listing.map((item) => item.id), [client.id]);
  const challenge = crypto.randomBytes(32).toString('base64url');
  assert.equal((await request(controller, 'device.connection.grant', { host: host.id, challenge })).error, 'access_denied');
  assert.equal((await request(controller, 'device.permission.set', { host: host.id, controller: client.id, allowed: true })).error, 'forbidden');
  assert.equal((await request(manager, 'device.permission.set', { host: host.id, controller: client.id, allowed: true })).type, 'device.result');
  assert.equal((await request(manager, 'device.permission.list')).data.length, 1);
  assert.equal((await request(manager, 'device.rename', { deviceId: host.id, name: '重命名主机' })).data.name, '重命名主机');
  listing = (await request(controller, 'device.list')).data;
  assert.equal(listing.find((item) => item.id === host.id).online, true);
  assert.deepEqual(listing.find((item) => item.id === host.id).endpoint, { address: '192.168.1.10', port: 38960 });
  assert.equal((await request(controller, 'device.connection.grant', { host: host.id, challenge: 'invalid' })).error, 'invalid_challenge');
  assert.equal((await request(hostSocket, 'device.connection.grant', { host: host.id, challenge })).error, 'access_denied');
  const grant = (await request(controller, 'device.connection.grant', { host: host.id, challenge })).data;
  const [payload, signature] = grant.token.split('.');
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(payload), signing.publicKey, Buffer.from(signature, 'base64url')), true);
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
  assert.equal(claims.sub, client.id);
  assert.equal(claims.aud, host.id);
  assert.equal(claims.challenge, challenge);
  assert.equal(claims.scope, 'original.control');
  assert.equal(claims.exp - claims.iat, 30);
  assert.equal((await request(manager, 'device.permission.set', { host: host.id, controller: client.id, allowed: false })).type, 'device.result');
  assert.equal((await request(controller, 'device.list')).data.some((item) => item.id === host.id), false);
  assert.equal((await request(controller, 'device.connection.grant', { host: host.id, challenge })).error, 'access_denied');
  assert.equal((await request(manager, 'device.permission.set', { host: host.id, controller: client.id, allowed: true })).type, 'device.result');

  const close = once(hostSocket, 'close');
  assert.equal((await request(manager, 'device.remove', { deviceId: host.id })).type, 'device.result');
  await close;
  assert.equal((await request(controller, 'device.list')).data.some((item) => item.id === host.id), false);
  for (const socket of sockets) socket.terminate();
  await service.close(); service = await createServer(config);
  const again = await connect(service, server, admin); sockets.push(again);
  listing = (await request(again, 'device.list')).data;
  assert.deepEqual(listing.map((item) => item.id), [client.id]);
  assert.equal(listing[0].online, false);
  assert.equal(listing[0].endpoint, undefined);
  assert.equal((await request(again, 'device.register', { deviceId: host.id, name: '测试主机', role: 'host' })).type, 'device.result');
  const stopAgent = startAgent({ url: `wss://127.0.0.1:${service.address.port}/devices`, ca: path.join(dir, 'server.crt'), cert: path.join(dir, 'host.crt'), key: path.join(dir, 'host.key'), address: '192.168.1.10', port: 38960 });
  t.after(stopAgent);
  for (let i = 0; i < 30; i++) {
    listing = (await request(again, 'device.list')).data;
    if (listing.find((item) => item.id === host.id)?.endpoint) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(listing.find((item) => item.id === host.id)?.endpoint?.port, 38960);
  stopAgent();
  if (process.platform !== 'win32') assert.equal((await fsp.stat(config.data)).mode & 0o777, 0o600);
});

test('启动参数默认仅回环，并拒绝缺失必要配置', () => {
  assert.equal(options(['--cert', 'c', '--key', 'k', '--admin', 'a'.repeat(64), '--data', 'd']).listen, '127.0.0.1');
  assert.throws(() => options(['--listen', '0.0.0.0']));
});

test('服务拒绝通配及公网监听地址', async () => {
  for (const listen of ['0.0.0.0', '8.8.8.8', '::']) {
    await assert.rejects(createServer({ listen }), /invalid_lan_bind/);
  }
});
