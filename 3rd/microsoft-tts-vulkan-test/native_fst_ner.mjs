/** 原白名单 FST 的有界容器头读取；网络节点和匹配执行尚未实现。 */
import { loadLanguageResource } from './language_resources.mjs';

const TYPE = '32c53426ab703b49bb8429f8dd226a00';
const invalid = () => new Error('原白名单 FST 头无效或布局尚未支持');

/** 原 286ec8 使用有符号首字节和32位左移；截断或超长输入不能静默产生结果。 */
export function readNativeFstInteger(bytes, offset = 0) {
  if (!Buffer.isBuffer(bytes) || !Number.isInteger(offset) || offset < 0 || offset >= bytes.length) throw invalid();
  const first = bytes[offset];
  let value = first & 0x3f, current = first, next = offset + 1, count = 1;
  while (current & 0x80) {
    if (count >= 5 || next >= bytes.length) throw invalid();
    current = bytes[next++]; count++;
    value = ((value << 7) | (current & 0x7f)) | 0;
  }
  return { value: first & 0x40 ? (-value) | 0 : value, next };
}

/** 读取原 FST 的字符串节点；返回符号编号，不将其误认为 Unicode 字符。 */
export function readNativeFstSymbols(bytes, offset = 0, options = {}) {
  const { position = offset, compression = 0x15, positionDependent = true, maximumLength = 8192 } = options;
  if (!Buffer.isBuffer(bytes) || !Number.isInteger(offset) || offset < 0 || offset >= bytes.length ||
      !Number.isInteger(position) || position < 0 || position > 0xffffffff || ![0x13, 0x15].includes(compression) ||
      typeof positionDependent !== 'boolean' || !Number.isInteger(maximumLength) || maximumLength < 0 || maximumLength > 65536) throw invalid();
  let next = offset, logical = position;
  const readAdjusted = () => {
    const previous = logical, decoded = readNativeFstInteger(bytes, next);
    logical = (logical + decoded.next - next) >>> 0; next = decoded.next;
    const delta = previous & 0x7f;
    return (positionDependent ? (delta < 64 ? decoded.value - delta : decoded.value + delta) : decoded.value) >>> 0;
  };
  const length = readAdjusted();
  if (length > maximumLength) throw invalid();
  const codes = [];
  for (let index = 0; index < length; index++) {
    if (compression === 0x15) { codes.push(readAdjusted()); continue; }
    if (next + 2 > bytes.length) throw invalid();
    codes.push(bytes.readUInt16BE(next)); next += 2; logical = (logical + 2) >>> 0;
  }
  return { codes, next, position: logical };
}

/** 原 FST 属性节点的中性树；符号和字节按原始编号保存。 */
export function readNativeFstObject(bytes, offset = 0, options = {}) {
  const { position = offset, compression = 0x15, positionDependent = true, maximumDepth = 16,
    maximumNodes = 65536, maximumLength = 8192, initialType = null } = options;
  if (!Buffer.isBuffer(bytes) || !Number.isInteger(offset) || offset < 0 || offset >= bytes.length ||
      !Number.isInteger(position) || position < 0 || position > 0xffffffff || ![0x13, 0x15].includes(compression) ||
      typeof positionDependent !== 'boolean' || !Number.isInteger(maximumDepth) || maximumDepth < 0 || maximumDepth > 32 ||
      !Number.isInteger(maximumNodes) || maximumNodes < 1 || maximumNodes > 65536 ||
      !Number.isInteger(maximumLength) || maximumLength < 0 || maximumLength > 65536 ||
      (initialType !== null && (!Number.isInteger(initialType) || initialType < 0 || initialType > 6))) throw invalid();
  let next = offset, logical = position, nodes = 0;
  const integer = () => {
    const decoded = readNativeFstInteger(bytes, next);
    logical = (logical + decoded.next - next) >>> 0; next = decoded.next;
    return decoded.value;
  };
  const raw = (length, advancePosition = true, limit = maximumLength) => {
    if (!Number.isInteger(length) || length < 0 || length > limit || next + length > bytes.length) throw invalid();
    const value = bytes.subarray(next, next + length);
    next += length;
    if (advancePosition) logical = (logical + length) >>> 0;
    return value;
  };
  const object = (depth, forcedType = null) => {
    if (depth > maximumDepth || ++nodes > maximumNodes) throw invalid();
    const type = forcedType === null ? integer() : forcedType;
    if (type === 0) return { type: 0, value: integer() >>> 0 };
    if (type === 1) return { type: 1, value: raw(2, true, 2).readUInt16BE(0) };
    if (type === 2 || type === 3) {
      const value = readNativeFstSymbols(bytes, next, { position: logical, compression, positionDependent, maximumLength });
      next = value.next; logical = value.position;
      return { type: 2, codes: value.codes };
    }
    if (type === 4 || type === 5) {
      const length = integer() >>> 0, childType = integer();
      if (length > maximumLength || childType < -1 || childType > 6) throw invalid();
      return { type: 3, items: Array.from({ length }, () => object(depth + 1, childType === -1 ? null : childType)) };
    }
    if (type === 6) return { type: 5, bytes: [...raw(integer() >>> 0, false)] };
    throw invalid();
  };
  const value = object(0, initialType);
  return { value, next, position: logical };
}

