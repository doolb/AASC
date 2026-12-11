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
const { createServer } = require('../src/server.cjs');

function certificate(dir, name) {
  const key = path.join(dir, `${name}.key`), cert = path.join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  const pem = fs.readFileSync(cert);
  return { id: crypto.createHash('sha256').update(new crypto.X509Certificate(pem).raw).digest('hex'), key: fs.readFileSync(key), cert: pem };
}

async function connect(service, server, device, endpoint) {
  const ws = new WebSocket(`wss://127.0.0.1:${service.address.port}${endpoint}`, { ca: server.cert, key: device.key, cert: device.cert });
  const queued = [], waiting = [];
  ws.on('message', (data, binary) => { const item = { data: Buffer.from(data), binary }; const resolve = waiting.shift(); if (resolve) resolve(item); else queued.push(item); });
  ws.on('error', () => {});
  ws.next = async () => {
    if (queued.length) return queued.shift();
    return await Promise.race([new Promise((resolve) => waiting.push(resolve)), new Promise((_, reject) => setTimeout(() => reject(new Error('message_timeout')), 8000).unref())]);
  };
  ws.json = async () => JSON.parse((await ws.next()).data.toString());
  ws.command = (type, fields = {}) => ws.send(JSON.stringify({ type, ...fields }));
  await once(ws, 'open'); return ws;
}

test('认证反向路由隔离、一次性配对、字节转发与撤销', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aasc-rendezvous-test-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const server = certificate(dir, 'server'), admin = certificate(dir, 'admin'), host = certificate(dir, 'host'), otherHost = certificate(dir, 'other-host'), controller = certificate(dir, 'controller'), unknown = certificate(dir, 'unknown');
  const service = await createServer({ listen: '127.0.0.1', port: 0, cert: path.join(dir, 'server.crt'), key: path.join(dir, 'server.key'), admin: admin.id, data: path.join(dir, 'directory.json'), rendezvous: true });
  t.after(() => service.close());
  const sockets = [];
  t.after(() => { for (const socket of sockets) socket.terminate(); });
  async function open(device, endpoint) { const socket = await connect(service, server, device, endpoint); sockets.push(socket); return socket; }
  async function command(socket, type, fields = {}) { socket.command(type, { id: crypto.randomUUID(), ...fields }); return await socket.json(); }

  const unregistered = new WebSocket(`wss://127.0.0.1:${service.address.port}/rendezvous/controller`, { ca: server.cert, key: unknown.key, cert: unknown.cert });
  assert.match((await once(unregistered, 'error'))[0].message, /403/);
  const manager = await open(admin, '/devices');
  for (const [device, role] of [[host, 'host'], [otherHost, 'host'], [controller, 'controller']]) {
    assert.equal((await command(manager, 'device.register', { deviceId: device.id, role, name: role })).type, 'device.result');
  }
  const hostControl = await open(host, '/rendezvous/host');
  assert.equal((await hostControl.json()).type, 'route.host.ready');
  const forbidden = await open(controller, '/rendezvous/controller');
  forbidden.command('route.open', { host: host.id });
  assert.deepEqual(await forbidden.json(), { type: 'route.error', error: 'unavailable' });
  assert.equal((await command(manager, 'device.permission.set', { host: host.id, controller: controller.id, allowed: true })).type, 'device.result');
  const client = await open(controller, '/rendezvous/controller');
  client.command('route.open', { host: host.id });
  const offer = await hostControl.json(); assert.match(offer.route, /^[0-9a-f]{64}$/);
  const incorrectHost = await open(otherHost, '/rendezvous/data');
  incorrectHost.command('route.attach', { route: offer.route });
  assert.equal((await incorrectHost.json()).error, 'unavailable');
  const hostData = await open(host, '/rendezvous/data');
  hostData.command('route.attach', { route: offer.route });
  assert.equal((await client.json()).type, 'route.ready'); assert.equal((await hostData.json()).type, 'route.ready');
  const replay = await open(host, '/rendezvous/data'); replay.command('route.attach', { route: offer.route });
  assert.equal((await replay.json()).error, 'unavailable');
  const outbound = crypto.randomBytes(16384), inbound = crypto.randomBytes(12000);
  client.send(outbound); hostData.send(inbound);
  assert.deepEqual((await hostData.next()).data, outbound); assert.deepEqual((await client.next()).data, inbound);
  const bulk = crypto.randomBytes(256 * 1024);
  for (let offset = 0; offset < bulk.length; offset += 16384) client.send(bulk.subarray(offset, offset + 16384));
  const pieces = []; let total = 0;
  while (total < bulk.length) { const item = await hostData.next(); assert.equal(item.binary, true); pieces.push(item.data); total += item.data.length; }
  assert.deepEqual(Buffer.concat(pieces), bulk);
  const clientClosed = once(client, 'close'), hostClosed = once(hostData, 'close');
  assert.equal((await command(manager, 'device.permission.set', { host: host.id, controller: controller.id, allowed: false })).type, 'device.result');
  await Promise.all([clientClosed, hostClosed]);
  const revoked = await open(controller, '/rendezvous/controller'); revoked.command('route.open', { host: host.id });
  assert.equal((await revoked.json()).error, 'unavailable');
  assert.equal((await command(manager, 'device.permission.set', { host: host.id, controller: controller.id, allowed: true })).type, 'device.result');
  const secondClient = await open(controller, '/rendezvous/controller'); secondClient.command('route.open', { host: host.id });
  const secondOffer = await hostControl.json();
  const secondData = await open(host, '/rendezvous/data'); secondData.command('route.attach', { route: secondOffer.route });
  assert.equal((await secondClient.json()).type, 'route.ready'); assert.equal((await secondData.json()).type, 'route.ready');
  const oldHostClosed = once(hostControl, 'close'), secondClientClosed = once(secondClient, 'close'), secondDataClosed = once(secondData, 'close');
  const replacement = await open(host, '/rendezvous/host'); assert.equal((await replacement.json()).type, 'route.host.ready');
  await Promise.all([oldHostClosed, secondClientClosed, secondDataClosed]);
});
