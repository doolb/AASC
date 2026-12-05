/** 显式运行的隔离原 DLL 词尾对照；独立推理不依赖 Wine 或 DLL。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { findNativeEnglishSuffix } from './native_english_suffix.mjs';

async function main() {
  const project = path.dirname(fileURLToPath(import.meta.url)), source = path.resolve(project, '../tts-server');
  const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5') throw new Error('DLL 指纹与已分析词尾函数不符');
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-suffix-')), exe = path.join(directory, 'suffix-reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', exe, path.join(project, 'dll-english-suffix-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('原词尾参考探针编译失败');
  const suffixes = ['er','est','ing','able','ible','ably','ibly','ically','ily','ly','y','ment','or','ness','less','icize','ize','iz','icism','icise','ism','ed',"'s",'s',"'",'age','hood','ful','like','wise','ish','ship','some'];
  const cases = [];
  const add = (text) => { for (let length = 0; length <= text.length; length++) cases.push({ text, length }); };
  for (const suffix of suffixes) for (const prefix of ['', 'a', 'ab', 'abcd', 'XY', 'zz']) { add(prefix + suffix); add(prefix + suffix.toUpperCase()); }
  for (const word of ['', 'foobarish', 'arish', 'works', 'happily', 'logically', 'possess', "it's", 'a'.repeat(127)]) add(word);
  let seed = 0x20261205;
  const random = (maximum) => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % maximum; };
  for (let i = 0; i < 5000; i++) {
    const length = 1 + random(24), prefix = Array.from({ length }, () => 'abcdefghijklmnopqrstuvwxyz'[random(26)]).join('');
    const text = prefix + suffixes[random(suffixes.length)]; cases.push({ text, length: random(text.length + 1) });
  }
  const toWine = (file) => `Z:${file.replace(/\//gu, '\\')}`;
  const input = cases.map(({ text, length }) => `${Buffer.from(text, 'ascii').toString('hex') || '-'} ${length}`).join('\n') + '\n';
  const output = await new Promise((resolve, reject) => {
    const child = spawn('wine', [exe, toWine(dll)], { cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let content = '', settled = false;
    const finish = (error) => { if (settled) return; settled = true; clearTimeout(timer); if (error) { child.kill('SIGKILL'); reject(error); } else resolve(content); };
    const timer = setTimeout(() => finish(new Error('原词尾探针超时')), 60000);
    child.on('error', () => finish(new Error('原词尾探针 Wine 不可用')));
    child.stdin.on('error', () => finish(new Error('原词尾探针通信失败')));
    child.stderr.on('data', () => {}); child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { content += chunk; if (content.length > 4 * 1024 * 1024) finish(new Error('原词尾探针输出过大')); });
    child.on('close', (code) => finish(code === 0 ? null : new Error('原词尾探针调用失败')));
    child.stdin.end(input);
  });
  const rows = output.replace(/\r/gu, '').trimEnd().split('\n');
  if (rows.length !== cases.length) throw new Error('原词尾探针结果不完整');
  let mismatches = 0;
  for (let i = 0; i < cases.length; i++) {
    const match = /^(-?\d+) (\d+)$/u.exec(rows[i]); if (!match) throw new Error('原词尾探针结果格式无效');
    const actual = findNativeEnglishSuffix(cases[i].text, cases[i].length);
    if (actual.kind !== Number(match[1]) || actual.length !== Number(match[2])) mismatches++;
  }
  console.log(JSON.stringify({ cases: cases.length, mismatches, scope: '原英文词尾识别；不代表完整词形处理或复合词搜索' }));
  if (mismatches) process.exitCode = 1;
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
