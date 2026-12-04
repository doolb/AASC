/** 验证原特殊识别模式的网络前缀，不把前缀当作完整实体识别。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadNativeTnNetwork } from './native_tn_network.mjs';
import { recognizeTnPrefix } from './native_tn_matcher.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const models = path.resolve(process.argv[2] || path.join(source, 'models/extracted'));
const modelFile = path.join(models, 'MSTTSLocZhCN.dat');
const digest = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (value) => `Z:${value.replace(/\//gu, '\\')}`;
function main() {
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== digest) throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project, '.cache'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-tn-detector-prefix-'));
  const executable = path.join(directory, 'reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, 'dll-tn-prefix-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('特殊模式前缀参考编译失败，请检查 MinGW');
  const network = loadNativeTnNetwork(models, 'ZhCN');
  if (!network) throw new Error('缺少原中文规范化网络');
  const prefixes = ['', '汉', 'abc', ' ', '汉字', 'A ', '12', '，', '.', 'ab-', '中A'];
  const suffixes = ['', '汉', 'abc', ' ', '汉字', ' B', '12', '，', '.', '-ab', 'A中'];
  const texts = [];
  for (const value of ['😀', '🙂', '123个', 'http://a.com', 'A@B.COM']) {
    for (const prefix of prefixes) for (let index = 0; index < suffixes.length; index += 2) texts.push(prefix + value + suffixes[index]);
  }
  texts.push('。', '.', ',', '!', '?', '——', '你好', '123', '123%', 'abc😀def', '欢迎😀世界');
  for (let start = 0; start < texts.length; start += 32) {
    const batch = texts.slice(start, start + 32);
    const run = spawnSync('wine', [toWine(executable), toWine(dll), toWine(modelFile), 'detector'], {
      cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
      input: batch.join('\n') + '\n', encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024
    });
    if (run.status !== 0) throw new Error('特殊模式前缀参考函数失败或 Wine 不可用');
    const original = run.stdout.trim().split(/\r?\n/u).map(JSON.parse);
    if (original.length !== batch.length) throw new Error('特殊模式前缀参考数量不完整');
    for (let index = 0; index < batch.length; index++) {
      const actual = recognizeTnPrefix(network, batch[index], { mode: 1, scope: null });
      const expected = original[index];
      if (expected.status !== 0 || actual.matched !== expected.matched || actual.consumed !== expected.consumed) {
        throw new Error(`特殊模式前缀与原 DLL 不一致：${start + index}`);
      }
    }
  }
  console.log(JSON.stringify({ cases: texts.length, matched: true, scope: 'mode=1/空域的前缀范围，不代表完整实体扫描或输出', directory }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
