const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const project = path.join(root, 'tests/OriginalPluginInterop/OriginalPluginInterop.csproj');
const assembly = path.join(root, 'tests/OriginalPluginInterop/bin/Debug/net10.0/OriginalPluginInterop.dll');
const worker = path.join(root, '../virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia');
const build = spawnSync('dotnet', ['build', project], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-original-tls-test-'));
try {
  fs.writeFileSync(path.join(temp, 'password'), 'temporary-password', { mode: 0o600 });
  fs.writeFileSync(path.join(temp, 'token'), 'original-test-token', { mode: 0o600 });
  const grantKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(path.join(temp, 'grant.key'), grantKey.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(path.join(temp, 'grant.pub'), grantKey.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 });
  for (const name of ['server', 'allowed', 'denied', 'host']) {
    const key = path.join(temp, `${name}.key`), crt = path.join(temp, `${name}.crt`), pfx = path.join(temp, `${name}.pfx`);
    const args = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', key, '-out', crt, '-days', '1', '-subj', `/CN=${name}`];
    if (name === 'server') args.push('-addext', 'subjectAltName=IP:10.254.0.1,DNS:gateway.invalid');
    let result = spawnSync('openssl', args, { stdio: 'ignore' });
    if (result.status !== 0) throw new Error('测试证书生成失败');
    result = spawnSync('openssl', ['pkcs12', '-export', '-inkey', key, '-in', crt, '-out', pfx, '-passout', `file:${path.join(temp, 'password')}`], { stdio: 'ignore' });
    if (result.status !== 0) throw new Error('测试 PFX 生成失败');
  }
  const fingerprint = new crypto.X509Certificate(fs.readFileSync(path.join(temp, 'allowed.crt'))).fingerprint256;
  const script = `set -e
ip link set lo up
ip link add aascprobe0 type dummy
ip addr add 10.254.0.1/24 dev aascprobe0
ip link set aascprobe0 up
exec dotnet "$1" --gateway-test "$2" "$3" "$4"`;
  const result = spawnSync('unshare', ['--user', '--map-root-user', '--net', 'sh', '-c', script, '--', assembly, worker, temp, fingerprint], { stdio: 'inherit', timeout: 100000 });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  // 只删除本次新建的临时测试证书目录。
  fs.rmSync(temp, { recursive: true, force: true });
}
