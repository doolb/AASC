'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createStunServer, isLocal } = require('../src/stun.cjs');
const run = promisify(execFile);

(async () => {
  const serial = process.argv[2], address = process.argv[3];
  if (!serial || !/^[A-Za-z0-9.:-]+$/.test(serial) || !address || !isLocal(address)) throw new Error('用法: npm run test:stun:android -- <ADB设备> <本机内网IPv4>');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aasc-android-stun-'));
  const remote = `/data/local/tmp/aasc-stun-${crypto.randomBytes(8).toString('hex')}.dex`;
  const server = await createStunServer(address, 0);
  let pushed = false;
  try {
    await run('javac', ['-source', '8', '-target', '8', '-d', dir, 'tests/AndroidStunProbe.java'], { timeout: 30000 });
    await run('/opt/android-sdk/build-tools/35.0.0/d8', ['--min-api', '26', '--output', dir, path.join(dir, 'AndroidStunProbe.class')], { timeout: 30000 });
    pushed = true;
    await run('adb', ['-s', serial, 'push', path.join(dir, 'classes.dex'), remote], { timeout: 15000 });
    const result = await run('adb', ['-s', serial, 'shell', `CLASSPATH=${remote} app_process /system/bin AndroidStunProbe ${address} ${server.address.port}`], { timeout: 15000 });
    if (!result.stdout.includes('android_stun_binding_passed')) throw new Error('Android STUN 响应未通过校验');
    process.stdout.write('Android 到本机内网 STUN Binding 通过，前台应用未切换。\n');
  } finally {
    if (pushed) await run('adb', ['-s', serial, 'shell', 'rm', '-f', remote], { timeout: 10000 }).catch(() => { process.stderr.write('Android 临时探针清理失败，请检查 ADB 连接。\n'); process.exitCode = 1; });
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
})().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
