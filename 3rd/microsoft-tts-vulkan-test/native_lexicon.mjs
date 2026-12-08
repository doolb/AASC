/** 原 CCompAttribLex 位哈希/Huffman 查询；词典来自现有语言包，不生成或分发词条副本。 */
import { loadLanguageResource } from './language_resources.mjs';

const invalid = () => new Error('原生发音词典格式无效');

/**
 * 原 0x053f30 -> 0x074f54：LCID 0x400、LCMAP_LOWERCASE(0x100)。
 * 0x075150 使用 DLL 的 0x44c260 两级 NLS 表，逐 UTF-16 码元加有符号偏移。
 * 下表由该表的 1,111 项非恒等映射压缩而来，并与全 BMP 隔离探针逐项核验。
 * 每行依次为起点、终点、步长、偏移；其余码元原样保留，包括代理码元及较新大写字母。
 * 固定原表可同时覆盖 U+0130 等全部 71 处 JS 差异，避免受运行时 Unicode 版本影响。
 */
const NATIVE_LEXICON_FOLD_RANGES = Object.freeze([
  [0x41, 0x5a, 1, 32],
  [0xc0, 0xd6, 1, 32],
  [0xd8, 0xde, 1, 32],
  [0x100, 0x12e, 2, 1],
  [0x130, 0x130, 1, -199],
  [0x132, 0x136, 2, 1],
  [0x139, 0x147, 2, 1],
  [0x14a, 0x176, 2, 1],
  [0x178, 0x178, 1, -121],
  [0x179, 0x17d, 2, 1],
  [0x181, 0x181, 1, 210],
  [0x182, 0x184, 2, 1],
  [0x186, 0x186, 1, 206],
  [0x187, 0x187, 1, 1],
  [0x189, 0x18a, 1, 205],
  [0x18b, 0x18b, 1, 1],
  [0x18e, 0x18e, 1, 79],
  [0x18f, 0x18f, 1, 202],
  [0x190, 0x190, 1, 203],
  [0x191, 0x191, 1, 1],
  [0x193, 0x193, 1, 205],
  [0x194, 0x194, 1, 207],
  [0x196, 0x196, 1, 211],
  [0x197, 0x197, 1, 209],
  [0x198, 0x198, 1, 1],
  [0x19c, 0x19c, 1, 211],
  [0x19d, 0x19d, 1, 213],
  [0x19f, 0x19f, 1, 214],
  [0x1a0, 0x1a4, 2, 1],
  [0x1a6, 0x1a6, 1, 218],
  [0x1a7, 0x1a7, 1, 1],
  [0x1a9, 0x1a9, 1, 218],
  [0x1ac, 0x1ac, 1, 1],
  [0x1ae, 0x1ae, 1, 218],
  [0x1af, 0x1af, 1, 1],
  [0x1b1, 0x1b2, 1, 217],
  [0x1b3, 0x1b5, 2, 1],
  [0x1b7, 0x1b7, 1, 219],
  [0x1b8, 0x1b8, 1, 1],
  [0x1bc, 0x1bc, 1, 1],
  [0x1c4, 0x1c4, 1, 2],
  [0x1c5, 0x1c5, 1, 1],
  [0x1c7, 0x1c7, 1, 2],
  [0x1c8, 0x1c8, 1, 1],
  [0x1ca, 0x1ca, 1, 2],
  [0x1cb, 0x1db, 2, 1],
  [0x1de, 0x1ee, 2, 1],
  [0x1f1, 0x1f1, 1, 2],
  [0x1f2, 0x1f4, 2, 1],
  [0x1f6, 0x1f6, 1, -97],
  [0x1f7, 0x1f7, 1, -56],
  [0x1f8, 0x21e, 2, 1],
  [0x220, 0x220, 1, -130],
  [0x222, 0x232, 2, 1],
  [0x23a, 0x23a, 1, 10795],
  [0x23b, 0x23b, 1, 1],
  [0x23d, 0x23d, 1, -163],
  [0x23e, 0x23e, 1, 10792],
  [0x241, 0x241, 1, 1],
  [0x243, 0x243, 1, -195],
  [0x244, 0x244, 1, 69],
  [0x245, 0x245, 1, 71],
  [0x246, 0x24e, 2, 1],
  [0x370, 0x372, 2, 1],
  [0x376, 0x376, 1, 1],
  [0x37f, 0x37f, 1, 116],
  [0x386, 0x386, 1, 38],
  [0x388, 0x38a, 1, 37],
  [0x38c, 0x38c, 1, 64],
  [0x38e, 0x38f, 1, 63],
  [0x391, 0x3a1, 1, 32],
  [0x3a3, 0x3ab, 1, 32],
  [0x3cf, 0x3cf, 1, 8],
  [0x3d8, 0x3ee, 2, 1],
  [0x3f4, 0x3f4, 1, -60],
  [0x3f7, 0x3f7, 1, 1],
  [0x3f9, 0x3f9, 1, -7],
  [0x3fa, 0x3fa, 1, 1],
  [0x3fd, 0x3ff, 1, -130],
  [0x400, 0x40f, 1, 80],
  [0x410, 0x42f, 1, 32],
  [0x460, 0x480, 2, 1],
  [0x48a, 0x4be, 2, 1],
  [0x4c0, 0x4c0, 1, 15],
  [0x4c1, 0x4cd, 2, 1],
  [0x4d0, 0x52e, 2, 1],
  [0x531, 0x556, 1, 48],
  [0x10a0, 0x10c5, 1, 7264],
  [0x10c7, 0x10c7, 1, 7264],
  [0x10cd, 0x10cd, 1, 7264],
  [0x13a0, 0x13ef, 1, 38864],
  [0x13f0, 0x13f5, 1, 8],
  [0x1e00, 0x1e94, 2, 1],
  [0x1e9e, 0x1e9e, 1, -7615],
  [0x1ea0, 0x1efe, 2, 1],
  [0x1f08, 0x1f0f, 1, -8],
  [0x1f18, 0x1f1d, 1, -8],
  [0x1f28, 0x1f2f, 1, -8],
  [0x1f38, 0x1f3f, 1, -8],
  [0x1f48, 0x1f4d, 1, -8],
  [0x1f59, 0x1f5f, 2, -8],
  [0x1f68, 0x1f6f, 1, -8],
  [0x1f88, 0x1f8f, 1, -8],
  [0x1f98, 0x1f9f, 1, -8],
  [0x1fa8, 0x1faf, 1, -8],
  [0x1fb8, 0x1fb9, 1, -8],
  [0x1fba, 0x1fbb, 1, -74],
  [0x1fbc, 0x1fbc, 1, -9],
  [0x1fc8, 0x1fcb, 1, -86],
  [0x1fcc, 0x1fcc, 1, -9],
  [0x1fd8, 0x1fd9, 1, -8],
  [0x1fda, 0x1fdb, 1, -100],
  [0x1fe8, 0x1fe9, 1, -8],
  [0x1fea, 0x1feb, 1, -112],
  [0x1fec, 0x1fec, 1, -7],
  [0x1ff8, 0x1ff9, 1, -128],
  [0x1ffa, 0x1ffb, 1, -126],
  [0x1ffc, 0x1ffc, 1, -9],
  [0x2126, 0x2126, 1, -7517],
  [0x212a, 0x212a, 1, -8383],
  [0x212b, 0x212b, 1, -8262],
  [0x2132, 0x2132, 1, 28],
  [0x2160, 0x216f, 1, 16],
  [0x2183, 0x2183, 1, 1],
  [0x24b6, 0x24cf, 1, 26],
  [0x2c00, 0x2c2e, 1, 48],
  [0x2c60, 0x2c60, 1, 1],
  [0x2c62, 0x2c62, 1, -10743],
  [0x2c63, 0x2c63, 1, -3814],
  [0x2c64, 0x2c64, 1, -10727],
  [0x2c67, 0x2c6b, 2, 1],
  [0x2c6d, 0x2c6d, 1, -10780],
  [0x2c6e, 0x2c6e, 1, -10749],
  [0x2c6f, 0x2c6f, 1, -10783],
  [0x2c70, 0x2c70, 1, -10782],
  [0x2c72, 0x2c72, 1, 1],
  [0x2c75, 0x2c75, 1, 1],
  [0x2c7e, 0x2c7f, 1, -10815],
  [0x2c80, 0x2ce2, 2, 1],
  [0x2ceb, 0x2ced, 2, 1],
  [0x2cf2, 0x2cf2, 1, 1],
  [0xa640, 0xa66c, 2, 1],
  [0xa680, 0xa69a, 2, 1],
  [0xa722, 0xa72e, 2, 1],
  [0xa732, 0xa76e, 2, 1],
  [0xa779, 0xa77b, 2, 1],
  [0xa77d, 0xa77d, 1, -35332],
  [0xa77e, 0xa786, 2, 1],
  [0xa78b, 0xa78b, 1, 1],
  [0xa78d, 0xa78d, 1, -42280],
  [0xa790, 0xa792, 2, 1],
  [0xa796, 0xa7a8, 2, 1],
  [0xa7aa, 0xa7aa, 1, -42308],
  [0xa7ab, 0xa7ab, 1, -42319],
  [0xa7ac, 0xa7ac, 1, -42315],
  [0xa7ad, 0xa7ad, 1, -42305],
  [0xa7ae, 0xa7ae, 1, -42308],
  [0xa7b0, 0xa7b0, 1, -42258],
  [0xa7b1, 0xa7b1, 1, -42282],
  [0xa7b2, 0xa7b2, 1, -42261],
  [0xa7b3, 0xa7b3, 1, 928],
  [0xa7b4, 0xa7b6, 2, 1],
  [0xff21, 0xff3a, 1, 32],
].map(range => Object.freeze(range)));

/** 保长折叠：不做 JS 的末尾 sigma 上下文转换，也不把代理对当作补充平面字母转换。 */
export function foldNativeLexiconWord(value) {
  if (typeof value !== 'string') throw new Error('词典折叠输入无效');
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    let low = 0, high = NATIVE_LEXICON_FOLD_RANGES.length - 1, folded = code;
    while (low <= high) {
      const middle = (low + high) >>> 1;
      const [start, end, step, delta] = NATIVE_LEXICON_FOLD_RANGES[middle];
      if (code < start) { high = middle - 1; continue; }
      if (code > end) { low = middle + 1; continue; }
      if ((code - start) % step === 0) folded += delta;
      break;
    }
    result += String.fromCharCode(folded);
  }
  return result;
}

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
      const folded = foldNativeLexiconWord(word);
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
        if (foldNativeLexiconWord(string(tables[0], cursor, budget, 127)) !== folded) { slot = (slot + 1) % slots; continue; }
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
