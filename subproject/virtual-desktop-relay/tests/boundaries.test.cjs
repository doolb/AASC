'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { requestBudget, connectionBudget } = require('../src/request-limits.cjs');
const { signingProvider, issueGrant } = require('../src/connection-grants.cjs');
const { turnIssuer } = require('../src/turn-credentials.cjs');
const { startupCode } = require('../src/server.cjs');

test('单来源及全局字节限额、窗口恢复、并发回收', () => {
  let now = 0;
  const admit = requestBudget(100, 180, () => now);
  assert.equal(admit('a', 0), false);
  assert.equal(admit('a', -1), false);
  assert.equal(admit('a', 100), true);
  assert.equal(admit('a'), false);
  assert.equal(admit('b', 80), true);
  assert.equal(admit('c'), false);
  now = 1000;
  assert.equal(admit('a', 50), true);
  const open = connectionBudget(1, 10, 20);
  const socket = new EventEmitter();
  assert.equal(open('a', socket), true);
  assert.equal(open('a', new EventEmitter()), false);
  assert.equal(open('b', new EventEmitter()), true);
  socket.emit('close');
  assert.equal(open('a', new EventEmitter()), true);
});

test('签发与 TLS 密钥分离，运行中撤销或替换密钥不复用旧值，异常输出脱敏', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-key-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const secret = path.join(temp, 'secret.key');
  const cert = path.join(temp, 'cert.pem');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=fixture.invalid',
    '-keyout', secret, '-out', cert], { stdio: 'ignore' });
  const tls = fs.readFileSync(cert);
  assert.throws(() => signingProvider(secret, tls), /invalid_grant_key/);
  const replace = raw => {
    fs.writeFileSync(secret + '.next', raw, { mode: 0o600 });
    fs.renameSync(secret + '.next', secret);
  };
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = pair.privateKey.export({ type:'pkcs8', format:'pem' });
  replace(pem);
  const current = signingProvider(secret, tls);
  const sign = () => issueGrant(current, { activeGrant: () => ({ access: 'original.control' }) }, '1'.repeat(64), '2'.repeat(64), crypto.randomBytes(32).toString('base64url'));
  assert.equal(typeof sign().token,'string');
  replace('unreadable');
  assert.throws(sign, /grant_unavailable/);
  replace(pem);
  assert.equal(typeof sign().token,'string');
  fs.unlinkSync(secret);
  assert.throws(sign,/grant_unavailable/);
  assert.equal(startupCode(new Error('secret ' + secret)), 'configuration_error');
  assert.equal(startupCode(Object.assign(new Error('secret ' + secret), {code:'ENOENT'})), 'ENOENT');
  replace(crypto.randomBytes(32).toString('hex'));
  const issue = turnIssuer('turn:10.200.0.1:3478?transport=udp', secret);
  for (let i=0; i<2; ++i) {
    const key = crypto.randomBytes(32).toString('hex');
    replace(key);
    const grant = issue();
    const expected = crypto.createHmac('sha1',key).update(grant.username).digest('base64');
    assert(crypto.timingSafeEqual(Buffer.from(grant.credential),Buffer.from(expected)));
  }
  replace('invalid');
  assert.throws(issue,/invalid_turn_secret/);
});

test('目录细粒度 scopes v4 持久化、插件凭证签发与降级撤权监听', async t => {
  const { Directory } = require('../src/directory.cjs');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-scopes-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const admin = 'a'.repeat(64), host = 'b'.repeat(64), controller = 'c'.repeat(64);
  const file = path.join(temp, 'dir.json');
  const dir = new Directory(file, admin);
  await dir.register({ deviceId: host, name: 'Host-1', role: 'host' });
  await dir.register({ deviceId: controller, name: 'Ctrl-1', role: 'controller' });

  // 非法 scopes（空数组、重复、未登记项）必须拒绝
  assert.throws(() => dir.permission({ controller, host, allowed: true, access: 'directory', scopes: [] }), /invalid_permission/);
  assert.throws(() => dir.permission({ controller, host, allowed: true, access: 'directory', scopes: ['media', 'media'] }), /invalid_permission/);
  assert.throws(() => dir.permission({ controller, host, allowed: true, access: 'directory', scopes: ['media', 'admin.root'] }), /invalid_permission/);

  const deadline = Math.floor(Date.now() / 1000) + 120;
  await dir.permission({ controller, host, allowed: true, access: 'original.control', expiresAt: deadline, scopes: ['media', 'input'] });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.version, 4);

  // 重启加载 v4 保持 scopes；将 version 篡改为 3 则拒绝载入，防止旧服务误判
  const reloaded = new Directory(file, admin);
  await reloaded.load();
  assert.deepEqual(reloaded.activeGrant(controller, host).scopes, ['media', 'input']);
  const tampered = path.join(temp, 'tampered.json');
  fs.writeFileSync(tampered, JSON.stringify({ ...saved, version: 3 }), { mode: 0o600 });
  await assert.rejects(() => new Directory(tampered, admin).load(), /invalid_directory/);

  // 签发 plugin.session 短期凭证，核对声明与 RSA-SHA256 签名；未知 purpose 拒绝
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const challenge = crypto.randomBytes(32).toString('base64url');
  const issued = issueGrant(pair.privateKey, reloaded, controller, host, challenge, 'plugin.session');
  assert.deepEqual(issued.scopes, ['media', 'input']);
  const [payloadB64, sigB64] = issued.token.split('.');
  assert.equal(crypto.verify('RSA-SHA256', Buffer.from(payloadB64, 'ascii'), pair.publicKey, Buffer.from(sigB64, 'base64url')), true);
  const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  assert.equal(claims.typ, 'aasc-plugin-grant-v1');
  assert.equal(claims.scope, 'plugin.session');
  assert.deepEqual(claims.scopes, ['media', 'input']);
  assert.equal(claims.sub, controller);
  assert.equal(claims.aud, host);
  assert.equal(claims.challenge, challenge);
  assert.throws(() => issueGrant(pair.privateKey, reloaded, controller, host, challenge, 'unknown.purpose'), /invalid_permission/);

  // 降级 scopes 立即触发 watchControl 回调并回收活动会话
  let revoked = 0;
  const unwatch = reloaded.watchControl(controller, host, () => { revoked++; });
  await reloaded.permission({ controller, host, allowed: true, access: 'original.control', scopes: ['media'] });
  assert.equal(revoked, 1);
  unwatch();

  // 清空 scopes 后不能再签发 plugin.session 凭证
  await reloaded.permission({ controller, host, allowed: true, access: 'original.control', scopes: null });
  assert.throws(() => issueGrant(pair.privateKey, reloaded, controller, host, challenge, 'plugin.session'), /access_denied/);
});

test('P2.2 错误日志与启动异常脱敏，不泄露指纹、密钥路径或令牌', () => {
  const secretPath = '/tmp/super-secret-private-key.pem';
  const rawFingerprint = 'f'.repeat(64);
  const rawToken = 'eyJ0eXAiOiJhYXNjIn0.signature-secret-body';
  const rawSdp = 'v=0\r\na=fingerprint:sha-256 AA:BB:CC';
  for (const sample of [secretPath, rawFingerprint, rawToken, rawSdp]) {
    const out = startupCode(new Error(`failed loading ${sample}`));
    assert.equal(out, 'configuration_error');
    assert.equal(out.includes(sample), false);
  }
  assert.equal(startupCode(new Error('invalid_grant_key')), 'invalid_grant_key');
  assert.equal(startupCode(new Error('turn_requires_rendezvous')), 'turn_requires_rendezvous');
});
