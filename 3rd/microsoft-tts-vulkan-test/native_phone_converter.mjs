import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
import { isNativeTnSpace } from './native_tn_network.mjs';
const invalid = () => new Error('原音素转换资源或输入无效');
const fold = (text) => text.replace(/[a-z]/gu, (unit) => String.fromCharCode(unit.charCodeAt(0) - 32));
export function loadNativePhoneConverter(directory, language = 'ZhCN') {
  if (!['ZhCN', 'EnUS'].includes(language)) throw invalid();
  const bytes = loadLanguageResource(directory, `MSTTSLoc${language}.dat`, '4b58a5296f5a4d4dbc817b524468fe8c', '641b3f15ac812e4c8eab132a1aef81c3', 65536);
  return bytes ? parseNativePhoneConverter(bytes) : null;
}
export function parseNativePhoneConverter(bytes) {
  const definitions = parseNativePhoneDefinitions(bytes);
  const entries = [...definitions].map(([id, name]) => Object.freeze({ id, name, folded: fold(name) }));
  if (entries.some((entry, index) => index > 0 && entries[index - 1].folded > entry.folded)) throw invalid();
  const lookup = (name) => {
    if (typeof name !== 'string' || name.length > 1024 || name.includes('\0')) throw invalid();
    const key = fold(name); let start = 0, length = entries.length;
    while (length > 0) {
      const half = Math.floor(length / 2), middle = start + half, entry = entries[middle];
      if (entry.folded === key) return entry.id;
      if (key < entry.folded) length = half;
      else { start = middle + 1; length -= half + 1; }
    }
    return null;
  };
  return Object.freeze({ entries: Object.freeze(entries), lookup,
    convert(text, capacity = 385) {
      if (typeof text !== 'string' || text.length > 65536 || text.includes('\0') ||
          !Number.isInteger(capacity) || capacity < 1 || capacity > 4096) throw invalid();
      const ids = []; let at = 0;
      while (at < text.length) {
        while (at < text.length && isNativeTnSpace(text.charCodeAt(at))) at += 1;
        if (at === text.length) break;
        const start = at;
        while (at < text.length && !isNativeTnSpace(text.charCodeAt(at))) at += 1;
        if (at - start > 19) return { status: 0x80048016, ids, truncated: false };
        const id = lookup(text.slice(start, at));
        if (id === null) return { status: 0x80048016, ids, truncated: false };
        // 原函数先验证下一项再检查容量；即使容量已满，坏名称也必须返回错误。
        if (ids.length >= capacity - 1) return { status: 0, ids, truncated: true };
        ids.push(id);
      }
      return { status: 0, ids, truncated: false };
    }
  });
}
