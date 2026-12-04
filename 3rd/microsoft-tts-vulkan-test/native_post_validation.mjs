/** 原后分词器的词对象约束；只覆盖显式提供且完整的研究输入。 */
import { isNativeCasedCharacter } from './chinese_tone.mjs';
const invalid = () => new Error('原后分词词对象输入无效或未覆盖');
const uint = (value, maximum) => Number.isInteger(value) && value >= 0 && value <= maximum;
export function validateNativePostWords(pattern, words, forbiddenTag) {
  if (typeof pattern !== 'string' || !pattern.length || pattern.length > 512 || pattern.includes('\0') ||
      !Array.isArray(words) || !words.length || words.length > 5 || !uint(forbiddenTag, 65535)) throw invalid();
  const count = 1 + [...pattern].filter((character) => character === ',').length;
  if (count > words.length || count > 5) throw invalid();
  for (const word of words) {
    if (!word || typeof word.text !== 'string' || !word.text.length || word.text.length > 512 || word.text.includes('\0') ||
        !uint(word.kind, 0xffffffff) || !uint(word.tag, 65535) || typeof word.hasAttribute !== 'boolean' ||
        !uint(word.start, 0xffffffff) || !uint(word.sourceLength, 0xffffffff)) throw invalid();
  }
  const base = words[0].start; let accumulated = 0;
  for (let index = 0; index < count; index += 1) {
    const word = words[index];
    if (word.kind !== 0 || word.tag === forbiddenTag || word.text.split('').every(isNativeCasedCharacter) || word.hasAttribute) return 1;
    accumulated = (accumulated + word.text.length) | 0;
    if (((word.start - base + word.sourceLength) | 0) !== accumulated) return 1;
  }
  return 0;
}
