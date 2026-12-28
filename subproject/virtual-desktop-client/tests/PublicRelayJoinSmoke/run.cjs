'use strict';

const { randomBytes, createHash, X509Certificate } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

// 整套本地目录、设备证书和测试账号只存在于本轮的私有目录中。
async function certificate(root, name) {
  const key = path.join(root, name + '.key');
  const cert = path.join(root, name + '.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
    '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=' + name,
    '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  const leaf = new X509Certificate(await fs.readFile(cert));
  return { cert, key, pin: createHash('sha256').update(leaf.raw).digest('hex') };
}

async function startRelay(root) {
  const { createServer } = require('../../../virtual-desktop-relay/src/server.cjs');
  const { AccountStore, generateTotpSecret, generateRecoveryCodes } =
    require('../../../virtual-desktop-relay/src/auth-accounts.cjs');
  const tls = await certificate(root, 'relay');
  const phone = await certificate(root, 'phone');
  const authAccounts = path.join(root, 'accounts.json');
  await new AccountStore(authAccounts).createAccount({
    account: 'testuser', password: randomBytes(24).toString('base64url') + 'Aa1!',
    totpSecret: generateTotpSecret(), recoveryHashes: generateRecoveryCodes(4).hashes
  });
  const server = await createServer({
    listen: '127.0.0.1', port: 0, cert: tls.cert, key: tls.key, admin: randomBytes(32).toString('hex'),
    basePath: '/vd-relay', data: path.join(root, 'directory.json'), authAccounts, allowEnroll: true
  });
  try {
    const owner = { owner: 'testuser', autoGrantSameOwner: true };
    await server.directory.register({ deviceId: phone.pin, name: 'Phone', role: 'controller' }, owner);
    await server.directory.register({ deviceId: randomBytes(32).toString('hex'), name: 'Office', role: 'host' }, owner);
    return { server, pin: tls.pin, url: 'wss://127.0.0.1:' + server.address.port + '/vd-relay/devices' };
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function main() {
  const mode = process.argv[2] || '--local';
  if (!['--local', '--live', '--tls12', '--window'].includes(mode)) throw new Error('不支持的扫码自测参数');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vd-client-join-'));
  let local;
  try {
    const env = { ...process.env, XDG_DATA_HOME: root };
    const args = ['run', '--project', __dirname, '-c', 'Release', '--', mode];
    if (mode === '--local' || mode === '--window') {
      local = await startRelay(root);
      args.push(root, local.url, local.pin);
    }
    // 模拟客户端只能协商 TLS 1.2 的环境，仅该测试子进程读取配置，保留证书校验与系统代理。
    if (mode === '--tls12') {
      env.OPENSSL_CONF = path.join(root, 'openssl.cnf');
      await fs.writeFile(env.OPENSSL_CONF, [
        'openssl_conf = init', '[init]', 'ssl_conf = ssl', '[ssl]', 'system_default = tls',
        '[tls]', 'MinProtocol = TLSv1.2', 'MaxProtocol = TLSv1.2', ''
      ].join('\n'));
    }
    // 仅在测试窗口进程内传入回环地址。正式客户端不接收测试参数。
    const window = mode === '--window';
    if (window) {
      if (env.VD_ISOLATED_DESKTOP_TEST !== '1' || !env.WINEPREFIX) throw new Error('需要空白隔离 Wine 前缀');
      env.VD_WINDOW_JOIN_URL = local.url;
      env.VD_WINDOW_JOIN_PIN = local.pin;
    }
    const folder = path.resolve(__dirname, '../DesktopWindowSmoke/bin/Release/net10.0-windows/win-x64/publish');
    const child = window
      ? spawn('wine', ['DesktopWindowSmoke.exe'], { cwd: folder, stdio: 'inherit', env })
      : spawn('dotnet', args, { stdio: 'inherit', env });
    const [code] = await once(child, 'exit');
    if (code !== 0) throw new Error('WPF 扫码入网检查失败');
  } finally {
    try { await local?.server.close(); }
    finally { await fs.rm(root, { recursive: true, force: true }); }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
