/** 原 1e59bc 的普通分词跨度裁剪；不执行白名单或特殊词分类。 */
export function clipNativeWordSpans(words, textLength, start, length) {
  const integer = (value) => Number.isSafeInteger(value) && value >= 0;
  if (!Array.isArray(words) || words.length > 4096 || !integer(textLength) || !integer(start) ||
      !integer(length) || length === 0 || start + length > textLength) throw new Error('词跨度查询无效');
  let previousEnd = 0;
  for (const word of words) {
    if (!word || !integer(word.start) || !integer(word.length) || word.length === 0 ||
        word.start < previousEnd || word.start + word.length > textLength) throw new Error('词跨度无效或重叠');
    previousEnd = word.start + word.length;
  }
  const result = [], end = start + length;
  for (const word of words) {
    const wordEnd = word.start + word.length;
    if (wordEnd <= start) continue;
    if (word.start >= end) break;
    const clippedStart = Math.max(start, word.start), clippedEnd = Math.min(end, wordEnd);
    result.push({ start: clippedStart, length: clippedEnd - clippedStart });
  }
  return result;
}
