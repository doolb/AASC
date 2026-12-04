/** 在隔离 Wine 进程核对原普通词边界裁剪，不使用模型和授权。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { clipNativeWordSpans } from './native_word_spans.mjs';

const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const digest = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (value) => `Z:${value.replace(/\//gu, '\\')}`;

function main() {
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== digest) throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project, '.cache'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-word-spans-'));
  const executable = path.join(directory, 'reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, 'dll-word-spans-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('词边界参考编译失败，请检查 MinGW');
  let seed = 0x915f1020;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  const cases = [];
  for (let index = 0; index < 4096; index++) {
    const words = [];
    let cursor = 0;
    while (cursor < 100 && words.length < 24) {
      cursor += random(5);
      if (cursor >= 100) break;
      const size = Math.min(1 + random(8), 100 - cursor);
      words.push({ start: cursor, length: size });
      cursor += size;
      if (random(12) === 0) break;
    }
    const start = random(100), length = 1 + random(100 - start);
    cases.push({ start, length, words });
  }
  const input = cases.map(({ start, length, words }) => `${start} ${length} ${words.length} ${words.flatMap((word) => [word.start, word.length]).join(' ')}`).join('\n') + '\n';
  const run = spawnSync('wine', [toWine(executable), toWine(dll)], { cwd: path.join(source, 'wine/bin'),
    env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
    input, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  if (run.status !== 0) throw new Error('词边界参考函数失败或 Wine 不可用');
  const results = run.stdout.trim().split(/\r?\n/u).map(JSON.parse);
  if (results.length !== cases.length) throw new Error('词边界参考数量不完整');
  for (let index = 0; index < cases.length; index++) {
    const { start, length, words } = cases[index];
    const actual = clipNativeWordSpans(words, 100, start, length).map((word) => [word.start, word.length]);
    if (results[index].status !== 0 || JSON.stringify(actual) !== JSON.stringify(results[index].spans)) throw new Error(`词边界裁剪与原 DLL 不一致：${index}`);
  }
  console.log(JSON.stringify({ cases: cases.length, matched: true, scope: '人工普通词边界裁剪，不代表完整词链', directory }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
