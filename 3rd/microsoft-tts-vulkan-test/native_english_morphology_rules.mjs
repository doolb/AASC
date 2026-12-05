/** 原 EnUS 静态词形规则的语义描述；编号由本机语言容器转换，不加载 DLL。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
import { loadNativePosDefinitions } from './native_pos_definitions.mjs';

// 原 1de70f 使用的32条静态规则；这里只描述算法常量，不包含词典或模型参数。
const RULES = [
  ['S',0,[['verb','verb'],['noun','noun']]],
  ['D',7,[['verb','verb'],['verb','adj'],['verb','verbpastp']]],
  ['IH NG',5,[['verb','verbing'],['verb','adj'],['verb','noun']]],
  ['S',0,[['noun','noun']]], ['',0,[['noun','noun']]],
  ['ER',7,[['verb','noun'],['adj','adj'],['adv','adv'],['adj','adv']]],
  ['AX S T',7,[['adj','adj'],['adv','adv'],['adj','adv']]],
  ['ER',5,[['verb','noun']]], ['M AX N T',2,[['verb','noun']]],
  ['IH JH',5,[['verb','noun']]], ['L IH S',2,[['noun','adj']]],
  ['IY',5,[['noun','adj'],['adj','adv']]],
  ['AX D L IY',7,[['verb','adj'],['verb','adv']]],
  ['L IY',16,[['noun','adj'],['adj','adv']]],
  ['AX - B AX L',7,[['verb','adj'],['noun','adj']]],
  ['N IH S',2,[['adj','noun']]],
  ['IH Z AX M',1,[['adj','noun'],['noun','noun']]],
  ['AY Z',1,[['noun','verb'],['adj','verb']]],
  ['AY Z',1,[['noun','verb'],['adj','verb']]],
  ['H UH D',0,[['noun','noun']]], ['F AX L',0,[['noun','adj'],['verb','adj']]],
  ['L AY K',0,[['noun','adj']]], ['W AY Z',2,[['noun','adj']]],
  ['IH SH',5,[['noun','adj']]], ['AX - B L IY',7,[['verb','adv'],['noun','adv']]],
  ['SH IH 2 P',0,[['noun','noun']]], ['L IY',0,[['adj','adv']]],
  ['S AX M',2,[['noun','adj']]], ['AX L IY',12,[['noun','adv']]],
  ['IH Z AX M',1,[['adj','noun'],['noun','noun']]],
  ['AY Z',1,[['noun','verb'],['adj','verb']]],
  ['AY Z',1,[['noun','verb'],['adj','verb']]]
];
const invalid = () => new Error('原英语词形规则定义无效');
export function resolveNativeEnglishMorphologyRules(phoneNames, attributes) {
  if (!(phoneNames instanceof Map) || !Array.isArray(attributes)) throw invalid();
  const phones = new Map();
  for (const [id, name] of phoneNames) {
    if (!Number.isInteger(id) || id < 1 || id > 65535 || typeof name !== 'string' || !name || phones.has(name.toUpperCase())) throw invalid();
    phones.set(name.toUpperCase(), id);
  }
  const position = (name) => {
    const matches = attributes.filter((entry) => entry.name === name);
    if (matches.length !== 1 || !Number.isInteger(matches[0].id) || matches[0].id < 0 || matches[0].id > 65535) throw invalid(); return matches[0].id;
  };
  return Object.freeze(RULES.map(([sequence, flags, pairs], kind) => {
    const pronunciation = sequence ? sequence.split(' ').map((name) => { const id = phones.get(name); if (!id) throw invalid(); return String.fromCharCode(id); }).join('') : '';
    const transitions = pairs.map(([from, to]) => Object.freeze({ from: position(from), to: position(to) }));
    return Object.freeze({ kind, flags, phones: pronunciation, transitions: Object.freeze(transitions) });
  }));
}
export function loadNativeEnglishMorphologyRules(directory) {
  const bytes = loadLanguageResource(directory, 'MSTTSLocEnUS.dat', '4b58a5296f5a4d4dbc817b524468fe8c', '641b3f15ac812e4c8eab132a1aef81c3', 65536), definitions = loadNativePosDefinitions(directory, 'EnUS');
  if (!bytes || !definitions) return null;
  return resolveNativeEnglishMorphologyRules(parseNativePhoneDefinitions(bytes), definitions.attributes);
}
