/** 对照隔离采集的初始词列表；不把局部通过当成完整前处理。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReferenceCapture } from './reference_compare.mjs';
import { loadNativeWordBreaker } from './native_wordbreaker.mjs';
import { loadNativeFstWhitelist } from './native_fst_whitelist.mjs';
import { buildNativeWordChain } from './native_word_chain.mjs';

const project = path.dirname(fileURLToPath(import.meta.url));
const decode = (hex) => {
  if (hex.length % 4 || /[^0-9a-f]/u.test(hex)) throw new Error('原词链编码无效');
  return (hex.match(/.{4}/gu) || []).map((code) => String.fromCharCode(parseInt(code, 16))).join('');
};
function main() {
  if (!process.argv[2]) throw new Error('请提供隔离参考目录');
  const directory = path.resolve(process.argv[2]);
  readReferenceCapture(directory, { requireComplete: true });
  const lines = fs.readFileSync(path.join(directory, 'word-chain.txt'), 'utf8').trim().split(/\r?\n/u);
  const header = /^source=([0-9a-f]*) count=(\d+)$/u.exec(lines.shift() || '');
  if (!header || Number(header[2]) !== lines.length) throw new Error('原词链追踪不完整或包含多段');
  const text = decode(header[1]), expected = lines.map((line) => {
    const item = /^type=(\d+) text=([0-9a-f]*) category=([0-9a-f]*)$/u.exec(line);
    if (!item) throw new Error('原词链追踪格式无效');
    const value = { type: Number(item[1]), text: decode(item[2]), category: decode(item[3]) };
    if (!(value.type === 0 && value.category === '' || value.type === 1 && value.category === 'WhiteListNER')) {
      throw new Error('原词链存在其他识别器，本研究组合不适用');
    }
    return value;
  });
  const models = path.resolve(process.argv[3] || path.join(project, '../tts-server/models/extracted'));
  const breaker = loadNativeWordBreaker(models), matcher = loadNativeFstWhitelist(models, { positionDependent: true });
  if (!breaker) throw new Error('缺少原中文分词资源');
  let position = 0;
  const words = breaker.segment(text).map((word) => {
    const start = text.indexOf(word, position);
    if (start < 0 || /[^\u0000-\u0020\u007f-\u009f\u2000-\u200b\u3000]/u.test(text.slice(position, start))) throw new Error('分词未覆盖非空白输入');
    position = start + word.length;
    return { start, length: word.length };
  });
  if (/[^\u0000-\u0020\u007f-\u009f\u2000-\u200b\u3000]/u.test(text.slice(position))) throw new Error('分词未覆盖非空白输入');
  const actual = buildNativeWordChain(text, words, matcher.findMatches(text), { otherRecognizersInactive: true });
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('独立词列表与原 DLL 不一致');
  console.log(JSON.stringify({ words: actual.length, matched: true, scope: '已规范化输入的普通词与白名单，不含其他识别器或韵律' }));
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
