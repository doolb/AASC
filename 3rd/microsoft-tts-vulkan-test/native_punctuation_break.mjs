/** 原中间标点转换的受控对象语义；属性与配置仅接受非空 ASCII。 */
const isString = (value) => typeof value === 'string' && /^[\x01-\x7f]+$/u.test(value);
export function applyNativePunctuationBreak(punctuation, previous, table) {
  if (!punctuation || typeof punctuation.flag !== 'number' || !Number.isInteger(punctuation.flag) ||
      ![0, -1].includes(punctuation.setStatus) || (punctuation.attribute !== null && !isString(punctuation.attribute)) ||
      !Array.isArray(table) || table.length > 64 || table.some((value) => !isString(value))) throw new Error('原标点输入无效或未覆盖');
  if (previous !== null && (!previous || !Number.isInteger(previous.state) || previous.state < -0x80000000 || previous.state > 0x7fffffff ||
      !Number.isInteger(previous.guardA) || !Number.isInteger(previous.guardB) || !Number.isInteger(previous.level) || ![0, -1].includes(previous.setStatus))) throw new Error('原前词状态无效');
  const nextPunctuation = { ...punctuation }, nextPrevious = previous === null ? null : { ...previous };
  if (punctuation.setStatus < 0) return { status: punctuation.setStatus, punctuation: nextPunctuation, previous: nextPrevious };
  nextPunctuation.flag = 1;
  if (previous === null || previous.state >= 4 || previous.guardA !== 0 || previous.guardB !== 0) return { status: 0, punctuation: nextPunctuation, previous: nextPrevious };
  if (previous.setStatus < 0) return { status: previous.setStatus, punctuation: nextPunctuation, previous: nextPrevious };
  nextPrevious.state = 4;
  const lower = punctuation.attribute === null ? null : punctuation.attribute.replace(/[A-Z]/gu, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
  nextPrevious.level = lower !== null && table.includes(lower) ? 4 : 6;
  return { status: 0, punctuation: nextPunctuation, previous: nextPrevious };
}
