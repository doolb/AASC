/** 原 1f3a64 的英文词尾优先表；仅为形态候选识别，不查询词典或生成发音。 */
const suffixes = Object.freeze([
  ['er',5], ['est',6], ['ing',2], ['able',14], ['ible',14], ['ably',24], ['ibly',24],
  ['ically',26], ['ily',28], ['ly',13], ['y',11], ['ment',8], ['or',7], ['ness',15],
  ['less',10], ['icize',30], ['ize',17], ['iz',18], ['icism',29], ['icise',31],
  ['ism',16], ['ed',1], ["'s",3], ['s',0], ["'",4], ['age',9], ['hood',19],
  ['ful',20], ['like',21], ['wise',22], ['ish',23], ['ship',25], ['some',27]
].map(Object.freeze));

export function findNativeEnglishSuffix(text, length = text?.length) {
  if (typeof text !== 'string' || text.length > 127 || /[^\x20-\x7e]/u.test(text) ||
      !Number.isInteger(length) || length < 0 || length > text.length) throw new Error('英文词尾查询输入无效');
  for (const [suffix, kind] of suffixes) {
    const remaining = length - suffix.length;
    if (remaining >= 2 && text.slice(remaining, length) === suffix) return { kind, length: remaining };
  }
  return { kind: -1, length };
}
