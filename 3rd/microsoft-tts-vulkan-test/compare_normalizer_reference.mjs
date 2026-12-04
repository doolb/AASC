/** 对照隔离Wine的人工无属性实体规范化；不代表完整前处理。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativeTnNetwork } from './native_tn_network.mjs';
import { normalizeNativeEntity } from './native_normalizer.mjs';
import makeSamples from './normalizer_reference_samples.cjs';
const project = path.dirname(fileURLToPath(import.meta.url));
const decode = (hex) => {
  if (hex.length % 4 || /[^0-9a-f]/u.test(hex)) throw new Error('规范化参考编码无效');
  return (hex.match(/.{4}/gu) || []).map((code) => String.fromCharCode(parseInt(code, 16))).join('');
};
function main() {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const samples = makeSamples(), lines = fs.readFileSync(path.join(directory, 'normalizer-reference.txt'), 'utf8').trim().split(/\r?\n/u);
  if (lines.length !== samples.length) throw new Error('规范化参考数量不完整');
  const models = path.resolve(process.argv[3] || path.join(project, '../tts-server/models/extracted'));
  const network = loadNativeTnNetwork(models, 'ZhCN');
  if (!network) throw new Error('缺少原中文规范化网络');
  let matched = 0, words = 0;
  for (let index = 0; index < samples.length; index++) {
    const item = /^status=(-?\d+) scope=([0-9a-f]*) text=([0-9a-f]*) count=(\d+)((?: word=[0-9a-f]*)*)$/u.exec(lines[index]);
    if (!item || ![0, 1].includes(Number(item[1])) || decode(item[2]) !== samples[index].scope || decode(item[3]) !== samples[index].text) {
      throw new Error(`规范化参考无效：${index}`);
    }
    const expectedWords = [...item[5].matchAll(/ word=([0-9a-f]*)/gu)].map((word) => decode(word[1]));
    if (expectedWords.length !== Number(item[4])) throw new Error(`规范化参考词数量不完整：${index}`);
    const expected = { status: Number(item[1]), words: expectedWords };
    let actual;
    try { actual = normalizeNativeEntity(network, samples[index].text, samples[index].scope); }
    catch (error) { throw new Error(`独立实体规范化失败：${index}，${error.message}`); }
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`实体规范化与原 DLL 不一致：${index}`);
    if (actual.status === 0) matched++;
    words += actual.words.length;
  }
  console.log(JSON.stringify({ cases: samples.length, normalized: matched, words, matched: true,
    scope: '无额外属性的实体作用域规范化；不代表完整前处理', directory }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
