const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'tools', 'LsfgNative', 'lsfg-mit.cpp');
const output = path.join(root, 'artifacts', 'lsfg-native');
const compiler = process.env.AASC_LSFG_CXX || (process.platform === 'win32' ? 'g++' : 'x86_64-w64-mingw32-g++');
fs.mkdirSync(output, { recursive: true });
const args = ['-std=c++20', '-O2', '-shared', '-static', source,
  '-o', path.join(output, 'aasc-lsfg-native.dll'), '-ld3d11', '-ldxgi', '-ldxguid'];
const result = spawnSync(compiler, args, { cwd: root, stdio: 'inherit', shell: false });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
