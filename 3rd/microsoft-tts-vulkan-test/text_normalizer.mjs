/** 有界中文数值规范化；规则尚不等同于微软的领域词法和韵律。 */
const digits = '零一二三四五六七八九';

function integerText(raw) {
  // 电话、编号和超过十二位的整数按位朗读，避免丢失前导零或浮点精度。
  if (raw.length > 12 || (raw.length > 1 && raw.startsWith('0'))) return [...raw].map((n) => digits[n]).join('');
  if (/^0+$/u.test(raw)) return '零';
  const groups = [];
  for (let end = raw.length; end > 0; end -= 4) groups.unshift(raw.slice(Math.max(0, end - 4), end));
  let result = '';
  let empty = false;
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index].padStart(4, '0');
    if (Number(group) === 0) { empty = true; continue; }
    if (result && (empty || Number(group) < 1000)) result += '零';
    let part = '';
    let gap = false;
    for (let position = 0; position < 4; position += 1) {
      const n = Number(group[position]);
      if (!n) { if (part) gap = true; continue; }
      if (gap) part += '零';
      gap = false;
      part += digits[n] + ['千', '百', '十', ''][position];
    }
    result += part + ['', '万', '亿'][groups.length - index - 1];
    empty = false;
  }
  return result.replace(/^一十/u, '十');
}

function numberText(raw) {
  const sign = { '-': '负', '+': '正' }[raw[0]] || '';
  const unsigned = sign ? raw.slice(1) : raw;
  const [whole, fraction] = unsigned.split('.');
  return sign + integerText(whole) + (fraction === undefined ? '' : `点${[...fraction].map((n) => digits[n]).join('')}`);
}

export function normalizeText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('文本不能为空');
  if ([...text].length > 512) throw new Error('实验文本最多 512 个字符');
  if (/[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\r\t]/gu, ''))) throw new Error('文本包含不支持的控制字符');
  let value = text.normalize('NFKC').trim().replace(/−/gu, '-');
  if (/[\uE100-\uE2FF]/u.test(value)) throw new Error('文本包含不支持的占位字符');
  // 英文片段交给英文前端处理数值/缩合词，避免英文句子里的数字被强制读成中文。
  const englishSpans = [];
  value = value.replace(/[\p{Script=Latin}0-9][\p{Script=Latin}0-9 \t'’.,:/%$€£+_-]*/gu, (span) => {
    if (!/\p{Script=Latin}/u.test(span)) return span;
    const placeholder = String.fromCharCode(0xE100 + englishSpans.length);
    const titles = { mr: 'Mister', mrs: 'Missus', ms: 'Miss', dr: 'Doctor', prof: 'Professor' };
    englishSpans.push(span.replace(/\b(Mr|Mrs|Ms|Dr|Prof)\.(?=\s+[A-Za-z])/giu, (_, title) => titles[title.toLowerCase()])
      .replace(/\be\.g\./giu, 'for example').replace(/\bi\.e\./giu, 'that is'));
    return placeholder;
  });
  value = value.replace(/(\d{4})-(\d{1,2})-(\d{1,2})/gu, (_, year, month, day) => {
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month) || date.getUTCDate() !== Number(day)) throw new Error('日期无效');
    return `${year}年${Number(month)}月${Number(day)}日`;
  });
  value = value.replace(/(\d{1,2}):(\d{2})(?::(\d{2}))?/gu, (_, hour, minute, second) => {
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second || 0) > 59) throw new Error('时间无效');
    return `${integerText(hour)}点${Number(minute) ? integerText(String(Number(minute))) + '分' : '整'}${second === undefined ? '' : integerText(String(Number(second))) + '秒'}`;
  });
  if (/\d[+*/=\-]\d/u.test(value)) throw new Error('暂不支持数值表达式或区间');
  value = value.replace(/[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?/gu, (raw) => raw.replace(/,/gu, ''));
  value = value.replace(/([+-]?\d+(?:\.\d+)?)%/gu, (_, raw) => `百分之${numberText(raw)}`);
  value = value.replace(/(\d{2,4})年/gu, (_, year) => `${[...year].map((n) => digits[n]).join('')}年`);
  value = value.replace(/[+-]?\d+(?:\.\d+)?/gu, numberText);
  value = value.replace(/[\uE100-\uE2FF]/gu, (placeholder) => englishSpans[placeholder.charCodeAt(0) - 0xE100]);
  // 引号不发音，括号作为停顿；省略号合并为句末，换行保留为句边界。
  value = value.replace(/(?<=\p{Script=Latin})[‘’](?=\p{Script=Latin})/gu, "'")
    .replace(/[“”‘’「」『』"]/gu, '').replace(/(?<!\p{Script=Latin})'|'(?!\p{Script=Latin})/gu, '')
    .replace(/[()\[\]{}]/gu, ',')
    .replace(/(?:\.{3,}|…+)/gu, '…').replace(/[—–]+/gu, ',')
    .replace(/[\r\n]+/gu, '。').replace(/[\t ]+/gu, ' ')
    .replace(/[，]/gu, ',').replace(/[；]/gu, ';').replace(/[：]/gu, ':')
    .replace(/[！？]/gu, (mark) => mark === '！' ? '!' : '?');
  value = value.replace(/[,;:。.!?、…]{2,}/gu, (marks) => {
    const strong = [...marks].filter((mark) => /[。.!?]/u.test(mark));
    return strong.at(-1) || [...marks].at(-1);
  });
  if ([...value].length > 1024) throw new Error('规范化文本最多 1024 个字符');
  return value;
}
