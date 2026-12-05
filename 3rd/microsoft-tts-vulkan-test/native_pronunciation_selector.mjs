/** 原 214f70 候选筛选；仅从本机语言资源读取音素定义，不依赖 DLL 或采集数据。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';

const invalid = () => new Error('原发音筛选输入或资源无效');
const ascii = (value) => typeof value === 'string' && value.length <= 127 && !/[^\x20-\x7e]/u.test(value);

export function createNativePronunciationSelector({ flags, ratio, rules }) {
  if (!(flags instanceof Map) || flags.size < 1 || flags.size > 1024 || !Number.isFinite(ratio) ||
      !Array.isArray(rules) || rules.length > 64) throw invalid();
  const classes = new Map(flags);
  for (const [id, value] of classes) {
    if (!Number.isInteger(id) || id < 1 || id > 65535 || !Number.isInteger(value) || value < 0 || value > 0xffffffff) throw invalid();
  }
  const configured = rules.map((rule) => {
    if (!rule || !ascii(rule.pattern) || !rule.pattern || !Number.isInteger(rule.weight) ||
        rule.weight < -2147483648 || rule.weight > 2147483647 || !Array.isArray(rule.choices) || rule.choices.length > 64) throw invalid();
    const choices = rule.choices.map((choice) => {
      if (typeof choice !== 'string' || !choice.length || choice.length > 128 || [...choice].some((id) => !classes.has(id.charCodeAt(0)))) throw invalid();
      return choice;
    });
    return Object.freeze({ pattern: rule.pattern.toLowerCase(), weight: rule.weight, choices: Object.freeze(choices) });
  });
  return Object.freeze({
    ratio, ruleCount: configured.length,
    matchesRules(reference) {
      return Array.isArray(reference) && reference.length === configured.length && reference.every((rule, index) => {
        const expected = configured[index];
        return rule.pattern === expected.pattern && rule.weight === expected.weight && Array.isArray(rule.choices) &&
          rule.choices.length === expected.choices.length && rule.choices.every((choice, i) => choice === expected.choices[i]);
      });
    },
    select(word, phones) {
      if (!ascii(word) || typeof phones !== 'string' || phones.length > 512) throw invalid();
      let filtered = '';
      for (let index = 0; index < phones.length; index++) {
        const id = phones.charCodeAt(index);
        if (!classes.has(id)) throw invalid();
        if (classes.get(id) & 3) filtered += phones[index];
      }
      let adjustment = 0; const folded = word.toLowerCase();
      for (const rule of configured) {
        let wordPosition = 0, phonePosition = 0;
        while (wordPosition <= word.length) {
          const found = folded.indexOf(rule.pattern, wordPosition);
          if (found < 0) break;
          const match = rule.choices.map((choice) => ({ choice, at: filtered.indexOf(choice, phonePosition) })).find((item) => item.at >= 0);
          if (!match) break;
          adjustment = (adjustment + rule.weight) | 0;
          wordPosition = found + rule.pattern.length;
          phonePosition = match.at + match.choice.length;
        }
      }
      const alphabetic = [...word].reduce((sum, ch) => sum + Number(/[A-Za-z]/u.test(ch)), 0);
      return Number(filtered.length < alphabetic * ratio + adjustment);
    }
  });
}

export function loadNativePronunciationSelector(directory) {
  const bytes = loadLanguageResource(directory, 'MSTTSLocEnUS.dat', '4b58a5296f5a4d4dbc817b524468fe8c', '641b3f15ac812e4c8eab132a1aef81c3', 65536);
  if (!bytes) return null;
  const names = parseNativePhoneDefinitions(bytes), byName = new Map([...names].map(([id, name]) => [name.toUpperCase(), id]));
  const flags = new Map();
  for (let index = 0; index < names.size; index++) flags.set(bytes.readUInt16LE(8 + index * 52), bytes.readUInt32LE(8 + index * 52 + 48));
  const encode = (sequence) => sequence.map((name) => {
    const id = byName.get(name); if (!id) throw invalid(); return String.fromCharCode(id);
  }).join('');
  // 原 1d6ff0 的静态拼写补偿，音素编号由当前语言定义转换。
  const rules = [
    { pattern: 'x', weight: 1, choices: [encode(['K', 'S'])] },
    { pattern: 'u', weight: 1, choices: [encode(['Y', 'UW']), encode(['Y', 'UH']), encode(['Y', 'AX'])] }
  ];
  return createNativePronunciationSelector({ flags, ratio: 1.2475, rules });
}
