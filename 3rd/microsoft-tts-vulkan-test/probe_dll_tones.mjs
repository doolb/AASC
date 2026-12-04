/** 显式运行的隔离 Wine 对照工具，绝不进入 CPU 服务或普通单元测试。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { thirdToneSandhi, yiBuToneSandhi, isNativeCasedCharacter } from './chinese_tone.mjs';

async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url));
  const source = path.resolve(project, '../tts-server');
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  const expectedHash = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== expectedHash) {
    throw new Error('DLL 版本与已分析的声调函数不符，拒绝调用内部地址');
  }
  const yiBu = process.argv[2] === 'yi-bu';
  if (yiBu && createHash('sha256').update(fs.readFileSync(path.join(source, 'wine/runtime/prefix/drive_c/windows/system32/ucrtbase.dll'))).digest('hex') !==
      'fbde963fccc2ed54e63c40cab315ca0dc82d406ee0ae69d412b473f790eab24a') throw new Error('CRT版本与已分析的字符分类不符');
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-tones-'));
  const exe = path.join(directory, 'tone-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', exe,
    path.join(project, yiBu ? 'dll-yi-bu-reference.c' : 'dll-tone-reference.c')], { encoding: 'utf8', timeout: 60000,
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
  if (yiBu) {
    cases.length = 0;
    const add = (text, tones, options = {}, following = 0) => {
      const words = [{ text, ...options }]; cases.push({ words, tones, following });
    };
    for (const center of ['一', '不']) for (const neighbor of ['好', '个', '個', '第', ...'零一二三四五六七八九十百千万亿月日号点點', 'A', 'é', 'α', '中']) {
      for (let tone = 0; tone <= 5; tone += 1) for (const scope of ['', 'name', 'address']) {
        for (const type of [0, 13, 14]) {
          add(center + neighbor, [1, tone], { scope, type });
          add(neighbor + center, [tone, 1], { scope, type }, tone);
        }
      }
    }
    for (const text of ['一点三', '三点一', '一點三', '三點一', '一支路', '一苑', '一条', '一号', '不一', '一不', '一一', '不是', '第一个']) {
      for (const language of [0x804, 0x404, 0x409]) for (const scope of ['', 'address', 'name']) {
        for (let following = 0; following <= 5; following += 1) add(text, Array(text.length).fill(4), { language, scope }, following);
      }
    }
    for (let trial = 0; trial < 1024; trial += 1) {
      const alphabet = '一不好个第零二三四五六七八九十百千万亿月日号点點路苑条Aé';
      const words = Array.from({ length: 1 + random(12) }, () => ({
        text: Array.from({ length: 1 + random(8) }, () => alphabet[random(alphabet.length)]).join(''),
        type: [0, 1, 13, 14][random(4)], language: [0x804, 0x404][random(2)], scope: ['', 'name', 'address'][random(3)],
      }));
      cases.push({ words, tones: Array.from({ length: words.reduce((sum, word) => sum + word.text.length, 0) }, () => random(6)), following: random(6) });
    }
  }
  const input = cases.map(({ words, tones, following }) => {
    if (!yiBu) return [words.length, ...words, ...tones].join(' ');
    let offset = 0;
    return [words.length, following, ...words.flatMap((word) => {
      const values = [word.type ?? 0, word.language ?? 0x804, ['', 'name', 'address'].indexOf(word.scope ?? ''),
        word.text.split('').map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join(''), ...tones.slice(offset, offset + word.text.length)];
      offset += word.text.length; return values;
    })].join(' ');
  }).join('\n') + '\n';
  const runReference = (input, extra = []) => new Promise((resolve, reject) => {
    const child = spawn('wine', [exe, `Z:${dll.replace(/\//gu, '\\')}`, ...extra], { cwd: path.join(source, 'wine/bin'),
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
    child.stdout.on('data', (chunk) => { content += chunk; if (content.length > 8 * 1024 * 1024) finish(new Error('声调参考输出过大')); });
    child.on('close', (code) => finish(code === 0 ? null : new Error('声调参考调用失败')));
    child.stdin.end(input);
  });
  let characterDifferences = 0;
  if (yiBu) {
    const characters = (await runReference('', ['cased'])).trim();
    if (characters.length !== 65536 || /[^01]/u.test(characters)) throw new Error('大小写分类参考输出不完整');
    for (let code = 0; code < 65536; code += 1) {
      if ((characters[code] === '1') !== isNativeCasedCharacter(String.fromCharCode(code))) characterDifferences += 1;
    }
  }
  const output = await runReference(input);
  const results = output.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
  if (results.length !== cases.length) throw new Error('声调参考输出不完整');
  const mismatches = [];
  for (let index = 0; index < cases.length; index += 1) {
    const { words, tones, following } = cases[index];
    const actual = yiBu ? yiBuToneSandhi(words, tones, following) : thirdToneSandhi(tones, words);
    const expected = yiBu ? results[index].tones : results[index];
    if ((yiBu && results[index].status !== 0) || JSON.stringify(actual) !== JSON.stringify(expected)) mismatches.push({ words, tones, actual, expected: results[index] });
  }
  const report = { dllSha256: expectedHash, functionRva: yiBu ? '0x224a40' : '0x2256a0', cases: cases.length, characterDifferences, mismatches,
    scope: '仅声调数组与传入词上下文变换，不覆盖文本分词及完整韵律链' };
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ cases: cases.length, mismatches: mismatches.length, characterDifferences, directory }));
  if (mismatches.length || characterDifferences) process.exitCode = 1;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
