'use strict';
// 直接复用 Relay 的双 NAT 实验网络。只有测试证书和本轮新建的隔离目录可以进入实验。
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const relay = path.resolve(root, '../virtual-desktop-relay');
const assembly = path.join(root, 'tests/BrowserMediaSmoke/bin/Release/net10.0/BrowserMediaSmoke.dll');
const worker = path.join(root, 'tools/BrowserMedia/bin/Release/net10.0/BrowserMedia');
const mode = process.argv[2] ?? 'direct';
if (!['direct', 'udp', 'tcp', 'blocked'].includes(mode)) throw new Error('办公实验模式无效');
function run(binary, args, cwd = root, quiet = false) {
  const result = spawnSync(binary, args, { cwd, stdio: quiet ? 'ignore' : 'inherit', timeout: 140000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('测试失败 ' + binary + ' / ' + String(result.status));
}
run('dotnet', ['build', 'tests/BrowserMediaSmoke/BrowserMediaSmoke.csproj', '-c', 'Release']);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-office-lab-'));
try {
  const file = name => path.join(dir, name);
  const write = (name, data) => fs.writeFileSync(file(name), data, { flag: 'wx', mode: 0o600 });
  const key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  write('grant.key', key.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  write('grant.pub', key.publicKey.export({ type: 'spki', format: 'pem' }));
  write('password', crypto.randomBytes(20).toString('hex'));
  write('token', crypto.randomBytes(32).toString('hex'));
  write('duration', '0');
  write('office-mode', mode);
  const ids = {};
  for (const name of ['host', 'allowed', 'server', 'manager']) {
    const crt = file(name + '.crt');
    const privateKey = file(name + '.key');
    const args = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
      '-keyout', privateKey, '-out', crt, '-days', '1', '-subj', '/CN=' + name];
    if (name === 'server') args.push('-addext', 'subjectAltName=IP:10.254.0.1,DNS:gateway.invalid');
    run('openssl', args, dir, true);
    run('openssl', ['pkcs12', '-export', '-inkey', privateKey, '-in', crt, '-out', file(name + '.pfx'),
      '-passout', 'file:' + file('password')], dir, true);
    ids[name] = new crypto.X509Certificate(fs.readFileSync(crt)).fingerprint256.replaceAll(':', '').toLowerCase();
  }
  const host = ids.host, controller = ids.allowed;
  write('relay-state.json', JSON.stringify({ version: 5,
    devices: [{ id: host, owner: 'turn-lab', name: 'host', role: 'host' },
      { id: controller, owner: 'turn-lab', name: 'controller', role: 'controller' }],
    grants: [{ host, controller, access: 'original.control', scopes: ['media', 'input', 'clipboard', 'files.read'] }]
  }));
  if (mode === 'blocked') write('retry-mode', 'blocked');
  if (mode === 'udp' || mode === 'tcp') {
    const secret = crypto.randomBytes(32).toString('hex');
    write('turn-mode', mode);
    write('turn.key', secret);
    write('turn.conf', ['listening-ip=10.254.0.1', 'relay-ip=10.254.0.1', 'listening-port=3479',
      'min-port=50000', 'max-port=50100', 'realm=nat.invalid', 'fingerprint', 'use-auth-secret',
      'static-auth-secret=' + secret, 'no-cli', 'no-tls', 'no-dtls', 'no-tcp-relay', 'no-multicast-peers',
      mode === 'tcp' ? 'no-udp' : 'no-tcp', 'total-quota=8', 'user-quota=2', 'relay-threads=1',
      'pidfile=' + file('turn.pid'), 'userdb=' + file('turn.db'), 'log-file=stdout'].join('\n') + '\n');
  }
  run('unshare', ['--user', '--map-root-user', '--net', '--pid', '--fork', '--kill-child', '--mount-proc',
    'sh', path.join(relay, 'scripts/original-nat-lab.sh'), assembly, worker, dir, ids.manager], relay);
  console.log('公网办公双 NAT 测试通过，使用网络实验室的插件测试端，模式 ' + mode);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  // 本进程创建的专用临时目录含本次私钥，退出时销毁。
  fs.rmSync(dir, { recursive: true, force: true });
}
