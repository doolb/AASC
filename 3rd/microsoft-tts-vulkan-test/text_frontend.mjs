/** 中文音素前处理实验；只支持经验证的音节，不作为生产语音前端。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pinyin } from '../../src/apps/web-mediacenter/ui/public/js/vendor/pinyin-pro/3.29.5/dist/esm/index.mjs';
import { normalizeText } from './text_normalizer.mjs';

const project = path.dirname(fileURLToPath(import.meta.url));
const syllables = JSON.parse(fs.readFileSync(path.join(project, 'data/zh-syllables.json'), 'utf8'));
const english = JSON.parse(fs.readFileSync(path.join(project, 'data/en-words.json'), 'utf8'));
const pitch = { 0: ['m', 'm'], 1: ['h', 'h'], 2: ['l', 'h'], 3: ['l', 'l'], 4: ['h', 'l'], 5: ['m', 'm'] };
const punctuation = new Map([
  ['，', 'punc,'], [',', 'punc,'], ['。', 'punc。'], ['.', 'punc.'],
  ['！', 'punc!'], ['!', 'punc!'], ['？', 'punc?'], ['?', 'punc?'],
  [';', 'punc;'], [':', null], ['、', 'punc、']
]);
const sentenceEnds = new Set(['。', '.', '！', '!', '？', '?']);

export function parsePhoneTable(content) {
  const table = new Map();
  for (const line of content.split(/\r?\n/u)) {
    if (!line) continue;
    const separator = line.lastIndexOf(':');
    const name = line.slice(0, separator);
    const rawId = line.slice(separator + 1);
    if (separator < 1 || !/^\d+$/u.test(rawId) || table.has(name)) throw new Error('模型音素表格式无效');
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id < 0 || id >= 192) throw new Error('模型音素编号超出词表');
    table.set(name, id);
  }
  // 正式音素表存在指向同一编号的别名（例如省略号），允许不同名称共用编号。
  if (!table.size) throw new Error('模型音素表为空');
  return table;
}

export function loadPhoneTable(modelDir) {
  return parsePhoneTable(fs.readFileSync(path.join(modelDir, 'phones.txt'), 'utf8'));
}

function wordPhones(word, readings) {
  const characters = Array.from(word);
  if (readings.length !== characters.length) throw new Error('中文拼音数量与输入不一致');
  const items = readings.map((reading) => {
    const match = /^([a-zv]+)([0-5])$/u.exec(reading);
    if (!match || !syllables[match[1]]) throw new Error(`未验证拼音：${reading}`);
    return { spelling: match[1], tone: Number(match[2]) };
  });
  // 样本验证“早上”的“上”为轻声；其他轻声依赖已有拼音词典结果。
  if (word === '早上' && items.length === 2) items[1].tone = 0;
  return items.flatMap((item, index) => {
    // 相邻第三声的前一个读第二声；逐对处理可覆盖连续三个第三声。
    const tone = item.tone === 3 && items[index + 1]?.tone === 3 ? 2 : item.tone;
    const [initial, first, last] = syllables[item.spelling];
    const result = [initial, `${first}_${pitch[tone][0]}`, `${last}_${pitch[tone][1]}`];
    return index ? ['-', ...result] : result;
  });
}

function normalizedToPhonemes(normalized, table) {
  if (!(table instanceof Map)) throw new Error('必须提供模型音素表');
  if (typeof Intl.Segmenter !== 'function') throw new Error('运行环境不支持中文分词');
  const segments = [];
  for (const span of normalized.match(/\p{Script=Han}+|[A-Za-z]+|[^\p{Script=Han}A-Za-z]/gu) || []) {
    if (/^\s+$/u.test(span)) continue;
    if (!/^\p{Script=Han}+$/u.test(span)) { segments.push({ text: span }); continue; }
    const readings = pinyin(span, { type: 'array', toneType: 'num', v: true, toneSandhi: true });
    let position = 0;
    for (const { segment } of new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(span)) {
      const length = [...segment].length;
      segments.push({ text: segment, readings: readings.slice(position, position + length) });
      position += length;
    }
  }
  const result = ['-bos-'];
  // ICU 会把中文长数词拆成多个词；数词内部使用连接标记，日期年月日仍分组。
  const numeric = /^[零一二三四五六七八九十百千万亿点分秒]+$/u;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const item = segments[index];
    const next = segments[index + 1];
    if (!item.readings || !next.readings) continue;
    const join = (numeric.test(item.text) && (numeric.test(next.text) || /^[年月日]$/u.test(next.text))) ||
      item.text + next.text === '语速';
    if (!join) continue;
    item.text += next.text;
    item.readings.push(...next.readings);
    segments.splice(index + 1, 1);
    index -= 1;
  }
  let previousWord = false;
  let needStart = true;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index].text;
    if (/^\p{Script=Han}+$/u.test(segment) || /^[A-Za-z]+$/u.test(segment)) {
      if (needStart) result.push('br0');
      else if (previousWord) result.push('br1');
      const phones = segments[index].readings ? wordPhones(segment, segments[index].readings) : english[segment.toLowerCase()];
      if (!phones) throw new Error(`未验证英文词：${segment}`);
      result.push(...phones);
      previousWord = true;
      needStart = false;
      continue;
    }
    if (!punctuation.has(segment)) throw new Error(`实验前处理暂不支持：${segment}`);
    // 重复和前置标点作为边界，不凭空生成没有语音内容的句子。
    if (!previousWord) continue;
    const final = index === segments.length - 1;
    result.push(final || sentenceEnds.has(segment) ? 'br4' : 'br3');
    if (punctuation.get(segment)) result.push(punctuation.get(segment));
    previousWord = false;
    needStart = true;
  }
  if (result.length === 1) throw new Error('文本没有可朗读内容');
  if (previousWord) result.push('br4');
  result.push('~');
  return result.map((name) => {
    if (!table.has(name)) throw new Error(`模型音素表缺少：${name}`);
    return table.get(name);
  });
}

export function textToPhonemes(text, table) {
  return normalizedToPhonemes(normalizeText(text), table);
}

/** 按句末或最长 80 字分块，限制解码器重复计算历史的成本；不会丢弃文字。 */
export function textToPhonemeChunks(text, table) {
  const normalized = normalizeText(text);
  const chunks = [];
  let current = '';
  for (const token of normalized.match(/[A-Za-z]+|[^A-Za-z]/gu) || []) {
    if ([...current].length + token.length > 80 && current) { chunks.push(current); current = ''; }
    current += token;
    if (sentenceEnds.has(token) || [...current].length >= 80) {
      chunks.push(current); current = '';
    }
  }
  if (current.trim()) chunks.push(current);
  const readable = chunks.filter((chunk) => /[\p{Script=Han}A-Za-z]/u.test(chunk));
  for (const chunk of chunks) {
    if (!/[\p{Script=Han}A-Za-z]/u.test(chunk) && [...chunk].some((char) => !/\s/u.test(char) && !punctuation.has(char))) {
      throw new Error('实验前处理暂不支持该字符');
    }
  }
  if (!readable.length) throw new Error('文本没有可朗读内容');
  const result = readable.map((chunk) => normalizedToPhonemes(chunk, table));
  if (result.reduce((count, ids) => count + ids.length, 0) > 4096) throw new Error('音素总数超过 4096');
  return result;
}
