/** 原中文 CPosTagger 上下文转换的独立解释器；尚未接入服务的候选词典链。 */
import { loadLanguageResource } from './language_resources.mjs';

const invalid = () => new Error('POS规则或输入无效');
const u16 = (value) => Number.isInteger(value) && value >= 0 && value <= 65535;
const wordValid = (value) => typeof value === 'string' && value.length <= 1024 && !value.includes('\0');

export function parseNativePosRules(input) {
  if (!Buffer.isBuffer(input) || input.length < 24 || input.length > 32 * 1024 * 1024) throw invalid();
  const bytes = Buffer.from(input), tables = [];
  let offset = 0;
  for (let table = 0; table < 2; table += 1) {
    const rules = [];
    while (true) {
      if (offset + 12 > bytes.length || rules.length > 10000) throw invalid();
      const record = bytes.subarray(offset, offset + 12); offset += 12;
      if (record.every((byte) => byte === 0)) break;
      rules.push({ opcode: record.readUInt16LE(), from: record.readUInt16LE(2), to: record.readUInt16LE(4),
        arg: record.readUInt16LE(6), offset: record.readUInt32LE(8) });
    }
    tables.push(rules);
  }
  const decoded = tables.map((rules) => rules.map((rule) => {
    if (rule.offset && (rule.offset < offset || rule.offset % 2 || rule.offset >= bytes.length)) throw invalid();
    let end = rule.offset;
    if (end) {
      while (end + 2 <= bytes.length && bytes.readUInt16LE(end)) {
        end += 2; if (end - rule.offset > 2048) throw invalid();
      }
      if (end + 2 > bytes.length) throw invalid();
    }
    return Object.freeze({ opcode: rule.opcode, from: rule.from, to: rule.to, arg: rule.arg,
      text: rule.offset ? bytes.toString('utf16le', rule.offset, end) : '' });
  }));
  return Object.freeze({ lexical: Object.freeze(decoded[0]), context: Object.freeze(decoded[1]) });
}

export function loadNativePosRules(directory, language = 'ZhCN') {
  if (!['ZhCN', 'EnUS'].includes(language)) throw invalid();
  const bytes = loadLanguageResource(directory, `MSTTSLoc${language}.dat`,
    '4818b70c46b7a84fb7e24671bcddb483', 'e3327082b8788e45b9320a2163f48359', 32 * 1024 * 1024);
  return bytes ? parseNativePosRules(bytes) : null;
}

// 原规则按顺序扫描，前面刚改过的词性会参与后面词的判断，不能批量生成后统一回填。
const predicates = Object.freeze({
  0x201: (c, r) => c.tag(1) === r.arg,
  0x202: (c, r) => c.tag(2) === r.arg,
  0x203: (c, r) => [1, 2].some((i) => c.tag(i) === r.arg),
  0x204: (c, r) => [1, 2, 3].some((i) => c.tag(i) === r.arg),
  0x205: (c, r) => c.tag(-1) === r.arg,
  0x206: (c, r) => c.tag(-2) === r.arg,
  0x207: (c, r) => [-1, -2].some((i) => c.tag(i) === r.arg),
  0x208: (c, r) => [-1, -2, -3].some((i) => c.tag(i) === r.arg),
  0x209: (c, r) => c.word(0) === r.text,
  0x20a: (c, r) => c.word(1) === r.text,
  0x20b: (c, r) => c.word(2) === r.text,
  0x20c: (c, r) => [1, 2].some((i) => c.word(i) === r.text),
  0x20d: (c, r) => [1, 2, 3].some((i) => c.word(i) === r.text),
  0x20e: (c, r) => c.word(-1) === r.text,
  0x20f: (c, r) => c.word(-2) === r.text,
  0x210: (c, r) => [-1, -2].some((i) => c.word(i) === r.text),
  0x211: (c, r) => [-1, -2, -3].some((i) => c.word(i) === r.text),
  0x212: (c, r) => c.tag(-1) === r.arg && c.tag(1) === (r.text.charCodeAt(0) || 0),
  0x213: (c, r) => c.tag(-2) === r.arg && c.tag(-1) === (r.text.charCodeAt(0) || 0),
  0x214: (c, r) => c.tag(1) === r.arg && c.tag(2) === (r.text.charCodeAt(0) || 0),
  0x215: (c, r) => c.word(-1) === r.text.slice(0, r.arg) && c.word(0) === r.text.slice(r.arg),
  0x216: (c, r) => c.tag(-1) === r.arg && c.word(0) === r.text,
  0x217: (c, r) => c.word(0) === r.text.slice(0, r.arg) && c.word(1) === r.text.slice(r.arg),
  0x218: (c, r) => c.tag(1) === r.arg && c.word(0) === r.text,
  0x219: (c, r) => c.word(-2) === r.text.slice(0, r.arg) && c.word(0) === r.text.slice(r.arg),
  0x21a: (c, r) => c.tag(-2) === r.arg && c.word(0) === r.text,
  0x21b: (c, r) => c.word(0) === r.text.slice(0, r.arg) && c.word(2) === r.text.slice(r.arg),
  0x21c: (c, r) => c.tag(2) === r.arg && c.word(0) === r.text,
  0x21d: (c, r) => c.word(-1) === r.text.slice(0, r.arg) && c.word(-2) === r.text.slice(r.arg),
  0x21e: (c, r) => c.word(1) === r.text.slice(0, r.arg) && c.word(2) === r.text.slice(r.arg)
});

