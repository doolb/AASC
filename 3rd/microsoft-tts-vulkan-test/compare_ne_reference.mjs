/** 对照隔离Wine的人工实体首命中；不把局部一致当作完整前处理。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativeTnNetwork } from './native_tn_network.mjs';
import { findNativeNe } from './native_ne_detector.mjs';
import { loadNativePosDefinitions } from './native_pos_definitions.mjs';
import makeSamples from './ne_reference_samples.cjs';
const project = path.dirname(fileURLToPath(import.meta.url));
const decode = (hex) => {
  if (hex.length % 4 || /[^0-9a-f]/u.test(hex)) throw new Error('实体参考编码无效');
  return (hex.match(/.{4}/gu) || []).map((code) => String.fromCharCode(parseInt(code, 16))).join('');
};
function main() {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const samples = makeSamples(), lines = fs.readFileSync(path.join(directory, 'ne-reference.txt'), 'utf8').trim().split(/\r?\n/u);
  if (lines.length !== samples.length) throw new Error('实体参考数量不完整');
  const models = path.resolve(process.argv[3] || path.join(project, '../tts-server/models/extracted'));
  const network = loadNativeTnNetwork(models, 'ZhCN');
  if (!network) throw new Error('缺少原中文规范化网络');
  const definitions = loadNativePosDefinitions(models, 'ZhCN');
  const pos = definitions?.attributes.find((item) => item.name.toLowerCase() === 'pos');
  if (!pos) throw new Error('缺少原中文词性属性定义');
  let matches = 0;
  for (let index = 0; index < samples.length; index++) {
    const item = /^status=(-?\d+) start=(\d+) length=(\d+) tag=(\d+) flags=(\d+) text=([0-9a-f]*) category=([0-9a-f]*)$/u.exec(lines[index]);
    if (!item || decode(item[6]) !== samples[index] || ![0, 1].includes(Number(item[1]))) throw new Error(`实体参考无效：${index}`);
    const expected = Number(item[1]) === 0 ? { start: Number(item[2]), length: Number(item[3]), category: decode(item[7]), tag: Number(item[4]) } : null;
    let actual;
    try { actual = findNativeNe(network, samples[index], { posAttributeId: pos.id }); }
    catch (error) { throw new Error(`独立实体搜索失败：${index}，${error.message}`); }
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`实体首命中与原 DLL 不一致：${index}`);
    if (actual) matches++;
  }
  console.log(JSON.stringify({ cases: samples.length, matches, matched: true, scope: '中文普通输入首命中的跨度、类别和POS标签；其他属性及完整词链未对照' }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
