'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const WebSocket = require('ws');
const { createServer, startupCode } = require('../src/server.cjs');
const { AccountStore, generateTotpSecret, totpCode, totpUri, generateRecoveryCodes, formatBindUri } = require('../src/auth-accounts.cjs');
const { encodeQr, renderQrTerminal } = require('../src/qr-terminal.cjs');
const { createTurnServer, isDeniedPeerIp, buildMessage, encodeXorAddress, encodeAttr, parseStunAttributes } = require('../src/turn-server.cjs');

function makeCert(dir, name, days = 1) {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', String(days),
    '-subj', `/CN=${name}`,
    '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', key, '-out', cert
  ], { stdio: 'ignore' });
  fs.chmodSync(key, 0o600);
  const pem = fs.readFileSync(cert, 'utf8');
  const raw = new crypto.X509Certificate(pem).raw;
  const fp = crypto.createHash('sha256').update(raw).digest('hex');
  // 模拟 Apache SSL_CLIENT_CERT：换行折叠为空格。
  const apacheFlattened = pem.trim().replace(/\r?\n/g, ' ');
  return { key, cert, pem, apacheFlattened, fp };
}

function connectProxyWs(url, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers, handshakeTimeout: 5000 });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function rpc(ws, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc_timeout')), 5000);
    ws.once('message', buf => {
      clearTimeout(timer);
      resolve(JSON.parse(buf.toString('utf8')));
    });
    ws.once('close', () => { clearTimeout(timer); reject(new Error('closed')); });
    ws.send(JSON.stringify(message));
  });
}

function udpExchange(sock, packet, port, host = '127.0.0.1', timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { sock.removeListener('message', onMsg); reject(new Error('udp_timeout')); }, timeoutMs);
    const onMsg = (msg) => { clearTimeout(timer); resolve(msg); };
    sock.once('message', onMsg);
    sock.send(packet, port, host);
  });
}

function parseErrorCode(attrs) {
  const err = attrs.find(a => a.type === 0x0009);
  if (!err || err.value.length < 4) return null;
  return err.value[2] * 100 + err.value[3];
}

function decodeXorIpPort(value) {
  const port = (value.readUInt16BE(2) ^ 0x2112) & 0xffff;
  const cookie = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
  const ip = `${value[4] ^ cookie[0]}.${value[5] ^ cookie[1]}.${value[6] ^ cookie[2]}.${value[7] ^ cookie[3]}`;
  return { address: ip, port };
}

function turnLongTermKey(username, realm, password) {
  return crypto.createHash('md5').update(`${username}:${realm}:${password}`, 'utf8').digest();
}

async function allocateOnTurn(sock, serverPort, username, password, realm = 'c.aasc.us') {
  // 1. 先发起无认证 Allocate 获取 401 + realm + nonce
  const tx1 = crypto.randomBytes(12);
  const req1 = buildMessage(0x0003, tx1, [encodeAttr(0x0019, Buffer.from([17, 0, 0, 0]))]);
  const resp1 = await udpExchange(sock, req1, serverPort);
  assert.equal(resp1.readUInt16BE(0), 0x0113);
  const attrs1 = parseStunAttributes(resp1);
  assert.equal(parseErrorCode(attrs1), 401);
  const serverRealm = attrs1.find(a => a.type === 0x0014).value.toString('utf8');
  const nonce = attrs1.find(a => a.type === 0x0015).value.toString('utf8');
  assert.equal(serverRealm, realm);

  // 2. 携带长期凭证与 MESSAGE-INTEGRITY 发起 Allocate
  const key = turnLongTermKey(username, serverRealm, password);
  const tx2 = crypto.randomBytes(12);
  const req2 = buildMessage(0x0003, tx2, [
    encodeAttr(0x0019, Buffer.from([17, 0, 0, 0])),
    encodeAttr(0x0006, Buffer.from(username, 'utf8')),
    encodeAttr(0x0014, Buffer.from(serverRealm, 'utf8')),
    encodeAttr(0x0015, Buffer.from(nonce, 'utf8'))
  ], key);
  const resp2 = await udpExchange(sock, req2, serverPort);
  return { resp: resp2, attrs: parseStunAttributes(resp2), key, nonce, realm: serverRealm };
}

