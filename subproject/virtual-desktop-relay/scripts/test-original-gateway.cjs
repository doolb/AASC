const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const project = path.join(root, 'tests/OriginalPluginInterop/OriginalPluginInterop.csproj');
const assembly = path.join(root, 'tests/OriginalPluginInterop/bin/Debug/net10.0/OriginalPluginInterop.dll');
const worker = path.join(root, '../virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia');
const phone = process.argv[2] === '--phone';
const retry = process.argv.includes('--retry');
const blocked = process.argv.includes('--blocked');
const cancelRetry = process.argv.includes('--cancel');
const hostFailed = process.argv.includes('--host-failed');
const labArgs = process.argv.slice(2);
if (hostFailed && (!labArgs.includes('--nat') || labArgs.length !== 3 ||
    !(retry || labArgs.includes('--turn-tcp')))) {
  throw new Error('宿主先报失败仅支持双 NAT 直达重试或 TCP 中转实验');
}
if ((retry || blocked || cancelRetry) && (!retry || !labArgs.includes('--nat') || (blocked && cancelRetry) ||
    labArgs.some(arg => !['--nat', '--retry', '--blocked', '--cancel', '--host-failed'].includes(arg)))) {
  throw new Error('直达重试仅支持独立双 NAT 实验，可选 --blocked、--cancel 或 --host-failed');
}
if (phone && (process.argv.length !== 4 || !['--check', '192.168.1.6:5555'].includes(process.argv[3]))) {
  throw new Error('仅支持 --check 或已授权的 ADB 测试设备');
}
const durationIndex = process.argv.indexOf('--duration');
const duration = durationIndex < 0 ? 0 : Number(process.argv[durationIndex + 1]);
if (!Number.isInteger(duration) || duration < 0 || duration > 7200 || (duration && !process.argv.includes('--nat'))) {
  throw new Error('持续测试秒数无效，请对隔离 NAT 测试使用 0–7200 秒');
}
// 探针并不引用独立宿主进程，单独构建探针可能启动上一次的网关代码。先为当前工作区做增量构建。
const media = spawnSync('npm', ['run','build:browser-media'], {
  cwd: path.join(root, '../virtual-desktop-streamer'), stdio: 'inherit'
});
if (media.status !== 0) process.exit(media.status ?? 1);
const build = spawnSync('dotnet', ['build', project], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
// 持续传输期间其他回归可能重编译相同项目。独占副本可保持本轮加载的程序集与初始版本一致。
function freezeRuntime(binary, temp, name) {
  if (!duration) return binary;
  const target = path.join(temp, name);
  fs.cpSync(path.dirname(binary), target, {
    recursive: true,
    filter: source => {
      if (fs.lstatSync(source).isSymbolicLink()) throw new Error('长测运行目录中不能包含符号链接');
      return true;
    }
  });
  return path.join(target, path.basename(binary));
}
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
    if (name === 'server') args.push('-addext', phone ? 'subjectAltName=IP:192.168.1.39,DNS:gateway.invalid' : 'subjectAltName=IP:10.254.0.1,IP:fd42:254::2,DNS:gateway.invalid');
    let result = spawnSync('openssl', args, { stdio: 'ignore' });
    if (result.status !== 0) throw new Error('测试证书生成失败');
    result = spawnSync('openssl', ['pkcs12', '-export', '-inkey', key, '-in', crt, '-out', pfx, '-passout', `file:${path.join(temp, 'password')}`], { stdio: 'ignore' });
    if (result.status !== 0) throw new Error('测试 PFX 生成失败');
  }
  const fingerprint = new crypto.X509Certificate(fs.readFileSync(path.join(temp, 'allowed.crt'))).fingerprint256;
  const nat = process.argv.includes('--nat');
  if (process.argv.includes('--ipv6')) fs.writeFileSync(path.join(temp,'ipv6'),'1');
  const script = `set -e
ip link set lo up
ip link add aascprobe0 type dummy
ip addr add 10.254.0.1/24 dev aascprobe0
ip link set aascprobe0 up
if [ -f "$3/ipv6" ]; then
  ip link add aascprobe6 type dummy
  ip -6 addr add fd42:254::2/64 dev aascprobe6 nodad
  ip link set aascprobe6 up
fi
exec dotnet "$1" --gateway-test "$2" "$3" "$4"`;
  // 普通网关也会派生目录和媒体进程。总时限到达后由本轮 PID 命名空间一并回收。
  const args = ['--user', '--map-root-user', '--net', '--pid', '--fork', '--kill-child', '--mount-proc'];
  if (phone) {
    const driver = path.join(root, '../virtual-desktop-client/scripts/test-android-tunnel.cjs');
    const session = spawnSync(process.execPath,[driver,process.argv[3],temp,assembly,worker],{stdio:'inherit',timeout:190000});
    if (session.error) throw session.error;
    if (session.status !== 0) process.exitCode = session.status ?? 1;
  } else if (nat) {
    fs.writeFileSync(path.join(temp, 'duration'), String(duration));
    if (retry) fs.writeFileSync(path.join(temp, 'retry-mode'), blocked ? 'blocked' : cancelRetry ? 'cancel' : 'restore');
    if (hostFailed) fs.writeFileSync(path.join(temp, 'host-failed'), retry ? '5' : '2');
    for (const test of ['recover','lost']) {
      if (process.argv.includes('--'+test)) fs.writeFileSync(path.join(temp,test),'1');
    }
    const identity = (name) => new crypto.X509Certificate(fs.readFileSync(path.join(temp, `${name}.crt`))).fingerprint256.replaceAll(':', '').toLowerCase();
    const transport = process.argv.includes('--turn-udp') ? 'udp' : process.argv.includes('--turn-tcp') ? 'tcp' : '';
    if (transport) {
      const secret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(path.join(temp, 'turn.key'), secret, { mode: 0o600 });
      fs.writeFileSync(path.join(temp, 'turn-mode'), transport);
      if (process.argv.includes('--manual')) fs.writeFileSync(path.join(temp, 'manual'), '1');
      const limited = process.argv.includes('--quota');
      if (limited) fs.writeFileSync(path.join(temp, 'quota'), '1');
      if (process.argv.includes('--switch')) fs.writeFileSync(path.join(temp, 'switch'), '1');
      const settings = [
        'listening-ip=10.254.0.1', 'relay-ip=10.254.0.1', 'listening-port=3479',
        'min-port=50000', 'max-port=50100', 'realm=nat.invalid', 'fingerprint', 'use-auth-secret',
        'static-auth-secret=' + secret, 'no-cli', 'no-tls', 'no-dtls', 'no-tcp-relay',
        transport === 'udp' ? 'no-tcp' : 'no-udp', limited ? 'total-quota=1' : 'total-quota=8', 'user-quota=2',
        'verbose', 'relay-threads=1', 'no-software-attribute', 'no-auth-pings', 'no-multicast-peers',
        'pidfile=' + path.join(temp, 'turn.pid'), 'userdb=' + path.join(temp, 'turn.db'),
        'log-file=stdout'
      ];
      fs.writeFileSync(path.join(temp, 'turn.conf'), settings.join('\n') + '\n', { mode: 0o600 });
    }
    const host = identity('host'), controller = identity('allowed');
    fs.writeFileSync(path.join(temp, 'relay-state.json'), JSON.stringify({
      version: 5,
      devices: [{ id: host, owner: 'turn-lab', name: 'host', role: 'host' }, { id: controller, owner: 'turn-lab', name: 'controller', role: 'controller' }],
      grants: [{ host, controller, access: 'original.control' }]
    }), { mode: 0o600 });
    // sh 会分段读取文件。将后续断言一并固定到本次临时目录，避免运行中脚本更新打断长测。
    const lab = path.join(temp, 'original-nat-lab.sh');
    fs.copyFileSync(path.join(root, 'scripts/original-nat-lab.sh'), lab, fs.constants.COPYFILE_EXCL);
    args.push('sh', lab,
      freezeRuntime(assembly, temp, 'probe-runtime'), freezeRuntime(worker, temp, 'media-runtime'), temp, identity('denied'));
  } else {
    args.push('sh', '-c', script, '--', assembly, worker, temp, fingerprint);
  }
  if (!phone) {
    // 到达总时限时只终止本次 unshare。内层 PID 1 可能忽略普通的 SIGTERM。
    const result = spawnSync('unshare', args, { stdio: 'inherit', timeout: (retry ? 210000 : 120000) + duration * 1000, killSignal: 'SIGKILL' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  }
} finally {
  // 只删除本次新建的临时测试证书目录。
  fs.rmSync(temp, { recursive: true, force: true });
}
