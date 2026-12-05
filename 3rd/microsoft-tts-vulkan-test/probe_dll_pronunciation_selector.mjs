/** 显式隔离对照原 214f70，使用人工资源而非本机捕获模型。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createNativePronunciationSelector } from './native_pronunciation_selector.mjs';

async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url)), source = path.resolve(project, '../tts-server');
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5') throw new Error('原筛选函数 DLL 指纹不符');
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-pron-selector-')), exe = path.join(directory, 'selector-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', exe, path.join(project, 'dll-pronunciation-selector-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('原筛选参考探针编译失败');
  const code = (...ids) => String.fromCharCode(...ids), first = [code(1,2)], second = [code(2,1),code(4),code(1)], priority = [code(2),code(1)];
  const flags = new Map([[1,1],[2,2],[3,0],[4,1],[5,2],[6,0]]);
  const configurations = [
    { ratio: 1, rules: [] },
    { ratio: 1.2475, rules: [{ pattern: 'x', choices: first, weight: 1 }, { pattern: 'u', choices: second, weight: 1 }] },
    { ratio: 0, rules: [{ pattern: 'x', choices: priority, weight: 3 }] },
    { ratio: 0.5, rules: [{ pattern: 'xx', choices: first, weight: 2 }, { pattern: 'u', choices: second, weight: -1 }] },
    { ratio: 0, rules: [{ pattern: 'x', choices: first, weight: 1 }, { pattern: 'x', choices: first, weight: 2 }] }
  ];
  const selectors = configurations.map((configuration) => createNativePronunciationSelector({ ...configuration, flags }));
  const cases = [];
  for (let profile = 0; profile < selectors.length; profile++) {
    for (const word of ['', 'x', 'xx', 'xxx', 'u', 'uu', 'xu', 'ux', 'ab', 'AX', "x-u!"]) {
      for (let length = 0; length <= 3; length++) for (let value = 0; value < 6 ** length; value++) {
        let remaining = value; const phones = Array.from({ length }, () => { const id = 1 + remaining % 6; remaining = Math.floor(remaining / 6); return String.fromCharCode(id); }).join('');
        cases.push({ profile, word, phones });
      }
    }
  }
  let seed = 0x20261205;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  for (let i = 0; i < 5000; i++) cases.push({ profile: random(5), word: Array.from({ length: random(48) }, () => 'axxuuXU !-'[random(10)]).join(''), phones: Array.from({ length: random(96) }, () => String.fromCharCode(1 + random(6))).join('') });
  const hex = (text) => [...text].map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('') || '-';
  const input = cases.map(({ profile, word, phones }) => `${profile} ${hex(word)} ${hex(phones)}`).join('\n') + '\n';
  const toWine = (file) => `Z:${file.replace(/\//gu, '\\')}`;
  const output = await new Promise((resolve, reject) => {
    const child = spawn('wine', [exe, toWine(dll)], { cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let content = '', settled = false;
    const finish = (error) => { if (settled) return; settled = true; clearTimeout(timer); if (error) { child.kill('SIGKILL'); reject(error); } else resolve(content); };
    const timer = setTimeout(() => finish(new Error('原筛选参考超时')), 60000);
    child.on('error', () => finish(new Error('原筛选参考 Wine 不可用'))); child.stdin.on('error', () => finish(new Error('原筛选参考通信失败')));
    child.stderr.on('data', () => {}); child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { content += chunk; if (content.length > 4 * 1024 * 1024) finish(new Error('原筛选参考输出过大')); });
    child.on('close', (status) => finish(status === 0 ? null : new Error('原筛选参考调用失败'))); child.stdin.end(input);
  });
  const results = output.replace(/\r/gu, '').trimEnd().split('\n');
  if (results.length !== cases.length) throw new Error('原筛选参考输出不完整');
  let mismatches = 0; const byProfile = {}, examples = [];
  for (let i = 0; i < cases.length; i++) {
    if (!/^[01]$/u.test(results[i])) throw new Error('原筛选参考状态异常');
    const sample = cases[i], actual = selectors[sample.profile].select(sample.word, sample.phones);
    if (actual !== Number(results[i])) { mismatches++; byProfile[sample.profile] = (byProfile[sample.profile] || 0) + 1; if (examples.length < 16) examples.push({ ...sample, phones: [...sample.phones].map((ch) => ch.charCodeAt(0)), expected: Number(results[i]), actual }); }
  }
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ mismatches, byProfile, examples }));
  console.log(JSON.stringify({ cases: cases.length, mismatches, scope: '人工分类器下原候选筛选，不代表形态或复合词搜索' }));
  if (mismatches) console.log(JSON.stringify({ byProfile, examples: examples.slice(0, 4) }));
  if (mismatches) process.exitCode = 1;
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
