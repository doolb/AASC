'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const WebSocket = require('ws');
const { createServer, startupCode } = require('../src/server.cjs');
const { Directory } = require('../src/directory.cjs');
const {
  AccountStore,
  generateTotpSecret,
  totpCode,
  totpUri,
  generateRecoveryCodes
} = require('../src/auth-accounts.cjs');

function makeCert(dir, name, san = 'IP:127.0.0.1') {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  const args = [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', `/CN=${name}`,
    '-addext', `subjectAltName=${san}`,
    '-keyout', key, '-out', cert
  ];
  execFileSync('openssl', args, { stdio: 'ignore' });
  fs.chmodSync(key, 0o600);
  const raw = new crypto.X509Certificate(fs.readFileSync(cert)).raw;
  const fp = crypto.createHash('sha256').update(raw).digest('hex');
  return { key, cert, fp };
}

function connectWs(url, ca, identity, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers,
      ca: fs.readFileSync(ca),
      cert: fs.readFileSync(identity.cert),
      key: fs.readFileSync(identity.key),
      handshakeTimeout: 5000
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function rpc(ws, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rpc_timeout')), 5000);
    const closed = () => { clearTimeout(timer); reject(new Error('closed')); };
    ws.once('message', buf => {
      ws.off('close', closed);
      clearTimeout(timer);
      resolve(JSON.parse(buf.toString('utf8')));
    });
    ws.once('close', closed);
    ws.send(JSON.stringify(message));
  });
}

test('RFC 6238 TOTP 测试向量、±1 窗口、重放防重、恢复码一次性消耗与双维度防爆破', async t => {
  // RFC 6238 Appendix B SHA1 向量：secret="12345678901234567890" (Base32: GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ)
  const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totpCode(rfcSecret, 59 * 1000), '287082');
  assert.equal(totpCode(rfcSecret, 1111111109 * 1000), '081804');
  assert.equal(totpCode(rfcSecret, 1234567890 * 1000), '005924');
  assert.match(totpUri('alice', rfcSecret, 'AASC-Relay'), /^otpauth:\/\/totp\/AASC-Relay:alice\?secret=/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-2fa-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 1_760_000_000_000;
  const store = new AccountStore(path.join(dir, 'auth-accounts.json'), () => now);
  const secretAlice = generateTotpSecret();
  const secretBob = generateTotpSecret();
  const recAlice = generateRecoveryCodes(8);
  const recBob = generateRecoveryCodes(8);

  await store.createAccount({ account: 'alice', password: 'alice-strong-pass-1', totpSecret: secretAlice, recoveryHashes: recAlice.hashes });
  await store.createAccount({ account: 'bob', password: 'bob-strong-pass-2', totpSecret: secretBob, recoveryHashes: recBob.hashes });

  // 正常 TOTP 通过，同一时间窗同码重放必须拒绝
  const code0 = totpCode(secretAlice, now, 0);
  const ok = await store.verify({ account: 'alice', password: 'alice-strong-pass-1', totp: code0, clientIp: '10.0.0.1' });
  assert.equal(ok.account, 'alice');
  assert.equal(ok.method, 'totp');
  await assert.rejects(() => store.verify({ account: 'alice', password: 'alice-strong-pass-1', totp: code0, clientIp: '10.0.0.1' }), /auth_failed/);

  // 容忍 ±1 时间窗
  const codePrev = totpCode(secretAlice, now, -1);
  const okPrev = await store.verify({ account: 'alice', password: 'alice-strong-pass-1', totp: codePrev, clientIp: '10.0.0.1' });
  assert.equal(okPrev.account, 'alice');

  // 恢复码只能消耗一次，二次使用失败
  const okRec = await store.verify({ account: 'alice', password: 'alice-strong-pass-1', recoveryCode: recAlice.codes[0], clientIp: '10.0.0.2' });
  assert.equal(okRec.method, 'recovery');
  await assert.rejects(() => store.verify({ account: 'alice', password: 'alice-strong-pass-1', recoveryCode: recAlice.codes[0], clientIp: '10.0.0.2' }), /auth_failed/);

  // 双维度限流：攻击者连续爆破 bob（5 次失败锁定 bob），绝不影响不同 IP 的 alice 正常登录
  for (let i = 0; i < 5; i++) {
    await assert.rejects(() => store.verify({ account: 'bob', password: 'wrong-password-xxx', totp: '000000', clientIp: '198.51.100.9' }), /auth_failed/);
  }
  await assert.rejects(() => store.verify({ account: 'bob', password: 'bob-strong-pass-2', totp: totpCode(secretBob, now), clientIp: '198.51.100.88' }), /rate_limited/);

  // 高并发多 IP 刷满 ipFailures（>4096）只淘汰最老 IP 项，绝不清空 acctFailures 中 bob 的 15 分钟锁定
  for (let i = 0; i < 4200; i++) {
    store.recordFailure(store.ipFailures, `ip:100.64.${(i >> 8) & 255}.${i & 255}`, now, true);
  }
  assert.ok(store.ipFailures.size <= 4096, 'ipFailures 应维持有界上限');
  await assert.rejects(() => store.verify({ account: 'bob', password: 'bob-strong-pass-2', totp: totpCode(secretBob, now), clientIp: '198.51.100.99' }), /rate_limited/);

  // 异步 scrypt 不阻塞事件循环：并发验密期间定时器可按时触发
  let timerFired = false;
  const tick = new Promise(resolve => setTimeout(() => { timerFired = true; resolve(); }, 5));
  await Promise.all([
    tick,
    assert.rejects(() => store.verify({ account: 'nonexistent-user', password: 'wrong-password-xxx', totp: '000000', clientIp: '203.0.113.77' }), /auth_failed/)
  ]);
  assert.equal(timerFired, true);

  now += 35_000;
  const aliceStillOk = await store.verify({ account: 'alice', password: 'alice-strong-pass-1', totp: totpCode(secretAlice, now), clientIp: '203.0.113.5' });
  assert.equal(aliceStillOk.account, 'alice');
});

