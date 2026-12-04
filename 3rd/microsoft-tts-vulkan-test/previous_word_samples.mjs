/** 原前词查找的人工组合；与授权资源无关。 */
const kinds = [0, 1, 3, 4, 5, 0xffffffff], texts = [null, '', 'x'];
export const PREVIOUS_WORD_CASES = (kinds.length * texts.length) ** 3;
export function previousWordSample(index) {
  if (!Number.isInteger(index) || index < 0 || index >= PREVIOUS_WORD_CASES) throw new Error('前词样本编号无效');
  const words = [];
  for (let i = 0; i < 3; i += 1) {
    const kind = kinds[index % kinds.length]; index = Math.floor(index / kinds.length);
    const text = texts[index % texts.length]; index = Math.floor(index / texts.length);
    words.push({ kind, text });
  }
  words.push({ kind: 1, text: 'current' });
  return words;
}
