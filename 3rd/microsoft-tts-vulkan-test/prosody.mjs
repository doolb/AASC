/** 中文形态变调与有界韵律分段；不宣称逐项复现微软私有语言前端。 */
import { thirdToneSandhi } from './chinese_tone.mjs';
const ends = new Set(['。', '.', '!', '?']);
const weak = new Set([',', '，', ';', '；', ':', '：', '、', '…']);
const reduplicatedVerbs = new Set([...'看听说想试问走跑写读摸尝学找数买卖跳玩唱敲拍拍闻谈查比洗练']);
const wordBoundaries = new Map([
  ['我想', ['我', '想']], ['想你', ['想', '你']], ['想我', ['想', '我']],
  ['小狗', ['小', '狗']], ['真的', ['真', '的']], ['今天是', ['今天', '是']]
]);
// 原词对表包含这些动宾词，但孤立及句内 Wine 参考均未触发轻声；分词条件未还原前保留原调。
const retainedVerbStress = new Set(['挂红', '碰杯', '散热']);

export function contextualReadings(text, readings) {
  const result = [...readings];
  const chars = [...text];
  // 编号和按位数字串不把“一”读成受后一个数字影响的变调。
  for (const match of text.matchAll(/[零〇一二三四五六七八九]{2,}/gu)) {
    const start = [...text.slice(0, match.index)].length;
    for (let index = 0; index < [...match[0]].length; index += 1) {
      if (chars[start + index] === '一') result[start + index] = 'yi1';
    }
  }
  // 重复动词后字轻读；多个 Wine 语境确认 A不A 的“不”为第四声，纠正通用拼音库的轻声。
  for (let index = 0; index < chars.length; index += 1) {
    // “我很”在多个独立语境的 Wine 参考中均将“我”读作第二声，但“你很”没有这一变化。
    if (chars[index] === '我' && chars[index + 1] === '很') result[index] = 'wo2';
    if (chars[index] === '不' && index && chars[index - 1] === chars[index + 1]) result[index] = 'bu4';
    if (index && chars[index] === chars[index - 1] && reduplicatedVerbs.has(chars[index])) {
      result[index] = result[index].replace(/[0-5]$/u, '0');
    }
  }
  return result;
}

/** 只标出原资源要求轻读的位置；调用方须在组内第三声处理之后应用，不能提前覆盖基础声调。 */
export function resourceNeutralPositions(text, toneData) {
  const result = new Set();
  const verbs = (toneData?.verbPairs || []).filter(([, second]) => !retainedVerbStress.has(second));
  for (const [pairs, positions] of [[toneData?.repeatPairs || [], (first, second) => [first - 1, first + second - 1]],
    [verbs, (first) => [first]]]) {
    for (const [first, second] of pairs) {
      const phrase = first + second;
      for (let offset = text.indexOf(phrase); offset >= 0; offset = text.indexOf(phrase, offset + 1)) {
        const start = [...text.slice(0, offset)].length;
        for (const index of positions([...first].length, [...second].length)) {
          result.add(start + index);
        }
      }
    }
  }
  return result;
}

/** 在 ICU 基础上显式识别程度副词与数词，避免错误的词组内第三声变调。 */
export function chineseWords(text) {
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
  const numeric = /^第?[零〇一二三四五六七八九十百千万亿两点分秒]+$/u;
  const fixed = new Set(['很', '百分之', '零上', '千克', '摄氏度', '华氏度', '杠']);
  const segments = text.split(/(很|百分之|零上|千克|摄氏度|华氏度|(?<=[零一二三四五六七八九十百千万亿])杠(?=[零一二三四五六七八九十百千万亿]))/u)
    .filter(Boolean).flatMap((part) => fixed.has(part) ? [part] : [...segmenter.segment(part)].map((item) => item.segment));
  const expanded = [];
  for (const word of segments) {
    if (wordBoundaries.has(word)) { expanded.push(...wordBoundaries.get(word)); continue; }
    const counted = /^([零〇一二三四五六七八九十百千万亿两]+)([个把只本张件位名条台度年月日分秒元])$/u.exec(word);
    // “一个”保留词义；前面已有大数词时需把末尾的一并回数词，把量词独立出来。
    const singleOne = word === '一个' && !numeric.test(expanded.at(-1) || '');
    if (counted && !singleOne) expanded.push(counted[1], counted[2]);
    else expanded.push(word);
  }
  const result = [];
  for (const word of expanded) {
    const previous = result.at(-1);
    const join = previous === '第' && numeric.test(word) || numeric.test(previous || '') &&
      (numeric.test(word) || /^[年月日分秒元]$/u.test(word));
    if (join) result[result.length - 1] += word;
    else result.push(word);
  }
  return result;
}

export function wordTones(word, items) {
  const result = items.map((item) => ({ ...item }));
  if (word === '早上' && result.length === 2) result[1].tone = 0;
  if (word === '好好' && result.length === 2) result[1].tone = 0;
  const tones = thirdToneSandhi(result.map((item) => item.tone));
  result.forEach((item, index) => { item.tone = tones[index]; });
  return result;
}

export function splitProsodyText(text, maximum = 80) {
  const result = [];
  let pending = [];
  const flush = (count = pending.length) => {
    const value = pending.splice(0, count).join('').trim();
    if (value) result.push(value);
  };
  for (const { segment } of new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(text)) {
    const size = [...pending.join('')].length;
    const isBoundary = [...segment].every((char) => ends.has(char) || weak.has(char) || /\s/u.test(char));
    if (!isBoundary && size && size + [...segment].length > maximum) {
      const lastWeak = pending.findLastIndex((token) => [...token].some((char) => weak.has(char)));
      const prefixSize = [...pending.slice(0, lastWeak + 1).join('')].length;
      flush(lastWeak >= 0 && prefixSize >= maximum / 2 ? lastWeak + 1 : pending.length);
      if ([...pending.join('')].length + [...segment].length > maximum && pending.length) flush();
    }
    pending.push(segment);
    if (isBoundary && [...segment].some((char) => ends.has(char))) flush();
  }
  flush();
  return result;
}
