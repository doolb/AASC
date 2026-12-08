/** SSML 文本范围到原后分词输入的连接，保留停顿、拼读的独立词边界。 */
import { loadNativeSpellout } from './native_spellout.mjs';
import { loadNativePhoneConverter } from './native_phone_converter.mjs';
import { loadNativeCrossPhoneMapping } from './native_cross_phone_mapping.mjs';
import { nativeEnglishToPhones } from './english_frontend.mjs';

export function prepareNativeSsmlPost(post, source, nodes) {
  const cuts = new Set([0, source.length]);
  for (const node of nodes) {
    if (node.kind === 1) cuts.add(node.start);
    if (node.kind === 4) {
      for (let at = node.start; at <= node.start + node.length; at += 1) cuts.add(at);
    }
  }
  const positions = [...cuts].sort((a, b) => a - b);
  const merged = { chain: [], before: [], after: [], prosodyWords: [], normalizations: [] };
  for (let index = 0; index + 1 < positions.length; index += 1) {
    const start = positions[index], text = source.slice(start, positions[index + 1]);
    if (!text.trim()) continue;
    const result = post.prepareProsody(text, { normalizerAttributesAbsent: true });
    for (const key of Object.keys(merged)) {
      merged[key].push(...result[key].map(item => item && typeof item === 'object' && Number.isInteger(item.start) ? { ...item, start: start + item.start } : item));
    }
  }
  return merged;
}

/** 使用原 EnUS 拼读资源，避开普通混语单字母优先命中中文词典的路径。 */
export function loadNativeSsmlSpellout(directory, phoneTable) {
  const spell = loadNativeSpellout(directory), converter = loadNativePhoneConverter(directory, 'EnUS');
  const mapping = loadNativeCrossPhoneMapping(directory), names = new Map(converter.entries.map(entry => [entry.id, entry.name]));
  return text => {
    if (text.length !== 1 || !spell?.hasCode(text.charCodeAt(0))) throw new Error('SSML 拼读字符尚未覆盖');
    const source = spell.lookupCode(text.charCodeAt(0));
    if (!source.length) throw new Error('SSML 拼读字符没有发音');
    const backend = mapping.convert(source);
    if (backend.status !== 0 || backend.truncated) throw new Error('SSML 拼读映射失败');
    const ids = nativeEnglishToPhones(source.map(code => names.get(code)).map(name => name === '&' ? '-' : name)).map(name => phoneTable.get(name));
    if (!ids.length || ids.some(id => !Number.isInteger(id))) throw new Error('SSML 拼读音素未覆盖');
    return { english: true, ids, syllableCount: 1 + ids.filter(id => id === phoneTable.get('-')).length, backendIds: backend.ids, tones: [] };
  };
}
