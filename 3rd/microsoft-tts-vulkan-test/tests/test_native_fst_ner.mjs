import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNativeFstHeader, readNativeFstInteger, readNativeFstSymbols, readNativeFstObject, readNativeFstProperties, readNativeFstAlphabet, readNativeFstGraph } from '../native_fst_ner.mjs';

function header() {
  const bytes = Buffer.alloc(40);
  bytes.writeUInt32BE(0x00118788, 0); bytes[4] = 0x15; bytes[6] = 20;
  bytes.writeUInt32BE(1, 7); bytes.writeUInt16BE(20, 11); bytes.writeUIntBE(1, 13, 3);
  bytes[16] = 1; bytes.writeUInt32BE(24, 20);
  return bytes;
}

test('FST头按大端读取网络索引及原派生类型', () => {
  assert.deepEqual(parseNativeFstHeader(header()), { signature: 0x00118788, compression: 0x15, version: 0,
    extensionEnd: 20, metadata: 1, headerEnd: 20, networkCount: 1, flag: 1, mode: 0, reserved: 0,
    resourceType: 0, offsets: [24] });
  const bytes = header(); bytes[4] = 0x13; bytes[16] = 2;
  assert.equal(parseNativeFstHeader(bytes).resourceType, 1);
});

test('FST变长整数保留符号、32位环绕和游标，并拒绝未终止或越界', () => {
  assert.deepEqual(readNativeFstInteger(Buffer.from([99, 0x81, 0x01]), 1), { value: 129, next: 3 });
  assert.deepEqual(readNativeFstInteger(Buffer.from([0xc1, 0x01])), { value: -129, next: 2 });
  assert.equal(readNativeFstInteger(Buffer.from([0xff, 0xff, 0xff, 0xff, 0x7f])).value, 1);
  assert.equal(readNativeFstInteger(Buffer.from([0x40])).value, 0);
  for (const bytes of [Buffer.alloc(0), Buffer.from([0x80]), Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0])]) {
    assert.throws(() => readNativeFstInteger(bytes));
  }
  assert.throws(() => readNativeFstInteger(Buffer.from([0]), -1));
});

test('FST字符串区分位置修正、符号编码及逻辑位置', () => {
  assert.deepEqual(readNativeFstSymbols(Buffer.from([1, 1]), 0), { codes: [0], next: 2, position: 2 });
  assert.deepEqual(readNativeFstSymbols(Buffer.from([1, 0x12, 0x34]), 0, { compression: 0x13, positionDependent: false }),
    { codes: [0x1234], next: 3, position: 3 });
  assert.deepEqual(readNativeFstSymbols(Buffer.from([0x7f, 1]), 0, { position: 64 }),
    { codes: [66], next: 2, position: 66 });
  for (const bytes of [Buffer.from([0x80]), Buffer.from([1]), Buffer.from([1, 0x12])])
    assert.throws(() => readNativeFstSymbols(bytes, 0, { compression: 0x13, positionDependent: false }));
  assert.throws(() => readNativeFstSymbols(Buffer.from([1, 0]), 0, { maximumLength: 0, positionDependent: false }));
});

test('FST属性节点保留混合列表、同类型列表和原始字节', () => {
  const bytes = Buffer.from([4, 3, 0x41, 0, 0x43, 1, 0x12, 0x34, 6, 2, 0xab, 0xcd]);
  assert.deepEqual(readNativeFstObject(bytes, 0, { positionDependent: false }), {
    value: { type: 3, items: [{ type: 0, value: 0xfffffffd }, { type: 1, value: 0x1234 },
      { type: 5, bytes: [0xab, 0xcd] }] }, next: 12, position: 10 });
  assert.deepEqual(readNativeFstObject(Buffer.from([5, 2, 1, 0, 1, 0xff, 0xff])),
    { value: { type: 3, items: [{ type: 1, value: 1 }, { type: 1, value: 65535 }] }, next: 7, position: 7 });
  for (const input of [[7], [6, 2, 1], [4, 1, 7], [4, 1, 0x41]])
    assert.throws(() => readNativeFstObject(Buffer.from(input)));
  assert.throws(() => readNativeFstObject(bytes, 0, { maximumNodes: 1 }));
  assert.throws(() => readNativeFstObject(bytes, 0, { maximumDepth: 0 }));
});