/** 读取一个网络的属性表；位置修正模式由原网络上下文提供，未知时不得猜测。 */
export function readNativeFstProperties(bytes, { networkIndex = 0, positionDependent } = {}) {
  const header = parseNativeFstHeader(bytes);
  if (!Number.isInteger(networkIndex) || networkIndex < 0 || networkIndex >= header.offsets.length ||
      typeof positionDependent !== 'boolean') throw invalid();
  const start = header.offsets[networkIndex], end = header.offsets[networkIndex + 1] ?? bytes.length;
  const bounded = bytes.subarray(0, end);
  let next = start, logical = 0, nodes = 0;
  const integer = () => {
    const value = readNativeFstInteger(bounded, next);
    logical = (logical + value.next - next) >>> 0; next = value.next;
    return value.value;
  };
  const prefix = [integer(), integer(), integer()];
  const count = integer();
  if (count < 0 || count > 64) throw invalid();
  const properties = [];
  for (let index = 0; index < count; index++) {
    const key = readNativeFstSymbols(bounded, next, { position: logical, compression: header.compression,
      positionDependent, maximumLength: 65536 });
    next = key.next; logical = key.position;
    const object = readNativeFstObject(bounded, next, { position: logical, compression: header.compression,
      positionDependent, maximumLength: 65536 });
    next = object.next; logical = object.position;
    // 每项解析器独立有限，额外限制整张表的总节点，避免多个大列表导致无界内存增长。
    const pending = [object.value];
    while (pending.length) {
      const item = pending.pop();
      if (++nodes > 100000) throw invalid();
      if (item.items) for (const child of item.items) pending.push(child);
    }
    properties.push({ key: { type: 2, codes: key.codes }, value: object.value, consumed: next - start, position: logical });
  }
  return { prefix, properties, next, position: logical };
}

export function loadNativeFstNerProperties(modelDirectory, options) {
  const bytes = loadLanguageResource(modelDirectory, 'MSTTSLocZhCN.dat', TYPE, TYPE, 32 * 1024 * 1024);
  return bytes ? readNativeFstProperties(bytes, options) : null;
}

/** 保存原符号列表与索引，不将尚未恢复的符号重映射或状态转移视作已实现。 */
export function readNativeFstAlphabet(bytes, options = {}) {
  const { networkIndex = 0, positionDependent } = options;
  const properties = readNativeFstProperties(bytes, { networkIndex, positionDependent });
  const header = parseNativeFstHeader(bytes), start = header.offsets[networkIndex];
  const end = header.offsets[networkIndex + 1] ?? bytes.length, bounded = bytes.subarray(0, end);
  const alphabet = readNativeFstObject(bounded, properties.next, { position: properties.position,
    compression: header.compression, positionDependent, maximumLength: 65536, initialType: 4 });
  let next = alphabet.next, logical = alphabet.position;
  const integer = () => {
    const value = readNativeFstInteger(bounded, next);
    logical = (logical + value.next - next) >>> 0; next = value.next;
    return value.value;
  };
  const count = integer(), arity = integer();
  if (count < 0 || count > 65536 || (arity !== 1 && arity !== 2)) throw invalid();
  const pairs = [];
  for (let index = 0; index < count; index++) {
    const pair = Array.from({ length: arity }, integer);
    if (pair.some((item) => item < -1 || item >= alphabet.value.items.length + 2) ||
        (arity === 1 && pair[0] < 0) || (arity === 2 && pair[0] < 0 && pair[1] !== -1)) throw invalid();
    pairs.push(pair);
  }
  return { node: alphabet.value, arity, pairs, consumed: next - start, position: logical, next };
}

export function loadNativeFstNerAlphabet(modelDirectory, options) {
  const bytes = loadLanguageResource(modelDirectory, 'MSTTSLocZhCN.dat', TYPE, TYPE, 32 * 1024 * 1024);
  return bytes ? readNativeFstAlphabet(bytes, options) : null;
}

