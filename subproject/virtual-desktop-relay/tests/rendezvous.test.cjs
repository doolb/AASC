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
  const turnSecretFile = path.join(dir, 'turn-secret');
  await fsp.writeFile(turnSecretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  await require('../scripts/create-turn-lab-account.cjs').createTurnLabAccount(dir);
  const service = await createServer({ authAccounts: path.join(dir, 'lab-accounts.json'), turnSecretFile, turnUrl: 'turn:10.254.0.1:3479?transport=udp', listen: '127.0.0.1', port: 0, cert: path.join(dir, 'server.crt'), key: path.join(dir, 'server.key'), admin: admin.id, data: path.join(dir, 'directory.json'), rendezvous: true });
  t.after(() => service.close());
  const sockets = [];
  t.after(() => { for (const socket of sockets) socket.terminate(); });
  async function open(device, endpoint) { const socket = await connect(service, server, device, endpoint); sockets.push(socket); return socket; }
  async function command(socket, type, fields = {}) { socket.command(type, { id: crypto.randomUUID(), ...fields }); return await socket.json(); }

  const unregistered = new WebSocket(`wss://127.0.0.1:${service.address.port}/rendezvous/controller`, { ca: server.cert, key: unknown.key, cert: unknown.cert });
  assert.match((await once(unregistered, 'error'))[0].message, /403/);
  const manager = await open(admin, '/devices');
  for (const [device, role] of [[host, 'host'], [otherHost, 'host'], [controller, 'controller']]) {
    assert.equal((await command(manager, 'device.register', { deviceId: device.id, role, name: role, owner: 'turn-lab' })).type, 'device.result');
  }
  async function ticket(from, peer) {
    const socket = await open(from, '/rendezvous/ice');
    socket.command('turn.request', { peer: peer.id });
    return await socket.json();
  }
  assert.equal((await ticket(controller, host)).error, 'unavailable');
  const hostControl = await open(host, '/rendezvous/host');
  assert.equal((await hostControl.json()).type, 'route.host.ready');
  const forbidden = await open(controller, '/rendezvous/controller');
  forbidden.command('route.open', { host: host.id });
  assert.deepEqual(await forbidden.json(), { type: 'route.error', error: 'unavailable' });
  assert.equal((await command(manager, 'device.permission.set', { host: host.id, controller: controller.id, allowed: true })).type, 'device.result');
  const client = await open(controller, '/rendezvous/controller');
  client.command('route.open', { host: host.id });
  const offer = await hostControl.json(); assert.match(offer.route, /^[0-9a-f]{64}$/);
  // 控制端只建立反向连接，不保留 /devices。仅在两端配对之后计入在线。
  async function controllerRow() {
    return (await command(manager, 'device.list')).data.find(device => device.id === controller.id);
  }
  assert.equal((await controllerRow()).online, false);
  const incorrectHost = await open(otherHost, '/rendezvous/data');
  incorrectHost.command('route.attach', { route: offer.route });
  assert.equal((await incorrectHost.json()).error, 'unavailable');
  const hostData = await open(host, '/rendezvous/data');
  hostData.command('route.attach', { route: offer.route });
  assert.equal((await client.json()).type, 'route.ready'); assert.equal((await hostData.json()).type, 'route.ready');
  const connectedRow = await controllerRow();
  assert.equal(connectedRow.online, true);
  assert.ok(connectedRow.lastSeen > 0);
  assert.equal((await ticket(otherHost, controller)).error, 'unavailable');
  assert.equal((await ticket(controller, otherHost)).error, 'unavailable');
  const leftTicket = await ticket(controller, host);
  const rightTicket = await ticket(host, controller);
  assert.equal(leftTicket.type, 'turn.ready');
  assert.equal(rightTicket.type, 'turn.ready');
  assert.notEqual(leftTicket.username, rightTicket.username);
  assert.equal((await ticket(controller, host)).error, 'unavailable');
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
  assert.equal((await command(manager, 'device.permission.set', { host: host.id, controller: controller.id, allowed: true, access: 'directory' })).type, 'device.result');
  await Promise.all([clientClosed, hostClosed]);
  assert.equal((await controllerRow()).online, false);
  assert.equal((await ticket(host, controller)).error, 'unavailable');
  const revoked = await open(controller, '/rendezvous/controller'); revoked.command('route.open', { host: host.id });
  assert.equal((await revoked.json()).error, 'unavailable');
  assert.equal((await command(manager, 'device.permission.set', { host: host.id, controller: controller.id, allowed: false })).type, 'device.result');
  assert.equal((await command(manager, 'device.permission.set', { host: host.id, controller: controller.id, allowed: true })).type, 'device.result');
  const secondClient = await open(controller, '/rendezvous/controller'); secondClient.command('route.open', { host: host.id });
  const secondOffer = await hostControl.json();
  const secondData = await open(host, '/rendezvous/data'); secondData.command('route.attach', { route: secondOffer.route });
  assert.equal((await secondClient.json()).type, 'route.ready'); assert.equal((await secondData.json()).type, 'route.ready');
  const oldHostClosed = once(hostControl, 'close'), secondClientClosed = once(secondClient, 'close'), secondDataClosed = once(secondData, 'close');
  const replacement = await open(host, '/rendezvous/host'); assert.equal((await replacement.json()).type, 'route.host.ready');
  await Promise.all([oldHostClosed, secondClientClosed, secondDataClosed]);

  async function pair() {
    const left = await open(controller, '/rendezvous/controller');
    left.command('route.open', {host: host.id});
    const request = await replacement.json();
    const right = await open(host, '/rendezvous/data');
    right.command('route.attach', {route:request.route});
    assert.equal((await left.json()).type,'route.ready');
    assert.equal((await right.json()).type,'route.ready');
    return [left,right];
  }
  const [limited, partner] = await pair();
  const stopped = Promise.all([limited,partner].map(ws=>new Promise(resolve=>ws.once('close',resolve))));
  // 一次受控的本地限额验收。往返不超过 1.125 MiB，跨秒边界也会达到至少一次单来源上限。
  const chunk = Buffer.alloc(65536);
  for (let i=0; i<18; ++i) limited.send(chunk);
  await Promise.race([stopped,new Promise((_,reject)=>setTimeout(()=>reject(new Error('未回收超额信令')),8000).unref())]);
  await new Promise(resolve=>setTimeout(resolve,1050));
  const [reopened, receiver] = await pair();
  reopened.send(Buffer.from([1,2,3]));
  assert.deepEqual((await receiver.next()).data,Buffer.from([1,2,3]));
  let extra=0;
  receiver.on('message',()=>extra++);
  const terminated=Promise.all([reopened,receiver].map(ws=>new Promise(resolve=>ws.once('close',resolve))));
  reopened.send('invalid');
  await Promise.race([terminated,new Promise((_,reject)=>setTimeout(()=>reject(new Error('未回收无效信令')),8000).unref())]);
  assert.equal(extra,0);
  // 空闲的反向路由也要准时关闭，不能依赖下一条应用消息才检查。签发时先限制 TURN 到期，再缩短配对。
  const bounds = { controller: controller.id, host: host.id, allowed: true };
  const expiresAt = Math.floor(Date.now()/1000)+120;
  assert.equal((await command(manager,'device.permission.set',{...bounds,expiresAt})).data.expiresAt,expiresAt);
  const temporary=await pair();
  for (const [from,peer] of [[controller,host],[host,controller]]) {
    const issued=await ticket(from,peer);
    assert.equal(issued.expiresAt,expiresAt);
    assert(issued.username.startsWith(expiresAt+':'));
  }
  const closed=Promise.all(temporary.map(ws=>once(ws,'close',{signal:AbortSignal.timeout(5500)})));
  const until=Math.floor(Date.now()/1000)+3;
  assert.equal((await command(manager,'device.permission.set',{...bounds,expiresAt:until})).data.expiresAt,until);
  await closed;
  assert(Date.now()>=until*1000);
  const denied=await open(controller,'/rendezvous/controller');
  denied.command('route.open',{host:host.id});
  assert.equal((await denied.json()).error,'unavailable');
  assert.equal((await ticket(controller,host)).error,'unavailable');
});

