/** 原 CTransducerNetwork 的只读序列化解析；不执行 DLL，也不声称已实现规范化匹配器。 */
import { loadLanguageResource } from './language_resources.mjs';

const TYPE = 'ab41587d6f51c042a64cc6e3166668d2';
const INSTANCE = '01078deafdb34642983625c15b96230d';
const MAGIC = '7890338c86fbeb4084de7fb7add37406';
const STRIDES = Object.freeze([64, 12, 16, 4, 28, 8, 4, 12]);
// 与本机原ucrtbase的全部UTF16字符分类核对，JS trim会额外识别BOM且遗漏NEL。
export const isNativeTnSpace = (code) => (code >= 9 && code <= 13) || (code >= 8192 && code <= 8202) ||
  [32, 133, 160, 5760, 8232, 8233, 8239, 8287, 12288].includes(code);
// 原 CRT 的 BMP 字母集合：Unicode 字母/字母数字，加泰文组合符及蒙古文历史字母。
// 仅处理 UTF16 单元；隔离参考须核对全部65536项，Unicode版本变化不能静默放行。
export const isNativeTnAlpha = (code) => Number.isInteger(code) && code >= 0 && code <= 65535 &&
  (/[\p{L}\p{Nl}]/u.test(String.fromCharCode(code)) || code === 0xe31 ||
    code >= 0xe34 && code <= 0xe3a || code >= 0xe47 && code <= 0xe4e || code === 0x1885 || code === 0x1886);
const invalid = () => new Error('原文本规范化网络格式无效或布局尚未支持');

export function loadNativeTnNetwork(directory, language = 'ZhCN') {
  if (!['ZhCN', 'EnUS'].includes(language)) throw invalid();
  const bytes = loadLanguageResource(directory, `MSTTSLoc${language}.dat`, TYPE, INSTANCE, 32 * 1024 * 1024);
  return bytes ? parseNativeTnNetwork(bytes, language) : null;
}

