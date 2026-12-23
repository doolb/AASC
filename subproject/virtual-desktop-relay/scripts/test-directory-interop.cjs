'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const WebSocket = require('ws');
const { createServer } = require('../src/server.cjs');
const { startAgent } = require('../src/host-agent.cjs');

function certificate(dir, name) {
  const key = path.join(dir, `${name}.key`), cert = path.join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1,IP:::1'], { stdio: 'ignore' });
  return { key, cert, id: crypto.createHash('sha256').update(new crypto.X509Certificate(fs.readFileSync(cert)).raw).digest('hex') };
}

async function request(socket, type, fields = {}) {
  socket.send(JSON.stringify({ type, id: 'setup', ...fields }));
  const [message] = await once(socket, 'message');
  if (JSON.parse(message.toString()).type !== 'device.result') throw new Error('目录测试准备失败');
}

(async () => {
  const v6 = process.argv.includes('--ipv6');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'aasc-relay-interop-'));
  let service, manager, stopAgent;
  try {
    const server = certificate(dir, 'server'), admin = certificate(dir, 'admin'), host = certificate(dir, 'host'), client = certificate(dir, 'client');
    const pfx = path.join(dir, 'client.pfx');
    execFileSync('openssl', ['pkcs12', '-export', '-inkey', client.key, '-in', client.cert, '-out', pfx, '-passout', 'pass:relay-test-only'], { stdio: 'ignore' });
    service = await createServer({ listen: v6?'::1':'127.0.0.1', port: 0, cert: server.cert, key: server.key, admin: admin.id, data: path.join(dir, 'directory.json') });
    const url = `wss://${v6?'[::1]':'127.0.0.1'}:${service.address.port}/devices`;
    manager = new WebSocket(url, { ca: fs.readFileSync(server.cert), key: fs.readFileSync(admin.key), cert: fs.readFileSync(admin.cert) });
    await once(manager, 'open');
    await request(manager, 'device.register', { deviceId: host.id, name: '测试宿主', role: 'host' });
    await request(manager, 'device.register', { deviceId: client.id, name: '测试控制端', role: 'controller' });
    await request(manager, 'device.permission.set', { controller: client.id, host: host.id, allowed: true, expiresAt: Math.floor(Date.now()/1000)+600 });
    stopAgent = startAgent({ url, ca: server.cert, cert: host.cert, key: host.key, address: v6?'fd42:0:254::1':'192.168.1.10', port: 38960 });
    for (let i = 0; i < 40; i++) {
      manager.send(JSON.stringify({ type: 'device.list', id: 'wait' }));
      const [raw] = await once(manager, 'message');
      if (JSON.parse(raw.toString()).data.find((item) => item.id === host.id)?.endpoint) break;
      if (i === 39) throw new Error('宿主代理未上线');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const child = spawn('dotnet', ['run', '--project', 'tests/DirectoryInterop/DirectoryInterop.csproj', '-c', 'Release', '--', url, server.id, pfx], { stdio: 'inherit' });
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
    if (code !== 0) throw new Error(`WPF 目录互通失败: ${code}`);
  } finally {
    stopAgent?.(); manager?.terminate(); if (service) await service.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
})().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