test('零依赖终端二维码编码与本机 CLI show-2fa 口令核验', async t => {
  const secret = generateTotpSecret();
  const uri = totpUri('alice', secret, 'AASC-Relay');
  const qr = encodeQr(uri);
  assert.ok(qr.version >= 4 && qr.version <= 10);
  assert.equal(qr.size, 17 + qr.version * 4);
  // 校验左上/右上/左下 7x7 定位符中心 3x3 实心黑块与暗模块
  for (const [r0, c0] of [[0, 0], [0, qr.size - 7], [qr.size - 7, 0]]) {
    for (let dr = 2; dr <= 4; dr++) {
      for (let dc = 2; dc <= 4; dc++) {
        assert.equal(qr.modules[r0 + dr][c0 + dc], 1);
      }
    }
  }
  assert.equal(qr.modules[4 * qr.version + 9][8], 1);
  const rendered = renderQrTerminal(uri);
  assert.ok(rendered.includes('\n'));
  assert.ok(/[█▀▄]/.test(rendered));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-show2fa-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new AccountStore(path.join(dir, 'auth-accounts.json'));
  await store.createAccount({ account: 'alice', password: 'correct-password-123', totpSecret: secret, recoveryHashes: generateRecoveryCodes(4).hashes });

  assert.throws(() => store.exportTotpForLocalCli('alice', 'wrong-password-123'), /auth_failed/);
  const exported = store.exportTotpForLocalCli('alice', 'correct-password-123');
  assert.equal(exported.account, 'alice');
  assert.equal(exported.secret, secret);
  assert.equal(exported.enabled, true);
  assert.match(exported.uri, /^otpauth:\/\/totp\/AASC-Relay:alice\?secret=/);
});

