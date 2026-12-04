/** 原CVocabTrie压缩词序读取，只在内存展开已有授权资源。 */
const invalid = () => new Error('原词汇Trie格式无效');

export function parseNativeVocabTrie(input) {
  if (!Buffer.isBuffer(input) || input.length < 48 || input.length > 16 * 1024 * 1024) throw invalid();
  const bytes = Buffer.from(input);
  const range = (start, size) => {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start < 0 || size < 0 || start + size > bytes.length) throw invalid();
  };
  const u16 = (at) => { range(at, 2); return bytes.readUInt16LE(at); };
  const u32 = (at) => { range(at, 4); return bytes.readUInt32LE(at); };
  if (u16(0) > 1) throw invalid();
  const count = u32(20), stream = u32(40);
  if (!count || count > 1000000 || stream < 48 || stream >= bytes.length) throw invalid();
  let at = 48;
  const thresholds = Array.from({ length: 4 }, (_, index) => {
    const size = u16(12 + index * 2), start = at; range(start, size * 2);
    at = Math.ceil((at + size * 2) / 4) * 4;
    return Array.from({ length: size }, (_, item) => u16(start + item * 2));
  });
  const tables = [28, 32, 36].map((field) => { const size = u32(field), start = at; range(start, size * 4); at += size * 4; return { start, size }; });
  // 跳过长度表紧随子节点偏移表，编码流起点界定其边界。
  if (at > stream || (stream - at) % 4) throw invalid();
  tables.push({ start: at, size: (stream - at) / 4 });
  const tableValue = (table, index) => {
    if (index < 0 || index >= table.size) throw invalid();
    return u32(table.start + index * 4);
  };
  const code = (cursor, table) => {
    let total = 0, index = 0; range(cursor.at, 1);
    let value = bytes[cursor.at++];
    while (true) {
      const limit = thresholds[table][index++];
      if (!limit || index > 8) throw invalid();
      if (value < limit) return (total + value) & 65535;
      total += limit; range(cursor.at, 1); value = ((value - limit) * 256 + bytes[cursor.at++]) & 65535;
    }
  };
  const node = (cursor) => {
    const packed = tableValue(tables[0], code(cursor, 0)), flags = packed >>> 16;
    if (flags & ~0x1d7 || ![0, 0x40, 0x80, 0x100].includes(flags & 0x1c0)) throw invalid();
    let descendants = 0;
    if (flags & 4) {
      range(cursor.at, 1); const first = bytes[cursor.at++]; descendants = first;
      if (first >= 192) { range(cursor.at, 2); descendants = (((first & 63) << 7) | (bytes[cursor.at++] & 127)) * 256 + bytes[cursor.at++]; }
      else if (first >= 128) { range(cursor.at, 1); descendants = (first & 127) * 256 + bytes[cursor.at++]; }
    }
    return { char: String.fromCharCode(packed & 65535), flags, descendants, payload: cursor.at };
  };
  const skip = (cursor, item) => {
    const kind = item.flags & 0x1d0;
    if (kind === 0x10) {
      const offset = tableValue(tables[3], code(cursor, 3));
      cursor.end = (cursor.end || cursor.at) + offset; range(cursor.end, 0);
    }
    if (kind === 0x50) cursor.end = cursor.at;
    if (kind === 0x90) code(cursor, 2);
    if (kind === 0x110) { range(cursor.at, 3); cursor.at += 3; }
  };
  const child = (cursor, item) => {
    const kind = item.flags & 0x1c0;
    if (kind === 0) return cursor.end;
    if (kind === 0x40) return item.payload;
    if (kind === 0x80) return stream + tableValue(tables[2], code({ at: item.payload }, 2));
    range(item.payload, 3); return stream + bytes.readUIntBE(item.payload, 3);
  };
  return Object.freeze({ count,
    lookup(text) {
      if (typeof text !== 'string' || !text.length || text.length > 512 || text.includes('\0')) throw new Error('词汇查询输入无效');
      const cursor = { at: stream, end: 0 }; let rank = -1, position = 0, answer = { index: -1, matched: 0 };
      for (let steps = 0; steps < 200000; steps += 1) {
        const item = node(cursor);
        if (item.flags & 1) rank += 1;
        skip(cursor, item);
        if (item.char !== text[position]) {
          rank += item.descendants;
          if (item.flags & 2) return answer;
          continue;
        }
        position += 1;
        if (item.flags & 1) {
          if (rank < 0 || rank >= count) throw invalid();
          answer = { index: rank, matched: position };
        }
        if (position === text.length || !(item.flags & 0x10)) return answer;
        cursor.at = child(cursor, item); cursor.end = 0; range(cursor.at, 1);
      }
      throw invalid();
    },
    *words(maximumSteps = 2000000) {
      if (!Number.isSafeInteger(maximumSteps) || maximumSteps < 1 || maximumSteps > 10000000) throw invalid();
      // 兄弟游标先入栈，确保孩子先访问，和原排名顺序一致。
      const stack = [{ cursor: { at: stream, end: 0 }, prefix: '' }];
      let rank = 0;
      while (stack.length) {
        if (--maximumSteps < 0 || stack.length > 1024) throw invalid();
        const { cursor, prefix } = stack.pop();
        const item = node(cursor);
        if (item.flags & 1) {
          if (rank >= count) throw invalid();
          yield { index: rank++, word: prefix + item.char };
        }
        skip(cursor, item);
        if (!(item.flags & 2)) stack.push({ cursor: { ...cursor }, prefix });
        if (item.flags & 0x10) {
          if (prefix.length >= 511) throw invalid();
          stack.push({ cursor: { at: child(cursor, item), end: 0 }, prefix: prefix + item.char });
        }
      }
      if (rank !== count) throw invalid();
    },
    wordAt(rank, budget = { left: 200000 }) {
      if (!Number.isInteger(rank) || rank < 0 || rank >= count) throw new Error('词汇索引无效');
      const cursor = { at: stream, end: 0 }; let word = '';
      for (let steps = 0; steps < 200000; steps += 1) {
        if (!Number.isSafeInteger(budget.left) || --budget.left < 0) throw invalid();
        const item = node(cursor);
        if (item.flags & 1) {
          if (rank === 0) return word + item.char;
          rank -= 1;
        }
        skip(cursor, item);
        const descend = rank < item.descendants || (item.flags & 2) !== 0;
        if (rank >= item.descendants) rank -= item.descendants;
        if (descend) {
          if (!(item.flags & 0x10) || word.length >= 511) throw invalid();
          word += item.char; cursor.at = child(cursor, item); cursor.end = 0; range(cursor.at, 1);
        }
      }
      throw invalid();
    }
  });
}
