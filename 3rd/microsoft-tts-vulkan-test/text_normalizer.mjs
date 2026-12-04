/** 晓晓的有界数值规范化；数字沿用中文音色读法，拉丁词保留英语发音。 */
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
  // Wine 的晓晓对英文句子中的数值也使用中文读法；只展开明确的英文缩写，不能屏蔽数字。
  const titles = { mr: 'Mister', mrs: 'Missus', ms: 'Miss', dr: 'Doctor', prof: 'Professor' };
  value = value.replace(/\b(Mr|Mrs|Ms|Dr|Prof)\.(?=\s+[A-Za-z])/giu, (_, title) => titles[title.toLowerCase()])
    .replace(/\be\.g\./giu, 'for example').replace(/\bi\.e\./giu, 'that is');
  value = value.replace(/(\d{4})-(\d{1,2})-(\d{1,2})/gu, (_, year, month, day) => {
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month) || date.getUTCDate() !== Number(day)) throw new Error('日期无效');
    return `${year}年${Number(month)}月${Number(day)}日`;
  });
  value = value.replace(/(\d{1,2}):(\d{2})(?::(\d{2}))?/gu, (_, hour, minute, second) => {
    if (Number(hour) > 23 || Number(minute) > 59 || Number(second || 0) > 59) throw new Error('时间无效');
    const seconds = second === undefined ? '' : `${second.startsWith('0') && Number(second) ? '零' : ''}${integerText(String(Number(second)))}秒`;
    return `${integerText(hour)}点${Number(minute) ? integerText(String(Number(minute))) + '分' : ''}${seconds}`;
  });
  // 明确的分数和横杠编号按 Wine 读法展开；其余算式仍拒绝，避免默读成错误数值。
  value = value.replace(/(\d+)\/(\d+)/gu, (_, numerator, denominator) => {
    if (/^0+$/u.test(denominator)) throw new Error('分数分母不能为零');
    return `${integerText(denominator)}分之${integerText(numerator)}`;
  });
  value = value.replace(/(\d+)-(\d+)/gu, (_, left, right) => `${integerText(left)}杠${integerText(right)}`);
  if (/\d[+*/=]\d/u.test(value)) throw new Error('暂不支持该数值表达式');
  value = value.replace(/[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?/gu, (raw) => raw.replace(/,/gu, ''));
  value = value.replace(/([+-]?\d+(?:\.\d+)?)\s*(°[CF]|摄氏度|华氏度|度)/gu, (_, raw, unit) => {
    const prefix = raw[0] === '-' ? '零下' : (raw[0] === '+' ? '零上' : '');
    const amount = /^[+-]/u.test(raw) ? raw.slice(1) : raw;
    const spokenUnit = { '°C': '摄氏度', '°F': '华氏度' }[unit] || unit;
    return `${prefix}${numberText(amount)}${spokenUnit}`;
  });
  const currencies = { $: '美元', '€': '欧元', '£': '英镑', '¥': '元' };
  value = value.replace(/([$€£¥])\s*([+-]?\d+(?:\.\d+)?)/gu, (_, symbol, raw) => `${numberText(raw)}${currencies[symbol]}`);
  const units = { kg: '千克', g: '克', km: '公里', cm: '厘米', mm: '毫米', m: '米',
    ml: '毫升', L: '升', GB: '吉字节', MB: '兆字节', KB: '千字节', GHz: '吉赫兹', MHz: '兆赫兹', Hz: '赫兹' };
  value = value.replace(/([+-]?\d+(?:\.\d+)?)\s*(GHz|MHz|Hz|kg|km|cm|mm|ml|GB|MB|KB|g|m|L)(?!\p{Script=Latin})/gu,
    (_, raw, unit) => `${numberText(raw)}${units[unit]}`);
  value = value.replace(/([+-]?\d+(?:\.\d+)?)%/gu, (_, raw) => `百分之${numberText(raw)}`);
  value = value.replace(/(\d{2,4})年/gu, (_, year) => `${[...year].map((n) => digits[n]).join('')}年`);
  value = value.replace(/[+-]?\d+(?:\.\d+)?/gu, numberText);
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
