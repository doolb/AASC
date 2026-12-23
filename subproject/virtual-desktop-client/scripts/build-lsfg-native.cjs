const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'tools', 'LsfgNative', 'lsfg-mit.cpp');
const output = path.join(root, 'artifacts', 'lsfg-native');
fs.mkdirSync(output, { recursive: true });
const target = path.join(output, 'aasc-lsfg-native.dll');
const configured = process.env.AASC_LSFG_CXX?.trim();
const locate = name => {
  try { return execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [name], {encoding: 'utf8'}).trim().split(/\r?\n/)[0]; }
  catch { return null; }
};

// Windows 优先支持已加载 VS 开发者环境的 MSVC；普通命令行没有 cl/g++ 时，
// LSFG 是可选增强，不应阻断 WPF 原协议、软件解码和公网客户端构建。
let command = configured;
let args;
if (!command && process.platform === 'win32' && locate('cl.exe')) {
  command = 'cl.exe';
  args = ['/nologo', '/std:c++20', '/O2', '/LD', '/MT', source, '/Fe:' + target,
    'd3d11.lib', 'dxgi.lib', 'dxguid.lib'];
} else {
  command ||= process.platform === 'win32' ? locate('g++') : locate('x86_64-w64-mingw32-g++');
  args = ['-std=c++20', '-O2', '-shared', '-static', source,
    '-o', target, '-ld3d11', '-ldxgi', '-ldxguid'];
}
if (!command) {
  console.warn('未找到 LSFG C++ 编译器，跳过可选 aasc-lsfg-native.dll；WPF 原协议和软件解码构建继续。');
  process.exit(0);
}
const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: false });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
