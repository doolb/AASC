/** 比较真实句子的原规范化调用；仅支持不带额外属性的研究路径。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativeTnNetwork } from './native_tn_network.mjs';
import { normalizeNativeEntity } from './native_normalizer.mjs';
import { readNormalizerTraceLines } from './normalizer_trace.mjs';
const project = path.dirname(fileURLToPath(import.meta.url));
const decode = (hex) => {
  if (hex.length % 4 || /[^0-9a-f]/u.test(hex)) throw new Error('规范化追踪编码无效');
  return (hex.match(/.{4}/gu) || []).map((code) => String.fromCharCode(parseInt(code, 16))).join('');
};
function main() {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const lines = readNormalizerTraceLines(directory);
  const models = path.resolve(process.argv[3] || path.join(project, '../tts-server/models/extracted'));
  const network = loadNativeTnNetwork(models, 'ZhCN');
  if (!network) throw new Error('缺少原中文规范化网络');
  let words = 0;
  for (let index = 0; index < lines.length; index++) {
    const item = /^status=(-?\d+) attrs=(\d+) scope=([0-9a-f]*) text=([0-9a-f]*) count=(\d+)((?: word=[0-9a-f]*)*)$/u.exec(lines[index]);
    if (!item || ![0, 1].includes(Number(item[1]))) throw new Error(`原规范化追踪无效：${index}`);
    if (Number(item[2]) !== 0) throw new Error(`原规范化调用含额外属性，研究路径尚不支持：${index}`);
    const expectedWords = [...item[6].matchAll(/ word=([0-9a-f]*)/gu)].map((word) => decode(word[1]));
    if (expectedWords.length !== Number(item[5])) throw new Error(`原规范化追踪词数量不完整：${index}`);
    const expected = { status: Number(item[1]), words: expectedWords };
    let actual;
    try { actual = normalizeNativeEntity(network, decode(item[4]), decode(item[3])); }
    catch (error) { throw new Error(`独立实体规范化失败：${index}，${error.message}`); }
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`真实句子的规范化调用与原 DLL 不一致：${index}`);
    words += actual.words.length;
  }
  console.log(JSON.stringify({ calls: lines.length, words, matched: true,
    scope: '真实句子无额外属性的规范化调用；不代表完整前处理或韵律' }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
