/** 独立读取本机语言容器及声调词对；不加载 DLL/SDK，不复制或导出模型数据。 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '14989f09ab92984ea8b382867d871cc5';
const DIRECTORY = 'bc04f7e548f6d14186f2b0fe5c0fbfff';
const TONE = 'a59d5cb854fc194fb222b038efbfc108';
const TONE_INSTANCE = 'dca8df1b6e26f14a84f51c7d9763ce6e';
const invalid = () => new Error('中文声调资源格式无效');
const invalidContainer = () => new Error('语言资源容器格式无效');

export function parseChineseToneData(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 20 || bytes.length > 1024 * 1024 || bytes.readUInt32LE(0) !== 2) throw invalid();
  let position = 12;
  const tables = [];
  for (let table = 0; table < 2; table += 1) {
    const count = bytes.readUInt32LE(4 + table * 4);
    if (count > 16384 || position + 4 > bytes.length) throw invalid();
    const size = bytes.readUInt32LE(position);
    const offsets = position + 4;
    const strings = offsets + count * 4;
    const end = offsets + size;
    if (size < count * 4 || end > bytes.length || (end - strings) % 2) throw invalid();
    const pairs = [], pending = [];
    for (let index = 0; index < count; index += 1) {
      const offset = bytes.readUInt32LE(offsets + index * 4);
      let last = strings + offset;
      if (offset % 2 || last + 2 > end) throw invalid();
      while (last + 2 <= end && bytes.readUInt16LE(last) !== 0 && last - strings - offset <= 768) last += 2;
      if (last + 2 > end || last - strings - offset > 768) throw invalid();
      const value = bytes.toString('utf16le', strings + offset, last);
      if (value) {
        if (pending.length >= 2 || !/^\p{Script=Han}+$/u.test(value)) throw invalid();
        pending.push(value);
      } else {
        if (pending.length !== 2) throw invalid();
        pairs.push(Object.freeze([...pending]));
        pending.length = 0;
      }
    }
    if (pending.length) throw invalid();
    tables.push(Object.freeze(pairs));
    position = end;
  }
  if (position !== bytes.length) throw invalid();
  return Object.freeze({ repeatPairs: tables[0], verbPairs: tables[1] });
}

export function loadChineseToneData(modelDirectory) {
  const bytes = loadLanguageResource(modelDirectory, 'MSTTSLocZhCN.dat', TONE, TONE_INSTANCE);
  return bytes ? parseChineseToneData(bytes) : null;
}

/** 共享原容器的有界读取，只返回指定 GUID 区段，不把完整语言包载入内存。 */
export function loadLanguageResource(modelDirectory, filename, type, instance, maximumBytes = 1024 * 1024) {
  if (!['MSTTSLocZhCN.dat', 'MSTTSLocEnUS.dat', 'ZhCN.mixlingual.dat', 'ZhCN.address.dat', 'ZhCN.name.dat', 'ZhCN.message.dat'].includes(filename) ||
      !/^[a-f0-9]{32}$/u.test(type) || !/^[a-f0-9]{32}$/u.test(instance) ||
      !Number.isInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 32 * 1024 * 1024) throw invalidContainer();
  const file = path.join(modelDirectory, filename);
  let descriptor;
  try { descriptor = fs.openSync(file, 'r'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('语言资源无法读取'); }
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size < 40 || stat.size > 128 * 1024 * 1024) throw invalidContainer();
    const read = (offset, count) => {
      const bytes = Buffer.alloc(count);
      if (fs.readSync(descriptor, bytes, 0, count, offset) !== count) throw invalidContainer();
      return bytes;
    };
    const header = (offset, end) => {
      if (offset + 40 > end) throw invalidContainer();
      const bytes = read(offset, 40);
      const size = bytes.readBigUInt64LE(32);
      if (size > BigInt(end - offset - 40)) throw invalidContainer();
      return { type: bytes.toString('hex', 0, 16), instance: bytes.toString('hex', 16, 32),
        start: offset + 40, end: offset + 40 + Number(size) };
    };
    const root = header(0, stat.size);
    if (root.type !== ROOT || root.end !== stat.size) throw invalidContainer();
    let resource = null, nodes = 0;
    const visit = (start, end, depth) => {
      let offset = start;
      while (offset < end) {
        if (++nodes > 1024) throw invalidContainer();
        const node = header(offset, end);
        if (node.type === type && node.instance === instance) {
          if (resource || node.end - node.start > maximumBytes) throw invalidContainer();
          resource = read(node.start, node.end - node.start);
        }
        if (depth === 0 && node.type === DIRECTORY) visit(node.start, node.end, 1);
        // 原读取器按八字节对齐相邻节点；最后节点允许恰好结束而不另带填充。
        offset = node.end === end ? end : Math.ceil(node.end / 8) * 8;
        if (offset > end) throw invalidContainer();
      }
    };
    visit(root.start, root.end, 0);
    return resource;
  } finally { fs.closeSync(descriptor); }
}
