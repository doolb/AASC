/** 中文形态变调与有界韵律分段；不宣称逐项复现微软私有语言前端。 */
const ends = new Set(['。', '.', '!', '?']);
const weak = new Set([',', '，', ';', '；', ':', '：', '、', '…']);
const reduplicatedVerbs = new Set([...'看听说想试问走跑写读摸尝学找数买卖跳玩唱敲拍拍闻谈查比洗练']);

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
  // A不A 的“不”及重复动词后字轻读；其他轻声继续采用上下文拼音词典。
  for (let index = 0; index < chars.length; index += 1) {
    if (chars[index] === '不' && index && chars[index - 1] === chars[index + 1]) result[index] = 'bu0';
    if (index && chars[index] === chars[index - 1] && reduplicatedVerbs.has(chars[index])) {
      result[index] = result[index].replace(/[0-5]$/u, '0');
    }
  }
  return result;
}

export function wordTones(word, items) {
  const result = items.map((item) => ({ ...item }));
  if (word === '早上' && result.length === 2) result[1].tone = 0;
  for (let index = 0; index < result.length - 1; index += 1) {
    if (result[index].tone === 3 && result[index + 1].tone === 3) result[index].tone = 2;
  }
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