test('内置 STUN/TURN 共用端口、SSRF 黑名单、双端中继与配额/撤权即时销毁', async t => {
  // 校验 SSRF IP 黑名单（含 AWS/阿里云元数据 169.254.169.254）
  assert.equal(isDeniedPeerIp('169.254.169.254'), true);
  assert.equal(isDeniedPeerIp('127.0.0.1'), true);
  assert.equal(isDeniedPeerIp('10.0.0.5'), true);
  assert.equal(isDeniedPeerIp('172.16.0.1'), true);
  assert.equal(isDeniedPeerIp('192.168.1.1'), true);
  assert.equal(isDeniedPeerIp('100.64.0.1'), true);
  assert.equal(isDeniedPeerIp('::1'), true);
  assert.equal(isDeniedPeerIp('8.8.8.8'), false);
  assert.equal(isDeniedPeerIp('120.79.245.103'), false);

  const secret = 'test-turn-shared-secret-value-0123456789abcdef';
  const makeCred = () => {
    const exp = Math.floor(Date.now() / 1000) + 600;
    const username = `${exp}:${crypto.randomBytes(8).toString('hex')}`;
    const password = crypto.createHmac('sha1', secret).update(username).digest('base64');
    return { username, password, expiresAt: exp };
  };

  // 1. 先测试默认公网模式（allowLocalPeers=false）下 SSRF 防护拦截 169.254.169.254 / 127.0.0.1 / 10.0.0.1
  const ssrfTurn = await createTurnServer({
    listen: '127.0.0.1', port: 0, publicIp: '127.0.0.1', realm: 'c.aasc.us', readSecret: () => secret
  });
  t.after(() => ssrfTurn.close());

  const ssrfSock = dgram.createSocket('udp4');
  await new Promise(resolve => ssrfSock.bind(0, '127.0.0.1', resolve));
  t.after(() => ssrfSock.close());

  // 同端口响应标准 STUN Binding
  const stunTx = crypto.randomBytes(12);
  const stunReq = Buffer.alloc(20);
  stunReq.writeUInt16BE(0x0001, 0);
  stunReq.writeUInt32BE(0x2112a442, 4);
  stunTx.copy(stunReq, 8);
  const stunResp = await udpExchange(ssrfSock, stunReq, ssrfTurn.address.port);
  assert.equal(stunResp.readUInt16BE(0), 0x0101);
  assert.deepEqual(stunResp.subarray(8, 20), stunTx);

  const cSsrf = makeCred();
  const allocSsrf = await allocateOnTurn(ssrfSock, ssrfTurn.address.port, cSsrf.username, cSsrf.password);
  assert.equal(allocSsrf.resp.readUInt16BE(0), 0x0103);

  for (const deniedIp of ['169.254.169.254', '127.0.0.1', '10.0.0.1', '192.168.1.1']) {
    const tx = crypto.randomBytes(12);
    const permReq = buildMessage(0x0008, tx, [
      encodeXorAddress(0x0012, deniedIp, 9999, tx),
      encodeAttr(0x0006, Buffer.from(cSsrf.username, 'utf8')),
      encodeAttr(0x0014, Buffer.from(allocSsrf.realm, 'utf8')),
      encodeAttr(0x0015, Buffer.from(allocSsrf.nonce, 'utf8'))
    ], allocSsrf.key);
    const permResp = await udpExchange(ssrfSock, permReq, ssrfTurn.address.port);
    assert.equal(permResp.readUInt16BE(0), 0x0118);
    assert.equal(parseErrorCode(parseStunAttributes(permResp)), 403);
  }

  // 2. 开启 allowLocalPeers 测试双端完整 Send/Data + ChannelData 双向转发、配额 486 与撤权即时销毁
  const relayTurn = await createTurnServer({
    listen: '127.0.0.1', port: 0, publicIp: '127.0.0.1', realm: 'c.aasc.us',
    maxAllocations: 2, allowLocalPeers: true, readSecret: () => secret
  });
  t.after(() => relayTurn.close());

  const sockA = dgram.createSocket('udp4');
  const sockB = dgram.createSocket('udp4');
  const sockC = dgram.createSocket('udp4');
  await Promise.all([
    new Promise(r => sockA.bind(0, '127.0.0.1', r)),
    new Promise(r => sockB.bind(0, '127.0.0.1', r)),
    new Promise(r => sockC.bind(0, '127.0.0.1', r))
  ]);
  t.after(() => { sockA.close(); sockB.close(); sockC.close(); });

  const credA = makeCred();
  const credB = makeCred();
  const credC = makeCred();
  relayTurn.registerCredential(credA.username, { owner: 'alice', controller: 'aa', host: 'bb', expiresAt: credA.expiresAt });
  relayTurn.registerCredential(credB.username, { owner: 'alice', controller: 'aa', host: 'bb', expiresAt: credB.expiresAt });

  const allocA = await allocateOnTurn(sockA, relayTurn.address.port, credA.username, credA.password);
  const allocB = await allocateOnTurn(sockB, relayTurn.address.port, credB.username, credB.password);
  assert.equal(allocA.resp.readUInt16BE(0), 0x0103);
  assert.equal(allocB.resp.readUInt16BE(0), 0x0103);
  assert.equal(relayTurn.activeCount(), 2);

  // 超出 maxAllocations=2 时返回 486 Quota Reached
  const allocC = await allocateOnTurn(sockC, relayTurn.address.port, credC.username, credC.password);
  assert.equal(allocC.resp.readUInt16BE(0), 0x0113);
  assert.equal(parseErrorCode(allocC.attrs), 486);

  const relayAddrA = decodeXorIpPort(allocA.attrs.find(a => a.type === 0x0016).value);
  const relayAddrB = decodeXorIpPort(allocB.attrs.find(a => a.type === 0x0016).value);

  // A、B 互相 CreatePermission（按 RFC 5766 §9.1 使用 port=0，验证兼容 SIPSorcery 等客户端）后通过 Send/Data 互通
  for (const [sock, alloc, cred, target] of [[sockA, allocA, credA, relayAddrB], [sockB, allocB, credB, relayAddrA]]) {
    const tx = crypto.randomBytes(12);
    const req = buildMessage(0x0008, tx, [
      encodeXorAddress(0x0012, target.address, 0, tx),
      encodeAttr(0x0006, Buffer.from(cred.username, 'utf8')),
      encodeAttr(0x0014, Buffer.from(alloc.realm, 'utf8')),
      encodeAttr(0x0015, Buffer.from(alloc.nonce, 'utf8'))
    ], alloc.key);
    const resp = await udpExchange(sock, req, relayTurn.address.port);
    assert.equal(resp.readUInt16BE(0), 0x0108);
  }

  const sendPayload = Buffer.from('hello-via-turn-send-indication', 'utf8');
  const dataFromB = new Promise((resolve, reject) => {
    const tmr = setTimeout(() => reject(new Error('data_ind_timeout')), 2000);
    sockB.once('message', msg => { clearTimeout(tmr); resolve(msg); });
  });
  const txSend = crypto.randomBytes(12);
  sockA.send(buildMessage(0x0016, txSend, [
    encodeXorAddress(0x0012, relayAddrB.address, relayAddrB.port, txSend),
    encodeAttr(0x0013, sendPayload)
  ]), relayTurn.address.port, '127.0.0.1');
  const indMsg = await dataFromB;
  assert.equal(indMsg.readUInt16BE(0), 0x0017);
  const indAttrs = parseStunAttributes(indMsg);
  assert.deepEqual(indAttrs.find(a => a.type === 0x0013).value, sendPayload);

  // A、B 绑定 ChannelBind 0x4001 后通过紧凑 ChannelData 双向转发
  for (const [sock, alloc, cred, target] of [[sockA, allocA, credA, relayAddrB], [sockB, allocB, credB, relayAddrA]]) {
    const tx = crypto.randomBytes(12);
    const ch = Buffer.from([0x40, 0x01, 0x00, 0x00]);
    const req = buildMessage(0x0009, tx, [
      encodeAttr(0x000c, ch),
      encodeXorAddress(0x0012, target.address, target.port, tx),
      encodeAttr(0x0006, Buffer.from(cred.username, 'utf8')),
      encodeAttr(0x0014, Buffer.from(alloc.realm, 'utf8')),
      encodeAttr(0x0015, Buffer.from(alloc.nonce, 'utf8'))
    ], alloc.key);
    const resp = await udpExchange(sock, req, relayTurn.address.port);
    assert.equal(resp.readUInt16BE(0), 0x0109);
  }

  const chPayload = Buffer.from('fast-channel-data-frame-1234', 'utf8');
  const chRecv = new Promise((resolve, reject) => {
    const tmr = setTimeout(() => reject(new Error('ch_data_timeout')), 2000);
    sockA.once('message', msg => { clearTimeout(tmr); resolve(msg); });
  });
  const chFrame = Buffer.alloc(4 + chPayload.length);
  chFrame.writeUInt16BE(0x4001, 0);
  chFrame.writeUInt16BE(chPayload.length, 2);
  chPayload.copy(chFrame, 4);
  sockB.send(chFrame, relayTurn.address.port, '127.0.0.1');
  const receivedCh = await chRecv;
  assert.equal(receivedCh.readUInt16BE(0), 0x4001);
  assert.deepEqual(receivedCh.subarray(4, 4 + receivedCh.readUInt16BE(2)), chPayload);

  // 按账号撤销：所有活动分配毫秒级销毁，后续 Refresh 返回 401
  relayTurn.revoke({ owner: 'alice' });
  assert.equal(relayTurn.activeCount(), 0);
  const txRef = crypto.randomBytes(12);
  const refReq = buildMessage(0x0004, txRef, [
    encodeAttr(0x000d, Buffer.from([0, 0, 0, 120])),
    encodeAttr(0x0006, Buffer.from(credA.username, 'utf8')),
    encodeAttr(0x0014, Buffer.from(allocA.realm, 'utf8')),
    encodeAttr(0x0015, Buffer.from(allocA.nonce, 'utf8'))
  ], allocA.key);
  const refResp = await udpExchange(sockA, refReq, relayTurn.address.port);
  assert.equal(refResp.readUInt16BE(0), 0x0114);
  assert.equal(parseErrorCode(parseStunAttributes(refResp)), 401);
});