test('FST网络属性保留网络相对位置并要求明确的位置修正模式', () => {
  const bytes = header();
  Buffer.from([1, 2, 3, 1, 1, 42, 0, 42]).copy(bytes, 24);
  assert.deepEqual(readNativeFstProperties(bytes, { positionDependent: false }), {
    prefix: [1, 2, 3], properties: [{ key: { type: 2, codes: [42] }, value: { type: 0, value: 42 }, consumed: 8, position: 8 }],
    next: 32, position: 8 });
  assert.throws(() => readNativeFstProperties(bytes));
  assert.throws(() => readNativeFstProperties(bytes, { positionDependent: false, networkIndex: 1 }));
  assert.throws(() => readNativeFstProperties(bytes.subarray(0, 31), { positionDependent: false }));
});

test('FST符号表按显式列表类型读取并验证二元索引', () => {
  const bytes = Buffer.alloc(64); header().copy(bytes);
  Buffer.from([1, 2, 3, 0, 2, 1, 0, 65, 0, 66, 2, 2, 0, 1, 2, 3]).copy(bytes, 24);
  assert.deepEqual(readNativeFstAlphabet(bytes, { positionDependent: false }), {
    node: { type: 3, items: [{ type: 1, value: 65 }, { type: 1, value: 66 }] }, arity: 2,
    pairs: [[0, 1], [2, 3]], consumed: 16, position: 16, next: 40 });
  const bad = Buffer.from(bytes); bad[39] = 4;
  assert.throws(() => readNativeFstAlphabet(bad, { positionDependent: false }));
  assert.throws(() => readNativeFstObject(Buffer.from([0]), 0, { initialType: 7 }));
});

test('FST压缩图还原状态及转移，检查计数与尾部校验', () => {
  const bytes = Buffer.alloc(64); header().copy(bytes);
  Buffer.from([2, 1, 0, 0, 1, 1, 0, 65, 1, 1, 0, 0x60, 1, 14]).copy(bytes, 24);
  const result = readNativeFstGraph(bytes, { positionDependent: false });
  assert.deepEqual([...result.labels], [0]); assert.deepEqual([...result.targets], [1]);
  assert.deepEqual([...result.flags], [1]); assert.deepEqual([...result.firstArc], [0, 0xffffffff]);
  assert.deepEqual([...result.degrees], [1, 0]); assert.equal(result.position, 14);
  const bad = Buffer.from(bytes); bad[37] = 13;
  assert.throws(() => readNativeFstGraph(bad, { positionDependent: false }));
  bad[37] = 14; bad[36] = 2;
  assert.throws(() => readNativeFstGraph(bad, { positionDependent: false }));
});

test('FST压缩图保留隐式新状态、回退目标和跨边继承标志', () => {
  const bytes = Buffer.alloc(64); header().copy(bytes);
  Buffer.from([3, 3, 0, 0, 1, 1, 0, 65, 1, 1, 0, 0x40, 0x70, 2, 0, 2, 17]).copy(bytes, 24);
  const result = readNativeFstGraph(bytes, { positionDependent: false });
  assert.deepEqual([...result.labels], [0, 0, 0]); assert.deepEqual([...result.targets], [2, 1, 2]);
  assert.deepEqual([...result.flags], [3, 0, 3]); assert.deepEqual([...result.firstArc], [1, 0, 0xffffffff]);
  assert.deepEqual([...result.degrees], [2, 1, 0]); assert.equal(result.position, 17);
});

test('FST头拒绝截断、错误格式、越界及重叠网络索引', () => {
  const base = header();
  for (let length = 0; length < 24; length++) assert.throws(() => parseNativeFstHeader(base.subarray(0, length)));
  for (const edit of [(b) => { b[0] = 1; }, (b) => { b[4] = 0; }, (b) => { b[6] = 19; },
    (b) => { b.writeUInt16BE(19, 11); }, (b) => { b[16] = 4; }, (b) => { b.writeUIntBE(0, 13, 3); },
    (b) => { b.writeUInt32BE(23, 20); }, (b) => { b.writeUInt32BE(40, 20); }]) {
    const bytes = Buffer.from(base); edit(bytes); assert.throws(() => parseNativeFstHeader(bytes));
  }
  const bytes = header(); bytes.writeUIntBE(2, 13, 3); bytes.writeUInt32BE(28, 20); bytes.writeUInt32BE(28, 24);
  assert.throws(() => parseNativeFstHeader(bytes));
});
