import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeLexicon, parseNativePhoneDefinitions, expandNativePronunciations, selectNativePronunciation } from '../native_lexicon.mjs';

// 用两叶 Huffman 树人工构造词 a、一个发音、词性及属性，不含正式资源数据。
function fixture() {
  const bytes = Buffer.alloc(0xa8 + 28 * 4 + 4);
  Buffer.from('b3884aeedc2938408c6c6aab8ba3724c', 'hex').copy(bytes);
  bytes.writeUInt32LE(0x409, 0x20); bytes.writeUInt32LE(bytes.length, 0x24);
  bytes.writeUInt32LE(0xa4, 0x3c); bytes.writeUInt32LE(2, 0x40); bytes.writeUInt32LE(8, 0x44);
  bytes[0xa4] = 255;
  const values = [97, 7, 24576, 42];
  for (let index = 0; index < 4; index += 1) {
    const start = 0xa8 + index * 28;
    bytes.writeUInt32LE(start, 0x48 + index * 8); bytes.writeUInt32LE(28, 0x4c + index * 8);
    bytes.writeUInt32LE(2, start); bytes.writeUInt32LE(3, start + 4); bytes.writeUInt32LE(2, start + 8);
    bytes.writeUInt16LE(values[index], start + 14);
    bytes.writeUInt16LE(65535, start + 16); bytes.writeUInt16LE(65535, start + 20);
    bytes.writeUInt16LE(0, start + 24); bytes.writeUInt16LE(1, start + 26);
  }
  const stream = bytes.length - 4;
  bytes.writeUInt32LE(stream, 0x90); bytes.writeUInt32LE(4, 0x94);
  const bits = [1, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 1, 1, 0];
  bits.forEach((value, index) => { bytes[stream + Math.floor(index / 8)] |= value << (index % 8); });
  return bytes;
}

test('原词典位哈希、大小写、Huffman 及所有记录类型保留原顺序', () => {
  const model = parseNativeLexicon(fixture(), new Map([[7, 'ZZ']]));
  assert.deepEqual(model.lookup('A'), [{ kind: 1, value: '\u0007' }, { kind: 2, value: 24576 }, { kind: 3, value: '*' }]);
  assert.deepEqual(model.firstPronunciation('a'), ['ZZ']);
  assert.equal(model.lookup('b'), null);
  assert.equal(model.firstPronunciation('b'), null);
  for (const word of ['', '\0', 'a'.repeat(128), null]) assert.throws(() => model.lookup(word), /无效/u);
});

test('原词典拒绝坏区段、无效哈希位宽、越界树节点和循环 Huffman 树', () => {
  const bytes = fixture();
  for (const count of [0, 40, bytes.length - 1]) assert.throws(() => parseNativeLexicon(bytes.subarray(0, count)), /格式无效/u);
  for (const [offset, value] of [[0, 0], [0x24, 99], [0x44, 0], [0x44, 32], [0x48, 0xfffffffc], [0x94, 0xfffffffc], [0xa8 + 8, 99]]) {
    const broken = Buffer.from(bytes); broken.writeUInt32LE(value, offset);
    assert.throws(() => parseNativeLexicon(broken), /格式无效/u);
  }
  const cyclic = Buffer.from(bytes); cyclic.writeUInt16LE(2, 0xa8 + 24);
  assert.throws(() => parseNativeLexicon(cyclic), /格式无效/u);
  const unterminated = Buffer.from(bytes); unterminated.fill(255, bytes.length - 4);
  assert.throws(() => parseNativeLexicon(unterminated).lookup('a'), /格式无效/u);
});

test('音素定义按原 52 字节记录读取，拒绝重复编号、缺终止符与损坏长度', () => {
  const bytes = Buffer.alloc(8 + 52 * 2); bytes.writeUInt32LE(52); bytes.writeUInt32LE(2, 4);
  bytes.writeUInt16LE(1, 8); Buffer.from('&\0', 'utf16le').copy(bytes, 10);
  bytes.writeUInt16LE(7, 60); Buffer.from('ZZ\0', 'utf16le').copy(bytes, 62);
  assert.deepEqual([...parseNativePhoneDefinitions(bytes)], [[1, '&'], [7, 'ZZ']]);
  const duplicate = Buffer.from(bytes); duplicate.writeUInt16LE(1, 60);
  assert.throws(() => parseNativePhoneDefinitions(duplicate), /格式无效/u);
  const unterminated = Buffer.from(bytes); unterminated.fill(65, 62, 104);
  assert.throws(() => parseNativePhoneDefinitions(unterminated), /格式无效/u);
  assert.throws(() => parseNativePhoneDefinitions(bytes.subarray(0, -1)), /格式无效/u);
});

test('属性组经1基索引及零终止列表还原，拒绝越界和无终止组', () => {
  const initial = fixture(), bytes = Buffer.alloc(initial.length + 44); initial.copy(bytes);
  const offsets = initial.length, attributes = offsets + 4, values = offsets + 36;
  bytes.writeUInt32LE(bytes.length, 0x24);
  for (const [field, start, size] of [[0x70, offsets, 4], [0x78, attributes, 30], [0x80, values, 8]]) {
    bytes.writeUInt32LE(start, field); bytes.writeUInt32LE(size, field + 4);
  }
  bytes.writeUInt16LE(2, values); bytes.writeUInt16LE(1, values + 2);
  assert.deepEqual(parseNativeLexicon(bytes).attributeGroup(1), [2, 1]);
  for (const group of [0, 2, 1.5]) assert.throws(() => parseNativeLexicon(bytes).attributeGroup(group), /格式无效/u);
  const invalidId = Buffer.from(bytes); invalidId.writeUInt16LE(3, values);
  assert.throws(() => parseNativeLexicon(invalidId).attributeGroup(1), /格式无效/u);
  bytes.writeUInt16LE(1, values + 4); bytes.writeUInt16LE(2, values + 6);
  assert.throws(() => parseNativeLexicon(bytes).attributeGroup(1), /格式无效/u);
});


test('词性精确选择保留同音素多标志候选，缺匹配不回退首项', () => {
  const values = expandNativePronunciations([
    { kind: 1, value: 'A' }, { kind: 2, value: 10 }, { kind: 3, value: '\u0001' },
    { kind: 2, value: 20 }, { kind: 3, value: '\u0002' },
    { kind: 1, value: 'B' }, { kind: 3, value: '\u0002\u0003' }
  ], (id) => Object.freeze([id + 10]));
  assert.deepEqual(values, [
    { phones: 'A', flags: 10, groups: [[11]] }, { phones: 'A', flags: 20, groups: [[12]] },
    { phones: 'B', flags: 0xffffffff, groups: [[12], [13]] }
  ]);
  assert.equal(selectNativePronunciation(values, 12), 'A');
  assert.equal(selectNativePronunciation(values, 13), 'B');
  assert.equal(selectNativePronunciation(values, 65535), null);
  assert.deepEqual(expandNativePronunciations(null, () => []), []);
  assert.throws(() => selectNativePronunciation(values, -1), /无效/u);
  assert.throws(() => expandNativePronunciations([{ kind: 2, value: 1 }], () => []), /无效/u);
  assert.throws(() => expandNativePronunciations([{ kind: 1, value: 'a' }, { kind: 2, value: 65536 }], () => []), /无效/u);
});
