/** 原 CCompAttribLex 位哈希/Huffman 查询；词典来自现有语言包，不生成或分发词条副本。 */
import { loadLanguageResource } from './language_resources.mjs';

const invalid = () => new Error('原生发音词典格式无效');
const TYPE = '461fd77bb1e76445adee81354818a303';
const INSTANCE = '029ca9f9906586459eb4457690c1a3c4';
const PHONE_TYPE = '4b58a5296f5a4d4dbc817b524468fe8c';
const PHONE_INSTANCE = '641b3f15ac812e4c8eab132a1aef81c3';

/** 原207464：重复标志记录创建新的候选，不能把属性合并到前一发音。 */
export function expandNativePronunciations(records, attributeGroup) {
  if (records === null) return [];
  if (!Array.isArray(records) || records.length > 512) throw invalid();
  const result = [];
  let current = null, hasFlags = false;
  const append = () => { if (current) result.push(Object.freeze({ ...current, groups: Object.freeze(current.groups) })); };
  for (const record of records) {
    if (record.kind === 1) {
      if (typeof record.value !== 'string' || record.value.length > 384) throw invalid();
      append(); current = { phones: record.value, flags: 0xffffffff, groups: [] }; hasFlags = false;
      continue;
    }
    if (!current) throw invalid();
    if (record.kind === 2) {
      if (!Number.isInteger(record.value) || record.value < 0 || record.value > 65535) throw invalid();
      if (hasFlags) { append(); current = { phones: current.phones, flags: record.value, groups: [] }; }
      current.flags = record.value; hasFlags = true;
      continue;
    }
    if (record.kind !== 3 || typeof record.value !== 'string' || record.value.length > 384) throw invalid();
    for (let index = 0; index < record.value.length; index += 1) {
      if (current.groups.length >= 512) throw invalid();
      current.groups.push(attributeGroup(record.value.charCodeAt(index)));
    }
  }
  append(); return Object.freeze(result);
}

/** 原175020只匹配精确属性；基础词性和缺省回退由上层负责。 */
export function selectNativePronunciation(pronunciations, tag) {
  if (!Number.isInteger(tag) || tag < 0 || tag > 65535) throw invalid();
  return pronunciations.find((item) => item.groups.some((group) => group.includes(tag)))?.phones ?? null;
}

export function loadNativeLexicon(modelDirectory, language = 'EnUS') {
  if (!['EnUS', 'ZhCN'].includes(language)) throw invalid();
  const filename = `MSTTSLoc${language}.dat`;
  const bytes = loadLanguageResource(modelDirectory, filename, TYPE, INSTANCE, 32 * 1024 * 1024);
  if (!bytes) return null;
  const definitions = loadLanguageResource(modelDirectory, filename, PHONE_TYPE, PHONE_INSTANCE, 65536);
  if (!definitions) throw invalid();
  return parseNativeLexicon(bytes, parseNativePhoneDefinitions(definitions));
}

export function parseNativePhoneDefinitions(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) throw invalid();
  const stride = bytes.readUInt32LE(0), count = bytes.readUInt32LE(4);
  if (stride !== 52 || count < 1 || count > 1024 || bytes.length !== 8 + stride * count) throw invalid();
  const names = new Map();
  for (let index = 0; index < count; index += 1) {
    const start = 8 + index * stride, id = bytes.readUInt16LE(start);
    let end = start + 2;
    while (end < start + 44 && bytes.readUInt16LE(end)) end += 2;
    if (!id || names.has(id) || end === start + 2 || end >= start + 44) throw invalid();
    names.set(id, bytes.toString('utf16le', start + 2, end));
  }
  return names;
}

