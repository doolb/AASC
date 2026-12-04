/** 人工生成字段组合；不包含授权资源或原始捕获数据。 */
const options = ['甲', '1', 'A1', 'ABC', 'ª', '😀', 'a甲', '。'];
export const POST_VALIDATION_CASES = 4864;
export function postValidationSample(index) {
  if (!Number.isInteger(index) || index < 0 || index >= POST_VALIDATION_CASES) throw new Error('原词检查样本编号无效');
  if (index < 4096) {
    const words = [0, 1].map((item) => ({
      kind: (index >> item) & 1, tag: index & (1 << (2 + item)) ? 85 : 65535,
      hasAttribute: Boolean(index & (1 << (4 + item))), text: index & (1 << (6 + item)) ? 'ABC' : '甲',
      start: item ? 101 + ((index >> 8) & 3) : 100, sourceLength: index & (1 << (10 + item)) ? 3 : 1
    }));
    return { pattern: '甲,乙', words, forbiddenTag: 85 };
  }
  if (index >= 4608) {
    const value = index - 4608, base = (0xfffffff0 + (value & 15)) >>> 0;
    const deltaMode = (value >> 4) & 3, mode = (value >> 6) & 3;
    const delta = deltaMode === 1 ? 1 : deltaMode === 2 ? -1 : 0;
    return { pattern: '甲,乙', forbiddenTag: 85, words: [
      { text: '甲', kind: 0, tag: 65535, hasAttribute: false, start: base, sourceLength: 1 },
      { text: '乙', kind: mode === 1 ? 1 : 0, tag: mode === 2 ? 85 : 65535, hasAttribute: mode === 3,
        start: (base + 1 + delta) >>> 0, sourceLength: 1 }
    ] };
  }
  const value = index - 4096, first = options[value & 7], second = options[(value >> 3) & 7], mode = (value >> 6) & 7;
  const words = [
    { text: first, kind: 0, tag: 65535, hasAttribute: false, start: 100, sourceLength: first.length + (mode === 4 ? 1 : 0) },
    { text: second, kind: 0, tag: mode === 7 ? 85 : 65535, hasAttribute: mode === 6,
      start: 100 + first.length + (mode === 2 ? 1 : mode === 3 ? -1 : 0), sourceLength: second.length + (mode === 5 ? 1 : 0) }
  ];
  return { pattern: '甲,乙', words, forbiddenTag: 85 };
}
