'use strict';

// 只在自测创建的 0700 临时目录内运行。所有一次性材料经父子进程管道传递。
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { createServer } = require('../../../virtual-desktop-relay/src/server.cjs');
const { AccountStore, formatBindUri, generateRecoveryCodes, generateTotpSecret, totpCode } =
  require('../../../virtual-desktop-relay/src/auth-accounts.cjs');

async function run() {
  if (process.stdout.isTTY || !process.cwd().includes('vd-server-test-')) throw new Error('fixture_only');
  process.umask(0o077);
  const output = value => process.stdout.write(JSON.stringify(value) + '\n');
  const file = name => path.resolve(name);
  const port = Number(process.argv[2]);
  const stunPort = Number(process.argv[3]);
  const config = {
    listen: '127.0.0.1', port, cert: file('relay.crt'), key: file('relay.key'),
    admin: process.argv[4], data: file('directory.json'),
    grantKey: file('grant.key'), authAccounts: file('accounts.json'), allowEnroll: true,
    rendezvous: true, basePath: '/vd-relay',
    builtinTurn: true, stunListen: '127.0.0.1', stunPort, turnPublicIp: '127.0.0.1',
    turnUrl: 'turn:127.0.0.1:' + stunPort + '?transport=udp', turnSecretFile: file('turn.key'),
    turnRealm: 'test.invalid', allowLocalTurnPeers: true
  };
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=relay', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', config.key, '-out', config.cert], { stdio: 'ignore' });
  const key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(config.grantKey, key.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.writeFileSync(file('grant.pub'), key.publicKey.export({ type: 'spki', format: 'pem' }));
  fs.writeFileSync(config.turnSecretFile, crypto.randomBytes(32).toString('hex'));
  const pin = new crypto.X509Certificate(fs.readFileSync(config.cert)).fingerprint256.replaceAll(':', '').toLowerCase();
  const account = 'linux-test';
  const password = 'Case7-' + crypto.randomBytes(18).toString('hex');
  const totpSecret = generateTotpSecret();
  const store = new AccountStore(config.authAccounts);
  // 隔离套件包含强制 TURN 联验，使用临时管理员，不修改生产账号或权限。
  await store.createAccount({ account, role: 'admin', password, totpSecret, recoveryHashes: generateRecoveryCodes(4).hashes });
  const relay = 'wss://127.0.0.1:' + port + '/vd-relay/devices';
  // 仅在脚本创建的隔离网络中测试独立的 TURN/TCP 服务，生产配置仍由原 Relay 提供。
  const tcp = process.env.VD_TEST_TURN_TCP === '1' && process.env.VD_TEST_LAN === '192.168.98.2';
  let coturn, silentUdp;
  let udpAttempts = 0;
  if (tcp) {
    config.builtinTurn = false;
    config.turnTcpFallback = process.env.VD_TEST_FALLBACK === '1';
    config.turnUrl = 'turn:192.168.98.2:' + stunPort + (config.turnTcpFallback ? '?transport=udp' : '?transport=tcp');
    if (config.turnTcpFallback) {
      // 只在无默认路由的测试网卡模拟无响应的 UDP。真实 Relay 先签发 UDP，下一次配对才能选择 TCP。
      silentUdp = require('node:dgram').createSocket('udp4');
      await new Promise((resolve, reject) => {
        silentUdp.once('error', reject);
        silentUdp.bind(stunPort, '192.168.98.2', resolve);
      });
      silentUdp.on('message', () => { udpAttempts++; });
      silentUdp.unref();
    }
    const lines = [
      'listening-ip=192.168.98.2', 'relay-ip=192.168.98.2', 'listening-port=' + stunPort,
      'realm=test.invalid', 'fingerprint', 'use-auth-secret', 'min-port=50000', 'max-port=50100',
      'static-auth-secret=' + fs.readFileSync(config.turnSecretFile, 'utf8'),
      'no-cli', 'no-tls', 'no-dtls', 'no-udp', 'no-tcp-relay', 'no-multicast-peers', 'relay-threads=1',
      'pidfile=' + file('turn.pid'), 'userdb=' + file('turn.db'), 'log-file=stdout'
    ];
    fs.writeFileSync(file('turn.conf'), lines.join('\n') + '\n');
    coturn = spawn(process.env.AASC_TURNSERVER || 'turnserver', ['-c', file('turn.conf')], { stdio: 'ignore' });
    await new Promise((resolve, reject) => {
      coturn.once('error', reject);
      coturn.once('spawn', resolve);
    });
  }
  let server;
  try {
    server = await createServer(config);
    if (coturn && coturn.exitCode !== null) throw new Error('turn_start_failed');
    const controller = await server.accounts.issueEnrollToken({ account, role: 'controller' });
    const host = await server.accounts.issueEnrollToken({ account, role: 'host' });
    output({ relay, pin, controller: formatBindUri({ relay, pin, role: 'controller', token: controller.token }),
      host: formatBindUri({ relay, pin, role: 'host', token: host.token }) });
    for await (const cmd of readline.createInterface({ input: process.stdin })) {
      switch (cmd) {
        case 'account':
          output({ account, password, totp: totpCode(totpSecret) });
          break;
        case 'disable': {
          // 与命令行停用账号一样写入临时文件，真实服务需要经过自身的账号刷新和 watch。
          const admin = new AccountStore(config.authAccounts);
          admin.loadSync();
          const result = await admin.setEnabled(account, false);
          output({ ok: !result.enabled });
          break;
        }
        case 'turn-attempts':
          output({ udpAttempts });
          break;
        case 'offline':
          await server.close();
          server = null;
          output({ ok: true });
          break;
        case 'online':
          server = await createServer(config);
          output({ ok: true });
          break;
        case 'stop': return;
        default: throw new Error('invalid_command');
      }
    }
  } finally {
    if (silentUdp) silentUdp.close();
    if (coturn) coturn.kill();
    if (server) await server.close();
  }
}

run().catch(error => {
  // 不在报错时输出包含入网信息的对象。
  console.error('隔离 Relay 失败', error.name, error.code ?? '', error.stack.split('\n')[1]);
  process.exitCode = 1;
});
