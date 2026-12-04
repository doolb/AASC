/** 原 POSTWORDBREAKER 的词序和替换表，仅供独立前端研究。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativeVocabTrie } from './native_vocab_trie.mjs';

const invalid = () => new Error('原分词后处理资源格式无效');
const TYPE = 'f336cc998014e74bb3cd3479c7915bc7';
const INSTANCE = 'b57afeb1674d4a418dc3cecc2c10b191';

export function loadNativePostWordbreaker(directory) {
  const bytes = loadLanguageResource(directory, 'MSTTSLocZhCN.dat', TYPE, INSTANCE, 32 * 1024 * 1024);
  return bytes ? parseNativePostWordbreaker(bytes) : null;
}

export function parseNativePostWordbreaker(input) {
  if (!Buffer.isBuffer(input) || input.length < 64 || input.length > 32 * 1024 * 1024) throw invalid();
  const bytes = Buffer.from(input);
  const trieStart = bytes.readUInt32LE(0), trieBytes = bytes.readUInt32LE(4), count = bytes.readUInt32LE(8);
  const stringsStart = 12 + count * 4;
  if (!count || count > 1000000 || stringsStart > trieStart || trieStart + trieBytes !== bytes.length ||
      trieStart % 2 || trieBytes < 48) throw invalid();
  const trie = parseNativeVocabTrie(bytes.subarray(trieStart));
  if (trie.count !== count) throw invalid();
  const replacements = new Array(count), decoded = new Map();
  let remainingUnits = 8000000;
  for (let index = 0; index < count; index += 1) {
    const offset = bytes.readUInt32LE(12 + index * 4), start = stringsStart + offset;
    if (offset % 2 || start + 2 > trieStart) throw invalid();
    if (decoded.has(offset)) { replacements[index] = decoded.get(offset); continue; }
    let end = start;
    while (end + 2 <= trieStart && bytes.readUInt16LE(end) !== 0 && end - start <= 1024) {
      if (--remainingUnits < 0) throw invalid();
      end += 2;
    }
    if (end + 2 > trieStart || end - start > 1024 || bytes.readUInt16LE(end) !== 0) throw invalid();
    replacements[index] = bytes.toString('utf16le', start, end);
    decoded.set(offset, replacements[index]);
  }
  return Object.freeze({ count,
    keyAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= count) throw invalid();
      return trie.wordAt(index);
    },
    replacementAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= count) throw invalid();
      return replacements[index];
    },
    createTemplateMatcher({ maximumEnumerationSteps = 2000000 } = {}) {
      if (!Number.isSafeInteger(maximumEnumerationSteps) || maximumEnumerationSteps < 1 || maximumEnumerationSteps > 10000000) throw invalid();
      const templates = [];
      for (const { index, word: pattern } of trie.words(maximumEnumerationSteps)) {
        const star = pattern.indexOf('*');
        if (star < 0) continue;
        if (star !== pattern.lastIndexOf('*') || templates.length >= 2048) throw invalid();
        const before = pattern.slice(0, star), after = pattern.slice(star + 1);
        const escape = (part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        templates.push(Object.freeze({ index, pattern, before,
          expression: new RegExp(`^${escape(before)}(.+)${escape(after)}`, 's') }));
      }
      return Object.freeze({
        templateKeys: () => templates.map(({ pattern }) => pattern),
        match(key) {
          if (typeof key !== 'string' || !key.length || key.length > 512 || key.includes('\0')) throw new Error('原模板查询输入无效');
          const literal = key.split('*', 1)[0];
          const raw = literal ? trie.lookup(literal) : { index: -1, matched: 0 };
          let best = raw.index < 0 ? null : { index: raw.index, consumed: raw.matched, captures: [], literal: true, specificity: raw.matched };
          for (const template of templates) {
            const match = template.expression.exec(key);
            if (!match) continue;
            const candidate = { index: template.index, consumed: match[0].length, literal: false,
              specificity: template.pattern.length - 1,
              captures: [{ start: template.before.length, end: template.before.length + match[1].length }] };
            if (!best || candidate.consumed > best.consumed ||
                candidate.consumed === best.consumed && !best.literal &&
                  (candidate.specificity > best.specificity || candidate.specificity === best.specificity && candidate.index < best.index)) best = candidate;
          }
          if (!best) return null;
          return Object.freeze({ index: best.index, consumed: best.consumed,
            captures: Object.freeze(best.captures.map((capture) => Object.freeze(capture))) });
        }
      });
    },
    longest(key) {
      if (typeof key !== 'string' || !key.length || key.length > 512 || key.includes('\0')) throw new Error('原分词后处理查询输入无效');
      const result = trie.lookup(key);
      if (result.index < 0) return null;
      return Object.freeze({ index: result.index, length: result.matched,
        pattern: key.slice(0, result.matched), replacement: replacements[result.index],
        wordBoundary: result.matched === key.length || key[result.matched] === ',' });
    },
    exact(key) {
      if (typeof key !== 'string' || !key.length || key.length > 512 || key.includes('\0')) throw new Error('原分词后处理查询输入无效');
      const result = trie.lookup(key);
      if (result.matched !== key.length) return null;
      return Object.freeze({ index: result.index, replacement: replacements[result.index] });
    }
  });
}