export function parseNativeLexicon(bytes, names = new Map()) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 0xa4 || bytes.length > 32 * 1024 * 1024 ||
      bytes.toString('hex', 0, 16) !== 'b3884aeedc2938408c6c6aab8ba3724c' ||
      bytes.readUInt32LE(0x24) !== bytes.length) throw invalid();
  const u32 = (offset) => bytes.readUInt32LE(offset);
  const streamStart = u32(0x90), streamBytes = u32(0x94);
  const hashStart = u32(0x3c), slots = u32(0x40), width = u32(0x44);
  const language = bytes.readUInt16LE(0x20);
  if (![0x409, 0x804].includes(language) || !slots || slots > 4000000 || width < 1 || width > 31 ||
      hashStart < 0xa4 || hashStart + Math.ceil(slots * width / 8) > bytes.length ||
      streamStart < 0xa4 || !streamBytes || streamBytes % 4 || streamStart + streamBytes > bytes.length) throw invalid();
  // 原装载器逐一验证所有已声明的区段；未知属性也不能越界。
  for (let field = 0x48; field <= 0x90; field += 8) {
    const start = u32(field), size = u32(field + 4);
    if (start % 4 || start + size > bytes.length) throw invalid();
  }
  const tables = [0x48, 0x50, 0x58, 0x60].map((field) => {
    const start = u32(field), size = u32(field + 4);
    if (size < 12) throw invalid();
    const leaves = u32(start), count = u32(start + 4), root = u32(start + 8);
    if (!leaves || leaves > count || count < 2 || count > 65535 || root >= count || 12 + leaves * 2 + count * 4 !== size) throw invalid();
    const symbols = bytes.subarray(start + 12, start + 12 + leaves * 2);
    const tree = bytes.subarray(start + 12 + leaves * 2, start + size);
    for (let node = 0; node < count; node += 1) {
      const left = tree.readUInt16LE(node * 4), right = tree.readUInt16LE(node * 4 + 2);
      if (left === 65535 ? node >= leaves : left >= count || right >= count) throw invalid();
    }
    // 资源 Huffman 树必须无环且深度有限，避免坏资源在请求线程中无限解码。
    const states = new Uint8Array(count), pending = [[root, 0, false]];
    while (pending.length) {
      const [node, depth, complete] = pending.pop();
      if (complete) { states[node] = 2; continue; }
      if (states[node] === 1 || depth > 128) throw invalid();
      if (states[node] === 2) continue;
      states[node] = 1; pending.push([node, depth, true]);
      const left = tree.readUInt16LE(node * 4);
      if (left !== 65535) pending.push([tree.readUInt16LE(node * 4 + 2), depth + 1, false], [left, depth + 1, false]);
    }
    return { symbols, tree, root };
  });
  const bit = (cursor, budget) => {
    if (--budget.left < 0 || cursor.position >= streamBytes * 8) throw invalid();
    const value = (u32(streamStart + (cursor.position >>> 5) * 4) >>> (cursor.position & 31)) & 1;
    cursor.position += 1;
    return value;
  };
  const symbol = (table, cursor, budget) => {
    let node = table.root;
    while (table.tree.readUInt16LE(node * 4) !== 65535) {
      node = table.tree.readUInt16LE(node * 4 + bit(cursor, budget) * 2);
    }
    return table.symbols.readUInt16LE(node * 2);
  };
  const string = (table, cursor, budget, maximum) => {
    const output = [];
    while (output.length <= maximum) {
      const value = symbol(table, cursor, budget);
      if (!value) return String.fromCharCode(...output);
      output.push(value);
    }
    throw invalid();
  };
  return Object.freeze({
    language,
    /** kind3记录是1基属性组编号；必须经过索引表，不能直接当成词性ID。 */
    attributeGroup(group) {
      const offsets = u32(0x70), offsetBytes = u32(0x74), values = u32(0x80), valueBytes = u32(0x84);
      const attributes = u32(0x78), attributeBytes = u32(0x7c);
      if (offsetBytes % 4 || valueBytes % 2 || attributeBytes % 10 || !Number.isInteger(group) ||
          group < 1 || group > offsetBytes / 4) throw invalid();
      const result = [];
      for (let index = u32(offsets + (group - 1) * 4); index < valueBytes / 2; index += 1) {
        if (result.length >= 512) throw invalid();
        const id = bytes.readUInt16LE(values + index * 2);
        if (!id) return Object.freeze(result);
        if (id >= attributeBytes / 10 || bytes.readUInt16LE(attributes + id * 10 + 4) === 65535) throw invalid();
        result.push(id);
      }
      throw invalid();
    },
    lookup(word) {
      if (typeof word !== 'string' || !word.length || word.length > 127 || /[\u0000-\u001f]/u.test(word)) throw new Error('词典查询输入无效');
      // 原0x053f30在拉丁块(<0x0250)仅U+0130保长映射为单码元i，避免JS toLowerCase展开为i+0307。
      const fold = (value) => value.replace(/\u0130/gu, 'i').toLowerCase();
      const folded = fold(word);
      let hash = folded.charCodeAt(0), previous = hash;
      for (let index = 1; index < folded.length; index += 1) {
        const code = folded.charCodeAt(index);
        hash = (hash + (code << (previous & 31)) + (previous << (code & 31))) >>> 0;
        previous = code;
      }
      let slot = (Math.imul(hash, 65535) >>> 0) % slots;
      const budget = { left: 200000 };
      for (let probe = 0; probe < Math.min(slots, 4096); probe += 1) {
        let position = 0;
        for (let index = 0; index < width; index += 1) {
          const at = slot * width + index;
          position = position * 2 + ((bytes[hashStart + Math.floor(at / 8)] >>> (7 - at % 8)) & 1);
        }
        if (position === 2 ** width - 1) return null;
        const cursor = { position };
        if (fold(string(tables[0], cursor, budget, 127)) !== folded) { slot = (slot + 1) % slots; continue; }
        const records = [];
        for (let index = 0; index < 512; index += 1) {
          let tag = 0;
          for (let digit = 0; digit < 4; digit += 1) tag |= bit(cursor, budget) << digit;
          const kind = tag & 7;
          if (![1, 2, 3].includes(kind)) throw invalid();
          const value = kind === 2 ? symbol(tables[2], cursor, budget) : string(tables[kind === 1 ? 1 : 3], cursor, budget, 384);
          records.push(Object.freeze({ kind, value }));
          if (tag & 8) return Object.freeze(records);
        }
        throw invalid();
      }
      throw invalid();
    },
    pronunciations(word) {
      return expandNativePronunciations(this.lookup(word), (group) => this.attributeGroup(group));
    },
    /** 首个原词典发音保留原音节/重音；服务调用链仍由上层控制候选选择。 */
    firstPronunciation(word) {
      const records = this.lookup(word), value = records?.find((record) => record.kind === 1)?.value;
      if (!value) return null;
      return [...value].map((code) => {
        const name = names.get(code.charCodeAt(0));
        if (!name) throw invalid();
        return name;
      });
    }
  });
}
