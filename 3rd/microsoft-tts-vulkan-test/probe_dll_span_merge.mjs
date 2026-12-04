/** 原 DLL 隔离参考只处理人工跨度记录；独立运行时不使用 Wine。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mergeNativeSpans } from './native_span_merge.mjs';

const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const digest = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (value) => `Z:${value.replace(/\//gu, '\\')}`;

function main() {
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== digest) throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project, '.cache'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-span-merge-'));
  const executable = path.join(directory, 'reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, 'dll-span-merge-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('跨度参考编译失败，请检查 MinGW');
  let seed = 0x6130f00d;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  const cases = [];
  for (let index = 0; index < 4096; index++) {
    const make = (count, marker) => Array.from({ length: count }, (_, at) => {
      const boundary = index % 7 === 0 && random(4) === 0;
      return { start: boundary ? (0xffffffff - random(10)) >>> 0 : random(30), length: random(11), marker: marker + at };
    });
    const existing = make(random(8), 1), incoming = make(random(8), 101);
    if (index & 1) { existing.sort((a, b) => a.start - b.start); incoming.sort((a, b) => a.start - b.start); }
    cases.push({ existing, incoming });
  }
  const input = cases.map(({ existing, incoming }) => `${existing.length} ${incoming.length} ${[...existing, ...incoming]
    .flatMap((item) => [item.start, item.length, item.marker]).join(' ')}`).join('\n') + '\n';
  const run = spawnSync('wine', [toWine(executable), toWine(dll)], { cwd: path.join(source, 'wine/bin'),
    env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
    input, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  if (run.status !== 0) throw new Error('跨度参考函数失败或 Wine 不可用');
  const results = run.stdout.trim().split(/\r?\n/u).map(JSON.parse);
  if (results.length !== cases.length) throw new Error('跨度参考数量不完整');
  for (let index = 0; index < cases.length; index++) {
    const { existing, incoming } = cases[index];
    const actual = mergeNativeSpans(existing, incoming).map((item) => [item.start, item.length, item.marker]);
    if (results[index].status !== 0 || JSON.stringify(actual) !== JSON.stringify(results[index].spans)) throw new Error(`跨度合并与原 DLL 不一致：${index}`);
  }
  console.log(JSON.stringify({ cases: cases.length, matched: true, scope: '人工候选跨度合并，不代表完整词链', directory }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
