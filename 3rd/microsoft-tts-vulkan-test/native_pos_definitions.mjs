/** 直接读取原压缩词典中的词性层级；不执行平台DLL，不保存解码后的资源副本。 */
import { loadLanguageResource } from './language_resources.mjs';
import { applyNativePosContext, applyNativePosLexical } from './native_pos_rules.mjs';
import { selectNativePronunciation } from './native_lexicon.mjs';

/** 已分词的同语言普通词路径；没有匹配发音时保留空值，不能冒充完整前端。 */
export function analyzeNativePosWords(words, lexicon, definitions, rules, rnnModel = null) {
  if (!Array.isArray(words) || words.length > 4096 || words.some((word) =>
    typeof word !== 'string' || !word.length || word.length > 127 || /[\u0000-\u001f]/u.test(word))) throw new Error('词性词序列输入无效');
  const tokens = words.map((word) => ({ word, tag: definitions.defaultTag, kind: 0,
    ...prepareNativePosCandidates(lexicon, word, definitions) }));
  return tagNativePosTokens(tokens, definitions, rules, { rnnModel }).map((token) => ({
    ...token, phones: selectNativePronunciation(lexicon.pronunciations(token.word), token.tag)
  }));
}

const invalid = () => new Error('原词性定义格式无效');
export function loadNativePosDefinitions(directory, language = 'ZhCN') {
  if (!['ZhCN', 'EnUS'].includes(language)) throw invalid();
  const filename = `MSTTSLoc${language}.dat`;
  const lexicon = loadLanguageResource(directory, filename, '461fd77bb1e76445adee81354818a303',
    '029ca9f9906586459eb4457690c1a3c4', 32 * 1024 * 1024);
  const bases = loadLanguageResource(directory, filename, 'd1d11ff8ec6f0d4e8893f4b94152d5b0',
    'b24813ed15faea499914b2633324ee48', 65536);
  if (!lexicon && !bases) return null;
  return parseNativePosDefinitions(lexicon, bases);
}

export function parseNativePosDefinitions(input, baseInput) {
  if (!Buffer.isBuffer(input) || input.length < 0xa4 || input.length > 32 * 1024 * 1024 ||
      input.toString('hex', 0, 16) !== 'b3884aeedc2938408c6c6aab8ba3724c' || input.readUInt32LE(0x24) !== input.length ||
      !Buffer.isBuffer(baseInput) || baseInput.length < 4 || baseInput.length > 65536) throw invalid();
  const bytes = Buffer.from(input), baseBytes = Buffer.from(baseInput), baseCount = baseBytes.readUInt32LE();
  if (!baseCount || baseCount > 32766 || baseBytes.length !== 4 + baseCount * 2) throw invalid();
  const segment = (field) => {
    const start = bytes.readUInt32LE(field), size = bytes.readUInt32LE(field + 4);
    if (start < 0xa4 || start % 4 || start + size > bytes.length) throw invalid();
    return bytes.subarray(start, start + size);
  };
  const huffman = segment(0x68), records = segment(0x78), stream = segment(0x88);
  if (huffman.length < 12 || !records.length || records.length % 10 || records.length / 10 >= 65535 ||
      !stream.length || stream.length % 4) throw invalid();
  const leaves = huffman.readUInt32LE(), count = huffman.readUInt32LE(4), root = huffman.readUInt32LE(8);
  if (!leaves || leaves > count || count > 65535 || root >= count || 12 + leaves * 2 + count * 4 !== huffman.length) throw invalid();
  const tree = 12 + leaves * 2;
  const states = new Uint8Array(count), pending = [[root, 0, false]];
  while (pending.length) {
    const [node, depth, done] = pending.pop();
    if (node >= count || depth > 128 || states[node] === 1 && !done) throw invalid();
    if (done) { states[node] = 2; continue; }
    if (states[node] === 2) continue;
    states[node] = 1; pending.push([node, depth, true]);
    const left = huffman.readUInt16LE(tree + node * 4), right = huffman.readUInt16LE(tree + node * 4 + 2);
    if (left === 65535) { if (node >= leaves) throw invalid(); }
    else pending.push([right, depth + 1, false], [left, depth + 1, false]);
  }
  let steps = 0;
  const name = (position) => {
    let value = '';
    for (let index = 0; index <= 1024; index += 1) {
      let node = root;
      while (huffman.readUInt16LE(tree + node * 4) !== 65535) {
        if (++steps > 2000000 || position >= stream.length * 8) throw invalid();
        const bit = (stream.readUInt32LE((position >>> 5) * 4) >>> (position & 31)) & 1;
        node = huffman.readUInt16LE(tree + node * 4 + bit * 2); position += 1;
      }
      const code = huffman.readUInt16LE(12 + node * 2);
      if (!code) return value;
      value += String.fromCharCode(code);
    }
    throw invalid();
  };
  const attributes = Array.from({ length: records.length / 10 }, (_, index) => {
    const offset = index * 10, id = records.readUInt16LE(offset), parent = records.readUInt16LE(offset + 4);
    if (id !== index || parent !== 65535 && parent >= records.length / 10) throw invalid();
    return Object.freeze({ id, parent, name: name(records.readUInt32LE(offset + 6)) });
  });
  const bases = new Set(Array.from({ length: baseCount }, (_, index) => baseBytes.readUInt16LE(4 + index * 2)));
  if (bases.size !== baseCount || [...bases].some((id) => id >= attributes.length)) throw invalid();
  const pos = attributes.find((attribute) => attribute.name.toLowerCase() === 'pos');
  if (!pos) throw invalid();
  const entries = [];
  for (const attribute of attributes) {
    let current = attribute, base = 65535, isPos = false;
    const seen = new Set();
    while (current) {
      if (seen.has(current.id)) throw invalid();
      seen.add(current.id);
      if (base === 65535 && bases.has(current.id)) base = current.id;
      if (current.parent === pos.id) isPos = true;
      current = attributes[current.parent];
    }
    if (isPos) entries.push(Object.freeze({ ...attribute, base, hasBase: base !== 65535, isBase: bases.has(attribute.id) }));
  }
  const unknown = entries.find((entry) => entry.name === 'unknown');
  if (!unknown || unknown.parent !== pos.id || !unknown.isBase || unknown.base !== unknown.id) throw invalid();
  const lookup = new Map(entries.map((entry) => [entry.id, entry]));
  return Object.freeze({ defaultTag: unknown.id, attributes: Object.freeze(attributes), entries: Object.freeze(entries),
    base: (id) => lookup.get(id)?.base ?? unknown.id,
    hasBase: (id) => lookup.get(id)?.hasBase ?? false,
    isBase: (id) => lookup.has(id) && lookup.get(id).base === id });
}

