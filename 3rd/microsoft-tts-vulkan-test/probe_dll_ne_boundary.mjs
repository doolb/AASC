/** 穷举隔离DLL的UTF16字符边界谓词，独立运行时不使用Wine。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isNativeNeEastAsian, isNativeNePunctuation, nativeNeBoundaryPair } from './native_ne_boundary.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const digest = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (value) => `Z:${value.replace(/\//gu, '\\')}`;
function main() {
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== digest) throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project, '.cache'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-ne-boundary-'));
  const executable = path.join(directory, 'reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, 'dll-ne-boundary-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('特殊边界参考编译失败，请检查 MinGW');
  const run = spawnSync('wine', [toWine(executable), toWine(dll)], { cwd: path.join(source, 'wine/bin'),
    env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
    encoding: 'utf8', timeout: 60000, maxBuffer: 200000 });
  if (run.status !== 0) throw new Error('特殊边界参考函数失败或 Wine 不可用');
  const original = run.stdout.trim();
  if (original.length !== 65536) throw new Error('特殊边界参考数量不完整');
  for (let code = 0; code <= 65535; code++) {
    const actual = Number(isNativeNeEastAsian(code)) | Number(isNativeNePunctuation(code)) << 1 |
      Number(nativeNeBoundaryPair(65, code)) << 2 | Number(nativeNeBoundaryPair(code, 65)) << 3;
    if (original.charCodeAt(code) - 65 !== actual) throw new Error(`特殊边界与原 DLL 不一致：${code}`);
  }
  console.log(JSON.stringify({ codeUnits: 65536, values: 262144, matched: true, scope: '特殊识别器的字符谓词，不代表完整搜索', directory }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
