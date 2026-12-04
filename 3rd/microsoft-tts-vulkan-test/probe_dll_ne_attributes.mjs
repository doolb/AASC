/** 对照原特殊模式前缀输出对象的最终属性；不声称覆盖属性继承全部规则。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadNativeTnNetwork } from './native_tn_network.mjs';
import { recognizeTnPrefix } from './native_tn_matcher.mjs';
import { buildTnForest, renderTnForest } from './native_tn_builder.mjs';
import { selectNativeNeOutput } from './native_ne_detector.mjs';
import makeSamples from './ne_reference_samples.cjs';
const project = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(project, '../tts-server');
const dll = path.join(source, 'wine/bin/Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll');
const models = path.resolve(process.argv[2] || path.join(source, 'models/extracted'));
const digest = '83a48ebc4d19c633ee961a248125965887a95175d8bc5ffbdb8c8bbd865b04d5';
const toWine = (value) => `Z:${value.replace(/\//gu, '\\')}`;
function main() {
  if (createHash('sha256').update(fs.readFileSync(dll)).digest('hex') !== digest) throw new Error('原 DLL 与已分析版本不符');
  fs.mkdirSync(path.join(project, '.cache'), { recursive: true });
  const directory = fs.mkdtempSync(path.join(project, '.cache/dll-ne-attributes-'));
  const executable = path.join(directory, 'reference.exe');
  const build = spawnSync('x86_64-w64-mingw32-gcc', ['-O2', '-Wall', '-Wextra', '-Werror', '-o', executable,
    path.join(project, 'dll-tn-prefix-reference.c')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: directory } });
  if (build.status !== 0) throw new Error('实体属性参考编译失败，请检查 MinGW');
  const network = loadNativeTnNetwork(models, 'ZhCN');
  if (!network) throw new Error('缺少原中文规范化网络');
  const texts = [...makeSamples().filter((_text, index) => index % 8 === 0), '123', '2026-12-05', '-12', '42.5%', '99年', '0', '😀'];
  const run = spawnSync('wine', [toWine(executable), toWine(dll), toWine(path.join(models, 'MSTTSLocZhCN.dat')), 'detector-attributes'], {
    cwd: path.join(source, 'wine/bin'), env: { ...process.env, WINEPREFIX: path.join(source, 'wine/runtime/prefix'), WINEDEBUG: '-all' },
    input: texts.join('\n') + '\n', encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024
  });
  if (run.status !== 0) throw new Error('实体属性参考函数失败或 Wine 不可用');
  const original = run.stdout.trim().split(/\r?\n/u).map(JSON.parse);
  if (original.length !== texts.length) throw new Error('实体属性参考数量不完整');
  let matching = 0, attributes = 0;
  for (let index = 0; index < texts.length; index++) {
    const expected = original[index], recognition = recognizeTnPrefix(network, texts[index], { mode: 1, scope: null, keepForest: true });
    if (expected.status !== 0 || recognition.matched !== expected.matched || recognition.consumed !== expected.consumed) {
      throw new Error(`实体属性前缀范围与原 DLL 不一致：${index}`);
    }
    const actual = recognition.matched ? selectNativeNeOutput(network,
      renderTnForest(network, texts[index], buildTnForest(recognition))).attributes.map(({ group, value }) => [group, value]) : [];
    if (JSON.stringify(actual) !== JSON.stringify(expected.resultAttributes)) throw new Error(`实体属性与原 DLL 不一致：${index}`);
    if (recognition.matched) matching++;
    attributes += actual.length;
  }
  console.log(JSON.stringify({ cases: texts.length, matches: matching, attributes, matched: true,
    scope: '特殊模式选中输出的属性对；未涵盖所有继承/上下文', directory }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