export function parseNativeTnNetwork(input, language = 'ZhCN', { expectedVersion = 1 } = {}) {
  if (!['ZhCN', 'EnUS'].includes(language) || ![0, 1].includes(expectedVersion)) throw invalid();
  if (!Buffer.isBuffer(input) || input.length < 76 || input.length > 32 * 1024 * 1024) throw invalid();
  // 独立持有快照，外部调用者修改输入或返回记录均不能改变已校验的网络。
  const bytes = Buffer.from(input);
  let position = 0;
  const take = (size) => {
    if (!Number.isSafeInteger(size) || size < 0 || size > bytes.length - position) throw invalid();
    const value = bytes.subarray(position, position + size);
    position += size;
    return value;
  };
  const u32 = () => take(4).readUInt32LE();
  const u16 = () => take(2).readUInt16LE();
  if (take(16).toString('hex') !== MAGIC) throw invalid();
  const versions = [u32(), u32()];
  if (versions.some((value) => value !== expectedVersion)) throw invalid();
  const counts = [u16()];
  if (u16() !== 0) throw invalid();
  for (let index = 1; index < 8; index += 1) counts.push(u32());
  const markers = [u16(), u16()];
  const tables = counts.map((count, index) => {
    if (count > 500000) throw invalid();
    return take(count * STRIDES[index]);
  });
  const stringStarts = [], listStarts = new Set();
  const pools = Array.from({ length: 3 }, (_, index) => {
    const present = u32();
    if (present !== 0 && present !== 1) throw invalid();
    const pool = present ? take(u32()) : Buffer.alloc(0);
    if (present && pool.length === 0) throw invalid();
    if (index === 2) return pool;
    if (pool.length % 2) throw invalid();
    const starts = new Map();
    let start = 0;
    for (let offset = 0; offset < pool.length; offset += 2) {
      if (offset - start > 16384 || starts.size > 250000) throw invalid();
      if (pool.readUInt16LE(offset) !== 0) continue;
      starts.set(start / 2, offset);
      start = offset + 2;
    }
    if (start !== pool.length) throw invalid();
    stringStarts.push(starts);
    if (present && (starts.get(0) !== 0 || pool.toString('utf16le', 2, starts.get(1)) !== 'OverallToplevel')) throw invalid();
    return pool;
  });
  // 变长池每项为计数及 uint32 值；零项仍占8字节，不能按普通空数组只跳4字节。
  for (let offset = 0; offset < pools[2].length;) {
    if (offset + 8 > pools[2].length) throw invalid();
    const count = pools[2].readUInt32LE(offset), size = Math.max(8, 4 + count * 4);
    if (size > pools[2].length - offset || (offset === 0 && count !== 0)) throw invalid();
    if (listStarts.size >= 250000) throw invalid();
    listStarts.add(offset);
    offset += size;
  }
  // 本机两种语言均无尾部外部函数表；未知分支明确拒绝，不能静默丢弃。
  if (u32() !== 0 || position !== bytes.length) throw invalid();
  const checkTable = (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= tables.length) throw invalid();
  };
  const ruleBase = (rule) => {
    if (!Number.isInteger(rule) || rule < 0 || rule >= counts[0]) throw invalid();
    return rule * 64;
  };
  const stateRecord = (rule, state) => {
    const base = ruleBase(rule);
    if (!Number.isInteger(state) || state < 0 || state >= tables[0].readUInt16LE(base + 8)) throw invalid();
    const index = tables[0].readUInt32LE(base + 4) + state;
    if (index >= counts[1]) throw invalid();
    return index * 12;
  };
  const listItems = (offset) => {
    if (!Number.isInteger(offset) || !listStarts.has(offset)) throw invalid();
    const count = pools[2].readUInt32LE(offset);
    return Array.from({ length: count }, (_, index) => pools[2].readUInt32LE(offset + 4 + index * 4));
  };
  const groupItems = (group) => {
    if (group >= counts[3]) throw invalid();
    return listItems(tables[3].readUInt32LE(group * 4)).map((index) => {
      if (index >= counts[4]) throw invalid();
      return index * 28;
    });
  };
  const literalArcs = (rule, state) => {
    const base = ruleBase(rule), offset = stateRecord(rule, state), start = tables[1].readUInt16LE(offset + 8);
    const items = listItems(tables[1].readUInt32LE(offset + 4));
    if (start > items.length) throw invalid();
    return items.slice(start).map((item) => {
      const index = tables[0].readUInt32LE(base + 12) + (item & 65535);
      if (index >= counts[2]) throw invalid();
      const arc = index * 16;
      if (![1, 2].includes(tables[2].readUInt32LE(arc + 4))) throw invalid();
      const inputItems = groupItems(tables[2].readUInt32LE(arc + 8));
      const outputItems = groupItems(tables[2].readUInt32LE(arc + 12));
      let cost = 65535;
      for (const output of outputItems) cost = Math.min(cost, tables[4].readUInt16LE(output + 20));
      const literals = inputItems.map((input) => {
        if (tables[4].readUInt32LE(input + 4) !== 1) throw new Error('原TN词汇上下文或外部函数匹配尚未实现');
        const at = tables[4].readUInt32LE(input + 8), length = tables[4].readUInt16LE(input + 12);
        if (at * 2 + length * 2 > pools[0].length) throw invalid();
        return { text: pools[0].toString('utf16le', at * 2, (at + length) * 2), ignoreCase: tables[4].readUInt32LE(input + 16) !== 0 };
      });
      return { arc: tables[2].readUInt16LE(arc), target: tables[2].readUInt16LE(arc + 2), cost, literals };
    });
  };
  // 输出属性保留原12字节记录，尚不解释其上层语言含义。
  const attributes = (index) => {
    if (index === 0xffffffff) return [];
    if (index >= counts[6]) throw invalid();
    return listItems(tables[6].readUInt32LE(index * 4)).map((item) => {
      if (item >= counts[7]) throw invalid();
      return Array.from(tables[7].subarray(item * 12, item * 12 + 12));
    });
  };
  const space = isNativeTnSpace;
  const outputLeaf = (offset, text, start, end) => {
    const mode = tables[4].readUInt32LE(offset), kind = tables[4].readUInt32LE(offset + 4);
    let value = '';
    if (mode === 1) {
      if (start >= text.length) throw invalid();
      let left = start, right = end;
      while (right > left && space(text.charCodeAt(right - 1))) right -= 1;
      while (left < right && space(text.charCodeAt(left))) left += 1;
      value = text.slice(left, right).replace(/^[a-z]/u, (letter) => letter.toUpperCase());
    } else {
      const readers = {
        1: () => {
          const at = tables[4].readUInt32LE(offset + 8), length = tables[4].readUInt16LE(offset + 12);
          if (at === 0) return '';
          if (at * 2 + length * 2 > pools[0].length) throw invalid();
          return pools[0].toString('utf16le', at * 2, (at + length) * 2);
        },
        2: () => {
          let left = start;
          while (left < text.length && space(text.charCodeAt(left))) left += 1;
          if (left > end) throw invalid();
          return text.slice(left, end);
        }
      };
      if (!Object.hasOwn(readers, kind)) throw new Error('原TN输出外部函数尚未实现');
      value = readers[kind]();
    }
    return { type: 0, text: value, cost: tables[4].readUInt16LE(offset + 20),
      break: ({ 3: 1, 4: 2, 5: 3 })[mode] ?? 0, start, end,
      attributes: attributes(tables[4].readUInt32LE(offset + 24)), children: [] };
  };
  const foldAscii = (value) => value.replace(/[A-Z]/gu, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
  return Object.freeze({
    counts: Object.freeze(counts), strides: STRIDES, versions: Object.freeze(versions), markers: Object.freeze(markers),
    byteLength: bytes.length,
    acceptsEnd(text, end) {
      if (!Number.isInteger(end) || end < 1 || end > text.length) return false;
      return language !== 'EnUS' || end === text.length ||
        !isNativeTnAlpha(text.charCodeAt(end - 1)) || !isNativeTnAlpha(text.charCodeAt(end));
    },
    /** 原 0x1c18c0 的首字符预筛；仅用于判断是否尝试规则，不代表完整规范化。 */
    canStart(rule, text, offset = 0, structured = false) {
      if (!Number.isInteger(rule) || rule < 0 || rule >= counts[0] || typeof text !== 'string' ||
          text.length > 1024 || text.includes('\0') || !Number.isInteger(offset) || offset < 0 || offset > text.length ||
          typeof structured !== 'boolean') throw invalid();
      const base = rule * 64;
      if (structured || tables[0].readUInt32LE(base + 0x38) || tables[0].readUInt32LE(base + 0x3c)) return true;
      const start = tables[0].readUInt32LE(base + 0x34);
      if (offset >= text.length || start === 0 || start >= pools[0].length / 2) return false;
      // 原函数允许池内偏移；按UTF16单元查询到第一个NUL，不以JS代码点替代。
      const code = text.charCodeAt(offset);
      for (let index = start * 2; index < pools[0].length; index += 2) {
        const value = pools[0].readUInt16LE(index);
        if (!value) return false;
        if (value === code) return true;
      }
      throw invalid();
    },
    ruleOutput(rule) {
      const base = ruleBase(rule);
      const string = (pool, offset) => {
        if (!offset) return '';
        const end = stringStarts[pool].get(offset);
        if (end === undefined) throw invalid();
        return pools[pool].toString('utf16le', offset * 2, end);
      };
      return { name: string(1, tables[0].readUInt32LE(base)), scope: string(0, tables[0].readUInt32LE(base + 24)),
        top: tables[0].readUInt32LE(base + 32) !== 0, output: tables[0].readUInt32LE(base + 36) !== 0,
        order: listItems(tables[0].readUInt32LE(base + 28)), inheritance: listItems(tables[0].readUInt32LE(base + 44)),
        script: string(0, tables[0].readUInt32LE(base + 20)), attributes: attributes(tables[0].readUInt32LE(base + 40)) };
    },
    stateCount(rule) { return tables[0].readUInt16LE(ruleBase(rule) + 8); },
    /** 原 0x1c0b40：只展开子规则边，原顺序、方向和容量不足时的部分结果均保留。 */
    transitions(rule, state, reverse = false, capacity = 65535) {
      if (typeof reverse !== 'boolean' || !Number.isInteger(capacity) || capacity < 0 || capacity > 65535) throw invalid();
      const base = ruleBase(rule), offset = stateRecord(rule, state);
      const list = tables[1].readUInt32LE(offset + 4), count = tables[1].readUInt16LE(offset + 8);
      if (!listStarts.has(list) || count > pools[2].readUInt32LE(list)) throw invalid();
      const entries = [];
      for (let index = 0; index < count; index += 1) {
        // 原循环每次前进4字节，但只使用低16位编号，不能按完整uint32索引。
        const arc = tables[0].readUInt32LE(base + 12) + pools[2].readUInt16LE(list + 4 + index * 4);
        if (arc >= counts[2]) throw invalid();
        const start = arc * 16, cost = tables[2].readUInt16LE(start + 12);
        if (cost === 65535) continue;
        if (entries.length >= capacity) return { status: 122, entries };
        entries.push({ label: tables[2].readUInt16LE(start + (reverse ? 10 : 8)),
          target: tables[2].readUInt16LE(start + 2), cost });
      }
      return { status: 0, entries };
    },
    /** 原 0x1c0670：非顶层规则不受域约束，空域与空字符串是两种不同请求。 */
    acceptsScope(rule, mode = 0, scope = null) {
      const base = ruleBase(rule);
      if (!Number.isInteger(mode) || mode < 0 || mode > 0xffffffff ||
          (scope !== null && (typeof scope !== 'string' || scope.length > 8192 || scope.includes('\0')))) throw invalid();
      if (tables[0].readUInt32LE(base + 32) === 0) return true;
      const ownMode = tables[0].readUInt32LE(base + 48);
      if (mode !== 0 && ownMode !== 0 && mode !== ownMode) return false;
      if (scope === null) return true;
      const offset = tables[0].readUInt32LE(base + 24);
      if (offset === 0 || offset >= pools[0].length / 2) return false;
      let end = offset * 2;
      while (end < pools[0].length && pools[0].readUInt16LE(end) !== 0) end += 2;
      if (end === pools[0].length) throw invalid();
      return pools[0].toString('utf16le', offset * 2, end) === scope;
    },
    /** 原 14c66c 的子规则掩码；零掩码表示不限制。 */
    acceptsRuleMask(rule, mask = 1) {
      const base = ruleBase(rule);
      if (!Number.isInteger(mask) || mask < 0 || mask > 0xffffffff) throw invalid();
      const flags = tables[0].readUInt16LE(base + 10);
      return mask === 0 || flags === 0 || ((mask & flags) !== 0);
    },
    /** 研究查询：列出原普通文本候选；不支持的上下文分支明确报错。 */
    literalInputs(rule, state) { return literalArcs(rule, state).flatMap((arc) => arc.literals.map((item) => item.text)); },
    /** 原终结项的普通文本字面分支，不包含结构化输入和词汇上下文。 */
    matchLiterals(rule, state, text, offset = 0, capacity = 65535) {
      if (typeof text !== 'string' || text.length > 1024 || text.includes('\0') || !Number.isInteger(offset) ||
          offset < 0 || offset > text.length || !Number.isInteger(capacity) || capacity < 0 || capacity > 65535) throw invalid();
      const entries = [];
      for (const arc of literalArcs(rule, state)) {
        if (arc.cost === 65535) continue;
        for (const literal of arc.literals) {
          const candidate = text.slice(offset, offset + literal.text.length);
          if (candidate.length !== literal.text.length || (candidate !== literal.text &&
              (!literal.ignoreCase || foldAscii(candidate) !== foldAscii(literal.text)))) continue;
          if (entries.length >= capacity) return { status: 0x80004005, entries };
          entries.push({ arc: arc.arc, target: arc.target, consumed: literal.text.length, cost: arc.cost, flag: 0 });
        }
      }
      return { status: 0, entries };
    },
    /** 普通输入弧的输出组编号；结构化/上下文输出尚不支持。 */
    outputGroupForArc(rule, arc) {
      const base = ruleBase(rule);
      if (!Number.isInteger(arc) || arc < 0 || arc >= tables[0].readUInt16LE(base + 16)) throw invalid();
      const index = tables[0].readUInt32LE(base + 12) + arc;
      if (index >= counts[2]) throw invalid();
      if (tables[2].readUInt32LE(index * 16 + 4) !== 1) throw new Error('原TN上下文输出尚未实现');
      return tables[2].readUInt32LE(index * 16 + 12);
    },
    /** 原0x1c0000输出候选，不经过脚本；多候选不能提前只取最小代价。 */
    outputGroup(group, text, start = 0, end = text?.length) {
      if (typeof text !== 'string' || text.length > 1024 || text.includes('\0') ||
          !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > text.length) throw invalid();
      const items = groupItems(group).filter((item) => tables[4].readUInt16LE(item + 20) !== 65535);
      const children = items.map((item) => outputLeaf(item, text, start, end));
      if (children.length === 1) return children[0];
      return { type: children.length ? 2 : 1, text: '', cost: 0, break: 0,
        start: 65535, end: 65535, attributes: [], children };
    },
    tableBytes(index) { checkTable(index); return Buffer.from(tables[index]); },
    record(index, row) {
      checkTable(index);
      if (!Number.isInteger(row) || row < 0 || row >= counts[index]) throw invalid();
      return Buffer.from(tables[index].subarray(row * STRIDES[index], (row + 1) * STRIDES[index]));
    },
    poolBytes(index) {
      if (!Number.isInteger(index) || index < 0 || index >= 3) throw invalid();
      return Buffer.from(pools[index]);
    },
    stringAt(pool, offset) {
      if (![0, 1].includes(pool) || !Number.isInteger(offset) || !stringStarts[pool].has(offset)) throw invalid();
      return pools[pool].toString('utf16le', offset * 2, stringStarts[pool].get(offset));
    },
    listAt(offset) {
      if (!Number.isInteger(offset) || !listStarts.has(offset)) throw invalid();
      const count = pools[2].readUInt32LE(offset);
      return Array.from({ length: count }, (_, index) => pools[2].readUInt32LE(offset + 4 + index * 4));
    }
  });
}
