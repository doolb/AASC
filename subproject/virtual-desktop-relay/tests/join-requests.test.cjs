'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const WebSocket = require('ws');
const { createServer } = require('../src/server.cjs');
const { JoinRequestStore } = require('../src/join-requests.cjs');
const { renderQrSvg, renderQrGrid } = require('../src/qr-terminal.cjs');
const {
  AccountStore,
  generateTotpSecret,
  generateRecoveryCodes
} = require('../src/auth-accounts.cjs');

function resolveOpenssl() {
  const candidates = process.platform === 'win32'
    ? ['openssl', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe']
    : ['openssl'];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore' });
      return bin;
    } catch { /* 尝试下一个候选路径 */ }
  }
  return null;
}

const OPENSSL_BIN = resolveOpenssl();

function makeCert(dir, name, san = 'IP:127.0.0.1') {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync(OPENSSL_BIN, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', `/CN=${name}`,
    '-addext', `subjectAltName=${san}`,
    '-keyout', key, '-out', cert
  ], { stdio: 'ignore' });
  const pem = fs.readFileSync(cert, 'utf8');
  const raw = new crypto.X509Certificate(pem).raw;
  const fp = crypto.createHash('sha256').update(raw).digest('hex');
  return { key, cert, pem, fp };
}

function httpRequest(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: {
        host: 'c.aasc.us',
        ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}),
        ...headers
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function rpcProxyWs(port, urlPath, proxySecret, certPem, message) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${urlPath}`, {
      headers: {
        'x-aasc-proxy-secret': proxySecret,
        'x-aasc-client-cert': encodeURIComponent(certPem)
      }
    });
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('rpc_timeout')); }, 5000);
    ws.once('open', () => ws.send(JSON.stringify(message)));
    ws.once('message', buf => {
      clearTimeout(timer);
      const parsed = JSON.parse(buf.toString('utf8'));
      ws.close();
      resolve(parsed);
    });
    ws.once('error', err => { clearTimeout(timer); reject(err); });
  });
}

test('JoinRequestStore: QR 渲染、4 位码防爆破与单次取回', async () => {
  let now = 1_700_000_000_000;
  const store = new JoinRequestStore(() => now);
  const created = store.create({
    role: 'controller',
    name: 'MyWPF',
    clientIp: '203.0.113.10',
    relayUrl: 'wss://c.aasc.us/vd-relay/devices',
    pin: 'ca',
    stun: 'stun:c.aasc.us:443'
  });

  assert.match(created.requestId, /^[0-9a-f]{32}$/);
  assert.match(created.code, /^\d{4}$/);
  assert.ok(created.approveUri.startsWith('aasc-approve://v1?'));
  assert.ok(!created.approveUri.includes('code='), '审批二维码不得包含 4 位确认码');
  assert.ok(created.approveQrSvg.includes('<svg '));
  assert.ok(created.approveQrGrid.size >= 21);
  assert.equal(created.approveQrGrid.rows.length, created.approveQrGrid.size);
  assert.ok(renderQrSvg('aasc-bind://v1?token=abc').includes('<path '));
  assert.equal(renderQrGrid('hello').rows.length, renderQrGrid('hello').size);

  // 错 pollSecret 拒绝
  assert.throws(() => store.status({ requestId: created.requestId, pollSecret: 'wrong-secret-0123456789', clientIp: '203.0.113.10' }), /unauthorized/);

  // 待审状态
  const pending = store.status({ requestId: created.requestId, pollSecret: created.pollSecret, clientIp: '203.0.113.10' });
  assert.equal(pending.status, 'pending');

  // 错误 4 位码连续 3 次立即作废
  const bad = store.create({ role: 'host', name: 'BadHost', clientIp: '203.0.113.10', relayUrl: 'wss://c.aasc.us/vd-relay/devices' });
  const wrongCode = bad.code === '0000' ? '9999' : '0000';
  for (let i = 0; i < 3; i++) {
    await assert.rejects(() => store.approve({
      requestId: bad.requestId,
      code: wrongCode,
      account: 'alice',
      issueEnrollToken: async () => ({ token: 'unused' })
    }), /join_code_mismatch/);
  }
  await assert.rejects(() => store.approve({
    requestId: bad.requestId,
    code: bad.code,
    account: 'alice',
    issueEnrollToken: async () => ({ token: 'unused' })
  }), /join_not_found/);

  // 正确审批后单次取回即销毁
  const approved = await store.approve({
    requestId: created.requestId,
    code: created.code,
    account: 'alice',
    issueEnrollToken: async ({ account, role }) => {
      assert.equal(account, 'alice');
      assert.equal(role, 'controller');
      return { token: 'A'.repeat(43) };
    }
  });
  assert.equal(approved.approved, true);
  assert.equal(approved.account, 'alice');

  const fetched = store.status({ requestId: created.requestId, pollSecret: created.pollSecret, clientIp: '203.0.113.10' });
  assert.equal(fetched.status, 'approved');
  assert.ok(fetched.bindUri.startsWith('aasc-bind://v1?'));
  assert.ok(fetched.bindQrSvg.includes('<svg '));

  // 第二次取回返回 expired（已被单次销毁）
  const second = store.status({ requestId: created.requestId, pollSecret: created.pollSecret, clientIp: '203.0.113.10' });
  assert.equal(second.status, 'expired');

  // 超时自动过期
  const exp = store.create({ role: 'controller', name: 'ExpireMe', clientIp: '203.0.113.10', relayUrl: 'wss://c.aasc.us/vd-relay/devices' });
  now += 181_000;
  assert.equal(store.status({ requestId: exp.requestId, pollSecret: exp.pollSecret, clientIp: '203.0.113.10' }).status, 'expired');
});

test('Server HTTP /join + mTLS device.join.approve + /enroll 端到端闭环', { skip: !OPENSSL_BIN }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-relay-join-'));
  try {
    const admin = makeCert(dir, 'admin');
    const phone = makeCert(dir, 'phone');
    const host = makeCert(dir, 'host');
    const newWpf = makeCert(dir, 'wpf');
    const bobHost = makeCert(dir, 'bob-host');
    const grantKeyFile = path.join(dir, 'grant.key');
    const { privateKey: grantPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(grantKeyFile, grantPriv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });

    const proxySecret = 's'.repeat(40);
    const proxySecretFile = path.join(dir, 'proxy.secret');
    fs.writeFileSync(proxySecretFile, proxySecret + '\n', { mode: 0o600 });

    const authFile = path.join(dir, 'auth-accounts.json');
    const accounts = new AccountStore(authFile);
    await accounts.createAccount({
      account: 'alice',
      password: 'VeryStrongPassword123!',
      totpSecret: generateTotpSecret(),
      recoveryHashes: generateRecoveryCodes(4).hashes
    });
    await accounts.createAccount({
      account: 'bob',
      password: 'VeryStrongPassword456!',
      totpSecret: generateTotpSecret(),
      recoveryHashes: generateRecoveryCodes(4).hashes
    });

    const dataFile = path.join(dir, 'directory.json');
    const server = await createServer({
      listen: '127.0.0.1',
      port: 0,
      admin: admin.fp,
      data: dataFile,
      grantKey: grantKeyFile,
      authAccounts: authFile,
      allowEnroll: true,
      basePath: '/vd-relay',
      trustedProxySecretFile: proxySecretFile,
      rendezvous: false
    });
    try {
      // 预登记手机（controller）、宿主机（host）到 alice，以及另一个账号 bob 的宿主机
      await server.directory.register({ deviceId: phone.fp, name: 'Phone', role: 'controller' }, { owner: 'alice', autoGrantSameOwner: true });
      await server.directory.register({ deviceId: host.fp, name: 'HostPC', role: 'host' }, { owner: 'alice', autoGrantSameOwner: true });
      await server.directory.register({ deviceId: bobHost.fp, name: 'BobPC', role: 'host' }, { owner: 'bob', autoGrantSameOwner: true });
      const port = server.address.port;

      // 1. GET /vd-relay/join 返回 HTML 申请页
      const page = await httpRequest(port, 'GET', '/vd-relay/join');
      assert.equal(page.status, 200);
      assert.match(page.headers['content-type'], /text\/html/);
      assert.ok(page.text.includes('新设备加入公网 Relay'));

      // 2. POST /vd-relay/join/create 创建申请单
      const createRes = await httpRequest(port, 'POST', '/vd-relay/join/create', { role: 'controller', name: 'OfficeWPF' });
      assert.equal(createRes.status, 200);
      const created = JSON.parse(createRes.text);
      assert.ok(created.approveUri.startsWith('aasc-approve://v1?'));

      // 3. 宿主机无权审批（必须 forbidden）
      const hostApprove = await rpcProxyWs(port, '/vd-relay/devices', proxySecret, host.pem, {
        type: 'device.join.approve',
        id: 'app-host',
        requestId: created.requestId,
        code: created.code
      });
      assert.equal(hostApprove.type, 'device.error');
      assert.equal(hostApprove.error, 'forbidden');

      // 4. 已绑定手机 APK 经 mTLS 审批通过
      const phoneApprove = await rpcProxyWs(port, '/vd-relay/devices', proxySecret, phone.pem, {
        type: 'device.join.approve',
        id: 'app-phone',
        requestId: created.requestId,
        code: created.code
      });
      assert.equal(phoneApprove.type, 'device.result');
      assert.equal(phoneApprove.data.approved, true);
      assert.equal(phoneApprove.data.account, 'alice');

      // 5. 新 WPF 轮询取回一次性绑定码
      const statusRes = await httpRequest(port, 'POST', '/vd-relay/join/status', {
        requestId: created.requestId,
        pollSecret: created.pollSecret
      });
      assert.equal(statusRes.status, 200);
      const st = JSON.parse(statusRes.text);
      assert.equal(st.status, 'approved');
      assert.ok(typeof st.grantPubPem === 'string' && st.grantPubPem.includes('-----BEGIN PUBLIC KEY-----'), '审批通过响应须下发只读 grantPubPem');
      const bindUrl = new URL(st.bindUri.replace(/^aasc-bind:\/\//, 'https://'));
      const enrollToken = bindUrl.searchParams.get('token');
      assert.ok(enrollToken && enrollToken.length >= 32);

      // 6. 新 WPF 使用一次性绑定码调用 /vd-relay/enroll 入网
      const enrollRes = await rpcProxyWs(port, '/vd-relay/enroll', proxySecret, newWpf.pem, {
        type: 'device.enroll',
        id: 'enroll-wpf',
        enrollToken,
        name: 'OfficeWPF',
        role: 'controller'
      });
      assert.equal(enrollRes.type, 'device.result');
      assert.equal(enrollRes.data.enrolled, true);
      assert.equal(enrollRes.data.owner, 'alice');
      assert.ok(server.directory.devices.has(newWpf.fp));

      // 7. 同账号控制端直接删除旧宿主机；跨账号/删自身/宿主机发起一律拒绝
      const hostTryDel = await rpcProxyWs(port, '/vd-relay/devices', proxySecret, host.pem, { type: 'device.remove', id: 'del-host', deviceId: phone.fp });
      assert.equal(hostTryDel.type, 'device.error');
      assert.equal(hostTryDel.error, 'forbidden');

      const selfDel = await rpcProxyWs(port, '/vd-relay/devices', proxySecret, phone.pem, { type: 'device.remove', id: 'del-self', deviceId: phone.fp });
      assert.equal(selfDel.type, 'device.error');
      assert.equal(selfDel.error, 'forbidden');

      const crossDel = await rpcProxyWs(port, '/vd-relay/devices', proxySecret, phone.pem, { type: 'device.remove', id: 'del-bob', deviceId: bobHost.fp });
      assert.equal(crossDel.type, 'device.error');
      assert.equal(crossDel.error, 'forbidden');

      const okDel = await rpcProxyWs(port, '/vd-relay/devices', proxySecret, phone.pem, { type: 'device.remove', id: 'del-own-host', deviceId: host.fp });
      assert.equal(okDel.type, 'device.result');
      assert.equal(okDel.data.id, host.fp);
      assert.ok(!server.directory.devices.has(host.fp));
      assert.ok(server.directory.devices.has(bobHost.fp));

      // 8. 反代模式防伪造 X-Forwarded-For 首项：攻击者不断伪造首项 IP，但末尾真实 IP 相同，仍触发单 IP 10 次/分钟限流
      for (let i = 0; i < 10; i++) {
        const res = await httpRequest(port, 'POST', '/vd-relay/join/create',
          { role: 'controller', name: `Spoof-${i}` },
          { 'x-forwarded-for': `198.51.100.${i + 1}, 203.0.113.55` });
        assert.equal(res.status, 200);
      }
      const blockedSpoof = await httpRequest(port, 'POST', '/vd-relay/join/create',
        { role: 'controller', name: 'Spoof-11' },
        { 'x-forwarded-for': '198.51.100.200, 203.0.113.55' });
      assert.equal(blockedSpoof.status, 429);

      // 显式 X-AASC-Client-IP 优先于 X-Forwarded-For，不同真实客户端仍可正常创建
      const explicitReal = await httpRequest(port, 'POST', '/vd-relay/join/create',
        { role: 'controller', name: 'LegitUser' },
        { 'x-aasc-client-ip': '203.0.113.88', 'x-forwarded-for': '198.51.100.200, 203.0.113.55' });
      assert.equal(explicitReal.status, 200);
    } finally {
      await server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('JoinRequestStore: 满槽 LRU 仅淘汰最老未审批 pending 项，保护已 approved 待取回项', async () => {
  let now = 1_700_000_000_000;
  const store = new JoinRequestStore(() => now, 3);
  const approvedItem = store.create({ role: 'controller', name: 'ApprovedOne', clientIp: '10.0.0.1', relayUrl: 'wss://c.aasc.us/vd-relay/devices' });
  await store.approve({
    requestId: approvedItem.requestId,
    code: approvedItem.code,
    account: 'alice',
    issueEnrollToken: async () => ({ token: 'tok-abc-123456789012345678901234567890', ttlSeconds: 300 })
  });
  const pending1 = store.create({ role: 'controller', name: 'Pending1', clientIp: '10.0.0.2', relayUrl: 'wss://c.aasc.us/vd-relay/devices' });
  const pending2 = store.create({ role: 'controller', name: 'Pending2', clientIp: '10.0.0.3', relayUrl: 'wss://c.aasc.us/vd-relay/devices' });
  // 第 4 条进入时应淘汰最老的 pending1，但保留 approvedItem 与 pending2
  const pending3 = store.create({ role: 'controller', name: 'Pending3', clientIp: '10.0.0.4', relayUrl: 'wss://c.aasc.us/vd-relay/devices' });
  assert.equal(store.entries.size, 3);
  assert.ok(!store.entries.has(pending1.requestId), '最老 pending 项应被 LRU 淘汰');
  assert.ok(store.entries.has(approvedItem.requestId), '已审批待取回项不得被淘汰');
  assert.ok(store.entries.has(pending2.requestId));
  assert.ok(store.entries.has(pending3.requestId));
});
