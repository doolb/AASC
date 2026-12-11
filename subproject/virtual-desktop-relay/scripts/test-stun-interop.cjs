'use strict';

const { spawn } = require('node:child_process');
const { createStunServer } = require('../src/stun.cjs');

(async () => {
  const server = await createStunServer('127.0.0.1', 0);
  try {
    const child = spawn('dotnet', ['run', '--project', 'tests/StunInterop/StunInterop.csproj', '-c', 'Release', '--', String(server.address.port)], { stdio: 'inherit' });
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
    if (code !== 0) throw new Error(`SIPSorcery STUN 互通失败: ${code}`);
  } finally { await server.close(); }
})().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
