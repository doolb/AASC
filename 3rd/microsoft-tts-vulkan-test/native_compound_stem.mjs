/** 原 1f3b10 的受限小写英语词根候选；完整词形变换由上层另行恢复。 */
import { loadNativeLexicon } from './native_lexicon.mjs';
import { loadNativePosDefinitions } from './native_pos_definitions.mjs';
import { loadNativePronunciationSelector } from './native_pronunciation_selector.mjs';
const invalid = () => new Error('原词根候选输入或分支未覆盖');
const NOT_FOUND = -2147188713;

export function createNativeCompoundStem({ lexicon, definitions, selector }) {
  if (!lexicon || typeof lexicon.pronunciations !== 'function' || !definitions || typeof definitions.hasBase !== 'function' ||
      !selector || typeof selector.select !== 'function') throw invalid();
  return Object.freeze({
    lookup(word) {
      if (typeof word !== 'string' || !/^[a-z]+$/u.test(word) || word.length > 127) throw invalid();
      const entries = lexicon.pronunciations(word); if (!Array.isArray(entries) || entries.length > 512) throw invalid();
      const queries = [], kept = []; let status = NOT_FOUND;
      for (const entry of entries) {
        if (!(entry.flags & 0x4000)) continue;
        if (!Array.isArray(entry.groups) || !entry.groups.length || entry.groups.length > 512) throw invalid();
        const attributes = new Set();
        for (const group of entry.groups) {
          if (!Array.isArray(group) || group.length > 512 || group.some((id) => !Number.isInteger(id) || id < 0 || id > 65535)) throw invalid();
          const ids = group.filter((id) => definitions.hasBase(id)); if (!ids.length) continue;
          attributes.add(Math.max(...ids));
        }
        for (const attribute of attributes) {
          if (queries.length >= 512) throw invalid();
          status = selector.select(word, entry.phones); if (![0,1].includes(status)) throw invalid();
          queries.push({ phones: entry.phones, attribute, status });
          if (status === 1) kept.push({ phones: entry.phones, attribute });
        }
      }
      return { status: kept.length ? status : NOT_FOUND, queries, kept };
    }
  });
}
export function loadNativeCompoundStem(directory) {
  const lexicon = loadNativeLexicon(directory, 'EnUS'), definitions = loadNativePosDefinitions(directory, 'EnUS'), selector = loadNativePronunciationSelector(directory);
  if (!lexicon || !definitions || !selector) return null;
  return createNativeCompoundStem({ lexicon, definitions, selector });
}
