/** 原后分词候选选择；调用者需提供已验证的完整词对象。 */
import { validateNativePostWords } from './native_post_validation.mjs';
const invalid = () => new Error('原后分词候选输入无效或未覆盖');
export function findNativePostRule(model, matcher, words, forbiddenTag) {
  if (!model || typeof model.longest !== 'function' || typeof model.keyAt !== 'function' ||
      !matcher || typeof matcher.match !== 'function' || !Array.isArray(words) || !words.length || words.length > 5) throw invalid();
  // 先验证全部对象的字段，再开始资源查询；不把无候选当作非法对象的成功结果。
  validateNativePostWords('x', words, forbiddenTag);
  const key = words.map((word) => word.text).join(',');
  if (key.length > 512) throw invalid();
  const exact = model.longest(key);
  if (exact?.wordBoundary && validateNativePostWords(exact.pattern, words, forbiddenTag) === 0) {
    return Object.freeze({ index: exact.index, pattern: exact.pattern, captures: Object.freeze([]) });
  }
  const candidate = matcher.match(key);
  if (!candidate || candidate.consumed !== key.length && key[candidate.consumed] !== ',') return null;
  const pattern = model.keyAt(candidate.index), captures = [];
  for (const span of candidate.captures) {
    let end = span.end;
    const comma = key.indexOf(',', span.start);
    if (pattern.startsWith('*') && comma >= 0 && comma < end) return null;
    if (!pattern.startsWith('*') && comma === span.start) return null;
    if (!pattern.startsWith('*') && comma > span.start && comma < end) end = comma;
    captures.push(key.slice(span.start, end));
  }
  if (validateNativePostWords(pattern, words, forbiddenTag) !== 0) return null;
  return Object.freeze({ index: candidate.index, pattern, captures: Object.freeze(captures) });
}
