/** 穷举隔离DLL规范化数字检查；不使用模型和授权。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { containsNativeNormalizerDigit } from './native_normalizer.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const digest = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (value) => `Z:${value.replace(/\//gu, '\\')}`;
function main() {
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== digest) throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project, '.cache'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-normalizer-digit-'));
  const executable = path.join(directory, 'reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, 'dll-normalizer-digit-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('规范化数字参考编译失败，请检查 MinGW');
  let seed = 0x09172a83;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  const alphabet = [0, 32, 65, 0x4e2d, 0xd83d, 0xde00, 0x30, 0x39, 0x0662, 0x2070, 0x2089, 0xff19, 0x1c50, 0xabf9];
  const texts = Array.from({ length: 1024 }, (_value, index) => String.fromCharCode(...Array.from({ length: index % 33 }, () => alphabet[random(alphabet.length)])));
  const input = texts.map((text) => Array.from({ length: text.length }, (_, index) => text.charCodeAt(index).toString(16).padStart(4, '0')).join('')).join('\n') + '\n';
  const run = spawnSync('wine', [toWine(executable), toWine(dll)], { cwd: path.join(source, 'wine/bin'),
    env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
    input, encoding: 'utf8', timeout: 60000, maxBuffer: 200000 });
  if (run.status !== 0) throw new Error('规范化数字参考失败或 Wine 不可用');
  const lines = run.stdout.trim().split(/\r?\n/u);
  if (lines.length !== 2 || lines[0].length !== 65536 || lines[1].length !== texts.length) throw new Error('规范化数字参考数量不完整');
  for (let code = 0; code <= 65535; code++) {
    if (Number(lines[0][code]) !== Number(containsNativeNormalizerDigit(String.fromCharCode(code)))) throw new Error(`规范化数字与原 DLL 不一致：${code}`);
  }
  for (let index = 0; index < texts.length; index++) {
    if (Number(lines[1][index]) !== Number(containsNativeNormalizerDigit(texts[index]))) throw new Error(`规范化数字序列与原 DLL 不一致：${index}`);
  }
  console.log(JSON.stringify({ codeUnits: 65536, sequences: texts.length, matched: true, scope: '规范化数字回退谓词，不代表完整文本规范化', directory }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