test('多账号 2FA 首次 /enroll 绑定、1B 同账号自动授权、跨账号硬隔离、自助提权与停用即时断链', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-2fa-srv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const srvCert = makeCert(dir, 'server');
  const admin = makeCert(dir, 'admin');
  const aliceHost = makeCert(dir, 'alice-host');
  const aliceCtrl = makeCert(dir, 'alice-ctrl');
  const bobHost = makeCert(dir, 'bob-host');
  const bobCtrl = makeCert(dir, 'bob-ctrl');
  const grantPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const grantKeyFile = path.join(dir, 'grant.key');
  fs.writeFileSync(grantKeyFile, grantPair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

  const authFile = path.join(dir, 'auth-accounts.json');
  const dataFile = path.join(dir, 'directory.json');

  // 未提供 --auth-accounts 时，禁止启用 --public-bind 与 --allow-enroll
  await assert.rejects(() => createServer({
    listen: '0.0.0.0', port: 0, cert: srvCert.cert, key: srvCert.key, admin: admin.fp, data: dataFile, publicBind: true
  }), /public_bind_requires_2fa/);
  await assert.rejects(() => createServer({
    listen: '127.0.0.1', port: 0, cert: srvCert.cert, key: srvCert.key, admin: admin.fp, data: dataFile, allowEnroll: true
  }), /enroll_requires_2fa/);
  assert.equal(startupCode(new Error('public_bind_requires_2fa')), 'public_bind_requires_2fa');

  // 本机 CLI 方式初始化 alice 与 bob 两个独立账号（无网络建号接口）
  const store = new AccountStore(authFile);
  const secretAlice = generateTotpSecret();
  const secretBob = generateTotpSecret();
  await store.createAccount({ account: 'alice', password: 'alice-pass-12345', totpSecret: secretAlice, recoveryHashes: generateRecoveryCodes(4).hashes });
  await store.createAccount({ account: 'bob', password: 'bob-pass-67890', totpSecret: secretBob, recoveryHashes: generateRecoveryCodes(4).hashes });

  const server = await createServer({
    listen: '127.0.0.1', port: 0, cert: srvCert.cert, key: srvCert.key, admin: admin.fp, data: dataFile,
    grantKey: grantKeyFile, rendezvous: true, authAccounts: authFile, allowEnroll: true, publicBind: true
  });
  t.after(() => server.close());
  const baseUrl = `wss://127.0.0.1:${server.address.port}`;

  // 1. 首次 2FA /enroll 绑定 alice-host、alice-ctrl、bob-host、bob-ctrl（mTLS 证书证明私钥）
  async function enroll(identity, account, password, secret, name, role, stepOffset = 0) {
    const ws = await connectWs(`${baseUrl}/enroll`, srvCert.cert, identity);
    const reply = await rpc(ws, { type: 'device.enroll', id: 'e1', account, password, totp: totpCode(secret, Date.now(), stepOffset), name, role });
    ws.terminate();
    return reply;
  }

  const r1 = await enroll(aliceHost, 'alice', 'alice-pass-12345', secretAlice, 'Alice PC', 'host', -1);
  assert.equal(r1.type, 'device.result');
  assert.equal(r1.data.owner, 'alice');
  const r2 = await enroll(aliceCtrl, 'alice', 'alice-pass-12345', secretAlice, 'Alice Phone', 'controller', 0);
  assert.equal(r2.type, 'device.result');
  assert.equal(r2.data.owner, 'alice');

  // bob 不能抢占已归属 alice 的设备指纹
  const hijack = await enroll(aliceHost, 'bob', 'bob-pass-67890', secretBob, 'Stolen PC', 'host', -1);
  assert.equal(hijack.type, 'device.error');
  assert.equal(hijack.error, 'identity_in_use');

  const r3 = await enroll(bobHost, 'bob', 'bob-pass-67890', secretBob, 'Bob PC', 'host', 0);
  assert.equal(r3.type, 'device.result');
  const r4 = await enroll(bobCtrl, 'bob', 'bob-pass-67890', secretBob, 'Bob Phone', 'controller', 1);
  assert.equal(r4.type, 'device.result');

  // 持久化目录必须升级至 v5，防止旧版 Relay 忽略 owner 字段
  const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.equal(persisted.version, 5);
  const tamperedV4 = path.join(dir, 'tampered-v4.json');
  fs.writeFileSync(tamperedV4, JSON.stringify({ ...persisted, version: 4 }), { mode: 0o600 });
  await assert.rejects(() => new Directory(tamperedV4, admin.fp).load(), /invalid_directory/);

  // 2. 日常 mTLS 登录（无需再输 2FA）：验证决策 1B 自动同账号授权 + 跨账号绝对不可见
  const aliceWs = await connectWs(`${baseUrl}/devices`, srvCert.cert, aliceCtrl);
  t.after(() => aliceWs.terminate());
  const bobWs = await connectWs(`${baseUrl}/devices`, srvCert.cert, bobCtrl);
  t.after(() => bobWs.terminate());

  const aliceList = await rpc(aliceWs, { type: 'device.list', id: 'l1' });
  const aliceIds = aliceList.data.map(d => d.id).sort();
  assert.deepEqual(aliceIds, [aliceCtrl.fp, aliceHost.fp].sort());
  const aliceHostEntry = aliceList.data.find(d => d.id === aliceHost.fp);
  assert.equal(aliceHostEntry.access, 'original.control');
  assert.deepEqual(aliceHostEntry.scopes, ['media', 'input', 'clipboard', 'telemetry', 'files.read', 'files.write', 'port.forward']);

  // alice 可以为同账号宿主签发原协议与插件短期凭证，但试图为 bobHost 签发必遭拒绝
  const challenge = crypto.randomBytes(32).toString('base64url');
  const okGrant = await rpc(aliceWs, { type: 'device.connection.grant', id: 'g1', host: aliceHost.fp, challenge, purpose: 'plugin.session' });
  assert.equal(okGrant.type, 'device.result');
  assert.deepEqual(okGrant.data.scopes, ['media', 'input', 'clipboard', 'telemetry', 'files.read', 'files.write', 'port.forward']);

  const crossGrant = await rpc(aliceWs, { type: 'device.connection.grant', id: 'g2', host: bobHost.fp, challenge });
  assert.equal(crossGrant.type, 'device.error');
  assert.equal(crossGrant.error, 'access_denied');

  // 3. 账号内自助管理：未 2FA 提权前不能修改权限；提权后可收紧自己设备 scopes，但操作 bob 一律 forbidden
  const beforeElevate = await rpc(aliceWs, { type: 'device.permission.set', id: 'p0', controller: aliceCtrl.fp, host: aliceHost.fp, allowed: true, scopes: ['media'] });
  assert.equal(beforeElevate.type, 'device.error');
  assert.equal(beforeElevate.error, 'forbidden');

  const elevated = await rpc(aliceWs, { type: 'auth.2fa.verify', id: 'v1', password: 'alice-pass-12345', totp: totpCode(secretAlice, Date.now(), 1) });
  assert.equal(elevated.type, 'device.result');
  assert.equal(elevated.data.elevated, true);
  assert.equal(elevated.data.owner, 'alice');

  const tightenOwn = await rpc(aliceWs, { type: 'device.permission.set', id: 'p1', controller: aliceCtrl.fp, host: aliceHost.fp, allowed: true, scopes: ['media'] });
  assert.equal(tightenOwn.type, 'device.result');
  assert.deepEqual(tightenOwn.data.scopes, ['media']);

  const crossRename = await rpc(aliceWs, { type: 'device.rename', id: 'r1', deviceId: bobHost.fp, name: 'Hacked' });
  assert.equal(crossRename.type, 'device.error');
  assert.equal(crossRename.error, 'forbidden');

  const crossPerm = await rpc(aliceWs, { type: 'device.permission.set', id: 'p2', controller: aliceCtrl.fp, host: bobHost.fp, allowed: true });
  assert.equal(crossPerm.type, 'device.error');
  assert.equal(crossPerm.error, 'forbidden');

  // 4. 本机 CLI 停用 bob 账号 → bob 在线连接立即断开且禁止重连，alice 保持正常
  const bobClosed = new Promise(resolve => bobWs.once('close', resolve));
  await store.setEnabled('bob', false);
  server.accounts.refresh();
  await bobClosed;

  await assert.rejects(() => connectWs(`${baseUrl}/devices`, srvCert.cert, bobCtrl));
  const alicePing = await rpc(aliceWs, { type: 'device.ping', id: 'ping1' });
  assert.equal(alicePing.data.online, true);
});