test('同域名反代 --base-path /vd-relay + 受信代理密钥 mTLS 头 + 内置 TURN 联动撤权', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-proxy-turn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const admin = makeCert(dir, 'admin');
  const aliceHost = makeCert(dir, 'alice-host');
  const aliceCtrl = makeCert(dir, 'alice-ctrl');
  const proxySecret = 'proxy-shared-secret-token-0123456789abcdef';
  const proxySecretFile = path.join(dir, 'proxy.secret');
  fs.writeFileSync(proxySecretFile, proxySecret + '\n', { mode: 0o600 });

  const turnSecret = 'turn-shared-secret-token-abcdef0123456789';
  const turnSecretFile = path.join(dir, 'turn.secret');
  fs.writeFileSync(turnSecretFile, turnSecret + '\n', { mode: 0o600 });

  const authFile = path.join(dir, 'auth-accounts.json');
  const dataFile = path.join(dir, 'directory.json');
  const store = new AccountStore(authFile);
  const secretAlice = generateTotpSecret();
  await store.createAccount({ account: 'alice', password: 'alice-proxy-pass-1', totpSecret: secretAlice, recoveryHashes: generateRecoveryCodes(4).hashes });

  // 反代模式拒绝非回环监听
  await assert.rejects(() => createServer({
    listen: '0.0.0.0', port: 0, admin: admin.fp, data: dataFile, authAccounts: authFile,
    trustedProxySecretFile: proxySecretFile, basePath: '/vd-relay'
  }), /proxy_requires_loopback/);
  assert.equal(startupCode(new Error('proxy_requires_loopback')), 'proxy_requires_loopback');

  const server = await createServer({
    listen: '127.0.0.1', port: 0, admin: admin.fp, data: dataFile, authAccounts: authFile,
    allowEnroll: true, rendezvous: true,
    basePath: '/vd-relay', trustedProxySecretFile: proxySecretFile,
    builtinTurn: true, stunListen: '127.0.0.1', stunPort: 0, turnPublicIp: '127.0.0.1',
    turnUrl: 'turn:c.aasc.us:443?transport=udp', turnTcpFallback: true, turnSecretFile, turnRealm: 'c.aasc.us',
    allowLocalTurnPeers: true
  });
  t.after(() => server.close());
  const baseWs = `ws://127.0.0.1:${server.address.port}`;

  // 1. 缺失或伪造代理共享密钥、缺失客户端证书或访问非 /vd-relay 路径必须全部拒绝
  await assert.rejects(() => connectProxyWs(`${baseWs}/vd-relay/enroll`, { 'x-aasc-client-cert': aliceHost.apacheFlattened }));
  await assert.rejects(() => connectProxyWs(`${baseWs}/vd-relay/enroll`, { 'x-aasc-proxy-secret': 'wrong-secret-0123456789abcdef01234567', 'x-aasc-client-cert': aliceHost.apacheFlattened }));
  await assert.rejects(() => connectProxyWs(`${baseWs}/enroll`, { 'x-aasc-proxy-secret': proxySecret, 'x-aasc-client-cert': aliceHost.apacheFlattened }));

  // 2. 通过 /vd-relay/enroll 绑定 aliceHost 与 aliceCtrl（模拟 Apache 空格折叠的 SSL_CLIENT_CERT）
  async function proxyEnroll(identity, name, role, offset) {
    const ws = await connectProxyWs(`${baseWs}/vd-relay/enroll`, {
      'x-aasc-proxy-secret': proxySecret,
      'x-aasc-client-cert': identity.apacheFlattened,
      'x-forwarded-for': '203.0.113.10'
    });
    const res = await rpc(ws, { type: 'device.enroll', id: 'pe1', account: 'alice', password: 'alice-proxy-pass-1', totp: totpCode(secretAlice, Date.now(), offset), name, role });
    ws.terminate();
    return res;
  }
  assert.equal((await proxyEnroll(aliceHost, 'Alice PC', 'host', -1)).type, 'device.result');
  assert.equal((await proxyEnroll(aliceCtrl, 'Alice Laptop', 'controller', 0)).type, 'device.result');

  // 3. 通过 /vd-relay/devices 查询列表 + 建立完整 /vd-relay/rendezvous/{host,controller,data} 路由 + /vd-relay/rendezvous/ice 申请内置 TURN 凭证并成功 Allocate
  const ctrlHeaders = { 'x-aasc-proxy-secret': proxySecret, 'x-aasc-client-cert': aliceCtrl.apacheFlattened };
  const hostHeaders = { 'x-aasc-proxy-secret': proxySecret, 'x-aasc-client-cert': aliceHost.apacheFlattened };

  const ctrlWs = await connectProxyWs(`${baseWs}/vd-relay/devices`, ctrlHeaders);
  t.after(() => ctrlWs.terminate());
  const list = await rpc(ctrlWs, { type: 'device.list', id: 'pl1' });
  assert.equal(list.data.length, 2);

  const { ws: hostCtrlWs, first: hostReady } = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${baseWs}/vd-relay/rendezvous/host`, { headers: hostHeaders, handshakeTimeout: 5000 });
    const tmr = setTimeout(() => reject(new Error('host_ready_timeout')), 3000);
    ws.once('error', err => { clearTimeout(tmr); reject(err); });
    ws.once('message', b => { clearTimeout(tmr); resolve({ ws, first: JSON.parse(b.toString('utf8')) }); });
  });
  t.after(() => hostCtrlWs.terminate());
  assert.equal(hostReady.type, 'route.host.ready');

  const offerPromise = new Promise((resolve, reject) => {
    const tmr = setTimeout(() => reject(new Error('offer_timeout')), 3000);
    hostCtrlWs.once('message', b => { clearTimeout(tmr); resolve(JSON.parse(b.toString('utf8'))); });
  });
  const routeCtrlWs = await connectProxyWs(`${baseWs}/vd-relay/rendezvous/controller`, ctrlHeaders);
  t.after(() => routeCtrlWs.terminate());
  const ctrlRouteReady = new Promise((resolve, reject) => {
    const tmr = setTimeout(() => reject(new Error('ctrl_route_timeout')), 3000);
    routeCtrlWs.once('message', b => { clearTimeout(tmr); resolve(JSON.parse(b.toString('utf8'))); });
  });
  routeCtrlWs.send(JSON.stringify({ type: 'route.open', host: aliceHost.fp }));
  const offer = await offerPromise;
  assert.equal(offer.type, 'route.offer');

  const hostDataWs = await connectProxyWs(`${baseWs}/vd-relay/rendezvous/data`, hostHeaders);
  t.after(() => hostDataWs.terminate());
  const hostDataReady = await rpc(hostDataWs, { type: 'route.attach', route: offer.route });
  assert.equal(hostDataReady.type, 'route.ready');
  assert.equal((await ctrlRouteReady).type, 'route.ready');

  // 同一路由上，普通用户不能用 UDP、TCP 或伪造的管理员字段申请中转。
  for (const tcp of [false, true]) {
    const denied = await connectProxyWs(`${baseWs}/vd-relay/rendezvous/ice`, ctrlHeaders);
    const result = await rpc(denied, { type: 'turn.request', peer: aliceHost.fp, tcp, isAdmin: true });
    assert.equal(result.error, 'unavailable');
    denied.terminate();
  }
  await store.setRole('alice', 'admin');
  const iceWs = await connectProxyWs(`${baseWs}/vd-relay/rendezvous/ice`, ctrlHeaders);
  const ticket = await rpc(iceWs, { type: 'turn.request', peer: aliceHost.fp, tcp: false });
  iceWs.terminate();
  assert.equal(ticket.type, 'turn.ready');
  assert.equal(ticket.url, 'turn:c.aasc.us:443?transport=udp');

  const clientUdp = dgram.createSocket('udp4');
  await new Promise(r => clientUdp.bind(0, '127.0.0.1', r));
  t.after(() => clientUdp.close());
  const alloc = await allocateOnTurn(clientUdp, server.stunAddress.port, ticket.username, ticket.credential, 'c.aasc.us');
  assert.equal(alloc.resp.readUInt16BE(0), 0x0103);
  assert.equal(server.builtinTurn.activeCount(), 1);

  // 降级后立即回收内置分配，宿主也不能再凭之前的配对领票。直达路由保持在线。
  await store.setRole('alice', 'user');
  server.accounts.refresh();
  assert.equal(server.builtinTurn.activeCount(), 0);
  assert.equal(routeCtrlWs.readyState, WebSocket.OPEN);
  const hostIce = await connectProxyWs(`${baseWs}/vd-relay/rendezvous/ice`, hostHeaders);
  assert.equal((await rpc(hostIce, { type: 'turn.request', peer: aliceCtrl.fp })).error, 'unavailable');
  hostIce.terminate();

  // 4. 停用 alice 账号 → 控制端目录、反向路由断开且内置 TURN 分配立即清零
  const closed = Promise.all([
    new Promise(resolve => ctrlWs.once('close', resolve)),
    new Promise(resolve => routeCtrlWs.once('close', resolve))
  ]);
  await store.setEnabled('alice', false);
  server.accounts.refresh();
  await closed;
  assert.equal(server.builtinTurn.activeCount(), 0);
});

test('一次性扫码绑定令牌单次消费与宿主只读网关元数据下发隔离', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-qr-bind-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const admin = makeCert(dir, 'admin');
  const aliceHost = makeCert(dir, 'alice-host');
  const alicePhone = makeCert(dir, 'alice-phone');
  const attacker = makeCert(dir, 'attacker');
  const gatewayFp = 'a'.repeat(64);
  const proxySecret = 'proxy-qr-secret-token-0123456789abcdef01';
  const proxySecretFile = path.join(dir, 'proxy.secret');
  fs.writeFileSync(proxySecretFile, proxySecret + '\n', { mode: 0o600 });

  const authFile = path.join(dir, 'auth-accounts.json');
  const dataFile = path.join(dir, 'directory.json');
  const store = new AccountStore(authFile);
  await store.createAccount({ account: 'alice', password: 'alice-qr-pass-123', totpSecret: generateTotpSecret(), recoveryHashes: generateRecoveryCodes(4).hashes });

  const server = await createServer({
    listen: '127.0.0.1', port: 0, admin: admin.fp, data: dataFile, authAccounts: authFile,
    allowEnroll: true, rendezvous: true, basePath: '/vd-relay', trustedProxySecretFile: proxySecretFile
  });
  t.after(() => server.close());
  const baseWs = `ws://127.0.0.1:${server.address.port}`;

  // 1. CLI 签发两个一次性绑定令牌（分别限 host 与 controller）并验证二维码 URI 格式
  const hostIssued = await store.issueEnrollToken({ account: 'alice', role: 'host', ttlSeconds: 300 });
  const ctrlIssued = await store.issueEnrollToken({ account: 'alice', role: 'controller', ttlSeconds: 300 });
  const bindUri = formatBindUri({ relay: 'wss://c.aasc.us/vd-relay/devices', pin: 'ca', stun: 'stun:c.aasc.us:443', token: ctrlIssued.token });
  assert.match(bindUri, /^aasc-bind:\/\/v1\?/);
  assert.ok(renderQrTerminal(bindUri).includes('█'));

  async function enrollWithToken(identity, token, name, role) {
    const ws = await connectProxyWs(`${baseWs}/vd-relay/enroll`, {
      'x-aasc-proxy-secret': proxySecret,
      'x-aasc-client-cert': identity.apacheFlattened,
      'x-forwarded-for': '198.51.100.20'
    });
    const res = await rpc(ws, { type: 'device.enroll', id: 'et1', enrollToken: token, name, role });
    ws.terminate();
    return res;
  }

  // 角色不匹配拒绝（且不消耗原令牌）
  const wrongRole = await enrollWithToken(aliceHost, ctrlIssued.token, 'Wrong', 'host');
  assert.equal(wrongRole.type, 'device.error');
  assert.equal(wrongRole.error, 'auth_failed');

  // 合法一次性绑定成功
  assert.equal((await enrollWithToken(aliceHost, hostIssued.token, 'Alice PC', 'host')).type, 'device.result');
  const phoneRes = await enrollWithToken(alicePhone, ctrlIssued.token, 'Alice Phone', 'controller');
  assert.equal(phoneRes.type, 'device.result');
  assert.equal(phoneRes.data.method, 'enroll_token');

  // 同一令牌二次重放必须拒绝
  const replay = await enrollWithToken(attacker, ctrlIssued.token, 'Evil', 'controller');
  assert.equal(replay.type, 'device.error');
  assert.equal(replay.error, 'auth_failed');

  // 2. 宿主连接 /vd-relay/rendezvous/host 并上报只读网关元数据 → 手机端 device.list 立即看到 reverseOnline + gateway
  const hostHeaders = { 'x-aasc-proxy-secret': proxySecret, 'x-aasc-client-cert': aliceHost.apacheFlattened };
  const phoneHeaders = { 'x-aasc-proxy-secret': proxySecret, 'x-aasc-client-cert': alicePhone.apacheFlattened };

  const { ws: hostWs } = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${baseWs}/vd-relay/rendezvous/host`, { headers: hostHeaders, handshakeTimeout: 5000 });
    const tmr = setTimeout(() => reject(new Error('host_ready_timeout')), 3000);
    ws.once('error', err => { clearTimeout(tmr); reject(err); });
    ws.once('message', () => { clearTimeout(tmr); resolve({ ws }); });
  });
  t.after(() => hostWs.terminate());
  hostWs.send(JSON.stringify({ type: 'route.host.meta', gateway: { name: 'gateway.local', port: 38961, fingerprint: gatewayFp } }));
  await new Promise(r => setTimeout(r, 100));

  const phoneWs = await connectProxyWs(`${baseWs}/vd-relay/devices`, phoneHeaders);
  t.after(() => phoneWs.terminate());
  const list1 = await rpc(phoneWs, { type: 'device.list', id: 'gl1' });
  const hostItem = list1.data.find(d => d.id === aliceHost.fp);
  assert.equal(hostItem.online, true);
  assert.equal(hostItem.reverseOnline, true);
  assert.deepEqual(hostItem.gateway, { name: 'gateway.local', port: 38961, fingerprint: gatewayFp });

  // 宿主断开后自动清除 reverseOnline 与 gateway
  const hostClosed = new Promise(resolve => hostWs.once('close', resolve));
  hostWs.close();
  await hostClosed;
  await new Promise(r => setTimeout(r, 80));
  const list2 = await rpc(phoneWs, { type: 'device.list', id: 'gl2' });
  const hostAfter = list2.data.find(d => d.id === aliceHost.fp);
  assert.equal(hostAfter.reverseOnline, false);
  assert.equal(hostAfter.gateway, undefined);
});
