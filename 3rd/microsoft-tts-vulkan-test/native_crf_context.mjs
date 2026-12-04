import { nativeCaseInsensitiveText } from './native_case.mjs';
/** 原多音字 CRF 的跨词字符窗口；按 UTF16 码元取值，不能按 Unicode 码点反转。 */
export function nativeCrfCharacterContext(words, index) {
  if (!Array.isArray(words) || !words.length || words.length > 4096 ||
      !Number.isInteger(index) || index < 0 || index >= words.length ||
      words.some((word) => typeof word !== 'string' || word.length > 512 || word.includes('\0'))) {
    throw new Error('原CRF上下文输入无效');
  }
  let previous = '', next = '';
  for (let at = index - 1; at >= 0 && previous.length < 3; at -= 1) {
    for (let ch = words[at].length - 1; ch >= 0 && previous.length < 3; ch -= 1) previous += words[at][ch];
  }
  for (let at = index + 1; at < words.length && next.length < 3; at += 1) next += words[at].slice(0, 3 - next.length);
  return { previous: previous.padEnd(3, '^'), next: next.padEnd(3, '^') };
}

/** 默认按已对照的原语义生成折叠文本；允许上游复用已经计算的属性。 */
export function nativeCrfContextFeatures(model, words, index, foldedWords) {
  const context = nativeCrfCharacterContext(words, index);
  foldedWords ??= words.map(nativeCaseInsensitiveText);
  if (!Array.isArray(foldedWords) || foldedWords.length !== words.length ||
      foldedWords.some((word) => typeof word !== 'string' || word.length > 512 || word.includes('\0')) ||
      !model || !Array.isArray(model.templates) || typeof model.featureIndex !== 'function') {
    throw new Error('原CRF模板输入无效');
  }
  const attribute = (name) => {
    const characters = /^Token\.(Previous|Next)Characters\.GetCharacter\(([012])\)$/u.exec(name);
    if (characters) return context[characters[1] === 'Previous' ? 'previous' : 'next'][Number(characters[2])];
    const token = /^Token\.((?:PrevToken\.){1,3}|(?:NextToken\.){1,3})CaseInsensitiveText$/u.exec(name);
    if (!token) throw new Error('原CRF上下文属性尚未实现');
    const count = token[1].split('.').length - 1, offset = token[1].startsWith('Prev') ? -count : count;
    const at = index + offset;
    if (at >= 0 && at < words.length) return foldedWords[at];
    const boundary = at < 0 ? at : at - (words.length - 1);
    return Math.abs(boundary) <= 2 ? `_B${boundary > 0 ? '+' : ''}${boundary}` : '_B';
  };
  return model.templates.map((template) => {
    const split = /^([U][^:]*):(.+)$/u.exec(template);
    if (!split) throw new Error('原CRF模板尚未实现');
    const text = `${split[1]}:${split[2].split('/').map(attribute).join('/')}`;
    return { text, index: model.featureIndex(text) };
  });
}
