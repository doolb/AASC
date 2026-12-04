/** 原 CTransducerNetwork 的只读序列化解析；不执行 DLL，也不声称已实现规范化匹配器。 */
import { loadLanguageResource } from './language_resources.mjs';

const TYPE = 'ab41587d6f51c042a64cc6e3166668d2';
const INSTANCE = '01078deafdb34642983625c15b96230d';
const MAGIC = '7890338c86fbeb4084de7fb7add37406';
const STRIDES = Object.freeze([64, 12, 16, 4, 28, 8, 4, 12]);
const invalid = () => new Error('原文本规范化网络格式无效或布局尚未支持');

export function loadNativeTnNetwork(directory, language = 'ZhCN') {
  if (!['ZhCN', 'EnUS'].includes(language)) throw invalid();
  const bytes = loadLanguageResource(directory, `MSTTSLoc${language}.dat`, TYPE, INSTANCE, 32 * 1024 * 1024);
  return bytes ? parseNativeTnNetwork(bytes) : null;
}

export function parseNativeTnNetwork(input) {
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
  if (versions.some((value) => value !== 1)) throw invalid();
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
  return Object.freeze({
    counts: Object.freeze(counts), strides: STRIDES, versions: Object.freeze(versions), markers: Object.freeze(markers),
    byteLength: bytes.length,
    /** 原 0x1c18c0 的首字符预筛；后续递归匹配/脚本/输出树尚未实现。 */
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