test('管理员角色、邀请注册与 APK 管理接口权限隔离', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-admin-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const authFile = path.join(dir, 'auth-accounts.json');
  const dataFile = path.join(dir, 'devices.json');
  const grantPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const grantKeyFile = path.join(dir, 'grant.key');
  fs.writeFileSync(grantKeyFile, grantPair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

  const srvCert = makeCert(dir, 'server');
  const rootAdmin = makeCert(dir, 'root-admin');
  const adminPhone = makeCert(dir, 'admin-phone');
  const guestPhone = makeCert(dir, 'guest-phone');
  const secondAdminPhone = makeCert(dir, 'second-admin-phone');

  const store = new AccountStore(authFile);
  const adminSecret = generateTotpSecret();
  const bossSecret = generateTotpSecret();
  await store.createAccount({ account: 'admin1', password: 'admin-pass-12345', totpSecret: adminSecret, recoveryHashes: generateRecoveryCodes(4).hashes });
  await store.createAccount({ account: 'boss2', password: 'boss2-pass-12345', totpSecret: bossSecret, recoveryHashes: generateRecoveryCodes(4).hashes });
  assert.equal(store.isAdmin('admin1'), false);
  await store.setRole('admin1', 'admin');
  await store.setRole('boss2', 'admin');
  assert.equal(store.isAdmin('admin1'), true);

  // 非管理员禁止签发注册邀请
  const tempUserSecret = generateTotpSecret();
  await store.createAccount({ account: 'plainuser', password: 'plain-pass-12345', totpSecret: tempUserSecret, recoveryHashes: generateRecoveryCodes(4).hashes });
  await assert.rejects(() => store.issueRegisterInvite({ issuedBy: 'plainuser' }), /forbidden/);

  // 管理员降级后，之前签发的邀请自动失效
  const doomedInvite = await store.issueRegisterInvite({ issuedBy: 'boss2', ttlSeconds: 300 });
  await store.setRole('boss2', 'user');
  const doomedTotp = generateTotpSecret();
  await assert.rejects(
    () => store.registerWithInvite({
      token: doomedInvite.token,
      account: 'charlie',
      password: 'charlie-pass-12345',
      totpSecret: doomedTotp,
      totp: totpCode(doomedTotp, Date.now(), 0),
      clientIp: '10.0.0.9'
    }),
    /invite_invalid/
  );
  await store.setRole('boss2', 'admin');

  const server = await createServer({
    listen: '127.0.0.1', port: 0, cert: srvCert.cert, key: srvCert.key, admin: rootAdmin.fp, data: dataFile,
    grantKey: grantKeyFile, rendezvous: true, authAccounts: authFile, allowEnroll: true, publicBind: true
  });
  t.after(() => server.close());
  const baseUrl = `wss://127.0.0.1:${server.address.port}`;

  // 管理员手机先通过常规 2FA /enroll 绑定
  const enrollAdminWs = await connectWs(`${baseUrl}/enroll`, srvCert.cert, adminPhone);
  const enrolledAdmin = await rpc(enrollAdminWs, {
    type: 'device.enroll', id: 'ea1',
    account: 'admin1', password: 'admin-pass-12345', totp: totpCode(adminSecret, Date.now(), 0),
    name: 'Admin Phone', role: 'controller'
  });
  enrollAdminWs.terminate();
  assert.equal(enrolledAdmin.type, 'device.result');

  const adminWs = await connectWs(`${baseUrl}/devices`, srvCert.cert, adminPhone);
  t.after(() => adminWs.terminate());

  // 1. account.profile 正确返回 isAdmin: true
  const adminProfile = await rpc(adminWs, { type: 'account.profile', id: 'prof1' });
  assert.equal(adminProfile.type, 'device.result');
  assert.equal(adminProfile.data.account, 'admin1');
  assert.equal(adminProfile.data.role, 'admin');
  assert.equal(adminProfile.data.isAdmin, true);

  // 2. 管理员签发带预设账号的注册邀请 + 另一条随后撤销的邀请
  const inv1 = await rpc(adminWs, { type: 'admin.invite.create', id: 'inv1', presetAccount: 'guest1', ttlSeconds: 600 });
  assert.equal(inv1.type, 'device.result');
  assert.equal(inv1.data.presetAccount, 'guest1');
  assert.ok(inv1.data.token.length >= 32);

  const inv2 = await rpc(adminWs, { type: 'admin.invite.create', id: 'inv2', ttlSeconds: 600 });
  assert.equal(inv2.type, 'device.result');
  const rev2 = await rpc(adminWs, { type: 'admin.invite.revoke', id: 'rev2', inviteId: inv2.data.inviteId });
  assert.equal(rev2.type, 'device.result');
  assert.equal(rev2.data.revoked, true);

  // 3. 未注册 APK 扫码走 /enroll account.register：账号名不匹配预设时不消费邀请
  const guestTotpSecret = generateTotpSecret();
  const mismatchWs = await connectWs(`${baseUrl}/enroll`, srvCert.cert, guestPhone);
  const mismatchRes = await rpc(mismatchWs, {
    type: 'account.register', id: 'reg-bad',
    inviteToken: inv1.data.token,
    account: 'wrongname',
    password: 'guest-pass-123456',
    totpSecret: guestTotpSecret,
    totp: totpCode(guestTotpSecret, Date.now(), 0),
    name: 'Guest Phone'
  });
  mismatchWs.terminate();
  assert.equal(mismatchRes.type, 'device.error');
  assert.equal(mismatchRes.error, 'account_mismatch');

  // 4. 正确账号名注册：一步建普通账号 + 绑定手机 mTLS 证书 + 返回 8 组恢复码
  const regWs = await connectWs(`${baseUrl}/enroll`, srvCert.cert, guestPhone);
  const regRes = await rpc(regWs, {
    type: 'account.register', id: 'reg-ok',
    inviteToken: inv1.data.token,
    account: 'guest1',
    password: 'guest-pass-123456',
    totpSecret: guestTotpSecret,
    totp: totpCode(guestTotpSecret, Date.now(), 0),
    name: 'Guest Phone'
  });
  regWs.terminate();
  assert.equal(regRes.type, 'device.result');
  assert.equal(regRes.data.registered, true);
  assert.equal(regRes.data.account, 'guest1');
  assert.equal(regRes.data.role, 'user');
  assert.equal(regRes.data.recoveryCodes.length, 8);

  // 5. 同一邀请码二次重放必失败
  const replayWs = await connectWs(`${baseUrl}/enroll`, srvCert.cert, secondAdminPhone);
  const replayRes = await rpc(replayWs, {
    type: 'account.register', id: 'reg-replay',
    inviteToken: inv1.data.token,
    account: 'guest1',
    password: 'guest-pass-123456',
    totpSecret: guestTotpSecret,
    totp: totpCode(guestTotpSecret, Date.now(), 0),
    name: 'Replay Phone'
  });
  replayWs.terminate();
  assert.equal(replayRes.type, 'device.error');
  assert.equal(replayRes.error, 'invite_invalid');

  // 6. 新普通用户连接 /devices：isAdmin=false，调用管理员接口一律 forbidden
  let guestWs = await connectWs(`${baseUrl}/devices`, srvCert.cert, guestPhone, { "X-VD-Version": "0.4.1" });
  t.after(() => guestWs.terminate());
  const guestProfile = await rpc(guestWs, { type: 'account.profile', id: 'gp1' });
  assert.equal(guestProfile.data.isAdmin, false);
  assert.equal(guestProfile.data.role, 'user');
  const guestAdminTry = await rpc(guestWs, { type: 'admin.account.list', id: 'ga1' });
  assert.equal(guestAdminTry.type, 'device.error');
  assert.equal(guestAdminTry.error, 'forbidden');

  // 7. 管理员列表展示所有账号及设备数/在线数；禁止修改 admin 账号；停用普通账号后立即踢下线
  const listRes = await rpc(adminWs, { type: 'admin.account.list', id: 'al1' });
  assert.equal(listRes.type, 'device.result');
  const guestEntry = listRes.data.accounts.find(a => a.account === 'guest1');
  assert.equal(guestEntry.role, 'user');
  assert.equal(guestEntry.deviceCount, 1);
  assert.equal(guestEntry.onlineCount, 1);

  // 只对隔离目录中的测试证书操作。踢下线可重连，吊销后相同证书必须被拒绝。
  const row = listRes.data.devices.find(d => d.id === guestPhone.fp);
  assert.equal(row.version, '0.4.1');
  assert.equal(row.online, true);
  assert.ok(row.lastSeen > 0);
  const kick = { type: 'admin.device.kick', id: 'kick', deviceId: guestPhone.fp };
  assert.equal((await rpc(guestWs, kick)).error, 'forbidden');
  assert.equal((await rpc(adminWs, { ...kick, deviceId: adminPhone.fp })).error, 'forbidden');
  const kicked = new Promise(resolve => guestWs.once('close', resolve));
  assert.equal((await rpc(adminWs, kick)).type, 'device.result');
  await kicked;
  guestWs = await connectWs(`${baseUrl}/devices`, srvCert.cert, guestPhone);
  const disableAdminTry = await rpc(adminWs, { type: 'admin.account.setEnabled', id: 'da1', account: 'boss2', enabled: false });
  assert.equal(disableAdminTry.type, 'device.error');
  assert.equal(disableAdminTry.error, 'forbidden');

  const guestClosed = new Promise(resolve => guestWs.once('close', resolve));
  const disableGuest = await rpc(adminWs, { type: 'admin.account.setEnabled', id: 'dg1', account: 'guest1', enabled: false });
  assert.equal(disableGuest.type, 'device.result');
  assert.equal(disableGuest.data.enabled, false);
  await guestClosed;
  await rpc(adminWs, { type: 'admin.account.setEnabled', id: 'enable', account: 'guest1', enabled: true });
  guestWs = await connectWs(`${baseUrl}/devices`, srvCert.cert, guestPhone);
  const revoked = new Promise(resolve => guestWs.once('close', resolve));
  assert.equal((await rpc(adminWs, { ...kick, type: 'admin.device.revoke' })).type, 'device.result');
  await revoked;
  const persisted = new Directory(dataFile, rootAdmin.fp);
  await persisted.load();
  assert.ok(persisted.revoked.has(guestPhone.fp));
  await assert.rejects(() => persisted.register({ deviceId: guestPhone.fp, role: 'controller', name: 'again' }), /forbidden/);
  await assert.rejects(() => connectWs(`${baseUrl}/enroll`, srvCert.cert, guestPhone));
  const health = await new Promise((resolve, reject) => {
    require('node:https').get(`https://127.0.0.1:${server.address.port}/healthz`, { ca: fs.readFileSync(srvCert.cert), agent: false }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve([res.statusCode, body]));
    }).on('error', reject);
  });
  assert.deepEqual(health, [200, '{"ok":true}']);
  await assert.rejects(() => connectWs(`${baseUrl}/devices`, srvCert.cert, guestPhone));
});