test('TURN 配置默认关闭，校验密钥、有效期与限时 HMAC', async (t) => {
  const { turnIssuer } = require('../src/turn-credentials.cjs');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aasc-turn-test-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const pathName = path.join(dir, 'key');
  const url = 'turn:10.254.0.1:3479?transport=tcp';
  assert.equal(turnIssuer(), null);
  for (const value of [undefined, 'http://invalid', url + '#key', 'turn:host:0', 'turn:host:65536?transport=tcp'])
    assert.throws(() => turnIssuer(value, pathName), /invalid_turn_config/);
  await fsp.writeFile(pathName, 'short', { mode: 0o600 });
  assert.throws(() => turnIssuer(url, pathName), /invalid_turn_secret/);
  const key = crypto.randomBytes(32).toString('hex');
  await fsp.writeFile(pathName, key);
  const issue = turnIssuer(url, pathName, () => 10000);
  const ticket = issue();
  assert.equal(ticket.expiresAt, 3610);
  assert.equal(issue(false,40).expiresAt,40);
  assert.throws(()=>issue(false,39),/turn_expiring/);
  assert.equal(ticket.url, url);
  assert.equal(ticket.credential, crypto.createHmac('sha1', key).update(ticket.username).digest('base64'));
  assert.notEqual(issue().username, ticket.username);
  assert.throws(() => issue(true), /turn_tcp_disabled/);
  assert.throws(() => turnIssuer(url, pathName, Date.now, true), /invalid_turn_config/);
  const dual = turnIssuer(url.replace('tcp', 'udp'), pathName, Date.now, true);
  assert.equal(dual().tcpFallback, true);
  assert.equal(dual(true).url, url);
  assert.equal(dual(true).tcpFallback, false);
  if (process.platform !== 'win32') {
    await fsp.chmod(pathName, 0o644);
    assert.throws(() => turnIssuer(url, pathName), /invalid_turn_secret/);
  }
});