const lexicalPredicates = Object.freeze({
  0x101: () => true,
  0x102: (c, r) => c.word(0).length === 0 || r.text.includes(c.word(0)[0]),
  0x105: (c, r) => c.word(0).length > 0 && c.word(0).includes(r.text),
  0x106: (c, r) => c.word(0).length > 0 && c.word(0).includes(r.text),
  0x10f: (c, r) => c.word(0).startsWith(r.text),
  0x110: (c, r) => c.word(0).endsWith(r.text),
  0x111: (c, r) => c.word(0).startsWith(r.text),
  0x112: (c, r) => c.word(0).endsWith(r.text),
  0x113: (c, r) => c.word(1) === r.text,
  0x114: (c, r) => c.word(-1) === r.text,
  0x115: (c, r) => c.word(1) === r.text,
  0x116: (c, r) => c.word(-1) === r.text
});

export function applyNativePosLexical(tokens, rules) {
  // 复用上下文入口的有界输入校验与快照，但词法操作不检查候选列表。
  const result = applyNativePosContext(tokens, []);
  if (!Array.isArray(rules) || rules.length > 10000 || result.length * rules.length > 2000000) throw invalid();
  for (const rule of rules) if (!rule || !Object.hasOwn(lexicalPredicates, rule.opcode) ||
    ![rule.from, rule.to, rule.arg].every(u16) || !wordValid(rule.text)) throw invalid();
  for (let index = 0; index < result.length; index += 1) {
    const token = result[index];
    if (token.kind !== 2) continue;
    const context = { word: (delta) => result[index + delta]?.word ?? 'S-T-A-R-T' };
    for (const rule of rules) {
      if (rule.from !== 0 && rule.from !== token.tag) continue;
      if (lexicalPredicates[rule.opcode](context, rule)) token.tag = rule.to;
    }
  }
  return result;
}

export function applyNativePosContext(tokens, rules) {
  if (!Array.isArray(tokens) || tokens.length > 4096 || !Array.isArray(rules) || rules.length > 10000 ||
      tokens.length * rules.length > 2000000) throw invalid();
  for (const rule of rules) if (!rule || !Object.hasOwn(predicates, rule.opcode) ||
    ![rule.from, rule.to, rule.arg].every(u16) || !wordValid(rule.text) ||
    [0x215, 0x217, 0x219, 0x21b, 0x21d, 0x21e].includes(rule.opcode) && rule.arg > rule.text.length) throw invalid();
  const result = tokens.map((token) => {
    if (!token || !wordValid(token.word) || !u16(token.tag) || ![1, 2, 3].includes(token.kind) ||
        !Array.isArray(token.candidates) || token.candidates.length > 256 || !token.candidates.every(u16)) throw invalid();
    return { ...token, candidates: [...token.candidates] };
  });
  for (const rule of rules) for (let index = 0; index < result.length; index += 1) {
    const token = result[index];
    if (token.kind === 3 || token.tag !== rule.from || token.kind !== 2 && !token.candidates.includes(rule.to)) continue;
    const context = { tag: (delta) => result[index + delta]?.tag ?? 65534,
      word: (delta) => result[index + delta]?.word ?? 'S-T-A-R-T' };
    if (predicates[rule.opcode](context, rule)) token.tag = rule.to;
  }
  return result;
}
