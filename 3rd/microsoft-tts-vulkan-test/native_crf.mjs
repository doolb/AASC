/** 原CRF资源与局部浮点评分；尚未接入上下文属性提取和完整解码。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativeVocabTrie } from './native_vocab_trie.mjs';
const invalid = () => new Error('原CRF资源格式无效');
const f = Math.fround;
export function loadNativeCrfModels(directory, language = 'ZhCN') {
  if (!['ZhCN', 'EnUS'].includes(language)) throw invalid();
  const bytes = loadLanguageResource(directory, `MSTTSLoc${language}.dat`, 'b9779fd4828960489d5d55919cf4f54e',
    '7f5d133e108b14438690ddd7df4eb5bc', 32 * 1024 * 1024);
  return bytes ? parseNativeCrfModels(bytes) : null;
}
export function parseNativeCrfModels(input) {
  if (!Buffer.isBuffer(input) || input.length < 12 || input.length > 32 * 1024 * 1024) throw invalid();
  const bytes = Buffer.from(input), strings = bytes.readUInt32LE(), base = bytes.readUInt32LE(4), count = bytes.readUInt32LE(8);
  if (!count || count > 256 || base < 12 + count * 8 || strings <= base || strings >= bytes.length) throw invalid();
  const result = new Map();
  for (let index = 0; index < count; index += 1) {
    const start = base + bytes.readUInt32LE(12 + index * 4);
    const end = index + 1 < count ? base + bytes.readUInt32LE(16 + index * 4) : strings;
    const nameStart = strings + bytes.readUInt32LE(12 + count * 4 + index * 4);
    if (start < base || end <= start || end > strings || nameStart >= bytes.length || nameStart % 2) throw invalid();
    let nameEnd = nameStart;
    while (nameEnd + 2 <= bytes.length && bytes.readUInt16LE(nameEnd) && nameEnd - nameStart < 256) nameEnd += 2;
    if (nameEnd === nameStart || nameEnd + 2 > bytes.length || bytes.readUInt16LE(nameEnd)) throw invalid();
    const name = bytes.toString('utf16le', nameStart, nameEnd);
    if (result.has(name)) throw invalid();
    // 模型独立有界解析，保留目录原顺序，资源不写盘。
    if (end - start < 68) throw invalid();
    const declared = bytes.readUInt32LE(start + 20) + 20;
    if (declared > end - start || declared < 68) throw invalid();
    result.set(name, Object.freeze({ ...parseNativeCrfModel(bytes.subarray(start, start + declared)), directoryTrailingBytes: end - start - declared }));
  }
  return result;
}
export function parseNativeCrfModel(input) {
  if (!Buffer.isBuffer(input) || input.length < 68 || input.length > 32 * 1024 * 1024) throw invalid();
  const bytes = Buffer.from(input);
  if (bytes.toString('hex', 0, 20) !== '54440000430d5c0d7bbdd7409a9c266b31969fdd' ||
      bytes.readUInt32LE(20) + 20 !== bytes.length || bytes.toString('ascii', 28, 32) !== 'CRF\0' || bytes.readUInt32LE(32) !== 100) throw invalid();
  const [strings, stringBytes, labelCount, templateCount, trieBytes, unigramBytes, bigramBytes] =
    Array.from({ length: 7 }, (_, index) => bytes.readUInt32LE(36 + index * 4));
  const scale = bytes.readFloatLE(64), trieStart = 68 + (labelCount + templateCount) * 4;
  const unigramStart = trieStart + trieBytes, bigramStart = unigramStart + unigramBytes;
  if (!labelCount || labelCount > 256 || templateCount > 4096 || !Number.isFinite(scale) || Math.abs(scale) > 1e6 ||
      stringBytes % 2 || unigramBytes % 4 || bigramBytes % 4 || trieStart > bytes.length ||
      bigramStart + bigramBytes !== strings || strings + stringBytes !== bytes.length) throw invalid();
  const readString = (offset) => {
    if (offset % 2 || offset >= stringBytes) throw invalid();
    let end = strings + offset;
    while (end + 2 <= bytes.length && bytes.readUInt16LE(end) && end - strings - offset < 8192) end += 2;
    if (end + 2 > bytes.length || bytes.readUInt16LE(end) || end === strings + offset) throw invalid();
    return bytes.toString('utf16le', strings + offset, end);
  };
  const labels = Array.from({ length: labelCount }, (_, index) => readString(bytes.readUInt32LE(68 + index * 4)));
  const templates = Array.from({ length: templateCount }, (_, index) => readString(bytes.readUInt32LE(68 + (labelCount + index) * 4)));
  if (templates.some((value) => !/^[UDB]/u.test(value))) throw invalid();
  const trie = parseNativeVocabTrie(bytes.subarray(trieStart, unigramStart));
  if (trie.count * labelCount * 4 > unigramBytes + bigramBytes) throw invalid();
  for (let at = unigramStart; at < strings; at += 4) if (!Number.isFinite(bytes.readFloatLE(at))) throw invalid();
  const score = (indices, label, previous = null) => {
    if (!Array.isArray(indices) || indices.length > 4096 || !Number.isInteger(label) || label < 0 || label >= labelCount ||
        previous !== null && (!Number.isInteger(previous) || previous < 0 || previous >= labelCount)) throw invalid();
    let sum = 0;
    for (const index of indices) {
      if (!Number.isInteger(index) || index < -1) throw invalid();
      if (index === -1) continue;
      const at = previous === null ? unigramStart + (index * labelCount + label) * 4 : bigramStart + (index + previous * labelCount + label) * 4;
      if (!Number.isSafeInteger(at) || at < unigramStart || at + 4 > strings || previous === null && index >= trie.count) throw invalid();
      sum = f(sum + bytes.readFloatLE(at));
    }
    return f(sum * scale);
  };
  return Object.freeze({ language: bytes.readUInt16LE(24), labels: Object.freeze(labels), templates: Object.freeze(templates),
    featureCount: trie.count, scale, unigramBytes, bigramBytes, featureAt: (index) => trie.wordAt(index),
    featureIndex: (text) => { const result = trie.lookup(text); return result.matched === text.length ? result.index : -1; },
    scoreUnigram: (indices, label) => score(indices, label), scoreBigram: (indices, previous, label) => score(indices, label, previous) });
}
