/** 显式运行的隔离 Wine 对照工具，绝不进入 CPU 服务或普通单元测试。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { thirdToneSandhi } from './chinese_tone.mjs';

async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url));
  const source = path.resolve(project, '../tts-server');
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  const expectedHash = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== expectedHash) {
    throw new Error('DLL 版本与已分析的声调函数不符，拒绝调用内部地址');
  }
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-tones-'));
  const exe = path.join(directory, 'tone-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', exe,
    path.join(project, 'dll-tone-reference.c')], { encoding: 'utf8', timeout: 60000,
    env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('声调参考探针编译失败，请检查 MinGW');
  const cases = [];
  // 穷举长度 1..5 的所有 0..5 声调组合（含原 DLL 轻声编号），再覆盖长输入和多个词组。
  for (let length = 1; length <= 5; length += 1) {
    for (let value = 0; value < 6 ** length; value += 1) {
      let remaining = value;
      const tones = Array.from({ length }, () => { const tone = remaining % 6; remaining = Math.floor(remaining / 6); return tone; });
      cases.push({ words: [length], tones });
    }
  }
  let seed = 0x20261204;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  for (let trial = 0; trial < 1024; trial += 1) {
    const length = 1 + random(30), words = [];
    let remaining = length;
    while (remaining) { const size = 1 + random(remaining); words.push(size); remaining -= size; }
    cases.push({ words, tones: Array.from({ length }, () => random(6)) });
  }
  const input = cases.map(({ words, tones }) => [words.length, ...words, ...tones].join(' ')).join('\n') + '\n';
  const output = await new Promise((resolve, reject) => {
    const child = spawn('wine', [exe, `Z:${dll.replace(/\//gu, '\\')}`], { cwd: path.join(source, 'wine/bin'),
      env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let content = '', settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) { child.kill('SIGKILL'); reject(error); } else resolve(content);
    };
    const timer = setTimeout(() => finish(new Error('声调参考探针超时')), 30000);
    child.on('error', () => finish(new Error('声调参考 Wine 不可用')));
    child.stdin.on('error', () => finish(new Error('声调参考通信失败')));
    child.stderr.on('data', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { content += chunk; if (content.length > 1024 * 1024) finish(new Error('声调参考输出过大')); });
    child.on('close', (code) => finish(code === 0 ? null : new Error('声调参考调用失败')));
    child.stdin.end(input);
  });
  const results = output.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
  if (results.length !== cases.length) throw new Error('声调参考输出不完整');
  const mismatches = [];
  for (let index = 0; index < cases.length; index += 1) {
    const { words, tones } = cases[index];
    const actual = thirdToneSandhi(tones, words);
    if (JSON.stringify(actual) !== JSON.stringify(results[index])) mismatches.push({ words, tones, actual, expected: results[index] });
  }
  const report = { dllSha256: expectedHash, functionRva: '0x2256a0', cases: cases.length, mismatches,
    scope: '仅第三声数组变换，不覆盖文本分词及完整韵律链' };
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ cases: cases.length, mismatches: mismatches.length, directory }));
  if (mismatches.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
