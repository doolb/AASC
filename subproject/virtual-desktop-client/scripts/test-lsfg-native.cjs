const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'artifacts', 'lsfg-native');
const compiler = process.env.AASC_LSFG_CXX || (process.platform === 'win32' ? 'g++' : 'x86_64-w64-mingw32-g++');
fs.mkdirSync(output, { recursive: true });
for (const test of ['LsfgNativeSmoke', 'Ls1NativeSmoke']) {
  const source = path.join(root, 'tests', test, 'Program.cpp');
  const executable = path.join(output, `${test}.exe`);
  const result = spawnSync(compiler, ['-std=c++20', '-O2', '-static', '-municode', source, '-o', executable, '-ld3d11', '-ldxgi', '-ldxguid'], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
if (process.argv[2] === '--build-only') process.exit(0);
if (process.platform !== 'win32') throw new Error('GPU 自测必须在 Windows 交互桌面运行；其他系统可使用 --build-only');
if (!process.argv[2] || !fs.statSync(process.argv[2]).isDirectory()) throw new Error('请指定已提取的着色器资源目录');
const resources = path.resolve(process.argv[2]);
for (const test of ['LsfgNativeSmoke', 'Ls1NativeSmoke']) for (const mode of ['standard', 'performance']) for (const format of ['rgba', 'bgra']) {
  console.log(`${test} ${mode} ${format}`);
  const result = spawnSync(path.join(output, `${test}.exe`), [resources, mode, format], { cwd: output, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
