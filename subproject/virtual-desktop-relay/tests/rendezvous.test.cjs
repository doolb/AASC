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

test('远程唤醒只转交同账号双授权的离线设备，回执绑定连接并限制重复广播', async t => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vd-wake-'));
  const [server, admin, ctrl, target, helper, other] = ['server','admin','ctrl','target','helper','other'].map(n => certificate(dir, n));
  await require('../scripts/create-turn-lab-account.cjs').createTurnLabAccount(dir);
  const config = { listen:'127.0.0.1', port:0, admin:admin.id, authAccounts:path.join(dir,'lab-accounts.json'),
    cert:path.join(dir,'server.crt'), key:path.join(dir,'server.key'), data:path.join(dir,'directory.json'), rendezvous:true };
  const service = await createServer(config);
  // 远程唤醒属于设备控制权限，普通账号无需管理员 TURN 资格。
  await service.accounts.setRole('turn-lab', 'user');
  t.after(async () => { await service.close(); await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }); });
  async function request(ws, type, fields = {}) {
    ws.command(type, { id:crypto.randomUUID(), ...fields });
    return ws.json();
  }
  const manager = await connect(service, server, admin, '/devices');
  for (const device of [ctrl,target,helper,other]) {
    const response = await request(manager, 'device.register', { deviceId:device.id, role:device===ctrl?'controller':'host', name:'device', owner:'turn-lab' });
    assert.equal(response.type, 'device.result');
  }
  const client = await connect(service, server, ctrl, '/devices');
  const lan = 'a'.repeat(64);
  async function register(device, mac, subnet = lan) {
    const socket = await connect(service, server, device, '/rendezvous/host');
    assert.equal((await socket.json()).wakeVersion, 1);
    socket.command('wake.register', { adapters:[{ lan:subnet, mac }] });
    for (let n=0; n<100 && !service.directory.wake.has(device.id); n++) await new Promise(r => setTimeout(r,20));
    assert.ok(service.directory.wake.has(device.id));
    return socket;
  }
  const dest = await register(target,'02:01:02:03:04:05');
  const via = await register(helper,'02:01:02:03:04:06');
  const unrelated = await register(other,'02:01:02:03:04:07','b'.repeat(64));
  const options = () => request(client, 'device.wake.options', {target:target.id});
  const allow = (host, allowed=true) => request(manager, 'device.permission.set', {controller:ctrl.id,host:host.id,allowed});
  assert.equal((await options()).error, 'forbidden');
  await allow(target);
  await allow(other);
  assert.deepEqual((await options()).data, []);
  dest.close(); await once(dest,'close');
  assert.deepEqual((await options()).data, []);
  await allow(helper);
  const list = await request(client,'device.list');
  assert.ok(!JSON.stringify(list).includes('02:01:02'));
  assert.deepEqual((await options()).data, [{id:helper.id,name:'device',automatic:true}]);
  assert.equal((await request(client,'device.wake',{target:target.id,helper:other.id})).data.status, 'unavailable');
  const sent = request(client,'device.wake',{target:target.id,mac:'02:01:02:03:04:08',port:123});
  const job = await via.json();
  assert.deepEqual(job, {type:'wake.send',id:job.id,lan,mac:'02:01:02:03:04:05'});
  unrelated.command('wake.result',{id:job.id,sent:false});
  via.command('wake.result',{id:job.id,sent:true});
  assert.equal((await sent).data.status, 'sent');
  assert.equal((await request(client,'device.wake',{target:target.id,helper:helper.id})).data.status, 'busy');
  await allow(helper,false);
  assert.deepEqual((await options()).data, []);
  const { Directory } = require('../src/directory.cjs');
  const restored = new Directory(config.data,admin.id);
  await restored.load();
  assert.equal(restored.wake.get(target.id).adapters[0].mac,job.mac);
  await restored.remove(target.id);
  assert.equal(restored.wake.has(target.id),false);
  for (const socket of [manager, client, via, unrelated]) socket.terminate();
});