/** 当前压缩分支的原始状态图；标签仍是网络本地符号索引，不假设其他模型内部映射。 */
export function readNativeFstGraph(bytes, options = {}) {
  const { networkIndex = 0, positionDependent } = options;
  const properties = readNativeFstProperties(bytes, { networkIndex, positionDependent });
  const alphabet = readNativeFstAlphabet(bytes, { networkIndex, positionDependent });
  const header = parseNativeFstHeader(bytes), end = header.offsets[networkIndex + 1] ?? bytes.length;
  const bounded = bytes.subarray(0, end), [stateCount, arcCount, networkFlags] = properties.prefix;
  if (stateCount < 1 || stateCount > 1000000 || arcCount < 1 || arcCount > 2000000 || (networkFlags & 0x100)) throw invalid();
  let next = alphabet.next, logical = alphabet.position, nextState = 1, seen = 0, written = 0;
  let last = 0, flag = 0, haveHeader = false;
  const absent = 0xffffffff, stack = [0];
  const heads = new Uint32Array(stateCount).fill(absent), tails = new Uint32Array(stateCount).fill(absent);
  const links = new Uint32Array(arcCount).fill(absent), rawLabels = new Uint32Array(arcCount), rawTargets = new Uint32Array(arcCount);
  const rawFlags = new Uint8Array(arcCount), firstArc = new Uint32Array(stateCount).fill(absent), degrees = new Uint32Array(stateCount);
  const labels = new Uint32Array(arcCount), targets = new Uint32Array(arcCount), flags = new Uint8Array(arcCount);
  const byte = () => {
    if (next >= end) throw invalid();
    logical = (logical + 1) >>> 0;
    return bytes[next++];
  };
  const integer = () => {
    const value = readNativeFstInteger(bounded, next);
    logical = (logical + value.next - next) >>> 0; next = value.next;
    return value.value;
  };
  while (stack.length) {
    if (seen >= arcCount) throw invalid();
    const state = stack[stack.length - 1];
    let marker = byte(), label = 0, width = 1;
    if (marker & 0x40) {
      haveHeader = true; label = marker & 0x0f; last = marker >> 5 & 1; flag = marker >> 4 & 1;
      while (marker & 0x80) {
        if (++width > 5) throw invalid();
        marker = byte();
        if (label > Math.floor((0xffffffff - (marker & 0x7f)) / 128)) throw invalid();
        label = label * 128 + (marker & 0x7f);
      }
    } else if (!haveHeader) throw invalid();
    if (label >= alphabet.pairs.length || next >= end) throw invalid();
    let target;
    if ((bytes[next] & 0x40) === 0) {
      target = integer();
      if (last) stack.pop();
      if (target === nextState) nextState++;
    } else {
      target = nextState++;
      if (last) stack.pop();
      stack.push(target);
    }
    if (target < 0 || target >= stateCount || nextState > stateCount) throw invalid();
    rawLabels[seen] = label; rawTargets[seen] = target; rawFlags[seen] = last | flag << 1;
    if (heads[state] === absent) heads[state] = seen;
    else links[tails[state]] = seen;
    tails[state] = seen++;
    if (last) {
      if (firstArc[state] !== absent) throw invalid();
      firstArc[state] = written;
      for (let arc = heads[state]; arc !== absent; arc = links[arc]) {
        labels[written] = rawLabels[arc]; targets[written] = rawTargets[arc]; flags[written] = rawFlags[arc];
        degrees[state]++; written++;
      }
    }
  }
  if (seen !== arcCount || written !== arcCount || nextState !== stateCount || firstArc[0] === absent) throw invalid();
  const checksum = integer();
  if (checksum !== logical) throw invalid();
  return { labels, targets, flags, firstArc, degrees, next, position: logical };
}

export function loadNativeFstNerGraph(modelDirectory, options) {
  const bytes = loadLanguageResource(modelDirectory, 'MSTTSLocZhCN.dat', TYPE, TYPE, 32 * 1024 * 1024);
  return bytes ? readNativeFstGraph(bytes, options) : null;
}

export function loadNativeFstNerHeader(modelDirectory) {
  const bytes = loadLanguageResource(modelDirectory, 'MSTTSLocZhCN.dat', TYPE, TYPE, 32 * 1024 * 1024);
  return bytes ? parseNativeFstHeader(bytes) : null;
}

export function parseNativeFstHeader(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 20 || bytes.length > 32 * 1024 * 1024) throw invalid();
  const signature = bytes.readUInt32BE(0), compression = bytes[4], version = bytes[5], extensionEnd = bytes[6];
  const metadata = bytes.readUInt32BE(7), headerEnd = bytes.readUInt16BE(11);
  const networkCount = bytes.readUIntBE(13, 3), flag = bytes[16], mode = bytes[17], reserved = bytes.readUInt16BE(18);
  const marker = metadata & 0xff;
  const resourceType = flag === 0 ? 0 : marker < 0x81 ? flag - marker : marker - flag;
  // 原函数允许19/21编码；对未知签名、巨大计数和交叠索引附加严格拒绝，避免猜测执行。
  if (signature !== 0x00118788 || ![0x13, 0x15].includes(compression) || extensionEnd < 20 ||
      headerEnd < extensionEnd || headerEnd > bytes.length || resourceType < 0 || resourceType > 1 ||
      networkCount < 1 || networkCount > 65535 || headerEnd + networkCount * 4 > bytes.length) throw invalid();
  const offsets = [];
  for (let index = 0; index < networkCount; index++) {
    const offset = bytes.readUInt32BE(headerEnd + index * 4);
    if (offset < headerEnd + networkCount * 4 || offset >= bytes.length ||
        (index && offset <= offsets[index - 1])) throw invalid();
    offsets.push(offset);
  }
  return Object.freeze({ signature, compression, version, extensionEnd, metadata, headerEnd, networkCount,
    flag, mode, reserved, resourceType, offsets: Object.freeze(offsets) });
}