/** 原175c54/1ef984的同语言候选准备；跨语言词性映射由后续上层恢复。 */
export function prepareNativePosCandidates(lexicon, word, definitions) {
  if (!lexicon || typeof lexicon.lookup !== 'function' || typeof lexicon.attributeGroup !== 'function' ||
      !definitions || typeof definitions.hasBase !== 'function' || typeof definitions.base !== 'function') throw invalid();
  const records = lexicon.lookup(word), variants = [], candidates = [], seen = new Set();
  if (records === null) return { variants, candidates };
  if (!Array.isArray(records) || records.length > 512) throw invalid();
  let steps = 0;
  for (const record of records) {
    if (record.kind !== 3) continue;
    if (typeof record.value !== 'string' || record.value.length > 384) throw invalid();
    for (let index = 0; index < record.value.length; index += 1) {
      const group = record.value.charCodeAt(index);
      if (seen.has(group)) continue;
      seen.add(group);
      let selected = null;
      for (const id of lexicon.attributeGroup(group)) {
        if (++steps > 200000) throw invalid();
        if (definitions.hasBase(id) && (selected === null || id > selected)) selected = id;
      }
      if (selected === null || selected === definitions.defaultTag || variants.includes(selected)) continue;
      if (variants.length >= 256) throw invalid();
      variants.push(selected);
      const base = definitions.base(selected);
      if (!candidates.includes(base)) candidates.push(base);
    }
  }
  return { variants, candidates };
}

/** 原229940规则路径及显式22b0a0神经路径，共享候选分类与变体回填。 */
export function tagNativePosTokens(tokens, definitions, rules, options = {}) {
  const { context = true, preserveTag = false, rnnModel = null } = options;
  const validId = (id) => Number.isInteger(id) && id >= 0 && id <= 65535;
  if (!Array.isArray(tokens) || tokens.length > 4096 || !definitions || !validId(definitions.defaultTag) ||
      typeof definitions.base !== 'function' || typeof definitions.isBase !== 'function' ||
      typeof context !== 'boolean' || typeof preserveTag !== 'boolean' || !rules ||
      rnnModel !== null && (typeof rnnModel.predict !== 'function' || preserveTag || !context)) throw invalid();
  let result = tokens.map((token) => {
    if (!token || !validId(token.tag) || ![0, 1, 2, 3].includes(token.kind) ||
        !Array.isArray(token.variants) || token.variants.length > 256 || !token.variants.every(validId) ||
        !Array.isArray(token.candidates) || token.candidates.length > 256 || !token.candidates.every(validId)) throw invalid();
    const copy = { ...token, variants: [...token.variants], candidates: [...token.candidates] };
    if (copy.kind === 3) return copy;
    const first = copy.candidates[0] ?? definitions.defaultTag;
    copy.kind = first === definitions.defaultTag ? 2 : copy.candidates.length === 1 ? 3 : 1;
    if (!preserveTag) copy.tag = first;
    return copy;
  });
  // 即使关闭转换也进行词字符串及总量校验。
  result = applyNativePosContext(result, []);
  if (!preserveTag) result = applyNativePosLexical(result, rules.lexical);
  if (rnnModel) {
    // 原22b15c逐码元towlower在C locale只折叠ASCII，不改变非ASCII或字符串长度。
    const predictions = rnnModel.predict(result.map((token) => token.word.replace(/[A-Z]/gu, (char) => String.fromCharCode(char.charCodeAt(0) + 32))));
    if (!Array.isArray(predictions) || predictions.length > result.length) throw invalid();
    predictions.forEach((label, index) => {
      const token = result[index];
      if (token.kind === 3 || label === 'O') return;
      if (typeof label !== 'string' || !/^\d{1,5}$/u.test(label) || !validId(Number(label))) throw invalid();
      const tag = Number(label);
      const allowed = token.kind === 1 ? token.candidates.includes(tag) : token.tag === definitions.defaultTag;
      if (allowed) token.tag = tag;
    });
  }
  if (context) result = applyNativePosContext(result, rules.context);
  for (const token of result) {
    if (token.kind === 2 || token.kind === 3 && token.candidates.length !== 1) continue;
    if (!definitions.isBase(token.tag)) { token.tag = definitions.defaultTag; continue; }
    const variant = token.variants.find((id) => definitions.base(id) === token.tag);
    if (variant !== undefined) token.tag = variant;
  }
  return result;
}
