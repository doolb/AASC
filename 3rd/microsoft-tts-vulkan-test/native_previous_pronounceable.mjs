/** 原停顿标点阶段向前查找可用词；文本是原虚方法的返回值。 */
export function previousPronounceableWord(words, position) {
  if (!Array.isArray(words) || words.length > 1024 || !Number.isInteger(position) || position < 0 || position >= words.length) throw new Error('原前词查找输入无效');
  for (const word of words) {
    if (!word || !Number.isInteger(word.kind) || word.kind < 0 || word.kind > 0xffffffff ||
      (word.text !== null && (typeof word.text !== 'string' || word.text.includes('\0')))) throw new Error('原前词查找输入无效');
  }
  for (let index = position - 1; index >= 0; index -= 1) {
    const word = words[index];
    if ((word.kind === 0 || word.kind === 4) && word.text !== null && word.text.length !== 0) return index;
  }
  return -1;
}
