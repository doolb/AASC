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

async function connect(service, server, identity, route="/devices") {
  const ws = new WebSocket(`wss://127.0.0.1:${service.address.port}${route}`, { ca: server.cert, key: identity.key, cert: identity.cert });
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
  if(process.platform!=='win32'){
    const {loadSigningKey}=require('../src/connection-grants.cjs');
    fs.chmodSync(signingPath,0o644);
    assert.throws(()=>loadSigningKey(signingPath),/invalid_grant_key/);
    fs.chmodSync(signingPath,0o600);
    const alias=path.join(dir,'alias.key');
    fs.symlinkSync(signingPath,alias);
    assert.throws(()=>loadSigningKey(alias),/invalid_grant_key/);
  }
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
  for (const address of ['::','::1','2001:db8::1','::ffff:192.168.1.10','fe80::2%4','fe80::4','fd42::3%2','fd::1','ff02::1'])
    assert.equal((await request(hostSocket,'device.presence',{address,port:38960})).error,'invalid_endpoint');
  assert.equal((await request(hostSocket,'device.presence',{address:'FD42:0:0:0::1',port:38960})).type,'device.result');
  assert.deepEqual((await request(hostSocket,'device.list')).data.find(item=>item.id===host.id).endpoint,{address:'fd42::1',port:38960});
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

test('只读可见、设备换证、撤销旧连接和权限持久化', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aasc-permissions-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const [server, admin, host, client, next] = ['server', 'admin', 'host', 'client', 'next'].map((name) => certificate(dir, name));
  const data = path.join(dir, 'state.json');
  const grantKey = path.join(dir, 'grant.key');
  fs.writeFileSync(grantKey, crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const service = await createServer({ listen: '127.0.0.1', port: 0, cert: path.join(dir, 'server.crt'), key: path.join(dir, 'server.key'), admin: admin.id, data, grantKey });
  t.after(() => service.close());
  const manager = await connect(service, server, admin);
  await request(manager, 'device.register', { deviceId: host.id, name: 'H', role: 'host' });
  await request(manager, 'device.register', { deviceId: client.id, name: 'C', role: 'controller' });
  const controller = await connect(service, server, client);
  const fields = { host: host.id, controller: client.id, allowed: true };
  const challenge = crypto.randomBytes(32).toString('base64url');
  assert.equal((await request(manager, 'device.permission.set', { ...fields, access: 'invalid' })).error, 'invalid_permission');
  assert.equal((await request(manager, 'device.permission.set', { ...fields, access: 'directory' })).data.access, 'directory');
  assert.equal((await request(manager, 'device.permission.set', fields)).data.access, 'directory');
  assert.equal((await request(controller, 'device.list')).data.find(d => d.id === host.id).access, 'directory');
  assert.equal((await request(controller, 'device.connection.grant', { host: host.id, challenge })).error, 'access_denied');
  const rotate = { deviceId: client.id, newDeviceId: next.id };
  assert.equal((await request(controller, 'device.rotate', rotate)).error, 'forbidden');
  for (const newDeviceId of [admin.id, host.id, client.id]) {
    assert.equal((await request(manager, 'device.rotate', { ...rotate, newDeviceId })).error, 'identity_in_use');
  }
  const closed = once(controller, 'close');
  assert.equal((await request(manager, 'device.rotate', rotate)).data.device.id, next.id);
  await closed;
  const replacement = await connect(service, server, next);
  assert.equal((await request(replacement, 'device.connection.grant', { host: host.id, challenge })).error, 'access_denied');
  const { Directory } = require('../src/directory.cjs');
  const loaded = new Directory(data, admin.id);
  await loaded.load();
  assert.equal(loaded.devices.has(client.id), false);
  assert.equal(loaded.canControl(next.id, host.id), false);
  assert.deepEqual(loaded.permissions(), [{ host: host.id, controller: next.id, access: 'directory' }]);
  assert.equal(JSON.parse(await fsp.readFile(data, 'utf8')).version, 2);
  await request(manager, 'device.permission.set', { ...fields, controller: next.id, access: 'original.control' });
  assert.equal((await request(replacement, 'device.connection.grant', { host: host.id, challenge })).type, 'device.result');
  const watch = () => connect(service, server, host, '/grants/watch');
  const subscribe = async (ws, expected=true) => {
    const response = once(ws,expected?'message':'close',{signal:AbortSignal.timeout(3000)});
    ws.send(JSON.stringify({type:'grant.watch',controller:next.id}));
    const [data]=await response;
    if(expected)assert.deepEqual(JSON.parse(data.toString()),{type:'grant.active'});
  };
  await assert.rejects(connect(service, server, next, '/grants/watch'),/403/);
  const presence = await connect(service, server, host);
  const active = await watch();
  await subscribe(active);
  assert.equal((await request(presence,'device.ping')).data.online,true);
  const revoked = once(active,'close',{signal:AbortSignal.timeout(3000)});
  await request(manager,'device.permission.set',{...fields,controller:next.id,access:'directory'});
  await revoked;
  await subscribe(await watch(),false);
  await request(manager,'device.permission.set',{...fields,controller:next.id,access:'original.control'});
  const replacementWatch=await watch();await subscribe(replacementWatch);
  await subscribe(replacementWatch,false);
  const time=Math.floor(Date.now()/1000);
  const rekey={...fields,controller:next.id};
  for(const expiresAt of [0,-1,null,'123',time,time-1,time+.25,253402300800]){
    assert.equal((await request(manager,'device.permission.set',{...rekey,expiresAt})).error,'invalid_permission');
  }
  const expiresAt=time+14;
  assert.equal((await request(manager,'device.permission.set',{...rekey,expiresAt})).data.expiresAt,expiresAt);
  assert.equal((await request(manager,'device.permission.set',rekey)).data.expiresAt,expiresAt);
  assert.equal((await request(replacement,'device.list')).data.find(d=>d.id===host.id).expiresAt,expiresAt);
  const signed=(await request(replacement,'device.connection.grant',{host:host.id,challenge})).data;
  assert.equal(signed.expiresAt,expiresAt);
  assert.equal(JSON.parse(Buffer.from(signed.token.split('.')[0],'base64url')).exp,expiresAt);
  const bound=await watch();await subscribe(bound);
  const rotated=once(bound,'close',{signal:AbortSignal.timeout(3000)});
  await request(manager,'device.rotate',{deviceId:next.id,newDeviceId:client.id});
  await rotated;
  const state=JSON.parse(await fsp.readFile(data,'utf8'));
  assert.equal(state.version,3);
  assert.equal(state.grants[0].expiresAt,expiresAt);
  const persisted=new Directory(data,admin.id);await persisted.load();
  assert.equal(persisted.activeGrant(client.id,host.id).expiresAt,expiresAt);
  const current=await connect(service,server,client);
  const socket=await watch(),ready=once(socket,'message',{signal:AbortSignal.timeout(3000)});
  socket.send(JSON.stringify({type:'grant.watch',controller:client.id}));
  await ready;
  const ended=once(socket,'close',{signal:AbortSignal.timeout(6000)});
  const until=Math.floor(Date.now()/1000)+3;
  assert.equal((await request(manager,'device.permission.set',{...fields,expiresAt:until})).data.expiresAt,until);
  await ended;
  assert(Date.now()>=until*1000);
  assert(!(await request(current,'device.list')).data.some(d=>d.id===host.id));
  assert.equal((await request(current,'device.connection.grant',{host:host.id,challenge})).error,'access_denied');
  assert.equal((await request(manager,'device.permission.set',fields)).error,'invalid_permission');
  const expired=new Directory(data,admin.id);await expired.load();
  assert(!expired.canControl(client.id,host.id));
  // 显式重新授权可恢复，撤销后再授予才创建新的长期授权。
  assert.equal((await request(manager,'device.permission.set',{...fields,expiresAt:until+60})).data.expiresAt,until+60);
  assert.equal((await request(current,'device.connection.grant',{host:host.id,challenge})).type,'device.result');
  await request(manager,'device.permission.set',{...fields,allowed:false});
  assert.equal((await request(manager,'device.permission.set',fields)).data.expiresAt,undefined);
  assert.equal(JSON.parse(await fsp.readFile(data,'utf8')).version,1);
});

test('历史 v1 授权保持兼容，v2 拒绝缺失、未知和重复权限', async (t) => {
  const { Directory } = require('../src/directory.cjs');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aasc-acl-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'acl.json');
  const controller = 'a'.repeat(64), host = 'b'.repeat(64), admin = 'c'.repeat(64);
  const grant = { controller, host };
  const devices = [{ id: host, name: 'H', role: 'host' }, { id: controller, name: 'C', role: 'controller' }];
  await fsp.writeFile(data, JSON.stringify({ version: 1, devices, grants: [grant] }));
  const directory = new Directory(data, admin);
  await directory.load();
  assert(directory.canControl(controller, host));
  const valid = { ...grant, access: 'directory' };
  for (const [version,expiresAt] of [[1,1],[2,1],[3,null],[3,'123'],[3,0],[3,253402300800]]) {
    await fsp.writeFile(data,JSON.stringify({version,devices,grants:[{...valid,expiresAt}]}));
    await assert.rejects(new Directory(data,admin).load(),/invalid_directory/);
  }
  for (const grants of [[grant], [{ ...grant, access: 'unknown' }], [valid, valid]]) {
    await fsp.writeFile(data, JSON.stringify({ version: 2, devices, grants }));
    await assert.rejects(new Directory(data, admin).load(), /invalid_directory/);
  }
});

test('限额按来源隔离、全局封顶并在下一窗口恢复', () => {
  const { requestBudget } = require('../src/request-limits.cjs');
  let now = 0;
  const allow = requestBudget(2, 3, () => now);
  assert(allow('a')); assert(allow('a')); assert(!allow('a'));
  assert(allow('b')); assert(!allow('c'));
  now = 999; assert(!allow('b'));
  now = 1000; assert(allow('a')); assert(allow('c'));
});