if (process.env.VD_WAKE_LAB === '1') test('唤醒互通：真实反向宿主登记并向隔离网卡发出三份魔术包', {timeout:60000}, async t => {
  assert.deepEqual(Object.keys(os.networkInterfaces()).sort(), ['lo','vdwoltest']);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(),'vd-wake-lab-'));
  const [server,admin,controller,host,target] = ['server','admin','controller','host','target'].map(n => certificate(dir,n));
  await require('../scripts/create-turn-lab-account.cjs').createTurnLabAccount(dir);
  const relay = await createServer({ listen:'127.0.0.1',port:0,admin:admin.id,authAccounts:path.join(dir,'lab-accounts.json'),
    cert:path.join(dir,'server.crt'),key:path.join(dir,'server.key'),data:path.join(dir,'directory.json'),rendezvous:true });
  const udp = require('node:dgram').createSocket('udp4');
  let worker;
  t.after(async () => {
    worker?.kill();
    udp.close();
    await relay.close();
    await fsp.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const messages = [];
  udp.on('message', packet => messages.push(packet));
  udp.bind(9,'0.0.0.0');
  await once(udp,'listening');
  for (const device of [controller,host,target]) {
    await relay.directory.register({deviceId:device.id,name:'lab',role:device===controller?'controller':'host'},
      {owner:'turn-lab',autoGrantSameOwner:true});
  }
  const mac = '02:11:22:33:44:55';
  const lan = crypto.createHash('sha256').update(Buffer.from([192,168,6,0,24,192,168,6,1])).digest('hex');
  const dest = await connect(relay,server,target,'/rendezvous/host');
  await dest.json();
  dest.command('wake.register',{adapters:[{lan,mac}]});
  dest.close(); await once(dest,'close');
  const pfx = path.join(dir,'host.pfx'), pw = path.join(dir,'password');
  fs.writeFileSync(pw,'temporary-password',{mode:0o600});
  execFileSync('openssl',['pkcs12','-export','-inkey',path.join(dir,'host.key'),'-in',path.join(dir,'host.crt'),'-out',pfx,'-passout','file:'+pw]);
  worker = require('node:child_process').spawn('dotnet',[
    '../virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia.dll','--original-relay',
    `wss://127.0.0.1:${relay.address.port}/rendezvous/host`,server.id,pfx,pw,'127.0.0.1','38961'
  ],{stdio:'inherit'});
  for (let i=0; i<300 && worker.exitCode==null && !relay.directory.wake.has(host.id); i++)
    await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal(relay.directory.wake.get(host.id)?.adapters[0].lan,lan);
  const client = await connect(relay,server,controller,'/devices');
  client.command('device.wake',{id:'wake',target:target.id,helper:host.id});
  assert.deepEqual((await client.json()).data,{status:'sent',helper:host.id});
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.equal(messages.length,3);
  for (const packet of messages) assert.deepEqual(packet,Buffer.from('ff'.repeat(6)+'021122334455'.repeat(16),'hex'));
  client.terminate();
});

test('异地出口不能自动代发，指定转发断线立即返回，非法网卡资料拒绝', async () => {
  const { adaptersOf, createWake } = require('../src/wake.cjs');
  const { EventEmitter } = require('node:events');
  const lan = 'c'.repeat(64);
  for (const mac of ['FF:FF:FF:FF:FF:FF','00:00:00:00:00:00','01:22:33:44:55:66','bad'])
    assert.throws(() => adaptersOf([{lan,mac}]), /invalid_message/);
  const adapters = adaptersOf([{lan,mac:'02:22:33:44:55:66'}]);
  const socket = Object.assign(new EventEmitter(), {
    readyState:WebSocket.OPEN, certificateExpiresAt:Date.now()+10000, wake:{network:'first',adapters},
    send() { this.emit('close'); }
  });
  const directory = {
    wake:new Map([['target',{network:'second',adapters}]]), devices:new Map([['via',{name:'代发机'}]]),
    ownerOf:()=> 'alice', canControl:controller => controller==='allowed'
  };
  const wake = createWake(directory,new Map([['via',socket]]),()=>false);
  assert.throws(()=>wake.options('other','target'), /forbidden/);
  assert.equal(wake.options('allowed','target')[0].automatic,false);
  assert.equal((await wake.send('allowed','target')).status,'unavailable');
  assert.deepEqual(await wake.send('allowed','target','via'), {status:'unavailable',helper:'via'});
  assert.equal(socket.listenerCount('close'),0);
});
