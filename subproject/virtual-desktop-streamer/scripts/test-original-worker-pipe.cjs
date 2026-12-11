const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');

const program = path.join(__dirname, '../tools/BrowserMedia/bin/Release/net10.0/BrowserMedia.dll');
const run = (bind, port, data) => new Promise((resolve, reject) => {
  const child = spawn('dotnet', [program, '--original-tunnel', bind, String(port), ''], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; let error = '';
  const timer = setTimeout(() => { child.kill(); reject(new Error('原协议工作进程退出超时')); }, 15000);
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { error += bytes; });
  child.on('error', reject);
  child.on('close', code => { clearTimeout(timer); resolve({ code, output, error }); });
  child.stdin.on('error', () => {});
  child.stdin.end(data);
});

(async () => {
  const invalidPacket = await run('127.0.0.1', 0, Buffer.from([0, 1, 0, 0, 0, 0]));
  assert.equal(invalidPacket.code, 1);
  assert.ok(invalidPacket.output.trim().split('\n').map(line => JSON.parse(line)).some(message => message.type === 'rtc.error'));
  for (const [bind, port] of [['0.0.0.0', 0], ['8.8.8.8', 0], ['127.0.0.1', 38961]]) {
    const result = await run(bind, port, Buffer.alloc(0));
    assert.equal(result.code, 2);
  }
  console.log('原协议工作组件拒绝非法管道包、通配/公网绑定和奇数端口');
})().catch(error => { console.error(error); process.exitCode = 1; });
