/** 显式运行的原 DLL 英语发音对照；不进入普通自测或 CPU 服务。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { loadNativeLts } from './native_lts.mjs';

async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url)), source = path.resolve(project, '../tts-server');
  const modelDirectory = path.resolve(process.argv[2] || path.join(source, 'models/extracted'));
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  const expectedHash = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== expectedHash) throw new Error('DLL 版本与已分析 LTS 不符');
  const model = loadNativeLts(modelDirectory);
  if (!model) throw new Error('未找到原生英文 LTS 资源');
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-lts-')), exe = path.join(directory, 'lts-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', exe,
    path.join(project, 'dll-lts-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('LTS 参考探针编译失败，请检查 MinGW');
  const words = ['hello', 'extraordinary', 'OpenAI', 'world', 'synthesis', 'Testing', 'computer',
    'unpredictability', "don't", "we're", 'mother-in-law', 'rhythm', 'queue', 'read', 'record',
    'Linux', 'Microsoft', 'multilingual', 'phonetics', 'concurrency', 'cancellation', 'asynchronous',
    'zygomorphic', 'pneumonoultramicroscopicsilicovolcanoconiosis', 'HTTP', 'GPU', 'AASC'];
  let seed = 0x20261204;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  const syllables = ['a', 'e', 'i', 'o', 'u', 'ae', 'ph', 'th', 'ch', 'sh', 'st', 'qu', 'rr', 'nd', 'ly', 'tion', 'str'];
  for (let index = 0; index < 2000; index += 1) {
    let word = 'aeiou'[random(5)];
    const length = 1 + random(14);
    for (let part = 0; part < length; part += 1) word += syllables[random(syllables.length)];
    words.push(index % 3 ? word : word.toUpperCase());
  }
  for (let index = 0; index < 24; index += 1) words.push(Array.from({ length: 127 }, () => 'abcdefghijklmnopqrstuvwxyz'[random(26)]).join(''));
  // 另一种生成分布覆盖非音节式拼写，避免仅验证同一词形生成器。
  for (let index = 0; index < 512; index += 1) {
    words.push('a' + Array.from({ length: 1 + random(60) }, () => 'abcdefghijklmnopqrstuvwxyz'[random(26)]).join(''));
  }
  const toWine = (file) => `Z:${file.replace(/\//gu, '\\')}`;
  const output = await new Promise((resolve, reject) => {
    const child = spawn('wine', [exe, toWine(dll), toWine(path.join(modelDirectory, 'MSTTSLocEnUS.dat'))], {
      cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
      stdio: ['pipe', 'pipe', 'pipe'] });
    let content = '', settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) { child.kill('SIGKILL'); reject(error); } else resolve(content);
    };
    const timer = setTimeout(() => finish(new Error('LTS 参考探针超时')), 60000);
    child.on('error', () => finish(new Error('LTS 参考 Wine 不可用')));
    child.stdin.on('error', () => finish(new Error('LTS 参考通信失败')));
    child.stderr.on('data', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { content += chunk; if (content.length > 4 * 1024 * 1024) finish(new Error('LTS 参考输出过大')); });
    child.on('close', (code) => finish(code === 0 ? null : new Error('LTS 参考调用失败')));
    child.stdin.end(words.join('\n') + '\n');
  });
  const results = output.replace(/\r/gu, '').split('\n'); results.pop();
  if (results.length !== words.length) throw new Error('LTS 参考输出不完整');
  const mismatches = [];
  const start = performance.now();
  for (let index = 0; index < words.length; index += 1) {
    const [status, expected] = results[index].split('\t');
    let actual;
    try { actual = model.pronounce(words[index]); } catch { actual = null; }
    if (status !== '0' || actual !== expected) mismatches.push({ word: words[index], actual, expected, status });
  }
  const elapsedMs = performance.now() - start;
  const runtime = path.join(source, 'wine/runtime/prefix/drive_c/windows/system32/ucrtbase.dll');
  const runtimeSha256 = createHash('sha256').update(fs.readFileSync(runtime)).digest('hex');
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ dllSha256: expectedHash, runtimeSha256, cases: words.length,
    elapsedMs, mismatches, scope: '原 LTS 单词音素字符串，不代表完整词典/音节化/韵律一致' }, null, 2));
  console.log(JSON.stringify({ cases: words.length, mismatches: mismatches.length, elapsedMs: Math.round(elapsedMs), directory }));
  if (mismatches.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
